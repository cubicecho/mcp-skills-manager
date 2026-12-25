// The whole-server backup: what an export carries, what a restore does with it, and the routes that serve both.
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitSource } from '@mcp-skills/shared';
import { BACKUP_FILES, BACKUP_FORMAT, BACKUP_VERSION, backupManifestSchema, HttpStatus } from '@mcp-skills/shared';
import { unzipSync, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withCommandKey } from '../auth/keys.ts';
import { PEOPLE_ONLY } from '../auth/middleware.ts';
import { HttpError } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { createApp } from '../http/app.ts';
import type { SkillSourceFetcher } from '../sources/git-fetch.ts';
import { makeKey, type SignInDeps, signInDeps, signInPerson } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import {
  backupImportFailed,
  backupReportLines,
  buildBackupZip,
  downloadBackupZip,
  restoreBackupZip,
  unpackBounded,
  uploadBackupZip,
} from './backup.ts';
import { parseTransfer } from './commands.ts';

const BRIDGE_TOKEN = 'bridge-token';
const BINARY = Buffer.from([0, 1, 255]);
const REPO = 'https://example.com/skills.git';
/** A restore by the operator that keeps a skill which differs. */
const KEEPING = { isReplacing: false, mayChangeSettings: true };
/** A restore by the operator that replaces a skill which differs. */
const REPLACING = { isReplacing: true, mayChangeSettings: true };

/** The archive's entries, decoded. */
function entriesOf(zip: Buffer): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(zip));
}

/**
 * Reads one entry of an archive, failing when it is not there.
 *
 * @param entries - The archive's entries.
 * @param name - The entry's name.
 * @returns Its bytes.
 */
function entryOf(entries: Record<string, Uint8Array>, name: string): Uint8Array {
  const entry = entries[name];
  if (entry === undefined) {
    throw new Error(`The archive holds no ${name}`);
  }
  return entry;
}

/**
 * Reads a refusal out of a promise that must fail.
 *
 * @param promise - The promise that throws.
 * @returns The error it threw.
 */
async function refusalOf(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error('Expected a refusal, got none');
}

describe('the backup zip', () => {
  /** What the fake git fetch finds; a test may make it fail. */
  let upstream = 'at c1';
  let isFetching = true;
  const fetchSource: SkillSourceFetcher = async (_source, dir) => {
    if (isFetching === false) {
      throw new Error('the repo is unreachable');
    }
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${dir}/SKILL.md`, `---\nname: upstream\ndescription: d\n---\n\n${upstream}\n`);
    return { commit: 'c1' };
  };

  const temp = useTempStore({ fetchSource });

  beforeEach(async () => {
    upstream = 'at c1';
    isFetching = true;
    await temp.store.importSkill({
      name: 'guide',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: Buffer.from('---\ndescription: d\nauthor: ada\nglobal: false\n---\n\nbody\n') },
        { path: 'bin/logo.png', content: BINARY },
        { path: 'bin/run.sh', content: Buffer.from('echo'), executable: true },
      ],
    });
  });

  it('lays skills out the way a folder of skills does, at each scope', async () => {
    const all = entriesOf(await buildBackupZip(temp.store, 'all', SERVER_VERSION));
    const manifest = backupManifestSchema.parse(
      JSON.parse(Buffer.from(entryOf(all, BACKUP_FILES.manifest)).toString()),
    );
    expect(manifest).toMatchObject({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      scope: 'all',
      serverVersion: SERVER_VERSION,
    });
    expect(Object.keys(all).sort()).toEqual(
      [
        'getting-started.md',
        'guide/SKILL.md',
        'guide/bin/logo.png',
        'guide/bin/run.sh',
        'manifest.json',
        'settings.json',
        'workspaces.json',
      ].sort(),
    );

    const skills = entriesOf(await buildBackupZip(temp.store, 'skills', SERVER_VERSION));
    expect('workspaces.json' in skills).toBe(false);
    expect('settings.json' in skills).toBe(false);

    const withWorkspaces = entriesOf(await buildBackupZip(temp.store, 'with-workspaces', SERVER_VERSION));
    expect('workspaces.json' in withWorkspaces).toBe(true);
    expect('settings.json' in withWorkspaces).toBe(false);
  });

  it('round-trips every skill, executable bits and all', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    const report = await restoreBackupZip(temp.store, zip, KEEPING);

    expect(report.skills.map(({ name, result }) => [name, result])).toEqual([
      ['getting-started', 'unchanged'],
      ['guide', 'unchanged'],
    ]);
    const guide = await temp.store.readBundle({ id: temp.store.requireSkill('guide').id });
    const run = guide.files.find((file) => file.path === 'bin/run.sh');
    expect(run?.executable).toBe(true);
    expect(guide.files.find((file) => file.path === 'bin/logo.png')?.content).toEqual(BINARY);

    await temp.store.deleteSkill('guide');
    const restored = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(restored.skills.find((skill) => skill.name === 'guide')?.result).toBe('added');
    const again = await temp.store.readBundle({ id: temp.store.requireSkill('guide').id });
    expect(again.files.find((file) => file.path === 'bin/run.sh')?.executable).toBe(true);
    expect(again.document).toContain('author: ada');
  });

  it('replaces what differs only when asked, and keeps the version before it', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    await temp.store.updateSkill({ id: temp.store.requireSkill('guide').id }, { body: '\nby hand\n' });

    const kept = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(kept.skills.find((skill) => skill.name === 'guide')).toMatchObject({ result: 'differs' });
    expect(temp.store.requireSkill('guide').body).toBe('\nby hand\n');

    const replaced = await restoreBackupZip(temp.store, zip, REPLACING);
    expect(replaced.skills.find((skill) => skill.name === 'guide')?.result).toBe('replaced');
    expect(temp.store.requireSkill('guide').body).toBe('\nbody\n');
    expect(temp.store.requireSkill('guide').version).toBe(3);
  });

  it('restores workspaces and the settings it carries', async () => {
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: ['guide'] });
    await temp.store.updateSettings({ lanAdvertise: true });
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);

    // The target drifts: the workspace is renamed and the setting turned back off.
    await temp.store.updateWorkspace({ id: temp.store.requireWorkspace('team').id }, { name: 'Renamed' });
    await temp.store.updateSettings({ lanAdvertise: false });

    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.workspaces).toContainEqual({ slug: 'examples', result: 'unchanged' });
    expect(report.workspaces).toContainEqual({ slug: 'team', result: 'updated' });
    expect(report.settings).toEqual({ result: 'applied' });
    expect(temp.store.getWorkspace('team')?.name).toBe('Team');
    expect(temp.store.getSettings().lanAdvertise).toBe(true);
    // The port stays the target's: a backup never carries it over.
    expect(report.manifest.scope).toBe('all');
  });

  it('creates a workspace the target does not have', async () => {
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: ['guide'] });
    const zip = await buildBackupZip(temp.store, 'with-workspaces', SERVER_VERSION);
    await temp.store.deleteWorkspace({ id: temp.store.requireWorkspace('team').id });

    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.workspaces).toContainEqual({ slug: 'team', result: 'created' });
    expect(temp.store.getWorkspace('team')?.skills).toEqual(['guide']);
  });

  it('leaves the port to the target', async () => {
    const settings = JSON.parse(
      Buffer.from(
        entryOf(entriesOf(await buildBackupZip(temp.store, 'all', SERVER_VERSION)), BACKUP_FILES.settings),
      ).toString(),
    );
    expect(settings.port).toBe(temp.store.getSettings().port);
    await temp.store.updateSettings({ port: 4321 });
    const report = await restoreBackupZip(temp.store, await buildBackupZip(temp.store, 'all', SERVER_VERSION), KEEPING);
    expect(temp.store.getSettings().port).toBe(4321);
    expect(report.settings?.result).toBe('applied');
  });
});

describe('a backup’s git links', () => {
  /** What the fake git fetch finds; a test may make it fail. */
  let upstream = 'at c1';
  let isFetching = true;
  const fetchSource: SkillSourceFetcher = async (_source, dir) => {
    if (isFetching === false) {
      throw new Error('the repo is unreachable');
    }
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${dir}/SKILL.md`, `---\nname: upstream\ndescription: d\n---\n\n${upstream}\n`);
    return { commit: 'c1' };
  };

  const temp = useTempStore({ fetchSource });
  const source: GitSource = { repo: REPO };

  beforeEach(async () => {
    upstream = 'at c1';
    isFetching = true;
    await temp.store.importSkillFromSource({ name: 'upstream', source });
  });

  it('carries the link, not the content, and re-establishes it', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    const entries = entriesOf(zip);
    expect('upstream/git-info.json' in entries).toBe(true);
    expect('upstream/SKILL.md' in entries).toBe(false);
    const info = JSON.parse(Buffer.from(entryOf(entries, 'upstream/git-info.json')).toString());
    expect(info.source).toMatchObject({ repo: REPO, commit: 'c1' });

    await temp.store.deleteSkill('upstream');
    const added = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(added.skills).toEqual([
      { name: 'getting-started', result: 'unchanged' },
      { name: 'upstream', result: 'added' },
    ]);
    expect(temp.store.requireSkill('upstream').body).toBe('\nat c1\n');
    expect(temp.store.requireSkill('upstream').source?.commit).toBe('c1');

    const synced = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(synced.skills).toContainEqual({ name: 'upstream', result: 'synced' });
  });

  it('syncs from a newer upstream when it syncs again', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    upstream = 'at c2';
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.skills).toContainEqual({ name: 'upstream', result: 'synced' });
    expect(temp.store.requireSkill('upstream').body).toBe('\nat c2\n');
  });

  it('leaves a skill it differs from alone unless replacement is asked for', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    await temp.store.unlinkSkillSource({ id: temp.store.requireSkill('upstream').id });
    await temp.store.updateSkill({ id: temp.store.requireSkill('upstream').id }, { body: '\nby hand\n' });

    const kept = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(kept.skills.find((skill) => skill.name === 'upstream')).toMatchObject({ result: 'differs' });
    expect(temp.store.requireSkill('upstream').body).toBe('\nby hand\n');
    expect(temp.store.requireSkill('upstream').source).toBeUndefined();

    const linked = await restoreBackupZip(temp.store, zip, REPLACING);
    expect(linked.skills.find((skill) => skill.name === 'upstream')?.result).toBe('linked');
    expect(temp.store.requireSkill('upstream').body).toBe('\nat c1\n');
    expect(temp.store.requireSkill('upstream').source?.repo).toBe(REPO);
  });

  it('links a skill whose folder has a dot in its name under the converted one', async () => {
    const entries = entriesOf(await buildBackupZip(temp.store, 'skills', SERVER_VERSION));
    const { 'upstream/git-info.json': link, ...rest } = entries;
    const zip = Buffer.from(zipSync({ ...rest, 'up.stream/git-info.json': link ?? new Uint8Array() }));
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.skills).toContainEqual({ name: 'up_stream', result: 'added' });
    expect(temp.store.requireSkill('up_stream').source?.repo).toBe(REPO);
  });

  it('fails one skill whose repo is unreachable, and the rest go on', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    await temp.store.deleteSkill('upstream');
    isFetching = false;
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.skills).toContainEqual({ name: 'upstream', result: 'failed', detail: 'the repo is unreachable' });
    expect(backupImportFailed(report)).toBe(true);
    expect(temp.store.getSkill('upstream')).toBeUndefined();
  });
});

describe('an archive that is no backup', () => {
  const temp = useTempStore();

  /** Wraps entries into an archive. */
  const zipOf = (entries: Record<string, string | Uint8Array>): Buffer => {
    const packed: Record<string, Uint8Array> = {};
    for (const [name, value] of Object.entries(entries)) {
      packed[name] = typeof value === 'string' ? Buffer.from(value) : value;
    }
    return Buffer.from(zipSync(packed));
  };

  const manifestOf = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      scope: 'skills',
      exportedAt: '2026-12-10',
      serverVersion: 'test',
      ...over,
    });

  it('refuses what is no zip, no manifest, or another format', async () => {
    const notAZip = await refusalOf(restoreBackupZip(temp.store, Buffer.from('hello'), KEEPING));
    expect(notAZip.status).toBe(HttpStatus.BadRequest);

    const noManifest = await refusalOf(restoreBackupZip(temp.store, zipOf({ 'guide/SKILL.md': 'x' }), KEEPING));
    expect(noManifest.message).toContain('no manifest.json');

    const otherFormat = await refusalOf(
      restoreBackupZip(
        temp.store,
        zipOf({ [BACKUP_FILES.manifest]: manifestOf({ format: 'something-else' }) }),
        KEEPING,
      ),
    );
    expect(otherFormat.status).toBe(HttpStatus.BadRequest);

    const olderVersion = await refusalOf(
      restoreBackupZip(temp.store, zipOf({ [BACKUP_FILES.manifest]: manifestOf({ version: 99 }) }), KEEPING),
    );
    expect(olderVersion.message).toContain('not one of this version');
  });

  it('refuses an archive that unpacks past its limits', () => {
    const zip = zipOf({ [BACKUP_FILES.manifest]: manifestOf(), 'big.md': 'x'.repeat(1000) });
    expect(Object.keys(unpackBounded(zip, { maxUnpackedBytes: 2000, maxEntries: 2 }))).toHaveLength(2);
    expect(() => unpackBounded(zip, { maxUnpackedBytes: 500, maxEntries: 2 })).toThrow(
      'unpacks to more than 500 bytes',
    );
    expect(() => unpackBounded(zip, { maxUnpackedBytes: 2000, maxEntries: 1 })).toThrow('more than 1 entries');
    expect(() => unpackBounded(Buffer.from('hello'))).toThrow('not a .zip');
  });

  it('refuses malformed workspaces.json and settings.json before restoring anything', async () => {
    const badWorkspaces = await refusalOf(
      restoreBackupZip(
        temp.store,
        zipOf({ [BACKUP_FILES.manifest]: manifestOf(), [BACKUP_FILES.workspaces]: '{"not": "an array"}' }),
        KEEPING,
      ),
    );
    expect(badWorkspaces.message).toContain('workspaces.json');
    expect(temp.store.getSkills().every((skill) => skill.name !== 'guide')).toBe(true);

    const badSettings = await refusalOf(
      restoreBackupZip(
        temp.store,
        zipOf({ [BACKUP_FILES.manifest]: manifestOf(), [BACKUP_FILES.settings]: '{"port": "eighty"}' }),
        KEEPING,
      ),
    );
    expect(badSettings.message).toContain('settings.json');
  });

  it('skips what is no skill, never writes outside the archive, and never crashes on a clash', async () => {
    const zip = zipOf({
      [BACKUP_FILES.manifest]: manifestOf(),
      // A path that climbs out: no skill, whatever else it holds.
      '../evil.md': '---\nname: evil\n---\n\n',
      'no-document/readme.txt': 'nothing here',
      // Two folders whose documents declare one name: the first keeps it.
      'first/SKILL.md': '---\nname: clash\n---\n\nfirst\n',
      'second/SKILL.md': '---\nname: clash\n---\n\nsecond\n',
      // A folder holding both a link and content.
      'both/git-info.json': '{}',
      'both/SKILL.md': '---\nname: both\n---\n\n',
    });
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    const byName = new Map(report.skills.map((skill) => [skill.name, skill]));
    expect(byName.get('../evil.md')).toMatchObject({ result: 'skipped' });
    expect(byName.get('no-document')).toMatchObject({ result: 'skipped', detail: 'it has no SKILL.md' });
    expect(byName.get('clash')?.result).toBe('added');
    expect(temp.store.requireSkill('clash').body).toBe('\nfirst\n');
    expect(byName.get('second')).toMatchObject({ result: 'skipped' });
    expect(byName.get('both')).toMatchObject({ result: 'skipped' });
    expect(backupImportFailed(report)).toBe(false);
  });

  it('restores a backup whose names hold dots, its workspaces following the new names', async () => {
    const zip = zipOf({
      [BACKUP_FILES.manifest]: manifestOf(),
      'a.b.md': '---\nname: a.b\n---\n\ndotted\n',
      'a_b.md': '---\nname: a_b\n---\n\nunderscored\n',
      'code.review/SKILL.md': 'by folder',
      [BACKUP_FILES.workspaces]: JSON.stringify([
        { name: 'Release', slug: 'v1.2', skills: ['code.review', 'a.b', 'a_b'] },
      ]),
    });
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.skills.filter((skill) => skill.result === 'added').map((skill) => skill.name)).toEqual([
      'a_b',
      'code_review',
    ]);
    expect(report.skills.filter((skill) => skill.result === 'skipped')).toEqual([
      { name: expect.any(String), result: 'skipped', detail: expect.stringContaining('provides the name "a_b"') },
    ]);
    expect(temp.store.getWorkspace('v1_2')?.skills).toEqual(['code_review', 'a_b']);
    expect((await restoreBackupZip(temp.store, zip, KEEPING)).workspaces).toEqual([
      { slug: 'v1_2', result: 'unchanged' },
    ]);
  });

  it('restores every workspace whose slugs come to the same, numbered as the migration numbers them', async () => {
    const slugs = ['a_b.c', 'a.b_c', 'a_b_c', 'a.b.c'];
    const zip = zipOf({
      [BACKUP_FILES.manifest]: manifestOf(),
      [BACKUP_FILES.workspaces]: JSON.stringify(slugs.map((slug) => ({ name: slug, slug }))),
    });

    await restoreBackupZip(temp.store, zip, KEEPING);
    const again = await restoreBackupZip(temp.store, zip, KEEPING);

    const nameOf = (slug: string) => temp.store.getWorkspace(slug)?.name;
    expect(nameOf('a_b_c')).toBe('a_b_c');
    expect(nameOf('a_b_c__2')).toBe('a.b.c');
    expect(nameOf('a_b_c__3')).toBe('a.b_c');
    expect(nameOf('a_b_c__4')).toBe('a_b.c');
    expect(again.workspaces?.map(({ result }) => result)).toEqual(slugs.map(() => 'unchanged'));
  });

  it('keeps a numbered slug within 64 characters', async () => {
    const tail = 'x'.repeat(62);
    const slugs = [`a.${tail}`, `a_${tail}`];
    const zip = zipOf({
      [BACKUP_FILES.manifest]: manifestOf(),
      [BACKUP_FILES.workspaces]: JSON.stringify(slugs.map((slug) => ({ name: 'Long', slug }))),
    });

    const report = await restoreBackupZip(temp.store, zip, KEEPING);

    expect(report.workspaces).toEqual([
      { slug: `a_${'x'.repeat(59)}__2`, result: 'created' },
      { slug: `a_${tail}`, result: 'created' },
    ]);
  });

  it('takes a lone .md as a file skill', async () => {
    const zip = zipOf({
      [BACKUP_FILES.manifest]: manifestOf(),
      'solo.md': '---\nname: solo\ndescription: d\n---\n\nalone\n',
    });
    const report = await restoreBackupZip(temp.store, zip, KEEPING);
    expect(report.skills).toEqual([{ name: 'solo', result: 'added' }]);
    expect(temp.store.requireSkill('solo').format).toBe('file');
  });
});

describe('the backup routes', () => {
  const temp = useTempStore();
  let dir: string;
  let server: Server;
  let base: string;
  let apiKey: string;
  let signIn: SignInDeps;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-backup-'));
    await temp.store.importSkill({
      name: 'guide',
      format: 'dir',
      files: [{ path: 'SKILL.md', content: Buffer.from('---\ndescription: d\n---\n\nbody\n') }],
    });
    signIn = signInDeps(temp.db);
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
    await rm(dir, { recursive: true, force: true });
  });

  it('downloads the archive at the scope asked, and refuses a scope that is none', async () => {
    const response = await fetch(`${base}/api/backup?scope=skills`, { headers: { Authorization: `Bearer ${apiKey}` } });
    expect(response.status).toBe(HttpStatus.Ok);
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    expect(response.headers.get('Content-Disposition')).toContain('attachment; filename="mcp-skills-backup-skills-');
    const manifest = backupManifestSchema.parse(
      JSON.parse(
        Buffer.from(entryOf(entriesOf(Buffer.from(await response.arrayBuffer())), BACKUP_FILES.manifest)).toString(),
      ),
    );
    expect(manifest.scope).toBe('skills');

    const refused = await fetch(`${base}/api/backup?scope=whatever`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(refused.status).toBe(HttpStatus.BadRequest);
  });

  it('restores what is posted, as a report', async () => {
    const zip = await buildBackupZip(temp.store, 'all', SERVER_VERSION);
    const response = await fetch(`${base}/api/backup?replace=false`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/zip' },
      body: new Uint8Array(zip),
    });
    expect(response.status).toBe(HttpStatus.Ok);
    const report = await response.json();
    expect(report.skills.map((skill: { name: string; result: string }) => [skill.name, skill.result])).toEqual([
      ['getting-started', 'unchanged'],
      ['guide', 'unchanged'],
    ]);

    const garbage = await fetch(`${base}/api/backup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/zip' },
      body: Buffer.from('nope'),
    });
    expect(garbage.status).toBe(HttpStatus.BadRequest);

    const empty = await fetch(`${base}/api/backup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/zip' },
      body: new Uint8Array(0),
    });
    expect(empty.status).toBe(HttpStatus.BadRequest);
  });

  it('restores the settings for a person and the skills command, but not for another key', async () => {
    await temp.store.updateSettings({ authoringEnabled: false });
    const zip = new Uint8Array(await buildBackupZip(temp.store, 'all', SERVER_VERSION));
    const restoreAs = async (token: string) => {
      await temp.store.updateSettings({ authoringEnabled: true });
      const response = await fetch(`${base}/api/backup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
        body: zip,
      });
      expect(response.status).toBe(HttpStatus.Ok);
      return (await response.json()).settings;
    };

    expect(await restoreAs(apiKey)).toEqual({ result: 'skipped', detail: PEOPLE_ONLY });
    expect(temp.store.getSettings().authoringEnabled).toBe(true);

    expect(await restoreAs((await signInPerson(signIn.auth)).token)).toEqual({ result: 'applied' });
    expect(temp.store.getSettings().authoringEnabled).toBe(false);

    expect(await withCommandKey(temp.db, restoreAs)).toEqual({ result: 'applied' });
    expect(temp.store.getSettings().authoringEnabled).toBe(false);
  });

  it('refuses a caller with no credential, and the wrong one on each door', async () => {
    const open = await fetch(`${base}/api/backup`);
    expect(open.status).toBe(HttpStatus.Unauthorized);
    const localWithKey = await fetch(`${base}/local/backup`, { headers: { Authorization: `Bearer ${apiKey}` } });
    expect(localWithKey.status).toBe(HttpStatus.Unauthorized);
    const apiWithBridge = await fetch(`${base}/api/backup`, { headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` } });
    expect(apiWithBridge.status).toBe(HttpStatus.Unauthorized);

    const local = await fetch(`${base}/local/backup?scope=skills`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(local.status).toBe(HttpStatus.Ok);
  });

  it('serves the CLI’s HTTP helpers', async () => {
    const zip = await downloadBackupZip(`${base}/api/backup`, apiKey, 'all');
    expect(
      backupManifestSchema.parse(JSON.parse(Buffer.from(entryOf(entriesOf(zip), BACKUP_FILES.manifest)).toString()))
        .scope,
    ).toBe('all');
    const report = await uploadBackupZip(`${base}/api/backup`, apiKey, zip, false);
    expect(report.skills.every((skill) => skill.result === 'unchanged')).toBe(true);
    expect(backupReportLines(report).at(-1)).toContain('2 unchanged');
  });
});

describe('the CLI’s zip arguments', () => {
  it('takes --zip and --scope on an export', () => {
    const request = parseTransfer('export', ['--zip', 'out.zip']);
    expect(request).toMatchObject({ command: 'export', dir: undefined, zip: path.resolve('out.zip'), scope: 'all' });
    expect(parseTransfer('export', ['--zip', 'out.zip', '--scope', 'with-workspaces']).scope).toBe('with-workspaces');
  });

  it('refuses a scope on an import, a folder beside --zip, and --scope alone', () => {
    expect(() => parseTransfer('import', ['--zip', 'in.zip', '--scope', 'all'])).toThrow('scope from the archive');
    expect(() => parseTransfer('export', ['some-dir', '--zip', 'out.zip'])).toThrow('there is no folder');
    expect(() => parseTransfer('export', ['some-dir', '--scope', 'skills'])).toThrow(
      '--scope is for --zip exports only',
    );
    expect(() => parseTransfer('export', ['--zip', 'out.zip', '--scope', 'bogus'])).toThrow('no backup scope');
  });
});
