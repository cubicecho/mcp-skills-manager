import { describe, expect, it } from 'vitest';
import { importedSlugSchema, slugify, slugifyImported, slugSchema, slugWithoutDots } from './slug.ts';

describe('slugify', () => {
  it('lowercases and dashes free-form titles', () => {
    expect(slugify('Commit Messages')).toBe('commit-messages');
  });

  it('strips a leading non-alphanumeric run', () => {
    expect(slugify('  ...My Skill')).toBe('my-skill');
  });

  it('drops trailing dashes and dots', () => {
    expect(slugify('Skill!!!')).toBe('skill');
    expect(slugify('a.b.')).toBe('a-b');
  });

  it('turns dots into dashes', () => {
    expect(slugify('Node.js')).toBe('node-js');
    expect(slugify('v1. Intro')).toBe('v1-intro');
  });

  it('collapses runs of separators into a single dash', () => {
    expect(slugify('a   &   b')).toBe('a-b');
  });

  it('caps length at 64 characters', () => {
    expect(slugify('x'.repeat(100))).toHaveLength(64);
  });

  it('produces values that satisfy slugSchema', () => {
    for (const title of ['Commit Messages', 'PDF Forms!', 'my_skill.v2']) {
      expect(slugSchema.safeParse(slugify(title)).success).toBe(true);
    }
  });
});

describe('slugify for workspace names', () => {
  it('produces the same slug a skill title would', () => {
    expect(slugify('Back End Team')).toBe('back-end-team');
  });
});

describe('slugSchema', () => {
  it('accepts lowercase slugs with dashes, underscores', () => {
    for (const name of ['a', 'skill', 'my-skill', 'my_skill', 'a0']) {
      expect(slugSchema.safeParse(name).success).toBe(true);
    }
  });

  it('rejects dots, uppercase, leading punctuation, spaces, and overlong names', () => {
    for (const name of ['v1.2', 'Skill', '-skill', '.skill', 'my skill', '', 'x'.repeat(65)]) {
      expect(slugSchema.safeParse(name).success).toBe(false);
    }
  });
});

describe('importedSlugSchema', () => {
  it('accepts a slug with dots, and refuses what was never one', () => {
    expect(importedSlugSchema.safeParse('v1.2').success).toBe(true);
    expect(importedSlugSchema.safeParse('.hidden').success).toBe(false);
  });
});

describe('slugifyImported', () => {
  it('keeps the dots but those at the end', () => {
    expect(slugifyImported('Commit.Messages.')).toBe('commit.messages');
  });
});

describe('slugWithoutDots', () => {
  it('turns dots into underscores, and leaves any other slug alone', () => {
    expect(slugWithoutDots('a.b.c')).toBe('a_b_c');
    expect(slugWithoutDots('back-end')).toBe('back-end');
  });
});
