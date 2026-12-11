// Exports and imports the deployed server's skills, through the server, which must be running:
// `docker compose exec mcp-skills-manager node server/dist/skills.js export <dir>`.
import { withCommandKey } from './auth/keys.ts';
import { readSettings } from './config/records.ts';
import { errorMessage, loggableError } from './core/errors.ts';
import { databaseTarget } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { resolvePort } from './http/http-tuning.ts';
import { isTransferCommand, parseTransfer, runTransfer } from './transfer/commands.ts';
import { API_TRANSFER_PATH } from './transfer/router.ts';
import { httpVault } from './transfer/vault.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/**
 * Runs the command.
 *
 * @returns The exit code.
 */
async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (isTransferCommand(command) === false) {
    console.error('Usage: skills.js export|import <dir> [--replace]');
    return 1;
  }
  const target = databaseTarget();
  if (target.kind === 'pglite') {
    // The running server holds the database's lock, and this command opens it while the server runs.
    console.error(
      'DATABASE_URL=local: the server holds its database. Export or import in the web UI instead, ' +
        'or run this against a Postgres URL.',
    );
    return 1;
  }
  const request = parseTransfer(command, args);
  const database = openPostgres(target.url, { isProduction: process.env.NODE_ENV === PRODUCTION });
  try {
    const settings = await readSettings(database.db);
    if (settings === null) {
      throw new Error('The server has not started on this database yet. Start it first.');
    }
    const url = `http://127.0.0.1:${resolvePort(settings.port)}${API_TRANSFER_PATH}`;
    return await withCommandKey(database.db, (key) => runTransfer(httpVault(url, key), request, console.error));
  } finally {
    await database.close();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(errorMessage(loggableError(error)));
    process.exitCode = 1;
  });
