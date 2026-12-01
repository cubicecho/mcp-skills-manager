import { loggableError, withoutValues } from '../core/errors.ts';

/** A level better-auth logs at. */
type Level = 'debug' | 'info' | 'warn' | 'error';

/** What better-auth logs when a presented API key does not hold, which is an ordinary 401 here. */
const REFUSED_KEY = 'Failed to validate API key';
/** Where each level is written. stdout is the MCP channel of a stdio process, so nothing goes there. */
const WRITERS: Readonly<Record<Level, (line: string) => void>> = {
  debug: () => {},
  info: (line) => console.error(line),
  warn: (line) => console.warn(line),
  error: (line) => console.error(line),
};

/**
 * Writes better-auth's log lines. What it logs beside a line may hold a token, so only errors are kept of it, as
 * {@link loggableError} leaves them.
 *
 * @param level - The level.
 * @param message - The line.
 * @param args - What is logged with it.
 */
export function logAuth(level: Level, message: string, ...args: unknown[]): void {
  if (message.startsWith(REFUSED_KEY)) {
    return;
  }
  const reasons = args.filter((arg) => arg instanceof Error).map(describe);
  WRITERS[level](withoutValues(['[auth]', message, ...reasons].join(' ')));
}

/**
 * Describes an error in one safe line.
 *
 * @param error - The error.
 * @returns Its message.
 */
function describe(error: Error): string {
  const safe = loggableError(error);
  return safe instanceof Error ? safe.message : String(safe);
}
