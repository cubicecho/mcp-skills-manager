import { isPrivateHost } from '@cubicecho/server-kit/db';
import { Access } from './auth/access.ts';
import {
  appUrl,
  authSecret,
  authSecretOrEphemeral,
  dataDir,
  isPublicLocalNetMeant,
  isSecureLocalNet,
  oidcProvider,
  skillsExportDir,
  trustProxy,
} from './core/config.ts';
import { DATABASE_DEFAULTS, EnvVar } from './core/defaults.ts';
import { errorMessage, loggableError } from './core/errors.ts';
import type { Database } from './db/database.ts';
import { connectTimeoutMs, type DatabaseTarget, databaseTarget } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { requirePostgres } from './db/version.ts';
import { waitForDatabase } from './db/wait.ts';
import { type SignInOptions, startServer } from './http/serve.ts';
import { closeOnSignal } from './http/shutdown.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/**
 * Starts the HTTP server as the container runs it, and closes everything on SIGTERM or SIGINT.
 *
 * @remarks
 * `DATABASE_URL` is required: a `postgres://` URL, or `local` for the embedded PGlite database under `DATA_DIR` —
 * one container and one volume, for a server on a local network. Everything the server keeps is a database row; the
 * only other thing it writes to disk is the copy of the skills in `SKILLS_EXPORT_DIR`, when that is set, which nothing
 * reads back. A port already in use ends the process with exit code 1. The bin
 * (`cli.ts`) runs the same server on a local database.
 */
async function main(): Promise<void> {
  // First, so a server with no database fails with a sentence before anything opens.
  const target = databaseTarget();
  const signIn = signInOptions();
  const trustedProxies = trustProxy();
  const exportDir = skillsExportDir();
  const database = await openDatabase(target);
  await database.ensureSchema();
  const server = await startServer({
    database,
    signIn,
    trustProxy: trustedProxies,
    exportDir,
    log: console.log,
  });
  closeOnSignal([{ label: 'server', close: () => server.close() }], {
    on: (signal, listener) => process.on(signal, listener),
    exit: (code) => process.exit(code),
    log: console.log,
  });
}

/**
 * Opens the database `DATABASE_URL` names: Postgres, waited for and version-checked; or `local`, the embedded
 * PGlite under `DATA_DIR`, which holds a lock so no second server opens it and checks the Postgres major itself.
 *
 * @param target - What the environment named.
 * @returns The database, not yet migrated.
 */
async function openDatabase(target: DatabaseTarget): Promise<Database> {
  if (target.kind === 'pglite') {
    // Loaded here, not with the module: a Postgres run needs no PGlite, and a local one needs no client.
    const { openLocalDatabase } = await import('./db/pglite.ts');
    return openLocalDatabase(dataDir());
  }
  const database = openPostgres(target.url, { isProduction: process.env.NODE_ENV === PRODUCTION });
  try {
    await waitForDatabase(database.db, { connectTimeoutMs: connectTimeoutMs(DATABASE_DEFAULTS.connectTimeoutMs) });
  } catch (error) {
    throw new Error(`[db] Could not reach ${database.location}: ${causeOf(error)}`, { cause: error });
  }
  await requirePostgres(database.db);
  return database;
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
  // An open server takes the secret the environment gives, or makes one for this run: nothing to set up on a LAN.
  const { secret, isEphemeral } = isTrusted ? authSecretOrEphemeral() : { secret: authSecret(), isEphemeral: false };
  return {
    access: isTrusted ? Access.TrustedNetwork : Access.Guarded,
    secret,
    secretIsEphemeral: isEphemeral,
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
  const message = errorMessage(err);
  const isCauseNew = message.includes(reason) === false;
  console.error(`Fatal startup error: ${message}${isCauseNew ? `: ${reason}` : ''}`);
  process.exit(1);
});
