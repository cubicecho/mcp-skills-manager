import { z } from 'zod';
import { SLUG_MAX_LENGTH, slugify, slugSchema } from './slug.ts';

/** What a skill's name may hold, as people and agents are told. */
export const SKILL_NAME_RULE = 'lowercase letters, digits, dashes, underscores; must start with a letter or digit';

/**
 * A skill's name: also its MCP tool name, its resource address and its filename stem.
 *
 * @remarks
 * A slug without dots, which a tool name may not hold.
 */
export const skillNameSchema = z
  .string()
  .min(1)
  .max(SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, SKILL_NAME_RULE);

/**
 * Derives a skill's name from a free-form title.
 *
 * @param title - The title.
 * @returns A value {@link skillNameSchema} accepts, or an empty string when the title has no letter or digit.
 */
export function skillNameFromTitle(title: string): string {
  return slugify(title.replaceAll('.', ' '));
}

/**
 * Turns a slug into the name its skill has here: `commit.messages` is `commit_messages`.
 *
 * @param slug - The slug, which may hold dots.
 * @returns The name, unchanged when it holds none.
 */
export function skillNameFromSlug(slug: string): string {
  return slug.replaceAll('.', '_');
}

/** Reads the name of a skill that is brought in from files, a git repo, a backup or another server. */
export const importedSkillNameSchema = slugSchema.transform(skillNameFromSlug);
