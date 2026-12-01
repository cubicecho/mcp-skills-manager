import { HttpStatus } from '@mcp-skills/shared';
import type { Request, RequestHandler, Response } from 'express';
import { sendError } from '../errors.ts';
import type { Auth } from './better-auth.ts';
import { API_KEY_HEADER, Caller, ConflictingCredentialsError, type Identity } from './caller.ts';

/** The header that says how a refused request is to authenticate. */
export const CHALLENGE_HEADER = 'WWW-Authenticate';
/** What a 401 names the server as. */
const REALM = 'mcp-skills';

/**
 * Copies Express's headers into fetch `Headers`, which better-auth reads.
 *
 * @param raw - The headers as Express parsed them.
 * @returns The same, repeated ones appended.
 */
export function toFetchHeaders(raw: Request['headers']): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    for (const one of [value ?? []].flat()) {
      headers.append(name, one);
    }
  }
  return headers;
}

/**
 * Says how a refused request is to authenticate, as HTTP has it.
 *
 * @param headers - The request's headers.
 * @returns The `WWW-Authenticate` value: with no error for a request that presented nothing.
 */
export function challenge(headers: Headers): string {
  const hasCredential = headers.has('authorization') || headers.has(API_KEY_HEADER);
  const error = hasCredential ? ', error="invalid_token", error_description="The key or session does not hold"' : '';
  return `Bearer realm="${REALM}"${error}`;
}

/** Where an identity is kept for the handlers after a guard. */
const IDENTITIES = new WeakMap<Request, Identity>();

/**
 * Reads who a request that passed a guard is from.
 *
 * @param req - The request.
 * @returns The identity; undefined where the guard lets anyone through.
 */
export function identityOf(req: Request): Identity | undefined {
  return IDENTITIES.get(req);
}

/** How {@link createGuard} works. */
export interface GuardOptions {
  auth: Auth;
  /** Reads who a request is from, from the credentials this door takes. */
  read: (auth: Auth, headers: Headers) => Promise<Identity | null>;
  /** What a request with no live credential is told. */
  refusal: string;
  /** Whether a request with no live credential passes, too: /mcp on a trusted network. */
  isOpen?: boolean;
}

/**
 * Builds a guard that answers a request with no live credential with 401.
 *
 * @param options - How it works.
 * @returns The guard. Two credentials that differ are a 400.
 */
export function createGuard({ auth, read, refusal, isOpen = false }: GuardOptions): RequestHandler {
  return async (req, res, next) => {
    const headers = toFetchHeaders(req.headers);
    let identity: Identity | null;
    try {
      identity = await read(auth, headers);
    } catch (error) {
      if (error instanceof ConflictingCredentialsError) {
        sendError(res, HttpStatus.BadRequest, error.message);
        return;
      }
      throw error;
    }
    if (identity !== null) {
      IDENTITIES.set(req, identity);
    }
    const isRefused = identity === null && isOpen === false;
    if (isRefused) {
      res.setHeader(CHALLENGE_HEADER, challenge(headers));
      sendError(res, HttpStatus.Unauthorized, refusal);
      return;
    }
    next();
  };
}

/**
 * Refuses anyone but a signed-in person, behind a guard.
 *
 * @param req - The request.
 * @param res - The response.
 * @param next - Passes a person on.
 */
export const requirePerson: RequestHandler = (req: Request, res: Response, next) => {
  const isPerson = identityOf(req)?.credential.kind === Caller.Person;
  if (isPerson) {
    next();
    return;
  }
  sendError(res, HttpStatus.Forbidden, PEOPLE_ONLY);
};

/** What an API key reaching for something only a person may do is told. */
export const PEOPLE_ONLY = 'Only someone signed in to the web app can do this. An API key cannot.';
