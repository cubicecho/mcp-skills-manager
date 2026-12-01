import type { ConfigState, ConfigStore } from '../config/store.ts';

/** Which parts of the server's state changed. A client fetches those again. */
export interface StateChange {
  skills: boolean;
  workspaces: boolean;
  settings: boolean;
}

/**
 * Tells whether two lists hold the same objects. The store replaces an object it changes.
 *
 * @param a - One list.
 * @param b - The other.
 * @returns True when they do, in the same order.
 */
function isSameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * Says what changed between two states.
 *
 * @param before - The earlier one.
 * @param after - The later one.
 * @returns What changed.
 */
function compare(before: ConfigState, after: ConfigState): StateChange {
  return {
    skills: isSameList(before.skills, after.skills) === false,
    workspaces: isSameList(before.workspaces, after.workspaces) === false,
    settings: before.settings !== after.settings,
  };
}

/**
 * Follows the store's changes.
 *
 * @param store - The store, announcing.
 * @param [signal] - Ends the stream: a client that has left must not keep its listener.
 * @returns Each change from now on. Changes nobody has read yet are merged into one.
 */
export function watchChanges(store: ConfigStore, signal?: AbortSignal): AsyncGenerator<StateChange, void> {
  let last = store.snapshot();
  let pending: StateChange | null = null;
  let isDone = signal?.aborted === true;
  let wake = (): void => {};
  const onChange = (state: ConfigState): void => {
    const change = compare(last, state);
    last = state;
    pending = {
      skills: change.skills || pending?.skills === true,
      workspaces: change.workspaces || pending?.workspaces === true,
      settings: change.settings || pending?.settings === true,
    };
    wake();
  };
  const stop = (): void => {
    isDone = true;
    store.off('change', onChange);
    signal?.removeEventListener('abort', stop);
    wake();
  };
  // Before the first read, so nothing that happens meanwhile is missed.
  if (isDone === false) {
    store.on('change', onChange);
    signal?.addEventListener('abort', stop);
  }
  const stream: AsyncGenerator<StateChange, void> = {
    next: async () => {
      while (pending === null && isDone === false) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      if (isDone || pending === null) {
        return { done: true, value: undefined };
      }
      const value: StateChange = pending;
      pending = null;
      return { done: false, value };
    },
    return: async () => {
      stop();
      return { done: true, value: undefined };
    },
    throw: async (error) => {
      stop();
      throw error;
    },
    [Symbol.asyncIterator]: () => stream,
    [Symbol.asyncDispose]: async () => stop(),
  };
  return stream;
}
