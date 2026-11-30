import {
  ErrorCode,
  graphqlLogger,
  REQUEST_ID,
  unauthenticated,
  useOperationLimits,
} from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@mcp-skills/shared';
import express, { type ErrorRequestHandler, type RequestHandler, type Response, Router } from 'express';
import { GraphQLError } from 'graphql';
import { createYoga, maskError } from 'graphql-yoga';
import { GRAPHQL_DEFAULTS } from '../core/defaults.ts';
import { createSchema } from './build-schema.ts';
import type { Context } from './context.ts';

/** The path the API is served at. */
export const GRAPHQL_PATH = '/graphql';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

/** The media type a GraphQL request is sent in. */
const JSON_TYPE = 'application/json';

/**
 * Refuses a request with no valid token, as a GraphQL client expects to be told.
 *
 * @param res - The response.
 */
export function refuseGraphQL(res: Response): void {
  res.status(HttpStatus.Unauthorized).json({ errors: [unauthenticated().toJSON()] });
}

/**
 * Refuses a POST that is not JSON. A browser sends a form or plain text to another site without asking first, so with
 * auth off any page its user visits could otherwise make changes here.
 *
 * @param req - The request.
 * @param res - The response.
 * @param next - Passes a JSON one on.
 */
const requireJson: RequestHandler = (req, res, next) => {
  const isRefused = req.method === 'POST' && req.is(JSON_TYPE) !== JSON_TYPE;
  if (isRefused) {
    const error = { message: `Send the request as ${JSON_TYPE}`, extensions: { code: ErrorCode.BadUserInput } };
    res.status(HttpStatus.UnsupportedMediaType).json({ errors: [error] });
    return;
  }
  next();
};

/**
 * Answers a body that is too large or is no JSON, as a GraphQL client expects to be told.
 *
 * @param error - What the body parser threw; anything else goes on.
 * @param _req - Unused.
 * @param res - The response.
 * @param next - Passes other errors on.
 */
const refuseBody: ErrorRequestHandler = (error, _req, res, next) => {
  const status: unknown = error?.status;
  const isCallers = typeof status === 'number' && status < HttpStatus.InternalServerError;
  if (isCallers === false) {
    next(error);
    return;
  }
  const refusal = { message: String(error.message), extensions: { code: ErrorCode.BadUserInput } };
  res.status(status).json({ errors: [refusal] });
};

/**
 * Masks an unexpected error, logging its cause with the stack, which the kit's logger is not given.
 *
 * @param error - What a resolver threw.
 * @param message - What the client reads instead.
 * @returns The masked error, or a coded one as it is.
 */
function maskAndLog(error: unknown, message: string): Error {
  const masked = maskError(error, message, false);
  if (masked !== error) {
    console.error('[graphql]', error instanceof GraphQLError ? (error.originalError ?? error) : error);
  }
  return masked;
}

/**
 * Builds the GraphQL API. Mount it at its path, behind auth.
 *
 * @param context - What resolvers work with.
 * @returns The router.
 */
export function createGraphQLRouter(context: Context): Router {
  const yoga = createYoga<object, Context>({
    schema: createSchema(context.db),
    graphqlEndpoint: GRAPHQL_PATH,
    graphiql: process.env.NODE_ENV !== PRODUCTION,
    // Yoga's default answers any origin.
    cors: false,
    multipart: false,
    maskedErrors: { isDev: false, maskError: maskAndLog },
    // Masked errors are logged with their real cause. Variables never are.
    logging: graphqlLogger,
    requestId: REQUEST_ID,
    // biome-ignore lint/correctness/useHookAtTopLevel: an Envelop plugin, not a React hook
    plugins: [useOperationLimits()],
    // A fresh one per request, as the generated relation fields batch by it.
    context: () => ({ ...context }),
  });
  const router = Router();
  router.use(requireJson, express.json({ limit: GRAPHQL_DEFAULTS.bodyLimit }));
  router.use((req, res) => yoga(req, res));
  router.use(refuseBody);
  return router;
}
