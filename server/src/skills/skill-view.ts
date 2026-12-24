import type { Skill, SkillFile } from '@mcp-skills/shared';

/**
 * Lists the regular files bundled with a skill, leaving its sub-directories out.
 *
 * @param skill - Skill whose supporting entries to filter.
 * @returns The file entries, in the skill's own order.
 */
export function bundledFiles(skill: Skill): SkillFile[] {
  return skill.files.filter((file) => file.type === 'file');
}
