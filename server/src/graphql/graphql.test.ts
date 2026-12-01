import { inspect } from 'node:util';
import { ErrorCode, OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { isObjectType, printSchema } from 'graphql';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_VERSION } from '../core/version.ts';
import { createApp } from '../http/app.ts';
import type { SkillSourceFetcher } from '../sources/git-fetch.ts';
import { bearer, signInDeps, signInPerson } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import { createSchema } from './build-schema.ts';
import { watchChanges } from './changes.ts';

/** A GraphQL answer, shaped by the query each test sends. */
// biome-ignore lint/suspicious/noExplicitAny: each test reads the fields its own query asked for
type AnyData = any;

/** The source each fetch finds; a test may change it. */
let commit = 'c1';
const fetchSource: SkillSourceFetcher = async (_source, dir) => {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(`${dir}/SKILL.md`, `---\nname: upstream\ndescription: d\n---\n\nat ${commit}\n`);
  return { commit };
};

describe('the GraphQL API', () => {
  const temp = useTempStore({ fetchSource });
  let app: ReturnType<typeof createApp>;
  let authorization: string;

  beforeEach(async () => {
    commit = 'c1';
    const signIn = signInDeps(temp.db);
    authorization = bearer((await signInPerson(signIn.auth)).token);
    app = createApp({ db: temp.db, store: temp.store, port: 4321, appDistDir: `${temp.dir}/no-app`, ...signIn });
  });

  /** Sends an operation. */
  const send = (query: string, variables: object = {}) =>
    request(app).post('/graphql').set('Authorization', authorization).send({ query, variables });

  /** Sends an operation that must work. */
  async function ask(query: string, variables?: object): Promise<AnyData> {
    const { body } = await send(query, variables);
    expect(body.errors).toBeUndefined();
    return body.data;
  }

  /** Sends an operation that must be refused. */
  async function refused(query: string, variables?: object): Promise<{ message: string; extensions: AnyData }> {
    const { body } = await send(query, variables);
    expect(body.errors).toHaveLength(1);
    return body.errors[0];
  }

  /** Makes a skill. */
  async function newSkill(input: object = { name: 'review', description: 'd', body: 'one' }): Promise<AnyData> {
    const query = 'mutation($input: CreateSkillInput!) { createSkill(input: $input) { id name version body } }';
    return (await ask(query, { input })).createSkill;
  }

  it('writes only through hand-written mutations', () => {
    const schema = createSchema(temp.db);
    expect(Object.keys(schema.getMutationType()?.getFields() ?? {}).sort()).toEqual(
      [
        'addSkillToWorkspace',
        'createApiKey',
        'endOtherSessions',
        'endSession',
        'pairSso',
        'revokeApiKey',
        'signInLocally',
        'signOut',
        'unpairSso',
        'verifySignIn',
        'createSkill',
        'createSkillFolder',
        'createWorkspace',
        'deleteSkill',
        'deleteSkillPath',
        'deleteWorkspace',
        'editSkill',
        'importGitSkill',
        'linkSkillSource',
        'moveSkillPath',
        'reload',
        'restoreSkillVersion',
        'syncSkill',
        'unlinkSkillSource',
        'updateSettings',
        'updateSkill',
        'updateWorkspace',
        'writeSkillFile',
      ].sort(),
    );
  });

  it('gives every hand-written field a resolver', () => {
    const schema = createSchema(temp.db);
    for (const [name, field] of Object.entries(schema.getMutationType()?.getFields() ?? {})) {
      expect(field.resolve, name).toBeTypeOf('function');
    }
    for (const name of ['Skill', 'SkillVersion', 'Workspace']) {
      const type = schema.getType(name);
      const fields = isObjectType(type) ? type.getFields() : {};
      expect((fields.files ?? fields.path)?.resolve, name).toBeTypeOf('function');
    }
  });

  it('never serves the tables of signing in or the bytes of files, not even to filter by', () => {
    const printed = printSchema(createSchema(temp.db));
    expect(printed).not.toMatch(/accessToken|refreshToken|idToken|oidcConfig|clientSecret|registration|verification/i);
    expect(printed).not.toMatch(/(users|accounts|sessions|apikeys|ssoProviders)(Aggregate|GroupBy|Filters)/i);
    // A session's token and a key are each answered once, to whoever they are made for.
    expect(printed.match(/^ {2}(token|key): .*/gm)).toEqual(['  key: String!', '  token: String!']);
    expect(printed).not.toMatch(/blob|sha256|skillsImportedAt|singleton/i);
  });

  it('describes every hand-written mutation that does not say it all in its name', () => {
    const fields = createSchema(temp.db).getMutationType()?.getFields() ?? {};
    for (const name of ['deleteSkill', 'createApiKey', 'editSkill', 'syncSkill', 'reload']) {
      expect(fields[name]?.description, name).toBeTruthy();
    }
  });

  it('creates a skill, edits it, keeps its versions and restores one', async () => {
    const { id } = await newSkill();
    const updated = await ask(
      'mutation($id: UUID!) { updateSkill(id: $id, input: { body: "two", tags: ["a"], name: null, baseVersion: 1 }) { name version body tags versions { version body } } }',
      { id },
    );
    expect(updated.updateSkill).toMatchObject({ name: 'review', version: 2, tags: ['a'] });
    expect(updated.updateSkill.versions).toMatchObject([{ version: 1 }]);
    await ask('mutation($id: UUID!) { editSkill(id: $id, edits: [{ oldText: "two", newText: "three" }]) { id } }', {
      id,
    });
    const restored = await ask('mutation($id: UUID!) { restoreSkillVersion(id: $id, version: 1) { version body } }', {
      id,
    });
    expect(restored.restoreSkillVersion).toMatchObject({ version: 4, body: expect.stringContaining('one') });
    // The copy in memory, which MCP serves, is the one that changed.
    expect(temp.store.requireSkill('review')).toMatchObject({ version: 4, body: expect.stringContaining('one') });
  });

  it('refuses a stale edit, and says so', async () => {
    const { id } = await newSkill();
    const edit =
      'mutation($id: UUID!, $body: String) { updateSkill(id: $id, input: { body: $body, baseVersion: 1 }) { id } }';
    await ask(edit, { id, body: 'two' });
    const { extensions } = await refused(edit, { id, body: 'mine' });
    expect(extensions).toMatchObject({ code: ErrorCode.Conflict, reason: 'stale_edit' });
  });

  it('refuses to make a file where there is one, even for two clients at once', async () => {
    const { id } = await newSkill();
    const create =
      'mutation($id: UUID!, $path: String!) { writeSkillFile(id: $id, input: { path: $path, content: "", mustBeNew: true }) { id } }';
    const both = await Promise.all([1, 2].map(() => send(create, { id, path: 'docs/a.md' })));
    const reasons = both.map(({ body }) => body.errors?.[0].extensions.reason);
    expect(reasons.sort()).toEqual(['path_exists', undefined]);
    // A folder is there too, and a file's own content is never emptied.
    expect((await refused(create, { id, path: 'docs' })).extensions.reason).toBe('path_exists');
    const write = 'mutation($id: UUID!) { writeSkillFile(id: $id, input: { path: "b.md", content: "kept" }) { id } }';
    await ask(write, { id });
    await refused(create, { id, path: 'b.md' });
    expect((await temp.store.readSupportingFile('review', 'b.md')).content).toBe('kept');
  });

  it('refuses a stale delete, restore and link, as each replaces the whole content', async () => {
    const { id } = await newSkill();
    await ask('mutation($id: UUID!) { updateSkill(id: $id, input: { body: "two" }) { id } }', { id });
    const stale = { code: ErrorCode.Conflict, reason: 'stale_edit' };
    const remove = 'mutation($id: UUID!, $baseVersion: Int) { deleteSkill(id: $id, baseVersion: $baseVersion) }';
    expect((await refused(remove, { id, baseVersion: 1 })).extensions).toMatchObject(stale);
    const restore = 'mutation($id: UUID!) { restoreSkillVersion(id: $id, version: 1, baseVersion: 1) { id } }';
    expect((await refused(restore, { id })).extensions).toMatchObject(stale);
    const link =
      'mutation($id: UUID!) { linkSkillSource(id: $id, source: { repo: "https://example.com/r.git" }, baseVersion: 1) { id } }';
    expect((await refused(link, { id })).extensions).toMatchObject(stale);
    expect(await ask(remove, { id, baseVersion: 2 })).toEqual({ deleteSkill: id });
  });

  it('never lands an edit based on a deleted skill on a later one of the same name', async () => {
    const { id } = await newSkill();
    expect(await ask('mutation($id: UUID!) { deleteSkill(id: $id) }', { id })).toEqual({ deleteSkill: id });
    await newSkill({ name: 'review', description: 'another', body: 'another' });
    const edit = 'mutation($id: UUID!) { updateSkill(id: $id, input: { body: "lost", baseVersion: 1 }) { id } }';
    expect((await refused(edit, { id })).extensions.code).toBe(ErrorCode.NotFound);
    expect(temp.store.requireSkill('review').body).toContain('another');
  });

  it('changes files, and reads one', async () => {
    const { id } = await newSkill();
    const FILES = '{ format version path files { path isFolder size executable } }';
    const written = await ask(
      `mutation($id: UUID!) { writeSkillFile(id: $id, input: { path: "scripts/run.sh", content: "hi", executable: true }) ${FILES} }`,
      { id },
    );
    expect(written.writeSkillFile).toEqual({
      format: 'dir',
      version: 2,
      path: 'review/SKILL.md',
      files: [
        { path: 'scripts', isFolder: true, size: 0, executable: false },
        { path: 'scripts/run.sh', isFolder: false, size: 2, executable: true },
      ],
    });
    await ask('mutation($id: UUID!) { moveSkillPath(id: $id, from: "scripts/run.sh", to: "go.sh") { id } }', { id });
    await ask('mutation($id: UUID!) { createSkillFolder(id: $id, path: "empty") { id } }', { id });
    await ask(
      'mutation($id: UUID!) { editSkill(id: $id, path: "go.sh", edits: [{ oldText: "hi", newText: "ho" }]) { id } }',
      { id },
    );
    const read =
      'query($id: UUID!) { skillFileContent(skillId: $id, path: "go.sh") { content encoding binary version } }';
    expect((await ask(read, { id })).skillFileContent).toEqual({
      content: 'ho',
      encoding: 'utf8',
      binary: false,
      version: 5,
    });
    const deleted = await ask(
      `mutation($id: UUID!) { deleteSkillPath(id: $id, path: "go.sh", baseVersion: 5) ${FILES} }`,
      { id },
    );
    expect(deleted.deleteSkillPath.files).toMatchObject([{ path: 'empty', isFolder: true }]);
    const history = await ask(
      'query($id: UUID!) { skill(where: { id: { eq: $id } }) { versions(where: { version: { eq: 5 } }) { files { path } } } }',
      { id },
    );
    expect(history.skill.versions).toEqual([{ files: [{ path: 'empty' }, { path: 'go.sh' }] }]);
  });

  it('answers a derived field without its id being selected', async () => {
    await newSkill();
    expect((await ask('{ skills { files { path } path } }')).skills).toContainEqual({ files: [], path: 'review.md' });
    expect((await ask('{ workspaces { path } }')).workspaces).toEqual([{ path: '/mcp/w/examples' }]);
  });

  it('imports from git, syncs, guards linked content and unlinks', async () => {
    const made = await ask(
      'mutation { importGitSkill(source: { repo: "https://example.com/r.git" }) { id name source { repo commit } } }',
    );
    expect(made.importGitSkill).toMatchObject({ name: 'upstream', source: { commit: 'c1' } });
    const { id } = made.importGitSkill;
    const edit = 'mutation($id: UUID!) { updateSkill(id: $id, input: { body: "x" }) { id } }';
    expect((await refused(edit, { id })).extensions.code).toBe(ErrorCode.Conflict);
    commit = 'c2';
    const synced = await ask(
      'mutation($id: UUID!) { syncSkill(id: $id) { changed skill { body source { commit } } } }',
      { id },
    );
    expect(synced.syncSkill).toMatchObject({
      changed: true,
      skill: { body: expect.stringContaining('c2'), source: { commit: 'c2' } },
    });
    expect(
      (await ask('mutation($id: UUID!) { unlinkSkillSource(id: $id) { source { repo } } }', { id })).unlinkSkillSource
        .source,
    ).toBeNull();
    await ask(edit, { id });
    await ask(
      'mutation($id: UUID!) { linkSkillSource(id: $id, source: { repo: "https://example.com/r.git", ref: null }) { id } }',
      { id },
    );
  });

  it('keeps a workspace the same one when it is renamed', async () => {
    const { id: skillId } = await newSkill();
    const FIELDS =
      '{ id slug path skillToolMode skills(orderBy: { position: { direction: asc, priority: 1 } }) { skill { name } } }';
    const made = await ask(
      `mutation { createWorkspace(input: { name: "My Team", skillToolMode: "loader", skills: ["getting-started"] }) ${FIELDS} }`,
    );
    const { id } = made.createWorkspace;
    expect(made.createWorkspace).toMatchObject({ slug: 'my-team', path: '/mcp/w/my-team' });
    await ask('mutation($id: UUID!, $skillId: UUID!) { addSkillToWorkspace(id: $id, skillId: $skillId) { id } }', {
      id,
      skillId,
    });
    const renamed = await ask(
      `mutation($id: UUID!) { updateWorkspace(id: $id, input: { name: "Their Team", skillToolMode: null }) ${FIELDS} }`,
      { id },
    );
    expect(renamed.updateWorkspace).toEqual({
      id,
      slug: 'their-team',
      path: '/mcp/w/their-team',
      skillToolMode: null,
      skills: [{ skill: { name: 'getting-started' } }, { skill: { name: 'review' } }],
    });
    expect(temp.store.getWorkspace('my-team')).toBeUndefined();
    const edit =
      'mutation($id: UUID!, $input: UpdateWorkspaceInput!) { updateWorkspace(id: $id, input: $input) { version } }';
    const stale = await refused(edit, { id, input: { skillIds: [skillId], baseVersion: 1 } });
    expect(stale.extensions).toMatchObject({ code: ErrorCode.Conflict, reason: 'stale_edit' });
    const both = await refused(edit, { id, input: { skillIds: [skillId], skills: ['review'] } });
    expect(both.extensions.code).toBe(ErrorCode.BadUserInput);
    expect((await ask(edit, { id, input: { skillIds: [skillId], baseVersion: 3 } })).updateWorkspace.version).toBe(4);
    const remove = 'mutation($id: UUID!, $baseVersion: Int) { deleteWorkspace(id: $id, baseVersion: $baseVersion) }';
    expect((await refused(remove, { id, baseVersion: 3 })).extensions.reason).toBe('stale_edit');
    expect(await ask('mutation($id: UUID!) { deleteWorkspace(id: $id) }', { id })).toEqual({ deleteWorkspace: id });
    expect((await refused('mutation($id: UUID!) { deleteWorkspace(id: $id) }', { id })).extensions.code).toBe(
      ErrorCode.NotFound,
    );
  });

  it('says how the server stands, and reads the database again when asked', async () => {
    const FIELDS = '{ version uptimeSeconds skillCount workspaceCount port }';
    const status = {
      version: SERVER_VERSION,
      uptimeSeconds: expect.any(Number),
      skillCount: 1,
      workspaceCount: 1,
      port: 4321,
    };
    expect(await ask(`{ serverStatus ${FIELDS} }`)).toEqual({ serverStatus: status });
    expect(await ask(`mutation { reload ${FIELDS} }`)).toEqual({ reload: status });
  });

  it('shows the settings that can be changed, and no secret among them', async () => {
    const setting = createSchema(temp.db).getType('Setting');
    const fields = isObjectType(setting) ? Object.keys(setting.getFields()) : [];
    expect(fields).toEqual(
      expect.arrayContaining([
        'authoringEnabled',
        'disabledAuthoringTools',
        'skillToolMode',
        'httpLiveUpdates',
        'lanAdvertise',
      ]),
    );
    expect(fields.filter((name) => /auth(?!oring)|token|secret/i.test(name))).toEqual([]);
    const strict = await refused('mutation { updateSettings(input: { authEnabled: false }) { id } }');
    expect(strict.extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
  });

  it('changes settings', async () => {
    const changed = await ask(
      'mutation { updateSettings(input: { skillToolMode: "loader", lanAdvertise: null }) { skillToolMode lanAdvertise } }',
    );
    expect(changed.updateSettings).toEqual({ skillToolMode: 'loader', lanAdvertise: false });
  });

  it('refuses what a page on another site could send unasked', async () => {
    const mutation = 'mutation { reload { version } }';
    const form = await request(app).post('/graphql').type('form').send({ query: mutation });
    expect(form.status).toBe(415);
    const text = await request(app)
      .post('/graphql')
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify({ query: mutation }));
    expect(text.status).toBe(415);
    const multipart = await request(app)
      .post('/graphql')
      .field('operations', JSON.stringify({ query: mutation }))
      .field('map', '{}');
    expect(multipart.status).toBe(415);
    expect(
      (await request(app).get('/graphql').query({ query: mutation }).set('Accept', 'application/json')).status,
    ).toBe(405);
    const preflight = await request(app)
      .options('/graphql')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('bounds operations: page size, depth, cost and body', async () => {
    const { maxPageSize, maxDepth } = OPERATION_LIMIT_DEFAULTS;
    expect((await refused(`{ skills(limit: ${maxPageSize + 1}) { id } }`)).extensions.code).toBe(
      'DRIZZLE_LIMIT_EXCEEDED',
    );
    const nest = (levels: number): string => (levels === 0 ? 'id' : `versions { skill { ${nest(levels - 1)} } }`);
    expect((await refused(`{ skills { ${nest(maxDepth)} } }`)).extensions.code).toBe(ErrorCode.QueryTooComplex);
    const costly = `{ skills(limit: ${maxPageSize}) { versions(limit: ${maxPageSize}) { id } } }`;
    expect((await refused(costly)).extensions.code).toBe(ErrorCode.QueryTooComplex);
    expect((await send('{ __typename }', { pad: 'x'.repeat(5_300_000) })).status).toBe(413);
  });

  it('masks what it did not expect, logging the cause and never the variables', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(temp.store, 'createSkill').mockRejectedValue(new Error('the disk is on fire'));
    const error = await refused('mutation($input: CreateSkillInput!) { createSkill(input: $input) { id } }', {
      input: { name: 'x', body: 'a secret body' },
    });
    expect(error).toMatchObject({ message: 'Unexpected error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } });
    const output = logged.mock.calls.flat().map(String).join(' ');
    expect(output).toContain('[graphql]');
    expect(output).toContain('the disk is on fire');
    expect(output).not.toContain('a secret body');
    vi.restoreAllMocks();
  });

  it.each([
    ['a generated read', '{ skills(where: { name: { eq: "a-secret" } }) { id } }', 'skills'],
    ['a write', 'mutation { createSkill(input: { name: "x", description: "a-secret", body: "b" }) { id } }', 'skills'],
    ["the caller's session", '{ me { id } }', 'sessions'],
    ["better-auth's own write", 'mutation { createApiKey(name: "a-secret") { key } }', 'apikeys'],
  ])('logs a query that failed in %s once, with where it was and none of its values', async (_case, query, table) => {
    await temp.db.execute(sql.raw(`alter table ${table} rename to ${table}_gone`));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await refused(query)).toMatchObject({ extensions: { code: 'INTERNAL_SERVER_ERROR' } });
    } finally {
      await temp.db.execute(sql.raw(`alter table ${table}_gone rename to ${table}`));
    }
    const lines = logged.mock.calls.map((line) => line.map((part) => inspect(part, { depth: null })).join(' '));
    logged.mockRestore();
    const masked = lines.filter((line) => line.includes('[graphql]'));
    expect(masked).toHaveLength(1);
    expect(masked[0]).toMatch(/query failed.*does not exist[\s\S]*\n\s+at /i);
    for (const value of ['a-secret', authorization.replace('Bearer ', '')]) {
      expect(lines.join('\n')).not.toContain(value);
    }
  });

  it('logs no value of a failed query that another error was caused by', async () => {
    const failed = new DrizzleQueryError(
      'insert into sessions values ($1)',
      ['a-secret\n    at a-secret'],
      new Error('it is full'),
    );
    const wrapped = new Error(`Could not save: ${failed.message}`, { cause: failed });
    vi.spyOn(temp.store, 'createSkill').mockRejectedValue(wrapped);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await refused('mutation { createSkill(input: { name: "x" }) { id } }');
    const output = inspect(logged.mock.calls, { depth: null });
    const { length } = logged.mock.calls;
    vi.restoreAllMocks();
    expect(length).toBe(1);
    expect(output).toContain('it is full');
    expect(output).toContain('graphql.test.ts');
    expect(output).not.toContain('a-secret');
  });

  it('refuses bad input with a code', async () => {
    expect((await refused('mutation { createSkill(input: { name: "Not A Slug" }) { id } }')).extensions.code).toBe(
      ErrorCode.BadUserInput,
    );
    expect((await refused('mutation { createSkill(input: {}) { id } }')).extensions.code).toBe(ErrorCode.BadUserInput);
    expect((await refused('mutation { deleteSkill(id: "no-uuid") }')).extensions.code).not.toBe(
      'INTERNAL_SERVER_ERROR',
    );
  });

  it('says what changed', async () => {
    temp.store.startAnnouncing();
    const left = new AbortController();
    const changes = watchChanges(temp.store, left.signal);
    const first = changes.next();
    await newSkill();
    expect((await first).value).toEqual({ skills: true, workspaces: false, settings: false, usage: false });
    const second = changes.next();
    await temp.store.updateSettings({ skillToolMode: 'loader' });
    expect((await second).value).toEqual({ skills: false, workspaces: false, settings: true, usage: false });
    const used = changes.next();
    temp.store.recordSkillUse('review');
    expect((await used).value).toEqual({ skills: false, workspaces: false, settings: false, usage: true });
    const listeners = temp.store.listenerCount('change');
    const third = changes.next();
    left.abort();
    expect((await third).done).toBe(true);
    expect(temp.store.listenerCount('change')).toBe(listeners - 1);
    expect(temp.store.listenerCount('usage')).toBe(0);
  });

  it('streams changes to a subscriber, and lets go of it when it leaves', async () => {
    temp.store.startAnnouncing();
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const left = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: authorization },
      body: JSON.stringify({ query: 'subscription { stateChanged { skills workspaces settings } }' }),
      signal: left.signal,
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    await vi.waitFor(() => expect(temp.store.listenerCount('change')).toBe(1));
    await newSkill();
    const reader = response.body?.getReader();
    let text = '';
    while (text.includes('"stateChanged"') === false) {
      const chunk = await reader?.read();
      text += new TextDecoder().decode(chunk?.value);
    }
    expect(text).toContain('"skills":true');
    left.abort();
    await vi.waitFor(() => expect(temp.store.listenerCount('change')).toBe(0));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
});
