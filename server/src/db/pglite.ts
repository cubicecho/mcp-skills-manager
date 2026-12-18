// The bin (cli.ts), the tests, and a deployed server started with DATABASE_URL=local import this.
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { TESTED_POSTGRES_MAJOR } from './consts.ts';
import { lockDataDir } from './data-dir-lock.ts';
import { type Database, MIGRATIONS_FOLDER, requireKnownMigrations, SOLE_LEADER } from './database.ts';
import { relations } from './relations.ts';

/** The mode of a folder only its owner opens. */
const OWNER_ONLY = 0o700;

/** A PGlite instance, when the caller needs it beside the database. */
export interface PgliteDatabase extends Database {
  client: PGlite;
}

/**
 * Wraps a PGlite instance.
 *
 * @param client - The instance.
 * @param location - Where it is, for the boot log.
 * @returns The database, not yet migrated.
 */
function wrap(client: PGlite, location: string): PgliteDatabase {
  const db = drizzle({ client, relations });
  return {
    client,
    db,
    location,
    ensureSchema: async () => {
      await requireKnownMigrations(db);
      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    },
    // The data dir's lock, or memory, already keeps every other process out.
    leaderLock: () => SOLE_LEADER,
    close: () => client.close(),
  };
}

/**
 * Opens a database in memory, for tests.
 *
 * @returns The database, not yet migrated.
 */
export function openMemoryDatabase(): PgliteDatabase {
  return wrap(new PGlite('memory://'), 'PGlite memory://');
}

/**
 * Opens the local bin's database, `<dataDir>/pg`, holding a lock so no second process opens it.
 *
 * @param dataDir - The data dir.
 * @returns The database, not yet migrated; closing it gives the lock up. Throws when another process has it open, or
 * when another Postgres major made it.
 */
export async function openLocalDatabase(dataDir: string): Promise<Database> {
  const dir = path.join(dataDir, 'pg');
  await mkdir(dataDir, { recursive: true });
  const lock = await lockDataDir(`${dir}.lock`);
  try {
    await requireSameMajor(dir);
    // It holds sessions, so it is its owner's alone.
    await mkdir(dir, { recursive: true, mode: OWNER_ONLY });
    await chmod(dir, OWNER_ONLY);
    const client = await PGlite.create(dir);
    const database = wrap(client, `PGlite ${dir}`);
    return {
      ...database,
      close: async () => {
        await client.close();
        await lock.release();
      },
    };
  } catch (error) {
    await lock.release();
    throw error;
  }
}

/**
 * Refuses a database another Postgres major made, which PGlite cannot read.
 *
 * @param dir - The database's folder; a missing one is fine.
 */
async function requireSameMajor(dir: string): Promise<void> {
  const file = path.join(dir, 'PG_VERSION');
  if (existsSync(file) === false) {
    return;
  }
  const major = (await readFile(file, 'utf8')).trim();
  if (major !== String(TESTED_POSTGRES_MAJOR)) {
    throw new Error(
      `[db] ${dir} was made by Postgres ${major}, and this version runs ${TESTED_POSTGRES_MAJOR}. Nothing was changed.`,
    );
  }
}
