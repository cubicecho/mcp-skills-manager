import { describe, expect, it } from 'vitest';
import { byName, byText } from './order.ts';

describe('the order of names', () => {
  it('puts "_" before "-" and a lower-case letter beside its capital, unlike code units', () => {
    expect(['a-b', 'B', 'a_b', 'b', 'a'].sort(byText)).toEqual(['a', 'a_b', 'a-b', 'b', 'B']);
  });

  it('orders named things as it orders their names', () => {
    expect([{ name: 'a-b' }, { name: 'a_b' }].sort(byName)).toEqual([{ name: 'a_b' }, { name: 'a-b' }]);
  });
});
