import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import type express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createAuthMiddleware, resolveAuth } from './auth.ts';
import { claimAuthToken, readSettings } from './config/records.ts';
import { ConfigStore } from './config/store.ts';
import { settings } from './db/tables/settings.ts';
import { useTestDb } from './test/test-db.ts';

describe('bearer auth', () => {
  const database = useTestDb();
  let dir: string;
  let store: ConfigStore;

  /**
   * Starts a store on the temp data dir and builds the full app on it.
   * @returns The app, ready for supertest.
   */
  async function startApp(): Promise<express.Express> {
    store = new ConfigStore({ db: database.db, dataDir: dir });
    await store.init();
    return createApp({ db: database.db, store, port: 4321, appDistDir: path.join(dir, 'no-app') });
  }

  /**
   * Reads the stored token.
   * @returns The token, or null when none is stored.
   */
  async function storedToken(): Promise<string | null> {
    return (await readSettings(database.db))?.authToken ?? null;
  }

  beforeEach(async () => {
    vi.stubEnv('SECURE_LOCAL_NET', '');
    vi.stubEnv('MCP_SKILLS_TOKEN', undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-auth-'));
  });

  afterEach(async () => {
    await store?.close();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('refuses /api and /mcp without the token and accepts them with it', async () => {
    const app = await startApp();
    const token = store.getSettings().authToken ?? '';
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const missing = await request(app).get('/api/status');
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual({ error: 'Unauthorized' });
    expect((await request(app).get('/api/status').set('Authorization', 'Bearer wrong')).status).toBe(401);
    expect((await request(app).get('/api/status').set('Authorization', `Basic ${token}`)).status).toBe(401);
    expect((await request(app).post('/mcp').send({})).status).toBe(401);

    expect((await request(app).get('/api/status').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/api/status').set('Authorization', `bearer ${token}`)).status).toBe(200);
  });

  it('lets every request through when SECURE_LOCAL_NET is on', async () => {
    vi.stubEnv('SECURE_LOCAL_NET', 'true');
    const app = await startApp();
    expect((await request(app).get('/api/status')).status).toBe(200);
    expect(await storedToken()).toBeNull();
  });

  it('takes the token from MCP_SKILLS_TOKEN over the stored one', async () => {
    await startApp();
    const fromSettings = store.getSettings().authToken ?? '';
    await store.close();

    vi.stubEnv('MCP_SKILLS_TOKEN', 'from-env');
    const app = await startApp();
    expect((await request(app).get('/api/status').set('Authorization', 'Bearer from-env')).status).toBe(200);
    expect((await request(app).get('/api/status').set('Authorization', `Bearer ${fromSettings}`)).status).toBe(401);
  });

  it('generates no token when MCP_SKILLS_TOKEN supplies one', async () => {
    vi.stubEnv('MCP_SKILLS_TOKEN', 'from-env');
    await startApp();
    expect(await storedToken()).toBeNull();
  });

  it('treats an empty MCP_SKILLS_TOKEN as unset', async () => {
    vi.stubEnv('MCP_SKILLS_TOKEN', '');
    const app = await startApp();
    const token = await storedToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await request(app).get('/api/status').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect(resolveAuth(store.getSettings())).toEqual({ enabled: true, token, tokenSource: 'settings' });
  });

  it('names where the token in force comes from', () => {
    const stored = { authEnabled: true, authToken: 'stored' };
    expect(resolveAuth(stored, { MCP_SKILLS_TOKEN: 'env' })).toEqual({
      enabled: true,
      token: 'env',
      tokenSource: 'env',
    });
    expect(resolveAuth(stored, { SECURE_LOCAL_NET: 'yes' }).enabled).toBe(false);
    expect(resolveAuth({ authEnabled: true, authToken: null }, {})).toEqual({
      enabled: true,
      token: null,
      tokenSource: 'none',
    });
  });

  it('generates the token once, keeping it across reloads and restarts', async () => {
    await startApp();
    const first = await storedToken();
    await store.reload();
    expect(await storedToken()).toBe(first);
    await store.close();
    await startApp();
    expect(store.getSettings().authToken).toBe(first);
  });

  it('logs no token, generated or set', async () => {
    const written = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    await startApp();
    const generated = await storedToken();
    await store.close();
    vi.stubEnv('MCP_SKILLS_TOKEN', 'from-env');
    await startApp();
    const output = JSON.stringify(written.flatMap((spy) => spy.mock.calls));
    expect(output).not.toContain(generated);
    expect(output).not.toContain('from-env');
  });

  it('logs no token when saving the settings fails', async () => {
    const app = await startApp();
    const token = (await storedToken()) ?? '';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Postgres refuses the row, quoting it, token and all.
    await database.db.execute(sql`alter table settings add constraint ck_refused check (not lan_advertise)`);
    try {
      const authorization = `Bearer ${token}`;
      const saved = request(app).patch('/api/settings').set('Authorization', authorization);
      expect((await saved.send({ lanAdvertise: true })).status).toBe(500);
      const query = 'mutation { updateSettings(input: { lanAdvertise: true }) { id } }';
      await request(app).post('/graphql').set('Authorization', authorization).send({ query });
    } finally {
      await database.db.execute(sql`alter table settings drop constraint ck_refused`);
    }
    const output = log.mock.calls
      .flat()
      .map((value) => inspect(value, { depth: null }))
      .join('\n');
    expect(output).toContain('ck_refused');
    expect(output).not.toContain(token);
  });

  it('keeps the first token when two servers generate one at once', async () => {
    await startApp();
    await database.db.update(settings).set({ authToken: null });
    const tokens = await Promise.all([claimAuthToken(database.db, 'one'), claimAuthToken(database.db, 'two')]);
    expect(tokens).toEqual(['one', 'one']);
    expect(await storedToken()).toBe('one');
  });

  it('refuses every request when auth is on and there is no token to match', async () => {
    const guard = createAuthMiddleware(() => ({ enabled: true, token: null }));
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const next = vi.fn();
    guard({ headers: { authorization: 'Bearer anything' } } as never, { status } as never, next);
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({ error: 'Auth is enabled but no token is configured' });
    expect(next).not.toHaveBeenCalled();
  });
});
