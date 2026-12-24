import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../http/app.ts';
import { makeKey, signInDeps } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import { versionOf } from '../test/versions.ts';
import { downloadBackupZip, uploadBackupZip } from './backup.ts';
import { parseTransfer, runTransfer, type TransferCommand } from './commands.ts';
import { httpVault, isReachable, ServerUnreachableError, type SkillVault, storeVault } from './vault.ts';

const BRIDGE_TOKEN = 'bridge-token';
const BINARY = Buffer.from([0, 1, 255]);

describe('export and import', () => {
  const temp = useTempStore();
  let dir: string;
  let server: Server;
  let base: string;
  let lines: string[];
  let apiKey: string;

  beforeEach(async () => {
    dir = path.join(await mkdtemp(path.join(tmpdir(), 'mcp-skills-transfer-')), 'out');
    lines = [];
    await temp.store.importSkill({
      name: 'guide',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: Buffer.from('---\ndescription: d\nauthor: ada\nglobal: false\n---\n\nbody\n') },
        { path: 'bin/logo.png', content: BINARY },
        { path: 'bin/run.sh', content: Buffer.from('echo'), executable: true },
      ],
    });
    const signIn = signInDeps(temp.db);
    apiKey = (await makeKey(temp.db, signIn.auth)).key;
    const { db, store } = temp;
    const app = createApp({ db, store, port: 1, bridgeToken: BRIDGE_TOKEN, appDistDir: dir, ...signIn });
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(path.dirname(dir), { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  /** Runs a command on a vault. */
  const run = (vault: SkillVault, command: TransferCommand, ...args: string[]) =>
    runTransfer(vault, parseTransfer(command, [dir, ...args]), (line) => lines.push(line));

  it.each([
    ['the store', () => storeVault(temp.store)],
    ['a server the bin started', () => httpVault(`${base}/local/skills`, BRIDGE_TOKEN)],
    ['a deployed server', () => httpVault(`${base}/api/transfer`, apiKey)],
  ])('round-trips every skill through %s', async (_what, vaultOf) => {
    const vault = vaultOf();
    expect(await run(vault, 'export')).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(['getting-started.md', 'guide']);
    expect(await readFile(path.join(dir, 'guide/bin/logo.png'))).toEqual(BINARY);
    expect(await readFile(path.join(dir, 'guide/SKILL.md'), 'utf8')).toContain('author: ada');
    expect((await stat(path.join(dir, 'guide/bin/run.sh'))).mode & 0o777).toBe(0o755);
    expect((await stat(path.join(dir, 'guide/bin/logo.png'))).mode & 0o100).toBe(0);
    expect(await run(vault, 'export')).toBe(0);
    expect(lines.at(-1)).toContain('0 written, 2 unchanged');

    const before = temp.store.getSkill('guide');
    expect(await run(vault, 'import')).toBe(0);
    expect(lines.at(-1)).toBe('0 added, 0 replaced, 2 unchanged, 0 not imported');
    await temp.store.deleteSkill('guide');
    expect(await run(vault, 'import')).toBe(0);
    expect(lines.at(-1)).toContain('1 added');
    const { frontmatter, files, global, body } = temp.store.requireSkill('guide');
    expect({ frontmatter, files, global, body }).toEqual({
      frontmatter: before?.frontmatter,
      files: before?.files,
      global: before?.global,
      body: before?.body,
    });
  });

  it('overwrites nothing that differs unless told to, in either direction', async () => {
    const vault = storeVault(temp.store);
    await run(vault, 'export');
    await writeFile(path.join(dir, 'guide/SKILL.md'), '---\nname: guide\n---\n\nby hand\n');
    await writeFile(path.join(dir, 'guide/extra.md'), 'extra');

    expect(await run(vault, 'export')).toBe(1);
    expect(await readFile(path.join(dir, 'guide/SKILL.md'), 'utf8')).toContain('by hand');
    expect(await run(vault, 'import')).toBe(1);
    expect(temp.store.getSkill('guide')?.body).toBe('\nbody\n');

    expect(await run(vault, 'import', '--replace')).toBe(0);
    expect(temp.store.getSkill('guide')).toMatchObject({ body: '\nby hand\n', global: true, version: 2 });
    expect((await versionOf(temp, 'guide', 1))?.body).toBe('\nbody\n');

    await temp.store.restoreVersion('guide', 1);
    expect(await run(vault, 'export', '--replace')).toBe(0);
    expect(await readFile(path.join(dir, 'guide/SKILL.md'), 'utf8')).toContain('body');
    expect(await readFile(path.join(dir, 'guide/extra.md'), 'utf8')).toBe('extra');
  });

  it('takes a changed executable bit for a difference, except where permissions mean nothing', async () => {
    const vault = storeVault(temp.store);
    await run(vault, 'export');
    await chmod(path.join(dir, 'guide/bin/run.sh'), 0o644);
    expect(await run(vault, 'export')).toBe(1);
    expect(await run(vault, 'import')).toBe(1);
    await chmod(path.join(dir, 'guide/SKILL.md'), 0o755);
    expect(await run(vault, 'export')).toBe(0);
    expect(await run(vault, 'import')).toBe(0);
  });

  it('names what it cannot keep of an imported frontmatter, never the value', async () => {
    await mkdir(dir);
    await writeFile(path.join(dir, 'odd.md'), '---\nname: odd\nlicense: [s3cret]\n---\n\nb\n');
    expect(await run(storeVault(temp.store), 'import')).toBe(0);
    expect(lines).toContain('odd: without the value of "license" as it is written');
    expect(lines.join('\n')).not.toContain('s3cret');
  });

  it('imports dotted names with underscores, keeping the first of two that then share one', async () => {
    await mkdir(path.join(dir, 'code.review'), { recursive: true });
    await writeFile(path.join(dir, 'code.review/SKILL.md'), 'by folder');
    await writeFile(path.join(dir, 'commit.messages.md'), '---\nname: commit.messages\n---\n\ndotted\n');
    await writeFile(path.join(dir, 'commit_messages.md'), 'underscored');
    await run(storeVault(temp.store), 'import');
    expect(temp.store.getSkills().map((skill) => skill.name)).toEqual([
      'code_review',
      'commit_messages',
      'getting-started',
      'guide',
    ]);
    const skipped = lines.filter((line) => line.includes('already provides the name "commit_messages"'));
    expect(skipped).toHaveLength(1);
  });

  it('says when a declared name was changed', async () => {
    await mkdir(dir);
    await writeFile(path.join(dir, 'a.md'), '---\nname: a.b\n---\n\nb\n');
    expect(await run(storeVault(temp.store), 'import')).toBe(0);
    expect(lines).toContain('a_b: without the value of "name" as it is written');
    expect(await run(storeVault(temp.store), 'import')).toBe(0);
    expect(lines.at(-1)).toContain('1 unchanged');
  });

  it('takes a dotted name from an older command', async () => {
    const bundle = { name: 'a.b', format: 'file' as const, document: 'body', files: [], folders: [] };
    expect(await httpVault(`${base}/api/transfer`, apiKey).load(bundle, false)).toBe('added');
    expect(temp.store.getSkill('a_b')?.body).toBe('body');
  });

  it('never leaves a skill in both layouts', async () => {
    await mkdir(dir);
    await writeFile(path.join(dir, 'guide.md'), 'someone else’s');
    expect(await run(storeVault(temp.store), 'export', '--replace')).toBe(1);
    expect(await readdir(dir)).not.toContain('guide');
  });

  it('refuses a caller with the wrong credential', async () => {
    await expect(httpVault(`${base}/local/skills`, apiKey).list()).rejects.toThrow('Unauthorized');
    await expect(httpVault(`${base}/api/transfer`, BRIDGE_TOKEN).list()).rejects.toThrow('API key');
  });

  it('tells a server that is gone from one that refuses', async () => {
    expect(await isReachable(httpVault(`${base}/local/skills`, BRIDGE_TOKEN))).toBe(true);
    expect(await isReachable(httpVault('http://127.0.0.1:9', BRIDGE_TOKEN))).toBe(false);
    await expect(isReachable(httpVault(`${base}/local/skills`, null))).rejects.toThrow('Unauthorized');
  });

  it('gives up on a server that takes the connection and never answers', async () => {
    const hung = createServer(() => undefined);
    await new Promise<void>((resolve) => hung.listen(0, '127.0.0.1', resolve));
    const address = hung.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    const limit = { requestTimeoutMs: 50 };
    try {
      expect(await isReachable(httpVault(url, BRIDGE_TOKEN, limit))).toBe(false);
      await expect(downloadBackupZip(url, null, 'all', limit)).rejects.toThrow(ServerUnreachableError);
      await expect(uploadBackupZip(url, null, Buffer.from('zip'), false, limit)).rejects.toThrow('within 50 ms');
    } finally {
      hung.closeAllConnections();
      await new Promise((resolve) => hung.close(resolve));
    }
  });

  it('says how it is used, and that a folder is missing', async () => {
    expect(() => parseTransfer('import', [])).toThrow('Usage: import <dir>');
    await expect(run(storeVault(temp.store), 'import')).rejects.toThrow('There is no folder');
  });
});
