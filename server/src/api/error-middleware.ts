import { randomUUID } from 'node:crypto';
import type { ApiError } from '@mcp-skills/shared';
import { HttpStatus } from '@mcp-skills/shared';
import type { NextFunction, Request, Response } from 'express';
import { ZodError, z } from 'zod';
import { HttpError, loggableError } from '../core/errors.ts';

/** The header a 500 names its logged error's id in, as /graphql does. */
const REQUEST_ID_HEADER = 'X-Request-Id';

/** What body-parser failed at, by the type it gives its error. */
const BODY_FAILURES: Readonly<Record<string, string>> = Object.freeze({
  'entity.too.large': 'The body is too large',
  'entity.parse.failed': 'The body is not JSON',
});

/** The statuses it gives it. */
const BODY_STATUSES = [HttpStatus.BadRequest, HttpStatus.PayloadTooLarge, HttpStatus.UnsupportedMediaType];

/** What body-parser throws: an error that carries the body, or a part of it, beside its status. */
const bodyErrorSchema = z.object({ type: z.string(), status: z.literal(BODY_STATUSES) });

/**
 * Renders every thrown error as the JSON envelope { error, detail?, code? }.
 *
 * @param err - What was thrown: a ZodError answers 400, an HttpError and a body that cannot be read their own status,
 * anything else 500 with the id it is logged under.
 * @param _req - Unused.
 * @param res - The response to end.
 * @param _next - Unused; Express tells an error middleware by its four parameters.
 */
export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(HttpStatus.BadRequest).json({
      error: 'Validation failed',
      detail: err.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; '),
    });
    return;
  }
  if (err instanceof HttpError) {
    const body: ApiError = {
      error: err.message,
      ...(err.detail ? { detail: err.detail } : {}),
      ...(err.code === undefined ? {} : { code: err.code }),
    };
    res.status(err.status).json(body);
    return;
  }
  const body = bodyErrorSchema.safeParse(err);
  if (body.success) {
    // Not logged, nor its message sent: either quotes the body.
    const error = BODY_FAILURES[body.data.type] ?? 'The body could not be read';
    res.status(body.data.status).json({ error });
    return;
  }
  const requestId = randomUUID();
  console.error('[api]', requestId, 'Unhandled API error:', loggableError(err));
  // The cause stays in the log: its message can name paths and internals the caller has no use for.
  res.setHeader(REQUEST_ID_HEADER, requestId);
  const answer: ApiError = { error: 'Internal server error', requestId };
  res.status(HttpStatus.InternalServerError).json(answer);
}
