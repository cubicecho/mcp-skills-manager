import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { relations } from './relations.ts';

/** The committed migrations, in the server package's `drizzle/` folder, two levels up from `src/db/` or `dist/db/`. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** The Drizzle client: node-postgres in the server, PGlite in the bin, a `local` deployment and the tests, which run the same SQL. */
export type DB = PgAsyncDatabase<PgQueryResultHKT, typeof relations>;
/** The transaction a multi-row write runs in. */
export type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0];

/** A lock one server holds at a time, for work one of them does for all that share the database. */
export interface LeaderLock {
  /**
   * Takes the lock when it is free, or checks that this server still holds it.
   *
   * @returns True while this server holds it.
   */
  acquire(): Promise<boolean>;
  /** Gives it up, for another server to take. */
  release(): Promise<void>;
}

/** The lock of a database only this process opens: it always holds it. */
export const SOLE_LEADER: LeaderLock = Object.freeze({
  acquire: () => Promise.resolve(true),
  release: () => Promise.resolve(),
});

/** An open database, and what boot and shutdown do with it. */
export interface Database {
  db: DB;
  /** Where it is, for the boot log, with no password in it. */
  location: string;
  /** Applies the committed migrations, refusing a database a newer version has already migrated. */
  ensureSchema: () => Promise<void>;
  /**
   * Makes a lock one server holds at a time.
   *
   * @param key - A number no other lock in the database uses.
   */
  leaderLock: (key: number) => LeaderLock;
  /** Closes it once nothing writes to it. */
  close: () => Promise<void>;
}

/** Where drizzle records the migrations it has applied. */
const MIGRATIONS_TABLE = 'drizzle.__drizzle_migrations';

/**
 * Refuses a database that has migrations this version does not know, before anything is migrated.
 *
 * @param db - The database.
 * @param [migrationsFolder] - The migrations this version ships.
 * @throws When there are any, naming them.
 *
 * @remarks
 * An older server would misread the newer tables, and after a daemon crash an older stdio session may be the one that
 * starts its replacement.
 */
export async function requireKnownMigrations(db: DB, migrationsFolder = MIGRATIONS_FOLDER): Promise<void> {
  const [table] = await db
    .select({ isThere: sql<boolean>`to_regclass(${MIGRATIONS_TABLE}) is not null` })
    .from(sql`(select 1) as one`);
  if (table?.isThere !== true) {
    return;
  }
  const applied = await db.select({ name: sql<string | null>`name` }).from(sql.raw(MIGRATIONS_TABLE));
  const known = new Set(readMigrationFiles({ migrationsFolder }).map((migration) => migration.name));
  const unknown = applied.flatMap(({ name }) => (name === null || known.has(name) ? [] : [name]));
  if (unknown.length > 0) {
    throw new Error(
      `[db] The database was migrated by a newer version of mcp-skills-manager (${unknown.join(', ')}). ` +
        'Nothing was changed. Run that version or a later one.',
    );
  }
}
