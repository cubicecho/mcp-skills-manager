import { z } from 'zod';
import { LISTEN_DEFAULTS } from './defaults.ts';

/**
 * How skills are advertised as MCP tools.
 *
 * @remarks
 * `per-skill` serves one no-arg tool per skill, so every skill's name and description loads into the client's
 * context up front. `loader` serves a fixed pair, `list_skills` and `load_skill(name)`, and the model looks a name
 * up before loading it. Skills stay reachable as resources (`skill://<name>`) in both modes.
 */
export const skillToolModeSchema = z.enum(['per-skill', 'loader']);
/** One of the two ways skills are advertised as MCP tools. */
export type SkillToolMode = z.infer<typeof skillToolModeSchema>;

/**
 * The skill-authoring tools an MCP endpoint serves. `settings.disabledAuthoringTools` names the
 * ones to leave out.
 */
export const authoringToolNameSchema = z.enum([
  'create_skill',
  'update_skill',
  'edit_skill',
  'rename_skill',
  'delete_skill',
  'write_skill_file',
  'read_skill_file',
  'create_skill_folder',
  'move_skill_file',
  'delete_skill_file',
  'sync_skill',
]);
/** The name of one skill-authoring tool. */
export type AuthoringToolName = z.infer<typeof authoringToolNameSchema>;

/**
 * The server's settings, kept in the database. Also the shape of the DATA_DIR/config/settings.json an older version
 * kept, which is imported on first start; keys it does not name are dropped then.
 */
export const settingsFileSchema = z
  .object({
    /** HTTP port. Env PORT wins over this. */
    port: z.number().int().positive().default(LISTEN_DEFAULTS.port),
    /**
     * Whether agents may author and update skills over MCP (the create_skill, update_skill,
     * write_skill_file, … tools); false makes every MCP endpoint read-only.
     */
    authoringEnabled: z.boolean().default(true),
    /**
     * Authoring tools left out of every MCP endpoint while authoring is enabled, by name (see
     * authoringToolNameSchema). A name that is not an authoring tool is ignored, so a tool
     * this version no longer has never stops the settings from loading.
     */
    disabledAuthoringTools: z.array(z.string()).default([]),
    /** Default for how skills are advertised as MCP tools; a workspace may override it. See skillToolModeSchema. */
    skillToolMode: skillToolModeSchema.default('per-skill'),
    /**
     * Serves 2025-era clients of the HTTP `/mcp` endpoints in stateful mode, so the server can push resource updates
     * (`notifications/resources/list_changed`, `resources/updated`) to them over SSE. Stateful mode keeps a session
     * and its `Mcp-Session-Id` alive per client, so it pays off only when a client subscribes instead of re-polling.
     * When false, `/mcp` is stateless: a fresh server per request and no push. Modern clients are served per request
     * either way.
     */
    httpLiveUpdates: z.boolean().default(false),
    /**
     * Announces the server on the local network over mDNS (`_mcp._tcp`), so an mcp-router there can find and link
     * it. The discovery documents it points at (`/.well-known/ai-catalog.json` and each endpoint's `/server-card`)
     * are served either way; this only controls the announcement.
     */
    lanAdvertise: z.boolean().default(false),
    /**
     * Has `search_skills` return the best match's whole skill with its results when it clearly outranks the rest,
     * saving the agent the `load_skill` call that would follow. A caller's own `load_best` argument wins over it.
     */
    searchAutoLoad: z.boolean().default(false),
    /**
     * Has a loader endpoint send MCP `instructions` telling the agent to search it at the start of every task. No
     * skill is named in a loader endpoint's tool list, so without them an agent nobody told to look may not.
     */
    loaderInstructions: z.boolean().default(true),
  })
  .passthrough();

/** The settings, defaults filled in. */
export type SettingsFile = z.infer<typeof settingsFileSchema>;

/**
 * Fields an operator may change.
 * Written out rather than derived from the file schema: a `partial()` of it would fill an absent
 * key with the file's default, and a patch must leave what it does not name alone.
 */
export const updateSettingsRequestSchema = z
  .object({
    authoringEnabled: z.boolean().optional(),
    disabledAuthoringTools: z.array(authoringToolNameSchema).optional(),
    skillToolMode: skillToolModeSchema.optional(),
    httpLiveUpdates: z.boolean().optional(),
    lanAdvertise: z.boolean().optional(),
    searchAutoLoad: z.boolean().optional(),
    loaderInstructions: z.boolean().optional(),
  })
  .strict();
/** A change of settings. */
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;
