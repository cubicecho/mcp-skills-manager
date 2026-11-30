#!/usr/bin/env node
import { defaultStateDir, runCli } from '@cubicecho/mcp-daemon';
import { resolveDataDir } from './data-dir.ts';
import { errorMessage } from './errors.ts';
import { type StartedServer, type StartServerOptions, startServer } from './serve.ts';
import { SERVER_VERSION } from './version.ts';

// The bin: `mcp-skills` with no command is a stdio MCP server, bridged to a local daemon that owns the data dir and
// is started on first use. `serve` runs the HTTP server in the foreground; `daemon start|stop|status` manage the
// daemon. Every session shares the one daemon, so the store is never opened twice.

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

runCli({
  name: 'mcp-skills',
  version: SERVER_VERSION,
  options: {
    'data-dir': { type: 'string', short: 'd' },
    workspace: { type: 'string', short: 'w' },
  },
  stateDir: (values) => defaultStateDir(STATE_APP_NAME, dataDirOf(values)),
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
})
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(`mcp-skills: ${errorMessage(err)}`);
    process.exit(1);
  });
