// API keys for agents. better-auth's plugin mints and checks them and keeps only their hash; listing and revoking are
// plain reads and deletes. Only a signed-in person makes one, so a leaked key cannot mint its successor.
import { randomBytes } from 'node:crypto';
import { defaultKeyHasher } from '@better-auth/api-key';
import { createApiKeyRequestSchema } from '@mcp-skills/shared';
import { desc, eq } from 'drizzle-orm';
import { MS_PER_MINUTE, SECONDS_PER_DAY } from '../core/consts.ts';
import { API_KEY_DEFAULTS } from '../core/defaults.ts';
import type { DB } from '../db/database.ts';
import { type ApiKeyRow, apikeys } from '../db/tables/apikeys.ts';
import { type Auth, KEY_PREFIX } from './better-auth.ts';
import { Caller, type Identity } from './caller.ts';

/** Whom a key the skills command makes for itself belongs to: the server, not a person. */
const COMMAND_OWNER = 'skills-command';

/** A key as people see it: never the key itself. */
export interface ApiKeySummary {
  id: string;
  name: string;
  /** Its first characters, to tell keys apart. */
  start: string | null;
  createdAt: Date;
  /** Null for a key that never expires. */
  expiresAt: Date | null;
  /** When it last let a request in. */
  lastUsedAt: Date | null;
}

/**
 * Describes a key.
 *
 * @param row - Its row.
 * @returns What people see of it.
 */
function summarize({ id, name, start, createdAt, expiresAt, lastRequest }: ApiKeyRow): ApiKeySummary {
  return { id, name: name ?? '', start, createdAt, expiresAt, lastUsedAt: lastRequest };
}

/**
 * Makes a key.
 *
 * @param db - The database, to read the stored row back.
 * @param auth - The auth instance.
 * @param userId - The person making it.
 * @param request - Its name, and how many days it lives.
 * @returns The key, which exists nowhere else, and what is stored of it.
 */
export async function createKey(
  db: DB,
  auth: Auth,
  userId: string,
  request: unknown,
): Promise<{ key: string; apiKey: ApiKeySummary }> {
  const { name, expiresInDays } = createApiKeyRequestSchema.parse(request);
  // With no headers, so the fields only a server may set can be.
  const created = await auth.api.createApiKey({
    body: {
      userId,
      name,
      rateLimitEnabled: false,
      expiresIn: expiresInDays === undefined ? null : expiresInDays * SECONDS_PER_DAY,
    },
  });
  const [row] = await db.select().from(apikeys).where(eq(apikeys.id, created.id));
  if (row === undefined) {
    throw new Error('A key was made but its row is missing');
  }
  return { key: created.key, apiKey: summarize(row) };
}

/**
 * Lists every key.
 *
 * @param db - The database.
 * @returns The keys, newest first.
 */
export async function listKeys(db: DB): Promise<ApiKeySummary[]> {
  const rows = await db.select().from(apikeys).orderBy(desc(apikeys.createdAt), desc(apikeys.id));
  return rows.map(summarize);
}

/**
 * Revokes a key, which stops working with its next request.
 *
 * @param db - The database.
 * @param id - The key.
 * @returns True when there was one.
 */
export async function revokeKey(db: DB, id: string): Promise<boolean> {
  const deleted = await db.delete(apikeys).where(eq(apikeys.id, id)).returning({ id: apikeys.id });
  return deleted.length > 0;
}

/**
 * Tells whether a caller may change what only a person may: a person, or the skills command's own key.
 *
 * @param identity - Who the request is from.
 * @returns True for a signed-in person or the key {@link withCommandKey} made; false for any other key.
 */
export function mayActAsPerson(identity: Identity): boolean {
  return identity.credential.kind === Caller.Person || identity.userId === COMMAND_OWNER;
}

/**
 * Runs something with a key made for it, for a command beside the server that can reach its database and so holds
 * every power a key has.
 *
 * @typeParam T - What it returns.
 * @param db - The database.
 * @param use - What to run with the key.
 * @param [now] - When the key is made; it expires `commandKeyMinutes` after.
 * @returns What it returned. The key is gone by then.
 */
export async function withCommandKey<T>(db: DB, use: (key: string) => Promise<T>, now: Date = new Date()): Promise<T> {
  const key = `${KEY_PREFIX}${randomBytes(API_KEY_DEFAULTS.length / 2).toString('hex')}`;
  const [row] = await db
    .insert(apikeys)
    .values({
      name: 'skills command',
      prefix: KEY_PREFIX,
      key: await defaultKeyHasher(key),
      referenceId: COMMAND_OWNER,
      expiresAt: new Date(now.getTime() + API_KEY_DEFAULTS.commandKeyMinutes * MS_PER_MINUTE),
    })
    .returning({ id: apikeys.id });
  try {
    return await use(key);
  } finally {
    if (row !== undefined) {
      await revokeKey(db, row.id);
    }
  }
}
