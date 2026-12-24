import { SKILL_NAME_RULE } from '@mcp-skills/shared';
import { describe, expect, it } from 'vitest';
import { validateSkillId } from './import-status';

describe('validateSkillId', () => {
  it('accepts a name that keeps the rule', () => {
    expect(validateSkillId({ value: 'commit_messages-2' })).toBeUndefined();
  });

  it.each(['_draft', '-draft', 'commit.messages', 'Draft'])('answers %s with the whole rule', (value) => {
    expect(validateSkillId({ value })).toBe(`Must be ${SKILL_NAME_RULE}.`);
  });
});
