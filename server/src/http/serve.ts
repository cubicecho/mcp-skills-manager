import { hostname } from 'node:os';
import { createAdvertiser } from '@cubicecho/mcp-discovery/mdns';
import { Access } from '../auth/access.ts';
import { hasUsers } from '../auth/admin.ts';
import { type AuthOptions, createAuth } from '../auth/better-auth.ts';
import { CredentialWatch } from '../auth/credential-watch.ts';
import { forgetLocalAdmin } from '../auth/local-admin.ts';
import { ConfigStore } from '../config/store.ts';
import { EnvVar } from '../core/defaults.ts';
import type { Database } from '../db/database.ts';
import { createSkillDoor } from '../gateway/routes.ts';
import { McpSessionManager } from '../gateway/session-manager.ts';
import { AutoExport, EXPORT_LOCK } from '../transfer/auto-export.ts';
import { createApp } from './app.ts';
import { resolvePort, tuneKeepAlive } from './http-tuning.ts';

/** How people and agents get in. */
export interface SignInOptions extends Pick<AuthOptions, 'secret' | 'pinned'> {
  /** Who gets in without a credential. */
  access: Access;
  /** Says where people reach the server, given the port it listens on. */
  appUrl: (port: number) => string;
  /** Whether `secret` was made for this run because the environment has none worth using. */
  secretIsEphemeral?: boolean;
}

/** How the HTTP server is started. */
export interface StartServerOptions {
  /** The database, migrated; closed with the server. */
  database: Database;
  /** The address to listen on; every interface when undefined. */
  host?: string;
  /** The port; `PORT` or the settings' when undefined, any free one when 0. */
  port?: number;
  /** How people and agents get in. */
  signIn: SignInOptions;
  /** Which proxies may say who a client is, as Express's `trust proxy` has it. */
  trustProxy?: false | number | string;
  /** What /mcp accepts besides a key: the local daemon's credential, for its stdio bridges. */
  bridgeToken?: string;
  /**
   * Running as the local daemon: /mcp is always live, so bridges get pushed updates.
   */
  isDaemon?: boolean;
  /** The folder kept a copy of the skills, absolute; none when undefined. */
  exportDir?: string;
  /** Writes progress lines. */
  log: (line: string) => void;
}

/** The server, listening. */
export interface StartedServer {
  /** The port it took. */
  port: number;
  /**
   * Stops it: the LAN announcement, the HTTP server, the MCP sessions and door, the automatic export, the store and the
   * database, in that order.
   */
  close(): Promise<void>;
}

/**
 * Loads the store, and starts the HTTP server.
 *
 * @param options - Where the data is, how to listen, and whether this is the local daemon.
 * @returns The server, once it listens. A port in use rejects with a message saying so.
 */
export async function startServer(options: StartServerOptions): Promise<StartedServer> {
  const startedAt = new Date();
  const { database, log, trustProxy } = options;
  const { access, secret, pinned } = options.signIn;
  const isDaemon = options.isDaemon === true;
  const store = new ConfigStore({ db: database.db });
  await store.init();

  const port = options.port ?? resolvePort(store.getSettings().port);
  const advertiser = createAdvertiser({
    // Nothing on the network reaches one that listens on this computer alone.
    isWanted: () => access !== Access.Loopback && store.getSettings().lanAdvertise,
    options: () => ({ name: `MCP Skills on ${hostname()}`, port }),
    log,
  });

  const autoExport =
    options.exportDir === undefined
      ? undefined
      : new AutoExport({ db: database.db, dir: options.exportDir, lock: database.leaderLock(EXPORT_LOCK), log });

  store.on('change', (state) => {
    log(`Config changed: ${state.skills.length} skills, ${state.workspaces.length} workspaces`);
    // A toggle in the UI writes the settings, so it arrives here.
    void advertiser.sync();
    autoExport?.notify();
  });
  store.startAnnouncing();
  autoExport?.start();

  const sessions = new McpSessionManager();
  const mcp = createSkillDoor();
  const watch = new CredentialWatch(database.db);
  const appUrl = options.signIn.appUrl(port);
  const isPairable = access !== Access.Loopback;
  if (access === Access.Guarded) {
    await forgetLocalAdmin(database.db);
  }
  const auth = createAuth(database.db, { secret, appUrl, pinned, isPairable, startedAt });
  // Now, so a provider that cannot be stored stops the boot and not the first sign-in.
  const { providers } = await auth.api.listOidcProviders({ headers: new Headers() });
  const app = createApp({
    db: database.db,
    store,
    port,
    mcp,
    sessions,
    auth,
    access,
    appUrl,
    trustProxy,
    watch,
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
  log(`mcp-skills-manager listening on port ${boundPort}`);
  for (const line of signInLines({
    access,
    appUrl,
    secretIsEphemeral: options.signIn.secretIsEphemeral === true,
    providers: providers.length,
    isClaimed: await hasUsers(database.db),
  })) {
    log(line);
  }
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
      watch.close();
      await sessions.closeAll();
      await mcp.close();
      await autoExport?.close();
      await store.close();
      await database.close();
    },
  };
}

/** What the boot log says about signing in. */
interface SignInState {
  access: Access;
  appUrl: string;
  /** Whether the signing secret was made for this run. */
  secretIsEphemeral: boolean;
  /** How many providers there are. */
  providers: number;
  /** Whether anyone has an account. */
  isClaimed: boolean;
}

/**
 * Says how people and agents get in, and what keeps them out.
 *
 * @param state - How things stand.
 * @param [env] - The environment, for a token of an older version's.
 * @returns The lines to log.
 */
export function signInLines(
  { access, appUrl, secretIsEphemeral, providers, isClaimed }: SignInState,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const lines: string[] = [];
  if (env[EnvVar.OldToken]) {
    lines.push(
      `[auth] ${EnvVar.OldToken} is ignored: the bearer token is gone. Make an API key in the web app for each agent, ` +
        'and remove the variable.',
    );
  }
  if (access === Access.Loopback) {
    lines.push('[auth] only this computer reaches this server: opening the web app signs you in, and /mcp is open');
  } else if (access === Access.TrustedNetwork) {
    lines.push(
      `[auth] ${EnvVar.SecureLocalNet} is on: anyone who reaches this server is signed in as the local admin, and /mcp ` +
        'is open. Private networks only.',
    );
    if (secretIsEphemeral) {
      lines.push(
        `[auth] ${EnvVar.AuthSecret} is not set: sessions are signed with a secret made for this run, so browsers ` +
          'sign in again after a restart. Set it to keep them.',
      );
    }
  } else {
    lines.push(`[auth] people sign in at ${appUrl}; agents send an API key made there`);
  }
  const isUnreachable = access === Access.Guarded && providers === 0;
  if (isUnreachable) {
    const pairing = isClaimed ? '' : ` pair a provider at ${appUrl}/login in the next minutes,`;
    lines.push(
      `[auth] nobody can sign in yet:${pairing} set ${EnvVar.OidcIssuer}, or on a private network set ${EnvVar.SecureLocalNet}=true`,
    );
  }
  return lines;
}
