import { sql } from 'drizzle-orm';
import { HTTP_DEFAULTS } from '../core/defaults.ts';
import { loggableError } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import type { DB } from '../db/database.ts';

/** What /healthz answers. */
export interface Health {
  ok: boolean;
  version: string;
}

/**
 * Asks the database whether it answers.
 *
 * @param db - The database.
 * @param [timeoutMs] - How long it may take.
 * @returns The health; the reason it is not ok is logged, not answered, since anyone may ask.
 */
export async function checkHealth(db: Pick<DB, 'execute'>, timeoutMs = HTTP_DEFAULTS.healthTimeoutMs): Promise<Health> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([db.execute(sql`select 1`), late]);
    return { ok: true, version: SERVER_VERSION };
  } catch (error) {
    console.error('[db] not healthy:', loggableError(error));
    return { ok: false, version: SERVER_VERSION };
  } finally {
    clearTimeout(timer);
  }
}
