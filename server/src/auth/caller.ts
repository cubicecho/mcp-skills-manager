// Who a request is from, by the credential it carries. No cookie is ever read, so no page can spend one it did not set.
import { eq } from 'drizzle-orm';
import type { DB } from '../db/database.ts';
import { users } from '../db/tables/users.ts';
import { type Auth, KEY_PREFIX } from './better-auth.ts';

/** Kinds of caller. Permissions are keyed on it. */
export const Caller = {
  /** Someone signed in to the web app. */
  Person: 'person',
  /** An API key: an agent, an MCP client, a script. */
  Agent: 'agent',
} as const;
/** One of {@link Caller}. */
export type Caller = (typeof Caller)[keyof typeof Caller];

/** A live session or key, by its row. */
export interface Credential {
  kind: Caller;
  id: string;
}

/** Who a request is from. */
export interface Identity {
  credential: Credential;
  /** The signed-in person, or the one who made the key. */
  userId: string;
}

/** The header a key may be sent in instead of `Authorization`. */
export const API_KEY_HEADER = 'x-api-key';
/** The scheme a session or a key is sent under. */
const BEARER = /^bearer\s+/i;

/** A request that sends two credentials that differ. */
export class ConflictingCredentialsError extends Error {
  /** Builds the error. */
  constructor() {
    super('The request sends two different credentials, in Authorization and x-api-key. Send one.');
    this.name = 'ConflictingCredentialsError';
  }
}

/**
 * Reads what a request presents.
 *
 * @param headers - Its headers.
 * @returns A key, or a session's token; neither when it presents nothing.
 * @throws {@link ConflictingCredentialsError} When it presents two that differ.
 */
function presented(headers: Headers): { key?: string; session?: string } {
  const authorization = headers.get('authorization') ?? '';
  const bearer = BEARER.test(authorization) ? authorization.replace(BEARER, '').trim() : '';
  const header = headers.get(API_KEY_HEADER)?.trim() ?? '';
  const isConflicting = bearer !== '' && header !== '' && bearer !== header;
  if (isConflicting) {
    throw new ConflictingCredentialsError();
  }
  if (header !== '') {
    return { key: header };
  }
  if (bearer === '') {
    return {};
  }
  return bearer.startsWith(KEY_PREFIX) ? { key: bearer } : { session: bearer };
}

/**
 * Checks an API key.
 *
 * @param auth - The auth instance.
 * @param key - The key as sent.
 * @returns Its identity, or null for one that is unknown, revoked or expired.
 */
async function keyIdentity(auth: Auth, key: string): Promise<Identity | null> {
  const { valid, key: verified } = await auth.api.verifyApiKey({ body: { key } });
  const isRefused = valid === false || verified === null;
  return isRefused ? null : { credential: { kind: Caller.Agent, id: verified.id }, userId: verified.referenceId };
}

/**
 * Builds the headers better-auth finds a session in, and nothing else of a request's.
 *
 * @param token - The session's token.
 * @returns The headers.
 */
export function sessionHeaders(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

/**
 * Checks a session.
 *
 * @param auth - The auth instance.
 * @param token - Its token as sent.
 * @returns Its identity, or null for one that has ended.
 */
async function sessionIdentity(auth: Auth, token: string): Promise<Identity | null> {
  const found = await auth.api.getSession({ headers: sessionHeaders(token) });
  return found === null ? null : { credential: { kind: Caller.Person, id: found.session.id }, userId: found.user.id };
}

/**
 * Reads who a request to /graphql or /api is from.
 *
 * @param auth - The auth instance.
 * @param headers - The request's headers.
 * @returns A person for a live session, an agent for a live key, or null.
 * @throws {@link ConflictingCredentialsError} When it sends two credentials that differ.
 */
export async function readCaller(auth: Auth, headers: Headers): Promise<Identity | null> {
  const { key, session } = presented(headers);
  if (key !== undefined) {
    return keyIdentity(auth, key);
  }
  return session === undefined ? null : sessionIdentity(auth, session);
}

/**
 * Reads which agent a request to /mcp is from. A session opens nothing there: MCP clients carry keys.
 *
 * @param auth - The auth instance.
 * @param headers - The request's headers.
 * @returns An agent for a live key, or null.
 * @throws {@link ConflictingCredentialsError} When it sends two credentials that differ.
 */
export async function readAgent(auth: Auth, headers: Headers): Promise<Identity | null> {
  const { key } = presented(headers);
  return key === undefined ? null : keyIdentity(auth, key);
}

/**
 * Reads the token of the session a request is made in.
 *
 * @param headers - Its headers.
 * @returns The token, or null when it presents none.
 */
export function sessionToken(headers: Headers): string | null {
  return presented(headers).session ?? null;
}

/**
 * Reads the signed-in person.
 *
 * @param db - The database.
 * @param userId - Their id.
 * @returns The row, or undefined when they are gone.
 */
export async function readUser(db: DB, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  return user;
}
