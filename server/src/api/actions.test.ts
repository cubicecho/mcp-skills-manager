import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { SkillSourceFetcher } from '../sources/git-fetch.ts';
import { useTempStore } from '../test/temp-store.ts';
import { type Actions, createActions } from './actions.ts';

/** An id no skill or workspace has. */
const NO_ID = '01980000-0000-7000-8000-000000000000';
/** What an edit of something changed since is refused with. */
const STALE = { status: 409, code: 'stale_edit' };

/**
 * Asserts that a request is refused before anything is done: not shaped as it should be.
 *
 * @param request - The action.
 * @param detail - Text one of the issues must carry: the field's path, or one of our own messages.
 */
async function expectInvalid(request: Promise<unknown>, detail: string): Promise<void> {
  const error = await request.catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(ZodError);
  const issues = error instanceof ZodError ? error.issues : [];
  expect(issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')).toContain(detail);
}

describe('the operator’s actions', () => {
  /** The commit the fake git source reports; a test may change it. */
  let upstreamCommit: string;
  const fetchSource: SkillSourceFetcher = async (_source, destDir) => {
    const document = `---\nname: demo\ndescription: At ${upstreamCommit}\n---\n\nbody\n`;
    await writeFile(path.join(destDir, 'SKILL.md'), document);
    await writeFile(path.join(destDir, 'notes.md'), 'notes');
    return { commit: upstreamCommit };
  };
  // The store seeds getting-started and the examples workspace.
  const temp = useTempStore({ fetchSource });
  let actions: Actions;

  beforeEach(() => {
    upstreamCommit = 'c1';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    actions = createActions(temp.store);
  });

  describe('settings', () => {
    it('changes what it is given, and nothing else', async () => {
      await actions.updateSettings({ skillToolMode: 'loader' });
      expect(temp.store.getSettings()).toMatchObject({
        authoringEnabled: true,
        disabledAuthoringTools: [],
        skillToolMode: 'loader',
        httpLiveUpdates: false,
        lanAdvertise: false,
      });
    });

    it('disables authoring tools by name, and refuses a name that is no authoring tool', async () => {
      await actions.updateSettings({ disabledAuthoringTools: ['delete_skill'] });
      await expectInvalid(
        actions.updateSettings({ disabledAuthoringTools: ['delete_skil'] }),
        'disabledAuthoringTools.0',
      );
      expect(temp.store.getDisabledAuthoringTools()).toEqual(['delete_skill']);
    });

    it.each(['authEnabled', 'authToken', 'port'])('refuses %s, which is not to be changed', async (key) => {
      const before = temp.store.getSettings();
      await expectInvalid(actions.updateSettings({ [key]: 1 }), key);
      expect(temp.store.getSettings()).toEqual(before);
    });
  });

  describe('creating a skill', () => {
    it('makes a flat file, unless told otherwise', async () => {
      expect(await actions.createSkill({ name: 'alpha', description: 'A', body: '# A' })).toMatchObject({
        name: 'alpha',
        description: 'A',
        body: '\n# A\n',
        format: 'file',
        global: true,
        readOnly: false,
        path: 'alpha.md',
        files: [],
        tags: [],
        frontmatter: { name: 'alpha', description: 'A' },
      });
      expect(temp.store.getUsage('alpha')).toEqual({ count: 0, lastUsedAt: null });
    });

    it('takes the name from a title', async () => {
      expect((await actions.createSkill({ title: 'My First Skill!' })).name).toBe('my-first-skill');
    });

    it.each([{ description: 'x' }, { title: '!!!' }])(
      'wants a name, or a title that makes one: %o',
      async (request) => {
        await expect(actions.createSkill(request)).rejects.toMatchObject({
          status: 400,
          message: 'A "name" or "title" is required to create a skill',
        });
      },
    );

    it('refuses a name that is no slug', async () => {
      await expectInvalid(
        actions.createSkill({ name: 'Not A Slug' }),
        'lowercase letters, digits, dashes, underscores; must start with a letter or digit',
      );
      expect(temp.store.getSkills()).toHaveLength(1);
    });

    it('refuses a name with a dot, wherever one is given', async () => {
      const rule = 'lowercase letters, digits, dashes, underscores; must start with a letter or digit';
      const files = [{ path: 'x.md', content: '# New' }];
      await expectInvalid(actions.createSkill({ name: 'commit.messages' }), rule);
      await expectInvalid(actions.updateSkill('getting-started', { name: 'commit.messages' }), rule);
      await expectInvalid(actions.importSkill({ name: 'commit.messages', format: 'file', files }), rule);
      await expectInvalid(actions.importGitSkill({ name: 'commit.messages', repo: 'https://example.com/a.git' }), rule);
      expect(temp.store.getSkills().map((skill) => skill.name)).toEqual(['getting-started']);
    });

    it('refuses a name that is taken', async () => {
      await expect(actions.createSkill({ name: 'getting-started' })).rejects.toMatchObject({
        status: 409,
        message: 'Skill "getting-started" already exists',
      });
    });
  });

  describe('uploading a skill', () => {
    const upload = { name: 'getting-started', format: 'file', files: [{ path: 'x.md', content: '# New' }] };

    it('makes a folder skill from a title, its files with it', async () => {
      const files = [
        { path: 'SKILL.md', content: '---\nname: pdf-forms\ndescription: Fill forms\n---\n# PDF' },
        { path: 'scripts/fill.py', content: Buffer.from('print(1)').toString('base64'), encoding: 'base64' },
      ];
      expect(await actions.importSkill({ title: 'PDF Forms', format: 'dir', files })).toMatchObject({
        name: 'pdf-forms',
        format: 'dir',
        path: 'pdf-forms/SKILL.md',
        files: [
          { path: 'scripts', type: 'dir', size: 0 },
          { path: 'scripts/fill.py', type: 'file', size: 8 },
        ],
      });
    });

    it('makes a flat skill of one Markdown file', async () => {
      const notes = { name: 'notes', format: 'file', files: [{ path: 'notes.md', content: '# Notes' }] };
      const skill = await actions.importSkill(notes);
      expect(skill).toMatchObject({ name: 'notes', format: 'file', path: 'notes.md', body: '# Notes' });
    });

    it('wants a name or a title, and a SKILL.md in a folder', async () => {
      await expect(actions.importSkill({ ...upload, name: undefined })).rejects.toMatchObject({
        status: 400,
        message: 'A "name" or "title" is required to import a skill',
      });
      await expect(
        actions.importSkill({ name: 'broken', format: 'dir', files: [{ path: 'readme.md', content: 'x' }] }),
      ).rejects.toMatchObject({ status: 400, message: 'A directory skill must include a SKILL.md at its root' });
    });

    it('replaces a skill only when asked to, and never a linked one', async () => {
      await expect(actions.importSkill(upload)).rejects.toMatchObject({ status: 409, code: 'skill_exists' });
      expect(await actions.importSkill({ ...upload, replace: true })).toMatchObject({ body: '# New', version: 2 });
      await actions.importGitSkill({ repo: 'https://example.com/r.git' });
      await expect(actions.importSkill({ ...upload, name: 'demo', replace: true })).rejects.toMatchObject({
        status: 409,
      });
    });

    it('replaces only the skill and version it was offered for', async () => {
      const { id } = temp.store.requireSkill('getting-started');
      const replace = (meant: object) => actions.importSkill({ ...upload, replace: true, ...meant });
      await expect(replace({ skillId: NO_ID, baseVersion: 1 })).rejects.toMatchObject(STALE);
      await actions.updateSkill({ id }, { body: 'theirs' });
      await expect(replace({ skillId: id, baseVersion: 1 })).rejects.toMatchObject(STALE);
      expect((await replace({ skillId: id, baseVersion: 2 })).body).toBe('# New');
    });
  });

  describe('changing and deleting a skill', () => {
    it('says a skill is unknown, by name and by id, before what is wrong with the request', async () => {
      const unknown = {
        status: 404,
        message: 'Unknown skill "nope"',
        detail: 'no skill has that name; list the skills to see the names that exist',
      };
      const invalid = { description: 42, path: 42 };
      await expect(actions.updateSkill('nope', invalid)).rejects.toMatchObject(unknown);
      await expect(actions.deleteSkill('nope')).rejects.toMatchObject(unknown);
      for (const ref of ['nope', { id: NO_ID }]) {
        for (const refused of [
          actions.updateSkill(ref, invalid),
          actions.writeFile(ref, invalid),
          actions.createFolder(ref, invalid),
          actions.movePath(ref, invalid),
          actions.deletePath(ref, 42, undefined),
          actions.linkSource(ref, invalid),
          actions.restoreVersion(ref, 'x'),
          actions.deleteSkill(ref),
        ]) {
          await expect(refused).rejects.toMatchObject({ status: 404 });
        }
      }
    });

    it('updates fields and the name at once, and follows it in workspaces', async () => {
      const request = { name: 'welcome', description: 'Hello', readOnly: true, tags: ['intro'] };
      expect(await actions.updateSkill('getting-started', request)).toMatchObject(request);
      expect(temp.store.getSkill('getting-started')).toBeUndefined();
      expect(temp.store.requireWorkspace('examples').skills).toEqual(['welcome']);
    });

    it('changes nothing when the new name is taken', async () => {
      await actions.createSkill({ name: 'taken' });
      const before = temp.store.requireSkill('getting-started');
      const request = { name: 'taken', description: 'Never applied', readOnly: true };
      await expect(actions.updateSkill('getting-started', request)).rejects.toMatchObject({
        status: 409,
        message: 'Skill "taken" already exists',
      });
      expect(temp.store.requireSkill('getting-started')).toEqual(before);
    });

    it('deletes a skill once', async () => {
      await actions.deleteSkill('getting-started');
      await expect(actions.deleteSkill('getting-started')).rejects.toMatchObject({ status: 404 });
    });

    it('restores a version it keeps, and wants a number', async () => {
      const original = temp.store.requireSkill('getting-started').body;
      await actions.updateSkill('getting-started', { body: 'changed' });
      expect(await actions.restoreVersion('getting-started', 1)).toMatchObject({ version: 3, body: original });
      await expect(actions.restoreVersion('getting-started', 9)).rejects.toMatchObject({ status: 404 });
      await expectInvalid(actions.restoreVersion('getting-started', 'x'), 'expected number');
    });
  });

  describe('supporting files', () => {
    it('writes, moves and deletes one, and makes a folder', async () => {
      expect(await actions.writeFile('getting-started', { path: 'ref/a.md', content: 'hello' })).toMatchObject({
        format: 'dir',
        files: [
          { path: 'ref', type: 'dir', size: 0 },
          { path: 'ref/a.md', type: 'file', size: 5 },
        ],
      });
      expect(await temp.store.readSupportingFile('getting-started', 'ref/a.md')).toEqual({
        path: 'ref/a.md',
        content: 'hello',
        encoding: 'utf8',
        size: 5,
        binary: false,
        version: 2,
      });
      const folder = await actions.createFolder('getting-started', { path: 'empty' });
      expect(folder.files).toContainEqual({ path: 'empty', type: 'dir', size: 0 });
      const moved = await actions.movePath('getting-started', { from: 'ref/a.md', to: 'b.md' });
      expect(moved.files).toContainEqual({ path: 'b.md', type: 'file', size: 5 });
      const deleted = await actions.deletePath('getting-started', 'b.md', undefined);
      expect(deleted.files).toEqual([{ path: 'empty', type: 'dir', size: 0 }]);
    });

    it('refuses a path outside the skill', async () => {
      await expect(actions.writeFile('getting-started', { path: '../x', content: '' })).rejects.toMatchObject({
        status: 400,
        message: 'Unsafe file path "../x"',
        detail: 'paths must stay within the skill directory',
      });
    });

    it('refuses a stale write and a stale delete', async () => {
      const file = { path: 'a.md', content: '1' };
      await actions.writeFile('getting-started', file);
      await expect(actions.writeFile('getting-started', { ...file, baseVersion: 1 })).rejects.toMatchObject(STALE);
      await expect(actions.deletePath('getting-started', 'a.md', 1)).rejects.toMatchObject(STALE);
    });
  });

  describe('a skill linked to git', () => {
    const source = { repo: 'https://example.com/acme/skills.git', path: 'skills/demo' };

    it('is imported, synced and unlinked', async () => {
      const created = await actions.importGitSkill(source);
      expect(created).toMatchObject({ name: 'demo', format: 'dir', source: { ...source, commit: 'c1' } });
      expect(await actions.syncSkill('demo')).toMatchObject({ changed: false, skill: { name: 'demo' } });
      upstreamCommit = 'c2';
      expect(await actions.syncSkill('demo')).toMatchObject({
        changed: true,
        skill: { description: 'At c2', source: { commit: 'c2' } },
      });
      expect((await actions.unlinkSource('demo')).source).toBeUndefined();
      await expect(actions.syncSkill('demo')).rejects.toMatchObject({ status: 400 });
    });

    it('may be one that is there, whose content is replaced', async () => {
      expect(await actions.linkSource('getting-started', source)).toMatchObject({
        name: 'getting-started',
        description: 'At c1',
        source: { commit: 'c1' },
      });
    });

    it('has its content locked, and its settings and name not', async () => {
      await actions.importGitSkill(source);
      const locked = [
        actions.updateSkill('demo', { body: 'edited' }),
        actions.updateSkill('demo', { description: 'edited' }),
        actions.updateSkill('demo', { tags: ['x'] }),
        actions.editSkill('demo', [{ oldText: 'body', newText: 'x' }]),
        actions.restoreVersion('demo', 1),
        actions.writeFile('demo', { path: 'new.md', content: 'x' }),
        actions.createFolder('demo', { path: 'extra' }),
        actions.movePath('demo', { from: 'notes.md', to: 'moved.md' }),
        actions.deletePath('demo', 'notes.md', undefined),
      ];
      for (const refused of await Promise.allSettled(locked)) {
        expect(refused).toMatchObject({
          status: 'rejected',
          reason: { status: 409, message: expect.stringContaining('linked to a git source') },
        });
      }
      const flags = { global: false, readOnly: true };
      expect(await actions.updateSkill('demo', flags)).toMatchObject({ ...flags, source: { commit: 'c1' } });
      expect(await actions.updateSkill('demo', { name: 'renamed' })).toMatchObject({ source: { commit: 'c1' } });
      expect((await temp.store.readSupportingFile('renamed', 'notes.md')).content).toBe('notes');
    });

    it('comes from nothing the server must not clone', async () => {
      for (const repo of ['https://user:secret@example.com/r.git', 'file:///etc']) {
        await expectInvalid(actions.importGitSkill({ repo }), 'without embedded credentials');
      }
      await expectInvalid(actions.linkSource('getting-started', { ...source, path: '../outside' }), 'inside the repo');
    });
  });

  describe('workspaces', () => {
    it('takes the slug from the name', async () => {
      expect(await actions.createWorkspace({ name: 'Back End', skillToolMode: 'loader' })).toMatchObject({
        name: 'Back End',
        slug: 'back-end',
        enabled: true,
        skills: [],
        skillToolMode: 'loader',
      });
      await expect(actions.createWorkspace({ name: '!!!' })).rejects.toMatchObject({
        status: 400,
        message: 'Invalid workspace slug ""',
        detail: 'derive a name that yields a valid URL slug',
      });
    });

    it('refuses a slug that is taken, when making one and when renaming one', async () => {
      const taken = { status: 409, message: 'Workspace "examples" already exists' };
      await expect(actions.createWorkspace({ name: 'Examples' })).rejects.toMatchObject(taken);
      await actions.createWorkspace({ name: 'Other' });
      await expect(actions.updateWorkspace('other', { name: 'Examples' })).rejects.toMatchObject(taken);
    });

    it('says which workspaces there are when one is unknown', async () => {
      const unknown = { status: 404, message: 'Unknown workspace "nope"', detail: 'the workspaces are examples' };
      await expect(actions.updateWorkspace('nope', {})).rejects.toMatchObject(unknown);
      await expect(actions.deleteWorkspace('nope')).rejects.toMatchObject(unknown);
    });

    it('keeps the slug when its members change, and moves it with the name', async () => {
      expect(await actions.updateWorkspace('examples', { skills: [] })).toMatchObject({ slug: 'examples', skills: [] });
      expect(await actions.updateWorkspace('examples', { name: 'Starter Kit' })).toMatchObject({ slug: 'starter-kit' });
      expect(temp.store.getWorkspace('examples')).toBeUndefined();
    });

    it('refuses a slug with a dot', async () => {
      await expectInvalid(actions.createWorkspace({ name: 'Release', slug: 'v1.2' }), 'lowercase letters, digits');

      expect(temp.store.getWorkspaces().map((workspace) => workspace.slug)).toEqual(['examples']);
    });

    it('turns the dots of a name into dashes, when making one and when renaming one', async () => {
      expect(await actions.createWorkspace({ name: 'Node.js' })).toMatchObject({ name: 'Node.js', slug: 'node-js' });
      expect(await actions.updateWorkspace('node-js', { name: 'v1.2' })).toMatchObject({ name: 'v1.2', slug: 'v1-2' });
    });

    it('sets a skill-tool mode of its own, and clears it with null', async () => {
      expect(await actions.updateWorkspace('examples', { skillToolMode: 'loader' })).toMatchObject({
        skillToolMode: 'loader',
      });
      expect(await actions.updateWorkspace('examples', { enabled: false })).toMatchObject({
        skillToolMode: 'loader',
        enabled: false,
      });
      expect(await actions.updateWorkspace('examples', { skillToolMode: null })).not.toHaveProperty('skillToolMode');
    });

    it('deletes one', async () => {
      await actions.deleteWorkspace('examples');
      expect(temp.store.getWorkspaces()).toEqual([]);
    });
  });
});
