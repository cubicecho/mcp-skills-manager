import { existsSync } from 'node:fs';
import path from 'node:path';
import { discoveryMiddleware } from '@cubicecho/mcp-discovery';
import type { McpHostHandler } from '@cubicecho/mcp-host';
import { createRateLimiter, type RateLimiter } from '@cubicecho/server-kit/auth';
import { mountAuthRedirects } from '@cubicecho/server-kit/http';
import { HttpStatus } from '@mcp-skills/shared';
import express, { type RequestHandler } from 'express';
import { createActions } from '../api/actions.ts';
import { errorMiddleware } from '../api/error-middleware.ts';
import { createFileRoutes, FILE_ROUTES_PATH } from '../api/file-routes.ts';
import { Access, createOriginGuard } from '../auth/access.ts';
import type { Auth } from '../auth/better-auth.ts';
import { acceptBridge, requireBridge } from '../auth/bridge.ts';
import { readAgent, readCaller } from '../auth/caller.ts';
import { CredentialWatch } from '../auth/credential-watch.ts';
import { letDiscoverThrough } from '../auth/discover.ts';
import { mayActAsPerson } from '../auth/keys.ts';
import { createGuard, identityOf } from '../auth/middleware.ts';
import type { ConfigStore } from '../config/store.ts';
import { HTTP_DEFAULTS, REDIRECT_DEFAULTS, SIGN_IN_DEFAULTS } from '../core/defaults.ts';
import { errorMessage, loggableError, sendError, withoutValues } from '../core/errors.ts';
import type { DB } from '../db/database.ts';
import { discoveryEndpoints } from '../discovery/endpoints.ts';
import { createMcpRouter } from '../gateway/routes.ts';
import type { McpSessionManager } from '../gateway/session-manager.ts';
import { createGraphQLRouter, GRAPHQL_PATH } from '../graphql/handler.ts';
import { BACKUP_API_PATH, BACKUP_LOCAL_PATH, createBackupRouter } from '../transfer/backup-routes.ts';
import { API_TRANSFER_PATH, createTransferRouter, LOCAL_TRANSFER_PATH } from '../transfer/router.ts';
import { checkHealth } from './health.ts';

/** Where /healthz is. */
const HEALTH_PATH = '/healthz';

/** The paths the backend answers, with everything under them: one it does not know is a 404, never the web UI. */
const BACKEND_PATHS: readonly string[] = Object.freeze([
  ...['/api', '/mcp', GRAPHQL_PATH, '/local', HEALTH_PATH],
  // An MCP client that is refused looks here for how to sign in: it must find nothing, not the web UI.
  '/.well-known',
]);

/**
 * Tells whether a path is the backend's.
 *
 * @param requestPath - The request's path.
 * @returns True for `/mcp` and `/mcp/x`, false for `/mcpx`.
 */
function isBackendPath(requestPath: string): boolean {
  // Express takes any case for a route.
  const lower = requestPath.toLowerCase();
  return BACKEND_PATHS.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

/** What the HTTP app needs to be built. */
export interface AppDeps {
  /** The migrated database, which GraphQL reads are run against. */
  db: DB;
  /** The store everything reads and writes. */
  store: ConfigStore;
  /** The port the server will listen on, which GraphQL's `serverStatus` reports. */
  port: number;
  /** Serves /mcp where no live session does, so the caller can close it on shutdown. */
  mcp?: McpHostHandler;
  /** Holds the stateful MCP sessions, so the caller can close them on shutdown. */
  sessions?: McpSessionManager;
  /** The auth instance. */
  auth: Auth;
  /** Who gets in without a credential. */
  access: Access;
  /** Where people reach the server: an origin. */
  appUrl: string;
  /**
   * Which proxies may say who a client is, as Express's `trust proxy` has it.
   *
   * @defaultValue `false`
   */
  trustProxy?: false | number | string;
  /**
   * Ends streams whose session or key no longer holds; close it on shutdown.
   *
   * @defaultValue one over `db`
   */
  watch?: CredentialWatch;
  /**
   * Counts sign-in attempts.
   *
   * @defaultValue one on `SIGN_IN_DEFAULTS`
   */
  limiter?: RateLimiter;
  /** What /mcp accepts besides a key: the local daemon's credential, for its stdio bridges. */
  bridgeToken?: string;
  /** Serve /mcp through live sessions whatever the setting says: the local daemon's bridges want pushed updates. */
  alwaysLive?: boolean;
  /**
   * Directory holding the built web UI, served only when it exists; tests override it.
   *
   * @defaultValue `<repo>/app/dist`
   */
  appDistDir?: string;
}

/** What a request for a route there is none of is told. */
const NO_SUCH_ROUTE =
  'There is no such route. Skills, workspaces and settings are at POST /graphql, and the routes for files under ' +
  `${FILE_ROUTES_PATH}. The README lists them.`;

/** Where better-auth's routes are. */
const AUTH_PATH = '/api/auth';

/**
 * Builds the guard that sends a client that starts sign-ins too fast back to the sign-in page.
 *
 * @param appUrl - Where people reach the server.
 * @returns The guard.
 */
function limitRedirects(appUrl: string): RequestHandler {
  const limiter = createRateLimiter(REDIRECT_DEFAULTS);
  return (req, res, next) => {
    try {
      limiter.hit(String(req.ip));
    } catch {
      // It throws to refuse, and nothing else.
      res.redirect(`${appUrl}/login?error=too_many_requests`);
      return;
    }
    next();
  };
}

/**
 * Has better-auth answer a redirect, keeping the values of a failed query out of what is logged of it.
 *
 * @param auth - The auth instance.
 * @param request - The request.
 * @returns The answer.
 */
async function handleSafely(auth: Auth, request: globalThis.Request): Promise<globalThis.Response> {
  try {
    return await auth.handler(request);
  } catch (error) {
    throw new Error(withoutValues(errorMessage(loggableError(error))));
  }
}

/**
 * Builds the Express app: /healthz and the public discovery documents, the two redirects of a sign-in, /graphql, the
 * routes for files and /mcp for those who may, then the web UI.
 *
 * @param deps - What it is built from.
 * @returns The app, not yet listening, so tests can drive it with supertest.
 */
export function createApp(deps: AppDeps): express.Express {
  const { db, store, port, auth, access, appUrl, trustProxy = false } = deps;
  const { watch = new CredentialWatch(db), limiter = createRateLimiter(SIGN_IN_DEFAULTS) } = deps;
  const isOpen = access !== Access.Guarded;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  // In a frame of another site, a server that signs in whoever opens it would be clicked through.
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  });
  // Ahead of everything: a page of another site, or one whose name was pointed here, gets nothing.
  app.use(createOriginGuard({ access, appUrl }));

  const requireCaller = createGuard({
    auth,
    read: readCaller,
    refusal: `Sign in, or send an API key as "Authorization: Bearer <key>". Make one at ${appUrl}/settings.`,
  });
  const requireAgent = createGuard({
    auth,
    read: readAgent,
    refusal:
      `This MCP server needs an API key. Whoever runs this agent makes one at ${appUrl}/settings (API keys), and sets ` +
      'the header "Authorization: Bearer <key>", or "x-api-key: <key>", in the MCP client.',
    isOpen,
  });

  // Public: Docker's healthcheck carries no token.
  app.get(HEALTH_PATH, async (_req, res) => {
    const health = await checkHealth(db);
    res.status(health.ok ? HttpStatus.Ok : HttpStatus.ServiceUnavailable).json(health);
  });

  // The only better-auth routes over HTTP: a browser has to be sent through them.
  app.use(AUTH_PATH, limitRedirects(appUrl));
  mountAuthRedirects(app, { auth: { handler: (request) => handleSafely(auth, request) }, serverUrl: appUrl, appUrl });

  // Before the body parser: these take larger bodies, once the caller is known.
  app.use(API_TRANSFER_PATH, requireCaller, createTransferRouter(store));
  if (deps.bridgeToken !== undefined) {
    // For the bin, which reads the bridge token from the owner-only state file: the database is open here, not there.
    app.use(LOCAL_TRANSFER_PATH, requireBridge(deps.bridgeToken), createTransferRouter(store));
  }
  // The whole-server backup: one route to download the archive, one to upload it.
  // A restore changes the settings only for a caller GraphQL lets change them: a key gets the skills and workspaces.
  const isPersonCaller = (req: express.Request) => {
    const identity = identityOf(req);
    return identity !== undefined && mayActAsPerson(identity);
  };
  app.use(BACKUP_API_PATH, requireCaller, createBackupRouter(store, isPersonCaller));
  if (deps.bridgeToken !== undefined) {
    app.use(
      BACKUP_LOCAL_PATH,
      requireBridge(deps.bridgeToken),
      createBackupRouter(store, () => true),
    );
  }
  const actions = createActions(store);
  app.use(FILE_ROUTES_PATH, requireCaller, createFileRoutes(store, actions));
  // Also before it, for a smaller cap of its own. Its schema says who may call what.
  app.use(
    GRAPHQL_PATH,
    createGraphQLRouter({ db, store, actions, auth, access, appUrl, watch, limiter, port, startedAt: Date.now() }),
  );
  app.use(express.json({ limit: HTTP_DEFAULTS.bodyLimit }));

  // Public by design, so ahead of the auth guard: the AI Catalog and each MCP endpoint's Server Card.
  app.use(discoveryMiddleware(() => discoveryEndpoints(store, isOpen)));

  // A modern `server/discover` is public too: a client asks it before it knows it needs a key, and it says only what
  // the server declares. After the body parser, which it reads.
  app.use(
    '/mcp',
    letDiscoverThrough(acceptBridge(deps.bridgeToken, requireAgent)),
    createMcpRouter({ store, watch, door: deps.mcp, sessions: deps.sessions, alwaysLive: deps.alwaysLive }),
  );

  app.use((req, res, next) => {
    if (isBackendPath(req.path)) {
      sendError(res, HttpStatus.NotFound, NO_SUCH_ROUTE);
      return;
    }
    next();
  });

  // Production: serve the built web UI with an SPA fallback.
  const appDist = deps.appDistDir ?? path.resolve(import.meta.dirname, '../../../app/dist');
  if (existsSync(appDist)) {
    app.use(express.static(appDist));
    app.use((req, res, next) => {
      if (req.method === 'GET') {
        // From `root`, so a dot-folder above the build (~/.npm/_npx, say) is not refused as a dotfile.
        res.sendFile('index.html', { root: appDist });
        return;
      }
      next();
    });
  }

  app.use(errorMiddleware);
  return app;
}
