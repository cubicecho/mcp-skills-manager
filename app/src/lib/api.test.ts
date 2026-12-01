import { PAGE_DEFAULTS } from '@mcp-skills/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings, isNotFound, listSkills, listWorkspaces, updateSkill, uploadSkillFile } from './api';
import { ApiRequestError } from './graphql-client';
import { getSessionState, SessionState, startSession } from './session';

const ID = '01980000-0000-7000-8000-000000000000';
const TOKEN = 'a-very-secret-token';

/** A row of the skill list. */
const row = (index: number) => ({
  id: `id-${index}`,
  name: `skill-${index}`,
  description: '',
  format: 'file',
  global: true,
  readOnly: false,
  path: `skill-${index}.md`,
  updatedAt: '2026-01-01T00:00:00.000Z',
  tags: ['a', 'A', ' b '],
  version: 1,
  files: [],
  source: null,
  usage: null,
  cursor: `after-${index}`,
});

const fetchMock = vi.fn();

/** Answers with JSON. */
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Reads the variables of the request that was sent. */
const variablesOf = (call: number) => JSON.parse(fetchMock.mock.calls[call]?.[1].body).variables;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  startSession(TOKEN);
});

afterEach(() => vi.unstubAllGlobals());

describe('the API client', () => {
  it('reads a list to its end, however many pages it takes', async () => {
    const full = Array.from({ length: PAGE_DEFAULTS.skills }, (_, index) => row(index));
    fetchMock.mockImplementationOnce(async () => answer({ data: { skills: full } }));
    fetchMock.mockImplementationOnce(async () => answer({ data: { skills: [row(1000)] } }));
    const skills = await listSkills();
    expect(skills).toHaveLength(PAGE_DEFAULTS.skills + 1);
    expect(skills[0]).toMatchObject({ tags: ['a', 'b'], source: undefined, usage: { count: 0, lastUsedAt: null } });
    expect(variablesOf(0)).toEqual({ limit: PAGE_DEFAULTS.skills, after: null });
    expect(variablesOf(1)).toEqual({ limit: PAGE_DEFAULTS.skills, after: `after-${PAGE_DEFAULTS.skills - 1}` });
  });

  it('gathers the members of each workspace in their order', async () => {
    const workspace = { enabled: true, description: null, skillToolMode: null, path: '/mcp/w/x', cursor: null };
    const member = (workspaceId: string, position: number, name: string) => ({
      workspaceId,
      position,
      skill: { name },
      cursor: null,
    });
    fetchMock.mockImplementation(async (_path, { body }) => {
      const isMembers = body.includes('query WorkspaceSkills');
      return isMembers
        ? answer({ data: { workspaceSkills: [member('b', 1, 'two'), member('b', 0, 'one'), member('a', 0, 'three')] } })
        : answer({
            data: {
              workspaces: [
                { ...workspace, id: 'b', name: 'B', slug: 'b' },
                { ...workspace, id: 'a', name: 'A', slug: 'a' },
              ],
            },
          });
    });
    const workspaces = await listWorkspaces();
    expect(workspaces.map(({ slug, skills }) => [slug, skills.map((skill) => skill.name)])).toEqual([
      ['a', ['three']],
      ['b', ['one', 'two']],
    ]);
  });

  it('sends a change by id, with the version it is based on', async () => {
    fetchMock.mockImplementation(async () => answer({ data: { updateSkill: { ...row(0), body: '' } } }));
    await updateSkill({ id: ID, version: 7 }, { body: 'new' });
    expect(variablesOf(0)).toEqual({ id: ID, input: { body: 'new', baseVersion: 7 } });

    fetchMock.mockImplementation(async () => answer({ id: ID, name: 'demo', version: 8 }));
    await uploadSkillFile({ id: ID, name: 'demo', version: 7 }, { path: 'a.md', content: '', encoding: 'utf8' });
    const [path, init] = fetchMock.mock.calls[1] ?? [];
    expect(path).toBe(`/api/skills/demo/files?skillId=${ID}`);
    expect(JSON.parse(init.body)).toMatchObject({ baseVersion: 7 });
  });

  it('reads a refusal with the status and code it stands for', async () => {
    const refusal = { message: 'changed', extensions: { code: 'CONFLICT', reason: 'stale_edit', detail: 'load it' } };
    fetchMock.mockImplementationOnce(async () => answer({ data: null, errors: [refusal] }));
    const stale = await updateSkill({ id: ID, version: 1 }, {}).catch((error) => error);
    expect(stale).toMatchObject({ status: 409, code: 'stale_edit', message: 'changed', detail: 'load it' });

    fetchMock.mockImplementationOnce(async () =>
      answer({ errors: [{ message: 'gone', extensions: { code: 'NOT_FOUND' } }] }),
    );
    expect(isNotFound(await updateSkill({ id: ID, version: 1 }, {}).catch((error) => error))).toBe(true);

    fetchMock.mockImplementationOnce(async () => answer({ errors: [{ message: 'Unexpected error.' }] }));
    expect(await updateSkill({ id: ID, version: 1 }, {}).catch((error) => error)).toMatchObject({ status: 500 });

    fetchMock.mockImplementationOnce(async () => new Response('<html>', { status: 502, statusText: 'Bad Gateway' }));
    expect(await getSettings().catch((error) => error)).toMatchObject({ status: 502, message: 'Bad Gateway' });
  });

  it('asks to sign in on a 401, and says the token only in the header', async () => {
    fetchMock.mockImplementation(async () =>
      answer({ errors: [{ message: 'Not authenticated', extensions: { code: 'UNAUTHENTICATED' } }] }, 401),
    );
    const error = await getSettings().catch((failure) => failure);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error.status).toBe(401);
    expect(getSessionState()).toBe(SessionState.Out);
    const [path, { headers, body }] = fetchMock.mock.calls[0] ?? [];
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect([path, body, error.message, error.detail].join(' ')).not.toContain(TOKEN);
  });
});
