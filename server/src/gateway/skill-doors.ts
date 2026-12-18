import {
  createMcpHttpHandler,
  currentNodeRequest,
  type HostRequestContext,
  LegacyServing,
  type McpHostHandler,
  type McpServer,
} from '@cubicecho/mcp-host';
import { HttpStatus } from '@mcp-skills/shared';
import type { Request, Response } from 'express';
import type { Credential } from '../auth/caller.ts';
import type { CredentialWatch } from '../auth/credential-watch.ts';
import { identityOf } from '../auth/middleware.ts';
import type { ConfigStore } from '../config/store.ts';
import { LIVE_SESSION_DEFAULTS, type LiveSessionSettings } from '../core/defaults.ts';
import { errorMessage, sendError } from '../core/errors.ts';
import { closeQuietly } from './close-quietly.ts';
import { endpointDeps } from './endpoint.ts';
import { createSkillServer } from './skill-server.ts';

/** Which endpoint a request is for, and whether it is served live. */
export interface ServedEndpoint {
  /** Serve only this workspace's skills; omit for the root aggregate of every global skill. */
  workspaceSlug?: string;
  /** Serve through the live door: 2025-era clients in sessions that are pushed changes. */
  isLive: boolean;
}

/** What the router chose for a request, and who sent it. */
interface RouteChoice extends ServedEndpoint {
  /** The credential the request came with; undefined where /mcp is open. */
  credential: Credential | undefined;
}

/** One open 2025-era session. */
interface LiveSession {
  /** The credential that opened it, and that alone may use it; undefined where /mcp is open. */
  credentialId: string | undefined;
  /** Stops ending the session when its credential no longer holds. */
  unfollow: (() => void) | undefined;
  /** The resource URIs its client subscribed to. */
  subscriptions: Set<string>;
}

/** The route each request was given, for the factory, which is handed only the request. */
const CHOICES = new WeakMap<object, RouteChoice>();

/** The session a request opened, by request, so one whose `initialize` failed is forgotten. */
const OPENED = new WeakMap<object, string>();

/**
 * The two mcp-host doors the skill endpoints are served through, and the 2025-era sessions of the live one.
 *
 * @remarks
 * The stateless door serves both protocol eras per request. The live door serves 2026-07-28 clients the same way and
 * keeps a session (`Mcp-Session-Id`) for each 2025-era client. mcp-host fixes how 2025 clients are served when a door
 * is built, while `settings.httpLiveUpdates` is read on every request, so the router picks a door per request. A
 * session is usable only by the credential that opened it, and closes once that credential no longer holds.
 *
 * Once a live request has come, every change of the store is pushed to the live door's clients: the resource and
 * prompt lists changed, to every session and `subscriptions/listen` stream, and each URI a session subscribed to was
 * updated. A change may touch any skill, so every list and every subscribed URI is announced: the client re-reads.
 */
export class SkillDoors {
  private readonly store: ConfigStore;
  private readonly watch: CredentialWatch;
  private readonly stateless: McpHostHandler;
  private readonly live: McpHostHandler;
  private readonly streamWaitMs: number;
  /** Open sessions of the live door, by id. */
  private readonly sessions = new Map<string, LiveSession>();
  /** Pushes a store change to the live door's clients. */
  private readonly onChange = () => this.announceChange();
  private isListening = false;

  /**
   * Builds both doors.
   *
   * @param store - The store the endpoints serve skills from.
   * @param watch - Ends what a credential opened once it no longer holds.
   * @param overrides - Session settings that differ from {@link LIVE_SESSION_DEFAULTS}.
   */
  constructor(store: ConfigStore, watch: CredentialWatch, overrides: Partial<LiveSessionSettings> = {}) {
    const { idleTimeoutMs, streamWaitMs } = { ...LIVE_SESSION_DEFAULTS, ...overrides };
    this.store = store;
    this.watch = watch;
    this.streamWaitMs = streamWaitMs;
    const factory = (context: HostRequestContext) => this.buildServer(context);
    const onerror = (err: Error) => console.warn(`MCP request failed: ${errorMessage(err)}`);
    this.stateless = createMcpHttpHandler(factory, {}, onerror);
    this.live = createMcpHttpHandler(
      factory,
      { legacy: LegacyServing.Sessions, legacySessions: { idleTimeoutMs } },
      onerror,
    );
    this.live.sessions.onClose((id) => this.forget(id));
  }

  /**
   * Serves one request to an endpoint.
   *
   * @param req - The request, its JSON body already parsed.
   * @param res - The response; answered 404 when it names a session another credential opened, or none.
   * @param endpoint - The endpoint, and whether it is served live.
   * @returns When the response has been written.
   */
  async serve(req: Request, res: Response, endpoint: ServedEndpoint): Promise<void> {
    const credential = identityOf(req)?.credential;
    const header = req.headers['mcp-session-id'];
    const sessionId = typeof header === 'string' ? header : undefined;
    const session = sessionId === undefined ? undefined : this.sessions.get(sessionId);
    // Another credential's session is one there is not: its id is no way in.
    const isRefused = sessionId !== undefined && session?.credentialId !== credential?.id;
    const isUnknown = sessionId !== undefined && session === undefined;
    if (endpoint.isLive && (isUnknown || isRefused)) {
      sendError(res, HttpStatus.NotFound, `Unknown MCP session "${sessionId}"`);
      return;
    }
    if (endpoint.isLive) {
      this.listenToStore();
    }
    CHOICES.set(req, { ...endpoint, credential });
    // A long tool call or an open stream outlives a revocation otherwise.
    const unfollow = credential && this.watch.follow(credential, () => res.destroy());
    res.on('close', () => unfollow?.());
    await (endpoint.isLive ? this.live : this.stateless)(req, res);
    const opened = OPENED.get(req);
    if (opened !== undefined && this.live.sessions.ids().includes(opened) === false) {
      this.forget(opened);
    }
  }

  /**
   * Lists the open 2025-era sessions.
   *
   * @returns Their ids, oldest first.
   */
  sessionIds(): string[] {
    return this.live.sessions.ids();
  }

  /**
   * Ends every exchange and session of both doors; call on shutdown, before closing the store.
   *
   * @returns When they have ended.
   */
  async close(): Promise<void> {
    this.store.off('change', this.onChange);
    this.isListening = false;
    await Promise.all([this.stateless.close(), this.live.close()]);
  }

  /**
   * Builds the skill server for one request, or for one 2025-era session of the live door.
   *
   * @param context - What mcp-host says about the instance: its era, and its session when it opens one.
   * @returns The skill server of the endpoint the router chose.
   * @throws Error when the request was not routed here, which only a bug can cause.
   */
  private buildServer(context: HostRequestContext): McpServer {
    const request = currentNodeRequest();
    const choice = request === undefined ? undefined : CHOICES.get(request);
    if (request === undefined || choice === undefined) {
      throw new Error('No MCP endpoint was chosen for this request');
    }
    const sessionId = context.session?.id;
    const session = sessionId === undefined ? undefined : this.open(sessionId, choice.credential);
    if (sessionId !== undefined) {
      OPENED.set(request, sessionId);
    }
    // Only the live door's servers advertise live updates, so the stateless one never says what it can't honor.
    const { workspaceSlug, isLive } = choice;
    const options = { workspaceSlug, liveUpdates: isLive, subscriptions: session?.subscriptions };
    return createSkillServer(endpointDeps(this.store, options));
  }

  /**
   * Records a session as it opens: who may use it, and that it ends with their credential.
   *
   * @param id - The session id.
   * @param credential - The credential that opened it, if any.
   * @returns The session as recorded.
   */
  private open(id: string, credential: Credential | undefined): LiveSession {
    const close = () => closeQuietly({ close: () => this.live.sessions.close(id) }, 'MCP session');
    const unfollow = credential === undefined ? undefined : this.watch.follow(credential, () => void close());
    const session = { credentialId: credential?.id, unfollow, subscriptions: new Set<string>() };
    this.sessions.set(id, session);
    return session;
  }

  /**
   * Forgets a session that has closed, or that never opened.
   *
   * @param id - The session id.
   */
  private forget(id: string): void {
    this.sessions.get(id)?.unfollow?.();
    this.sessions.delete(id);
  }

  /** Starts pushing the store's changes to the live door's clients, once. */
  private listenToStore(): void {
    if (this.isListening) {
      return;
    }
    this.isListening = true;
    this.store.on('change', this.onChange);
  }

  /** Tells the live door's clients that the store changed. */
  private announceChange(): void {
    this.live.notify.resourcesChanged();
    this.live.notify.promptsChanged();
    for (const [id, { subscriptions }] of this.sessions) {
      if (subscriptions.size > 0) {
        void this.sendUpdates(id, [...subscriptions]);
      }
    }
  }

  /**
   * Tells one session that the resources it subscribed to were updated, once its GET stream is open.
   *
   * @param id - The session id.
   * @param uris - The URIs it subscribed to.
   * @returns When every update was sent or failed; failures are logged, never thrown.
   */
  private async sendUpdates(id: string, uris: string[]): Promise<void> {
    const isStreaming = await this.live.sessions.waitForStream(id, this.streamWaitMs);
    const server = isStreaming ? this.live.sessions.server(id)?.server : undefined;
    if (server === undefined) {
      return;
    }
    const sent = await Promise.allSettled(uris.map((uri) => server.sendResourceUpdated({ uri })));
    for (const result of sent) {
      if (result.status === 'rejected') {
        console.warn(`resources/updated notify failed: ${errorMessage(result.reason)}`);
      }
    }
  }
}
