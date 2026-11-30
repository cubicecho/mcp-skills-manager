import { describe, expect, it, vi } from 'vitest';
import { useTempStore } from '../test/temp-store.ts';

describe('ConfigStore when a change is refused', () => {
  const temp = useTempStore();

  it.each([
    ['delete', () => temp.store.deleteSkill('stuck')],
    ['rename', () => temp.store.renameSkill('stuck', 'after')],
    ['edit', () => temp.store.updateSkill('stuck', { body: 'new' })],
    ['file write', () => temp.store.writeSupportingFile('stuck', 'a.md', Buffer.from('x'))],
  ])('keeps the skill as it was when the database refuses a %s', async (_what, change) => {
    const before = await temp.store.createSkill({ name: 'stuck', description: 'd', body: 'b', format: 'dir' });
    const refuse = vi.spyOn(temp.db, 'transaction').mockRejectedValueOnce(new Error('refused'));
    await expect(change()).rejects.toThrow('refused');
    refuse.mockRestore();
    expect(temp.store.getSkill('stuck')).toEqual(before);
    await temp.store.reload();
    expect(temp.store.getSkill('stuck')).toEqual(before);
    expect(temp.store.getSkill('after')).toBeUndefined();
  });

  it('stores nothing of an import that fails part-way', async () => {
    await expect(
      temp.store.importSkill({
        name: 'broken',
        format: 'dir',
        files: [
          { path: 'SKILL.md', content: Buffer.from('---\nname: broken\n---\n\nbody\n') },
          { path: 'notes', content: Buffer.from('a file') },
          // `notes` is already a file, so nothing can be under it.
          { path: 'notes/inner.md', content: Buffer.from('x') },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await temp.store.reload();
    expect(temp.store.getSkill('broken')).toBeUndefined();
  });

  it('refuses a file import that is not Markdown', async () => {
    await expect(
      temp.store.importSkill({
        name: 'logo',
        format: 'file',
        files: [{ path: 'logo.png', content: Buffer.from('x') }],
      }),
    ).rejects.toMatchObject({ status: 400, message: 'A file-format skill must contain exactly one Markdown file' });
  });
});
