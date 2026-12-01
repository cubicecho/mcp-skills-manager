import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followChanges, refreshChanged, type StateChange, useIsLive, useLiveUpdates } from './live-updates';
import { queryKeys } from './query-keys';
import { getSessionState, SessionState, startSession } from './session';

const NONE: StateChange = { skills: false, workspaces: false, settings: false, usage: false };
const FAST = { firstRetryMs: 5, maxRetryMs: 20, silenceMs: 80 };

/** A stream the test writes to. */
interface TestStream {
  write: (text: string) => void;
  end: () => void;
  init: RequestInit & { headers: Record<string, string> };
  path: string;
}
let streams: TestStream[] = [];
/** What the next requests answer instead of a stream. */
let refusals: Response[] = [];

beforeEach(() => {
  streams = [];
  refusals = [];
  startSession('a-very-secret-token');
  vi.stubGlobal('fetch', async (path: string, init: TestStream['init']) => {
    const refusal = refusals.shift();
    if (refusal !== undefined) {
      return refusal;
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
        streams.push({
          write: (text) => controller.enqueue(encoder.encode(text)),
          end: () => controller.close(),
          init,
          path,
        });
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  });
});

afterEach(() => vi.unstubAllGlobals());

/** An event that carries a change. */
const event = (change: Partial<StateChange>) =>
  `event: next\ndata: ${JSON.stringify({ data: { stateChanged: { ...NONE, ...change } } })}\n\n`;

/** Waits for a stream to be opened. */
async function stream(index: number): Promise<TestStream> {
  await waitFor(() => expect(streams.length).toBeGreaterThan(index));
  const opened = streams[index];
  if (opened === undefined) {
    throw new Error('no stream');
  }
  return opened;
}

describe('followChanges', () => {
  const handlers = { onOpen: vi.fn(), onChange: vi.fn(), onLost: vi.fn() };
  let stop = () => {};
  beforeEach(() => {
    for (const handler of Object.values(handlers)) {
      handler.mockReset();
    }
    stop = followChanges(handlers, FAST);
    return () => stop();
  });

  it('sends the token in a header, never in the URL or the body', async () => {
    const { init, path } = await stream(0);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer a-very-secret-token', Accept: 'text/event-stream' });
    expect(`${path} ${init.body}`).not.toContain('secret');
  });

  it('is open once something arrives, and reads changes whole, however they are cut up', async () => {
    const { write } = await stream(0);
    expect(handlers.onOpen).not.toHaveBeenCalled();
    write(':\n\n');
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledTimes(1));
    const text = event({ skills: true });
    write(text.slice(0, 20));
    write(text.slice(20));
    write(`${event({ usage: true })}${event({ settings: true })}`);
    await waitFor(() => expect(handlers.onChange).toHaveBeenCalledTimes(3));
    expect(handlers.onChange.mock.calls.flat()).toEqual([
      { ...NONE, skills: true },
      { ...NONE, usage: true },
      { ...NONE, settings: true },
    ]);
  });

  it('connects again when the stream ends, is refused, or says nothing for too long', async () => {
    refusals = [new Response('', { status: 503 })];
    (await stream(0)).end();
    const second = await stream(1);
    expect(handlers.onLost).toHaveBeenCalledTimes(2);
    second.write(':\n\n');
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledTimes(1));
    // Nothing more is written to it.
    (await stream(2)).write(':\n\n');
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledTimes(2));
  });

  it('lets go of the stream when stopped, and does not come back', async () => {
    const { init } = await stream(0);
    stop();
    expect(init.signal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streams).toHaveLength(1);
    expect(handlers.onLost).not.toHaveBeenCalled();
  });
});

describe('refreshChanged', () => {
  it('refreshes what a change is about, and nothing else', () => {
    const keysOf = (change: Partial<StateChange>) => {
      const queryClient = new QueryClient();
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      refreshChanged(queryClient, { ...NONE, ...change });
      return invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    };
    expect(keysOf({ skills: true, usage: true })).toEqual([queryKeys.skills, queryKeys.workspaces, queryKeys.status]);
    expect(keysOf({ usage: true })).toEqual([queryKeys.skillList]);
    expect(keysOf({ workspaces: true })).toEqual([queryKeys.workspaces, queryKeys.status]);
    expect(keysOf({ settings: true })).toEqual([queryKeys.settings]);
  });
});

describe('useLiveUpdates', () => {
  /** Renders it with the flag queries poll by. */
  function renderLive() {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const useBoth = () => {
      useLiveUpdates();
      return useIsLive();
    };
    return { invalidate, ...renderHook(useBoth, { wrapper }) };
  }

  it('has queries poll until the stream is open, and catches up on what was missed', async () => {
    const { result, invalidate } = renderLive();
    const { write } = await stream(0);
    expect(result.current).toBe(false);
    act(() => write(':\n\n'));
    await waitFor(() => expect(result.current).toBe(true));
    expect(invalidate).toHaveBeenCalledWith();
  });

  it('lets go of the stream while the page is in the background', async () => {
    const { result } = renderLive();
    const { write, init } = await stream(0);
    act(() => write(':\n\n'));
    await waitFor(() => expect(result.current).toBe(true));
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(init.signal?.aborted).toBe(true);
    expect(result.current).toBe(false);
    hidden.mockReturnValue(false);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await stream(1);
    hidden.mockRestore();
  });

  it('asks for the token when refused, and connects once it has one', async () => {
    refusals = [new Response(JSON.stringify({ errors: [{ message: 'no' }] }), { status: 401 })];
    renderLive();
    await waitFor(() => expect(getSessionState()).not.toBe(SessionState.In));
    expect(streams).toHaveLength(0);
    act(() => startSession('another-secret-token'));
    expect((await stream(0)).init.headers.Authorization).toBe('Bearer another-secret-token');
  });
});
