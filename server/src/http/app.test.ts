import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_VERSION } from '../core/version.ts';
import { signInDeps } from '../test/sign-in.ts';
import { useTempStore } from '../test/temp-store.ts';
import { createApp } from './app.ts';
import { checkHealth } from './health.ts';

describe('the HTTP app', () => {
  const temp = useTempStore();
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    // As an npx or nvm install has it.
    const appDistDir = path.join(temp.dir, '.npm', '_npx', 'app');
    await mkdir(path.join(appDistDir, 'assets'), { recursive: true });
    await writeFile(path.join(appDistDir, 'index.html'), '<title>the web UI</title>');
    await writeFile(path.join(appDistDir, 'assets', 'app.js'), 'run()');
    app = createApp({ db: temp.db, store: temp.store, port: 1, appDistDir, ...signInDeps(temp.db) });
  });

  it.each(['/', '/settings', '/skills/review', '/mcpx'])('serves the web UI at %s, under a dot-folder', async (url) => {
    const page = await request(app).get(url);
    expect([page.status, page.text]).toEqual([200, '<title>the web UI</title>']);
  });

  it('lets no page frame it', async () => {
    for (const url of ['/', '/api/nothing', '/healthz']) {
      expect((await request(app).get(url)).headers['content-security-policy']).toBe("frame-ancestors 'none'");
    }
  });

  it('serves its assets', async () => {
    expect((await request(app).get('/assets/app.js')).text).toBe('run()');
  });

  it.each([
    '/graphql',
    '/graphql/x',
    '/local/token',
    '/local/skills',
    '/.well-known/oauth-protected-resource',
    '/healthz/x',
    '/api',
    '/api/nothing',
    '/API/nothing',
    '/api/skills/getting-started',
    '/mcp/x/y',
  ])('never answers %s with the web UI', async (url) => {
    const answer = await request(app).get(url);
    expect(answer.text).not.toContain('the web UI');
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.headers['content-type']).toContain('application/json');
  });

  it('says it is healthy to anyone, and not when the database does not answer', async () => {
    const healthy = await request(app).get('/healthz');
    expect([healthy.status, healthy.body]).toEqual([200, { ok: true, version: SERVER_VERSION }]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gone = { execute: () => Promise.reject(new Error('connection refused at db.internal')) };
    const broken = createApp({
      db: Object.assign(Object.create(temp.db), gone),
      store: temp.store,
      port: 1,
      ...signInDeps(temp.db),
    });
    const answer = await request(broken).get('/healthz');
    expect([answer.status, answer.body]).toEqual([503, { ok: false, version: SERVER_VERSION }]);
    const silent = { execute: () => new Promise(() => {}) } as unknown as Parameters<typeof checkHealth>[0];
    expect((await checkHealth(silent, 10)).ok).toBe(false);
    logged.mockRestore();
  });
});
