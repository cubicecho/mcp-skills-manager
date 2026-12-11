// Exports and imports the deployed server's skills, through the server, which must be running:
// `docker compose exec mcp-skills-manager node server/dist/skills.js export <dir>`.
import { writeFile } from 'node:fs/promises';
import { withCommandKey } from './auth/keys.ts';
import { readSettings } from './config/records.ts';
import { errorMessage, loggableError } from './core/errors.ts';
import { databaseTarget } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { resolvePort } from './http/http-tuning.ts';
import {
  backupImportFailed,
  backupReportLines,
  downloadBackupZip,
  readBackupZip,
  uploadBackupZip,
} from './transfer/backup.ts';
import { BACKUP_API_PATH } from './transfer/backup-routes.ts';
import { isTransferCommand, parseTransfer, runTransfer, type TransferRequest } from './transfer/commands.ts';
import { API_TRANSFER_PATH } from './transfer/router.ts';
import { httpVault } from './transfer/vault.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/**
 * Runs a zip command through the running server: the archive is downloaded or uploaded whole.
 *
 * @param request - The request.
 * @param zipPath - The archive to write or read, absolute.
 * @param port - The port the server listens on.
 * @param key - The command's key.
 * @returns The exit code: 1 when an import left something behind.
 */
async function transferZip(request: TransferRequest, zipPath: string, port: number, key: string): Promise<number> {
  const url = `http://127.0.0.1:${port}${BACKUP_API_PATH}`;
  if (request.command === 'export') {
    const scope = request.scope ?? 'all';
    await writeFile(zipPath, await downloadBackupZip(url, key, scope));
    console.error(`wrote ${zipPath} (${scope})`);
    return 0;
  }
  const report = await uploadBackupZip(url, key, await readBackupZip(zipPath), request.isReplacing);
  for (const line of backupReportLines(report)) {
    console.error(line);
  }
  return backupImportFailed(report) ? 1 : 0;
}

/**
 * Runs the command.
 *
 * @returns The exit code.
 */
async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (isTransferCommand(command) === false) {
    console.error(
      `Usage: skills.js export|import <dir> [--replace] | --zip <file> [--scope skills|with-workspaces|all]`,
    );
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
    const port = resolvePort(settings.port);
    return await withCommandKey(database.db, async (key) => {
      if (request.zip === undefined) {
        return runTransfer(httpVault(`http://127.0.0.1:${port}${API_TRANSFER_PATH}`, key), request, console.error);
      }
      return transferZip(request, request.zip, port, key);
    });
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
