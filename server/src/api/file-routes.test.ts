import { unzipSync } from 'fflate';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../http/app.ts';
import { bearer, makeKey, signInDeps } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';

/** An id no skill has. */
const NO_ID = '01980000-0000-7000-8000-000000000000';
/** Bytes that are no text. */
const BINARY = Buffer.from([0, 1, 255]);

describe('the routes for files', () => {
  const temp = useTempStore();
  let app: ReturnType<typeof createApp>;
  let authorization: string;
  /** The seeded skill. */
  let id: string;

  beforeEach(async () => {
    const signIn = signInDeps(temp.db);
    authorization = bearer((await makeKey(temp.db, signIn.auth)).key);
    app = createApp({ db: temp.db, store: temp.store, port: 1, appDistDir: `${temp.dir}/none`, ...signIn });
    id = temp.store.requireSkill('getting-started').id;
  });

  /** Sends a request with a key. */
  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string) =>
    request(app)[method](url).set('Authorization', authorization);
  /** Uploads a file. */
  const put = (skillId: string, body: object) => send('put', `/api/skills/${skillId}/files`).send(body);

  it('makes a skill of an upload, and says which', async () => {
    const answer = await send('post', '/api/skills/import').send({
      title: 'PDF Forms',
      format: 'dir',
      files: [
        { path: 'SKILL.md', content: '# PDF' },
        { path: 'logo.png', content: BINARY.toString('base64'), encoding: 'base64' },
      ],
    });
    const { id: made } = temp.store.requireSkill('pdf-forms');
    expect([answer.status, answer.body]).toEqual([201, { id: made, name: 'pdf-forms', version: 1 }]);
  });

  it('replaces the skill and version an upload was offered for, and no other', async () => {
    const files = [{ path: 'x.md', content: '# New' }];
    const replace = (meant: object) =>
      send('post', '/api/skills/import').send({ name: 'getting-started', format: 'file', files, ...meant });
    const taken = await replace({});
    expect([taken.status, taken.body.code]).toEqual([409, 'skill_exists']);
    const other = await replace({ replace: true, skillId: NO_ID, baseVersion: 1 });
    expect([other.status, other.body.code]).toEqual([409, 'stale_edit']);
    const stale = await replace({ replace: true, skillId: id, baseVersion: 7 });
    expect([stale.status, stale.body.code]).toEqual([409, 'stale_edit']);
    const replaced = await replace({ replace: true, skillId: id, baseVersion: 1 });
    expect([replaced.status, replaced.body]).toEqual([201, { id, name: 'getting-started', version: 2 }]);
  });

  it('uploads a file and reads it back, byte for byte', async () => {
    const file = { path: 'img/logo.png', content: BINARY.toString('base64'), encoding: 'base64', baseVersion: 1 };
    const written = await put(id, file);
    expect([written.status, written.body]).toEqual([200, { id, name: 'getting-started', version: 2 }]);
    const read = await send('get', `/api/skills/${id}/files/content`).query({ path: 'img/logo.png' });
    const { content, ...about } = read.body;
    expect(Buffer.from(content, 'base64')).toEqual(BINARY);
    expect(about).toEqual({ path: 'img/logo.png', encoding: 'base64', size: 3, binary: true, version: 2 });
  });

  it('refuses a file based on a version since changed, and one over another', async () => {
    const file = { path: 'a.md', content: 'a' };
    await put(id, file);
    const stale = await put(id, { ...file, content: 'mine', baseVersion: 1 });
    expect([stale.status, stale.body.code]).toEqual([409, 'stale_edit']);
    const taken = await put(id, { ...file, mustBeNew: true });
    expect([taken.status, taken.body.code]).toEqual([409, 'path_exists']);
    expect((await temp.store.readSupportingFile({ id }, 'a.md')).content).toBe('a');
  });

  it('refuses a path outside the skill, and a request that names none', async () => {
    const unsafe = await put(id, { path: '../x', content: '' });
    expect([unsafe.status, unsafe.body]).toEqual([
      400,
      { error: 'Unsafe file path "../x"', detail: 'paths must stay within the skill directory' },
    ]);
    const pathless = await send('get', `/api/skills/${id}/files/content`);
    expect([pathless.status, pathless.body]).toEqual([400, { error: 'A "path" query parameter is required' }]);
    const invalid = await put(id, { content: 'x' });
    expect([invalid.status, invalid.body.error]).toEqual([400, 'Validation failed']);
  });

  it('never means a later skill of the same name', async () => {
    await temp.store.deleteSkill('getting-started');
    await temp.store.createSkill({ name: 'getting-started', description: '', body: 'another', format: 'dir' });
    for (const answer of [
      await put(id, { path: 'a.md', content: 'lost' }),
      await send('get', `/api/skills/${id}/files/content`).query({ path: 'a.md' }),
      await send('get', `/api/skills/${id}/export`),
    ]) {
      expect([answer.status, answer.body.error]).toEqual([404, expect.stringContaining('skill')]);
    }
    expect(temp.store.requireSkill('getting-started').files).toEqual([]);
  });

  it('says a skill is addressed by its id to whoever uses its name', async () => {
    for (const answer of [
      await put('getting-started', { path: 'a.md', content: 'x' }),
      await send('get', '/api/skills/getting-started/export'),
    ]) {
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({
        error: '"getting-started" is not the id of a skill',
        detail: expect.stringContaining('/graphql'),
      });
    }
  });

  it('exports a skill as a .zip of its present name', async () => {
    await temp.store.renameSkill('getting-started', 'welcome');
    const zip = await send('get', `/api/skills/${id}/export`)
      .buffer()
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(zip.headers['content-type']).toBe('application/zip');
    expect(zip.headers['content-disposition']).toBe('attachment; filename="welcome.zip"');
    expect(Object.keys(unzipSync(zip.body))).toEqual(['welcome.md']);
  });

  it('reads a large upload, and refuses one that is too large without logging it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Read to its end: it is the path that is refused.
    const large = await put(id, { path: '../large.txt', content: 'x'.repeat(24_000_000) });
    expect([large.status, large.body.error]).toEqual([400, 'Unsafe file path "../large.txt"']);
    const tooLarge = await put(id, { path: 'too-large.txt', content: 'x'.repeat(27_000_000) });
    expect([tooLarge.status, tooLarge.body.error]).toEqual([413, expect.stringContaining('too large')]);
    const noJson = await send('put', `/api/skills/${id}/files`).type('json').send('{"content": "private words" x');
    expect([noJson.status, noJson.body.error]).toEqual([400, 'The body is not JSON']);
    expect(JSON.stringify(noJson.body)).not.toContain('private words');
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it.each([
    ['get', '/api'],
    ['get', '/api/nothing'],
    ['get', '/api/status'],
    ['get', '/api/settings'],
    ['patch', '/api/settings'],
    ['post', '/api/reload'],
    ['get', '/api/skills'],
    ['post', '/api/skills'],
    ['post', '/api/skills/import-git'],
    ['get', '/api/skills/getting-started'],
    ['patch', '/api/skills/getting-started'],
    ['delete', '/api/skills/getting-started'],
    ['put', '/api/skills/getting-started/source'],
    ['post', '/api/skills/getting-started/sync'],
    ['get', '/api/skills/getting-started/versions'],
    ['post', '/api/skills/getting-started/folders'],
    ['delete', '/api/skills/getting-started/files?path=a.md'],
    ['get', '/api/workspaces'],
    ['delete', '/api/workspaces/examples'],
    ['put', '/api/transfer/getting-started'],
    ['get', '/api/auth/session'],
  ] as const)('answers %s %s, a route there is none of, with a JSON 404', async (method, url) => {
    const before = [temp.store.getSkills(), temp.store.getWorkspaces(), temp.store.getSettings()];
    const answer = await send(method, url);
    expect(answer.status).toBe(404);
    expect(answer.headers['content-type']).toContain('application/json');
    expect(answer.body.error).toContain('POST /graphql');
    expect([temp.store.getSkills(), temp.store.getWorkspaces(), temp.store.getSettings()]).toEqual(before);
  });
});
