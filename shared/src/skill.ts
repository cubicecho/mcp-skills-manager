import { z } from 'zod';
import { LENGTH_DEFAULTS } from './defaults.ts';
import { skillNameSchema } from './skill-name.ts';
import { skillSourceSchema } from './skill-source.ts';

/**
 * Schemas describing a skill: a Markdown document (with optional YAML
 * frontmatter) that an agent can load over MCP. Skills live in the database. They
 * are imported and exported as files — either a flat `<name>.md` or a Claude-style
 * `<name>/SKILL.md` directory that may carry supporting files alongside it.
 */

/**
 * Layout of a skill, as it is exported:
 * - `file`: a single `<name>.md`
 * - `dir`:  a `<name>/SKILL.md` directory (can hold supporting files)
 */
export const skillFormatSchema = z.enum(['file', 'dir']);
/** A skill's layout: `file` or `dir`. */
export type SkillFormat = z.infer<typeof skillFormatSchema>;

/** What made a version of a skill. */
export const SkillChange = {
  Created: 'created',
  Imported: 'imported',
  Edited: 'edited',
  Files: 'files',
  Synced: 'synced',
  Replaced: 'replaced',
  Restored: 'restored',
} as const;
/** What made a version of a skill, one of {@link SkillChange}. */
export type SkillChange = (typeof SkillChange)[keyof typeof SkillChange];

/** A file or folder path relative to a skill's root, e.g. "scripts/run.py"; at most 255 characters. */
export const skillRelPathSchema = z.string().min(1).max(LENGTH_DEFAULTS.skillRelPath);

/** How file content travels as a string: `utf8` for text, `base64` for binary. */
export const fileEncodingSchema = z.enum(['utf8', 'base64']);
/** A file content string's encoding: `utf8` or `base64`. */
export type FileEncoding = z.infer<typeof fileEncodingSchema>;

/**
 * Recognised frontmatter keys. Unknown keys are preserved (passthrough) so a
 * hand-authored skill's extra metadata survives a round-trip through the UI.
 */
export const skillFrontmatterSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    /**
     * Whether the skill is served on the root `/mcp` aggregate. Absent or `true`
     * → global (the default; every hand-authored skill stays visible). Set to
     * `false` to hide it from root while still serving it on any workspace that
     * lists it, which is what a skill authored through a workspace endpoint gets.
     */
    global: z.boolean().optional(),
    /**
     * The skill's license, from the Agent Skills spec (agentskills.io). Shown to agents on the
     * skill's `list_skills` line and in the loaded skill's footer.
     */
    license: z.string().optional(),
    /** Tools the skill expects/permits — a comma-separated string or a list, per the spec. */
    'allowed-tools': z.union([z.string(), z.array(z.string())]).optional(),
    /**
     * Free-form tags/categories for organising skills. Accepts a comma-separated
     * string or a list in frontmatter; normalized to a clean string array on load
     * via {@link normalizeTags}.
     */
    tags: z.union([z.string(), z.array(z.string())]).optional(),
    /**
     * Protects the skill (and, for a `dir` skill, its whole folder) from agents:
     * when set, every MCP authoring tool refuses to change, rename or delete it.
     * Humans can still edit it in the web UI. Accepts a string as well
     * as a boolean so a hand-written `readonly: yes` is honoured rather than
     * failing validation — see {@link isReadOnlyFlag}.
     */
    readonly: z.union([z.boolean(), z.string()]).optional(),
    /**
     * The git folder the skill is linked to and synced from (see `skillSourceSchema`).
     * Left untyped here so a malformed link never fails the import — the
     * skill is then simply treated as not linked.
     */
    source: z.unknown().optional(),
  })
  .passthrough();
/** A skill's parsed frontmatter, unknown keys included. */
export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;

/**
 * Interprets a frontmatter `readonly` value.
 *
 * @param input - The raw frontmatter value.
 * @returns True for `true`, or for the strings `true`, `yes` and `on` in any case, surrounding spaces ignored.
 *
 * @remarks
 * YAML 1.2 reads a bare `yes`/`on` as a string, so those spellings count too: a protection flag should not
 * silently fail open on a hand edit.
 */
export function isReadOnlyFlag(input: unknown): boolean {
  if (typeof input === 'string') {
    return ['true', 'yes', 'on'].includes(input.trim().toLowerCase());
  }
  // biome-ignore lint/plugin: the value is unknown, and only true itself counts.
  return input === true;
}

/**
 * Normalizes a frontmatter `tags` value into a clean list.
 *
 * @param input - A comma-separated string or an array; anything else counts as no tags.
 * @returns The tags trimmed, empties dropped, de-duplicated whatever their case, the first spelling kept.
 */
export function normalizeTags(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of raw) {
    const tag = String(entry).trim();
    if (!tag) {
      continue;
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

/** An entry (file or sub-directory) bundled next to a `dir`-format skill's SKILL.md. */
export const skillFileSchema = z.object({
  /** Path relative to the skill directory, e.g. "scripts/run.py" or "scripts". */
  path: z.string(),
  /** Whether this entry is a regular file or a sub-directory. */
  type: z.enum(['file', 'dir']).default('file'),
  /** Size in bytes (0 for directories). */
  size: z.number().int().nonnegative(),
  /** True for a file an export marks executable; absent otherwise. */
  executable: z.boolean().optional(),
});
/** One file or sub-directory in a `dir` skill's folder. */
export type SkillFile = z.infer<typeof skillFileSchema>;

/** The canonical in-memory representation of a loaded skill. */
export const skillSchema = z.object({
  /** What stays the same when it is renamed, and what a later skill of the same name does not have. */
  id: z.uuid(),
  /** Id / filename stem / route filter value. */
  name: skillNameSchema,
  /** One-line summary from frontmatter; surfaced as the MCP tool/resource description. */
  description: z.string().default(''),
  /** Markdown body with the frontmatter block stripped. */
  body: z.string(),
  /** Full parsed frontmatter (including unknown keys). */
  frontmatter: skillFrontmatterSchema.default({}),
  format: skillFormatSchema,
  /** Whether the skill is served on the root `/mcp` aggregate (frontmatter `global`, default true). */
  global: z.boolean().default(true),
  /** Whether agents are barred from modifying the skill over MCP (frontmatter `readonly`, default false). */
  readOnly: z.boolean().default(false),
  /** Where an export puts the document (`<name>.md` or `<name>/SKILL.md`). */
  path: z.string(),
  /** When the skill or its settings last changed, ISO 8601. */
  updatedAt: z.string(),
  /** Supporting files for a `dir` skill (empty for `file` skills). */
  files: z.array(skillFileSchema).default([]),
  /** Normalized tags/categories (from frontmatter `tags`), for organising and filtering. */
  tags: z.array(z.string()).default([]),
  /** The git folder the skill is linked to (frontmatter `source`); absent for an ordinary, locally edited skill. */
  source: skillSourceSchema.optional(),
  /** Counts the saves of its content, from 1; an edit sends the one it was based on as `baseVersion`. */
  version: z.number().int().positive(),
});
/** A loaded skill. */
export type Skill = z.infer<typeof skillSchema>;
