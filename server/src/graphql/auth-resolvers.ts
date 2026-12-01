import {
  OidcPairingErrorCode,
  PAIRING_DEFAULTS,
  PairingFailure,
  ProviderSource,
} from '@cubicecho/better-auth-oidc-pairing';
import { throttle } from '@cubicecho/server-kit/auth';
import { badInput, ErrorCode, forbidden, notFound, unauthenticated } from '@cubicecho/server-kit/graphql';
import { oidcRedirectUri, oidcSignInUrl } from '@cubicecho/server-kit/http';
import { isAPIError } from 'better-auth/api';
import { GraphQLError } from 'graphql';
import { Access } from '../auth/access.ts';
import { hasUsers } from '../auth/admin.ts';
import { type Identity, readUser, sessionHeaders, sessionToken } from '../auth/caller.ts';
import { createKey, listKeys, revokeKey } from '../auth/keys.ts';
import { signInLocalAdmin } from '../auth/local-admin.ts';
import { endOtherSessions, endSession, listSessions } from '../auth/sessions.ts';
import { Role } from '../db/tables/users.ts';
import type { Context } from './context.ts';
import { requireId } from './errors.ts';
import { SIGN_IN_FIRST } from './permissions.ts';
import { field, type Resolver } from './resolvers.ts';

/** The steps that are throttled. Each has its own budget. */
const Flow = { Local: 'sign-in-locally', Verify: 'verify-sign-in', Pair: 'pair-sso' } as const;

/** What a one-time token that cannot be spent is told: never UNAUTHENTICATED, which would sign the app out. */
const BAD_SIGN_IN = 'That sign-in has expired or was already used. Sign in again.';
/** What signing in locally is told elsewhere. */
const NOT_LOCAL = 'This server does not sign people in by where they are. Use a provider.';
/** What a caller turned away from pairing is told once there are accounts. */
const ADMIN_ONLY = 'Only the admin can change how people sign in.';
/** What one is told on a server nobody signs in to. */
const NOTHING_TO_PAIR = 'Nobody signs in to a server that only this computer reaches, so there is nothing to pair.';
/** What one is told before there is an account, once the window has closed. */
const WINDOW_CLOSED =
  'Sign-in can be set up here only in the first minutes after the server starts. Restart the server, or set OIDC_ISSUER.';

/** How the plugin's own refusals are answered, by its code. */
const REFUSALS = new Map<string, ErrorCode>([
  [OidcPairingErrorCode.AlreadyPaired, ErrorCode.Conflict],
  [OidcPairingErrorCode.TooManyProviders, ErrorCode.Conflict],
  [OidcPairingErrorCode.NoSuchProvider, ErrorCode.NotFound],
  [OidcPairingErrorCode.SetByEnvironment, ErrorCode.Forbidden],
  ...Object.values(PairingFailure).map((failure): [string, ErrorCode] => [failure, ErrorCode.BadUserInput]),
  [PairingFailure.RateLimited, ErrorCode.TooManyRequests],
]);

/**
 * Reads who a resolver acts for. Permissions have refused everybody else.
 *
 * @param ctx - The context.
 * @returns The identity.
 */
function requireIdentity({ identity }: Context): Identity {
  if (identity === null) {
    throw unauthenticated(SIGN_IN_FIRST);
  }
  return identity;
}

/**
 * Builds the headers better-auth finds the caller in: their session, and nothing else of the request's.
 *
 * @param ctx - The context.
 * @returns The headers; none for a caller with no session.
 */
function callerHeaders({ headers }: Context): Headers {
  const token = sessionToken(headers);
  return token === null ? new Headers() : sessionHeaders(token);
}

/**
 * Lists the providers.
 *
 * @param ctx - The context.
 * @returns The pairing plugin's answer for the caller.
 */
function listProviders(ctx: Context) {
  return ctx.auth.api.listOidcProviders({ headers: callerHeaders(ctx) });
}

/**
 * Says how sign-in is set up, for the caller.
 *
 * @param ctx - The context.
 * @returns The setup.
 */
async function ssoSetup(ctx: Context) {
  const { canPair, providers } = await listProviders(ctx);
  const isClaimed = ctx.access !== Access.Guarded || (await hasUsers(ctx.db));
  return {
    canPair,
    maxProviders: PAIRING_DEFAULTS.maxPairedProviders,
    setupEndsAt: isClaimed ? null : ctx.auth.setupEndsAt,
    providers: providers.map(({ providerId, name, source, issuer }) => ({
      id: providerId,
      name,
      source: source === ProviderSource.Paired ? 'PAIRED' : 'ENV',
      issuer,
      redirectUri: oidcRedirectUri(ctx.appUrl, providerId),
    })),
  };
}

/**
 * Turns the pairing plugin's refusal into a coded one. Its messages never hold the setup token.
 *
 * @param ctx - The context.
 * @param error - What the plugin threw.
 * @returns What to throw.
 */
async function pairingError(ctx: Context, error: unknown): Promise<unknown> {
  if (isAPIError(error) === false) {
    return error;
  }
  const reason = error.body?.code ?? '';
  if (reason === OidcPairingErrorCode.NotAllowed) {
    if (ctx.access === Access.Loopback) {
      return forbidden(NOTHING_TO_PAIR);
    }
    return forbidden((await hasUsers(ctx.db)) ? ADMIN_ONLY : WINDOW_CLOSED);
  }
  const code = REFUSALS.get(reason);
  const message = error.body?.message ?? error.message;
  return code === undefined ? error : new GraphQLError(message, { extensions: { code, reason } });
}

/**
 * Changes how people sign in.
 *
 * @param ctx - The context.
 * @param change - The change.
 * @returns The setup after it.
 */
async function changeSso(ctx: Context, change: () => Promise<unknown>) {
  throttle(ctx, Flow.Pair);
  try {
    await change();
  } catch (error) {
    throw await pairingError(ctx, error);
  }
  return ssoSetup(ctx);
}

/** The queries about signing in. */
export const authQueries: Readonly<Record<string, Resolver>> = {
  authConfig: field(async ({ ctx }) => {
    const { providers } = await listProviders(ctx);
    return {
      isLocal: ctx.access !== Access.Guarded,
      providers: providers.map(({ providerId, name }) => ({
        id: providerId,
        name,
        signInUrl: oidcSignInUrl(ctx.appUrl, providerId),
      })),
    };
  }),
  ssoSetup: field(({ ctx }) => ssoSetup(ctx)),
  me: field(async ({ ctx }) => {
    const user = await readUser(ctx.db, requireIdentity(ctx).userId);
    if (user === undefined) {
      throw notFound('That account is gone.');
    }
    return { ...user, role: user.role === Role.Admin ? 'ADMIN' : 'USER' };
  }),
  apiKeys: field(({ ctx }) => listKeys(ctx.db)),
  mySessions: field(async ({ ctx }) => {
    const { userId, credential } = requireIdentity(ctx);
    const found = await listSessions(ctx.db, userId);
    return found.map((session) => ({ ...session, isCurrent: session.id === credential.id }));
  }),
};

/** The mutations about signing in. */
export const authMutations: Readonly<Record<string, Resolver>> = {
  signInLocally: field(({ ctx }) => {
    if (ctx.access === Access.Guarded) {
      throw forbidden(NOT_LOCAL);
    }
    throttle(ctx, Flow.Local);
    return signInLocalAdmin(ctx.db, ctx.auth);
  }),
  verifySignIn: field<{ token: string }>(async ({ args, ctx }) => {
    throttle(ctx, Flow.Verify);
    try {
      return await ctx.auth.api.verifyOidcSignIn({ body: { token: args.token } });
    } catch (error) {
      throw isAPIError(error) ? badInput(BAD_SIGN_IN) : error;
    }
  }),
  signOut: field(async ({ ctx }) => {
    const { userId, credential } = requireIdentity(ctx);
    await endSession(ctx.db, userId, credential.id);
    await ctx.watch.check();
    return true;
  }),
  endSession: field<{ id: string }>(async ({ args, ctx }) => {
    const hasEnded = await endSession(ctx.db, requireIdentity(ctx).userId, requireId(args.id));
    if (hasEnded === false) {
      throw notFound('That session has ended already.');
    }
    await ctx.watch.check();
    return args.id;
  }),
  endOtherSessions: field(async ({ ctx }) => {
    const { userId, credential } = requireIdentity(ctx);
    await endOtherSessions(ctx.db, userId, credential.id);
    await ctx.watch.check();
    return true;
  }),
  createApiKey: field<{ name: string; expiresInDays?: number | null }>(({ args, ctx }) => {
    const { name, expiresInDays } = args;
    return createKey(ctx.db, ctx.auth, requireIdentity(ctx).userId, {
      name,
      expiresInDays: expiresInDays ?? undefined,
    });
  }),
  revokeApiKey: field<{ id: string }>(async ({ args, ctx }) => {
    const wasRevoked = await revokeKey(ctx.db, requireId(args.id));
    if (wasRevoked === false) {
      throw notFound('That key has been revoked already.');
    }
    await ctx.watch.check();
    return args.id;
  }),
  pairSso: field<{ setupUrl: string }>(({ args, ctx }) =>
    changeSso(ctx, () =>
      ctx.auth.api.pairOidcProvider({ body: { setupUrl: args.setupUrl.trim() }, headers: callerHeaders(ctx) }),
    ),
  ),
  unpairSso: field<{ id: string }>(({ args, ctx }) =>
    changeSso(ctx, () =>
      ctx.auth.api.unpairOidcProvider({ body: { providerId: args.id }, headers: callerHeaders(ctx) }),
    ),
  ),
};
