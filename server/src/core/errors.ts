import type { ApiError, ApiErrorCode } from '@mcp-skills/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import type { Response } from 'express';
import { GraphQLError } from 'graphql';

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
 * Tells whether a thrown value is a system call's error with the given code.
 *
 * @param error - The thrown value.
 * @param code - The code it may carry, such as `ENOENT`.
 * @returns True for an Error whose `code` is that one.
 */
export function isErrnoError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === code;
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

/** What Drizzle puts before the query in a failed one's message. */
const FAILED_QUERY = 'Failed query:';
/** What it puts after it: the query's values, which may be a session's token. */
const QUERY_VALUES = /\nparams:[\s\S]*/;

/**
 * Makes a text safe to log.
 *
 * @param text - The text.
 * @returns It, without the values of a query that failed.
 */
export function withoutValues(text: string): string {
  return text.includes(FAILED_QUERY) ? text.replace(QUERY_VALUES, '') : text;
}

/**
 * Finds the failed query behind an error.
 *
 * @param err - The thrown value.
 * @returns It, however deep among the causes, or undefined.
 */
function failedQuery(err: unknown): DrizzleQueryError | undefined {
  if (err instanceof DrizzleQueryError) {
    return err;
  }
  const isError = err instanceof Error;
  if (!isError) {
    return undefined;
  }
  // A generated read's failure arrives as a GraphQL error that repeats its message.
  return failedQuery(err instanceof GraphQLError ? err.originalError : err.cause);
}

/**
 * Makes an error safe to log. A failed query carries its values, and Postgres's detail can quote the whole row: either
 * may hold a session's token or a skill's body. An error that has one as its cause would print it along.
 *
 * @param err - The thrown value.
 * @returns It, or for a failed query an error with only the driver's message and code, at the same stack.
 */
export function loggableError(err: unknown): unknown {
  const query = failedQuery(err);
  const isError = err instanceof Error;
  if (query === undefined || !isError) {
    return err;
  }
  const code = query.cause !== undefined && 'code' in query.cause ? ` (${String(query.cause.code)})` : '';
  const failure = `A database query failed${code}: ${errorMessage(query.cause)}`;
  const safe = new Error(err === query ? failure : `${withoutValues(err.message)}: ${failure}`);
  // better-auth hides the stack of what it wraps one in.
  const frames = [err, query].map(stackFrames).find(({ length }) => length > 0) ?? [];
  safe.stack = [`Error: ${safe.message}`, ...frames].join('\n');
  return safe;
}

/**
 * Reads where an error was thrown, without its message, which the stack repeats and in which a value can have a line
 * that looks like a place.
 *
 * @param err - The error.
 * @returns The stack's lines that name a place; none when the message has changed since.
 */
function stackFrames({ message, stack = '' }: Error): string[] {
  const start = stack.lastIndexOf(message);
  const lines = start === -1 ? [] : stack.slice(start + message.length).split('\n');
  return lines.filter((line) => /^\s+at /.test(line));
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
