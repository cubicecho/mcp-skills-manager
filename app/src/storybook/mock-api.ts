import { type ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import { buildSchema, graphql, Kind, parse } from 'graphql';
import { fn } from 'storybook/test';
import schemaSdl from '@/__generated__/schema.graphql?raw';
import { ApiRequestError, GRAPHQL_PATH } from '@/lib/graphql-client';
import type { StateChange } from '@/lib/live-updates';
import { forgetSession, startSession } from '@/lib/session';

/** The schema /graphql serves, as codegen printed it. Every mocked answer is run through it. */
const schema = buildSchema(schemaSdl);

/** The operation that streams. Every story has it, and `emitChange` writes to it. */
const SUBSCRIPTION = 'StateChanged';

/** An answer that never arrives, for a story about the loading state. */
const PENDING = Symbol('pending');

/** The server's codes, by the status the UI reads them as. */
const CODES: Readonly<Record<number, string>> = {
  [HttpStatus.BadRequest]: 'BAD_USER_INPUT',
  [HttpStatus.Unauthorized]: 'UNAUTHENTICATED',
  [HttpStatus.Forbidden]: 'FORBIDDEN',
  [HttpStatus.NotFound]: 'NOT_FOUND',
  [HttpStatus.Conflict]: 'CONFLICT',
};

/**
 * The answers of a story's server. A GraphQL operation is keyed by its name (`Skills`, `UpdateSkill`) and answered with
 * its `data`; an HTTP route by its method and path (`PUT /api/skills/demo/files`) and answered with its body. A value
 * may also be `apiError(...)`, `pending()`, or a function of the request (an operation's variables, a route's body)
 * returning any of those.
 */
export type ApiRoutes = Record<string, unknown>;

/**
 * Every request a story's components sent, as `(key, body)`. Assert on it in `play`:
 * `expect(apiRequest).toHaveBeenCalledWith('DeleteSkill', { id, baseVersion: 1 })`.
 */
export const apiRequest = fn<(key: string, body: unknown) => void>();

/** What was wrong with the story's mocks: a forgotten answer, or one the schema does not allow. */
let problems: string[] = [];

/** The subscriptions the story has open. */
let streams: ReadableStreamDefaultController<Uint8Array>[] = [];

/**
 * Builds a failed answer.
 *
 * @param status - The status the UI reads it as. A 401 says nobody is signed in.
 * @param message - The message.
 * @param [code] - The failure's name, when the UI handles it.
 * @returns The value to put in a story's `parameters.api`.
 */
export function apiError(status: HttpStatus, message: string, code?: ApiErrorCode): ApiRequestError {
  return new ApiRequestError(status, message, undefined, code);
}

/**
 * Builds an answer that never arrives, for a story about the loading state.
 *
 * @returns The value to put in a story's `parameters.api`.
 */
export function pending(): typeof PENDING {
  return PENDING;
}

/**
 * Says over the story's subscription that something changed, as the server does when another client changed it.
 *
 * @param change - What changed.
 */
export function emitChange(change: Partial<StateChange>): void {
  const stateChanged = { skills: false, workspaces: false, settings: false, usage: false, ...change };
  const event = new TextEncoder().encode(`event: next\ndata: ${JSON.stringify({ data: { stateChanged } })}\n\n`);
  for (const stream of streams) {
    stream.enqueue(event);
  }
}

/** Fails a story whose mocks are wrong, whether or not it looked at what they answered. */
export function requireSoundMocks(): void {
  if (problems.length > 0) {
    throw new Error(`[mock-api] ${problems.join('\n')}`);
  }
}

/**
 * Builds a JSON response.
 *
 * @param status - The HTTP status.
 * @param body - Serialised as the JSON body.
 * @returns The response.
 */
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/**
 * Opens the subscription's stream.
 *
 * @param signal - Closes it.
 * @returns The response, already started.
 */
function openStream(signal: AbortSignal): Response {
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new TextEncoder().encode(':\n\n'));
      streams.push(controller);
      signal.addEventListener('abort', () => {
        streams = streams.filter((stream) => stream !== controller);
        controller.close();
      });
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

/** What the UI posts to /graphql. */
interface GraphQLRequestBody {
  query: string;
  variables?: Record<string, unknown>;
}

/**
 * Reads the name of the operation that was sent.
 *
 * @param query - The document.
 * @returns The name.
 */
function operationName(query: string): string {
  const operation = parse(query).definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  return operation?.name?.value ?? '';
}

/**
 * Answers one GraphQL operation from a story's answers.
 *
 * @param name - The operation.
 * @param body - What the UI posted.
 * @param answer - The story's answer: the operation's `data`, or a failure.
 * @returns The response.
 *
 * @remarks
 * The data is run through the real schema as the root value, so an answer missing a non-null field, holding a value
 * of the wrong type, or an operation asking for a field the schema lacks, comes back as an error and fails the story.
 */
async function answerOperation(name: string, body: GraphQLRequestBody, answer: unknown): Promise<Response> {
  if (answer instanceof ApiRequestError) {
    const { status, message, code: reason } = answer;
    const extensions = { code: CODES[status], reason };
    const httpStatus = status === HttpStatus.Unauthorized ? status : HttpStatus.Ok;
    return jsonResponse(httpStatus, { errors: [{ message, extensions }] });
  }
  const result = await graphql({ schema, source: body.query, rootValue: answer, variableValues: body.variables });
  if (result.errors !== undefined) {
    problems.push(`${name} does not match the schema: ${result.errors.map(({ message }) => message).join('; ')}`);
  }
  return jsonResponse(HttpStatus.Ok, result);
}

/**
 * Answers one HTTP route from a story's answers.
 *
 * @param answer - The story's answer: the body, or a failure.
 * @returns The response.
 */
function answerRoute(answer: unknown): Response {
  if (answer instanceof ApiRequestError) {
    const { status, message, code } = answer;
    return jsonResponse(status, { error: message, code });
  }
  return answer instanceof Blob ? new Response(answer) : jsonResponse(HttpStatus.Ok, answer);
}

/**
 * Finds what a story answers a request with, and records the request.
 *
 * @param routes - The story's answers.
 * @param key - The operation or route.
 * @param body - Its variables or body.
 * @returns The answer. One the story forgot fails it.
 */
async function answerOf(routes: ApiRoutes, key: string, body: unknown): Promise<unknown> {
  apiRequest(key, body);
  const isAnswered = key in routes;
  if (!isAnswered) {
    problems.push(`no answer for ${key}`);
    return apiError(HttpStatus.NotFound, `No mocked answer for ${key}`);
  }
  const route = routes[key];
  return typeof route === 'function' ? route(body) : route;
}

/**
 * Replaces `fetch` with a story's server for the length of one story.
 *
 * @param [routes] - The story's `parameters.api`.
 * @returns The cleanup that puts the real `fetch` back and forgets what the story stored.
 *
 * @remarks
 * Also clears the calls recorded on `apiRequest`.
 */
export function installApiMock(routes: ApiRoutes = {}): () => void {
  const realFetch = window.fetch;
  apiRequest.mockClear();
  problems = [];
  // Signed in, until a story is about something else.
  startSession('a-story-session');

  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const isApi = pathname === GRAPHQL_PATH || pathname.startsWith('/api/');
    if (!isApi) {
      return realFetch(input, init);
    }
    const text = await request.text();
    // The backup routes carry a raw .zip, which no JSON.parse reads; everything else the app posts is JSON.
    const contentType = request.headers.get('Content-Type') ?? '';
    const isJson = pathname === GRAPHQL_PATH || contentType.includes('application/json');
    let body: unknown;
    if (text !== '') {
      body = isJson ? JSON.parse(text) : text;
    }
    const isOperation = pathname === GRAPHQL_PATH;
    // An operation's body is always the GraphQL envelope; a route's may be a raw archive, passed on as it is.
    const operation = isOperation ? (body as GraphQLRequestBody) : undefined;
    const key = operation === undefined ? `${request.method} ${pathname}` : operationName(operation.query);
    const isAnswered = key in routes;
    const isStream = key === SUBSCRIPTION && !isAnswered;
    if (isStream) {
      return openStream(request.signal);
    }
    const answer = await answerOf(routes, key, operation === undefined ? body : operation.variables);
    if (answer === PENDING) {
      return new Promise<Response>(() => {});
    }
    return operation === undefined ? answerRoute(answer) : answerOperation(key, operation, answer);
  };

  return () => {
    window.fetch = realFetch;
    streams = [];
    // The module's, so it would outlive the story.
    forgetSession();
  };
}
