import { describe, expect, it } from 'vitest';
import { addFolder, isSameTree, listEntries, movePath, putFile, removePath, type TreeEntry } from './skill-tree.ts';

const blob = { blobId: 'b1', size: 3 };
const file = (path: string): TreeEntry => ({ path, blob, executable: false });
const folder = (path: string): TreeEntry => ({ path, blob: null, executable: false });
const paths = (entries: TreeEntry[]) => listEntries(entries).map((entry) => entry.path);

describe('a skill’s files', () => {
  it('lists the folders files imply', () => {
    expect(listEntries([file('a/b/c.md'), folder('empty')])).toEqual([
      { path: 'a', type: 'dir', size: 0 },
      { path: 'a/b', type: 'dir', size: 0 },
      { path: 'a/b/c.md', type: 'file', size: 3 },
      { path: 'empty', type: 'dir', size: 0 },
    ]);
  });

  it('refuses a file where a folder is, and anything under a file', () => {
    expect(() => putFile([file('a/b')], 'a', blob)).toThrow('is a folder');
    expect(() => putFile([folder('a')], 'a', blob)).toThrow('is a folder');
    expect(() => putFile([file('a')], 'a/b', blob)).toThrow('is a file');
    expect(() => addFolder([file('a')], 'a/b')).toThrow('is a file');
    expect(() => movePath([file('a'), file('b')], 'b', 'a/b')).toThrow('is a file');
  });

  it('removes the folders a removal empties, made on their own or not, and no others', () => {
    expect(paths(removePath([folder('a'), file('a/b/c.md')], 'a/b/c.md'))).toEqual([]);
    expect(paths(removePath([file('a/b/c.md'), file('a/d.md')], 'a/b'))).toEqual(['a', 'a/d.md']);
    expect(paths(removePath([file('ab/c.md'), file('a/c.md')], 'a'))).toEqual(['ab', 'ab/c.md']);
  });

  it('moves a folder with what is in it', () => {
    expect(paths(movePath([file('a/b.md'), folder('a/c')], 'a', 'x/y'))).toEqual(['x', 'x/y', 'x/y/b.md', 'x/y/c']);
    expect(() => movePath([file('a/b.md')], 'a', 'a/c')).toThrow('into itself');
    expect(() => movePath([], 'a', 'b')).toThrow('No file or folder');
    expect(() => movePath([file('a'), file('b')], 'a', 'b')).toThrow('already exists');
  });

  it('compares by bytes', () => {
    expect(isSameTree([file('a'), folder('b')], [folder('b'), file('a')])).toBe(true);
    expect(isSameTree([file('a')], [{ path: 'a', blob: { blobId: 'b2', size: 3 }, executable: false }])).toBe(false);
    expect(isSameTree([file('a')], [])).toBe(false);
  });
});
