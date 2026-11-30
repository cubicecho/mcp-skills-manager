import { describe, expect, it } from 'vitest';
import { lineDiff } from './text-diff';

const lines = (before: string, after: string) => lineDiff(before, after).map(({ kind, text }) => `${kind}: ${text}`);

describe('lineDiff', () => {
  it('lists every line of both, whatever blank space is around them', () => {
    expect(lines('\na\nb\n\nc\n', 'a\nB\n\nc')).toEqual(['same: a', 'removed: b', 'added: B', 'same: ', 'same: c']);
  });

  it('counts an empty text as no line', () => {
    expect(lines('', 'a')).toEqual(['added: a']);
    expect(lines('a', ' \n')).toEqual(['removed: a']);
    expect(lines('', '')).toEqual([]);
  });
});
