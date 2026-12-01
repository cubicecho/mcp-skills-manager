import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { defaultStateDir, readState, statePaths } from '@cubicecho/mcp-daemon';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ResourceListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The bin as an MCP client config runs it: no command is stdio, bridged to a daemon the first session starts.

const run = promisify(execFile);
const CLI = path.join(import.meta.dirname, 'cli.ts');
/** How long a pushed notification may take: the store's watcher debounces, then the daemon pushes over SSE. */
const NOTIFICATION_TIMEOUT_MS = 10_000;
/** Each test starts real processes: a bridge per session and a daemon. */
const PROCESS_TEST_TIMEOUT_MS = 30_000;

let dataDir: string;
let stateHome: string;
let env: Record<string, string>;

/**
 * Connects an MCP client to the bin's stdio mode.
 *
 * @param [args] - Flags after --data-dir.
 * @returns The connected client.
 */
async function stdioClient(args: string[] = []): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, '--data-dir', dataDir, ...args],
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

/**
 * Lists the skills a client is served.
 *
 * @param client - A connected client.
 * @returns The skill resource URIs.
 */
async function skillUris(client: Client): Promise<string[]> {
  return (await client.listResources()).resources.map((resource) => resource.uri);
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-cli-'));
  stateHome = await mkdtemp(path.join(tmpdir(), 'mcp-skills-state-'));
  env = {
    ...(process.env as Record<string, string>),
    XDG_STATE_HOME: stateHome,
    SECURE_LOCAL_NET: '',
    MCP_SKILLS_TOKEN: '',
  };
});

afterEach(async () => {
  await run(process.execPath, [CLI, 'daemon', 'stop', '--data-dir', dataDir], { env });
  await rm(dataDir, { recursive: true, force: true });
  await rm(stateHome, { recursive: true, force: true });
});

describe('the mcp-skills bin', { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  it('serves every stdio session from one daemon, with live updates', async () => {
    const [first, second] = await Promise.all([stdioClient(), stdioClient()]);
    expect(await skillUris(first)).toContain('skill://getting-started');
    expect(await skillUris(second)).toContain('skill://getting-started');

    const state = await readState(statePaths(defaultStateDir('mcp-skills-manager', dataDir, env)));
    expect(state?.mode).toBe('daemon');
    // The daemon serves live sessions whatever httpLiveUpdates says, as the in-process stdio server did.
    expect(first.getServerCapabilities()?.resources).toEqual({ listChanged: true, subscribe: true });

    const changed = new Promise<void>((resolve) => {
      second.setNotificationHandler(ResourceListChangedNotificationSchema, () => resolve());
    });
    // Another client's change: the daemon announces it to every session.
    await first.callTool({ name: 'create_skill', arguments: { name: 'added-later', description: 'd', body: 'b' } });
    await expect(
      Promise.race([
        changed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('no list_changed')), NOTIFICATION_TIMEOUT_MS)),
      ]),
    ).resolves.toBeUndefined();
    expect(await skillUris(second)).toContain('skill://added-later');

    await Promise.all([first.close(), second.close()]);
  });

  it.each([['help'], ['--help'], ['export', '-h']])(
    'says how it is used for %s, and starts nothing',
    async (...args) => {
      const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env });
      // stdout is the MCP channel.
      expect(stdout).toBe('');
      for (const said of [
        'serve',
        'daemon start',
        'export <dir>',
        'import <dir>',
        '--data-dir',
        '--workspace',
        '--key',
      ]) {
        expect(stderr).toContain(said);
      }
      expect(await readState(statePaths(defaultStateDir('mcp-skills-manager', dataDir, env)))).toBeNull();
    },
  );

  it('keeps a session going when the daemon crashes', async () => {
    const client = await stdioClient();
    const paths = statePaths(defaultStateDir('mcp-skills-manager', dataDir, env));
    const crashed = await readState(paths);
    expect(crashed).not.toBeNull();
    const { pid } = crashed ?? { pid: Number.NaN };
    process.kill(pid, 'SIGKILL');

    expect(await skillUris(client)).toContain('skill://getting-started');
    expect((await readState(paths))?.pid).not.toBe(pid);
    await client.close();
  });

  it('signs in whoever opens its web app on this computer, and no page', async () => {
    // An agent may start it in a project whose environment is about something else.
    Object.assign(env, {
      MCP_SKILLS_TOKEN: 'from-the-environment',
      BETTER_AUTH_SECRET: 'the-projects-own-secret',
      APP_URL: 'https://project.example',
      OIDC_ISSUER: 'https://id.example',
      TRUST_PROXY: '1',
    });
    const client = await stdioClient();
    const paths = statePaths(defaultStateDir('mcp-skills-manager', dataDir, env));
    const { url } = (await readState(paths)) ?? { url: '' };
    const ask = (query: string, headers: Record<string, string> = {}) =>
      fetch(`${url}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ query }),
      });
    const signIn = 'mutation { signInLocally { token } }';
    const { data } = await (await ask(signIn, { Origin: url })).json();
    const signedIn = { Authorization: `Bearer ${data.signInLocally.token}` };
    expect((await (await ask('{ me { role } }', signedIn)).json()).data.me.role).toBe('ADMIN');
    expect((await ask(signIn, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await fetch(`${url}/local/token`)).status).toBe(404);

    const secret = path.join(dataDir, 'session-secret');
    expect((await stat(secret)).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(dataDir, 'pg'))).mode & 0o777).toBe(0o700);
    const log = await readFile(paths.log, 'utf8');
    expect(log).toContain('MCP_SKILLS_TOKEN is ignored');
    const secrets = ['from-the-environment', data.signInLocally.token, (await readFile(secret, 'utf8')).trim()];
    expect(secrets.filter((value) => log.includes(value))).toEqual([]);

    // The session outlives the daemon.
    await run(process.execPath, [CLI, 'daemon', 'stop', '--data-dir', dataDir], { env });
    await run(process.execPath, [CLI, 'daemon', 'start', '--data-dir', dataDir], { env });
    const { url: next } = (await readState(paths)) ?? { url: '' };
    const still = await fetch(`${next}/api/transfer`, { headers: signedIn });
    expect(still.status).toBe(200);
    await client.close();
  });

  it('listens on this computer alone, and elsewhere lets nobody in unasked', async () => {
    const serve = async (...args: string[]) => {
      const child = execFile(process.execPath, [CLI, 'serve', '--port', '0', '--data-dir', dataDir, ...args], { env });
      let log = '';
      child.stderr?.on('data', (chunk) => {
        log += String(chunk);
      });
      await vi.waitFor(() => expect(log).toContain('serve running'), { timeout: PROCESS_TEST_TIMEOUT_MS });
      const paths = statePaths(defaultStateDir('mcp-skills-manager', dataDir, env));
      const { url } = (await readState(paths)) ?? { url: '' };
      const stop = async () => {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exited;
      };
      return { log: () => log, port: new URL(url).port, stop };
    };
    const local = await serve();
    expect(local.log()).toContain('only this computer reaches this server');
    expect((await fetch(`http://127.0.0.1:${local.port}/healthz`)).status).toBe(200);
    const others = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
    const lan = others.find((address) => address.family === 'IPv4' && address.internal === false)?.address;
    if (lan !== undefined) {
      await expect(fetch(`http://${lan}:${local.port}/healthz`)).rejects.toThrow('fetch failed');
    }
    await local.stop();

    const open = await serve('--host', '0.0.0.0');
    expect(open.log()).toContain('nobody can sign in yet');
    const signIn = await fetch(`http://127.0.0.1:${open.port}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'mutation { signInLocally { token } }' }),
    });
    expect((await signIn.json()).errors[0].extensions.code).toBe('FORBIDDEN');
    expect((await fetch(`http://127.0.0.1:${open.port}/mcp`, { method: 'POST' })).status).toBe(401);
    await open.stop();
  });

  it('exports nothing past an older version that has the data dir open, and says to stop it', async () => {
    // The cleanup stops whatever the state file names.
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    const older = createServer((_req, res) => res.writeHead(500).end());
    await new Promise<void>((resolve) => older.listen(0, '127.0.0.1', resolve));
    try {
      const address = older.address();
      const port = typeof address === 'object' ? address?.port : undefined;
      const paths = statePaths(defaultStateDir('mcp-skills-manager', dataDir, env));
      await mkdir(paths.dir, { recursive: true });
      const state = { pid: sleeper.pid, url: `http://127.0.0.1:${port}`, token: 't', startedAt: '' };
      await writeFile(paths.state, JSON.stringify({ ...state, version: '4.0.0', mode: 'daemon' }));
      const refused = run(process.execPath, [CLI, 'export', path.join(dataDir, 'out'), '--data-dir', dataDir], { env });
      await expect(refused).rejects.toThrow(`version 4.0.0 (pid ${sleeper.pid}) has ${dataDir} open`);
      expect(await readdir(dataDir)).toEqual([]);
    } finally {
      older.close();
      sleeper.kill();
    }
  });

  it('serves a workspace with --workspace', async () => {
    const client = await stdioClient(['--workspace', 'examples']);
    expect(await skillUris(client)).toContain('skill://getting-started');
    await client.close();
  });
});
