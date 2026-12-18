// A person's own sessions, by id: their tokens are never read back.
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import type { DB } from '../db/database.ts';
import { sessions } from '../db/tables/sessions.ts';

/** A session as its person sees it. */
export interface SessionSummary {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent: string | null;
}

/**
 * Lists a person's live sessions.
 *
 * @param db - The database.
 * @param userId - The person.
 * @param [now] - The time a live session ends after.
 * @returns The sessions, newest first.
 */
export function listSessions(db: DB, userId: string, now: Date = new Date()): Promise<SessionSummary[]> {
  const { id, createdAt, expiresAt, userAgent } = sessions;
  return db
    .select({ id, createdAt, expiresAt, userAgent })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.createdAt));
}

/**
 * Ends one of a person's sessions.
 *
 * @param db - The database.
 * @param userId - The person.
 * @param id - The session.
 * @returns True when it was theirs and live.
 */
export async function endSession(db: DB, userId: string, id: string): Promise<boolean> {
  const ended = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), eq(sessions.id, id)))
    .returning({ id: sessions.id });
  return ended.length > 0;
}

/**
 * Ends every session of a person but one.
 *
 * @param db - The database.
 * @param userId - The person.
 * @param keptId - The session to keep.
 */
export async function endOtherSessions(db: DB, userId: string, keptId: string): Promise<void> {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, keptId)));
}
