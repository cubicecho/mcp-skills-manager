import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS_FOLDER, requireKnownMigrations } from './database.ts';
import { openLocalDatabase, openMemoryDatabase } from './pglite.ts';
import { requirePostgres } from './version.ts';

/** Making a database on disk takes seconds on a busy machine. */
const DISK_TEST_TIMEOUT_MS = 30_000;

describe('a database', { timeout: DISK_TEST_TIMEOUT_MS }, () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-db-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('keeps its rows, and can be migrated again by the same version', async () => {
    const first = await openLocalDatabase(dataDir);
    await first.ensureSchema();
    await first.db.execute(sql`insert into workspaces (name, slug) values ('Team', 'team')`);
    await first.close();
    expect(existsSync(path.join(dataDir, 'pg.lock'))).toBe(false);

    const second = await openLocalDatabase(dataDir);
    await second.ensureSchema();
    const rows = await second.db.select({ slug: sql<string>`slug` }).from(sql`workspaces`);
    expect(rows).toEqual([{ slug: 'team' }]);
    await second.close();
  });

  it('is refused when a newer version migrated it, with nothing changed', async () => {
    const database = openMemoryDatabase();
    await database.ensureSchema();
    await database.db.execute(
      sql`insert into drizzle.__drizzle_migrations (hash, created_at, name) values ('h', 1, '99990101000000_later')`,
    );
    await expect(database.ensureSchema()).rejects.toThrow('newer version of mcp-skills-manager (99990101000000_later)');
    await database.close();
  });

  it('is accepted when it has never been migrated', async () => {
    const database = openMemoryDatabase();
    await expect(requireKnownMigrations(database.db, MIGRATIONS_FOLDER)).resolves.toBeUndefined();
    await database.close();
  });

  it('is opened by one process at a time', async () => {
    const database = await openLocalDatabase(dataDir);
    await expect(openLocalDatabase(dataDir)).rejects.toThrow('is held by');
    await database.close();
  });

  it('is refused when another Postgres major made it, and the lock given up', async () => {
    await mkdir(path.join(dataDir, 'pg'));
    await writeFile(path.join(dataDir, 'pg/PG_VERSION'), '17\n');
    await expect(openLocalDatabase(dataDir)).rejects.toThrow('was made by Postgres 17');
    expect(existsSync(path.join(dataDir, 'pg.lock'))).toBe(false);
  });
});

describe('requirePostgres', () => {
  /** A database that says it is some version. */
  function saying(number: number) {
    const rows = [{ number, name: String(number) }];
    return { select: () => ({ from: () => Promise.resolve(rows) }) } as unknown as Parameters<
      typeof requirePostgres
    >[0];
  }

  it('refuses one that is too old, and warns of one newer than tested', async () => {
    await expect(requirePostgres(saying(170_006))).rejects.toThrow('too old');
    const log = vi.fn();
    await requirePostgres(saying(180_001), log);
    expect(log).not.toHaveBeenCalled();
    await requirePostgres(saying(190_000), log);
    expect(log).toHaveBeenCalledOnce();
  });
});
