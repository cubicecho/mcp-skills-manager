import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MODERN_PROTOCOL_VERSION } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { VersionNegotiationMode } from '@modelcontextprotocol/client';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialWatch } from '../auth/credential-watch.ts';
import type { ConfigStore } from '../config/store.ts';
import type { DB } from '../db/database.ts';
import { useTempStore } from '../test/temp-store.ts';
import { createMcpRouter } from './routes.ts';
import { McpSessionManager } from './session-manager.ts';

/**
 * Boots the MCP router on a real (ephemeral-port) HTTP server so we can drive it
 * with the SDK's Streamable-HTTP client — the only way to exercise the stateful
 * session + SSE push path end to end. Auth is left off (bare express).
 */
async function boot(
  db: DB,
  store: ConfigStore,
  sessions?: McpSessionManager,
): Promise<{ url: URL; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use('/mcp', createMcpRouter({ store, sessions, watch: new CredentialWatch(db) }));
  const httpServer: HttpServer = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    close: () =>
      new Promise<void>((resolve) => {
        // Force-destroy any lingering SSE sockets so close() can't hang on them.
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      }),
  };
}

/** Poll a predicate until true (or throw after ~1s) — for observing async server-side teardown. */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor timed out');
}

/**
 * Connect an SDK client over Streamable HTTP and return it plus its transport (for sessionId).
 *
 * @param url - The endpoint.
 * @param mode - How the client picks a protocol revision: `legacy` initializes as a 2025 client, `auto` probes with
 * `server/discover` first.
 * @returns The connected client and its transport.
 */
async function connect(
  url: URL,
  mode: VersionNegotiationMode = 'legacy',
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(url);
  const client = new Client({ name: 'test-client', version: '0.0.0' }, { versionNegotiation: { mode } });
  await client.connect(transport);
  return { client, transport };
}

describe('MCP HTTP router', () => {
  // The store seeds a getting-started skill.
  const temp = useTempStore();
  let server: { url: URL; close: () => Promise<void> };

  // Registered after the store's own hook, so it runs first: the server closes before its store.
  afterEach(async () => {
    await server?.close();
    vi.restoreAllMocks();
  });

  describe.each(BOTH_ERAS)('%s era', (_era, connectEra) => {
    it('serves every skill with no live-update capabilities, whatever the client speaks', async () => {
      server = await boot(temp.db, temp.store);
      const client = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
      expect(client.getServerVersion()?.name).toBe('mcp-skills/all');
      expect(client.getServerCapabilities()?.resources).toEqual({});
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_skills');
      expect((await client.listResources()).resources.length).toBeGreaterThan(0);
      await client.close();
    });

    it('tells a client to search here first in loader mode unless turned off, and nothing in per-skill mode', async () => {
      server = await boot(temp.db, temp.store);
      const perSkill = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
      expect(perSkill.getInstructions()).toBeUndefined();
      await perSkill.close();

      await temp.store.updateSettings({ skillToolMode: 'loader' });
      const loader = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
      const instructions = loader.getInstructions();
      expect(instructions).toContain('`search_skills`');
      expect(instructions).toContain('`load_skill`');
      await loader.close();

      // A skill more changes nothing in them, so a client's cached system prompt survives it.
      await temp.store.createSkill({ name: 'another', description: 'd', body: 'b' });
      const again = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
      expect(again.getInstructions()).toBe(instructions);
      await again.close();

      await temp.store.updateSettings({ loaderInstructions: false });
      const silent = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
      expect(silent.getInstructions()).toBeUndefined();
      await silent.close();
    });
  });

  describe('a failed request', () => {
    it('is logged without the values of the query that failed', async () => {
      const secret = 'THE-SKILL-BODY';
      vi.spyOn(temp.store, 'isLoaderInstructionsOn').mockImplementation(() => {
        throw new DrizzleQueryError('insert into skills (body) values ($1)', [secret], new Error('disk full'));
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      server = await boot(temp.db, temp.store);

      const res = await fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
        }),
      });
      await res.text();

      const logged = warn.mock.calls.map((args) => args.map(String).join(' '));
      expect(logged.join('\n')).not.toContain(secret);
      expect(logged.some((line) => line.startsWith('MCP request failed: A database query failed'))).toBe(true);
    });
  });

  describe('stateless (default)', () => {
    it('serves without a session id and advertises no live-update capabilities', async () => {
      server = await boot(temp.db, temp.store);
      const { client, transport } = await connect(server.url);
      // Stateless: the server never mints an Mcp-Session-Id.
      expect(transport.sessionId).toBeUndefined();
      expect(client.getServerCapabilities()?.resources).toEqual({});
      // Skills are still fully served — this is only about push, not content.
      expect((await client.listResources()).resources.length).toBeGreaterThan(0);
      await client.close();
    });
  });

  describe('modern clients', () => {
    it('discovers the server and serves it per request, whatever the live setting says', async () => {
      await temp.store.updateSettings({ httpLiveUpdates: true });
      const sessions = new McpSessionManager();
      server = await boot(temp.db, temp.store, sessions);
      const { client } = await connect(server.url, 'auto');
      expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
      expect(client.getServerVersion()?.name).toBe('mcp-skills/all');
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_skills');
      const read = await client.readResource({ uri: 'skill://getting-started' });
      expect(read.contents).toHaveLength(1);
      expect(sessions.size).toBe(0);
      await client.close();
    });
  });

  describe('workspace endpoints (/w/:slug)', () => {
    /**
     * Builds the URL of a workspace's endpoint on the booted server.
     * @param slug - The workspace slug.
     * @returns The endpoint URL.
     */
    const workspaceUrl = (slug: string) => new URL(`${server.url.href}/w/${slug}`);

    it('serves an enabled workspace its member skills only', async () => {
      await temp.store.createSkill({ name: 'outside', description: 'd', body: 'b' });
      server = await boot(temp.db, temp.store);
      const { client } = await connect(workspaceUrl('examples'));
      const served = (await client.listResources()).resources.map((resource) => resource.uri);
      expect(served).toContain('skill://getting-started');
      expect(served).not.toContain('skill://outside');
      await client.close();
    });

    it('answers a bare 404 for an unknown workspace and for a disabled one to someone with no identity', async () => {
      await temp.store.createWorkspace({ name: 'Off', slug: 'off', enabled: false, skills: [] });
      server = await boot(temp.db, temp.store);
      const answers = { nope: 'Unknown workspace "nope"', off: 'Unknown workspace "off"' };
      for (const [slug, error] of Object.entries(answers)) {
        const res = await fetch(workspaceUrl(slug), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error });
      }
    });
  });

  describe('stateful (httpLiveUpdates)', () => {
    beforeEach(async () => {
      await temp.store.updateSettings({ httpLiveUpdates: true });
    });

    it('mints a session id and advertises listChanged + subscribe', async () => {
      server = await boot(temp.db, temp.store);
      const { client, transport } = await connect(server.url);
      expect(transport.sessionId).toBeDefined();
      expect(client.getServerCapabilities()?.resources).toMatchObject({ listChanged: true, subscribe: true });
      await client.close();
    });

    it('pushes list_changed + resources/updated over SSE when the temp.store changes', async () => {
      server = await boot(temp.db, temp.store);
      const { client } = await connect(server.url);

      let listChanged = 0;
      const updated: string[] = [];
      client.setNotificationHandler('notifications/resources/list_changed', async () => {
        listChanged += 1;
      });
      client.setNotificationHandler('notifications/resources/updated', async (n) => {
        updated.push(n.params.uri);
      });

      const first = (await client.listResources()).resources[0];
      if (!first) {
        throw new Error('expected at least one resource');
      }
      await client.subscribeResource({ uri: first.uri });

      // Simulate the watcher firing after an on-disk edit.
      temp.store.emit('change', temp.store.snapshot());
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(listChanged).toBe(1);
      expect(updated).toEqual([first.uri]);
      await client.close();
    });

    it('reclaims the session (and its temp.store listener) when the client disconnects', async () => {
      server = await boot(temp.db, temp.store);
      expect(temp.store.listenerCount('change')).toBe(0);

      const { client } = await connect(server.url);
      // A live session holds exactly one `change` listener (for its SSE push).
      expect(temp.store.listenerCount('change')).toBe(1);

      // Prove the standalone SSE stream is actually up before we drop it: a pushed
      // notification can only arrive over that stream. The SDK opens it fire-and-
      // forget after `initialized`, so it is NOT guaranteed live the instant
      // connect() resolves — waiting on a real push makes the teardown deterministic.
      let pushed = false;
      client.setNotificationHandler('notifications/resources/list_changed', async () => {
        pushed = true;
      });
      // Nudge repeatedly until a push actually lands: an emit before the SSE stream
      // is live is simply dropped, so retrying makes the "stream is up" wait robust.
      await waitFor(() => {
        temp.store.emit('change', temp.store.snapshot());
        return pushed;
      });

      // client.close() aborts that SSE stream WITHOUT sending a DELETE. The server
      // sees the stream close and reclaims the session — no leaked temp.store listener.
      await client.close();
      await waitFor(() => temp.store.listenerCount('change') === 0);
    });

    it('closes every live session, and its temp.store listener, when the manager it was given is closed', async () => {
      const sessions = new McpSessionManager();
      server = await boot(temp.db, temp.store, sessions);
      await connect(server.url);
      await connect(server.url);
      expect(sessions.size).toBe(2);

      await sessions.closeAll();
      expect(sessions.size).toBe(0);
      await waitFor(() => temp.store.listenerCount('change') === 0);
    });

    it('keeps a session whose client is refused a second stream', async () => {
      const sessions = new McpSessionManager();
      server = await boot(temp.db, temp.store, sessions);
      const { client, transport } = await connect(server.url);
      await waitFor(() => temp.store.listenerCount('change') === 1);

      // Not an event stream, so the transport refuses it and the response closes at once.
      const refused = await fetch(server.url, {
        headers: { accept: 'application/json', 'mcp-session-id': transport.sessionId ?? '' },
      });
      await refused.text();
      expect(refused.status).toBe(406);

      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      expect(sessions.size).toBe(1);
      await client.close();
    });

    it('rejects a request carrying an unknown session id with 404', async () => {
      server = await boot(temp.db, temp.store);
      const res = await fetch(server.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': 'does-not-exist',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(res.status).toBe(404);
    });
  });
});
