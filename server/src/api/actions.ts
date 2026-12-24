// What an operator does to skills, workspaces and settings, checked once for both doors: GraphQL, and the routes for files.
// Agents' tools (gateway/authoring-tools.ts) have their own, narrower, rules and call the same store.
import type { Skill, Workspace } from '@mcp-skills/shared';
import {
  createSkillFolderRequestSchema,
  createSkillRequestSchema,
  createWorkspaceRequestSchema,
  gitSourceSchema,
  HttpStatus,
  importGitSkillRequestSchema,
  importSkillRequestSchema,
  moveSkillPathRequestSchema,
  skillRelPathSchema,
  slugify,
  slugSchema,
  updateSettingsRequestSchema,
  updateSkillRequestSchema,
  updateWorkspaceRequestSchema,
  workspaceConfigSchema,
  writeSkillFileRequestSchema,
} from '@mcp-skills/shared';
import { z } from 'zod';
import type { ConfigStore, SkillRef, WorkspaceRef } from '../config/store.ts';
import { HttpError } from '../core/errors.ts';
import { applyReplacements, type Replacement } from '../skills/replacements.ts';
import { resolveSkillName } from '../skills/skill-name.ts';

/** A skill version, as a request names it. */
const versionSchema = z.coerce.number().int().positive();

/**
 * Reads the version an edit was based on, when the request says.
 *
 * @param baseVersion - The version, as it arrived.
 * @returns It, or undefined.
 */
function parseBaseVersion(baseVersion: unknown): number | undefined {
  return versionSchema.optional().parse(baseVersion);
}

/**
 * Resolves the name of a skill being created or imported.
 *
 * @param request - The parsed request, carrying an optional name and title.
 * @param action - Verb used in the error message.
 * @returns A valid skill name. Throws 400 when the request yields none.
 */
function requireSkillName(request: { name?: string; title?: string }, action: 'create' | 'import'): string {
  const name = resolveSkillName(request.name, request.title);
  if (!name) {
    throw new HttpError(HttpStatus.BadRequest, `A "name" or "title" is required to ${action} a skill`);
  }
  // An explicit name was checked at the request boundary, and one derived from a title is valid by construction.
  return name;
}

/**
 * Checks a workspace slug.
 *
 * @param slug - The slug.
 * @returns It. Throws 400 when it is none.
 */
function requireSlug(slug: string): string {
  const parsed = slugSchema.safeParse(slug);
  if (parsed.success === false) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `Invalid workspace slug "${slug}"`,
      'derive a name that yields a valid URL slug',
    );
  }
  return parsed.data;
}

/**
 * Says which skills a request lists, by id where it gives ids.
 *
 * @param request - The request.
 * @returns The skills, or undefined when it lists none. Throws 400 when it lists them both ways.
 */
function requestedMembers(request: { skills?: string[]; skillIds?: string[] }): SkillRef[] | undefined {
  const { skills, skillIds } = request;
  const isListedTwice = skills !== undefined && skillIds !== undefined;
  if (isListedTwice) {
    throw new HttpError(HttpStatus.BadRequest, 'List the members in "skills" or in "skillIds", not in both');
  }
  return skillIds?.map((id) => ({ id })) ?? skills;
}

/** The operator's actions. Each parses its request, and throws a ZodError or an HttpError for one it refuses. */
export interface Actions {
  createSkill: (request: unknown) => Promise<Skill>;
  /** Creates a skill from an upload, or replaces one. */
  importSkill: (request: unknown) => Promise<Skill>;
  /** Creates a skill linked to a folder in a git repo. */
  importGitSkill: (request: unknown) => Promise<Skill>;
  updateSkill: (ref: SkillRef, request: unknown) => Promise<Skill>;
  /** Swaps exact passages of a skill's body, or of one of its files when `path` is given. */
  editSkill: (ref: SkillRef, edits: Replacement[], path?: string) => Promise<Skill>;
  deleteSkill: (ref: SkillRef, baseVersion?: unknown) => Promise<void>;
  linkSource: (ref: SkillRef, request: unknown, baseVersion?: unknown) => Promise<Skill>;
  unlinkSource: (ref: SkillRef) => Promise<Skill>;
  syncSkill: (ref: SkillRef) => Promise<{ skill: Skill; changed: boolean }>;
  restoreVersion: (ref: SkillRef, version: unknown, baseVersion?: unknown) => Promise<Skill>;
  writeFile: (ref: SkillRef, request: unknown) => Promise<Skill>;
  createFolder: (ref: SkillRef, request: unknown) => Promise<Skill>;
  movePath: (ref: SkillRef, request: unknown) => Promise<Skill>;
  deletePath: (ref: SkillRef, path: unknown, baseVersion: unknown) => Promise<Skill>;
  createWorkspace: (request: unknown) => Promise<Workspace>;
  updateWorkspace: (ref: WorkspaceRef, request: unknown) => Promise<Workspace>;
  deleteWorkspace: (ref: WorkspaceRef, baseVersion?: unknown) => Promise<void>;
  updateSettings: (request: unknown) => Promise<void>;
}

/**
 * Builds the operator's actions.
 *
 * @param store - The store they read and write.
 * @returns The actions.
 */
export function createActions(store: ConfigStore): Actions {
  /** Refuses a content edit to a skill whose content is owned by its git source. */
  const requireUnlinked = (ref: SkillRef): void => {
    const { name, source } = store.requireSkill(ref);
    if (source !== undefined) {
      throw new HttpError(
        HttpStatus.Conflict,
        `Skill "${name}" is linked to a git source`,
        'its content comes from the repo; sync it, or unlink it to edit it here',
      );
    }
  };

  return {
    createSkill: async (request) => {
      const { title, name, ...fields } = createSkillRequestSchema.parse(request);
      return store.createSkill({ ...fields, name: requireSkillName({ name, title }, 'create') });
    },
    importSkill: async (request) => {
      const { files, format, replace, skillId, baseVersion, ...named } = importSkillRequestSchema.parse(request);
      const name = requireSkillName(named, 'import');
      const isReplacing = replace === true;
      const existing = store.getSkill(name);
      if (isReplacing && existing !== undefined) {
        requireUnlinked({ id: existing.id });
      }
      return store.importSkill({
        name,
        format,
        isReplacing,
        replacedId: skillId,
        baseVersion,
        files: files.map(({ path, content, encoding, executable }) => ({
          path,
          content: Buffer.from(content, encoding),
          executable,
        })),
      });
    },
    importGitSkill: async (request) => {
      const { name, global, ...source } = importGitSkillRequestSchema.parse(request);
      return store.importSkillFromSource({ name, source, global });
    },
    updateSkill: async (ref, request) => {
      store.requireSkill(ref);
      const update = updateSkillRequestSchema.parse(request);
      // A linked skill keeps its local-only settings (name, global, read-only) editable; its content is the repo's.
      const editsContent = update.description !== undefined || update.body !== undefined || update.tags !== undefined;
      if (editsContent) {
        requireUnlinked(ref);
      }
      return store.updateSkill(ref, update);
    },
    editSkill: async (ref, edits, path) => {
      requireUnlinked(ref);
      const replace = (text: string): string => applyReplacements(text, edits).text;
      return path === undefined
        ? store.rewriteBody(ref, replace)
        : store.rewriteTextFile(ref, skillRelPathSchema.parse(path), replace);
    },
    deleteSkill: async (ref, baseVersion) => store.deleteSkill(ref, parseBaseVersion(baseVersion)),
    linkSource: async (ref, request, baseVersion) => {
      store.requireSkill(ref);
      return store.linkSkillSource(ref, gitSourceSchema.parse(request), parseBaseVersion(baseVersion));
    },
    unlinkSource: (ref) => store.unlinkSkillSource(ref),
    syncSkill: (ref) => store.syncSkill(ref),
    restoreVersion: async (ref, version, baseVersion) => {
      requireUnlinked(ref);
      return store.restoreVersion(ref, versionSchema.parse(version), parseBaseVersion(baseVersion));
    },
    writeFile: async (ref, request) => {
      requireUnlinked(ref);
      const { path, content, encoding, ...options } = writeSkillFileRequestSchema.parse(request);
      return store.writeSupportingFile(ref, path, Buffer.from(content, encoding), options);
    },
    createFolder: async (ref, request) => {
      requireUnlinked(ref);
      const { path, baseVersion } = createSkillFolderRequestSchema.parse(request);
      return store.createSupportingFolder(ref, path, baseVersion);
    },
    movePath: async (ref, request) => {
      requireUnlinked(ref);
      const { from, to, baseVersion } = moveSkillPathRequestSchema.parse(request);
      return store.moveSupportingPath(ref, from, to, baseVersion);
    },
    deletePath: async (ref, path, baseVersion) => {
      requireUnlinked(ref);
      return store.deleteSupportingFile(ref, z.string().parse(path), parseBaseVersion(baseVersion));
    },
    createWorkspace: async (request) => {
      const { slug: chosen, enabled = true, skills, skillIds, ...fields } = createWorkspaceRequestSchema.parse(request);
      const slug = requireSlug(chosen ?? slugify(fields.name));
      const members = requestedMembers({ skills, skillIds });
      return store.createWorkspace(workspaceConfigSchema.parse({ ...fields, slug, enabled }), members);
    },
    updateWorkspace: async (ref, request) => {
      const { baseVersion, skills, skillIds, ...fields } = updateWorkspaceRequestSchema.parse(request);
      const members = requestedMembers({ skills, skillIds });
      // A new name makes a new slug, and with it the endpoint's address.
      const slug = fields.name === undefined ? undefined : requireSlug(slugify(fields.name));
      const patch = { ...fields, slug, skills: members };
      const given = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      return store.updateWorkspace(ref, given, baseVersion);
    },
    deleteWorkspace: async (ref, baseVersion) => store.deleteWorkspace(ref, parseBaseVersion(baseVersion)),
    updateSettings: async (request) => {
      await store.updateSettings(updateSettingsRequestSchema.parse(request));
    },
  };
}
