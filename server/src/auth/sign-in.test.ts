import path from 'node:path';
import { inspect } from 'node:util';
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { REDIRECT_DEFAULTS, SIGN_IN_DEFAULTS } from '../core/defaults.ts';
import { accounts } from '../db/tables/accounts.ts';
import { sessions } from '../db/tables/sessions.ts';
import { ssoProviders } from '../db/tables/sso-providers.ts';
import { users } from '../db/tables/users.ts';
import { startTestProvider, type TestProvider } from '../test/oidc-provider.ts';
import { bearer, makeKey, signInDeps, signInPerson, TEST_APP_URL } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import { Access } from './access.ts';
import { claimFirstAdmin } from './admin.ts';
import type { AuthOptions } from './better-auth.ts';
import { forgetLocalAdmin, LOCAL_ADMIN_EMAIL } from './local-admin.ts';

/** A GraphQL answer, shaped by the query each test sends. */
// biome-ignore lint/suspicious/noExplicitAny: each test reads the fields its own query asked for
type AnyData = any;

const PAIR =
  'mutation($url: String!) { pairSso(setupUrl: $url) { canPair setupEndsAt providers { id name source issuer redirectUri } } }';
const VERIFY = 'mutation($token: String!) { verifySignIn(token: $token) { token userId } }';
const MINUTE_MS = 60_000;

describe('signing in', () => {
  const temp = useTempStore();
  let provider: TestProvider;
  let app: ReturnType<typeof createApp>;
  let auth: ReturnType<typeof signInDeps>['auth'];
  let logged: string[];

  /** Builds the app. */
  function start(access: Access = Access.Guarded, options: Partial<AuthOptions> = {}): void {
    const deps = signInDeps(temp.db, access, options);
    auth = deps.auth;
    app = createApp({ db: temp.db, store: temp.store, port: 4321, appDistDir: path.join(temp.dir, 'none'), ...deps });
  }

  /** Sends an operation, with a credential when one is given. */
  async function send(query: string, variables: object = {}, token?: string): Promise<AnyData> {
    const sent = request(app).post('/graphql');
    const { body } = await (token === undefined ? sent : sent.set('Authorization', bearer(token))).send({
      query,
      variables,
    });
    return body;
  }

  /** Follows a sign-in button through the provider and back, as a browser would. */
  async function throughProvider(id: string): Promise<URL> {
    const started = await request(app).get(`/api/auth/oidc-pairing/sign-in/${id}`);
    const approved = await fetch(String(started.headers.location), { redirect: 'manual' });
    const callback = new URL(approved.headers.get('location') ?? '');
    const cookies = [started.headers['set-cookie'] ?? []].flat();
    for (const cookie of cookies) {
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
    }
    const back = await request(app)
      .get(`${callback.pathname}${callback.search}`)
      .set('Cookie', cookies.map((cookie) => String(cookie).split(';')[0]).join('; '));
    // The session never rides in a cookie.
    const set = [back.headers['set-cookie'] ?? []].flat().filter((cookie) => /session_token=[^;]/.test(String(cookie)));
    expect(set).toEqual([]);
    return new URL(String(back.headers.location));
  }

  /** Signs in through a provider. */
  async function signIn(id: string): Promise<{ token: string; userId: string }> {
    const landed = await throughProvider(id);
    expect(`${landed.origin}${landed.pathname}`).toBe(`${TEST_APP_URL}/auth/sso`);
    const body = await send(VERIFY, { token: landed.searchParams.get('token') });
    expect(body.errors).toBeUndefined();
    return body.data.verifySignIn;
  }

  beforeEach(async () => {
    logged = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        logged.push(args.map((arg) => inspect(arg, { depth: null })).join(' '));
      });
    }
    provider = await startTestProvider();
    start();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await provider.close();
  });

  it('pairs a provider on a new server, signs its first person in as the admin, and the next as a user', async () => {
    const before = await send('{ authConfig { isLocal providers { id } } ssoSetup { canPair setupEndsAt } }');
    expect(before.data).toMatchObject({ authConfig: { isLocal: false, providers: [] }, ssoSetup: { canPair: true } });
    expect(before.data.ssoSetup.setupEndsAt).toEqual(expect.any(String));
    const paired = (await send(PAIR, { url: provider.setupUrl })).data.pairSso;
    expect(paired.providers).toEqual([
      {
        id: 'test',
        name: 'Test',
        source: 'PAIRED',
        issuer: provider.issuer,
        redirectUri: `${TEST_APP_URL}/api/auth/sso/callback/test`,
      },
    ]);

    const first = await signIn('test');
    expect((await send('{ me { email name role } }', {}, first.token)).data.me).toEqual({
      email: 'ada@example.com',
      name: 'Ada',
      role: 'ADMIN',
    });
    provider.user = { sub: '2', email: 'bob@example.com', email_verified: true };
    const second = await signIn('test');
    expect((await send('{ me { email role } }', {}, second.token)).data.me).toEqual({
      email: 'bob@example.com',
      role: 'USER',
    });

    // Once there is an account, only the admin may change how people sign in.
    for (const token of [undefined, second.token]) {
      const refused = await send(PAIR, { url: provider.setupUrl }, token);
      expect(refused.errors[0].extensions.code).toBe(ErrorCode.Forbidden);
      const setup = (await send('{ ssoSetup { canPair setupEndsAt providers { issuer } } }', {}, token)).data.ssoSetup;
      expect(setup).toEqual({ canPair: false, setupEndsAt: null, providers: [{ issuer: null }] });
    }
    const unpair = 'mutation { unpairSso(id: "test") { providers { id } } }';
    expect((await send(unpair, {}, second.token)).errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    expect((await send(unpair, {}, first.token)).data.unpairSso.providers).toEqual([]);
    expect(provider.clients.size).toBe(0);
    // Their sessions stay.
    expect((await send('{ me { role } }', {}, second.token)).data.me.role).toBe('USER');
  });

  it('spends the one-time token once, and a bad one never signs anyone out', async () => {
    await send(PAIR, { url: provider.setupUrl });
    const landed = await throughProvider('test');
    const token = landed.searchParams.get('token');
    expect((await send(VERIFY, { token })).data.verifySignIn.token).toEqual(expect.any(String));
    for (const spent of [token, 'made-up']) {
      expect((await send(VERIFY, { token: spent })).errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    }
  });

  it('refuses a callback nobody started, and one another browser started', async () => {
    await send(PAIR, { url: provider.setupUrl });
    const forged = await request(app).get('/api/auth/sso/callback/test?code=made-up&state=made-up');
    expect(forged.headers.location).toMatch(new RegExp(`^${TEST_APP_URL}/login\\?error=`));
    const started = await request(app).get('/api/auth/oidc-pairing/sign-in/test');
    const approved = await fetch(String(started.headers.location), { redirect: 'manual' });
    const callback = new URL(approved.headers.get('location') ?? '');
    // With no state cookie.
    const other = await request(app).get(`${callback.pathname}${callback.search}`);
    expect(String(other.headers.location)).toContain('/login?error=');
    expect(await temp.db.select().from(sessions)).toEqual([]);
  });

  it('keeps no token the provider sends, and logs no secret, whatever fails', async () => {
    await send(PAIR, { url: provider.setupUrl });
    const { token } = await signIn('test');
    const [account] = await temp.db.select().from(accounts);
    expect(account).toMatchObject({ accessToken: null, refreshToken: null, idToken: null });
    const created = await send('mutation { createApiKey(name: "agent") { key } }', {}, token);
    const { key } = created.data.createApiKey;

    // Every write of signing in, refused by a database that quotes the row.
    for (const table of ['sessions', 'accounts', 'verifications', 'apikeys', 'sso_providers', 'users']) {
      await temp.db.execute(sql.raw(`alter table ${table} add constraint ck_refused_${table} check (false) not valid`));
    }
    try {
      await throughProvider('test').catch(() => {});
      await send(PAIR, { url: provider.setupUrl }, token);
      await send('mutation { createApiKey(name: "other") { key } }', {}, token);
      await send('mutation { signInLocally { token } }');
      await request(app).post('/mcp').set('Authorization', bearer(key)).send({});
      await request(app).get('/api/status').set('Authorization', bearer(token));
    } finally {
      for (const table of ['sessions', 'accounts', 'verifications', 'apikeys', 'sso_providers', 'users']) {
        await temp.db.execute(sql.raw(`alter table ${table} drop constraint ck_refused_${table}`));
      }
    }
    const output = logged.join('\n');
    expect(output).toContain('ck_refused_');
    const [stored] = await temp.db.select().from(ssoProviders);
    const secrets = [token, key, ...provider.issued, stored?.registrationAccessToken ?? ''];
    expect(secrets.filter((secret) => secret !== '' && output.includes(secret))).toEqual([]);
  });

  it('logs no secret when the database does not answer about one', async () => {
    const { token } = await signInPerson(auth);
    const { key } = await makeKey(temp.db, auth);
    const tables = ['sessions', 'apikeys', 'users', 'verifications', 'sso_providers', 'settings'];
    for (const table of tables) {
      await temp.db.execute(sql.raw(`alter table ${table} rename to ${table}_gone`));
    }
    const answers: string[] = [];
    try {
      for (const credential of [token, key]) {
        for (const sent of [
          request(app).get('/api/status'),
          request(app).get('/api/transfer'),
          request(app).post('/mcp').send({}),
          request(app).post('/graphql').send({ query: '{ me { id } apiKeys { id } mySessions { id } }' }),
          request(app).post('/graphql').send({ query: 'mutation { signOut }' }),
          request(app)
            .post('/graphql')
            .send({ query: VERIFY, variables: { token: credential } }),
          request(app)
            .post('/graphql')
            .send({ query: PAIR, variables: { url: provider.setupUrl } }),
          request(app).post('/graphql').send({ query: 'mutation { createApiKey(name: "x") { key } }' }),
          request(app).get('/api/auth/oidc-pairing/sign-in/test'),
          request(app).get(`/api/auth/sso/callback/test?code=${credential}&state=${credential}`),
        ]) {
          const answer = await sent.set('Authorization', bearer(credential));
          answers.push(`${answer.text} ${String(answer.headers.location ?? '')}`);
        }
      }
    } finally {
      for (const table of tables) {
        await temp.db.execute(sql.raw(`alter table ${table}_gone rename to ${table}`));
      }
    }
    const output = logged.join('\n');
    expect(output).toContain('A database query failed');
    for (const secret of [token, key, ...provider.issued]) {
      expect(output).not.toContain(secret);
      expect(answers.join('\n')).not.toContain(secret);
    }
  });

  it('answers no secret over GraphQL, in an error or in data', async () => {
    await send(PAIR, { url: provider.setupUrl });
    const { token } = await signIn('test');
    const asked = [
      await send('{ apiKeys { id name start } mySessions { id userAgent isCurrent } me { id } }', {}, token),
      await send('{ ssoSetup { providers { id name source issuer redirectUri } } }', {}, token),
      await send(PAIR, { url: `${provider.setupUrl}x` }, token),
      await send(PAIR, { url: 'not a url' }, token),
      await send('{ sessions { token } }', {}, token),
      await send('{ users { id } }', {}, token),
    ];
    const answers = JSON.stringify(asked);
    expect([token, ...provider.issued].filter((secret) => answers.includes(secret))).toEqual([]);
    expect(asked.slice(4).every((body) => body.errors?.length > 0)).toBe(true);
  });

  it('lets nobody without an account pair once the window has closed', async () => {
    start(Access.Guarded, { startedAt: new Date(Date.now() - (SIGN_IN_DEFAULTS.setupWindowMinutes + 1) * MINUTE_MS) });
    const refused = await send(PAIR, { url: provider.setupUrl });
    expect(refused.errors[0]).toMatchObject({
      message: expect.stringContaining('Restart the server'),
      extensions: { code: ErrorCode.Forbidden },
    });
    expect(provider.clients.size).toBe(0);
  });

  it('keeps the environment’s provider in step, and lets nobody unpair it', async () => {
    const pinned = {
      issuer: provider.issuer,
      clientId: 'env-client',
      clientSecret: 'env-secret',
      clientAuth: 'client_secret_basic' as const,
      name: 'Home',
    };
    provider.clients.set('env-client', {
      secret: 'env-secret',
      redirectUris: [`${TEST_APP_URL}/api/auth/sso/callback/oidc`],
    });
    start(Access.Guarded, { pinned });
    const { token } = await signIn('oidc');
    expect((await send('{ authConfig { providers { name signInUrl } } }')).data.authConfig.providers).toEqual([
      { name: 'Home', signInUrl: `${TEST_APP_URL}/api/auth/oidc-pairing/sign-in/oidc` },
    ]);
    const refused = await send('mutation { unpairSso(id: "oidc") { canPair } }', {}, token);
    expect(refused.errors[0].extensions).toMatchObject({ code: ErrorCode.Forbidden, reason: 'SET_BY_ENVIRONMENT' });
    start(Access.Guarded, { pinned: null });
    expect((await send('{ authConfig { providers { id } } }')).data.authConfig.providers).toEqual([]);
    expect((await send('{ me { role } }', {}, token)).data.me.role).toBe('ADMIN');
  });

  it('makes one admin of two first people at once', async () => {
    const { internalAdapter } = await auth.$context;
    const made = await Promise.all(
      ['a@example.com', 'b@example.com'].map((email) =>
        internalAdapter.createUser({ email, name: '', emailVerified: true }, { method: 'test' }),
      ),
    );
    await Promise.all(made.map((user) => claimFirstAdmin(temp.db, user.id)));
    expect(await temp.db.select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1);
  });

  it.each([Access.TrustedNetwork, Access.Loopback])(
    'signs whoever opens it in as the local admin: %s',
    async (access) => {
      start(access);
      const signIns = await Promise.all([1, 2].map(() => send('mutation { signInLocally { token userId } }')));
      const tokens = signIns.map((body) => body.data.signInLocally.token);
      expect(new Set(tokens).size).toBe(2);
      for (const token of tokens) {
        expect((await send('{ me { email role } }', {}, token)).data.me).toEqual({
          email: LOCAL_ADMIN_EMAIL,
          role: 'ADMIN',
        });
      }
      expect((await send('{ authConfig { isLocal } }')).data.authConfig.isLocal).toBe(true);
      expect((await request(app).post('/mcp').send({})).status).not.toBe(401);
      // Only there: the rest needs the session.
      expect((await request(app).get('/api/status')).status).toBe(401);
      expect((await send('{ skills { id } }')).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    },
  );

  it('makes the first person the admin though the network signed in a local one', async () => {
    start(Access.TrustedNetwork);
    await send('mutation { signInLocally { token } }');
    const roles = [];
    for (const person of [await signInPerson(auth), await signInPerson(auth)]) {
      roles.push((await send('{ me { role } }', {}, person.token)).data.me.role);
    }
    expect(roles).toEqual(['ADMIN', 'USER']);
  });

  it('ends the local admin once the network is no longer trusted, and keeps people and keys', async () => {
    start(Access.TrustedNetwork);
    const local = (await send('mutation { signInLocally { token } }')).data.signInLocally;
    const person = await signInPerson(auth);
    const made = await send('mutation { createApiKey(name: "an agent") { key } }', {}, local.token);
    await forgetLocalAdmin(temp.db);
    start(Access.Guarded);
    expect((await send('{ me { role } }', {}, local.token)).errors[0].extensions.code).toBe(ErrorCode.Unauthenticated);
    expect((await send('{ me { role } }', {}, person.token)).data.me.role).toBe('ADMIN');
    expect((await send('{ skills { id } }', {}, made.data.createApiKey.key)).errors).toBeUndefined();
  });

  it('signs nobody in by where they are on a server that is not trusted', async () => {
    const refused = await send('mutation { signInLocally { token } }');
    expect(refused.errors[0].extensions.code).toBe(ErrorCode.Forbidden);
    expect(await temp.db.select().from(users)).toEqual([]);
  });

  it('pairs nothing on a server only this computer reaches', async () => {
    start(Access.Loopback, { isPairable: false });
    const { token } = (await send('mutation { signInLocally { token } }')).data.signInLocally;
    const refused = await send(PAIR, { url: provider.setupUrl }, token);
    expect(refused.errors[0].extensions.code).toBe(ErrorCode.Forbidden);
  });

  it.each([
    ['verifySignIn', VERIFY, { token: 'x' }],
    ['pairSso', PAIR, { url: 'https://example.com#setup=x' }],
    ['signInLocally', 'mutation { signInLocally { userId } }', {}],
  ])('counts attempts of %s', async (_name, query, variables) => {
    start(Access.TrustedNetwork);
    await signInPerson(auth);
    const codes: (string | undefined)[] = [];
    for (let attempt = 0; attempt <= SIGN_IN_DEFAULTS.maxAttempts; attempt += 1) {
      codes.push((await send(query, variables)).errors?.[0].extensions.code);
    }
    expect(codes.at(-1)).toBe(ErrorCode.TooManyRequests);
    expect(codes.slice(0, -1)).not.toContain(ErrorCode.TooManyRequests);
  });

  it('sends a client that starts sign-ins too fast back to the sign-in page', async () => {
    await send(PAIR, { url: provider.setupUrl });
    const { maxAttempts } = REDIRECT_DEFAULTS;
    const landings = [];
    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const answer = await request(app).get('/api/auth/sso/callback/test?code=x&state=x');
      landings.push(String(answer.headers.location));
    }
    expect(landings.at(-1)).toBe(`${TEST_APP_URL}/login?error=too_many_requests`);
    expect(landings.at(-2)).not.toContain('too_many_requests');
  });

  it('listens to a proxy about who a client is only when told to', async () => {
    expect(app.get('trust proxy')).toBe(false);
    const { db, store } = temp;
    const proxied = createApp({ db, store, port: 1, appDistDir: temp.dir, trustProxy: 1, ...signInDeps(db) });
    for (let client = 0; client <= SIGN_IN_DEFAULTS.maxAttempts; client += 1) {
      const answer = await request(proxied)
        .post('/graphql')
        .set('X-Forwarded-For', `192.0.2.${client}`)
        .send({ query: VERIFY, variables: { token: 'x' } });
      expect(answer.body.errors[0].extensions.code).toBe(ErrorCode.BadUserInput);
    }
  });
});
