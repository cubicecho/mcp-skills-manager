import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const SRC = import.meta.dirname;
/** It starts a real process. */
const PROCESS_TEST_TIMEOUT_MS = 30_000;

/** What a server may sign with. */
const SECRET = '0123456789abcdef0123456789abcdef';
/** A whole provider. */
const OIDC = { OIDC_ISSUER: 'https://id.example.com', OIDC_CLIENT_ID: 'id', OIDC_CLIENT_SECRET: 'client-secret' };

describe('the deployed server', { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  it.each(['', 'file:./data/pg', 'mysql://db/skills'])('refuses to start with DATABASE_URL "%s"', async (url) => {
    const started = run(process.execPath, [path.join(SRC, 'index.ts')], { env: { ...process.env, DATABASE_URL: url } });
    await expect(started).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('DATABASE_URL must be a postgres:// URL'),
    });
  });

  it.each([
    ['BETTER_AUTH_SECRET is not set', {}],
    ['BETTER_AUTH_SECRET is a published example', { BETTER_AUTH_SECRET: 'change-me-to-a-long-random-string' }],
    ['BETTER_AUTH_SECRET is shorter than 32 characters', { BETTER_AUTH_SECRET: 'too-short-a-secret' }],
    ['BETTER_AUTH_SECRET repeats a few characters', { BETTER_AUTH_SECRET: 'ab'.repeat(32) }],
    ['APP_URL must be an http(s) address', { APP_URL: 'skills.example.com' }],
    ['APP_URL must be an http(s) address', { APP_URL: 'https://example.com/skills' }],
    ['go together', { OIDC_ISSUER: 'https://id.example.com' }],
    ['OIDC_CLIENT_AUTH must be one of', { ...OIDC, OIDC_CLIENT_AUTH: 'none' }],
    ['SECURE_LOCAL_NET lets anyone in', { SECURE_LOCAL_NET: 'true', APP_URL: 'https://skills.example.com' }],
    ['TRUST_PROXY=true would let any client', { TRUST_PROXY: 'true' }],
  ])('refuses to start, saying why: %s', async (reason, given: Record<string, string>) => {
    const needsSecret = reason.startsWith('BETTER_AUTH_SECRET') === false;
    const env = {
      PATH: process.env.PATH,
      DATABASE_URL: 'postgres://nobody:pw@127.0.0.1:9/none',
      ...(needsSecret ? { BETTER_AUTH_SECRET: SECRET } : {}),
      ...given,
    };
    const started = run(process.execPath, [path.join(SRC, 'index.ts')], { env });
    const failure = await started.catch((error: { code: number; stderr: string }) => error);
    expect(failure).toMatchObject({ code: 1, stderr: expect.stringContaining(reason) });
    const quoted = [SECRET, given.BETTER_AUTH_SECRET, given.OIDC_CLIENT_SECRET].filter(
      (secret) => secret !== undefined && failure.stderr.includes(secret),
    );
    expect(quoted).toEqual([]);
  });

  it('starts an open server with no secret, making one for the run', async () => {
    const env = {
      PATH: process.env.PATH,
      DATABASE_URL: 'postgres://nobody:pw@127.0.0.1:9/none',
      DB_CONNECT_TIMEOUT_MS: '1',
      SECURE_LOCAL_NET: 'true',
      APP_URL: 'http://localhost:3000',
    };
    const started = run(process.execPath, [path.join(SRC, 'index.ts')], { env });
    // It cannot reach that Postgres, but it must get past the sign-in checks first: no complaint of a missing secret.
    const failure = await started.catch((error: { code: number; stderr: string }) => error);
    expect(failure).toMatchObject({ code: 1, stderr: expect.stringContaining('Could not reach') });
    expect(failure.stderr).not.toContain('BETTER_AUTH_SECRET');
  });

  it('loads PGlite only for a local run: the bin, the tests and DATABASE_URL=local', async () => {
    const files = (await readdir(SRC, { recursive: true })).filter((file) => file.endsWith('.ts'));
    const sources = files.filter((file) => /\.test\.ts$|^test\//.test(file) === false);
    const importers: string[] = [];
    for (const file of sources) {
      if (/['"](@electric-sql|.*\/pglite\.ts)/.test(await readFile(path.join(SRC, file), 'utf8'))) {
        importers.push(file);
      }
    }
    expect(importers.sort()).toEqual(['cli.ts', 'db/pglite.ts', 'index.ts']);
  });
});
