import { describe, expect, it } from 'vitest';
import { cleanRelPath } from './path-prompt-dialog';

describe('cleanRelPath', () => {
  it('trims whitespace and surrounding slashes', () => {
    expect(cleanRelPath('  /docs/intro.md/ ')).toBe('docs/intro.md');
    expect(cleanRelPath(' / ')).toBe('');
  });
});
