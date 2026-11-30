import path from 'node:path';
import { DATABASE_DEFAULTS, EnvVar } from './core/defaults.ts';
import { connectTimeoutMs, databaseUrl } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { requirePostgres } from './db/version.ts';
import { waitForDatabase } from './db/wait.ts';
import { errorMessage } from './errors.ts';
import { startServer } from './serve.ts';
import { closeOnSignal } from './shutdown.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/**
 * Starts the HTTP server as the container runs it, on Postgres, and closes everything on SIGTERM or SIGINT.
 *
 * @remarks
 * `DATABASE_URL` is required, and PGlite is never loaded here. The data dir is `DATA_DIR`, else `./data`. A port
 * already in use ends the process with exit code 1. The bin (`cli.ts`) runs the same server on a local database.
 */
async function main(): Promise<void> {
  // First, so a server with no Postgres fails with a sentence before anything opens.
  const url = databaseUrl();
  const dataDir = path.resolve(process.env[EnvVar.DataDir] ?? './data');
  const database = openPostgres(url, { isProduction: process.env.NODE_ENV === PRODUCTION });
  try {
    await waitForDatabase(database.db, { connectTimeoutMs: connectTimeoutMs(DATABASE_DEFAULTS.connectTimeoutMs) });
  } catch (error) {
    throw new Error(`[db] Could not reach ${database.location}: ${causeOf(error)}`, { cause: error });
  }
  await requirePostgres(database.db);
  await database.ensureSchema();
  const server = await startServer({ database, dataDir, log: console.log });
  closeOnSignal([{ label: 'server', close: () => server.close() }], {
    on: (signal, listener) => process.on(signal, listener),
    exit: (code) => process.exit(code),
    log: console.log,
  });
}

/**
 * Says why a connection failed: Drizzle's own message only names the query.
 *
 * @param error - What was thrown.
 * @returns The driver's message, when there is one.
 */
function causeOf(error: unknown): string {
  return error instanceof Error && error.cause !== undefined ? causeOf(error.cause) : errorMessage(error);
}

main().catch((err: unknown) => {
  const reason = causeOf(err);
  const isCauseNew = errorMessage(err).includes(reason) === false;
  console.error(`Fatal startup error: ${errorMessage(err)}${isCauseNew ? `: ${reason}` : ''}`);
  process.exit(1);
});
