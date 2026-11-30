import { sql } from 'drizzle-orm';
import { MIN_POSTGRES_MAJOR, TESTED_POSTGRES_MAJOR } from './consts.ts';
import type { DB } from './database.ts';

/** `server_version_num` is the major times this, plus the minor. */
const VERSION_NUM_PER_MAJOR = 10_000;

/**
 * Refuses a Postgres the server cannot run on, before anything is migrated.
 *
 * @param db - The database.
 * @param [log] - Called with a warning when it is newer than this version is tested on.
 * @returns Resolves once it is known to be good enough.
 * @throws Error when it is too old.
 */
export async function requirePostgres(
  db: Pick<DB, 'select'>,
  log: (message: string) => void = console.warn,
): Promise<void> {
  const [server] = await db
    .select({
      number: sql<number>`current_setting('server_version_num')::int`,
      name: sql<string>`current_setting('server_version')`,
    })
    .from(sql`(select 1) as one`);
  if (server === undefined) {
    throw new Error('[db] Postgres did not say which version it is');
  }
  const major = Math.floor(server.number / VERSION_NUM_PER_MAJOR);
  if (major < MIN_POSTGRES_MAJOR) {
    throw new Error(
      `[db] Postgres ${server.name} is too old: ${MIN_POSTGRES_MAJOR} or later is needed. Nothing was changed.`,
    );
  }
  if (major > TESTED_POSTGRES_MAJOR) {
    log(`[db] Postgres ${server.name} is newer than ${TESTED_POSTGRES_MAJOR}, which this version is tested on`);
  }
}
