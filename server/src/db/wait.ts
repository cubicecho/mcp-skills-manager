import { setTimeout as sleep } from 'node:timers/promises';
import { errorCode } from '@cubicecho/server-kit/db';
import { sql } from 'drizzle-orm';
import { DATABASE_DEFAULTS, type DatabaseSettings } from '../core/defaults.ts';

/**
 * What a database that is still starting looks like from here: nothing is listening, the name does not resolve yet,
 * or Postgres says so itself (57P03, "the database system is starting up"). Anything else is a real failure.
 */
const RETRYABLE_CODES: readonly string[] = [
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  '57P03',
];

/**
 * What node-postgres says, with no code, when a Postgres that is still starting hangs up during the handshake. The
 * kit's `waitForDatabase` gives up on it, which is why this one is here.
 */
const HUNG_UP = 'Connection terminated unexpectedly';

/** The least a database has to do for boot to ask whether it is up. */
export interface Queryable {
  execute: (query: ReturnType<typeof sql>) => Promise<unknown>;
}

/**
 * Tells whether Postgres hung up, as it does while a container's first start restarts it.
 *
 * @param error - Whatever was thrown.
 * @returns True when it or its cause says so.
 */
function hasHungUp(error: unknown): boolean {
  return error instanceof Error && (error.message === HUNG_UP || hasHungUp(error.cause));
}

/**
 * Resolves once Postgres answers a query, retrying with capped backoff while it is still starting: after a host
 * reboot, in a compose stack, on a NAS. The server always calls it; the bin and tests do not (PGlite is up once it is constructed).
 *
 * @param db - Anything that can run a query.
 * @param [overrides] - Settings that replace the defaults. Boot passes the connect timeout from the environment.
 * @param [log] - Where each retry is reported.
 * @param [nowMs] - Reads the clock, in ms since the epoch.
 * @returns Resolves once connected.
 * @throws At once for a failure waiting will not cure (a wrong password, a missing database), or with the last error
 * once the time is up.
 */
export async function waitForDatabase(
  db: Queryable,
  overrides: Partial<DatabaseSettings> = {},
  log: (message: string) => void = console.warn,
  nowMs: () => number = Date.now,
): Promise<void> {
  const settings = { ...DATABASE_DEFAULTS, ...overrides };
  const deadline = nowMs() + settings.connectTimeoutMs;
  let delayMs = settings.firstRetryDelayMs;
  for (;;) {
    try {
      await db.execute(sql`select 1`);
      return;
    } catch (error) {
      const code = errorCode(error) ?? (hasHungUp(error) ? HUNG_UP : undefined);
      const isWorthWaiting = code !== undefined && (code === HUNG_UP || RETRYABLE_CODES.includes(code));
      const isOutOfTime = nowMs() + delayMs > deadline;
      if (isWorthWaiting === false || isOutOfTime) {
        throw error;
      }
      log(`[db] Postgres is not answering yet (${code}). Trying again in ${delayMs} ms.`);
      await sleep(delayMs);
      delayMs = Math.min(delayMs * settings.retryBackoffFactor, settings.maxRetryDelayMs);
    }
  }
}
