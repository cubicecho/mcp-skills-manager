#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import type { ParseArgsOptionsConfig } from 'node:util';
import { defaultStateDir, type McpCliApp, readState, runCli, statePaths } from '@cubicecho/mcp-daemon';
import type { BackupReport } from '@mcp-skills/shared';
import { Access, isLoopback } from './auth/access.ts';
import { localSecret } from './auth/local-secret.ts';
import { appUrl, isSecureLocalNet, oidcProvider, trustProxy } from './core/config.ts';
import { resolveDataDir } from './core/data-dir.ts';
import { errorMessage, loggableError } from './core/errors.ts';
import { SERVER_VERSION } from './core/version.ts';
import { type SignInOptions, type StartedServer, type StartServerOptions, startServer } from './http/serve.ts';
import {
  backupImportFailed,
  backupReportLines,
  buildBackupZip,
  downloadBackupZip,
  readBackupZip,
  restoreBackupZip,
  uploadBackupZip,
} from './transfer/backup.ts';
import { BACKUP_LOCAL_PATH } from './transfer/backup-routes.ts';
import {
  isTransferCommand,
  parseTransfer,
  runTransfer,
  TransferCommand,
  type TransferRequest,
} from './transfer/commands.ts';
import { LOCAL_TRANSFER_PATH } from './transfer/router.ts';
import { httpVault, isReachable, type SkillVault, storeVault } from './transfer/vault.ts';

// The bin: `mcp-skills` with no command is a stdio MCP server, bridged to a local daemon that owns the data dir and
// is started on first use. `serve` runs the HTTP server in the foreground; `daemon start|stop|status` manage the
// daemon, and `export` and `import` move skills to and from files. Every session shares the one daemon, so the store is never opened twice.

/** The folder the daemon's lock, state and log go under, in the user's state home. */
const STATE_APP_NAME = 'mcp-skills-manager';

/** Where the bin listens unless told otherwise: only this computer reaches it. */
const LOOPBACK_HOST = '127.0.0.1';

/**
 * Says how people and agents get in to the bin's server.
 *
 * @param host - The address it listens on.
 * @param secret - What it signs sessions with.
 * @returns On loopback, everyone, whatever the environment says: an agent may start it in a project that sets its own
 * `APP_URL` and the like. Elsewhere, what a deployed server goes by.
 */
function localSignIn(host: string, secret: string): Pick<StartServerOptions, 'signIn' | 'trustProxy'> {
  if (isLoopback(host)) {
    return { signIn: { access: Access.Loopback, secret, appUrl: (port) => `http://localhost:${port}` } };
  }
  const access = isSecureLocalNet() ? Access.TrustedNetwork : Access.Guarded;
  return {
    signIn: { access, secret, appUrl, pinned: oidcProvider() } satisfies SignInOptions,
    trustProxy: trustProxy(),
  };
}

/**
 * Starts the server on the data dir's own database.
 *
 * @param dataDir - The data dir, absolute.
 * @param options - How to listen, and whether this is the local daemon.
 * @returns The server, once it listens.
 */
async function startLocalServer(
  dataDir: string,
  options: Omit<StartServerOptions, 'database' | 'signIn'>,
): Promise<StartedServer> {
  // Loaded here, not with the module: a stdio session only forwards to the daemon, and needs no database.
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dataDir);
  try {
    await database.ensureSchema();
    const secret = await localSecret(dataDir);
    const host = options.host ?? LOOPBACK_HOST;
    return await startServer({ ...options, host, database, ...localSignIn(host, secret) });
  } catch (error) {
    await database.close();
    throw error;
  }
}

/** The data dir, worked out once the flags are known. */
let dataDir: string | undefined;

/**
 * Reads the data dir from the flags, warning once when the default has moved.
 *
 * @param values - The parsed flags.
 * @returns The absolute path.
 */
function dataDirOf(values: Record<string, unknown>): string {
  if (dataDir === undefined) {
    const resolved = resolveDataDir(values['data-dir']);
    dataDir = resolved.path;
    if (resolved.warning !== undefined) {
      console.error(resolved.warning);
    }
  }
  return dataDir;
}

/** How it is used: mcp-daemon's own text knows neither this bin's commands nor its flags. */
const USAGE = `Usage: mcp-skills [command] [options]

Commands:
  (none)             An MCP server on stdin/stdout, bridged to the local daemon, which it starts if needed
  serve              Run the HTTP server and web UI in the foreground
  daemon start       Start them in the background, on this computer and a free port
  daemon status      Say whether the daemon runs, and where
  daemon stop        Stop it
  export <dir>       Write every skill to a folder, as SKILL.md folders and .md files
  import <dir>       Load such a folder

Options:
  -d, --data-dir <dir>    Where the skills are kept (DATA_DIR, else ~/.local/share/mcp-skills-manager)
  -w, --workspace <slug>  Serve one workspace's skills on stdin/stdout, not all of them
  --url <url>             Bridge to the MCP endpoint of a server elsewhere, not to the local daemon
  --key <key>             The API key to send to it
  --host <address>        Where serve listens (127.0.0.1); elsewhere people sign in, and agents send API keys
  --port <port>           The port serve listens on (PORT, else 3000)
  --replace               With export or import, overwrite what differs
  -h, --help              Show this`;

/** The command and the flags that ask for {@link USAGE}. */
const HELP_COMMAND = 'help';
const HELP_FLAGS: readonly string[] = Object.freeze(['-h', '--help']);

/** This bin's own flags. */
const OPTIONS = {
  'data-dir': { type: 'string', short: 'd' },
  workspace: { type: 'string', short: 'w' },
} as const satisfies ParseArgsOptionsConfig;

/**
 * Names the folder of the daemon's lock, state and log.
 *
 * @param values - The parsed flags.
 * @returns The absolute path.
 */
function stateDirOf(values: Record<string, unknown>): string {
  return defaultStateDir(STATE_APP_NAME, dataDirOf(values));
}

/**
 * Finds the running server that has the data dir open, to export and import through.
 *
 * @param dir - The data dir.
 * @returns Its vault, or null when none runs. Throws when a version that has no vault does.
 */
async function runningVault(dir: string): Promise<SkillVault | null> {
  const state = await readState(statePaths(defaultStateDir(STATE_APP_NAME, dir)));
  if (state === null) {
    return null;
  }
  const vault = httpVault(`${state.url}${LOCAL_TRANSFER_PATH}`, state.token);
  try {
    return (await isReachable(vault)) ? vault : null;
  } catch (cause) {
    if (state.version === SERVER_VERSION) {
      throw cause;
    }
    throw new Error(
      `version ${state.version} (pid ${state.pid}) has ${dir} open, and this is ${SERVER_VERSION}. ` +
        `Stop it first: mcp-skills daemon stop --data-dir ${dir}`,
      { cause },
    );
  }
}

/**
 * Runs a zip transfer: through the running server, whose backup route has the database open, else on
 * the database itself. A zip works on the whole server — every skill, and by scope the workspaces
 * and the settings — where a folder carries skills alone.
 *
 * @param request - The request, in zip mode.
 * @param zipPath - The archive to write or read, absolute.
 * @param dir - The data dir, to find the daemon.
 * @param log - Where to report.
 * @returns The exit code: 1 when an import left something behind.
 */
async function transferZip(
  request: TransferRequest,
  zipPath: string,
  dir: string,
  log: (line: string) => void,
): Promise<number> {
  const state = await readState(statePaths(defaultStateDir(STATE_APP_NAME, dir)));
  if (state !== null && state.version !== SERVER_VERSION) {
    // The backup routes are new, so an older daemon would not have them.
    throw new Error(
      `version ${state.version} (pid ${state.pid}) has ${dir} open, and this is ${SERVER_VERSION}. ` +
        `Stop it first: mcp-skills daemon stop --data-dir ${dir}`,
    );
  }
  if (state !== null) {
    const url = `${state.url}${BACKUP_LOCAL_PATH}`;
    if (request.command === TransferCommand.Export) {
      const scope = request.scope ?? 'all';
      await writeFile(zipPath, await downloadBackupZip(url, state.token, scope));
      log(`wrote ${zipPath} (${scope})`);
      return 0;
    }
    return reportZip(await uploadBackupZip(url, state.token, await readBackupZip(zipPath), request.isReplacing), log);
  }
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dir);
  try {
    await database.ensureSchema();
    const { ConfigStore } = await import('./config/store.ts');
    const store = new ConfigStore({ db: database.db });
    await store.init({ isSeeding: false });
    if (request.command === TransferCommand.Export) {
      const scope = request.scope ?? 'all';
      await writeFile(zipPath, await buildBackupZip(store, scope, SERVER_VERSION));
      log(`wrote ${zipPath} (${scope})`);
      return 0;
    }
    const options = { isReplacing: request.isReplacing, mayChangeSettings: true };
    return reportZip(await restoreBackupZip(store, await readBackupZip(zipPath), options), log);
  } finally {
    await database.close();
  }
}

/**
 * Prints a zip restore's report and gives its exit code: 1 when something was left behind.
 *
 * @param report - What the restore did.
 * @param log - Where to report.
 * @returns The exit code.
 */
function reportZip(report: BackupReport, log: (line: string) => void): number {
  for (const line of backupReportLines(report)) {
    log(line);
  }
  return backupImportFailed(report) ? 1 : 0;
}

/**
 * Runs the export or import command: through the running server, which has the database open, else on the database.
 *
 * @param command - The command.
 * @param args - The arguments after it.
 * @returns The exit code.
 */
async function transferSkills(command: TransferCommand, args: string[]): Promise<number> {
  const request = parseTransfer(command, args);
  const dir = dataDirOf({ 'data-dir': request.dataDir });
  const log = (line: string) => console.error(line);
  if (request.zip !== undefined) {
    return transferZip(request, request.zip, dir, log);
  }
  const running = await runningVault(dir);
  if (running !== null) {
    return runTransfer(running, request, log);
  }
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dir);
  try {
    await database.ensureSchema();
    const { ConfigStore } = await import('./config/store.ts');
    const store = new ConfigStore({ db: database.db });
    await store.init({ isSeeding: false });
    const code = await runTransfer(storeVault(store), request, log);
    await store.close();
    return code;
  } finally {
    await database.close();
  }
}

/**
 * Runs the bin.
 *
 * @returns The exit code.
 */
async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  const isHelpWanted = command === HELP_COMMAND || process.argv.some((word) => HELP_FLAGS.includes(word));
  if (isHelpWanted) {
    console.error(USAGE);
    return 0;
  }
  if (isTransferCommand(command)) {
    return transferSkills(command, args);
  }
  return runCli(app);
}

const app: McpCliApp = {
  name: 'mcp-skills',
  version: SERVER_VERSION,
  options: OPTIONS,
  stateDir: stateDirOf,
  endpoint: (values) =>
    typeof values.workspace === 'string' ? `/mcp/w/${encodeURIComponent(values.workspace)}` : '/mcp',
  serve: ({ mode, host, port, bridgeToken }, values) =>
    startLocalServer(dataDirOf(values), {
      host,
      port,
      bridgeToken,
      isDaemon: mode === 'daemon',
      // stdout is the MCP channel of a stdio process; a server's log goes to stderr, or the daemon's log file.
      log: (line) => console.error(line),
    }),
};

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(`mcp-skills: ${errorMessage(loggableError(err))}`);
    process.exit(1);
  });
