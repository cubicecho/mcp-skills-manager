import { z } from 'zod';
import { API_KEY_LIMITS, MAX_SKILL_FILES } from './defaults.ts';
import { skillToolModeSchema } from './settings.ts';
import {
  fileEncodingSchema,
  SkillChange,
  skillFileSchema,
  skillFormatSchema,
  skillRelPathSchema,
  skillSchema,
} from './skill.ts';
import { gitSourceSchema } from './skill-source.ts';
import { slugSchema } from './slug.ts';
import { workspaceNameSchema, workspaceSchema } from './workspace.ts';

/**
 * DTOs for the management REST API (/api/*).
 * All endpoints require `Authorization: Bearer <token>` unless auth is disabled.
 */

/** The version an edit was based on; the edit is refused when what it changes has changed since. */
const baseVersionSchema = z.number().int().positive().optional();

/** Runtime usage stats for a skill: how often it has been loaded over MCP, and when last. */
export const skillUsageSchema = z.object({
  /** Number of times the skill body has been loaded (per-skill tool or `load_skill`). */
  count: z.number().int().nonnegative(),
  /** ISO 8601 timestamp of the most recent load, or null if never loaded. */
  lastUsedAt: z.string().nullable(),
});
/** A skill's load count and the time of its last load. */
export type SkillUsage = z.infer<typeof skillUsageSchema>;

/** A skill with its full Markdown body, as loaded, plus its usage — GET /api/skills/:name. */
export const skillDetailSchema = skillSchema.extend({
  /** Load-usage stats for the skill. */
  usage: skillUsageSchema.default({ count: 0, lastUsedAt: null }),
});
/** A skill with its body and usage. */
export type SkillDetail = z.infer<typeof skillDetailSchema>;

/** A skill without its body — the shape returned by GET /api/skills. */
export const skillSummarySchema = skillDetailSchema.omit({ body: true, frontmatter: true });
/** A skill without its body or frontmatter. */
export type SkillSummary = z.infer<typeof skillSummarySchema>;

/** Body of POST /api/skills. */
export const createSkillRequestSchema = z.object({
  /** Id / route filter value; derived from `title` when omitted. */
  name: slugSchema.optional(),
  /** Free-form title used to derive `name` when it is not given. */
  title: z.string().optional(),
  /** One-line summary, written to frontmatter. */
  description: z.string().default(''),
  /** Markdown body (frontmatter is generated from name/description). */
  body: z.string().default(''),
  /** Layout: `file` → `<name>.md`, `dir` → `<name>/SKILL.md`. Left out, REST writes `file` and MCP `dir`. */
  format: skillFormatSchema.optional(),
  /** Serve on the root `/mcp` aggregate. Omit for the default (true); false → workspace-scoped only. */
  global: z.boolean().optional(),
  /** Tags/categories, written to frontmatter. */
  tags: z.array(z.string()).optional(),
});
/** What POST /api/skills accepts. */
export type CreateSkillRequest = z.infer<typeof createSkillRequestSchema>;

/**
 * One file in an upload payload. `content` is the raw file body, encoded as
 * `utf8` text or `base64` (used for binary supporting files). `path` is relative
 * to the skill's root, e.g. "SKILL.md" or "scripts/run.py".
 */
export const skillFileContentSchema = z.object({
  path: skillRelPathSchema,
  content: z.string(),
  encoding: fileEncodingSchema.default('utf8'),
  /** Whether the file is executable; left out when the upload cannot tell, and a file it replaces then decides. */
  executable: z.boolean().optional(),
});
/** One file of an upload: its path, content and encoding. */
export type SkillFileContent = z.infer<typeof skillFileContentSchema>;

/**
 * Body of POST /api/skills/import: create a skill from an upload. The client normalizes an .md file, a picked
 * directory, or an unzipped .zip into this shape: a `format` plus a flat file
 * list. A `dir` import must include a `SKILL.md`; a `file` import carries the
 * single Markdown file written verbatim as `<name>.md`.
 */
export const importSkillRequestSchema = z.object({
  name: slugSchema.optional(),
  title: z.string().optional(),
  format: skillFormatSchema,
  files: z.array(skillFileContentSchema).min(1).max(MAX_SKILL_FILES),
  /** Replace the skill that has the name, keeping its settings; its content stays in the version history. */
  replace: z.boolean().optional(),
  /** The skill to replace: refused when another one has the name by now. */
  skillId: z.uuid().optional(),
  /** The version of it that is replaced: refused when its content has changed since. */
  baseVersion: baseVersionSchema,
});
/** What POST /api/skills/import accepts. */
export type ImportSkillRequest = z.infer<typeof importSkillRequestSchema>;

/** Body of POST /api/skills/import-git: create a skill linked to a folder in a git repo, fetching it right away. */
export const importGitSkillRequestSchema = gitSourceSchema.extend({
  /** Id for the new skill; the upstream frontmatter `name` (else the folder name) when omitted. */
  name: slugSchema.optional(),
  /** Serve on the root `/mcp` aggregate. Omit for the default (true); false → workspace-scoped only. */
  global: z.boolean().optional(),
});
/** What POST /api/skills/import-git accepts. */
export type ImportGitSkillRequest = z.infer<typeof importGitSkillRequestSchema>;

/** Body of PUT /api/skills/:name/files: add or overwrite one supporting file; promotes a `file` skill to `dir`. */
export const writeSkillFileRequestSchema = skillFileContentSchema.extend({
  baseVersion: baseVersionSchema,
  /** Refuse it when the path already holds a file or folder, whoever made it. */
  mustBeNew: z.boolean().optional(),
});
/** What PUT /api/skills/:name/files accepts. */
export type WriteSkillFileRequest = z.infer<typeof writeSkillFileRequestSchema>;

/**
 * Response of GET /api/skills/:name/files/content?path=…: one supporting file. Binary files come back
 * base64-encoded with `binary: true`.
 */
export const skillFileReadSchema = z.object({
  path: z.string(),
  content: z.string(),
  encoding: fileEncodingSchema,
  size: z.number().int().nonnegative(),
  /** True when the file is not valid UTF-8 text and should not be opened in the text editor. */
  binary: z.boolean(),
  /** The skill's version the file was read at, to send back as `baseVersion`. */
  version: z.number().int().positive(),
});
/** One supporting file as GET /api/skills/:name/files/content returns it. */
export type SkillFileRead = z.infer<typeof skillFileReadSchema>;

/** Body of POST /api/skills/:name/folders: create an empty sub-directory. */
export const createSkillFolderRequestSchema = z.object({
  /** Directory path relative to the skill root, e.g. "reference/examples". */
  path: skillRelPathSchema,
  baseVersion: baseVersionSchema,
});
/** What POST /api/skills/:name/folders accepts. */
export type CreateSkillFolderRequest = z.infer<typeof createSkillFolderRequestSchema>;

/** Body of POST /api/skills/:name/files/move: rename or move a file or folder. */
export const moveSkillPathRequestSchema = z.object({
  /** Existing file/folder path, relative to the skill root. */
  from: skillRelPathSchema,
  /** New path, relative to the skill root. */
  to: skillRelPathSchema,
  baseVersion: baseVersionSchema,
});
/** What POST /api/skills/:name/files/move accepts. */
export type MoveSkillPathRequest = z.infer<typeof moveSkillPathRequestSchema>;

/** One version of a skill before its current one — GET /api/skills/:name/versions. */
export const skillVersionSummarySchema = z.object({
  version: z.number().int().positive(),
  /** What made it. */
  change: z.enum(SkillChange),
  /** When it was made, ISO 8601. */
  savedAt: z.string(),
});
/** One earlier version of a skill, without its content. */
export type SkillVersionSummary = z.infer<typeof skillVersionSummarySchema>;

/** One version of a skill with what it held — GET /api/skills/:name/versions/:version. */
export const skillVersionDetailSchema = skillVersionSummarySchema.extend({
  format: skillFormatSchema,
  description: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  files: z.array(skillFileSchema),
});
/** One earlier version of a skill with its content. */
export type SkillVersionDetail = z.infer<typeof skillVersionDetailSchema>;

/** Body of PATCH /api/skills/:name. */
export const updateSkillRequestSchema = z.object({
  /** Rename the skill. */
  name: slugSchema.optional(),
  description: z.string().optional(),
  body: z.string().optional(),
  /** Toggle whether the skill is served on the root `/mcp` aggregate. */
  global: z.boolean().optional(),
  /** Mark the skill read-only (agents can no longer modify it over MCP) or lift that protection. */
  readOnly: z.boolean().optional(),
  /** Replace the skill's tags/categories. */
  tags: z.array(z.string()).optional(),
  baseVersion: baseVersionSchema,
});
/** What PATCH /api/skills/:name accepts. */
export type UpdateSkillRequest = z.infer<typeof updateSkillRequestSchema>;

/** Response of POST /api/skills/:name/sync. */
export const syncSkillResponseSchema = z.object({
  skill: skillDetailSchema,
  /** False when the source was already at the commit the skill was last synced from. */
  changed: z.boolean(),
});
/** What POST /api/skills/:name/sync returns. */
export type SyncSkillResponse = z.infer<typeof syncSkillResponseSchema>;

/** A workspace as returned by /api/workspaces, with the derived endpoint path. */
export const workspaceStatusSchema = workspaceSchema.extend({
  /** Endpoint path of the workspace's filtered aggregate, e.g. "/mcp/w/backend". */
  path: z.string(),
  /** Number of member skills that currently exist. */
  resolvedCount: z.number().int().nonnegative(),
});
/** A workspace with its endpoint path and resolved skill count. */
export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

/** Body of POST /api/workspaces. */
export const createWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema,
  /** Slug for the URL; derived from `name` when omitted. */
  slug: slugSchema.optional(),
  enabled: z.boolean().optional(),
  description: z.string().optional(),
  skills: z.array(slugSchema).optional(),
  /** The members by id, instead of `skills`. A skill deleted since is left out. */
  skillIds: z.array(z.uuid()).optional(),
  /** Override the global skill-tool mode for this workspace's endpoint (omit to inherit). */
  skillToolMode: skillToolModeSchema.optional(),
});
/** What POST /api/workspaces accepts. */
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>;

/** Body of PATCH /api/workspaces/:slug; a new name moves the slug with it. */
export const updateWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema.optional(),
  enabled: z.boolean().optional(),
  description: z.string().optional(),
  /** Full replacement of the member list when provided. */
  skills: z.array(slugSchema).optional(),
  /** The same by id, instead of `skills`: a later skill of the same name is not meant. One deleted since is left out. */
  skillIds: z.array(z.uuid()).optional(),
  /** The version the edit was based on. It is refused when the workspace has changed since. */
  baseVersion: z.number().int().positive().optional(),
  /** Set to override the global skill-tool mode, or `null` to clear the override and inherit. */
  skillToolMode: skillToolModeSchema.nullable().optional(),
});
/** What PATCH /api/workspaces/:slug accepts. */
export type UpdateWorkspaceRequest = z.infer<typeof updateWorkspaceRequestSchema>;

/** What makes an API key. */
export const createApiKeyRequestSchema = z.object({
  /** What to call it: the agent or client that will hold it. */
  name: z
    .string()
    .trim()
    .min(1, 'Give the key a name.')
    .max(API_KEY_LIMITS.nameLength, `A name has ${API_KEY_LIMITS.nameLength} characters at most.`),
  /** Left out, it never expires. */
  expiresInDays: z.number().int().min(1).max(API_KEY_LIMITS.maxExpiresInDays).optional(),
});

/** Response of GET /api/status. */
export const serverStatusSchema = z.object({
  version: z.string(),
  /** Seconds since the server process started serving. */
  uptimeSeconds: z.number(),
  skillCount: z.number(),
  workspaceCount: z.number(),
  /** The port the HTTP server is actually listening on. */
  port: z.number(),
});
/** What GET /api/status returns. */
export type ServerStatus = z.infer<typeof serverStatusSchema>;

/** Failures a client can do something about. */
export const ApiErrorCode = {
  /** The edit was based on a version since changed. */
  StaleEdit: 'stale_edit',
  /** An upload's name is taken, and it may replace what has it. */
  SkillExists: 'skill_exists',
  /** A new file's path already holds something. */
  PathExists: 'path_exists',
} as const;
/** A failure a client can do something about, one of {@link ApiErrorCode}. */
export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

/** Standard error envelope for non-2xx responses. */
export const apiErrorSchema = z.object({
  error: z.string(),
  detail: z.string().optional(),
  /** Names a failure a client handles; absent on the others. */
  code: z.enum(ApiErrorCode).optional(),
});
/** The body of a non-2xx response. */
export type ApiError = z.infer<typeof apiErrorSchema>;
