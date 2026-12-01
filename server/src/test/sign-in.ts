import { randomUUID } from 'node:crypto';
import { Access } from '../auth/access.ts';
import { type Auth, type AuthOptions, createAuth } from '../auth/better-auth.ts';
import { createKey } from '../auth/keys.ts';
import type { DB } from '../db/database.ts';

/** What a test's server signs with. */
export const TEST_SECRET = 'test-only-0123456789abcdef0123456789abcdef';
/** Where people reach a test's server. */
export const TEST_APP_URL = 'http://localhost:4321';

/** What an app needs to know of signing in. */
export interface SignInDeps {
  auth: Auth;
  access: Access;
  appUrl: string;
}

/**
 * Builds what an app needs to know of signing in.
 *
 * @param db - The test's database.
 * @param [access] - Who gets in without a credential.
 * @param [options] - What the auth instance differs in.
 * @returns It, for `createApp`.
 */
export function signInDeps(db: DB, access: Access = Access.Guarded, options: Partial<AuthOptions> = {}): SignInDeps {
  return {
    auth: createAuth(db, { secret: TEST_SECRET, appUrl: TEST_APP_URL, ...options }),
    access,
    appUrl: TEST_APP_URL,
  };
}

/** Someone signed in. */
export interface TestPerson {
  userId: string;
  sessionId: string;
  token: string;
}

/**
 * Makes an account and signs it in, as a provider would have.
 *
 * @param auth - The auth instance.
 * @param [email] - The address.
 * @returns The session.
 */
export async function signInPerson(auth: Auth, email = `${randomUUID()}@example.com`): Promise<TestPerson> {
  const { internalAdapter } = await auth.$context;
  const user = await internalAdapter.createUser({ email, name: 'Ada', emailVerified: true }, { method: 'test' });
  const session = await internalAdapter.createSession(user.id);
  return { userId: user.id, sessionId: session.id, token: session.token };
}

/**
 * Makes an API key, for a person made for it.
 *
 * @param db - The test's database.
 * @param auth - The auth instance.
 * @returns The key, and its id.
 */
export async function makeKey(db: DB, auth: Auth): Promise<{ key: string; id: string }> {
  const { userId } = await signInPerson(auth);
  const { key, apiKey } = await createKey(db, auth, userId, { name: 'an agent' });
  return { key, id: apiKey.id };
}

/**
 * Writes a credential as a header.
 *
 * @param token - A session's token, or a key.
 * @returns The `Authorization` value.
 */
export function bearer(token: string): string {
  return `Bearer ${token}`;
}
