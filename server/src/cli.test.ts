import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { defaultStateDir, readState, statePaths } from '@cubicecho/mcp-daemon';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ResourceListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from './config/store.ts';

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
  env = { ...(process.env as Record<string, string>), XDG_STATE_HOME: stateHome };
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
    // A hand edit to the data dir, as another tool would make it: the daemon's watcher picks it up.
    const editor = new ConfigStore(dataDir);
    await editor.init();
    await editor.createSkill({ name: 'added-later', description: 'd', body: 'b' });
    await editor.close();
    await expect(
      Promise.race([
        changed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('no list_changed')), NOTIFICATION_TIMEOUT_MS)),
      ]),
    ).resolves.toBeUndefined();
    expect(await skillUris(second)).toContain('skill://added-later');

    await Promise.all([first.close(), second.close()]);
  });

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

  it('serves a workspace with --workspace', async () => {
    const client = await stdioClient(['--workspace', 'examples']);
    expect(await skillUris(client)).toContain('skill://getting-started');
    await client.close();
  });
});
