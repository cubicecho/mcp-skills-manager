import type { SkillDetail } from '@/lib/api';

/** The id of the skill, unless a test says another. */
export const A_SKILL_ID = '01980000-0000-7000-8000-000000000000';

/**
 * A complete skill for a test, with only the fields that matter spelled out.
 * @param overrides - Fields that differ from the default dir skill.
 * @returns The skill.
 */
export function aSkill(overrides: Partial<SkillDetail> = {}): SkillDetail {
  const name = overrides.name ?? 'commit-messages';
  return {
    id: A_SKILL_ID,
    name,
    description: '',
    body: '',
    format: 'dir',
    global: true,
    readOnly: false,
    path: `${name}/SKILL.md`,
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
    files: [],
    tags: [],
    source: undefined,
    usage: { count: 0, lastUsedAt: null },
    ...overrides,
  };
}

/** A git source for a linked skill, as the server reports it after a sync. */
export const A_SOURCE: NonNullable<SkillDetail['source']> = {
  repo: 'https://github.com/o/r',
  ref: undefined,
  path: undefined,
  commit: 'abc1234',
  syncedAt: '2026-01-01T00:00:00.000Z',
};
