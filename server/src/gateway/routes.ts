import { HttpStatus } from '@mcp-skills/shared';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { CredentialWatch } from '../auth/credential-watch.ts';
import { identityOf } from '../auth/middleware.ts';
import type { ConfigStore } from '../config/store.ts';
import { sendError } from '../core/errors.ts';
import { closeQuietly } from './close-quietly.ts';
import { endpointDeps } from './endpoint.ts';
import { McpSessionManager } from './session-manager.ts';
import { createSkillServer } from './skill-server.ts';

/** What the MCP endpoints need from the process that mounts them. */
export interface McpRouterDeps {
  /** The store the endpoints serve skills from. */
  store: ConfigStore;
  /** Ends streams whose key no longer holds. */
  watch: CredentialWatch;
  /** Holds the stateful sessions; pass one to be able to close them on shutdown. */
  sessions?: McpSessionManager;
  /**
   * Serve every request through a live session, whatever `httpLiveUpdates` says. The local daemon sets it, so a
   * stdio bridge gets the pushed updates an in-process stdio server would.
   */
  alwaysLive?: boolean;
}

/**
 * Builds the Streamable-HTTP MCP endpoints: `/` serves every global skill, `/w/:slug` one enabled workspace's.
 *
 * @param deps - The store, and optionally the session manager that holds the stateful sessions.
 * @returns The router to mount.
 *
 * @remarks
 * Stateless unless `settings.httpLiveUpdates` is on: a fresh skill server and transport per request, closed with
 * the response. With it on, requests go through {@link McpSessionManager}, whose persistent sessions can push
 * notifications over SSE. The setting is read on every request, so a change needs no restart.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const { store, watch } = deps;
  const router = Router();
  const sessions = deps.sessions ?? new McpSessionManager();

  // Stateless path: fresh server + transport per request, cleaned up on close.
  const handleStateless = async (req: Request, res: Response, buildServer: () => Server): Promise<void> => {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const identity = identityOf(req);
    // A long tool call outlives a revocation otherwise.
    const unfollow = identity && watch.follow(identity.credential, () => res.destroy());
    res.on('close', () => {
      unfollow?.();
      void closeQuietly(transport, 'MCP transport');
      void closeQuietly(server, 'MCP server');
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };

  // Dispatches per the live setting. Only a stateful session is built with live updates, so a
  // stateless server never advertises capabilities it can't honor.
  const handle = async (req: Request, res: Response, workspaceSlug: string | undefined): Promise<void> => {
    const buildServer = (liveUpdates: boolean): Server =>
      createSkillServer(endpointDeps(store, { workspaceSlug, liveUpdates }));
    if (deps.alwaysLive === true || store.isHttpLiveUpdates()) {
      await sessions.handle(req, res, { buildServer: () => buildServer(true), watch });
    } else {
      await handleStateless(req, res, () => buildServer(false));
    }
  };

  // Root aggregate: every globally-visible skill.
  router.all('/', async (req, res) => {
    await handle(req, res, undefined);
  });

  // Workspace-filtered aggregate: only the skills of an enabled workspace.
  router.all('/w/:slug', async (req, res) => {
    const slug = req.params.slug;
    const workspace = store.getWorkspace(slug);
    if (workspace === undefined) {
      sendError(res, HttpStatus.NotFound, `Unknown workspace "${slug}": ${store.knownWorkspaces()}`);
      return;
    }
    if (workspace.enabled === false) {
      sendError(res, HttpStatus.NotFound, `Workspace "${slug}" is disabled: enable it to serve its endpoint`);
      return;
    }
    await handle(req, res, slug);
  });

  return router;
}
