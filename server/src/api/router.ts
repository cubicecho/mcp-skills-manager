import type {
  ServerStatus,
  Skill,
  SkillDetail,
  SkillSummary,
  SyncSkillResponse,
  Workspace,
  WorkspaceStatus,
} from '@mcp-skills/shared';
import { HttpStatus, MS_PER_SECOND } from '@mcp-skills/shared';
import { type Request, Router } from 'express';
import { z } from 'zod';
import { isAuthEffective } from '../auth.ts';
import type { ConfigStore, SkillRef, WorkspaceRef } from '../config/store.ts';
import { HttpError } from '../errors.ts';
import { SERVER_VERSION } from '../version.ts';
import { createActions, versionSchema } from './actions.ts';

/**
 * Says how the server stands.
 *
 * @param store - The store, for the counts and the settings.
 * @param port - The port it listens on.
 * @param startedAt - When it started, in ms since the epoch.
 * @returns The status.
 */
export function statusOf(store: ConfigStore, port: number, startedAt: number): ServerStatus {
  return {
    version: SERVER_VERSION,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / MS_PER_SECOND),
    skillCount: store.getSkills().length,
    workspaceCount: store.getWorkspaces().length,
    // Report the *effective* auth state: SECURE_LOCAL_NET overrides the settings,
    // matching the auth middleware in app.ts.
    authEnabled: isAuthEffective(store.getSettings()),
    port,
  };
}

/**
 * Names a workspace's MCP endpoint.
 *
 * @param slug - Its slug.
 * @returns The path.
 */
export function workspacePath(slug: string): string {
  return `/mcp/w/${slug}`;
}

/** What the management API needs from the process that mounts it. */
export interface ApiDeps {
  /** The store every route reads and writes. */
  store: ConfigStore;
  /** The port the HTTP server is listening on, surfaced via GET /status. */
  port: number;
}

/**
 * Builds the body-less API view of a skill.
 *
 * @param store - Store supplying the usage stats.
 * @param skill - Skill to render.
 * @returns The summary DTO.
 */
function toSummary(store: ConfigStore, skill: Skill): SkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    format: skill.format,
    global: skill.global,
    readOnly: skill.readOnly,
    path: skill.path,
    updatedAt: skill.updatedAt,
    files: skill.files,
    tags: skill.tags,
    source: skill.source,
    version: skill.version,
    usage: store.getUsage(skill.name),
  };
}

/**
 * Builds the full API view of a skill.
 *
 * @param store - Store supplying the usage stats.
 * @param skill - Skill to render.
 * @returns The summary plus body and frontmatter.
 */
function toDetail(store: ConfigStore, skill: Skill): SkillDetail {
  return { ...toSummary(store, skill), body: skill.body, frontmatter: skill.frontmatter };
}

/**
 * Reads the `path` query parameter of a supporting-file request, answering 400 when it is missing.
 *
 * @param req - Request whose query string carries the path.
 * @returns The non-empty path, relative to the skill root.
 */
function requirePathQuery(req: Request): string {
  const relPath = req.query.path;
  const isUsable = typeof relPath === 'string' && relPath !== '';
  if (isUsable === false) {
    throw new HttpError(HttpStatus.BadRequest, 'A "path" query parameter is required');
  }
  return relPath;
}

/**
 * Says which skill a request under `/skills/:name` means.
 *
 * @param req - The request.
 * @returns Its `skillId` query parameter when given, so a later skill of the same name is not meant, else its name.
 */
function skillRef(req: Request): SkillRef {
  const { skillId } = req.query;
  return skillId === undefined ? String(req.params.name) : { id: z.uuid().parse(skillId) };
}

/**
 * Says which workspace a request under `/workspaces/:slug` means.
 *
 * @param req - The request.
 * @returns Its `workspaceId` query parameter when given, so a later workspace of the same slug is not meant, else its slug.
 */
function workspaceRef(req: Request): WorkspaceRef {
  const { workspaceId } = req.query;
  return workspaceId === undefined ? String(req.params.slug) : { id: z.uuid().parse(workspaceId) };
}

/**
 * Builds the management REST API mounted at /api.
 *
 * @param deps - Store and listening port.
 * @returns The router; errors thrown by its handlers reach the error middleware.
 */
export function createApiRouter(deps: ApiDeps): Router {
  const { store, port } = deps;
  const startedAt = Date.now();
  const router = Router();

  const actions = createActions(store);

  router.get('/status', (_req, res) => {
    res.json(statusOf(store, port, startedAt));
  });

  router.get('/settings', (_req, res) => {
    res.json(store.getSettingsView());
  });

  router.patch('/settings', async (req, res) => {
    await actions.updateSettings(req.body);
    res.json(store.getSettingsView());
  });

  router.get('/skills', (_req, res) => {
    res.json(store.getSkills().map((skill) => toSummary(store, skill)));
  });

  router.post('/skills', async (req, res) => {
    res.status(HttpStatus.Created).json(toDetail(store, await actions.createSkill(req.body)));
  });

  // Create a skill from an uploaded .md / directory / zip (normalized client-side).
  router.post('/skills/import', async (req, res) => {
    res.status(HttpStatus.Created).json(toDetail(store, await actions.importSkill(req.body)));
  });

  // Create a skill linked to a folder in a git repo, fetching it right away.
  router.post('/skills/import-git', async (req, res) => {
    res.status(HttpStatus.Created).json(toDetail(store, await actions.importGitSkill(req.body)));
  });

  router.get('/skills/:name', (req, res) => {
    res.json(toDetail(store, store.requireSkill(req.params.name)));
  });

  router.patch('/skills/:name', async (req, res) => {
    res.json(toDetail(store, await actions.updateSkill(skillRef(req), req.body)));
  });

  router.delete('/skills/:name', async (req, res) => {
    await actions.deleteSkill(skillRef(req), req.query.baseVersion);
    res.status(HttpStatus.NoContent).end();
  });

  // Link a skill to a folder in a git repo and replace its content with that folder.
  router.put('/skills/:name/source', async (req, res) => {
    res.json(toDetail(store, await actions.linkSource(skillRef(req), req.body, req.query.baseVersion)));
  });

  // Drop a skill's git link; its content stays as last synced and becomes editable again.
  router.delete('/skills/:name/source', async (req, res) => {
    res.json(toDetail(store, await actions.unlinkSource(skillRef(req))));
  });

  // Replace a linked skill's folder with the newest copy from its source.
  router.post('/skills/:name/sync', async (req, res) => {
    const { skill, changed } = await actions.syncSkill(skillRef(req));
    const response: SyncSkillResponse = { skill: toDetail(store, skill), changed };
    res.json(response);
  });

  // The versions kept of a skill, newest first.
  router.get('/skills/:name/versions', async (req, res) => {
    res.json(await store.getVersions(req.params.name));
  });

  router.get('/skills/:name/versions/:version', async (req, res) => {
    store.requireSkill(req.params.name);
    res.json(await store.getVersion(req.params.name, versionSchema.parse(req.params.version)));
  });

  // Put a kept version's content back, as a new version.
  router.post('/skills/:name/versions/:version/restore', async (req, res) => {
    const { version } = req.params;
    res.json(toDetail(store, await actions.restoreVersion(skillRef(req), version, req.query.baseVersion)));
  });

  // Export a skill as a .zip download.
  router.get('/skills/:name/export', async (req, res) => {
    const name = req.params.name;
    const zip = await store.exportSkillZip(name);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.zip"`);
    res.send(zip);
  });

  // Read one supporting file's content: GET /skills/:name/files/content?path=<relative path>
  router.get('/skills/:name/files/content', async (req, res) => {
    const ref = skillRef(req);
    store.requireSkill(ref);
    res.json(await store.readSupportingFile(ref, requirePathQuery(req)));
  });

  // Add or overwrite a supporting file (promotes a `file` skill to a `dir`).
  router.put('/skills/:name/files', async (req, res) => {
    res.json(toDetail(store, await actions.writeFile(skillRef(req), req.body)));
  });

  // Create an empty sub-directory under a skill (promotes a `file` skill to a `dir`).
  router.post('/skills/:name/folders', async (req, res) => {
    res.json(toDetail(store, await actions.createFolder(skillRef(req), req.body)));
  });

  // Rename or move a supporting file or folder.
  router.post('/skills/:name/files/move', async (req, res) => {
    res.json(toDetail(store, await actions.movePath(skillRef(req), req.body)));
  });

  // Delete a supporting file or folder: DELETE /skills/:name/files?path=<relative path>&baseVersion=<version>
  router.delete('/skills/:name/files', async (req, res) => {
    const ref = skillRef(req);
    store.requireSkill(ref);
    const skill = await actions.deletePath(ref, requirePathQuery(req), req.query.baseVersion);
    res.json(toDetail(store, skill));
  });

  const toWorkspaceStatus = (workspace: Workspace): WorkspaceStatus => ({
    ...workspace,
    path: workspacePath(workspace.slug),
    resolvedCount: store.getSkillsForWorkspace(workspace).length,
  });

  router.get('/workspaces', (_req, res) => {
    res.json(store.getWorkspaces().map(toWorkspaceStatus));
  });

  router.post('/workspaces', async (req, res) => {
    res.status(HttpStatus.Created).json(toWorkspaceStatus(await actions.createWorkspace(req.body)));
  });

  router.get('/workspaces/:slug', (req, res) => {
    res.json(toWorkspaceStatus(store.requireWorkspace(req.params.slug)));
  });

  router.patch('/workspaces/:slug', async (req, res) => {
    res.json(toWorkspaceStatus(await actions.updateWorkspace(workspaceRef(req), req.body)));
  });

  router.delete('/workspaces/:slug', async (req, res) => {
    await actions.deleteWorkspace(workspaceRef(req), req.query.baseVersion);
    res.status(HttpStatus.NoContent).end();
  });

  router.post('/reload', async (_req, res) => {
    const state = await store.reload();
    res.json({ reloaded: true, skillCount: state.skills.length, workspaceCount: state.workspaces.length });
  });

  return router;
}
