import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigStore } from '../config/store.ts';
import type { SkillSourceFetcher } from '../sources/git-fetch.ts';
import { useTempStore } from '../test/temp-store.ts';
import { errorMiddleware } from './error-middleware.ts';
import { createApiRouter } from './router.ts';

/**
 * Builds the management API on a bare express app (auth off), as app.ts mounts it.
 * @param store Store the router reads and writes.
 * @returns The app, ready for supertest.
 */
function buildApi(store: ConfigStore): express.Express {
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ store, port: 4321 }));
  app.use(errorMiddleware);
  return app;
}

/**
 * Asserts a request-body validation failure: 400 with the `Validation failed` envelope.
 * @param res Response to check.
 * @param detail Text the issue list must carry: the offending field's path, or one of our own messages.
 */
function expectValidationFailure(res: request.Response, detail: string): void {
  expect(res.status).toBe(400);
  expect(res.body.error).toBe('Validation failed');
  expect(res.body.detail).toContain(detail);
}

describe('management REST API', () => {
  let api: express.Express;
  /** Commit the fake git source reports; bump it to simulate an upstream change. */
  let upstreamCommit: string;

  const fetchSource: SkillSourceFetcher = async (_source, destDir) => {
    await writeFile(
      path.join(destDir, 'SKILL.md'),
      `---\nname: demo\ndescription: At ${upstreamCommit}\n---\n\nbody\n`,
    );
    await writeFile(path.join(destDir, 'notes.md'), 'notes');
    return { commit: upstreamCommit };
  };

  // Registered before the store's hooks, so the env and the quiet log are in place when it starts.
  beforeEach(() => {
    vi.stubEnv('SECURE_LOCAL_NET', '');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    upstreamCommit = 'c1';
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // The store seeds getting-started and the examples workspace.
  const temp = useTempStore({ fetchSource });

  beforeEach(() => {
    api = buildApi(temp.store);
  });

  describe('status, settings and reload', () => {
    it('reports counts, the listening port and the effective auth state', async () => {
      const res = await request(api).get('/api/status');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ skillCount: 1, workspaceCount: 1, authEnabled: true, port: 4321 });
      expect(typeof res.body.version).toBe('string');
      expect(typeof res.body.uptimeSeconds).toBe('number');
      expect(Object.keys(res.body).sort()).toEqual([
        'authEnabled',
        'port',
        'skillCount',
        'uptimeSeconds',
        'version',
        'workspaceCount',
      ]);
    });

    it('reports auth as off when SECURE_LOCAL_NET overrides settings', async () => {
      vi.stubEnv('SECURE_LOCAL_NET', 'true');
      const res = await request(api).get('/api/status');
      expect(res.body.authEnabled).toBe(false);
    });

    it('returns the token-free settings view and applies a patch', async () => {
      const before = await request(api).get('/api/settings');
      expect(before.body).toEqual({
        authEnabled: true,
        authoringEnabled: true,
        disabledAuthoringTools: [],
        skillToolMode: 'per-skill',
        httpLiveUpdates: false,
        lanAdvertise: false,
      });
      const after = await request(api).patch('/api/settings').send({ skillToolMode: 'loader' });
      expect(after.status).toBe(200);
      expect(after.body.skillToolMode).toBe('loader');
    });

    it('disables authoring tools by name, and rejects a name that is not an authoring tool', async () => {
      const set = await request(api)
        .patch('/api/settings')
        .send({ disabledAuthoringTools: ['delete_skill'] });
      expect(set.body.disabledAuthoringTools).toEqual(['delete_skill']);

      const typo = await request(api)
        .patch('/api/settings')
        .send({ disabledAuthoringTools: ['delete_skil'] });
      expectValidationFailure(typo, 'disabledAuthoringTools.0');
      expect(temp.store.getDisabledAuthoringTools()).toEqual(['delete_skill']);
    });

    it('rejects an unknown settings key and leaves settings alone', async () => {
      const res = await request(api).patch('/api/settings').send({ authEnabled: false });
      expectValidationFailure(res, 'authEnabled');
      expect(temp.store.getSettings().authEnabled).toBe(true);
    });

    it('reloads from the database and reports the counts', async () => {
      const res = await request(api).post('/api/reload');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ reloaded: true, skillCount: 1, workspaceCount: 1 });
    });
  });

  describe('creating skills', () => {
    it('creates a file-format skill from a name and returns its detail', async () => {
      const res = await request(api).post('/api/skills').send({ name: 'alpha', description: 'A', body: '# A' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'alpha',
        description: 'A',
        body: '\n# A\n',
        format: 'file',
        global: true,
        readOnly: false,
        path: 'alpha.md',
        files: [],
        tags: [],
        usage: { count: 0, lastUsedAt: null },
        frontmatter: { name: 'alpha', description: 'A' },
      });
    });

    it('derives the name from a title', async () => {
      const res = await request(api).post('/api/skills').send({ title: 'My First Skill!' });
      expect(res.status).toBe(201);
      expect(res.body.name).toBe('my-first-skill');
    });

    it('requires a name or a title', async () => {
      const res = await request(api).post('/api/skills').send({ description: 'x' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'A "name" or "title" is required to create a skill' });
    });

    it('treats a title that slugifies to nothing as missing', async () => {
      const res = await request(api).post('/api/skills').send({ title: '!!!' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'A "name" or "title" is required to create a skill' });
    });

    it('rejects an invalid explicit name at the request boundary', async () => {
      const res = await request(api).post('/api/skills').send({ name: 'Not A Slug' });
      expectValidationFailure(res, 'lowercase alphanumerics, dots, dashes, underscores; must start alphanumeric');
      expect(temp.store.getSkills()).toHaveLength(1);
    });

    it('answers 409 for a duplicate name', async () => {
      const res = await request(api).post('/api/skills').send({ name: 'getting-started' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'Skill "getting-started" already exists' });
    });
  });

  describe('importing skills', () => {
    it('imports a directory skill from a title', async () => {
      const res = await request(api)
        .post('/api/skills/import')
        .send({
          title: 'PDF Forms',
          format: 'dir',
          files: [
            { path: 'SKILL.md', content: '---\nname: pdf-forms\ndescription: Fill forms\n---\n# PDF' },
            { path: 'scripts/fill.py', content: Buffer.from('print(1)').toString('base64'), encoding: 'base64' },
          ],
        });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'pdf-forms', format: 'dir', path: 'pdf-forms/SKILL.md' });
      expect(res.body.files).toEqual([
        { path: 'scripts', type: 'dir', size: 0 },
        { path: 'scripts/fill.py', type: 'file', size: 8 },
      ]);
    });

    it('imports a single Markdown file', async () => {
      const res = await request(api)
        .post('/api/skills/import')
        .send({ name: 'notes', format: 'file', files: [{ path: 'notes.md', content: '# Notes' }] });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'notes', format: 'file', path: 'notes.md', body: '# Notes' });
    });

    it('requires a name or a title', async () => {
      const res = await request(api)
        .post('/api/skills/import')
        .send({ format: 'file', files: [{ path: 'a.md', content: 'x' }] });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'A "name" or "title" is required to import a skill' });
    });

    it('answers 400 for a directory import without a SKILL.md', async () => {
      const res = await request(api)
        .post('/api/skills/import')
        .send({ name: 'broken', format: 'dir', files: [{ path: 'readme.md', content: 'x' }] });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'A directory skill must include a SKILL.md at its root' });
    });
  });

  describe('reading, updating and deleting a skill', () => {
    it('lists summaries without bodies', async () => {
      const res = await request(api).get('/api/skills');
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(Object.keys(res.body[0]).sort()).toEqual([
        'description',
        'files',
        'format',
        'global',
        'id',
        'name',
        'path',
        'readOnly',
        'tags',
        'updatedAt',
        'usage',
        'version',
      ]);
    });

    it('answers 404 for an unknown skill', async () => {
      const res = await request(api).get('/api/skills/nope');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: 'Unknown skill "nope"',
        detail: 'no skill has that name; list the skills to see the names that exist',
      });
    });

    it('lets an unknown skill win over an invalid body on PATCH', async () => {
      const res = await request(api).patch('/api/skills/nope').send({ description: 42 });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: 'Unknown skill "nope"',
        detail: 'no skill has that name; list the skills to see the names that exist',
      });
    });

    it('updates fields and renames in one PATCH', async () => {
      const res = await request(api)
        .patch('/api/skills/getting-started')
        .send({ name: 'welcome', description: 'Hello', readOnly: true, tags: ['intro'] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'welcome', description: 'Hello', readOnly: true, tags: ['intro'] });
      expect((await request(api).get('/api/skills/getting-started')).status).toBe(404);
      const workspace = await request(api).get('/api/workspaces/examples');
      expect(workspace.body.skills).toEqual(['welcome']);
    });

    it('changes nothing when the new name in a PATCH is taken', async () => {
      await request(api).post('/api/skills').send({ name: 'taken' });
      const before = (await request(api).get('/api/skills/getting-started')).body;

      const res = await request(api)
        .patch('/api/skills/getting-started')
        .send({ name: 'taken', description: 'Never applied', readOnly: true });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'Skill "taken" already exists' });
      expect((await request(api).get('/api/skills/getting-started')).body).toEqual(before);
    });

    it('deletes a skill with 204, and 404s the second time', async () => {
      expect((await request(api).delete('/api/skills/getting-started')).status).toBe(204);
      const again = await request(api).delete('/api/skills/getting-started');
      expect(again.status).toBe(404);
      expect(again.body).toEqual({
        error: 'Unknown skill "getting-started"',
        detail: 'no skill has that name; list the skills to see the names that exist',
      });
    });

    it('exports a skill as a zip download', async () => {
      const res = await request(api).get('/api/skills/getting-started/export');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toBe('attachment; filename="getting-started.zip"');
      expect((await request(api).get('/api/skills/nope/export')).status).toBe(404);
    });
  });

  describe('supporting files', () => {
    it('writes, reads, moves and deletes a file, returning the skill detail each time', async () => {
      const written = await request(api)
        .put('/api/skills/getting-started/files')
        .send({ path: 'ref/a.md', content: 'hello' });
      expect(written.status).toBe(200);
      expect(written.body.format).toBe('dir');
      expect(written.body.files).toEqual([
        { path: 'ref', type: 'dir', size: 0 },
        { path: 'ref/a.md', type: 'file', size: 5 },
      ]);

      const read = await request(api).get('/api/skills/getting-started/files/content').query({ path: 'ref/a.md' });
      expect(read.status).toBe(200);
      expect(read.body).toEqual({
        path: 'ref/a.md',
        content: 'hello',
        encoding: 'utf8',
        size: 5,
        binary: false,
        version: 2,
      });

      const folder = await request(api).post('/api/skills/getting-started/folders').send({ path: 'empty' });
      expect(folder.status).toBe(200);
      expect(folder.body.files).toContainEqual({ path: 'empty', type: 'dir', size: 0 });

      const moved = await request(api)
        .post('/api/skills/getting-started/files/move')
        .send({ from: 'ref/a.md', to: 'b.md' });
      expect(moved.status).toBe(200);
      expect(moved.body.files).toContainEqual({ path: 'b.md', type: 'file', size: 5 });

      const deleted = await request(api).delete('/api/skills/getting-started/files').query({ path: 'b.md' });
      expect(deleted.status).toBe(200);
      expect(deleted.body.files).toEqual([{ path: 'empty', type: 'dir', size: 0 }]);
    });

    it('requires the path query parameter on read and delete', async () => {
      const read = await request(api).get('/api/skills/getting-started/files/content');
      expect(read.status).toBe(400);
      expect(read.body).toEqual({ error: 'A "path" query parameter is required' });
      const deleted = await request(api).delete('/api/skills/getting-started/files');
      expect(deleted.status).toBe(400);
      expect(deleted.body).toEqual({ error: 'A "path" query parameter is required' });
    });

    it('lets an unknown skill win over a missing path or an invalid body', async () => {
      const unknown = {
        error: 'Unknown skill "nope"',
        detail: 'no skill has that name; list the skills to see the names that exist',
      };
      const read = await request(api).get('/api/skills/nope/files/content');
      expect([read.status, read.body]).toEqual([404, unknown]);
      const deleted = await request(api).delete('/api/skills/nope/files');
      expect([deleted.status, deleted.body]).toEqual([404, unknown]);
      const written = await request(api).put('/api/skills/nope/files').send({});
      expect([written.status, written.body]).toEqual([404, unknown]);
      const folder = await request(api).post('/api/skills/nope/folders').send({});
      expect([folder.status, folder.body]).toEqual([404, unknown]);
      const moved = await request(api).post('/api/skills/nope/files/move').send({});
      expect([moved.status, moved.body]).toEqual([404, unknown]);
    });

    it('carries the detail of an unsafe path', async () => {
      const res = await request(api).put('/api/skills/getting-started/files').send({ path: '../x', content: '' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: 'Unsafe file path "../x"',
        detail: 'paths must stay within the skill directory',
      });
    });
  });

  describe('versions', () => {
    it('lists, reads and restores the versions of a skill', async () => {
      const original = (await request(api).get('/api/skills/getting-started')).body.body;
      await request(api).patch('/api/skills/getting-started').send({ body: 'changed' });
      const listed = await request(api).get('/api/skills/getting-started/versions');
      expect(listed.body).toMatchObject([{ version: 1, change: 'created' }]);
      const read = await request(api).get('/api/skills/getting-started/versions/1');
      expect(read.body).toMatchObject({ version: 1, body: original, files: [] });
      const restored = await request(api).post('/api/skills/getting-started/versions/1/restore');
      expect(restored.body).toMatchObject({ version: 3, body: original });
      expect((await request(api).get('/api/skills/getting-started/versions/9')).status).toBe(404);
      expect((await request(api).get('/api/skills/getting-started/versions/x')).status).toBe(400);
      expect((await request(api).get('/api/skills/nope/versions')).status).toBe(404);
    });

    it('answers a stale edit with 409 and a code', async () => {
      await request(api).patch('/api/skills/getting-started').send({ body: 'theirs', baseVersion: 1 });
      const stale = await request(api).patch('/api/skills/getting-started').send({ body: 'mine', baseVersion: 1 });
      expect([stale.status, stale.body.code]).toEqual([409, 'stale_edit']);

      const file = { path: 'a.md', content: '1' };
      await request(api).put('/api/skills/getting-started/files').send(file);
      const written = await request(api)
        .put('/api/skills/getting-started/files')
        .send({ ...file, baseVersion: 1 });
      expect([written.status, written.body.code]).toEqual([409, 'stale_edit']);
      const deleted = await request(api)
        .delete('/api/skills/getting-started/files')
        .query({ path: 'a.md', baseVersion: 1 });
      expect(deleted.status).toBe(409);
    });

    it('replaces by upload only the skill and version it was offered for', async () => {
      const upload = {
        name: 'getting-started',
        format: 'file',
        files: [{ path: 'x.md', content: '# New' }],
        replace: true,
      };
      const replace = (meant: object) =>
        request(api)
          .post('/api/skills/import')
          .send({ ...upload, ...meant });
      const { body: seen } = await request(api).get('/api/skills/getting-started');
      const other = await replace({ skillId: '01980000-0000-7000-8000-000000000000', baseVersion: 1 });
      expect([other.status, other.body.code]).toEqual([409, 'stale_edit']);
      await request(api).patch('/api/skills/getting-started').send({ body: 'theirs' });
      const stale = await replace({ skillId: seen.id, baseVersion: 1 });
      expect([stale.status, stale.body.code]).toEqual([409, 'stale_edit']);
      expect((await replace({ skillId: seen.id, baseVersion: 2 })).body.body).toBe('# New');

      // A file upload names the skill the same way.
      const file = { path: 'a.md', content: 'a', baseVersion: 3 };
      const put = (skillId: string, body: object) =>
        request(api).put('/api/skills/getting-started/files').query({ skillId }).send(body);
      expect((await put('01980000-0000-7000-8000-000000000000', file)).status).toBe(404);
      expect((await put(seen.id, file)).status).toBe(200);
      expect((await put(seen.id, { ...file, content: 'b' })).body.code).toBe('stale_edit');
    });

    it('replaces a skill by upload only when asked to, and never a linked one', async () => {
      const upload = { name: 'getting-started', format: 'file', files: [{ path: 'x.md', content: '# New' }] };
      const refused = await request(api).post('/api/skills/import').send(upload);
      expect([refused.status, refused.body.code]).toEqual([409, 'skill_exists']);
      const replaced = await request(api)
        .post('/api/skills/import')
        .send({ ...upload, replace: true });
      expect(replaced.body).toMatchObject({ body: '# New', version: 2 });

      await request(api).post('/api/skills/import-git').send({ repo: 'https://example.com/r.git' });
      const linked = await request(api)
        .post('/api/skills/import')
        .send({ ...upload, name: 'demo', replace: true });
      expect(linked.status).toBe(409);
      expect((await request(api).post('/api/skills/demo/versions/1/restore')).status).toBe(409);
    });
  });

  describe('git-linked skills', () => {
    const source = { repo: 'https://example.com/acme/skills.git', path: 'skills/demo' };

    it('imports a linked skill, syncs it and unlinks it', async () => {
      const created = await request(api).post('/api/skills/import-git').send(source);
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: 'demo', format: 'dir', source: { ...source, commit: 'c1' } });

      const listed = await request(api).get('/api/skills');
      expect(listed.body.find((s: { name: string }) => s.name === 'demo').source.commit).toBe('c1');

      const unchanged = await request(api).post('/api/skills/demo/sync');
      expect(unchanged.body).toMatchObject({ changed: false, skill: { name: 'demo' } });

      upstreamCommit = 'c2';
      const synced = await request(api).post('/api/skills/demo/sync');
      expect(synced.status).toBe(200);
      expect(synced.body).toMatchObject({ changed: true, skill: { description: 'At c2', source: { commit: 'c2' } } });

      const unlinked = await request(api).delete('/api/skills/demo/source');
      expect(unlinked.status).toBe(200);
      expect(unlinked.body).not.toHaveProperty('source');
      expect((await request(api).post('/api/skills/demo/sync')).status).toBe(400);
    });

    it('links an existing skill, replacing its content', async () => {
      const res = await request(api).put('/api/skills/getting-started/source').send(source);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'getting-started', description: 'At c1', source: { commit: 'c1' } });
      expect((await request(api).put('/api/skills/nope/source').send(source)).status).toBe(404);
    });

    it("locks a linked skill's content while leaving its local settings editable", async () => {
      await request(api).post('/api/skills/import-git').send(source);

      const blocked = [
        await request(api).patch('/api/skills/demo').send({ body: 'edited' }),
        await request(api).patch('/api/skills/demo').send({ description: 'edited' }),
        await request(api)
          .patch('/api/skills/demo')
          .send({ tags: ['x'] }),
        await request(api).put('/api/skills/demo/files').send({ path: 'new.md', content: 'x' }),
        await request(api).post('/api/skills/demo/folders').send({ path: 'extra' }),
        await request(api).post('/api/skills/demo/files/move').send({ from: 'notes.md', to: 'moved.md' }),
        await request(api).delete('/api/skills/demo/files').query({ path: 'notes.md' }),
      ];
      for (const res of blocked) {
        expect(res.status).toBe(409);
        expect(res.body.error).toContain('linked to a git source');
      }

      const flags = await request(api).patch('/api/skills/demo').send({ global: false, readOnly: true });
      expect(flags.body).toMatchObject({ global: false, readOnly: true, source: { commit: 'c1' } });
      const renamed = await request(api).patch('/api/skills/demo').send({ name: 'renamed' });
      expect(renamed.body).toMatchObject({ name: 'renamed', source: { commit: 'c1' } });
      expect((await request(api).get('/api/skills/renamed/files/content').query({ path: 'notes.md' })).status).toBe(
        200,
      );
    });

    it('rejects sources the server must not clone', async () => {
      expectValidationFailure(
        await request(api).post('/api/skills/import-git').send({ repo: 'https://user:secret@example.com/r.git' }),
        'without embedded credentials',
      );
      expectValidationFailure(
        await request(api).post('/api/skills/import-git').send({ repo: 'file:///etc' }),
        'without embedded credentials',
      );
      expectValidationFailure(
        await request(api)
          .put('/api/skills/getting-started/source')
          .send({ ...source, path: '../outside' }),
        'inside the repo',
      );
    });
  });

  describe('workspaces', () => {
    it('lists workspaces with their endpoint path and resolved count', async () => {
      const res = await request(api).get('/api/workspaces');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        {
          name: 'Examples',
          slug: 'examples',
          enabled: true,
          description: 'A starter workspace. Edit or delete it once you add your own skills.',
          skills: ['getting-started'],
          path: '/mcp/w/examples',
          resolvedCount: 1,
          id: expect.any(String),
          version: 1,
        },
      ]);
    });

    it('creates a workspace with a slug derived from its name', async () => {
      const res = await request(api).post('/api/workspaces').send({ name: 'Back End', skillToolMode: 'loader' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'Back End',
        slug: 'back-end',
        enabled: true,
        skills: [],
        skillToolMode: 'loader',
        path: '/mcp/w/back-end',
        resolvedCount: 0,
      });
    });

    it('rejects a name that yields no valid slug', async () => {
      const res = await request(api).post('/api/workspaces').send({ name: '!!!' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: 'Invalid workspace slug ""',
        detail: 'derive a name that yields a valid URL slug',
      });
    });

    it('answers 409 when the slug is taken', async () => {
      const res = await request(api).post('/api/workspaces').send({ name: 'Examples' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'Workspace "examples" already exists' });
    });

    it('answers 404 for an unknown workspace on GET, PATCH and DELETE', async () => {
      const unknown = { error: 'Unknown workspace "nope"', detail: 'the workspaces are examples' };
      const read = await request(api).get('/api/workspaces/nope');
      expect([read.status, read.body]).toEqual([404, unknown]);
      const patched = await request(api).patch('/api/workspaces/nope').send({});
      expect([patched.status, patched.body]).toEqual([404, unknown]);
      const deleted = await request(api).delete('/api/workspaces/nope');
      expect([deleted.status, deleted.body]).toEqual([404, unknown]);
    });

    it('keeps the slug on a member-only edit and moves it on a rename', async () => {
      const kept = await request(api).patch('/api/workspaces/examples').send({ skills: [] });
      expect(kept.status).toBe(200);
      expect(kept.body).toMatchObject({ slug: 'examples', skills: [], resolvedCount: 0 });

      const renamed = await request(api).patch('/api/workspaces/examples').send({ name: 'Starter Kit' });
      expect(renamed.status).toBe(200);
      expect(renamed.body).toMatchObject({ name: 'Starter Kit', slug: 'starter-kit', path: '/mcp/w/starter-kit' });
      expect((await request(api).get('/api/workspaces/examples')).status).toBe(404);
    });

    it('answers 409 when a rename collides with another workspace', async () => {
      await request(api).post('/api/workspaces').send({ name: 'Other' });
      const res = await request(api).patch('/api/workspaces/other').send({ name: 'Examples' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'Workspace "examples" already exists' });
    });

    it('sets a skill-tool mode override and clears it with null', async () => {
      const set = await request(api).patch('/api/workspaces/examples').send({ skillToolMode: 'loader' });
      expect(set.body.skillToolMode).toBe('loader');
      const untouched = await request(api).patch('/api/workspaces/examples').send({ enabled: false });
      expect(untouched.body).toMatchObject({ skillToolMode: 'loader', enabled: false });
      const cleared = await request(api).patch('/api/workspaces/examples').send({ skillToolMode: null });
      expect(cleared.body).not.toHaveProperty('skillToolMode');
    });

    it('deletes a workspace with 204', async () => {
      expect((await request(api).delete('/api/workspaces/examples')).status).toBe(204);
      expect((await request(api).get('/api/workspaces')).body).toEqual([]);
    });
  });
});
