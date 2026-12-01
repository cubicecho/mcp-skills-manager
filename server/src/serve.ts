import { hostname } from 'node:os';
import { createAdvertiser } from '@cubicecho/mcp-discovery/mdns';
import { createApp } from './app.ts';
import { authDisabledByEnv, resolveAuth } from './auth.ts';
import { ConfigStore } from './config/store.ts';
import type { Database } from './db/database.ts';
import { McpSessionManager } from './gateway/session-manager.ts';
import { resolvePort, tuneKeepAlive } from './http-tuning.ts';

/** How the HTTP server is started. */
export interface StartServerOptions {
  /** The database, migrated; closed with the server. */
  database: Database;
  /** The data dir, absolute. */
  dataDir: string;
  /** The address to listen on; every interface when undefined. */
  host?: string;
  /** The port; `PORT` or the settings' when undefined, any free one when 0. */
  port?: number;
  /** A token /mcp accepts besides the usual one: the local daemon's, for its stdio bridges. */
  bridgeToken?: string;
  /**
   * Running as the local daemon: /mcp is always live, so bridges get pushed updates, and nothing is announced on the
   * LAN, since the daemon listens on loopback only.
   */
  isDaemon?: boolean;
  /** Writes progress lines. */
  log: (line: string) => void;
}

/** The server, listening. */
export interface StartedServer {
  /** The port it took. */
  port: number;
  /** Stops it: the LAN announcement, the HTTP server, the MCP sessions, the store and the database, in that order. */
  close(): Promise<void>;
}

/**
 * Loads the store, and starts the HTTP server.
 *
 * @param options - Where the data is, how to listen, and whether this is the local daemon.
 * @returns The server, once it listens. A port in use rejects with a message saying so.
 */
export async function startServer(options: StartServerOptions): Promise<StartedServer> {
  const { database, dataDir, log } = options;
  const isDaemon = options.isDaemon === true;
  const store = new ConfigStore({ db: database.db, dataDir });
  await store.init();

  const port = options.port ?? resolvePort(store.getSettings().port);
  const advertiser = createAdvertiser({
    isWanted: () => isDaemon === false && store.getSettings().lanAdvertise,
    options: () => ({ name: `MCP Skills on ${hostname()}`, port }),
    log,
  });

  store.on('change', (state) => {
    log(`Config changed: ${state.skills.length} skills, ${state.workspaces.length} workspaces`);
    // A toggle in the UI writes the settings, so it arrives here.
    void advertiser.sync();
  });
  store.startAnnouncing();

  const sessions = new McpSessionManager();
  const app = createApp({
    db: database.db,
    store,
    port,
    sessions,
    bridgeToken: options.bridgeToken,
    alwaysLive: isDaemon,
  });
  const httpServer = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const onListening = () => resolve(listening);
    const listening =
      options.host === undefined ? app.listen(port, onListening) : app.listen(port, options.host, onListening);
    listening.once('error', (error: NodeJS.ErrnoException) => {
      const reason =
        error.code === 'EADDRINUSE'
          ? `Port ${port} is already in use by another process. Set PORT to a free port and restart.`
          : `The HTTP server failed: ${error.message}`;
      reject(new Error(reason, { cause: error }));
    });
  });
  const address = httpServer.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  log(`[db] using ${database.location}`);
  log(`mcp-skills-manager listening on port ${boundPort} (data dir: ${dataDir})`);
  logAuth(store, log);
  // After listen, so a router that finds the announcement can already read the catalog.
  void advertiser.sync();
  tuneKeepAlive(httpServer);

  return {
    port: boundPort,
    close: async () => {
      // First, so the goodbye goes out while the server can still answer.
      await advertiser.close();
      // Not awaited: it only settles once every connection has ended, and the sessions hold theirs open.
      httpServer.close();
      await sessions.closeAll();
      await store.close();
      await database.close();
    },
  };
}

/**
 * Says which auth is in force.
 *
 * @param store - The store, for the settings.
 * @param log - Where to write.
 * @returns Nothing.
 */
function logAuth(store: ConfigStore, log: (line: string) => void): void {
  const settings = store.getSettings();
  const auth = resolveAuth(settings);
  if (authDisabledByEnv()) {
    log('Auth: disabled (SECURE_LOCAL_NET env var) — /api and /mcp are open on this network');
  } else if (settings.authEnabled === false) {
    log('Auth: disabled (authEnabled: false in the settings)');
  } else if (auth.tokenSource === 'env') {
    log('Auth: bearer token from MCP_SKILLS_TOKEN env var (overrides the stored one)');
  } else {
    log('Auth: bearer token from the database; the token command shows it (see the README)');
  }
}
