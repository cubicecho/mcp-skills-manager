import path from 'node:path';
import { isPrivateHost } from '@cubicecho/server-kit/db';
import { Access } from './auth/access.ts';
import {
  appUrl,
  authSecret,
  isPublicLocalNetMeant,
  isSecureLocalNet,
  oidcProvider,
  trustProxy,
} from './core/config.ts';
import { DATABASE_DEFAULTS, EnvVar } from './core/defaults.ts';
import { errorMessage, loggableError } from './core/errors.ts';
import { connectTimeoutMs, databaseUrl } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { requirePostgres } from './db/version.ts';
import { waitForDatabase } from './db/wait.ts';
import { type SignInOptions, startServer } from './http/serve.ts';
import { closeOnSignal } from './http/shutdown.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/**
 * Starts the HTTP server as the container runs it, on Postgres, and closes everything on SIGTERM or SIGINT.
 *
 * @remarks
 * `DATABASE_URL` and `BETTER_AUTH_SECRET` are required, and PGlite is never loaded here. The data dir is `DATA_DIR`, else `./data`. A port
 * already in use ends the process with exit code 1. The bin (`cli.ts`) runs the same server on a local database.
 */
async function main(): Promise<void> {
  // First, so a server with no Postgres fails with a sentence before anything opens.
  const url = databaseUrl();
  const signIn = signInOptions();
  const trustedProxies = trustProxy();
  const dataDir = path.resolve(process.env[EnvVar.DataDir] ?? './data');
  const database = openPostgres(url, { isProduction: process.env.NODE_ENV === PRODUCTION });
  try {
    await waitForDatabase(database.db, { connectTimeoutMs: connectTimeoutMs(DATABASE_DEFAULTS.connectTimeoutMs) });
  } catch (error) {
    throw new Error(`[db] Could not reach ${database.location}: ${causeOf(error)}`, { cause: error });
  }
  await requirePostgres(database.db);
  await database.ensureSchema();
  const server = await startServer({
    database,
    dataDir,
    signIn,
    trustProxy: trustedProxies,
    log: console.log,
  });
  closeOnSignal([{ label: 'server', close: () => server.close() }], {
    on: (signal, listener) => process.on(signal, listener),
    exit: (code) => process.exit(code),
    log: console.log,
  });
}

/**
 * Reads how people and agents get in, refusing what would let the wrong ones in.
 *
 * @returns The options.
 */
function signInOptions(): SignInOptions {
  const isTrusted = isSecureLocalNet();
  // Read early for its own checks; the port it falls back on is not known yet.
  const { hostname } = new URL(appUrl(0));
  const isExposed =
    isTrusted && isPrivateHost(hostname.replace(/^\[|\]$/g, '')) === false && isPublicLocalNetMeant() === false;
  if (isExposed) {
    throw new Error(
      `${EnvVar.SecureLocalNet} lets anyone in, and ${EnvVar.AppUrl} is a public address. Turn it off, or set ` +
        `${EnvVar.PublicLocalNet}=true if nothing on the internet reaches this server.`,
    );
  }
  return {
    access: isTrusted ? Access.TrustedNetwork : Access.Guarded,
    secret: authSecret(),
    appUrl,
    pinned: oidcProvider(),
  };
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

main().catch((thrown: unknown) => {
  // Without the values of a query that failed: the provider's secret is one.
  const err = loggableError(thrown);
  const reason = causeOf(err);
  const isCauseNew = errorMessage(err).includes(reason) === false;
  console.error(`Fatal startup error: ${errorMessage(err)}${isCauseNew ? `: ${reason}` : ''}`);
  process.exit(1);
});
