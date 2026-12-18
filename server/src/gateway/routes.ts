import { createMcpHttpHandler, currentNodeRequest, isLegacyRequest, type McpHostHandler } from '@cubicecho/mcp-host';
import { HttpStatus } from '@mcp-skills/shared';
import { toWebRequest } from '@modelcontextprotocol/node';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { CredentialWatch } from '../auth/credential-watch.ts';
import { isKeyless } from '../auth/discover.ts';
import { identityOf } from '../auth/middleware.ts';
import type { ConfigStore } from '../config/store.ts';
import { errorMessage, loggableError, sendError } from '../core/errors.ts';
import { endpointDeps } from './endpoint.ts';
import { McpSessionManager } from './session-manager.ts';
import type { SkillServerDeps } from './skill-server.ts';
import { createSkillServer } from './skill-server.ts';

/** What the MCP endpoints need from the process that mounts them. */
export interface McpRouterDeps {
  /** The store the endpoints serve skills from. */
  store: ConfigStore;
  /** Ends streams whose key no longer holds. */
  watch: CredentialWatch;
  /** Serves every request no live session takes; pass one to be able to close it on shutdown. */
  door?: McpHostHandler;
  /** Holds the stateful sessions; pass one to be able to close them on shutdown. */
  sessions?: McpSessionManager;
  /**
   * Serve every 2025-era request through a live session, whatever `httpLiveUpdates` says. The local daemon sets it,
   * so a stdio bridge gets the pushed updates an in-process stdio server would.
   */
  alwaysLive?: boolean;
}

/** The endpoint each request was routed to, for the door's factory, which is handed only the request. */
const ENDPOINTS = new WeakMap<object, SkillServerDeps>();

/**
 * Builds the door that serves the skill endpoints on both protocol eras: modern requests per request, and 2025-era
 * ones without sessions.
 *
 * @returns The door. Close it on shutdown, before the store.
 *
 * @remarks
 * Its factory builds the skill server of the endpoint {@link createMcpRouter} chose for the request, and reads no
 * caller: a key-less `server/discover` reaches it too, and learns only the server's name, versions and capabilities.
 */
export function createSkillDoor(): McpHostHandler {
  return createMcpHttpHandler(
    () => {
      const request = currentNodeRequest();
      const deps = request === undefined ? undefined : ENDPOINTS.get(request);
      if (deps === undefined) {
        throw new Error('No MCP endpoint was chosen for this request');
      }
      return createSkillServer(deps);
    },
    {},
    (err) => console.warn(`MCP request failed: ${errorMessage(loggableError(err))}`),
  );
}

/**
 * Builds the Streamable-HTTP MCP endpoints: `/` serves every global skill, `/w/:slug` one enabled workspace's.
 *
 * @param deps - The store, and optionally the door and the session manager, to close them on shutdown.
 * @returns The router to mount.
 *
 * @remarks
 * Every request goes through the door ({@link createSkillDoor}), which keeps no session, unless it is of the 2025 era
 * and `settings.httpLiveUpdates` is on: then it goes through {@link McpSessionManager}, whose persistent sessions can
 * push notifications over SSE. The setting is read on every request, so a change needs no restart. A request let in
 * without a credential (a modern `server/discover`) only ever reaches the door.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const { store, watch } = deps;
  const router = Router();
  const door = deps.door ?? createSkillDoor();
  const sessions = deps.sessions ?? new McpSessionManager();

  const handle = async (req: Request, res: Response, workspaceSlug: string | undefined): Promise<void> => {
    const isLive = deps.alwaysLive === true || store.isHttpLiveUpdates();
    const takesSession = isLive && isKeyless(req) === false && (await isModernRequest(req)) === false;
    if (takesSession) {
      const buildServer = () => createSkillServer(endpointDeps(store, { workspaceSlug, liveUpdates: true }));
      await sessions.handle(req, res, { buildServer, watch });
      return;
    }
    // Only a session's server is built with live updates, so the door never advertises what it can't honor.
    ENDPOINTS.set(req, endpointDeps(store, { workspaceSlug, liveUpdates: false }));
    const identity = identityOf(req);
    // A long tool call outlives a revocation otherwise.
    const unfollow = identity && watch.follow(identity.credential, () => res.destroy());
    res.on('close', () => unfollow?.());
    await door(req, res);
  };

  // Root aggregate: every globally-visible skill.
  router.all('/', async (req, res) => {
    await handle(req, res, undefined);
  });

  // Workspace-filtered aggregate: only the skills of an enabled workspace.
  router.all('/w/:slug', async (req, res) => {
    const slug = req.params.slug;
    const workspace = store.getWorkspace(slug);
    if (workspace?.enabled === true) {
      await handle(req, res, slug);
      return;
    }
    // Someone with no identity learns neither which workspaces there are nor that this one exists.
    const isKnown = identityOf(req) !== undefined;
    if (isKnown && workspace !== undefined) {
      sendError(res, HttpStatus.NotFound, `Workspace "${slug}" is disabled: enable it to serve its endpoint`);
    } else if (isKnown) {
      sendError(res, HttpStatus.NotFound, `Unknown workspace "${slug}": ${servedWorkspaces(store)}`);
    } else {
      sendError(res, HttpStatus.NotFound, `Unknown workspace "${slug}"`);
    }
  });

  return router;
}

/**
 * Names the workspaces an endpoint is served for, for the error about one there is not.
 *
 * @param store - The store.
 * @returns One clause listing every enabled workspace's slug, or saying there are none.
 */
function servedWorkspaces(store: ConfigStore): string {
  const slugs = store
    .getWorkspaces()
    .filter((workspace) => workspace.enabled)
    .map((workspace) => workspace.slug);
  return slugs.length > 0 ? `the workspaces served are ${slugs.join(', ')}` : 'no workspace is served';
}

/**
 * Says whether a request speaks the modern revision, as the SDK's own handler would classify it.
 *
 * @param req - The request, its JSON body already parsed.
 * @returns True for a parsed body the SDK routes to its modern path; false for anything else, which a live session
 * takes (a GET or DELETE, a body that is not JSON, or a JSON-RPC message without the `_meta` claim).
 */
async function isModernRequest(req: Request): Promise<boolean> {
  // Without a parsed body the stream is still unread, and the 2025 transport reads it and answers as it always has.
  if (req.body === undefined) {
    return false;
  }
  const isLegacy = await isLegacyRequest(await toWebRequest(req, req.body), req.body);
  return isLegacy === false;
}
