import type { TypedDocumentNode } from '@graphql-typed-document-node/core';
import { type ApiError, ApiErrorCode, HttpStatus } from '@mcp-skills/shared';
import { print } from 'graphql';
import { getToken, refuseSession } from './session';

/** Where the server answers GraphQL. */
export const GRAPHQL_PATH = '/graphql';

/** A failed request: the HTTP status it amounts to, and what the server said. */
export class ApiRequestError extends Error {
  /** HTTP status of the response. A refused operation answers 200, and has the status its code stands for. */
  readonly status: number;
  /** The specifics of the failure, when the server sent them. */
  readonly detail?: string;
  /** Names a failure the UI does something about. */
  readonly code?: ApiErrorCode;

  /**
   * Builds the error for one failed request.
   *
   * @param status - The HTTP status it amounts to.
   * @param message - What went wrong.
   * @param [detail] - The specifics.
   * @param [code] - The failure's name, when the UI handles it.
   */
  constructor(status: number, message: string, detail?: string, code?: ApiErrorCode) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}

/** The HTTP status each of the server's error codes stands for; a failure with none of them is the server's. */
const STATUS_OF: Readonly<Record<string, HttpStatus>> = Object.freeze({
  BAD_USER_INPUT: HttpStatus.BadRequest,
  GRAPHQL_VALIDATION_FAILED: HttpStatus.BadRequest,
  QUERY_TOO_COMPLEX: HttpStatus.BadRequest,
  UNAUTHENTICATED: HttpStatus.Unauthorized,
  FORBIDDEN: HttpStatus.Forbidden,
  NOT_FOUND: HttpStatus.NotFound,
  CONFLICT: HttpStatus.Conflict,
});

/** What a request is sent with. */
interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is, with `contentType`: a body that is no JSON, like a backup's .zip. */
  rawBody?: BodyInit;
  /** The media type of `rawBody`; `application/json` when it is left out. */
  contentType?: string;
  /** The media type asked for. */
  accept?: string;
  /** Ends the request, and a stream it answered with. */
  signal?: AbortSignal;
}

/**
 * Sends a request with the session's token in its header, asking to sign in on a 401.
 *
 * @param path - Request path.
 * @param [options] - The method, the body (JSON, or raw with its media type), the media type asked for, and what ends it.
 * @returns The response, whatever its status.
 */
export async function authorizedFetch(
  path: string,
  { method = 'GET', body, rawBody, contentType, accept, signal }: RequestOptions = {},
): Promise<Response> {
  const token = getToken();
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const response = await fetch(path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(accept === undefined ? {} : { Accept: accept }),
      ...(payload === undefined ? {} : { 'Content-Type': contentType ?? 'application/json' }),
    },
    body: payload,
    signal,
  });
  if (response.status === HttpStatus.Unauthorized) {
    refuseSession(token);
  }
  return response;
}

/**
 * Reads a code the UI handles.
 *
 * @param value - What the server sent as one.
 * @returns It, or undefined when the UI knows no such code.
 */
function toErrorCode(value: unknown): ApiErrorCode | undefined {
  return Object.values(ApiErrorCode).find((code) => code === value);
}

/**
 * Reads what the server refused a request with.
 *
 * @param response - A non-2xx response.
 * @returns The error, saying the status text when the body is not the API's.
 */
export async function toRequestError(response: Response): Promise<ApiRequestError> {
  const { status, statusText } = response;
  const payload: Partial<ApiError> & Partial<GraphQLAnswer> = await response.json().catch(() => ({}));
  const [refusal] = payload.errors ?? [];
  if (refusal !== undefined) {
    return new ApiRequestError(status, refusal.message);
  }
  const message = payload.error || statusText || `Request failed (${status})`;
  return new ApiRequestError(status, message, payload.detail, toErrorCode(payload.code));
}

/** One error of a GraphQL answer. */
interface GraphQLRefusal {
  message: string;
  extensions?: { code?: string; reason?: string; detail?: string };
}

/** A GraphQL answer. */
export interface GraphQLAnswer {
  data?: unknown;
  errors?: GraphQLRefusal[];
}

/**
 * Turns an operation's refusal into the error the UI reads.
 *
 * @param refusal - The answer's first error.
 * @returns The error.
 */
export function refusalError({ message, extensions }: GraphQLRefusal): ApiRequestError {
  const status = STATUS_OF[extensions?.code ?? ''] ?? HttpStatus.InternalServerError;
  return new ApiRequestError(status, message, extensions?.detail, toErrorCode(extensions?.reason));
}

/**
 * Runs a query or a mutation.
 *
 * @typeParam Result - What it answers, from the generated document.
 * @typeParam Variables - Its variables, from the generated document.
 * @param document - The generated document.
 * @param variables - Its variables.
 * @returns What it answered. Throws `ApiRequestError` when it was refused.
 */
export async function execute<Result, Variables>(
  document: TypedDocumentNode<Result, Variables>,
  variables: Variables,
): Promise<Result> {
  const response = await authorizedFetch(GRAPHQL_PATH, {
    method: 'POST',
    accept: 'application/json',
    body: { query: print(document), variables },
  });
  const isRefused = response.ok === false;
  if (isRefused) {
    throw await toRequestError(response);
  }
  const { data, errors = [] }: { data: Result; errors?: GraphQLRefusal[] } = await response.json();
  const [refusal] = errors;
  if (refusal !== undefined) {
    throw refusalError(refusal);
  }
  return data;
}
