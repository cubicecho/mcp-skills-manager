import type {
  ServerStatus,
  Skill,
  SkillDetail,
  SkillSummary,
  SyncSkillResponse,
  WorkspaceConfig,
  WorkspaceStatus,
} from '@mcp-skills/shared';
import {
  createSkillFolderRequestSchema,
  createSkillRequestSchema,
  createWorkspaceRequestSchema,
  gitSourceSchema,
  HttpStatus,
  importGitSkillRequestSchema,
  importSkillRequestSchema,
  MS_PER_SECOND,
  moveSkillPathRequestSchema,
  slugify,
  slugSchema,
  updateSettingsRequestSchema,
  updateSkillRequestSchema,
  updateWorkspaceRequestSchema,
  workspaceConfigSchema,
  writeSkillFileRequestSchema,
} from '@mcp-skills/shared';
import { type Request, Router } from 'express';
import { z } from 'zod';
import { isAuthEffective } from '../auth.ts';
import type { ConfigStore } from '../config/store.ts';
import { HttpError } from '../errors.ts';
import { resolveSkillName } from '../skills/skill-name.ts';
import { SERVER_VERSION } from '../version.ts';

/** A skill version in a URL. */
const versionSchema = z.coerce.number().int().positive();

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
 * Reads the optional `baseVersion` query parameter.
 *
 * @param req - The request.
 * @returns The version, or undefined when none is given. Throws 400 for anything else.
 */
function baseVersionQuery(req: Request): number | undefined {
  return versionSchema.optional().parse(req.query.baseVersion);
}

/**
 * Resolves the name of a skill being created or imported, answering 400 when the request yields none.
 *
 * @param request - Parsed request body carrying an optional name and title.
 * @param action - Verb used in the error message.
 * @returns A valid skill slug.
 */
function requireSkillName(request: { name?: string; title?: string }, action: 'create' | 'import'): string {
  const name = resolveSkillName(request.name, request.title);
  if (!name) {
    throw new HttpError(HttpStatus.BadRequest, `A "name" or "title" is required to ${action} a skill`);
  }
  // An explicit name was checked at the request boundary, and a slugified title is a slug by construction.
  return name;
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

  /** Refuse a content edit to a skill whose content is owned by its git source. */
  const requireUnlinked = (name: string): void => {
    if (store.requireSkill(name).source) {
      throw new HttpError(
        HttpStatus.Conflict,
        `Skill "${name}" is linked to a git source`,
        'its content comes from the repo; sync it, or unlink it to edit it here',
      );
    }
  };

  router.get('/status', (_req, res) => {
    const status: ServerStatus = {
      version: SERVER_VERSION,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / MS_PER_SECOND),
      skillCount: store.getSkills().length,
      workspaceCount: store.getWorkspaces().length,
      // Report the *effective* auth state: SECURE_LOCAL_NET overrides the settings,
      // matching the auth middleware in app.ts.
      authEnabled: isAuthEffective(store.getSettings()),
      port,
    };
    res.json(status);
  });

  router.get('/settings', (_req, res) => {
    res.json(store.getSettingsView());
  });

  router.patch('/settings', async (req, res) => {
    const update = updateSettingsRequestSchema.parse(req.body);
    await store.updateSettings(update);
    res.json(store.getSettingsView());
  });

  router.get('/skills', (_req, res) => {
    res.json(store.getSkills().map((skill) => toSummary(store, skill)));
  });

  router.post('/skills', async (req, res) => {
    const request = createSkillRequestSchema.parse(req.body);
    const skill = await store.createSkill({
      name: requireSkillName(request, 'create'),
      description: request.description,
      body: request.body,
      format: request.format,
      global: request.global,
      tags: request.tags,
    });
    res.status(HttpStatus.Created).json(toDetail(store, skill));
  });

  // Create a skill from an uploaded .md / directory / zip (normalized client-side).
  router.post('/skills/import', async (req, res) => {
    const request = importSkillRequestSchema.parse(req.body);
    const name = requireSkillName(request, 'import');
    const files = request.files.map((file) => ({
      path: file.path,
      content: Buffer.from(file.content, file.encoding),
      executable: file.executable,
    }));
    if (request.replace === true && store.getSkill(name) !== undefined) {
      requireUnlinked(name);
    }
    const skill = await store.importSkill({ name, format: request.format, files, isReplacing: request.replace });
    res.status(HttpStatus.Created).json(toDetail(store, skill));
  });

  // Create a skill linked to a folder in a git repo, fetching it right away.
  router.post('/skills/import-git', async (req, res) => {
    const { name, global, ...source } = importGitSkillRequestSchema.parse(req.body);
    const skill = await store.importSkillFromSource({ name, source, global });
    res.status(HttpStatus.Created).json(toDetail(store, skill));
  });

  router.get('/skills/:name', (req, res) => {
    res.json(toDetail(store, store.requireSkill(req.params.name)));
  });

  router.patch('/skills/:name', async (req, res) => {
    const name = req.params.name;
    store.requireSkill(name);
    const update = updateSkillRequestSchema.parse(req.body);
    // A linked skill keeps its local-only settings (name, global, read-only) editable; its content is the repo's.
    const editsContent = update.description !== undefined || update.body !== undefined || update.tags !== undefined;
    if (editsContent) {
      requireUnlinked(name);
    }
    const skill = await store.updateSkill(name, update);
    res.json(toDetail(store, skill));
  });

  router.delete('/skills/:name', async (req, res) => {
    await store.deleteSkill(req.params.name);
    res.status(HttpStatus.NoContent).end();
  });

  // Link a skill to a folder in a git repo and replace its content with that folder.
  router.put('/skills/:name/source', async (req, res) => {
    const name = req.params.name;
    store.requireSkill(name);
    const source = gitSourceSchema.parse(req.body);
    res.json(toDetail(store, await store.linkSkillSource(name, source)));
  });

  // Drop a skill's git link; its content stays as last synced and becomes editable again.
  router.delete('/skills/:name/source', async (req, res) => {
    res.json(toDetail(store, await store.unlinkSkillSource(req.params.name)));
  });

  // Replace a linked skill's folder with the newest copy from its source.
  router.post('/skills/:name/sync', async (req, res) => {
    const { skill, changed } = await store.syncSkill(req.params.name);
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
    const name = req.params.name;
    requireUnlinked(name);
    res.json(toDetail(store, await store.restoreVersion(name, versionSchema.parse(req.params.version))));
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
    const name = req.params.name;
    store.requireSkill(name);
    res.json(await store.readSupportingFile(name, requirePathQuery(req)));
  });

  // Add or overwrite a supporting file (promotes a `file` skill to a `dir`).
  router.put('/skills/:name/files', async (req, res) => {
    const name = req.params.name;
    requireUnlinked(name);
    const request = writeSkillFileRequestSchema.parse(req.body);
    const content = Buffer.from(request.content, request.encoding);
    const skill = await store.writeSupportingFile(name, request.path, content, request);
    res.json(toDetail(store, skill));
  });

  // Create an empty sub-directory under a skill (promotes a `file` skill to a `dir`).
  router.post('/skills/:name/folders', async (req, res) => {
    const name = req.params.name;
    requireUnlinked(name);
    const request = createSkillFolderRequestSchema.parse(req.body);
    const skill = await store.createSupportingFolder(name, request.path, request.baseVersion);
    res.json(toDetail(store, skill));
  });

  // Rename or move a supporting file or folder.
  router.post('/skills/:name/files/move', async (req, res) => {
    const name = req.params.name;
    requireUnlinked(name);
    const request = moveSkillPathRequestSchema.parse(req.body);
    const skill = await store.moveSupportingPath(name, request.from, request.to, request.baseVersion);
    res.json(toDetail(store, skill));
  });

  // Delete a supporting file or folder: DELETE /skills/:name/files?path=<relative path>&baseVersion=<version>
  router.delete('/skills/:name/files', async (req, res) => {
    const name = req.params.name;
    requireUnlinked(name);
    const skill = await store.deleteSupportingFile(name, requirePathQuery(req), baseVersionQuery(req));
    res.json(toDetail(store, skill));
  });

  const workspacePath = (slug: string): string => `/mcp/w/${slug}`;
  const toWorkspaceStatus = (workspace: WorkspaceConfig): WorkspaceStatus => ({
    ...workspace,
    path: workspacePath(workspace.slug),
    resolvedCount: store.getSkillsForWorkspace(workspace).length,
  });

  const requireValidSlug = (slug: string): string => {
    const parsed = slugSchema.safeParse(slug);
    if (!parsed.success) {
      throw new HttpError(
        HttpStatus.BadRequest,
        `Invalid workspace slug "${slug}"`,
        'derive a name that yields a valid URL slug',
      );
    }
    return parsed.data;
  };

  router.get('/workspaces', (_req, res) => {
    res.json(store.getWorkspaces().map(toWorkspaceStatus));
  });

  router.post('/workspaces', async (req, res) => {
    const request = createWorkspaceRequestSchema.parse(req.body);
    const slug = requireValidSlug(request.slug ?? slugify(request.name));
    if (store.getWorkspace(slug)) {
      throw new HttpError(HttpStatus.Conflict, `Workspace "${slug}" already exists`);
    }
    const config = workspaceConfigSchema.parse({
      name: request.name,
      slug,
      enabled: request.enabled ?? true,
      description: request.description,
      skills: request.skills ?? [],
      skillToolMode: request.skillToolMode,
    });
    const saved = await store.saveWorkspace(config);
    res.status(HttpStatus.Created).json(toWorkspaceStatus(saved));
  });

  router.get('/workspaces/:slug', (req, res) => {
    res.json(toWorkspaceStatus(store.requireWorkspace(req.params.slug)));
  });

  router.patch('/workspaces/:slug', async (req, res) => {
    const existing = store.requireWorkspace(req.params.slug);
    const update = updateWorkspaceRequestSchema.parse(req.body);
    // Auto-slug: renaming re-derives the slug (and thus the URL). Keep the old
    // slug when the name is unchanged so member-only edits never move the URL.
    const name = update.name ?? existing.name;
    const slug = update.name !== undefined ? requireValidSlug(slugify(name)) : existing.slug;
    const collidesWithAnother = slug !== existing.slug && store.getWorkspace(slug) !== undefined;
    if (collidesWithAnother) {
      throw new HttpError(HttpStatus.Conflict, `Workspace "${slug}" already exists`);
    }
    // skillToolMode: undefined → keep; null → clear the override (inherit global); a value → set it.
    const skillToolMode =
      update.skillToolMode === undefined ? existing.skillToolMode : (update.skillToolMode ?? undefined);
    const next = workspaceConfigSchema.parse({
      ...existing,
      name,
      slug,
      enabled: update.enabled ?? existing.enabled,
      description: update.description !== undefined ? update.description : existing.description,
      skills: update.skills ?? existing.skills,
      skillToolMode,
    });
    const saved = await store.saveWorkspace(next);
    if (slug !== existing.slug) {
      await store.deleteWorkspace(existing.slug);
    }
    res.json(toWorkspaceStatus(saved));
  });

  router.delete('/workspaces/:slug', async (req, res) => {
    await store.deleteWorkspace(req.params.slug);
    res.status(HttpStatus.NoContent).end();
  });

  router.post('/reload', async (_req, res) => {
    const state = await store.reload();
    res.json({ reloaded: true, skillCount: state.skills.length, workspaceCount: state.workspaces.length });
  });

  return router;
}
