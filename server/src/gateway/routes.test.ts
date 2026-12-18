import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MODERN_PROTOCOL_VERSION, ProtocolEra } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { VersionNegotiationMode } from '@modelcontextprotocol/client';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialWatch } from '../auth/credential-watch.ts';
import type { ConfigStore } from '../config/store.ts';
import type { LiveSessionSettings } from '../core/defaults.ts';
import type { DB } from '../db/database.ts';
import { useTempStore } from '../test/temp-store.ts';
import { createMcpRouter } from './routes.ts';
import { SkillDoors } from './skill-doors.ts';

/**
 * Boots the MCP router on a real (ephemeral-port) HTTP server so we can drive it
 * with the SDK's Streamable-HTTP client — the only way to exercise the stateful
 * session + SSE push path end to end. Auth is left off (bare express).
 */
async function boot(
  db: DB,
  store: ConfigStore,
  overrides: Partial<LiveSessionSettings> = {},
): Promise<{ url: URL; doors: SkillDoors; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  const watch = new CredentialWatch(db);
  const doors = new SkillDoors(store, watch, overrides);
  app.use('/mcp', createMcpRouter({ store, doors, watch }));
  const httpServer: HttpServer = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    doors,
    close: async () => {
      await doors.close();
      await new Promise<void>((resolve) => {
        // Force-destroy any lingering SSE sockets so close() can't hang on them.
        httpServer.closeAllConnections();
        httpServer.close(() => resolve());
      });
    },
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
  let server: Awaited<ReturnType<typeof boot>>;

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
      expect(temp.store.listenerCount('change')).toBe(0);
      await client.close();
    });
  });

  describe('modern clients', () => {
    it('discovers the server and serves it per request, whatever the live setting says', async () => {
      await temp.store.updateSettings({ httpLiveUpdates: true });
      server = await boot(temp.db, temp.store);
      const { client } = await connect(server.url, 'auto');
      expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
      expect(client.getServerVersion()?.name).toBe('mcp-skills/all');
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('list_skills');
      const read = await client.readResource({ uri: 'skill://getting-started' });
      expect(read.contents).toHaveLength(1);
      expect(server.doors.sessionIds()).toEqual([]);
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
      expect(client.getServerCapabilities()?.resources).toEqual({ listChanged: true, subscribe: true });
      expect(client.getServerCapabilities()?.prompts).toEqual({ listChanged: true });
      await client.close();
    });

    it('pushes resources/updated over SSE for each URI the session subscribed to', async () => {
      server = await boot(temp.db, temp.store);
      const { client } = await connect(server.url);

      const updated: string[] = [];
      client.setNotificationHandler('notifications/resources/updated', async (n) => {
        updated.push(n.params.uri);
      });

      await client.subscribeResource({ uri: 'skill://getting-started' });
      await client.subscribeResource({ uri: 'skill://dropped' });
      await client.unsubscribeResource({ uri: 'skill://dropped' });
      temp.store.emit('change', temp.store.snapshot());

      await waitFor(() => updated.length > 0);
      expect(updated).toEqual(['skill://getting-started']);
      await client.close();
    });

    describe.each(BOTH_ERAS)('%s era', (era, connectEra) => {
      it('tells the client the resource and prompt lists changed when the store does', async () => {
        server = await boot(temp.db, temp.store);
        const client = await connectEra({ fetch: (request) => fetch(request) }, { url: server.url.href });
        expect(client.getServerCapabilities()?.resources?.listChanged).toBe(true);
        expect(client.getServerCapabilities()?.prompts).toEqual({ listChanged: true });

        const changed = new Set<string>();
        client.setNotificationHandler('notifications/resources/list_changed', async () => {
          changed.add('resources');
        });
        client.setNotificationHandler('notifications/prompts/list_changed', async () => {
          changed.add('prompts');
        });
        // A modern client asks for them; a 2025-era one is sent them on its session's GET stream.
        const listening =
          era === ProtocolEra.Modern
            ? await client.listen({ resourcesListChanged: true, promptsListChanged: true })
            : undefined;

        // A notification sent before the 2025 GET stream opens is not seen, so the change is announced until it is.
        await waitFor(() => {
          temp.store.emit('change', temp.store.snapshot());
          return changed.size === 2;
        });
        await listening?.close();
        await client.close();
      });
    });

    it('holds one store listener for every session, and lets go of it when the doors close', async () => {
      server = await boot(temp.db, temp.store);
      expect(temp.store.listenerCount('change')).toBe(0);
      await connect(server.url);
      await connect(server.url);
      expect(temp.store.listenerCount('change')).toBe(1);

      await server.doors.close();
      expect(temp.store.listenerCount('change')).toBe(0);
    });

    it('closes a session when its client ends it', async () => {
      server = await boot(temp.db, temp.store);
      const { client, transport } = await connect(server.url);
      expect(server.doors.sessionIds()).toEqual([transport.sessionId]);

      await transport.terminateSession();
      await waitFor(() => server.doors.sessionIds().length === 0);
      await client.close();
    });

    it('closes a session its client left without ending it, once it has been idle long enough', async () => {
      server = await boot(temp.db, temp.store, { idleTimeoutMs: 50 });
      const { client } = await connect(server.url);
      expect(server.doors.sessionIds()).toHaveLength(1);

      // Aborts the GET stream without a DELETE.
      await client.close();
      await waitFor(() => server.doors.sessionIds().length === 0);
    });

    it('closes every live session when the doors are closed', async () => {
      server = await boot(temp.db, temp.store);
      await connect(server.url);
      await connect(server.url);
      expect(server.doors.sessionIds()).toHaveLength(2);

      await server.doors.close();
      expect(server.doors.sessionIds()).toEqual([]);
    });

    it('keeps a session whose client is refused a second stream', async () => {
      server = await boot(temp.db, temp.store);
      const { client, transport } = await connect(server.url);

      // Not an event stream, so the transport refuses it and the response closes at once.
      const refused = await fetch(server.url, {
        headers: { accept: 'application/json', 'mcp-session-id': transport.sessionId ?? '' },
      });
      await refused.text();
      expect(refused.status).toBe(406);

      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      expect(server.doors.sessionIds()).toHaveLength(1);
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
