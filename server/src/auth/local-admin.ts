import { eq } from 'drizzle-orm';
import type { DB } from '../db/database.ts';
import { Role, users } from '../db/tables/users.ts';
import type { Auth } from './better-auth.ts';

/** The account a trusted network signs everyone in as. `.invalid` is reserved, so no provider can vouch for it. */
export const LOCAL_ADMIN_EMAIL = 'local-admin@mcp-skills.invalid';
/** What it is called. */
const LOCAL_ADMIN_NAME = 'Local admin';
/** How it is labelled in better-auth's hooks. */
const LOCAL_METHOD = 'local-network';

/** A session, as the web app keeps it. */
export interface IssuedSession {
  /** Sent back as `Authorization: Bearer`. */
  token: string;
  userId: string;
}

/**
 * Signs whoever opened the web app in as the local admin, on the strength of where they opened it.
 *
 * @param db - The database.
 * @param auth - The auth instance, whose adapter makes the account and the session.
 * @returns The session. The account is made the first time, and kept an admin.
 */
export async function signInLocalAdmin(db: DB, auth: Auth): Promise<IssuedSession> {
  const { internalAdapter } = await auth.$context;
  const find = async () => (await internalAdapter.findUserByEmail(LOCAL_ADMIN_EMAIL))?.user;
  const create = () =>
    internalAdapter.createUser(
      { email: LOCAL_ADMIN_EMAIL, name: LOCAL_ADMIN_NAME, emailVerified: false },
      { method: LOCAL_METHOD },
    );
  const user =
    (await find()) ??
    (await create().catch(async (error: unknown) => {
      // Two tabs may open a new server at once: the second finds the account the first made.
      const made = await find();
      if (!made) {
        throw error;
      }
      return made;
    }));
  await db.update(users).set({ role: Role.Admin }).where(eq(users.id, user.id));
  const session = await internalAdapter.createSession(user.id);
  return { token: session.token, userId: user.id };
}

/**
 * Deletes the local admin with its sessions, for a server that no longer signs people in by where they are: whoever was
 * on its network would stay an admin otherwise. The API keys made there stay, as agents go on using them.
 *
 * @param db - The database.
 */
export async function forgetLocalAdmin(db: DB): Promise<void> {
  await db.delete(users).where(eq(users.email, LOCAL_ADMIN_EMAIL));
}
