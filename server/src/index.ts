import path from 'node:path';
import { EnvVar } from './core/defaults.ts';
import { errorMessage } from './errors.ts';
import { startServer } from './serve.ts';
import { closeOnSignal } from './shutdown.ts';

/**
 * Starts the HTTP server in the foreground, as the container runs it, and closes everything on SIGTERM or SIGINT.
 *
 * @remarks
 * The data dir is `DATA_DIR`, else `./data`. A port already in use ends the process with exit code 1. The bin
 * (`cli.ts`) runs the same server as `serve`, and adds the daemon and stdio modes.
 */
async function main(): Promise<void> {
  const dataDir = path.resolve(process.env[EnvVar.DataDir] ?? './data');
  const server = await startServer({ dataDir, log: console.log });
  closeOnSignal([{ label: 'server', close: () => server.close() }], {
    on: (signal, listener) => process.on(signal, listener),
    exit: (code) => process.exit(code),
    log: console.log,
  });
}

main().catch((err: unknown) => {
  console.error(`Fatal startup error: ${errorMessage(err)}`);
  process.exit(1);
});
