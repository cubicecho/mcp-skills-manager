// What the operator's actions take and answer, whichever door they come through: GraphQL, or the routes for files.
import { z } from 'zod';
import { API_KEY_REQUEST_DEFAULTS, SKILL_FILE_DEFAULTS } from './defaults.ts';
import { skillToolModeSchema } from './settings.ts';
import { fileEncodingSchema, skillFormatSchema, skillRelPathSchema, skillSchema } from './skill.ts';
import { skillNameSchema } from './skill-name.ts';
import { gitSourceSchema } from './skill-source.ts';
import { slugSchema } from './slug.ts';
import { workspaceNameSchema } from './workspace.ts';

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

/** Creates a skill. */
export const createSkillRequestSchema = z.object({
  /** Id / route filter value; derived from `title` when omitted. */
  name: skillNameSchema.optional(),
  /** Free-form title used to derive `name` when it is not given. */
  title: z.string().optional(),
  /** One-line summary, written to frontmatter. */
  description: z.string().default(''),
  /** Markdown body (frontmatter is generated from name/description). */
  body: z.string().default(''),
  /** Layout: `file` → `<name>.md`, `dir` → `<name>/SKILL.md`. Left out, the web app's and scripts' is `file`, an agent's `dir`. */
  format: skillFormatSchema.optional(),
  /** Serve on the root `/mcp` aggregate. Omit for the default (true); false → workspace-scoped only. */
  global: z.boolean().optional(),
  /** Tags/categories, written to frontmatter. */
  tags: z.array(z.string()).optional(),
});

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
 * Body of POST /api/skills/import: creates a skill from an upload. The client normalizes an .md file, a picked
 * directory, or an unzipped .zip into this shape: a `format` plus a flat file
 * list. A `dir` import must include a `SKILL.md`; a `file` import carries the
 * single Markdown file written verbatim as `<name>.md`.
 */
export const importSkillRequestSchema = z.object({
  name: skillNameSchema.optional(),
  title: z.string().optional(),
  format: skillFormatSchema,
  files: z.array(skillFileContentSchema).min(1).max(SKILL_FILE_DEFAULTS.maxPerSkill),
  /** Replace the skill that has the name, keeping its settings; its content stays in the version history. */
  replace: z.boolean().optional(),
  /** The skill to replace: refused when another one has the name by now. */
  skillId: z.uuid().optional(),
  /** The version of it that is replaced: refused when its content has changed since. */
  baseVersion: baseVersionSchema,
});
/** What POST /api/skills/import accepts. */
export type ImportSkillRequest = z.infer<typeof importSkillRequestSchema>;

/** What an upload is answered with: the skill the files went to, at the version they made. */
export const uploadedSkillSchema = skillSchema.pick({ id: true, name: true, version: true });
/** The skill an upload's files went to. */
export type UploadedSkill = z.infer<typeof uploadedSkillSchema>;

/** Creates a skill linked to a folder in a git repo, fetching it right away. */
export const importGitSkillRequestSchema = gitSourceSchema.extend({
  /** Id for the new skill; the upstream frontmatter `name` (else the folder name) when omitted. */
  name: skillNameSchema.optional(),
  /** Serve on the root `/mcp` aggregate. Omit for the default (true); false → workspace-scoped only. */
  global: z.boolean().optional(),
});

/** Adds or overwrites one supporting file; makes a `file` skill a `dir` one. Body of PUT /api/skills/:id/files. */
export const writeSkillFileRequestSchema = skillFileContentSchema.extend({
  baseVersion: baseVersionSchema,
  /** Refuse it when the path already holds a file or folder, whoever made it. */
  mustBeNew: z.boolean().optional(),
});

/**
 * One supporting file, as GET /api/skills/:id/files/content?path=… answers it. Binary files come back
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
/** One supporting file with its content. */
export type SkillFileRead = z.infer<typeof skillFileReadSchema>;

/** Creates an empty folder in a skill. */
export const createSkillFolderRequestSchema = z.object({
  /** Directory path relative to the skill root, e.g. "reference/examples". */
  path: skillRelPathSchema,
  baseVersion: baseVersionSchema,
});

/** Renames or moves a file or folder of a skill. */
export const moveSkillPathRequestSchema = z.object({
  /** Existing file/folder path, relative to the skill root. */
  from: skillRelPathSchema,
  /** New path, relative to the skill root. */
  to: skillRelPathSchema,
  baseVersion: baseVersionSchema,
});

/** Changes a skill. */
export const updateSkillRequestSchema = z.object({
  /** Rename the skill. */
  name: skillNameSchema.optional(),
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
/** A change of a skill. */
export type UpdateSkillRequest = z.infer<typeof updateSkillRequestSchema>;

/** Creates a workspace. */
export const createWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema,
  /** Slug for the URL; derived from `name` when omitted. */
  slug: slugSchema.optional(),
  enabled: z.boolean().optional(),
  description: z.string().optional(),
  skills: z.array(skillNameSchema).optional(),
  /** The members by id, instead of `skills`. A skill deleted since is left out. */
  skillIds: z.array(z.uuid()).optional(),
  /** Override the global skill-tool mode for this workspace's endpoint (omit to inherit). */
  skillToolMode: skillToolModeSchema.optional(),
});

/** Changes a workspace; a new name moves the slug with it. */
export const updateWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema.optional(),
  enabled: z.boolean().optional(),
  description: z.string().optional(),
  /** Full replacement of the member list when provided. */
  skills: z.array(skillNameSchema).optional(),
  /** The same by id, instead of `skills`: a later skill of the same name is not meant. One deleted since is left out. */
  skillIds: z.array(z.uuid()).optional(),
  /** The version the edit was based on. It is refused when the workspace has changed since. */
  baseVersion: z.number().int().positive().optional(),
  /** Set to override the global skill-tool mode, or `null` to clear the override and inherit. */
  skillToolMode: skillToolModeSchema.nullable().optional(),
});

/** What makes an API key. */
export const createApiKeyRequestSchema = z.object({
  /** What to call it: the agent or client that will hold it. */
  name: z
    .string()
    .trim()
    .min(1, 'Give the key a name.')
    .max(API_KEY_REQUEST_DEFAULTS.nameLength, `A name has ${API_KEY_REQUEST_DEFAULTS.nameLength} characters at most.`),
  /** Left out, it never expires. */
  expiresInDays: z.number().int().min(1).max(API_KEY_REQUEST_DEFAULTS.maxExpiresInDays).optional(),
});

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
  /** The id an unexpected failure is logged under, to find it by; only on a 500. */
  requestId: z.string().optional(),
});
/** The body of a non-2xx response. */
export type ApiError = z.infer<typeof apiErrorSchema>;
