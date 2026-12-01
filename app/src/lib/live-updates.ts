// Following the server's changes over Server-Sent Events, so what is on screen need not be polled for.
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { print } from 'graphql';
import { useEffect, useSyncExternalStore } from 'react';
import { StateChangedDocument, type StateChangedSubscription } from '@/__generated__/graphql';
import { LIVE_UPDATE_DEFAULTS, type LiveUpdateSettings } from './defaults';
import { authorizedFetch, GRAPHQL_PATH, type GraphQLAnswer, refusalError, toRequestError } from './graphql-client';
import { queryKeys } from './query-keys';
import { SessionState, useSessionState } from './session';

/** Which parts of the server's state changed. */
export type StateChange = StateChangedSubscription['stateChanged'];

/** The media type of a stream of events. */
const EVENT_STREAM = 'text/event-stream';

/** What ends an event in a stream. */
const EVENT_END = /\r?\n\r?\n/;

/** What each line of an event's data starts with. */
const DATA_PREFIX = /^data: ?/;

let isLive = false;
const listeners = new Set<() => void>();

/**
 * Says whether the server's changes are being followed, and tells the queries that poll while they are not.
 *
 * @param next - Whether they are.
 */
function setLive(next: boolean): void {
  if (next === isLive) {
    return;
  }
  isLive = next;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Subscribes to whether the server's changes are being followed.
 *
 * @param listener - Called on every change.
 * @returns A function that ends the subscription.
 */
function subscribeLive(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Subscribes a component to whether the server's changes are being followed.
 *
 * @returns True while they are, so nothing need poll for them.
 */
export function useIsLive(): boolean {
  return useSyncExternalStore(subscribeLive, () => isLive);
}

/**
 * Reads what an event carries.
 *
 * @param event - The event's lines.
 * @returns The change, or null for a ping or the stream's own events.
 */
function parseEvent(event: string): StateChange | null {
  const data = event
    .split(/\r?\n/)
    .filter((line) => DATA_PREFIX.test(line))
    .map((line) => line.replace(DATA_PREFIX, ''))
    .join('\n');
  if (data === '') {
    return null;
  }
  const answer: GraphQLAnswer & { data?: StateChangedSubscription | null } = JSON.parse(data);
  const [refusal] = answer.errors ?? [];
  if (refusal !== undefined) {
    throw refusalError(refusal);
  }
  return answer.data?.stateChanged ?? null;
}

/** What following the changes reports. */
export interface ChangeHandlers {
  /** Called once the stream is open, the first time and after each reconnect: anything may have changed before it. */
  onOpen: () => void;
  /** Called with each change. */
  onChange: (change: StateChange) => void;
  /** Called when the stream is lost; it is opened again by itself. */
  onLost: () => void;
}

/**
 * Reads one stream until it ends.
 *
 * @param handlers - What to report.
 * @param signal - Ends it.
 * @param silenceMs - How long it may say nothing.
 *
 * @remarks
 * With `fetch`, as an `EventSource` cannot send the token in a header, and a URL is no place for one. The stream counts
 * as open once something has arrived, so a proxy that holds it back leaves the polling on.
 */
async function readStream(handlers: ChangeHandlers, signal: AbortSignal, silenceMs: number): Promise<void> {
  const silence = new AbortController();
  let timer = setTimeout(() => silence.abort(), silenceMs);
  const body = { query: print(StateChangedDocument) };
  try {
    const response = await authorizedFetch(GRAPHQL_PATH, {
      method: 'POST',
      accept: EVENT_STREAM,
      body,
      signal: AbortSignal.any([signal, silence.signal]),
    });
    const isStream = response.ok && response.headers.get('content-type')?.startsWith(EVENT_STREAM) === true;
    if (isStream === false || response.body === null) {
      throw await toRequestError(response);
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let isOpen = false;
    for await (const chunk of readChunks(response.body)) {
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), silenceMs);
      if (isOpen === false) {
        isOpen = true;
        handlers.onOpen();
      }
      buffer += decoder.decode(chunk, { stream: true });
      const events = buffer.split(EVENT_END);
      buffer = events.pop() ?? '';
      for (const change of events.map(parseEvent)) {
        if (change !== null) {
          handlers.onChange(change);
        }
      }
    }
  } finally {
    clearTimeout(timer);
    silence.abort();
  }
}

/**
 * Reads a stream's chunks. Not every browser iterates one by itself.
 *
 * @param stream - The stream.
 * @returns Its chunks.
 */
async function* readChunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  for (let next = await reader.read(); next.done === false; next = await reader.read()) {
    yield next.value;
  }
}

/**
 * Follows the server's changes, reconnecting whenever the stream is lost.
 *
 * @param handlers - What to report.
 * @param [overrides] - Settings to change.
 * @returns A function that stops.
 */
export function followChanges(handlers: ChangeHandlers, overrides: Partial<LiveUpdateSettings> = {}): () => void {
  const { firstRetryMs, maxRetryMs, retryBackoffFactor, silenceMs } = { ...LIVE_UPDATE_DEFAULTS, ...overrides };
  const stopped = new AbortController();
  let retry: ReturnType<typeof setTimeout>;
  let waitMs = firstRetryMs;
  const onOpen = (): void => {
    waitMs = firstRetryMs;
    handlers.onOpen();
  };
  const follow = async (): Promise<void> => {
    // However it ended, it is lost: a server that stops ends it without an error. A 401 has asked to sign in.
    await readStream({ ...handlers, onOpen }, stopped.signal, silenceMs).catch(() => {});
    if (stopped.signal.aborted) {
      return;
    }
    handlers.onLost();
    retry = setTimeout(() => void follow(), waitMs);
    waitMs = Math.min(waitMs * retryBackoffFactor, maxRetryMs);
  };
  void follow();
  return () => {
    stopped.abort();
    clearTimeout(retry);
  };
}

/**
 * Has the queries a change is about fetched again.
 *
 * @param queryClient - The query client holding the cache.
 * @param change - What changed.
 */
export function refreshChanged(queryClient: QueryClient, change: StateChange): void {
  const refresh = (queryKey: readonly string[]) => void queryClient.invalidateQueries({ queryKey });
  if (change.skills) {
    refresh(queryKeys.skills);
  } else if (change.usage) {
    refresh(queryKeys.skillList);
  }
  // A skill's name is in the workspaces that list it.
  if (change.workspaces || change.skills) {
    refresh(queryKeys.workspaces);
    refresh(queryKeys.status);
  }
  if (change.settings) {
    refresh(queryKeys.settings);
  }
}

/**
 * Keeps what is on screen in step with the server: follows its changes while the page is in view and someone is signed
 * in.
 *
 * @remarks
 * A page in the background lets go of its stream. A browser opens only six connections to one server, so a few tabs
 * would otherwise leave none for requests.
 */
export function useLiveUpdates(): void {
  const queryClient = useQueryClient();
  const isSignedIn = useSessionState() === SessionState.In;

  useEffect(() => {
    if (isSignedIn === false) {
      return;
    }
    let stop: (() => void) | undefined;
    const pause = (): void => {
      stop?.();
      stop = undefined;
      setLive(false);
    };
    const start = (): void => {
      stop ??= followChanges({
        onOpen: () => {
          setLive(true);
          void queryClient.invalidateQueries();
        },
        onChange: (change) => refreshChanged(queryClient, change),
        onLost: () => setLive(false),
      });
    };
    const onVisibility = (): void => (document.hidden ? pause() : start());
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      pause();
    };
  }, [queryClient, isSignedIn]);
}
