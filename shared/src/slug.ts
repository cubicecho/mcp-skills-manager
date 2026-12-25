import { z } from 'zod';

/** Longest slug accepted, in characters. */
export const SLUG_MAX_LENGTH = 64;

/** What a slug may hold, as people and agents are told. */
export const SLUG_RULE = 'lowercase letters, digits, dashes, underscores; must start with a letter or digit';

/** A slug names a workspace, as its route segment (/mcp/w/<slug>), and a skill: `skillNameSchema`. */
export const slugSchema = z
  .string()
  .min(1)
  .max(SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, SLUG_RULE);

/**
 * Reads a slug that is brought in from outside, which may hold dots.
 *
 * @remarks
 * {@link slugWithoutDots} makes it one {@link slugSchema} accepts.
 */
export const importedSlugSchema = z
  .string()
  .min(1)
  .max(SLUG_MAX_LENGTH)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    'lowercase letters, digits, dots, dashes, underscores; must start with a letter or digit',
  );

/**
 * Turns the dots of a slug into underscores: `commit.messages` is `commit_messages`.
 *
 * @param slug - The slug, which may hold dots.
 * @returns The slug, unchanged when it holds none.
 */
export function slugWithoutDots(slug: string): string {
  return slug.replaceAll('.', '_');
}

/**
 * Derives a slug from the name of something brought in, such as a file or a folder, keeping its dots.
 *
 * @param text - The name to convert.
 * @returns A value {@link importedSlugSchema} accepts, or an empty string when the text has no letter or digit.
 */
export function slugifyImported(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-') // non-slug chars → single dash
    .replace(/^[^a-z0-9]+/, '') // must start alphanumeric
    .replace(/[-.]+$/, '') // no trailing dash/dot
    .slice(0, SLUG_MAX_LENGTH);
}

/**
 * Derives a slug from a free-form title or display name: `Node.js` is `node-js`.
 *
 * @param text - Title or name to convert.
 * @returns A value {@link slugSchema} accepts, or an empty string when the text has no letter or digit.
 */
export function slugify(text: string): string {
  return slugifyImported(text.replaceAll('.', ' '));
}
