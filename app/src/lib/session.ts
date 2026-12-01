// The signed-in person's session: kept in this browser, sent as a bearer token, and never in a URL or a cookie.
import { useSyncExternalStore } from 'react';

/** The localStorage key the session's token is kept under. */
export const SESSION_STORAGE_KEY = 'mcp-skills-session';
/** Where the bearer token of versions before sign-in was kept. */
const OLD_TOKEN_STORAGE_KEY = 'mcp-skills-token';

/** Where this tab stands. */
export const SessionState = {
  /** Nobody is signed in. */
  Out: 'out',
  /** There is a session, which the server has not refused. */
  In: 'in',
  /** There was one, and it has ended. What was open in it may hold unsaved edits. */
  Ended: 'ended',
} as const;
/** One of {@link SessionState}. */
export type SessionState = (typeof SessionState)[keyof typeof SessionState];

/** Called when the state changes. */
type Listener = () => void;

// It opens nothing any more, and is no reason to leave a secret lying around.
window.localStorage.removeItem(OLD_TOKEN_STORAGE_KEY);

let state: SessionState = getToken() === null ? SessionState.Out : SessionState.In;
/** Whether the server has answered in this tab's session: until then there is nothing open to keep. */
let wasAccepted = false;
const listeners = new Set<Listener>();

/**
 * Changes the state, telling the listeners.
 *
 * @param next - The state.
 */
function setState(next: SessionState): void {
  if (next === SessionState.Out) {
    wasAccepted = false;
  }
  if (next === state) {
    return;
  }
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Picks the state of a tab whose session is gone.
 *
 * @returns Ended once something was opened in it, else out.
 */
function goneState(): SessionState {
  return wasAccepted ? SessionState.Ended : SessionState.Out;
}

// Signing in or out in another tab counts for this one: that is how a tab with unsaved edits is signed in again.
window.addEventListener('storage', (event) => {
  if (event.key === SESSION_STORAGE_KEY) {
    setState(event.newValue === null ? goneState() : SessionState.In);
  }
});

/**
 * Reads the session's token.
 *
 * @returns The token, or null when nobody is signed in.
 */
export function getToken(): string | null {
  return window.localStorage.getItem(SESSION_STORAGE_KEY);
}

/**
 * Keeps a session that was just made.
 *
 * @param token - Its token.
 */
export function startSession(token: string): void {
  window.localStorage.setItem(SESSION_STORAGE_KEY, token);
  setState(SessionState.In);
}

/** Forgets the session of someone who signs out, and that anything was open in it. */
export function forgetSession(): void {
  window.localStorage.removeItem(SESSION_STORAGE_KEY);
  setState(SessionState.Out);
}

/** Says the server has answered something only a live session is told. */
export function acceptSession(): void {
  wasAccepted = true;
}

/**
 * Says the server refused a request. Its session has ended, unless another has been started since it was sent.
 *
 * @param token - The token it was sent with.
 */
export function refuseSession(token: string | null): void {
  if (token === getToken()) {
    setState(goneState());
  }
}

/**
 * Reads where this tab stands.
 *
 * @returns The state.
 */
export function getSessionState(): SessionState {
  return state;
}

/**
 * Subscribes to where this tab stands.
 *
 * @param listener - Called on every change.
 * @returns A function that ends the subscription.
 */
function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Subscribes a component to where this tab stands.
 *
 * @returns The state.
 */
export function useSessionState(): SessionState {
  return useSyncExternalStore(subscribe, getSessionState);
}
