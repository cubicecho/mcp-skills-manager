import { skillNameFromTitle } from '@mcp-skills/shared';

/**
 * Picks the name a new skill gets: the explicit name, else one derived from the title.
 *
 * @param name - Explicit name, when the caller gave one; an empty one yields no name, whatever the title.
 * @param title - Free-form title to derive one from when no name is given.
 * @returns The name, or `undefined` when neither input yields one.
 *
 * @remarks
 * A title with no letter or digit yields none. A derived name is valid; an explicit one comes back as given, so
 * validate it at the boundary.
 */
export function resolveSkillName(name: string | undefined, title: string | undefined): string | undefined {
  if (name !== undefined) {
    return name === '' ? undefined : name;
  }
  if (!title) {
    return undefined;
  }
  return skillNameFromTitle(title) || undefined;
}
