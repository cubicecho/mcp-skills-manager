import { ErrorCode, parseOrThrow } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@mcp-skills/shared';
import { GraphQLError } from 'graphql';
import { ZodError, z } from 'zod';
import { HttpError, loggableError } from '../core/errors.ts';

/** The code each HTTP status becomes. A failed git fetch is one the caller fixes, by naming another source. */
const CODES: Readonly<Record<number, ErrorCode>> = Object.freeze({
  [HttpStatus.BadRequest]: ErrorCode.BadUserInput,
  [HttpStatus.NotFound]: ErrorCode.NotFound,
  [HttpStatus.Conflict]: ErrorCode.Conflict,
  [HttpStatus.BadGateway]: ErrorCode.BadUserInput,
  [HttpStatus.GatewayTimeout]: ErrorCode.BadUserInput,
});

/**
 * Turns what the shared code throws into a coded error, leaving anything unexpected for Yoga to mask.
 *
 * @param error - What was thrown.
 * @returns A coded error, whose `reason` is the `code` the routes for files answer (`stale_edit`), or `error` itself.
 */
export function asGraphQLError(error: unknown): unknown {
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => `${issue.path.join('.') || '(input)'}: ${issue.message}`);
    return new GraphQLError(issues.join('; '), { extensions: { code: ErrorCode.BadUserInput } });
  }
  const isHttpError = error instanceof HttpError;
  if (!isHttpError) {
    return loggableError(error);
  }
  const code = CODES[error.status];
  if (code === undefined) {
    return error;
  }
  const extensions = {
    code,
    ...(error.code === undefined ? {} : { reason: error.code }),
    ...(error.detail === undefined ? {} : { detail: error.detail }),
  };
  return new GraphQLError(error.message, { extensions });
}

/**
 * Checks an id, which Postgres would refuse as an unexpected error.
 *
 * @param id - The argument.
 * @returns It.
 */
export function requireId(id: string): string {
  return parseOrThrow(z.uuid(), id);
}
