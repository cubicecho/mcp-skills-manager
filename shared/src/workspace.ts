import { z } from 'zod';
import { LENGTH_DEFAULTS } from './defaults.ts';
import { skillToolModeSchema } from './settings.ts';
import { skillNameSchema } from './skill-name.ts';
import { slugSchema } from './slug.ts';

/**
 * A workspace is a named group of skills, exposed as its own filtered MCP
 * endpoint at /mcp/w/<slug> (and selectable over stdio with `--workspace <slug>`).
 * Workspaces are the skills-manager analog of mcp-router's projects. They are
 * kept in the database.
 */

/** A workspace's human-facing display name; at most 100 characters. */
export const workspaceNameSchema = z.string().min(1).max(LENGTH_DEFAULTS.workspaceName);

/** One workspace. Also the shape of the DATA_DIR/config/workspaces/<slug>.json an older version kept. */
export const workspaceConfigSchema = z
  .object({
    /** Human-facing display name. */
    name: workspaceNameSchema,
    /** URL slug — the route segment at /mcp/w/<slug>. */
    slug: slugSchema,
    /** Disable to 404 the workspace's endpoint without deleting it. */
    enabled: z.boolean().default(true),
    description: z.string().optional(),
    /** Skill names included in this workspace. Skills that no longer exist are ignored at serve time. */
    skills: z.array(skillNameSchema).default([]),
    /**
     * Override how this workspace's endpoint advertises skills as tools. Omitted
     * → inherit the global `settings.skillToolMode`. Lets a large workspace opt
     * into the lean `loader` surface (or a small one force `per-skill`)
     * independently of the root default.
     */
    skillToolMode: skillToolModeSchema.optional(),
  })
  .passthrough();

/** One workspace's parsed config, defaults filled in. */
export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;

/** One workspace as the server keeps it. */
export const workspaceSchema = workspaceConfigSchema.extend({
  id: z.uuid(),
  /** Counts its changes, from 1. An edit carries the one it was based on. */
  version: z.number().int().positive(),
});

/** A workspace with its identity and version. */
export type Workspace = z.infer<typeof workspaceSchema>;
