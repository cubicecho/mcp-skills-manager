import { existsSync } from 'node:fs';
import path from 'node:path';
import { discoveryMiddleware } from '@cubicecho/mcp-discovery';
import { HttpStatus } from '@mcp-skills/shared';
import express from 'express';
import { createActions } from './api/actions.ts';
import { errorMiddleware } from './api/error-middleware.ts';
import { createApiRouter } from './api/router.ts';
import { acceptBridgeToken, createAuthMiddleware, resolveAuth } from './auth.ts';
import { LOCAL_TOKEN_PATH, reportToken } from './auth-token.ts';
import type { ConfigStore } from './config/store.ts';
import { BODY_LIMIT } from './core/defaults.ts';
import type { DB } from './db/database.ts';
import { discoveryEndpoints } from './discovery/endpoints.ts';
import { createMcpRouter } from './gateway/routes.ts';
import type { McpSessionManager } from './gateway/session-manager.ts';
import { createGraphQLRouter, GRAPHQL_PATH, refuseGraphQL } from './graphql/handler.ts';
import { checkHealth } from './health.ts';
import { API_TRANSFER_PATH, createTransferRouter, LOCAL_TRANSFER_PATH } from './transfer/router.ts';

/** Where /healthz is. */
const HEALTH_PATH = '/healthz';

/** The paths the backend answers, with everything under them: one it does not know is a 404, never the web UI. */
const BACKEND_PATHS: readonly string[] = Object.freeze(['/api', '/mcp', GRAPHQL_PATH, '/local', HEALTH_PATH]);

/**
 * Tells whether a path is the backend's.
 *
 * @param requestPath - The request's path.
 * @returns True for `/mcp` and `/mcp/x`, false for `/mcpx`.
 */
function isBackendPath(requestPath: string): boolean {
  return BACKEND_PATHS.some((prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`));
}

/** What the HTTP app needs to be built. */
export interface AppDeps {
  /** The migrated database, which GraphQL reads are run against. */
  db: DB;
  /** The store the API and MCP routes read and write. */
  store: ConfigStore;
  /** The port the server will listen on; reported via GET /api/status. */
  port: number;
  /** Holds the stateful MCP sessions, so the caller can close them on shutdown. */
  sessions?: McpSessionManager;
  /** A token /mcp accepts besides the usual one: the local daemon's, for its stdio bridges. */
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

/**
 * Builds the Express app: /healthz and the public discovery documents, /api, /graphql and /mcp behind bearer auth, then
 * the web UI.
 *
 * @param deps - The store, the listening port, and optionally the session manager and web UI directory.
 * @returns The app, not yet listening, so tests can drive it with supertest.
 */
export function createApp(deps: AppDeps): express.Express {
  const { db, store, port } = deps;
  const app = express();
  app.disable('x-powered-by');

  const getAuth = () => resolveAuth(store.getSettings());
  const auth = createAuthMiddleware(getAuth);

  // Public: Docker's healthcheck carries no token.
  app.get(HEALTH_PATH, async (_req, res) => {
    const health = await checkHealth(db);
    res.status(health.ok ? HttpStatus.Ok : HttpStatus.ServiceUnavailable).json(health);
  });

  // Before the body parser: these take larger bodies, once the caller is known.
  app.use(API_TRANSFER_PATH, auth, createTransferRouter(store));
  if (deps.bridgeToken !== undefined) {
    // For the bin, which reads the bridge token from the owner-only state file: the database is open here, not there.
    const bridgeAuth = { enabled: true, token: deps.bridgeToken };
    const requireBridge = createAuthMiddleware(() => bridgeAuth);
    app.use(LOCAL_TRANSFER_PATH, requireBridge, createTransferRouter(store));
    app.get(LOCAL_TOKEN_PATH, requireBridge, (_req, res) => {
      res.json(reportToken(store.getSettings()));
    });
  }
  // Also before it, for a smaller cap of its own.
  app.use(
    GRAPHQL_PATH,
    createAuthMiddleware(getAuth, refuseGraphQL),
    createGraphQLRouter({ db, store, port, actions: createActions(store), startedAt: Date.now() }),
  );
  app.use(express.json({ limit: BODY_LIMIT }));

  // Public by design, so ahead of the auth guard: the AI Catalog and each MCP endpoint's Server Card.
  app.use(discoveryMiddleware(() => discoveryEndpoints(store)));

  app.use('/api', auth, createApiRouter({ store, port }));
  app.use(
    '/mcp',
    acceptBridgeToken(deps.bridgeToken, auth),
    createMcpRouter({ store, sessions: deps.sessions, alwaysLive: deps.alwaysLive }),
  );

  // Production: serve the built web UI with an SPA fallback for non-API GETs.
  const appDist = deps.appDistDir ?? path.resolve(import.meta.dirname, '../../app/dist');
  if (existsSync(appDist)) {
    app.use(express.static(appDist));
    app.use((req, res, next) => {
      const isPage = req.method === 'GET' && isBackendPath(req.path) === false;
      if (isPage) {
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
