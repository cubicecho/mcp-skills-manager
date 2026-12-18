import { requiresSsl } from '@cubicecho/server-kit/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { type Database, type LeaderLock, MIGRATIONS_FOLDER, requireKnownMigrations } from './database.ts';
import { relations } from './relations.ts';

/** The advisory lock held while migrating: an arbitrary number no other lock in the database uses. */
const MIGRATION_LOCK = 4_203_601;

/** Options for {@link openPostgres}. */
export interface OpenOptions {
  /** Whether TLS is forced on for a remote host. */
  isProduction: boolean;
}

/**
 * Builds the node-postgres pool settings for a URL: TLS forced on in production for a host the internet could reach.
 *
 * @param connectionString - A postgres:// URL.
 * @param options - How to open it.
 * @returns The pool config.
 */
export function poolConfig(connectionString: string, options: OpenOptions): pg.PoolConfig {
  const mustForceSsl = options.isProduction && requiresSsl(connectionString);
  return { connectionString, ...(mustForceSsl ? { ssl: true } : {}) };
}

/**
 * Opens the server's Postgres. Nothing connects until the first query, so boot waits for it with `waitForDatabase`.
 *
 * @param connectionString - A postgres:// URL, already checked by `databaseTarget`.
 * @param options - How to open it.
 * @returns The database, not yet migrated.
 */
export function openPostgres(connectionString: string, options: OpenOptions): Database {
  const pool = new pg.Pool(poolConfig(connectionString, options));
  // An idle connection Postgres drops (a restart) is an event with no listener otherwise, which ends the process.
  pool.on('error', (error) => console.error(`[db] lost an idle connection: ${error.message}`));
  const db = drizzle({ client: pool, relations });
  const url = new URL(connectionString);
  return {
    db,
    location: `postgres ${url.hostname}${url.pathname}`,
    ensureSchema: () =>
      withMigrationLock(pool, async () => {
        await requireKnownMigrations(db);
        await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
      }),
    leaderLock: (key) => advisoryLock(pool, key),
    close: () => pool.end(),
  };
}

/**
 * Makes a lock one server holds at a time: a session's advisory lock, on a connection kept for it. Postgres gives it
 * up when that connection ends, also when the server holding it dies.
 *
 * @param pool - The pool; the holder keeps one of its connections while it holds the lock.
 * @param key - The lock's number.
 * @returns The lock.
 */
function advisoryLock(pool: pg.Pool, key: number): LeaderLock {
  let held: pg.PoolClient | null = null;
  /** Closes the connection that holds the lock, which gives it up. */
  const drop = (): void => {
    const client = held;
    held = null;
    client?.release(true);
  };
  return {
    acquire: async () => {
      if (held !== null) {
        try {
          await held.query('select 1');
          return true;
        } catch {
          drop();
        }
      }
      const client = await pool.connect();
      // Without a listener, the connection breaking while it is kept would end the process.
      const onError = (error: Error): void => {
        console.error(`[db] lost the connection holding lock ${key}: ${error.message}`);
        if (held === client) {
          drop();
        }
      };
      client.on('error', onError);
      try {
        const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [key]);
        if (rows[0]?.locked === true) {
          held = client;
          return true;
        }
        client.off('error', onError);
        client.release();
        return false;
      } catch (error) {
        client.release(true);
        throw error;
      }
    },
    release: () => {
      drop();
      return Promise.resolve();
    },
  };
}

/**
 * Runs `use` while no other server migrates this database. Drizzle takes no lock of its own, so two that start
 * together on an empty one would collide.
 *
 * @param pool - The pool; one connection holds the lock.
 * @param use - What to run.
 */
async function withMigrationLock(pool: pg.Pool, use: () => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await use();
  } finally {
    // Closing the connection gives the lock up, also when it broke meanwhile.
    client.release(true);
  }
}
