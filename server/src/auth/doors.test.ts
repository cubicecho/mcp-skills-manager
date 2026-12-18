import type { Server } from 'node:http';
import path from 'node:path';
import { LEGACY_PROTOCOL_VERSIONS, MODERN_PROTOCOL_VERSION } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  Client,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apikeys } from '../db/tables/apikeys.ts';
import { sessions } from '../db/tables/sessions.ts';
import { SkillDoors } from '../gateway/skill-doors.ts';
import { createApp } from '../http/app.ts';
import { bearer, makeKey, signInDeps, signInPerson, TEST_APP_URL, type TestPerson } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import { Access } from './access.ts';
import type { Auth } from './better-auth.ts';
import { KEY_PREFIX } from './better-auth.ts';
import { CredentialWatch } from './credential-watch.ts';

const BRIDGE = 'bridge-token';
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: LEGACY_PROTOCOL_VERSIONS[0], capabilities: {}, clientInfo: { name: 't', version: '1' } },
};
const MCP_ACCEPT = 'application/json, text/event-stream';
/** The protocol revision that has `server/discover`. */
const MODERN_VERSION = MODERN_PROTOCOL_VERSION;
/** How often the watch of these tests looks at the database. */
const WATCH_INTERVAL_MS = 40;

/** An id no skill has. */
const NO_ID = '01980000-0000-7000-8000-000000000000';
/** A route a person and a key may reach. */
const A_ROUTE = '/api/transfer';

/** Every door, and how it is knocked on. */
const DOORS = [
  ['an upload', () => ({ method: 'post', url: '/api/skills/import' })],
  ['a file', () => ({ method: 'get', url: `/api/skills/${NO_ID}/files/content?path=a.md` })],
  ['an export', () => ({ method: 'get', url: `/api/skills/${NO_ID}/export` })],
  ['a route for files that is not there', () => ({ method: 'get', url: '/api/skills' })],
  ['a transfer', () => ({ method: 'get', url: '/api/transfer' })],
  ['/mcp', () => ({ method: 'post', url: '/mcp' })],
  ['a workspace', () => ({ method: 'post', url: '/mcp/w/examples' })],
  ['a workspace that is not there', () => ({ method: 'post', url: '/mcp/w/nope' })],
] as const;

describe('the doors', () => {
  const temp = useTempStore();
  let auth: Auth;
  let app: ReturnType<typeof createApp>;
  let watch: CredentialWatch;
  let doors: SkillDoors;
  let person: TestPerson;
  let key: { key: string; id: string };
  let server: Server | undefined;

  /** Builds the app. */
  function start(access: Access = Access.Guarded): void {
    const deps = signInDeps(temp.db, access);
    auth = deps.auth;
    watch = new CredentialWatch(temp.db, { intervalMs: WATCH_INTERVAL_MS });
    doors = new SkillDoors(temp.store, watch);
    app = createApp({
      db: temp.db,
      store: temp.store,
      port: 4321,
      appDistDir: path.join(temp.dir, 'none'),
      bridgeToken: BRIDGE,
      mcp: doors,
      watch,
      ...deps,
    });
  }

  /** Listens, for a client that needs a URL. */
  async function listen(): Promise<string> {
    const listening = app.listen(0, '127.0.0.1');
    server = listening;
    await new Promise((resolve) => listening.once('listening', resolve));
    const address = listening.address();
    return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  }

  /** Sends an operation. */
  async function send(query: string, authorization?: string) {
    const sent = request(app).post('/graphql');
    const { body, status, headers } = await (authorization ? sent.set('Authorization', authorization) : sent).send({
      query,
    });
    return { body, status, headers, code: body.errors?.[0].extensions.code };
  }

  /** Knocks on a door. */
  function knock(door: { method: string; url: string }, headers: Record<string, string> = {}) {
    const sent = door.method === 'get' ? request(app).get(door.url) : request(app).post(door.url).send(INITIALIZE);
    return sent.set({ Accept: MCP_ACCEPT, ...headers });
  }

  beforeEach(async () => {
    start();
    person = await signInPerson(auth);
    key = await makeKey(temp.db, auth);
  });

  afterEach(async () => {
    watch.close();
    await doors.close();
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  describe.each(DOORS)('%s', (_name, doorOf) => {
    it('asks who is there', async () => {
      const answer = await knock(doorOf());
      expect(answer.status).toBe(401);
      expect(answer.headers['www-authenticate']).toBe('Bearer realm="mcp-skills"');
      expect(answer.body.error).toContain(`${TEST_APP_URL}/settings`);
    });

    it('refuses what does not hold, saying so', async () => {
      const wrong: Record<string, string>[] = [
        { Authorization: bearer('wrong') },
        { Authorization: bearer(`${KEY_PREFIX}wrong`) },
        { 'x-api-key': 'wrong' },
        { Authorization: `Basic ${key.key}` },
        { Authorization: bearer(BRIDGE.replace('b', 'c')) },
        // A session is no key, so it is not one in the key's header either.
        { 'x-api-key': person.token },
      ];
      for (const headers of wrong) {
        const answer = await knock(doorOf(), headers);
        expect(answer.status).toBe(401);
        expect(answer.headers['www-authenticate']).toContain('error="invalid_token"');
      }
    });

    it('refuses a cookie, whatever it holds', async () => {
      const { name } = (await auth.$context).authCookies.sessionToken;
      for (const value of [person.token, `${person.token}.signature`]) {
        expect((await knock(doorOf(), { Cookie: `${name}=${value}` })).status).toBe(401);
      }
    });

    it('takes a key either way, until it is revoked or expires', async () => {
      const ways: Record<string, string>[] = [{ Authorization: bearer(key.key) }, { 'x-api-key': key.key }];
      for (const headers of ways) {
        expect((await knock(doorOf(), headers)).status).not.toBe(401);
      }
      const [used] = await temp.db.select().from(apikeys).where(eq(apikeys.id, key.id));
      expect(used?.lastRequest).not.toBeNull();
      await temp.db
        .update(apikeys)
        .set({ expiresAt: new Date(Date.now() - 1) })
        .where(eq(apikeys.id, key.id));
      expect((await knock(doorOf(), { 'x-api-key': key.key })).status).toBe(401);
      const other = await makeKey(temp.db, auth);
      const revoke = `mutation { revokeApiKey(id: "${other.id}") }`;
      expect((await send(revoke, bearer(person.token))).body.data.revokeApiKey).toBe(other.id);
      expect((await knock(doorOf(), { 'x-api-key': other.key })).status).toBe(401);
    });

    it('refuses two credentials that differ', async () => {
      const answer = await knock(doorOf(), { Authorization: bearer(person.token), 'x-api-key': key.key });
      expect(answer.status).toBe(400);
    });

    it('refuses a page of another site, whatever it sends', async () => {
      const { name } = (await auth.$context).authCookies.sessionToken;
      for (const origin of ['https://evil.example', 'null', 'http://localhost:9999']) {
        const answer = await knock(doorOf(), {
          Origin: origin,
          Authorization: bearer(person.token),
          Cookie: `${name}=${person.token}`,
        });
        expect(answer.status).toBe(403);
        expect(answer.headers['access-control-allow-origin']).toBeUndefined();
      }
    });
  });

  it('opens the routes for files to a session until it ends', async () => {
    const asPerson = { Authorization: bearer(person.token) };
    expect((await request(app).get(A_ROUTE).set(asPerson)).status).toBe(200);
    await temp.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(sessions.id, person.sessionId));
    expect((await request(app).get(A_ROUTE).set(asPerson)).status).toBe(401);
    expect((await send('{ skills { id } }', bearer(person.token))).code).toBe(ErrorCode.Unauthenticated);
  });

  it('opens /mcp to no session: agents carry keys', async () => {
    expect((await knock({ method: 'post', url: '/mcp' }, { Authorization: bearer(person.token) })).status).toBe(401);
  });

  it('opens /mcp and the bin’s own routes to a bridge, and nothing else', async () => {
    const asBridge = { Authorization: bearer(BRIDGE) };
    expect((await knock({ method: 'post', url: '/mcp' }, asBridge)).status).toBe(200);
    expect((await request(app).get('/local/skills').set(asBridge)).status).toBe(200);
    expect((await request(app).get('/local/skills')).status).toBe(401);
    expect((await request(app).get('/local/token').set(asBridge)).status).toBe(404);
    expect((await request(app).get(A_ROUTE).set(asBridge)).status).toBe(401);
    expect((await send('{ skills { id } }', bearer(BRIDGE))).code).toBe(ErrorCode.Unauthenticated);
  });

  it('answers /graphql with the status and the header clients go by', async () => {
    const anonymous = await send('{ skills { id } }');
    expect([anonymous.status, anonymous.code]).toEqual([401, ErrorCode.Unauthenticated]);
    expect(anonymous.headers['www-authenticate']).toBe('Bearer realm="mcp-skills"');
    const dead = await send('{ skills { id } }', bearer(`${KEY_PREFIX}dead`));
    expect(dead.headers['www-authenticate']).toContain('invalid_token');
    expect((await send('{ authConfig { isLocal } }')).status).toBe(200);
  });

  it('lets a key do what agents need, and not touch keys, sessions, sign-in or settings', async () => {
    const asKey = bearer(key.key);
    const made = 'mutation { createSkill(input: { name: "by-key", body: "b" }) { name } }';
    expect((await send(made, asKey)).body.data.createSkill.name).toBe('by-key');
    const refused = [
      '{ apiKeys { id } }',
      '{ mySessions { id } }',
      '{ me { id } }',
      '{ ssoSetup { canPair } }',
      'mutation { createApiKey(name: "successor") { key } }',
      `mutation { revokeApiKey(id: "${key.id}") }`,
      'mutation { signOut }',
      'mutation { endOtherSessions }',
      `mutation { endSession(id: "${person.sessionId}") }`,
      'mutation { signInLocally { token } }',
      'mutation { verifySignIn(token: "x") { token } }',
      'mutation { pairSso(setupUrl: "https://example.com") { canPair } }',
      'mutation { unpairSso(id: "oidc") { canPair } }',
      'mutation { updateSettings(input: { lanAdvertise: true }) { id } }',
    ];
    for (const query of refused) {
      expect([query, (await send(query, asKey)).code]).toEqual([query, ErrorCode.Forbidden]);
    }
    const change = 'mutation { updateSettings(input: { lanAdvertise: true }) { lanAdvertise } }';
    const changed = await send(change, bearer(person.token));
    expect(changed.body.data.updateSettings).toEqual({ lanAdvertise: true });
  });

  it('keeps one person from another’s sessions', async () => {
    const other = await signInPerson(auth);
    const theirs = `mutation { endSession(id: "${other.sessionId}") }`;
    expect((await send(theirs, bearer(person.token))).code).toBe(ErrorCode.NotFound);
    const { body } = await send('{ mySessions { id isCurrent } }', bearer(person.token));
    expect(body.data.mySessions).toEqual([{ id: person.sessionId, isCurrent: true }]);
  });

  it('shows a key once and keeps only its hash', async () => {
    const { body } = await send(
      'mutation { createApiKey(name: "agent", expiresInDays: 7) { key apiKey { name start expiresAt lastUsedAt } } }',
      bearer(person.token),
    );
    const { key: made, apiKey } = body.data.createApiKey;
    expect(made).toMatch(new RegExp(`^${KEY_PREFIX}[A-Za-z]{64}$`));
    expect(apiKey).toMatchObject({ name: 'agent', start: made.slice(0, 6), lastUsedAt: null });
    expect(new Date(apiKey.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(JSON.stringify(await temp.db.select().from(apikeys))).not.toContain(made);
    for (const input of ['name: " "', 'name: "x", expiresInDays: 0', 'name: "x", expiresInDays: 3650']) {
      const refused = await send(`mutation { createApiKey(${input}) { key } }`, bearer(person.token));
      expect(refused.code).toBe(ErrorCode.BadUserInput);
    }
  });

  it('ends a subscription with the session or key that opened it', async () => {
    temp.store.startAnnouncing();
    const base = await listen();
    const follow = (authorization: string) =>
      fetch(`${base}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: authorization },
        body: JSON.stringify({ query: 'subscription { stateChanged { skills } }' }),
      });
    const listeners = () => temp.store.listenerCount('change');
    const anonymous = await follow('');
    expect([anonymous.status, listeners()]).toEqual([401, 0]);

    const bySession = await follow(bearer(person.token));
    await vi.waitFor(() => expect(listeners()).toBe(1));
    const signedOut = bySession.text();
    expect((await send('mutation { signOut }', bearer(person.token))).body.data.signOut).toBe(true);
    await signedOut;
    expect(listeners()).toBe(0);

    const another = await signInPerson(auth);
    const byKey = await follow(bearer(key.key));
    await vi.waitFor(() => expect(listeners()).toBe(1));
    await send(`mutation { revokeApiKey(id: "${key.id}") }`, bearer(another.token));
    await byKey.text();

    // An expiry is found by looking, as is another server's revocation.
    const expiring = await follow(bearer(another.token));
    await vi.waitFor(() => expect(listeners()).toBe(1));
    await temp.db.update(sessions).set({ expiresAt: new Date() }).where(eq(sessions.id, another.sessionId));
    await expiring.text();
    expect(listeners()).toBe(0);
  });

  it('cuts an agent off when its key is revoked, its session and its stream with it', async () => {
    await temp.store.updateSettings({ httpLiveUpdates: true });
    const base = await listen();
    const connect = async (credential: string) => {
      const requestInit = { headers: { Authorization: bearer(credential) } };
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit });
      const client = new Client({ name: 'agent', version: '1.0.0' });
      await client.connect(transport);
      return { client, transport };
    };
    const { client, transport } = await connect(key.key);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    expect(doors.sessionIds()).toHaveLength(1);

    // Another key has no use for its session's id.
    const other = await makeKey(temp.db, auth);
    const stolen = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: MCP_ACCEPT,
        Authorization: bearer(other.key),
        'Mcp-Session-Id': transport.sessionId ?? '',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(stolen.status).toBe(404);

    await send(`mutation { revokeApiKey(id: "${key.id}") }`, bearer(person.token));
    await vi.waitFor(() => expect(doors.sessionIds()).toEqual([]));
    await expect(client.listTools()).rejects.toThrow(/API key/);
    await client.close().catch(() => {});
  });

  it('keeps /healthz and discovery public', async () => {
    for (const url of ['/healthz', '/.well-known/ai-catalog.json', '/mcp/server-card']) {
      expect([url, (await request(app).get(url)).status]).toEqual([url, 200]);
    }
  });

  describe('server/discover', () => {
    const discover = {
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MODERN_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 't', version: '1' },
        },
      },
    };
    const headers = { Accept: MCP_ACCEPT, 'MCP-Protocol-Version': MODERN_VERSION, 'Mcp-Method': 'server/discover' };

    it('answers a modern one without a key, on /mcp and a workspace, with what the server declares', async () => {
      for (const url of ['/mcp', '/mcp/w/examples']) {
        const answer = await request(app).post(url).set(headers).send(discover);
        expect([url, answer.status]).toEqual([url, 200]);
        expect(answer.body.result.supportedVersions).toContain(MODERN_VERSION);
        expect(answer.body.result.capabilities).toMatchObject({ tools: {}, resources: {} });
        expect(answer.body.result._meta[SERVER_INFO_META_KEY]).toMatchObject({
          name: expect.stringMatching(/^mcp-skills\//),
        });
      }
    });

    it('tells a modern client without a key that the lists announce their changes while live updates are on', async () => {
      await temp.store.updateSettings({ httpLiveUpdates: true });
      const answer = await request(app).post('/mcp').set(headers).send(discover);
      expect(answer.status).toBe(200);
      expect(answer.body.result.capabilities.resources).toEqual({ listChanged: true });
      expect(answer.body.result.capabilities.prompts).toEqual({ listChanged: true });
      expect(doors.sessionIds()).toEqual([]);
    });

    it('refuses anything else without a key: another method, a batch, a GET, a 2025-era discover', async () => {
      const listTools = { ...discover, method: 'tools/list' };
      const refused = [
        request(app)
          .post('/mcp')
          .set({ ...headers, 'Mcp-Method': 'tools/list' })
          .send(listTools),
        request(app).post('/mcp').set(headers).send([discover]),
        request(app).post('/mcp').set(headers).send([discover, listTools]),
        request(app).get('/mcp').set({ Accept: 'text/event-stream' }),
        request(app)
          .post('/mcp')
          .set({ Accept: MCP_ACCEPT })
          .send({ jsonrpc: '2.0', id: 1, method: 'server/discover' }),
        request(app)
          .post('/mcp')
          .set({ Accept: MCP_ACCEPT, 'MCP-Protocol-Version': LEGACY_PROTOCOL_VERSIONS[0] })
          .send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} }),
      ];
      for (const [index, answer] of (await Promise.all(refused)).entries()) {
        expect([index, answer.status]).toEqual([index, 401]);
      }
    });

    it('answers a bare 404 for a workspace that is not there or is off, naming none', async () => {
      await temp.store.createWorkspace({ name: 'Off', slug: 'off', enabled: false, skills: [] });
      for (const slug of ['nope', 'off']) {
        const answer = await request(app).post(`/mcp/w/${slug}`).set(headers).send(discover);
        expect([slug, answer.status, answer.body]).toEqual([slug, 404, { error: `Unknown workspace "${slug}"` }]);
      }
    });

    it('tells someone with a key which workspaces are served', async () => {
      await temp.store.createWorkspace({ name: 'Off', slug: 'off', enabled: false, skills: [] });
      const keyed = { ...headers, Authorization: bearer(key.key) };
      const unknown = await request(app).post('/mcp/w/nope').set(keyed).send(discover);
      expect([unknown.status, unknown.body]).toEqual([
        404,
        { error: 'Unknown workspace "nope": the workspaces served are examples' },
      ]);
      const off = await request(app).post('/mcp/w/off').set(keyed).send(discover);
      expect(off.body).toEqual({ error: 'Workspace "off" is disabled: enable it to serve its endpoint' });
    });
  });

  it.each(BOTH_ERAS)('serves an agent with a key on the %s era', async (_era, connectEra) => {
    const base = await listen();
    for (const url of [`${base}/mcp`, `${base}/mcp/w/examples`]) {
      const client = await connectEra(
        { fetch: (sent) => fetch(sent) },
        { url, headers: { Authorization: bearer(key.key) } },
      );
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_skills');
      await client.close();
    }
  });

  it('answers a page of its own, at the address people open it', async () => {
    for (const [origin, host] of [
      [TEST_APP_URL, 'localhost:4321'],
      // Behind a proxy that names the server otherwise.
      [TEST_APP_URL, 'skills:3000'],
      ['http://192.168.1.10:3000', '192.168.1.10:3000'],
      ['http://nas.local:3000', 'nas.local:3000'],
    ] as const) {
      const answer = await request(app)
        .get(A_ROUTE)
        .set({ Host: host, Origin: origin, Authorization: bearer(person.token) });
      expect([origin, answer.status]).toEqual([origin, 200]);
    }
    // A name that was pointed here from outside.
    const rebound = { Host: 'evil.example:4321', Origin: 'http://evil.example:4321' };
    expect((await request(app).post('/graphql').set(rebound).send({ query: '{ ssoSetup { canPair } }' })).status).toBe(
      403,
    );
  });

  it.each([
    'evil.example',
    'evil.example:4321',
    '192.168.1.10:4321',
    'localhost.evil.example',
    '127.0.0.1.nip.io',
    'user@localhost',
    'localhost.',
  ])('answers nobody who reaches a local server as "%s"', async (host) => {
    start(Access.Loopback);
    for (const url of ['/', '/healthz', A_ROUTE, '/mcp']) {
      expect([url, (await request(app).get(url).set('Host', host)).status]).toEqual([url, 403]);
    }
    const signIn = await request(app)
      .post('/graphql')
      .set('Host', host)
      .send({ query: 'mutation { signInLocally { token } }' });
    expect(signIn.status).toBe(403);
  });

  it.each([
    ['another site', { Origin: 'https://evil.example' }],
    ['another port of this computer', { Origin: 'http://localhost:9999' }],
    ['a sandboxed page', { Origin: 'null' }],
    ['a proxy', { 'X-Forwarded-For': '203.0.113.9' }],
    ['a standard proxy', { Forwarded: 'for=203.0.113.9' }],
  ])('answers a local server’s own page, and not %s', async (_who, headers) => {
    start(Access.Loopback);
    const query = 'mutation { signInLocally { token } }';
    const ask = (more: Record<string, string>) =>
      request(app)
        .post('/graphql')
        .set({ Host: 'localhost:4321', ...more })
        .send({ query });
    expect((await ask(headers)).status).toBe(403);
    expect((await knock({ method: 'post', url: '/mcp' }, { Host: '127.0.0.1:4321', ...headers })).status).toBe(403);
    for (const host of ['localhost:4321', '127.0.0.1:4321', '[::1]:4321']) {
      const own = await ask({ Host: host, Origin: `http://${host}` });
      expect([host, own.body.data?.signInLocally.token]).toEqual([host, expect.any(String)]);
    }
    expect((await knock({ method: 'post', url: '/mcp' }, { Host: '127.0.0.1:4321' })).status).toBe(200);
  });

  it('opens /mcp on a trusted network, and to no name from outside', async () => {
    start(Access.TrustedNetwork);
    expect((await knock({ method: 'post', url: '/mcp' }, { Host: 'nas.local:4321' })).status).toBe(200);
    // As before: a client still configured with a token is let in too.
    const configured = { Host: '192.168.1.10:4321', Authorization: bearer('an-old-token') };
    expect((await knock({ method: 'post', url: '/mcp' }, configured)).status).toBe(200);
    expect((await knock({ method: 'post', url: '/mcp' }, { Host: 'evil.example' })).status).toBe(403);
  });
});
