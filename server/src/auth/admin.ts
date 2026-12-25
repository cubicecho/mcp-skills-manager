// Who may change how people sign in: whoever sets the server up, then the admin.
import { and, eq, ne, sql } from 'drizzle-orm';
import { MS_PER_MINUTE } from '../core/consts.ts';
import { SIGN_IN_DEFAULTS } from '../core/defaults.ts';
import type { DB } from '../db/database.ts';
import { Role, users } from '../db/tables/users.ts';
import { LOCAL_ADMIN_EMAIL } from './local-admin.ts';

/** The advisory lock held while the first admin is made: an arbitrary number no other lock in the database uses. */
const ADMIN_LOCK = 4_203_602;

/**
 * Makes an account the admin when no person is. The local admin is no person: whoever signs in first through a provider
 * is the admin even where the network was trusted before.
 *
 * @param db - The database.
 * @param userId - The account just created.
 *
 * @remarks
 * Under a lock: of two first sign-ins at once, neither would see the other's claim otherwise, and both would hold.
 */
export async function claimFirstAdmin(db: DB, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ADMIN_LOCK})`);
    const admins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, Role.Admin), ne(users.email, LOCAL_ADMIN_EMAIL)))
      .limit(1);
    if (admins.length === 0) {
      await tx
        .update(users)
        .set({ role: Role.Admin })
        .where(and(eq(users.id, userId), ne(users.role, Role.Admin)));
    }
  });
}

/**
 * Tells whether anyone has an account.
 *
 * @param db - The database.
 * @returns True once the first account exists.
 */
export async function hasUsers(db: DB): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).limit(1);
  return row !== undefined;
}

/**
 * Tells whether a user is an admin.
 *
 * @param db - The database.
 * @param userId - The user.
 * @returns False for one that does not exist.
 */
async function isAdmin(db: DB, userId: string): Promise<boolean> {
  const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return user?.role === Role.Admin;
}

/**
 * Works out when a new server can no longer be set up from its sign-in page. A stranger who finds an unclaimed one later
 * cannot point its sign-in at a provider of their own.
 *
 * @param startedAt - When the server started.
 * @returns The end of the window.
 */
export function setupWindowEnd(startedAt: Date): Date {
  return new Date(startedAt.getTime() + SIGN_IN_DEFAULTS.setupWindowMinutes * MS_PER_MINUTE);
}

/**
 * Tells whether a caller may change how people sign in.
 *
 * @param db - The database.
 * @param userId - The signed-in user, or null.
 * @param windowEndsAt - When setting up without an account ends.
 * @param [now] - The time to ask about.
 * @returns True for the admin; and for anyone while there are no accounts, until the window ends.
 */
export async function mayChangeSignIn(
  db: DB,
  userId: string | null,
  windowEndsAt: Date,
  now: Date = new Date(),
): Promise<boolean> {
  if (userId !== null && (await isAdmin(db, userId))) {
    return true;
  }
  const isWindowOpen = now < windowEndsAt;
  if (!isWindowOpen) {
    return false;
  }
  const isTaken = await hasUsers(db);
  return !isTaken;
}
