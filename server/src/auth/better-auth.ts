import { apiKey } from '@better-auth/api-key';
import type { PinnedProvider } from '@cubicecho/better-auth-oidc-pairing';
import { authPreset, signInPlugins } from '@cubicecho/server-kit/auth';
import { API_KEY_REQUEST_DEFAULTS } from '@mcp-skills/shared';
import { betterAuth } from 'better-auth';
import { API_KEY_DEFAULTS } from '../core/defaults.ts';
import type { DB } from '../db/database.ts';
import { accounts } from '../db/tables/accounts.ts';
import { apikeys } from '../db/tables/apikeys.ts';
import { sessions } from '../db/tables/sessions.ts';
import { ssoProviders } from '../db/tables/sso-providers.ts';
import { Role, users } from '../db/tables/users.ts';
import { verifications } from '../db/tables/verifications.ts';
import { claimFirstAdmin, mayChangeSignIn, setupWindowEnd } from './admin.ts';
import { logAuth } from './log.ts';

/** What every key starts with, so a leaked one is recognisable, and is never tried as a session. */
export const KEY_PREFIX = 'mcps_';

/** Tokens a provider sends with a sign-in. Nothing here calls the provider again, so none is kept. */
const NO_PROVIDER_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/** What better-auth is built with. */
export interface AuthOptions {
  /** What it signs with. */
  secret: string;
  /** Where people reach the server: an origin. Sign-ins through a provider land there. */
  appUrl: string;
  /**
   * The environment's OIDC provider; null for none, which forgets one it named before. Left out, the stored one stays:
   * for a server that nobody signs in to.
   */
  pinned?: PinnedProvider | null;
  /**
   * Whether providers may be paired at all.
   *
   * @defaultValue `true`
   */
  isPairable?: boolean;
  /**
   * When the server started, which opens the window for setting it up.
   *
   * @defaultValue now
   */
  startedAt?: Date;
}

/**
 * Builds the better-auth instance: people's sessions, sign-in through OIDC, and agents' keys.
 *
 * @param db - The database they are kept in.
 * @param options - What it is built with.
 * @returns The instance, with the end of its setup window. Its REST routes are not mounted, but for the two a browser
 * is redirected through.
 */
export function createAuth(db: DB, { secret, appUrl, pinned, isPairable = true, startedAt = new Date() }: AuthOptions) {
  const setupEndsAt = setupWindowEnd(startedAt);
  const auth = betterAuth({
    ...authPreset({
      db,
      tables: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        apikey: apikeys,
        ssoProvider: ssoProviders,
      },
      secret,
      serverUrl: appUrl,
      appUrl,
    }),
    // So a session carries its user's role, and reading the caller is one lookup.
    user: { additionalFields: { role: { type: 'string', input: false, defaultValue: Role.User } } },
    databaseHooks: {
      // Every account is made through better-auth's adapter, so this is where the first becomes admin.
      user: { create: { after: (user) => claimFirstAdmin(db, user.id) } },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
        update: { before: async (account) => ({ data: { ...account, ...NO_PROVIDER_TOKENS } }) },
      },
    },
    logger: { log: logAuth },
    telemetry: { enabled: false },
    // Its own counts clients by headers any of them can send. The app counts by `req.ip` instead.
    rateLimit: { enabled: false },
    plugins: [
      ...signInPlugins({
        appUrl,
        deliver: undefined,
        oidc: {
          clientName: 'MCP Skills',
          canPair: async ({ userId }) => isPairable && (await mayChangeSignIn(db, userId, setupEndsAt)),
          // Left out unless given: null would forget the stored one.
          ...(pinned === undefined ? {} : { pinned }),
        },
      }),
      apiKey({
        requireName: true,
        defaultPrefix: KEY_PREFIX,
        defaultKeyLength: API_KEY_DEFAULTS.length,
        maximumNameLength: API_KEY_REQUEST_DEFAULTS.nameLength,
        // The plugin's limit, 10 requests a day by default, would starve an MCP client.
        rateLimit: { enabled: false },
        keyExpiration: { maxExpiresIn: API_KEY_REQUEST_DEFAULTS.maxExpiresInDays },
      }),
    ],
  });
  return Object.assign(auth, { setupEndsAt });
}

/** The better-auth instance `createAuth` builds. */
export type Auth = ReturnType<typeof createAuth>;
