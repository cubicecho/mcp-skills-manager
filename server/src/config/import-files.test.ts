import { existsSync } from 'node:fs';
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_FOLDER } from '../db/database.ts';
import { openMemoryDatabase } from '../db/pglite.ts';
import { settings } from '../db/tables/settings.ts';
import { createApp } from '../http/app.ts';
import { signInDeps, signInPerson } from '../test/sign-in.ts';
import { useTestDb } from '../test/test-db.ts';
import { versionsOf } from '../test/versions.ts';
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

  it.runIf(process.getuid?.() !== 0)('is refused, with nothing imported, while a file cannot be read', async () => {
    const unreadable = at('skills', 'review', 'references', 'checklist.md');
    await chmod(unreadable, 0);
    await expect(start()).rejects.toThrow(`Cannot read ${unreadable} as user`);
    await expect(start()).rejects.toThrow('chown -R');
    expect(await readSettings(database.db)).toBeNull();
    expect(existsSync(at('config', 'settings.json'))).toBe(true);
    await chmod(unreadable, 0o644);
    await start();
    expect(store.getSkill('review')?.files.map((file) => file.path)).toContain('references/checklist.md');
  });

  it('serves the same settings, workspaces, usage and skills, and drops the token unread', async () => {
    await start();
    expect(store.getSettings()).toEqual({
      port: 4100,
      authoringEnabled: true,
      disabledAuthoringTools: ['delete_skill', 'not_a_tool'],
      skillToolMode: 'loader',
      httpLiveUpdates: true,
      lanAdvertise: false,
    });
    expect(store.getWorkspaces()).toEqual([
      { id: expect.any(String), version: 1, name: 'Misnamed', slug: 'misnamed', enabled: false, skills: [] },
      {
        id: expect.any(String),
        version: 1,
        name: 'Team',
        slug: 'team',
        enabled: true,
        description: 'The team’s skills',
        skills: ['review', 'release'],
        skillToolMode: 'per-skill',
      },
    ]);
    expect(store.getUsage('review')).toEqual({ count: 7, lastUsedAt: '2026-11-01T10:00:00.000Z' });
    expect(store.getUsage('release')).toEqual({ count: 2, lastUsedAt: null });
    expect(store.getSkills().map((skill) => skill.name)).toEqual(['release', 'review']);

    // The old token opens nothing, and is nowhere.
    const signIn = signInDeps(database.db);
    const app = createApp({ db: database.db, store, port: 4100, appDistDir: at('no-app'), ...signIn });
    for (const path of ['/api/transfer', '/mcp']) {
      const answer = await request(app).get(path).set('Authorization', 'Bearer fixture-token');
      expect([path, answer.status]).toEqual([path, 401]);
    }
    expect(JSON.stringify(await database.db.select().from(settings))).not.toContain('fixture-token');
    for (const method of ['log', 'warn', 'error'] as const) {
      expect(JSON.stringify(vi.mocked(console[method]).mock.calls)).not.toContain('fixture-token');
    }
  });

  it('quotes nothing of settings that are no JSON, which hold a token', async () => {
    await writeFile(at('config/settings.json'), '{ "authToken": "fixture-token" "port": 1 }');
    const failure = await start().catch((error: unknown) => error);
    expect(inspect(failure, { depth: null })).toContain('settings.json is not valid JSON');
    expect(inspect(failure, { depth: null })).not.toContain('fixture-token');
  });

  it('keeps what it imported as *.imported, and leaves what it could not', async () => {
    const before = await readFile(at('config/settings.json'), 'utf8');
    await start();
    expect(await readFile(at('config/settings.json.imported'), 'utf8')).toBe(before);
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
      `[db] imported settings, 2 workspaces, usage of 2 skills, 2 skills from ${dataDir}; the files are kept as *.imported`,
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

  it('leaves a mark that stops an older version, which is never read or warned of', async () => {
    await start();
    const settingsFile = at('config', 'settings.json');
    const mark = await readFile(settingsFile, 'utf8');
    // What 4.x does with it, and says.
    expect(() => JSON.parse(mark)).toThrow('"upgraded to 5.x" is not valid JSON');
    await store.close();
    vi.mocked(console.warn).mockClear();
    await start();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining(settingsFile));
    expect(await readFile(settingsFile, 'utf8')).toBe(mark);
    // As with a new database beside the old data dir.
    await store.close();
    await database.db.delete(settings);
    await start();
    expect(await readSettings(database.db)).not.toBeNull();
  });

  it.runIf(process.getuid?.() !== 0)('starts beside a settings.json of an older version it cannot read', async () => {
    await start();
    await store.close();
    const settingsFile = at('config', 'settings.json');
    await writeFile(settingsFile, '{}');
    await chmod(settingsFile, 0);
    await start();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`ignoring ${settingsFile}`));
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
    expect(other.getSettings().port).toBe(4100);
    await other.close();
  });

  it('starts an empty data dir with defaults and the starter content', async () => {
    await rm(dataDir, { recursive: true });
    await mkdir(dataDir);
    await start();
    expect(store.getWorkspaces().map((workspace) => workspace.slug)).toEqual(['examples']);
    expect(await readdir(dataDir, { recursive: true })).toEqual(['config', 'config/settings.json']);
  });

  it('moves the skills in, with their files and settings, and keeps the folder beside as skills.imported', async () => {
    await start();
    expect(store.getSkill('release')).toMatchObject({ format: 'file', description: 'Cut a release', global: false });
    expect(store.getSkill('review')).toMatchObject({ format: 'dir', tags: ['code'], version: 1 });
    const file = await store.readSupportingFile('review', 'references/checklist.md');
    expect(file.content).toBe(await readFile(path.join(FIXTURE, 'skills/review/references/checklist.md'), 'utf8'));
    expect(existsSync(at('skills'))).toBe(false);
    expect(existsSync(at('skills.imported/release.md'))).toBe(true);
    expect(existsSync(at('skills.imported/review/references/checklist.md'))).toBe(true);
  });

  it('leaves where it is, and names, what is no skill it can keep', async () => {
    await mkdir(at('skills/Bad Folder'));
    await writeFile(at('skills/Bad Folder/SKILL.md'), '---\ndescription: no valid name\n---\n\nkept\n');
    await writeFile(at('skills/binary.md'), Buffer.from([0x23, 0, 0xff]));
    await writeFile(at('skills/zz-release.md'), '---\nname: release\n---\n\nsecond of its name\n');
    await writeFile(at('skills/notes.txt'), 'not a skill');
    await symlink('/etc/hostname', at('skills/review/link'));
    await start();
    expect(store.getSkills().map((skill) => skill.name)).toEqual(['release', 'review']);
    for (const entry of ['Bad Folder/SKILL.md', 'binary.md', 'zz-release.md', 'notes.txt']) {
      expect(existsSync(at('skills', entry)), entry).toBe(true);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(`[db] not importing ${at('skills', entry.replace('/SKILL.md', ''))}`),
      );
    }
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('without "link"'));
    expect((await lstat(at('skills.imported/review/link'))).isSymbolicLink()).toBe(true);
    await store.close();

    await start();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`[db] ignoring ${at('skills')}`));
    expect(store.getSkills()).toHaveLength(2);
  });

  it('keeps what survives a round trip: odd names, unknown keys, loose spellings', async () => {
    await mkdir(at('skills/PDF-Forms/scripts'), { recursive: true });
    await writeFile(
      at('skills/PDF-Forms/SKILL.md'),
      '---\nname: pdf-forms\ndescription: 123\nreadonly: yes\ntags: alpha, beta ,alpha\nauthor: ada\n---\n\n# Forms\n',
    );
    await writeFile(at('skills/PDF-Forms/scripts/fill.py'), 'print(1)');
    await mkdir(at('skills/PDF-Forms/empty'));
    await start();
    const skill = store.getSkill('pdf-forms');
    expect(skill).toMatchObject({ readOnly: true, tags: ['alpha', 'beta'], path: 'pdf-forms/SKILL.md' });
    const bundle = await store.readBundle('pdf-forms');
    expect(bundle.document).toContain('author: ada');
    expect(bundle.folders).toEqual(['empty']);
    expect(bundle.files).toEqual([{ path: 'scripts/fill.py', content: Buffer.from('print(1)'), executable: false }]);
  });

  it('keeps which files are executable, unless the folder’s permissions mean nothing', async () => {
    for (const name of ['modes', 'share']) {
      await mkdir(at('skills', name));
      await writeFile(at('skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n\nb\n`);
      await writeFile(at('skills', name, 'run.sh'), 'x', { mode: 0o755 });
      await writeFile(at('skills', name, 'plain.md'), 'x');
    }
    await chmod(at('skills/share/SKILL.md'), 0o755);
    await start();
    const executable = (name: string) =>
      store.requireSkill(name).files.flatMap((file) => (file.executable === true ? [file.path] : []));
    expect([executable('modes'), executable('share')]).toEqual([['run.sh'], []]);
  });

  it('names the skill and the key of each frontmatter value it cannot keep, never the value', async () => {
    const write = (name: string, frontmatter: string) =>
      writeFile(at('skills', `${name}.md`), `---\n${frontmatter}\n---\n\nb\n`);
    await write('typed', 'name: typed\ndescription: 12345\nglobal: s3cret\nlicense: [s3cret]\nkept: 1');
    await write('formed', 'name: s3cret Name\nreadonly: s3cret\nweight: .nan');
    await write('linked', 'source: { repo: "https://example.com/r.git", syncedAt: s3cret, token: s3cret }');
    await write('listed', '- s3cret');
    await start();
    const lines = vi.mocked(console.warn).mock.calls.flat().map(String);
    const keys = (name: string) =>
      lines.flatMap((line) => line.match(new RegExp(`skill "${name}" without the value of "(.*)" as`))?.[1] ?? []);
    expect(keys('typed').sort()).toEqual(['description', 'global', 'license']);
    expect(keys('formed').sort()).toEqual(['name', 'readonly', 'weight']);
    expect(keys('linked').sort()).toEqual(['source.syncedAt', 'source.token']);
    expect(keys('listed')).toEqual(['(the whole frontmatter)']);
    expect(keys('review')).toEqual([]);
    expect(lines.join('\n')).not.toMatch(/s3cret|12345/);
    expect(store.getSkill('typed')?.frontmatter).toMatchObject({ kept: 1 });
  });

  it('still starts when the skills cannot be moved, and does not import them again', async () => {
    await chmod(at('skills'), READ_ONLY_DIR);
    try {
      await start();
      await store.deleteSkill('review');
      await store.close();
      await start();
    } finally {
      await chmod(at('skills'), WRITABLE_DIR);
    }
    expect(store.getSkills().map((skill) => skill.name)).toEqual(['release']);
  });
});

/** It makes a database of its own and migrates it twice. */
const OWN_DATABASE_TIMEOUT_MS = 30_000;

describe('the first start on a database the version before made', { timeout: OWN_DATABASE_TIMEOUT_MS }, () => {
  it('imports the skills, and keeps the memberships and usage of those there are', async () => {
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    const dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-upgrade-'));
    await cp(path.join(FIXTURE, 'skills'), path.join(dataDir, 'skills'), { recursive: true });
    const [first = ''] = (await readdir(MIGRATIONS_FOLDER)).sort();
    await cp(path.join(MIGRATIONS_FOLDER, first), path.join(dataDir, 'drizzle', first), { recursive: true });
    const database = openMemoryDatabase();
    await migrate(drizzle({ client: database.client }), { migrationsFolder: path.join(dataDir, 'drizzle') });
    await database.client.exec(`
      insert into settings (auth_token, port) values ('old-token', 4200);
      insert into workspaces (name, slug) values ('Team', 'team');
      insert into workspace_skills (workspace_id, skill_name, position)
        select id, n, p from workspaces, (values ('review', 0), ('ghost', 1), ('release', 2)) as s (n, p);
      insert into skill_usage (skill_name, count) values ('review', 7), ('ghost', 1);
    `);

    await database.ensureSchema();
    const store = new ConfigStore({ db: database.db, dataDir });
    await store.init();
    expect(store.getSettings().port).toBe(4200);
    expect(store.getSkills().map(({ name, description }) => [name, description])).toEqual([
      ['release', 'Cut a release'],
      ['review', 'Review a change'],
    ]);
    expect(store.getWorkspace('team')?.skills).toEqual(['review', 'release']);
    expect(store.getUsage('review').count).toBe(7);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('are not there: ghost'));
    expect(existsSync(path.join(dataDir, 'skills.imported/release.md'))).toBe(true);

    await store.close();
    await database.close();
    await rm(dataDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
});

/** The last migration of the version before sign-in. */
const LAST_BEFORE_SIGN_IN = 'workspace_versions';

describe('a database from before sign-in', { timeout: OWN_DATABASE_TIMEOUT_MS }, () => {
  it('keeps everything but the token and whether one was asked for', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'mcp-skills-upgrade-'));
    const migrations = (await readdir(MIGRATIONS_FOLDER)).sort();
    const last = migrations.findIndex((name) => name.endsWith(LAST_BEFORE_SIGN_IN));
    for (const name of migrations.slice(0, last + 1)) {
      await cp(path.join(MIGRATIONS_FOLDER, name), path.join(folder, name), { recursive: true });
    }
    const database = openMemoryDatabase();
    await migrate(drizzle({ client: database.client }), { migrationsFolder: folder });
    await database.client.exec(`
      insert into settings (auth_token, auth_enabled, port, lan_advertise, skills_imported_at)
        values ('old-token', false, 4300, true, now());
      insert into skills (name, body, version) values ('review', 'the body', 3);
      insert into skill_versions (skill_id, version, change, format, description, body, tags, frontmatter, saved_at)
        select id, 2, 'edited', 'file', '', 'before', '[]', '{}', now() from skills;
      insert into workspaces (name, slug) values ('Team', 'team');
      insert into workspace_skills (workspace_id, skill_id, position)
        select workspaces.id, skills.id, 0 from workspaces, skills;
      insert into skill_usage (skill_id, count) select id, 7 from skills;
    `);

    await database.ensureSchema();
    const store = new ConfigStore({ db: database.db, dataDir: folder });
    await store.init();
    expect(store.getSettings()).toMatchObject({ port: 4300, lanAdvertise: true });
    expect(store.requireSkill('review')).toMatchObject({ version: 3, body: 'the body' });
    expect(await versionsOf({ db: database.db, store }, 'review')).toMatchObject([{ version: 2 }]);
    expect(store.getWorkspace('team')?.skills).toEqual(['review']);
    expect(store.getUsage('review').count).toBe(7);
    const columns = await database.client.query(
      "select column_name from information_schema.columns where table_name = 'settings' and column_name in ('auth_token', 'auth_enabled')",
    );
    expect(columns.rows).toEqual([]);

    // Nobody has an account yet, so the first to sign in runs it.
    const { auth } = signInDeps(database.db);
    await signInPerson(auth, 'first@example.com');
    const { rows } = await database.client.query('select email, role from users');
    expect(rows).toEqual([{ email: 'first@example.com', role: 'admin' }]);
    await store.close();
    await database.close();
    await rm(folder, { recursive: true, force: true });
  });
});
