import { importedSlugSchema, SLUG_RULE, slugify, slugifyImported, slugSchema, slugWithoutDots } from './slug.ts';

/** What a skill's name may hold, as people and agents are told. */
export const SKILL_NAME_RULE = SLUG_RULE;

/** A skill's name, a slug: also its MCP tool name, its resource address and its filename stem. */
export const skillNameSchema = slugSchema;

/**
 * Derives a skill's name from a free-form title.
 *
 * @param title - The title.
 * @returns A value {@link skillNameSchema} accepts, or an empty string when the title has no letter or digit.
 */
export function skillNameFromTitle(title: string): string {
  return slugify(title);
}

/**
 * Derives a skill's name from the file, folder or repo it is brought in from: `Commit.Messages` is `commit_messages`.
 *
 * @param text - The file's, folder's or repo's name, without an extension.
 * @returns A value {@link skillNameSchema} accepts, or an empty string when the text has no letter or digit.
 */
export function skillNameFromImport(text: string): string {
  return slugWithoutDots(slugifyImported(text));
}

/** Reads the name of a skill that is brought in from files, a git repo, a backup or another server. */
export const importedSkillNameSchema = importedSlugSchema.transform(slugWithoutDots);
