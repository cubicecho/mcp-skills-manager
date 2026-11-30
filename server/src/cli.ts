#!/usr/bin/env node
import { existsSync } from 'node:fs';
import path from 'node:path';
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';
import { defaultStateDir, type McpCliApp, readState, runCli, statePaths } from '@cubicecho/mcp-daemon';
import { printToken, readTokenReport, reportToken, requestToken, type TokenReport } from './auth-token.ts';
import { resolveDataDir } from './data-dir.ts';
import { errorMessage } from './errors.ts';
import { type StartedServer, type StartServerOptions, startServer } from './serve.ts';
import { isTransferCommand, parseTransfer, runTransfer, type TransferCommand } from './transfer/commands.ts';
import { LOCAL_TRANSFER_PATH } from './transfer/router.ts';
import { httpVault, isReachable, storeVault } from './transfer/vault.ts';
import { SERVER_VERSION } from './version.ts';

// The bin: `mcp-skills` with no command is a stdio MCP server, bridged to a local daemon that owns the data dir and
// is started on first use. `serve` runs the HTTP server in the foreground; `daemon start|stop|status` manage the
// daemon, and `token` shows the generated bearer token, and `export` and `import`
// move skills to and from files. Every session shares the one daemon, so the store is never opened twice.

/** The folder the daemon's lock, state and log go under, in the user's state home. */
const STATE_APP_NAME = 'mcp-skills-manager';

/**
 * Starts the server on the data dir's own database.
 *
 * @param dataDir - The data dir, absolute.
 * @param options - How to listen, and whether this is the local daemon.
 * @returns The server, once it listens.
 */
async function startLocalServer(
  dataDir: string,
  options: Omit<StartServerOptions, 'database' | 'dataDir'>,
): Promise<StartedServer> {
  // Loaded here, not with the module: a stdio session only forwards to the daemon, and needs no database.
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dataDir);
  try {
    await database.ensureSchema();
    return await startServer({ ...options, database, dataDir });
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

/** This bin's own flags. */
const OPTIONS = {
  'data-dir': { type: 'string', short: 'd' },
  workspace: { type: 'string', short: 'w' },
} as const satisfies ParseArgsOptionsConfig;

/** The command that shows the generated token; every other one is `runCli`'s. */
const TOKEN_COMMAND = 'token';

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
 * Shows the bearer token: asks the running server, which has the database open, else opens the database.
 *
 * @param args - The arguments after the command.
 * @returns The exit code.
 */
async function showToken(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: OPTIONS });
  const state = await readState(statePaths(stateDirOf(values)));
  const running = state === null ? null : await requestToken(state);
  return printToken(running ?? (await localToken(dataDirOf(values))), console);
}

/**
 * Reads the token report from the data dir's own database.
 *
 * @param dir - The data dir, absolute.
 * @returns The report; with no database yet, one saying no token has been generated.
 */
async function localToken(dir: string): Promise<TokenReport> {
  if (existsSync(path.join(dir, 'pg')) === false) {
    return reportToken({ authEnabled: true, authToken: null });
  }
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dir);
  try {
    await database.ensureSchema();
    return await readTokenReport(database.db);
  } finally {
    await database.close();
  }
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
  const state = await readState(statePaths(defaultStateDir(STATE_APP_NAME, dir)));
  const running = state === null ? null : httpVault(`${state.url}${LOCAL_TRANSFER_PATH}`, state.token);
  if (running !== null && (await isReachable(running))) {
    return runTransfer(running, request, log);
  }
  const { openLocalDatabase } = await import('./db/pglite.ts');
  const database = await openLocalDatabase(dir);
  try {
    await database.ensureSchema();
    const { ConfigStore } = await import('./config/store.ts');
    const store = new ConfigStore({ db: database.db, dataDir: dir });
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
  if (isTransferCommand(command)) {
    return transferSkills(command, args);
  }
  return command === TOKEN_COMMAND ? showToken(args) : runCli(app);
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
    console.error(`mcp-skills: ${errorMessage(err)}`);
    process.exit(1);
  });
