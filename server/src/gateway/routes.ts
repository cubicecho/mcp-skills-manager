import { HttpStatus } from '@mcp-skills/shared';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { CredentialWatch } from '../auth/credential-watch.ts';
import { isKeyless } from '../auth/discover.ts';
import { identityOf } from '../auth/middleware.ts';
import type { ConfigStore } from '../config/store.ts';
import { sendError } from '../core/errors.ts';
import { SkillDoors } from './skill-doors.ts';

/** What the MCP endpoints need from the process that mounts them. */
export interface McpRouterDeps {
  /** The store the endpoints serve skills from. */
  store: ConfigStore;
  /** Ends streams and sessions whose key no longer holds. */
  watch: CredentialWatch;
  /** Serves every request; pass them to be able to close them on shutdown. */
  doors?: SkillDoors;
  /**
   * Serve every 2025-era request through a live session, whatever `httpLiveUpdates` says. The local daemon sets it,
   * so a stdio bridge gets the pushed updates an in-process stdio server would.
   */
  alwaysLive?: boolean;
}

/**
 * Builds the Streamable-HTTP MCP endpoints: `/` serves every global skill, `/w/:slug` one enabled workspace's.
 *
 * @param deps - The store, and optionally the doors, to close them on shutdown.
 * @returns The router to mount.
 *
 * @remarks
 * Every request goes through {@link SkillDoors}: the live door while `settings.httpLiveUpdates` is on, whose 2025-era
 * sessions can push notifications over SSE, and the stateless one otherwise. The setting is read on every request, so
 * a change needs no restart. A request let in without a credential (a modern `server/discover`) only ever reaches the
 * stateless door.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const { store, watch } = deps;
  const router = Router();
  const doors = deps.doors ?? new SkillDoors(store, watch);

  const handle = async (req: Request, res: Response, workspaceSlug: string | undefined): Promise<void> => {
    const isLiveOn = deps.alwaysLive === true || store.isHttpLiveUpdates();
    await doors.serve(req, res, { workspaceSlug, isLive: isLiveOn && isKeyless(req) === false });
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
