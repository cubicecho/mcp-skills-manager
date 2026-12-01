// Every value in the UI someone might tune, as plain data. Nothing here computes or imports.

/** How often the UI re-reads live data. */
export interface PollingSettings {
  /** Server status in the sidebar and settings page, in ms. Its uptime is in no event. */
  statusMs: number;
  /** What is on screen, in ms, while the server's changes cannot be followed. */
  fallbackMs: number;
}

export const POLLING_DEFAULTS: Readonly<PollingSettings> = Object.freeze({
  statusMs: 15_000,
  fallbackMs: 10_000,
});

/** How the server's changes are followed. */
export interface LiveUpdateSettings {
  /** The wait before the first try to reconnect, in ms. */
  firstRetryMs: number;
  /** The longest wait between two tries, in ms. */
  maxRetryMs: number;
  /** How much the wait grows after each failed try. */
  retryBackoffFactor: number;
  /** How long the stream may say nothing before it counts as lost, in ms. The server pings every 12 s. */
  silenceMs: number;
}

export const LIVE_UPDATE_DEFAULTS: Readonly<LiveUpdateSettings> = Object.freeze({
  firstRetryMs: 1000,
  maxRetryMs: 30_000,
  retryBackoffFactor: 2,
  silenceMs: 40_000,
});

/** How many times a failed query is tried again before its error is shown. */
export const QUERY_RETRIES = 2;
