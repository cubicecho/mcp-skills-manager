// What a sign-in that leaves the page comes back to.

/** The localStorage key of the sign-in under way. */
const SIGN_IN_KEY = 'mcp-skills-sign-in';
/** How long a sign-in may take, in ms. */
const SIGN_IN_TIME_MS = 600_000;
/** A path of this app that is none of the sign-in's own. */
const OUR_PATH = /^\/(?!\/|\\|login|auth\/)/;

/** A sign-in that was started in this browser. */
interface StartedSignIn {
  /** When, in ms since the epoch. */
  at: number;
  /** It runs in a tab of its own, for one that stays open. */
  isForAnotherTab: boolean;
  /** The page to come back to. */
  path: string;
}

/**
 * Notes that a sign-in is about to leave for the provider.
 *
 * @param isForAnotherTab - Whether it runs in a tab of its own, for this one, which stays open.
 * @param [nowMs] - When it leaves, in ms since the epoch.
 */
export function noteSignIn(isForAnotherTab: boolean, nowMs: number = Date.now()): void {
  const path = `${window.location.pathname}${window.location.search}`;
  const started: StartedSignIn = { at: nowMs, isForAnotherTab, path: OUR_PATH.test(path) ? path : '/' };
  window.localStorage.setItem(SIGN_IN_KEY, JSON.stringify(started));
}

/**
 * Reads the sign-in under way, once.
 *
 * @param [nowMs] - The time it is read at, in ms since the epoch.
 * @returns It, or null when none was started in this browser. One that comes back without having been is somebody
 * else's: spending its token would sign the reader in as them.
 */
export function takeSignIn(nowMs: number = Date.now()): StartedSignIn | null {
  const stored = window.localStorage.getItem(SIGN_IN_KEY);
  window.localStorage.removeItem(SIGN_IN_KEY);
  const started: StartedSignIn | null = stored === null ? null : JSON.parse(stored);
  const isLive = started !== null && nowMs - started.at < SIGN_IN_TIME_MS;
  return isLive ? started : null;
}
