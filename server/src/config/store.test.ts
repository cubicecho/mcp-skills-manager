import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SkillChange } from '@mcp-skills/shared';
import { unzipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fileBlobs } from '../db/tables/file-blobs.ts';
import type { SkillSourceFetcher } from '../sources/git-fetch.ts';
import { useTempStore } from '../test/temp-store.ts';
import { versionOf, versionsOf } from '../test/versions.ts';
import { readUsage } from './records.ts';
import { lockSkill, saveContent } from './skill-records.ts';
import { ConfigStore } from './store.ts';

const skillMd = (name: string, description: string) =>
  Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);

/** Waits long enough for a change to be announced. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

/** File paths only (directories are listed too, but most assertions care about the files). */
const filePaths = (skill: { files: { path: string; type: 'file' | 'dir' }[] }) =>
  skill.files.filter((f) => f.type === 'file').map((f) => f.path);
const dirPaths = (skill: { files: { path: string; type: 'file' | 'dir' }[] }) =>
  skill.files.filter((f) => f.type === 'dir').map((f) => f.path);

/** The Unix mode of each entry of a zip, read from its central directory. */
function zipModes(zip: Buffer): Record<string, number> {
  const modes: Record<string, number> = {};
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let at = zip.indexOf(signature); at >= 0; at = zip.indexOf(signature, at + 1)) {
    const name = zip.subarray(at + 46, at + 46 + zip.readUInt16LE(at + 28)).toString('utf8');
    modes[name] = zip.readUInt32LE(at + 38) >>> 16;
  }
  return modes;
}

describe('ConfigStore supporting files & import', () => {
  const temp = useTempStore();

  it('imports a directory skill with supporting files and lists their parent folders', async () => {
    const skill = await temp.store.importSkill({
      name: 'imported',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('imported', 'An imported skill') },
        { path: 'reference/notes.md', content: Buffer.from('notes') },
        { path: 'scripts/run.py', content: Buffer.from('print(1)') },
      ],
    });
    expect(skill.format).toBe('dir');
    expect(skill.description).toBe('An imported skill');
    expect(filePaths(skill)).toEqual(['reference/notes.md', 'scripts/run.py']);
    expect(dirPaths(skill)).toEqual(['reference', 'scripts']);
  });

  it('imports a single-file skill written verbatim as <name>.md', async () => {
    const skill = await temp.store.importSkill({
      name: 'flat',
      format: 'file',
      files: [{ path: 'ignored.md', content: skillMd('flat', 'A flat skill') }],
    });
    expect(skill.format).toBe('file');
    expect(skill.path).toBe('flat.md');
    expect(skill.files).toEqual([]);
  });

  it('rejects a directory import that lacks a SKILL.md', async () => {
    await expect(
      temp.store.importSkill({
        name: 'nomd',
        format: 'dir',
        files: [{ path: 'reference.md', content: Buffer.from('x') }],
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('promotes a file skill to a directory when a supporting file is added', async () => {
    await temp.store.createSkill({ name: 'promote', description: 'd', body: '# Promote' });

    const skill = await temp.store.writeSupportingFile('promote', 'data/x.txt', Buffer.from('hello'));
    expect(skill.format).toBe('dir');
    expect(filePaths(skill)).toEqual(['data/x.txt']);
    // The body survives the promotion.
    expect(skill.body).toContain('# Promote');
  });

  it('rejects path traversal in a supporting file path', async () => {
    await temp.store.createSkill({ name: 'safe', description: 'd', body: '# Safe', format: 'dir' });
    await expect(temp.store.writeSupportingFile('safe', '../escape.txt', Buffer.from('x'))).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      temp.store.writeSupportingFile('safe', 'nested/../../escape.txt', Buffer.from('x')),
    ).rejects.toMatchObject({
      status: 400,
    });
  });

  it('refuses to write or delete SKILL.md as a supporting file', async () => {
    await temp.store.createSkill({ name: 'guard', description: 'd', body: '# Guard', format: 'dir' });
    await expect(temp.store.writeSupportingFile('guard', 'SKILL.md', Buffer.from('x'))).rejects.toMatchObject({
      status: 400,
    });
    await expect(temp.store.deleteSupportingFile('guard', 'SKILL.md')).rejects.toMatchObject({ status: 400 });
  });

  it('says the same thing wherever SKILL.md is named as a supporting file', async () => {
    await temp.store.createSkill({ name: 'guard', description: 'd', body: '# Guard', format: 'dir' });
    await temp.store.writeSupportingFile('guard', 'notes.md', Buffer.from('x'));
    const reserved = {
      status: 400,
      message: "SKILL.md is the skill's own document, not a supporting file",
      detail: 'change it by editing the skill body (update_skill or edit_skill over MCP)',
    };
    await expect(temp.store.writeSupportingFile('guard', 'SKILL.md', Buffer.from('x'))).rejects.toMatchObject(reserved);
    await expect(temp.store.createSupportingFolder('guard', 'SKILL.md')).rejects.toMatchObject(reserved);
    await expect(temp.store.moveSupportingPath('guard', 'notes.md', 'SKILL.md')).rejects.toMatchObject(reserved);
  });

  it('tells a reader that a single-file skill has no supporting files, and how it gets them', async () => {
    await temp.store.createSkill({ name: 'flat', description: 'd', body: '# Flat', format: 'file' });
    await expect(temp.store.readSupportingFile('flat', 'notes.md')).rejects.toMatchObject({
      status: 400,
      message: 'Skill "flat" is a single file, so it has no supporting files',
      detail: 'writing a supporting file to it turns it into a folder skill',
    });
  });

  it('deletes a supporting file and prunes the directory it empties', async () => {
    await temp.store.importSkill({
      name: 'prune',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('prune', 'd') },
        { path: 'nested/only.txt', content: Buffer.from('x') },
      ],
    });
    const skill = await temp.store.deleteSupportingFile('prune', 'nested/only.txt');
    expect(skill.files).toEqual([]);
  });

  it('reads a text file as UTF-8 and a binary file as base64', async () => {
    await temp.store.createSkill({ name: 'reader', description: 'd', body: '# Reader', format: 'dir' });
    await temp.store.writeSupportingFile('reader', 'note.txt', Buffer.from('hello world'));
    await temp.store.writeSupportingFile('reader', 'blob.bin', Buffer.from([0, 1, 2, 255, 254]));

    const text = await temp.store.readSupportingFile('reader', 'note.txt');
    expect(text).toMatchObject({ binary: false, encoding: 'utf8', content: 'hello world' });

    const binary = await temp.store.readSupportingFile('reader', 'blob.bin');
    expect(binary.binary).toBe(true);
    expect(binary.encoding).toBe('base64');
    expect(Buffer.from(binary.content, 'base64')).toEqual(Buffer.from([0, 1, 2, 255, 254]));
  });

  it('creates an empty folder that appears in the listing (and promotes a file skill)', async () => {
    await temp.store.createSkill({ name: 'folders', description: 'd', body: '# Folders' });
    const skill = await temp.store.createSupportingFolder('folders', 'reference/examples');
    expect(skill.format).toBe('dir');
    expect(dirPaths(skill)).toEqual(['reference', 'reference/examples']);
    await expect(temp.store.createSupportingFolder('folders', 'reference/examples')).rejects.toMatchObject({
      status: 409,
    });
  });

  it('renames a file, pruning the folder it leaves empty', async () => {
    await temp.store.importSkill({
      name: 'mv',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('mv', 'd') },
        { path: 'a/x.txt', content: Buffer.from('x') },
      ],
    });
    const skill = await temp.store.moveSupportingPath('mv', 'a/x.txt', 'b/y.txt');
    expect(filePaths(skill)).toEqual(['b/y.txt']);
  });

  it('renames a folder and everything under it', async () => {
    await temp.store.importSkill({
      name: 'mvdir',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('mvdir', 'd') },
        { path: 'reference/notes.md', content: Buffer.from('n') },
        { path: 'reference/deep/data.txt', content: Buffer.from('d') },
      ],
    });
    const skill = await temp.store.moveSupportingPath('mvdir', 'reference', 'docs');
    expect(filePaths(skill)).toEqual(['docs/deep/data.txt', 'docs/notes.md']);
  });

  it('rejects moving a folder into itself and overwriting an existing path', async () => {
    await temp.store.importSkill({
      name: 'mvbad',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('mvbad', 'd') },
        { path: 'a/x.txt', content: Buffer.from('x') },
        { path: 'b/y.txt', content: Buffer.from('y') },
      ],
    });
    await expect(temp.store.moveSupportingPath('mvbad', 'a', 'a/child')).rejects.toMatchObject({ status: 400 });
    await expect(temp.store.moveSupportingPath('mvbad', 'a/x.txt', 'b/y.txt')).rejects.toMatchObject({ status: 409 });
  });

  it('deletes a folder recursively', async () => {
    await temp.store.importSkill({
      name: 'rmdir',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('rmdir', 'd') },
        { path: 'keep.txt', content: Buffer.from('k') },
        { path: 'scripts/a.py', content: Buffer.from('a') },
        { path: 'scripts/lib/b.py', content: Buffer.from('b') },
      ],
    });
    const skill = await temp.store.deleteSupportingFile('rmdir', 'scripts');
    expect(filePaths(skill)).toEqual(['keep.txt']);
  });

  it('exports a directory skill as a zip nested under <name>/', async () => {
    await temp.store.importSkill({
      name: 'zippy',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: skillMd('zippy', 'd') },
        { path: 'reference/notes.md', content: Buffer.from('notes') },
      ],
    });
    const zip = await temp.store.exportSkillZip('zippy');
    const entries = unzipSync(new Uint8Array(zip));
    expect(Object.keys(entries).sort()).toEqual(['zippy/SKILL.md', 'zippy/reference/notes.md']);
    expect(Buffer.from(entries['zippy/reference/notes.md'] as Uint8Array).toString('utf8')).toBe('notes');
  });

  it('exports a file skill as a lone <name>.md', async () => {
    await temp.store.createSkill({ name: 'onefile', description: 'd', body: '# One' });
    const zip = await temp.store.exportSkillZip('onefile');
    const entries = unzipSync(new Uint8Array(zip));
    expect(Object.keys(entries)).toEqual(['onefile.md']);
    expect(Buffer.from(entries['onefile.md'] as Uint8Array).toString('utf8')).toContain('# One');
  });
});

describe('ConfigStore skill identity', () => {
  const temp = useTempStore();

  it('refuses to create a skill, or rename one, onto a name another skill holds', async () => {
    await temp.store.createSkill({ name: 'taken', description: 'd', body: 'b' });
    await temp.store.createSkill({ name: 'other', description: 'd', body: 'b' });
    await expect(temp.store.createSkill({ name: 'taken', description: 'again', body: 'b' })).rejects.toMatchObject({
      status: 409,
    });
    await expect(temp.store.renameSkill('other', 'taken')).rejects.toMatchObject({ status: 409 });
    await temp.store.reload();
    expect(temp.store.getSkill('taken')?.description).toBe('d');
    expect(temp.store.getSkill('other')).toBeDefined();
  });

  it('registers an upload under the chosen name, not the name its frontmatter declares', async () => {
    await temp.store.createSkill({ name: 'taken', description: 'original', body: 'b', format: 'dir' });
    const asDir = await temp.store.importSkill({
      name: 'upload-dir',
      format: 'dir',
      files: [{ path: 'SKILL.md', content: skillMd('taken', 'uploaded dir') }],
    });
    const asFile = await temp.store.importSkill({
      name: 'upload-file',
      format: 'file',
      files: [{ path: 'x.md', content: skillMd('taken', 'uploaded file') }],
    });
    expect([asDir.name, asFile.name]).toEqual(['upload-dir', 'upload-file']);
    await temp.store.reload();
    expect(temp.store.getSkill('taken')?.description).toBe('original');
    expect(temp.store.getSkill('upload-dir')?.description).toBe('uploaded dir');
    expect(temp.store.getSkill('upload-file')?.description).toBe('uploaded file');
  });

  it('keeps the frontmatter it does not know, in its order, through edits', async () => {
    const raw = '---\nname: odd\nzeta: 1\nlicense: MIT\nalpha: { b: [1, 2] }\n---\n\nbody\n';
    await temp.store.importSkill({ name: 'odd', format: 'file', files: [{ path: 'x.md', content: Buffer.from(raw) }] });
    await temp.store.updateSkill('odd', { description: 'now described' });
    await temp.store.reload();
    const { document } = await temp.store.readBundle('odd');
    expect(document).toBe(
      '---\nname: odd\ndescription: now described\nlicense: MIT\nzeta: 1\nalpha:\n  b:\n    - 1\n    - 2\n---\n\nbody\n',
    );
  });

  it('refuses text the database cannot hold', async () => {
    const nul = String.fromCharCode(0);
    await expect(temp.store.createSkill({ name: 'nul', description: 'd', body: `a${nul}b` })).rejects.toMatchObject({
      status: 400,
    });
    await temp.store.createSkill({ name: 'fine', description: 'd', body: 'b' });
    await expect(temp.store.writeSupportingFile('fine', `a${nul}.md`, Buffer.from('x'))).rejects.toMatchObject({
      status: 400,
    });
  });

  it('creates a workspace-scoped skill and deletes a dir skill with its files', async () => {
    const scoped = await temp.store.createSkill({
      name: 'scoped',
      description: 'd',
      body: 'b',
      format: 'dir',
      global: false,
    });
    expect(scoped.global).toBe(false);
    await temp.store.writeSupportingFile('scoped', 'notes.md', Buffer.from('only here'));
    await temp.store.deleteSkill('scoped');
    await temp.store.reload();
    expect(temp.store.getSkill('scoped')).toBeUndefined();
    expect(await temp.db.select().from(fileBlobs)).toEqual([]);
  });
});

describe('ConfigStore skillToolMode resolution', () => {
  const temp = useTempStore();

  it('defaults to per-skill and reflects a global override', async () => {
    expect(temp.store.getSkillToolMode()).toBe('per-skill');
    await temp.store.updateSettings({ skillToolMode: 'loader' });
    expect(temp.store.getSkillToolMode()).toBe('loader');
    expect(temp.store.getSettings().skillToolMode).toBe('loader');
  });

  it('inherits the global mode for a workspace with no override, and overrides when set', async () => {
    await temp.store.updateSettings({ skillToolMode: 'loader' });
    const inheriting = await temp.store.createWorkspace({ name: 'A', slug: 'a', enabled: true, skills: [] });
    expect(temp.store.getSkillToolModeForWorkspace(inheriting)).toBe('loader'); // inherits global

    const pinned = await temp.store.createWorkspace({
      name: 'B',
      slug: 'b',
      enabled: true,
      skills: [],
      skillToolMode: 'per-skill',
    });
    expect(temp.store.getSkillToolModeForWorkspace(pinned)).toBe('per-skill'); // override wins over global
  });
});

describe('ConfigStore workspace membership integrity', () => {
  const temp = useTempStore();

  it('drops a deleted skill from every workspace that referenced it', async () => {
    await temp.store.createSkill({ name: 'keep', description: 'k', body: '# keep' });
    await temp.store.createSkill({ name: 'gone', description: 'g', body: '# gone' });
    await temp.store.createWorkspace({ name: 'A', slug: 'a', enabled: true, skills: ['keep', 'gone'] });
    await temp.store.createWorkspace({ name: 'B', slug: 'b', enabled: true, skills: ['gone'] });

    await temp.store.deleteSkill('gone');

    expect(temp.store.getWorkspace('a')?.skills).toEqual(['keep']);
    expect(temp.store.getWorkspace('b')?.skills).toEqual([]);
  });

  it('retargets workspace references to the new name when a skill is renamed', async () => {
    await temp.store.createSkill({ name: 'before', description: 'b', body: '# before' });
    await temp.store.createSkill({ name: 'other', description: 'o', body: '# other' });
    await temp.store.createWorkspace({ name: 'A', slug: 'a', enabled: true, skills: ['other', 'before'] });

    await temp.store.renameSkill('before', 'after');

    expect(temp.store.getWorkspace('a')?.skills).toEqual(['other', 'after']);
  });

  it('keeps concurrent additions to a workspace, in memory and in the database', async () => {
    const names = ['one', 'two', 'three'];
    for (const name of names) {
      await temp.store.createSkill({ name, description: 'd', body: 'b' });
    }
    await temp.store.createWorkspace({ name: 'A', slug: 'a', enabled: true, skills: [] });
    await Promise.all(names.map((name) => temp.store.addSkillToWorkspace('a', name)));
    expect(temp.store.getWorkspace('a')?.skills).toEqual(names);
    await temp.store.reload();
    expect(temp.store.getWorkspace('a')?.skills).toEqual(names);
  });

  it('keeps a change made while a reload is reading', async () => {
    const reloading = temp.store.reload();
    const saving = temp.store.createWorkspace({ name: 'New', slug: 'new', enabled: true, skills: [] });
    await Promise.all([reloading, saving]);
    expect(temp.store.getWorkspace('new')?.name).toBe('New');
  });

  it('merges concurrent settings patches', async () => {
    await Promise.all([
      temp.store.updateSettings({ lanAdvertise: true }),
      temp.store.updateSettings({ httpLiveUpdates: true }),
    ]);
    await temp.store.reload();
    expect(temp.store.getSettings()).toMatchObject({ lanAdvertise: true, httpLiveUpdates: true });
  });

  it('leaves a workspace as it was when the database refuses the change', async () => {
    await temp.store.createWorkspace({ name: 'A', slug: 'a', enabled: true, skills: [] });
    const refuse = vi.spyOn(temp.db, 'transaction').mockRejectedValueOnce(new Error('refused'));
    await expect(temp.store.updateWorkspace('a', { name: 'Changed' })).rejects.toThrow('refused');
    expect(temp.store.getWorkspace('a')?.name).toBe('A');
    refuse.mockRestore();
  });

  it('removes a deleted workspace for good', async () => {
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: [] });
    await temp.store.deleteWorkspace('team');
    await temp.store.reload();
    expect(temp.store.getWorkspace('team')).toBeUndefined();
  });

  it('emits change after a workspace or the settings change, once watching', async () => {
    const onChange = vi.fn();
    temp.store.on('change', onChange);
    await temp.store.updateSettings({ lanAdvertise: true });
    await settle();
    expect(onChange).not.toHaveBeenCalled();

    temp.store.startAnnouncing();
    await settle();
    await temp.store.updateSettings({ lanAdvertise: false });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: [] });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2), { timeout: 3000 });
  });

  it('refuses to delete a workspace that is not there, naming the ones that are', async () => {
    await expect(temp.store.deleteWorkspace('nope')).rejects.toMatchObject({
      status: 404,
      message: 'Unknown workspace "nope"',
      detail: 'the workspaces are examples',
    });
  });

  it('silently prunes members that no longer exist when a workspace is saved', async () => {
    await temp.store.createSkill({ name: 'real', description: 'r', body: '# real' });
    const saved = await temp.store.createWorkspace({
      name: 'A',
      slug: 'a',
      enabled: true,
      skills: ['real', 'ghost'],
    });
    expect(saved.skills).toEqual(['real']);
    expect(temp.store.getWorkspace('a')?.skills).toEqual(['real']);
  });
});

describe('ConfigStore skill tags', () => {
  const temp = useTempStore();

  it('persists normalized tags on create and round-trips them', async () => {
    const created = await temp.store.createSkill({
      name: 'tagged',
      description: 'd',
      body: '# tagged',
      tags: [' Backend ', 'backend', 'testing', ''],
    });
    // Trimmed, empties dropped, de-duplicated case-insensitively (first casing wins).
    expect(created.tags).toEqual(['Backend', 'testing']);
    expect(temp.store.getSkill('tagged')?.tags).toEqual(['Backend', 'testing']);

    // A fresh store on the same database sees the same tags.
    const reopened = new ConfigStore({ db: temp.db });
    await reopened.init();
    expect(reopened.getSkill('tagged')?.tags).toEqual(['Backend', 'testing']);
    await reopened.close();
  });

  it('replaces tags on update and clears them with an empty list', async () => {
    await temp.store.createSkill({ name: 'edit', description: 'd', body: '# edit', tags: ['one', 'two'] });

    const replaced = await temp.store.updateSkill('edit', { tags: ['three'] });
    expect(replaced.tags).toEqual(['three']);

    const cleared = await temp.store.updateSkill('edit', { tags: [] });
    expect(cleared.tags).toEqual([]);
    expect(cleared.frontmatter.tags).toBeUndefined();
  });

  it('leaves tags unchanged when the patch omits them', async () => {
    await temp.store.createSkill({ name: 'keep', description: 'd', body: '# keep', tags: ['stable'] });
    const updated = await temp.store.updateSkill('keep', { description: 'new desc' });
    expect(updated.tags).toEqual(['stable']);
  });
});

describe('ConfigStore usage analytics', () => {
  const temp = useTempStore();

  it('reports zeros for a never-loaded skill', async () => {
    await temp.store.createSkill({ name: 'fresh', description: 'd', body: '# fresh' });
    expect(temp.store.getUsage('fresh')).toEqual({ count: 0, lastUsedAt: null });
  });

  it('counts loads and stamps lastUsedAt, persisting across a reopen', async () => {
    await temp.store.createSkill({ name: 'used', description: 'd', body: '# used' });
    temp.store.recordSkillUse('used');
    temp.store.recordSkillUse('used');

    const stats = temp.store.getUsage('used');
    expect(stats.count).toBe(2);
    expect(stats.lastUsedAt).not.toBeNull();

    // close() flushes the pending write; a fresh store reads it back.
    await temp.store.close();
    const reopened = new ConfigStore({ db: temp.db });
    await reopened.init();
    expect(reopened.getUsage('used')).toEqual(stats);
    await reopened.close();
  });

  it('carries usage over on rename and drops it on delete', async () => {
    await temp.store.createSkill({ name: 'before', description: 'd', body: '# before' });
    temp.store.recordSkillUse('before');

    await temp.store.renameSkill('before', 'after');
    expect(temp.store.getUsage('before')).toEqual({ count: 0, lastUsedAt: null });
    expect(temp.store.getUsage('after').count).toBe(1);

    await temp.store.deleteSkill('after');
    expect(temp.store.getUsage('after')).toEqual({ count: 0, lastUsedAt: null });
  });

  it('fires a change event for a file added to a skill', async () => {
    await temp.store.createSkill({ name: 'deep', description: 'd', body: '# deep', format: 'dir' });
    const onChange = vi.fn();
    temp.store.on('change', onChange);
    temp.store.startAnnouncing();
    await temp.store.writeSupportingFile('deep', 'a/b/c/notes.md', Buffer.from('x'));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce(), { timeout: 3000 });
  });

  it('fires no change event when usage is recorded', async () => {
    await temp.store.createSkill({ name: 'watched', description: 'd', body: '# watched' });
    const onChange = vi.fn();
    temp.store.on('change', onChange);
    temp.store.startAnnouncing();
    await settle();

    temp.store.recordSkillUse('watched');
    await vi.waitFor(async () => expect((await readUsage(temp.db)).get('watched')?.count).toBe(1), { timeout: 2000 });
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ConfigStore read-only skills', () => {
  const temp = useTempStore();

  it('defaults to writable and keeps the frontmatter clean', async () => {
    const skill = await temp.store.createSkill({ name: 'plain', description: 'd', body: 'b' });
    expect(skill.readOnly).toBe(false);
    expect(skill.frontmatter).not.toHaveProperty('readonly');
  });

  it('persists the flag to frontmatter, survives unrelated edits and a rename, and clears cleanly', async () => {
    await temp.store.createSkill({ name: 'guarded', description: 'd', body: 'b', format: 'dir' });
    expect((await temp.store.updateSkill('guarded', { readOnly: true })).readOnly).toBe(true);
    expect((await temp.store.readBundle('guarded')).document).toContain('readonly: true');

    // The store itself stays unrestricted: a human edit goes through and keeps the flag.
    expect((await temp.store.updateSkill('guarded', { body: 'edited' })).readOnly).toBe(true);
    expect((await temp.store.renameSkill('guarded', 'guarded-2')).readOnly).toBe(true);

    // Round-trips from the database.
    await temp.store.reload();
    expect(temp.store.getSkill('guarded-2')?.readOnly).toBe(true);

    const cleared = await temp.store.updateSkill('guarded-2', { readOnly: false });
    expect(cleared.readOnly).toBe(false);
    expect(cleared.frontmatter).not.toHaveProperty('readonly');
  });
});

describe('ConfigStore git-linked skills', () => {
  const source = { repo: 'https://example.com/acme/skills.git', ref: 'main', path: 'skills/demo' };
  /** What the fake repo currently holds: file contents by path, and the commit they are at. */
  let upstream: { commit: string; files: Record<string, string> };
  /** The files the fake repo marks executable. */
  const executable = new Set<string>();
  /** Set to hold the next fetch open until the returned function is called. */
  let gate: Promise<void> | null;

  const fetchSource: SkillSourceFetcher = async (_source, destDir) => {
    await gate;
    for (const [rel, content] of Object.entries(upstream.files)) {
      await mkdir(path.dirname(path.join(destDir, rel)), { recursive: true });
      await writeFile(path.join(destDir, rel), content, { mode: executable.has(rel) ? 0o755 : 0o644 });
    }
    return { commit: upstream.commit };
  };

  const temp = useTempStore({ fetchSource });

  beforeEach(() => {
    gate = null;
    upstream = {
      commit: 'c1',
      files: {
        'SKILL.md': '---\nname: demo\ndescription: Upstream demo\ntags: [ui]\n---\n\nv1\n',
        'reference/notes.md': 'notes v1',
        'old.md': 'stale soon',
      },
    };
  });

  it('imports a linked dir skill named after the upstream frontmatter and records the commit', async () => {
    const skill = await temp.store.importSkillFromSource({ source });
    expect(skill.name).toBe('demo');
    expect(skill.format).toBe('dir');
    expect(skill.description).toBe('Upstream demo');
    expect(skill.tags).toEqual(['ui']);
    expect(skill.source).toMatchObject({ ...source, commit: 'c1' });
    expect(skill.source?.syncedAt).toBeTruthy();
    expect(filePaths(skill)).toEqual(['old.md', 'reference/notes.md']);
    await temp.store.reload();
    expect(temp.store.getSkill('demo')?.source?.commit).toBe('c1');
  });

  it('falls back to the source folder name, and refuses a taken name', async () => {
    upstream.files['SKILL.md'] = 'no frontmatter\n';
    const skill = await temp.store.importSkillFromSource({ source: { ...source, path: 'skills/Fancy Skill' } });
    expect(skill.name).toBe('fancy-skill');
    await expect(temp.store.importSkillFromSource({ source, name: 'fancy-skill' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('turns the dots of an upstream name into underscores, declared or taken from the folder', async () => {
    upstream.files['SKILL.md'] = '---\nname: commit.messages\n---\n\nv1\n';
    expect((await temp.store.importSkillFromSource({ source })).name).toBe('commit_messages');
    upstream.files['SKILL.md'] = 'no frontmatter\n';
    const skill = await temp.store.importSkillFromSource({ source: { ...source, path: 'skills/Fancy.Skill' } });
    expect(skill.name).toBe('fancy_skill');
  });

  it('drops the dots an upstream folder name ends in', async () => {
    upstream.files['SKILL.md'] = 'no frontmatter\n';

    const skill = await temp.store.importSkillFromSource({ source: { ...source, path: 'skills/a.b.' } });

    expect(skill.name).toBe('a_b');
  });

  it('syncs to the newest copy, dropping stale files and reporting whether anything moved', async () => {
    await temp.store.importSkillFromSource({ source });
    expect((await temp.store.syncSkill('demo')).changed).toBe(false);

    upstream = {
      commit: 'c2',
      files: { 'SKILL.md': '---\nname: demo\ndescription: Upstream v2\n---\n\nv2\n', 'new.md': 'fresh' },
    };
    const { skill, changed } = await temp.store.syncSkill('demo');
    expect(changed).toBe(true);
    expect(skill.description).toBe('Upstream v2');
    expect(skill.body.trim()).toBe('v2');
    expect(skill.source).toMatchObject({ ...source, commit: 'c2' });
    expect(filePaths(skill)).toEqual(['new.md']);
  });

  it('keeps the local name, visibility, read-only flag and workspace membership across a sync', async () => {
    await temp.store.importSkillFromSource({ source, name: 'local-name', global: false });
    await temp.store.updateSkill('local-name', { readOnly: true });
    await temp.store.addSkillToWorkspace('examples', 'local-name');

    upstream.commit = 'c2';
    const { skill } = await temp.store.syncSkill('local-name');
    expect(skill.name).toBe('local-name');
    expect(skill.global).toBe(false);
    expect(skill.readOnly).toBe(true);
    expect(temp.store.getSkill('demo')).toBeUndefined();
    await temp.store.reload();
    expect(temp.store.getWorkspace('examples')?.skills).toContain('local-name');
  });

  it('leaves the skill untouched when the source no longer has a SKILL.md', async () => {
    await temp.store.importSkillFromSource({ source });
    upstream = { commit: 'c2', files: { 'README.md': 'moved away' } };
    await expect(temp.store.syncSkill('demo')).rejects.toMatchObject({ status: 400 });
    expect(temp.store.getSkill('demo')?.source?.commit).toBe('c1');
    expect((await temp.store.readSupportingFile('demo', 'reference/notes.md')).content).toBe('notes v1');
  });

  it('links an existing flat-file skill, converting it to a folder', async () => {
    await temp.store.createSkill({ name: 'flat', description: 'local', body: 'local body', format: 'file' });
    const skill = await temp.store.linkSkillSource('flat', source);
    expect(skill.name).toBe('flat');
    expect(skill.format).toBe('dir');
    expect(skill.path).toBe('flat/SKILL.md');
    expect(skill.body.trim()).toBe('v1');
  });

  it('unlinks without touching the content, after which a sync is refused', async () => {
    await temp.store.importSkillFromSource({ source });
    const skill = await temp.store.unlinkSkillSource('demo');
    expect(skill.source).toBeUndefined();
    expect(skill.frontmatter).not.toHaveProperty('source');
    expect(skill.body.trim()).toBe('v1');
    expect(filePaths(skill)).toEqual(['old.md', 'reference/notes.md']);
    await expect(temp.store.syncSkill('demo')).rejects.toMatchObject({ status: 400 });
  });

  it('takes the executable bits the source has', async () => {
    upstream.files['run.sh'] = 'echo';
    executable.add('run.sh');
    const skill = await temp.store.importSkillFromSource({ source });
    expect(skill.files.filter((file) => file.executable).map((file) => file.path)).toEqual(['run.sh']);
    executable.clear();
    upstream.commit = 'c2';
    expect((await temp.store.syncSkill('demo')).skill.files.some((file) => file.executable)).toBe(false);
  });

  it('refuses a second sync while one is in flight', async () => {
    await temp.store.importSkillFromSource({ source });
    let release = () => {};
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = temp.store.syncSkill('demo');
    await expect(temp.store.syncSkill('demo')).rejects.toMatchObject({ status: 409 });
    release();
    await expect(first).resolves.toMatchObject({ changed: false });
  });

  it('treats a malformed link in an upload as not linked, and keeps it', async () => {
    const raw = '---\nname: plain\nsource: just-a-string\n---\n\nb\n';
    const skill = await temp.store.importSkill({
      name: 'plain',
      format: 'file',
      files: [{ path: 'x.md', content: Buffer.from(raw) }],
    });
    expect(skill.source).toBeUndefined();
    expect((await temp.store.readBundle('plain')).document).toContain('source: just-a-string');
  });
});

describe('ConfigStore versions', () => {
  const temp = useTempStore();

  beforeEach(async () => {
    await temp.store.createSkill({ name: 'doc', description: 'first', body: 'one', format: 'dir', tags: ['a'] });
  });

  it('keeps the version before each save, newest first', async () => {
    await temp.store.updateSkill('doc', { body: 'two' });
    await temp.store.writeSupportingFile('doc', 'notes.md', Buffer.from('n1'));
    expect(temp.store.getSkill('doc')?.version).toBe(3);
    expect(await versionsOf(temp, 'doc')).toEqual([
      { version: 2, change: 'edited' },
      { version: 1, change: 'created' },
    ]);
    expect(await versionOf(temp, 'doc', 1)).toMatchObject({ body: '\none\n', description: 'first', entries: [] });
    expect(await versionOf(temp, 'doc', 9)).toBeUndefined();
    await expect(temp.store.restoreVersion('doc', 9)).rejects.toMatchObject({ status: 404 });
  });

  it('makes no version when nothing changes, or only a setting or the name does', async () => {
    await temp.store.updateSkill('doc', { body: 'one', description: 'first', tags: ['a'] });
    await temp.store.updateSkill('doc', { global: false, readOnly: true });
    const renamed = await temp.store.updateSkill('doc', { name: 'doc-2' });
    expect(renamed).toMatchObject({ version: 1, global: false, readOnly: true });
    expect(await versionsOf(temp, 'doc-2')).toEqual([]);
  });

  it('restores content and files as a new version, leaving the settings and the name', async () => {
    await temp.store.writeSupportingFile('doc', 'bin', Buffer.from([0, 255, 1]));
    await temp.store.deleteSupportingFile('doc', 'bin');
    await temp.store.updateSkill('doc', { body: 'later', description: 'second', tags: [], readOnly: true });
    await temp.store.renameSkill('doc', 'doc-2');

    const restored = await temp.store.restoreVersion('doc-2', 2);
    expect(restored).toMatchObject({ version: 5, description: 'first', body: '\none\n', tags: ['a'], readOnly: true });
    const file = await temp.store.readSupportingFile('doc-2', 'bin');
    expect(Buffer.from(file.content, 'base64')).toEqual(Buffer.from([0, 255, 1]));
    expect((await versionsOf(temp, 'doc-2'))[0]).toMatchObject({ version: 4, change: 'edited' });
  });

  it('refuses an edit of a field changed since its base version, changing nothing', async () => {
    await temp.store.updateSkill('doc', { body: 'theirs' });
    const stale = { status: 409, code: 'stale_edit' };
    await expect(
      temp.store.updateSkill('doc', { name: 'renamed', body: 'mine', baseVersion: 1 }),
    ).rejects.toMatchObject(stale);
    expect(temp.store.getSkill('doc')).toMatchObject({ body: '\ntheirs\n', version: 2 });
    expect(temp.store.getSkill('renamed')).toBeUndefined();
    // A field nobody else changed goes through on the same base.
    expect((await temp.store.updateSkill('doc', { description: 'mine', baseVersion: 1 })).body).toBe('\ntheirs\n');
    expect((await temp.store.updateSkill('doc', { body: 'mine', baseVersion: 3 })).version).toBe(4);
    await expect(temp.store.updateSkill('doc', { body: 'x', baseVersion: 99 })).rejects.toMatchObject(stale);
  });

  it('refuses a file write, move or delete when that file changed since its base version', async () => {
    await temp.store.writeSupportingFile('doc', 'a.md', Buffer.from('a1'));
    await temp.store.writeSupportingFile('doc', 'a.md', Buffer.from('a2'));
    const stale = { status: 409, code: 'stale_edit' };
    const write = (path: string) =>
      temp.store.writeSupportingFile('doc', path, Buffer.from('mine'), { baseVersion: 2 });
    await expect(write('a.md')).rejects.toMatchObject(stale);
    await expect(temp.store.moveSupportingPath('doc', 'a.md', 'b.md', 2)).rejects.toMatchObject(stale);
    await expect(temp.store.deleteSupportingFile('doc', 'a.md', 2)).rejects.toMatchObject(stale);
    expect((await temp.store.readSupportingFile('doc', 'a.md')).content).toBe('a2');
    expect(filePaths(await write('other.md'))).toEqual(['a.md', 'other.md']);
  });

  it('counts both of two rewrites made at once', async () => {
    await Promise.all([
      temp.store.rewriteBody('doc', (body) => `${body} x`),
      temp.store.rewriteBody('doc', (body) => `${body} y`),
    ]);
    const body = temp.store.getSkill('doc')?.body ?? '';
    expect([body.includes('x'), body.includes('y')]).toEqual([true, true]);
  });

  it('keeps only so many versions, and no file only a dropped one had', async () => {
    const { db } = temp;
    const id = temp.store.requireSkill('doc').id;
    await temp.store.writeSupportingFile('doc', 'a.md', Buffer.from('dropped'));
    await temp.store.deleteSupportingFile('doc', 'a.md');
    for (const body of ['x', 'y', 'z']) {
      await db.transaction(async (tx) => {
        const locked = await lockSkill(tx, id);
        if (locked !== null) {
          await saveContent(tx, locked, { ...locked.content, body }, SkillChange.Edited, new Date(), 2);
        }
      });
    }
    expect((await versionsOf(temp, 'doc')).map(({ version }) => version)).toEqual([5, 4]);
    expect(await db.select().from(fileBlobs)).toEqual([]);
  });

  it('keeps the executable bit through a version, an overwrite, a move and a restore', async () => {
    const isExecutable = (path: string) =>
      temp.store.requireSkill('doc').files.find((f) => f.path === path)?.executable;
    await temp.store.writeSupportingFile('doc', 'run.sh', Buffer.from('1'), { executable: true });
    await temp.store.writeSupportingFile('doc', 'run.sh', Buffer.from('2'));
    await temp.store.rewriteFile('doc', 'run.sh', () => Buffer.from('3'));
    expect(isExecutable('run.sh')).toBe(true);
    await temp.store.moveSupportingPath('doc', 'run.sh', 'bin/run.sh');
    expect(isExecutable('bin/run.sh')).toBe(true);
    expect((await versionOf(temp, 'doc', 2))?.entries).toMatchObject([{ path: 'run.sh', executable: true }]);

    const { version } = await temp.store.writeSupportingFile('doc', 'bin/run.sh', Buffer.from('3'), {
      executable: false,
    });
    expect(isExecutable('bin/run.sh')).toBeUndefined();
    await temp.store.restoreVersion('doc', version - 1);
    expect(isExecutable('bin/run.sh')).toBe(true);
    await temp.store.reload();
    expect(isExecutable('bin/run.sh')).toBe(true);
  });

  it('keeps the executable bit of a file an upload replaces without saying, and takes what it says', async () => {
    await temp.store.writeSupportingFile('doc', 'run.sh', Buffer.from('1'), { executable: true });
    const upload = (executable?: boolean) =>
      temp.store.importSkill({
        name: 'doc',
        format: 'dir',
        files: [
          { path: 'SKILL.md', content: skillMd('doc', 'd') },
          { path: 'run.sh', content: Buffer.from('2'), executable },
        ],
        isReplacing: true,
      });
    expect((await upload()).files).toMatchObject([{ path: 'run.sh', executable: true }]);
    expect((await upload(false)).files[0]).not.toHaveProperty('executable');
  });

  it('marks executable files in a zip export', async () => {
    await temp.store.writeSupportingFile('doc', 'run.sh', Buffer.from('1'), { executable: true });
    const modes = zipModes(await temp.store.exportSkillZip('doc'));
    expect(modes).toEqual({ 'doc/SKILL.md': 0o100644, 'doc/run.sh': 0o100755 });
  });

  it('refuses a folder where something has come since its base version', async () => {
    await temp.store.writeSupportingFile('doc', 'new/a.md', Buffer.from('a'));
    const stale = { status: 409, code: 'stale_edit' };
    await expect(temp.store.createSupportingFolder('doc', 'new', 1)).rejects.toMatchObject(stale);
    await expect(temp.store.createSupportingFolder('doc', 'new', 2)).rejects.toMatchObject({
      status: 409,
      code: undefined,
    });
    expect((await temp.store.createSupportingFolder('doc', 'other', 1)).version).toBe(3);
  });

  it('refuses a move onto where something has come since its base version', async () => {
    await temp.store.writeSupportingFile('doc', 'a.md', Buffer.from('a'));
    await temp.store.writeSupportingFile('doc', 'b.md', Buffer.from('b'));
    await expect(temp.store.moveSupportingPath('doc', 'a.md', 'b.md', 2)).rejects.toMatchObject({ code: 'stale_edit' });
  });

  it('stores equal files once', async () => {
    await temp.store.writeSupportingFile('doc', 'a.md', Buffer.from('same'));
    await temp.store.writeSupportingFile('doc', 'b.md', Buffer.from('same'));
    expect(await temp.db.select().from(fileBlobs)).toHaveLength(1);
  });

  it('replaces a skill by upload only when told to, keeping its settings and what it held', async () => {
    await temp.store.updateSkill('doc', { global: false });
    const upload = {
      name: 'doc',
      format: 'dir' as const,
      files: [
        { path: 'SKILL.md', content: skillMd('doc', 'uploaded') },
        { path: 'new.md', content: Buffer.from('n') },
      ],
    };
    await expect(temp.store.importSkill(upload)).rejects.toMatchObject({ status: 409, code: 'skill_exists' });
    const replaced = await temp.store.importSkill({ ...upload, isReplacing: true });
    expect(replaced).toMatchObject({ description: 'uploaded', global: false, version: 2 });
    expect(filePaths(replaced)).toEqual(['new.md']);
    expect((await temp.store.restoreVersion('doc', 1)).description).toBe('first');
  });
});

describe('two servers on one database', () => {
  const temp = useTempStore();

  it('never overwrites a skill the other server has just made or renamed', async () => {
    const other = new ConfigStore({ db: temp.db });
    await other.init();
    await temp.store.createSkill({ name: 'theirs', description: 'theirs', body: 'kept' });

    const taken = { status: 409, message: 'Skill "theirs" already exists' };
    await expect(other.createSkill({ name: 'theirs', description: 'mine', body: 'lost' })).rejects.toMatchObject(taken);
    const files = [{ path: 'theirs.md', content: skillMd('theirs', 'mine') }];
    const upload = { name: 'theirs', format: 'file', files, isReplacing: true } as const;
    await expect(other.importSkill(upload)).rejects.toMatchObject(taken);
    await other.createSkill({ name: 'mine', description: 'mine', body: 'mine' });
    await expect(other.renameSkill('mine', 'theirs')).rejects.toMatchObject(taken);

    await temp.store.reload();
    expect(temp.store.getSkill('theirs')).toMatchObject({ description: 'theirs', body: '\nkept\n' });
    await other.close();
  });

  it('seeds once when both start on an empty database', async () => {
    await temp.store.deleteSkill('getting-started');
    await temp.store.deleteWorkspace('examples');
    const starting = [1, 2].map(() => new ConfigStore({ db: temp.db }));
    await Promise.all(starting.map((store) => store.init()));
    for (const store of starting) {
      expect(store.getSkills().map((skill) => skill.name)).toEqual(['getting-started']);
      expect(store.getWorkspaces()).toHaveLength(1);
      await store.close();
    }
  });
});

describe('a workspace saved while a member is being renamed', () => {
  const temp = useTempStore();

  it('keeps the member, in memory and in the database', async () => {
    await temp.store.createSkill({ name: 'before', description: 'd', body: 'b' });
    const renaming = temp.store.renameSkill('before', 'after');
    const saving = temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: ['before'] });
    await renaming;
    expect((await saving).skills).toEqual(['after']);
    expect(temp.store.getWorkspace('team')?.skills).toEqual(['after']);
    await temp.store.reload();
    expect(temp.store.getWorkspace('team')?.skills).toEqual(['after']);
  });

  it('drops a member that is being deleted', async () => {
    await temp.store.createSkill({ name: 'going', description: 'd', body: 'b' });
    const deleting = temp.store.deleteSkill('going');
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: ['going'] });
    await deleting;
    expect(temp.store.getWorkspace('team')?.skills).toEqual([]);
    await temp.store.reload();
    expect(temp.store.getWorkspace('team')?.skills).toEqual([]);
  });
});

describe('a workspace edited by two', () => {
  const temp = useTempStore();
  const STALE = { status: 409, code: 'stale_edit' };

  beforeEach(async () => {
    for (const name of ['one', 'two']) {
      await temp.store.createSkill({ name, description: 'd', body: 'b' });
    }
    await temp.store.createWorkspace({ name: 'Team', slug: 'team', enabled: true, skills: ['one'] });
  });

  it('refuses a change based on a version since changed, and one that gives no version overwrites', async () => {
    const { id, version } = temp.store.requireWorkspace('team');
    await temp.store.updateWorkspace({ id }, { description: 'first' }, version);
    await expect(temp.store.updateWorkspace({ id }, { description: 'second' }, version)).rejects.toMatchObject(STALE);
    await expect(temp.store.updateWorkspace({ id }, { skills: ['two'] }, version)).rejects.toMatchObject(STALE);
    await expect(temp.store.deleteWorkspace({ id }, version)).rejects.toMatchObject(STALE);
    expect(temp.store.requireWorkspace('team')).toMatchObject({ description: 'first', skills: ['one'], version: 2 });
    await temp.store.updateWorkspace({ id }, { description: 'third' });
    await temp.store.deleteWorkspace({ id }, version + 2);
    expect(temp.store.getWorkspace('team')).toBeUndefined();
  });

  it('counts a change of the members, and no save that changes nothing', async () => {
    const { version } = await temp.store.updateWorkspace('team', { skills: ['one'], name: 'Team' }, 1);
    expect(version).toBe(1);
    expect(await temp.store.addSkillToWorkspace('team', 'two')).toMatchObject({ version: 2, skills: ['one', 'two'] });
    await expect(temp.store.updateWorkspace('team', { skills: ['one'] }, 1)).rejects.toMatchObject(STALE);
  });

  it('refuses a change another server made stale', async () => {
    const other = new ConfigStore({ db: temp.db });
    await other.init();
    await other.updateWorkspace('team', { name: 'Their team', slug: 'their-team' }, 1);
    await expect(temp.store.updateWorkspace('team', { name: 'Mine' }, 1)).rejects.toMatchObject(STALE);
    // An append has no version to be stale, and follows the workspace to its new name.
    expect(await temp.store.addSkillToWorkspace('team', 'two')).toMatchObject({
      slug: 'their-team',
      skills: ['one', 'two'],
    });
    await other.deleteWorkspace('their-team');
    await expect(temp.store.updateWorkspace('their-team', { name: 'Mine' })).rejects.toMatchObject({ status: 404 });
    await other.close();
  });

  it('keeps no later skill of a deleted one’s name', async () => {
    const { id } = temp.store.requireSkill('two');
    await temp.store.deleteSkill('two');
    await temp.store.createSkill({ name: 'two', description: 'another', body: 'b' });
    expect((await temp.store.updateWorkspace('team', { skills: [{ id }] })).skills).toEqual([]);
  });

  it('refuses a slug another workspace has', async () => {
    const taken = { name: 'Other', slug: 'other', enabled: true, skills: [] };
    await temp.store.createWorkspace(taken);
    await expect(temp.store.updateWorkspace('team', { slug: 'other' })).rejects.toMatchObject({ status: 409 });
    await expect(temp.store.createWorkspace(taken)).rejects.toMatchObject({ status: 409 });
  });
});
