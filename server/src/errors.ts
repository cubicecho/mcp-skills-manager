import type { ApiError, ApiErrorCode } from '@mcp-skills/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { Response } from 'express';

/** An error carrying an HTTP status code; rendered by the API error middleware as { error, detail? }. */
export class HttpError extends Error {
  /** HTTP status code to answer with. */
  readonly status: number;
  /** The specifics of the failure, sent beside the message when present. */
  readonly detail?: string;
  /** Names a failure a client handles, sent beside the message when present. */
  readonly code?: ApiErrorCode;

  /**
   * Builds an error the API error middleware answers with `status`.
   *
   * @param status - HTTP status code.
   * @param message - What went wrong, as the caller reads it.
   * @param [detail] - The specifics, sent as the envelope's `detail`.
   * @param [options] - Standard error options, such as the `cause`, and the envelope's `code`.
   */
  constructor(status: number, message: string, detail?: string, options?: ErrorOptions & { code?: ApiErrorCode }) {
    super(message, options);
    this.name = 'HttpError';
    this.status = status;
    this.detail = detail;
    this.code = options?.code;
  }
}

/**
 * Extracts a human-readable message from an unknown thrown value.
 *
 * @param err - The thrown value.
 * @returns An Error's `message`; anything else converted with `String`.
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

/**
 * Makes an error safe to log. A failed query carries its values, and Postgres's detail can quote the whole row: either
 * may hold the auth token or a skill's body.
 *
 * @param err - The thrown value.
 * @returns It, or for a failed query an error with only the driver's message and code, at the same stack.
 */
export function loggableError(err: unknown): unknown {
  if (err instanceof DrizzleQueryError) {
    const code = err.cause !== undefined && 'code' in err.cause ? ` (${String(err.cause.code)})` : '';
    const safe = new Error(`A database query failed${code}: ${errorMessage(err.cause)}`);
    safe.stack = [`Error: ${safe.message}`, ...stackFrames(err)].join('\n');
    return safe;
  }
  return err;
}

/**
 * Reads where an error was thrown, without its message, which the stack repeats.
 *
 * @param err - The error.
 * @returns The stack's lines that name a place.
 */
function stackFrames(err: Error): string[] {
  return (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));
}

/**
 * Extracts a message as `errorMessage` does, and appends an HttpError's detail, where the specifics of a failure go.
 *
 * @param err - The thrown value.
 * @returns `message: detail` for an HttpError with a detail, else the plain message.
 */
export function errorDetailMessage(err: unknown): string {
  if (err instanceof HttpError && err.detail) {
    return `${err.message}: ${err.detail}`;
  }
  return errorMessage(err);
}

/**
 * Answers a request with the standard error envelope.
 *
 * @param res - The response to end.
 * @param status - HTTP status code.
 * @param message - What went wrong, as the caller reads it.
 */
export function sendError(res: Response, status: number, message: string): void {
  const body: ApiError = { error: message };
  res.status(status).json(body);
}
