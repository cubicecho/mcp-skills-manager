#!/usr/bin/env node
import path from 'node:path';
import { defaultStateDir, runCli } from '@cubicecho/mcp-daemon';
import { EnvVar } from './core/defaults.ts';
import { errorMessage } from './errors.ts';
import { startServer } from './serve.ts';
import { SERVER_VERSION } from './version.ts';

// The bin: `mcp-skills` with no command is a stdio MCP server, bridged to a local daemon that owns the data dir and
// is started on first use. `serve` runs the HTTP server in the foreground; `daemon start|stop|status` manage the
// daemon. Every session shares the one daemon, so the store is never opened twice.

/** The folder the daemon's lock, state and log go under, in the user's state home. */
const STATE_APP_NAME = 'mcp-skills-manager';

/**
 * Reads the data dir from the flags.
 *
 * @param values - The parsed flags.
 * @returns `--data-dir`, else `DATA_DIR`, else `./data`, made absolute.
 */
function dataDirOf(values: Record<string, unknown>): string {
  const flag = values['data-dir'];
  return path.resolve(typeof flag === 'string' ? flag : (process.env[EnvVar.DataDir] ?? './data'));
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
    startServer({
      dataDir: dataDirOf(values),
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
