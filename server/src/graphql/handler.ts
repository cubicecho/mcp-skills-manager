import { badInput, ErrorCode, graphqlLogger, REQUEST_ID, useOperationLimits } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@mcp-skills/shared';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, Router } from 'express';
import { GraphQLError } from 'graphql';
import { createYoga, maskError } from 'graphql-yoga';
import { ConflictingCredentialsError, readCaller } from '../auth/caller.ts';
import { toFetchHeaders } from '../auth/middleware.ts';
import { GRAPHQL_DEFAULTS } from '../core/defaults.ts';
import { loggableError } from '../core/errors.ts';
import { createSchema } from './build-schema.ts';
import type { Context, ServerContext } from './context.ts';

/** The path the API is served at. */
export const GRAPHQL_PATH = '/graphql';

/** The media type a GraphQL request is sent in. */
const JSON_TYPE = 'application/json';

/**
 * Refuses anything but a POST of JSON. A browser sends the rest to another site without asking first.
 *
 * @param req - The request.
 * @param res - The response.
 * @param next - Passes a JSON one on.
 */
const requireJson: RequestHandler = (req, res, next) => {
  const isPost = req.method === 'POST';
  const isRefused = isPost === false || req.is(JSON_TYPE) !== JSON_TYPE;
  if (isRefused) {
    const error = { message: `POST the request as ${JSON_TYPE}`, extensions: { code: ErrorCode.BadUserInput } };
    res.status(isPost ? HttpStatus.UnsupportedMediaType : HttpStatus.MethodNotAllowed).json({ errors: [error] });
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
    console.error('[graphql]', loggableError(error instanceof GraphQLError ? (error.originalError ?? error) : error));
  }
  return masked;
}

/** The client address of a request that has none. */
const UNKNOWN_IP = 'unknown';

/**
 * Builds the GraphQL API. Mount it at its path. Who may call what is the schema's to say.
 *
 * @param server - What every request is served with.
 * @returns The router.
 */
export function createGraphQLRouter(server: ServerContext): Router {
  const contextOf = async (req: Request): Promise<Context> => {
    const headers = toFetchHeaders(req.headers);
    try {
      // A fresh context per request, as the generated relation fields batch by it.
      return { ...server, headers, ip: req.ip ?? UNKNOWN_IP, identity: await readCaller(server.auth, headers) };
    } catch (error) {
      if (error instanceof ConflictingCredentialsError) {
        throw badInput(error.message);
      }
      // Yoga's logger is given what is thrown here, causes and all.
      throw loggableError(error);
    }
  };
  const yoga = createYoga<{ req: Request }, Context>({
    schema: createSchema(server.db),
    graphqlEndpoint: GRAPHQL_PATH,
    graphiql: false,
    landingPage: false,
    // Yoga's default answers any origin.
    cors: false,
    multipart: false,
    maskedErrors: { isDev: false, maskError: maskAndLog },
    // Masked errors are logged with their real cause. Variables never are.
    logging: graphqlLogger,
    requestId: REQUEST_ID,
    // biome-ignore lint/correctness/useHookAtTopLevel: an Envelop plugin, not a React hook
    plugins: [useOperationLimits()],
    context: ({ req }) => contextOf(req),
  });
  const router = Router();
  router.use(requireJson, express.json({ limit: GRAPHQL_DEFAULTS.bodyLimit }));
  router.use((req, res) => yoga(req, res, { req }));
  router.use(refuseBody);
  return router;
}
