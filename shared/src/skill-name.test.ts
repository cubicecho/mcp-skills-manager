import { describe, expect, it } from 'vitest';
import { importedSkillNameSchema, skillNameFromImport, skillNameFromTitle, skillNameSchema } from './skill-name.ts';

describe('skillNameSchema', () => {
  it('accepts lowercase letters, digits, dashes and underscores', () => {
    for (const name of ['a', 'my-skill', 'my_skill', 'a0', 'x'.repeat(64)]) {
      expect(skillNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it('refuses a dot, and says what is allowed', () => {
    const { error } = skillNameSchema.safeParse('commit.messages');
    expect(error?.issues[0]?.message).toBe(
      'lowercase letters, digits, dashes, underscores; must start with a letter or digit',
    );
  });

  it('refuses what is no slug', () => {
    for (const name of ['Skill', '-skill', 'my skill', '', 'x'.repeat(65)]) {
      expect(skillNameSchema.safeParse(name).success).toBe(false);
    }
  });
});

describe('skillNameFromTitle', () => {
  it.each([
    ['Commit Messages', 'commit-messages'],
    ['Node.js tips', 'node-js-tips'],
    ['v1. Intro', 'v1-intro'],
    ['...', ''],
  ])('names %j %j', (title, name) => {
    expect(skillNameFromTitle(title)).toBe(name);
  });
});

describe('skillNameFromImport', () => {
  it.each([
    ['Commit.Messages', 'commit_messages'],
    ['a.b.', 'a_b'],
    ['My Notes', 'my-notes'],
    ['...', ''],
  ])('names %j %j', (text, name) => {
    expect(skillNameFromImport(text)).toBe(name);
  });
});

describe('importedSkillNameSchema', () => {
  it('turns dots into underscores, and leaves any other name alone', () => {
    expect(importedSkillNameSchema.parse('commit.messages')).toBe('commit_messages');
    expect(importedSkillNameSchema.parse('pdf-forms')).toBe('pdf-forms');
  });

  it('refuses what was never a name', () => {
    expect(importedSkillNameSchema.safeParse('.hidden').success).toBe(false);
  });
});
