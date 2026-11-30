import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.ts';
import { useTestDb } from '../test/test-db.ts';
import { readSettings, readUsage, readWorkspaces } from './records.ts';
import { ConfigStore } from './store.ts';

// The first start of this version on a data dir an older one wrote.

/** A data dir as 4.5.0 left it, with hand edits: unknown keys, a misnamed file, a repeated slug and broken entries. */
const FIXTURE = path.join(import.meta.dirname, '../test/fixtures/data-dir');
/** A directory nothing can be renamed in. */
const READ_ONLY_DIR = 0o555;
const WRITABLE_DIR = 0o755;

describe('the first start on an old data dir', () => {
  const database = useTestDb();
  let dataDir: string;
  let store: ConfigStore;

  beforeEach(async () => {
    vi.stubEnv('SECURE_LOCAL_NET', '');
    vi.stubEnv('MCP_SKILLS_TOKEN', undefined);
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-import-'));
    await cp(FIXTURE, dataDir, { recursive: true });
  });

  afterEach(async () => {
    await store?.close();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** Starts a store on the data dir. */
  async function start(): Promise<void> {
    store = new ConfigStore({ db: database.db, dataDir });
    await store.init();
  }

  const at = (...parts: string[]) => path.join(dataDir, ...parts);

  it('serves the same settings, workspaces, usage and skills, over the same token', async () => {
    await start();
    expect(store.getSettings()).toEqual({
      port: 4100,
      authToken: 'fixture-token',
      authEnabled: true,
      authoringEnabled: true,
      disabledAuthoringTools: ['delete_skill', 'not_a_tool'],
      skillToolMode: 'loader',
      httpLiveUpdates: true,
      lanAdvertise: false,
    });
    expect(store.getWorkspaces()).toEqual([
      { name: 'Misnamed', slug: 'misnamed', enabled: false, skills: [] },
      {
        name: 'Team',
        slug: 'team',
        enabled: true,
        description: 'The team’s skills',
        skills: ['review', 'ghost', 'release'],
        skillToolMode: 'per-skill',
      },
    ]);
    expect(store.getUsage('review')).toEqual({ count: 7, lastUsedAt: '2026-11-01T10:00:00.000Z' });
    expect(store.getUsage('release')).toEqual({ count: 2, lastUsedAt: null });
    expect(store.getSkills().map((skill) => skill.name)).toEqual(['release', 'review']);

    const app = buildApp({ store, port: 4100, appDistDir: at('no-app') });
    expect((await request(app).get('/api/status')).status).toBe(401);
    const status = await request(app).get('/api/status').set('Authorization', 'Bearer fixture-token');
    expect(status.body).toMatchObject({ skillCount: 2, workspaceCount: 2 });
  });

  it('keeps what it imported as *.imported, and leaves what it could not', async () => {
    const settings = await readFile(at('config/settings.json'), 'utf8');
    await start();
    expect(await readFile(at('config/settings.json.imported'), 'utf8')).toBe(settings);
    for (const file of ['config/workspaces/team.json', 'config/workspaces/odd-name.json', 'usage.json']) {
      expect(existsSync(at(file)), file).toBe(false);
      expect(existsSync(at(`${file}.imported`)), file).toBe(true);
    }
    for (const file of ['config/workspaces/broken.json', 'config/workspaces/zz-team.json']) {
      expect(existsSync(at(file)), file).toBe(true);
    }
  });

  it('says once what it imported', async () => {
    await start();
    const lines = vi
      .mocked(console.error)
      .mock.calls.flat()
      .filter((line) => String(line).includes('imported settings'));
    expect(lines).toEqual([
      `[db] imported settings, 2 workspaces, usage of 2 skills from ${dataDir}; the files are kept as *.imported`,
    ]);
  });

  it('imports once: a later file is ignored with a warning, and changes since survive', async () => {
    await start();
    await store.updateSettings({ lanAdvertise: true });
    await store.deleteWorkspace('misnamed');
    await store.close();
    await writeFile(at('config/settings.json'), JSON.stringify({ port: 9999 }));

    await start();
    expect(store.getSettings()).toMatchObject({ port: 4100, lanAdvertise: true });
    expect(store.getWorkspace('misnamed')).toBeUndefined();
    expect(existsSync(at('config/settings.json'))).toBe(true);
    expect(console.warn).toHaveBeenCalledWith(
      `[db] ignoring ${at('config/settings.json')}: settings, workspaces and usage are in the database`,
    );
  });

  it('stores nothing and keeps every file when settings.json is invalid', async () => {
    await writeFile(at('config/settings.json'), '{ "port": "nope" }');
    await expect(start()).rejects.toThrow('settings.json failed validation');
    expect(await readSettings(database.db)).toBeNull();
    expect(existsSync(at('config/workspaces/team.json'))).toBe(true);
  });

  it('stores nothing and keeps every file when the import fails part-way', async () => {
    // A name Postgres cannot hold, which the file’s schema allows: refused after the settings row is in.
    await writeFile(
      at('config/workspaces/zzz.json'),
      JSON.stringify({ name: `bad${String.fromCharCode(0)}name`, slug: 'zzz' }),
    );
    await expect(start()).rejects.toThrow();
    expect(await readSettings(database.db)).toBeNull();
    expect(await readWorkspaces(database.db)).toEqual([]);
    expect((await readUsage(database.db)).size).toBe(0);
    expect(existsSync(at('config/settings.json'))).toBe(true);
  });

  it('still starts when the files cannot be renamed', async () => {
    await chmod(at('config'), READ_ONLY_DIR);
    try {
      await start();
    } finally {
      await chmod(at('config'), WRITABLE_DIR);
    }
    expect(store.getSettings().port).toBe(4100);
    expect(existsSync(at('config/settings.json'))).toBe(true);
  });

  it('imports once when two servers start on it together', async () => {
    const other = new ConfigStore({ db: database.db, dataDir });
    await Promise.all([start(), other.init()]);
    expect((await readWorkspaces(database.db)).map((workspace) => workspace.slug).sort()).toEqual(['misnamed', 'team']);
    expect(other.getSettings().authToken).toBe('fixture-token');
    await other.close();
  });

  it('starts an empty data dir with defaults, a token and the starter content', async () => {
    await rm(dataDir, { recursive: true });
    await mkdir(dataDir);
    await start();
    expect(store.getSettings().authToken).toMatch(/^[0-9a-f]{64}$/);
    expect((await readSettings(database.db))?.authToken).toBe(store.getSettings().authToken);
    expect(store.getWorkspaces().map((workspace) => workspace.slug)).toEqual(['examples']);
    expect(existsSync(at('config'))).toBe(false);
  });
});
