import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Access } from '../auth/access.ts';
import { openLocalDatabase } from '../db/pglite.ts';
import { bearer, TEST_APP_URL, TEST_SECRET } from '../test/sign-in.ts';
import { signInLines, startServer } from './serve.ts';

/** It starts two servers on a database of their own. */
const SERVER_TEST_TIMEOUT_MS = 60_000;

const STATE = {
  access: Access.Guarded,
  appUrl: 'https://skills.example.com',
  secretIsEphemeral: false,
  providers: 1,
  isClaimed: true,
};

describe('what the boot log says about signing in', () => {
  it('warns once of a token that is ignored, without saying it', () => {
    const lines = signInLines(STATE, { MCP_SKILLS_TOKEN: 'the-old-token' });
    expect(lines.filter((line) => line.includes('MCP_SKILLS_TOKEN'))).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('the-old-token');
    expect(signInLines(STATE, { MCP_SKILLS_TOKEN: '' }).join('\n')).not.toContain('MCP_SKILLS_TOKEN');
  });

  it('says what keeps everybody out', () => {
    const lines = signInLines({ ...STATE, providers: 0, isClaimed: false }, {}).join('\n');
    expect(lines).toContain('nobody can sign in yet: pair a provider at https://skills.example.com/login');
    expect(signInLines({ ...STATE, providers: 0 }, {}).join('\n')).not.toContain('pair a provider');
    expect(signInLines(STATE, {}).join('\n')).not.toContain('nobody can');
  });

  it('says where nobody is asked', () => {
    expect(signInLines({ ...STATE, access: Access.TrustedNetwork }, {}).join('\n')).toContain('Private networks only');
    expect(signInLines({ ...STATE, access: Access.Loopback }, {}).join('\n')).toContain('only this computer');
  });

  it('says when the secret was made for this run', () => {
    const lines = signInLines({ ...STATE, access: Access.TrustedNetwork, secretIsEphemeral: true }, {}).join('\n');
    expect(lines).toContain('BETTER_AUTH_SECRET is not set');
    expect(lines).toContain('sign in again after a restart');
    expect(signInLines({ ...STATE, secretIsEphemeral: true }, {}).join('\n')).not.toContain('made for this run');
  });
});

describe('a server whose network is no longer trusted', { timeout: SERVER_TEST_TIMEOUT_MS }, () => {
  /** Starts a server, asks it something, and stops it. */
  async function askServer(dataDir: string, access: Access, query: string, token?: string) {
    const database = await openLocalDatabase(dataDir);
    await database.ensureSchema();
    const signIn = { access, secret: TEST_SECRET, appUrl: () => TEST_APP_URL };
    const server = await startServer({ database, host: '127.0.0.1', port: 0, signIn, log: () => {} });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: bearer(token) } : {}) },
        body: JSON.stringify({ query }),
      });
      return await response.json();
    } finally {
      await server.close();
    }
  }

  it('ends the sessions it gave to whoever was on it', async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-serve-'));
    try {
      const signedIn = await askServer(dataDir, Access.TrustedNetwork, 'mutation { signInLocally { token } }');
      const { token } = signedIn.data.signInLocally;
      const trusted = await askServer(dataDir, Access.TrustedNetwork, '{ me { role } }', token);
      expect(trusted.data.me.role).toBe('ADMIN');
      const guarded = await askServer(dataDir, Access.Guarded, '{ me { role } }', token);
      expect(guarded.errors[0].extensions.code).toBe('UNAUTHENTICATED');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('a server with an export folder', { timeout: SERVER_TEST_TIMEOUT_MS }, () => {
  it('keeps a copy of the skills there, and stops writing it when it closes', async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-serve-'));
    const exportDir = path.join(dataDir, 'export');
    const lines: string[] = [];
    try {
      const database = await openLocalDatabase(dataDir);
      await database.ensureSchema();
      const signIn = { access: Access.TrustedNetwork, secret: TEST_SECRET, appUrl: () => TEST_APP_URL };
      const log = (line: string) => lines.push(line);
      const server = await startServer({ database, host: '127.0.0.1', port: 0, signIn, exportDir, log });
      try {
        // The starter skill the first start seeds.
        await vi.waitFor(async () => expect(await readdir(exportDir)).toContain('.mcp-skills-export.json'));
        expect((await readdir(exportDir)).length).toBeGreaterThan(1);
      } finally {
        await server.close();
      }
      expect(lines).toContain(`[export] keeping a copy of the skills in ${exportDir}`);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
