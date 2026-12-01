// Who may call what on /graphql. A person signed in to the web app may do everything, though changing how people sign in
// is the admin's, which the resolvers ask (auth/admin.ts). An API key may do what agents need: read and change skills and
// workspaces. It may not touch keys, sessions, sign-in or the settings, so a leaked one cannot make itself another.
// Everything is a whitelist: a field added later is shut until it has a rule here.
import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { HttpStatus } from '@mcp-skills/shared';
import { accept, CacheMode, deny, type PermissionsMap, type Rule, rule } from '@vantreeseba/graphql-casl';
import { GraphQLError } from 'graphql';
import { Caller } from '../auth/caller.ts';
import { CHALLENGE_HEADER, challenge, PEOPLE_ONLY } from '../auth/middleware.ts';
import type { Context } from './context.ts';

/** What a request with no live credential is told. */
export const SIGN_IN_FIRST = 'Sign in first, or send an API key made in Settings.';

/**
 * Builds the refusal of a request with no live credential. Clients go by the status too.
 *
 * @param ctx - The context.
 * @returns The error.
 */
export function signInFirst({ headers }: Context): GraphQLError {
  const http = { status: HttpStatus.Unauthorized, headers: { [CHALLENGE_HEADER]: challenge(headers) } };
  return new GraphQLError(SIGN_IN_FIRST, { extensions: { code: ErrorCode.Unauthenticated, http } });
}

/**
 * Builds the refusal of an API key.
 *
 * @returns The error.
 */
function peopleOnly(): GraphQLError {
  return new GraphQLError(PEOPLE_ONLY, { extensions: { code: ErrorCode.Forbidden } });
}

/** Anyone with a live credential. */
const isCaller = rule((_parent, _args, ctx: Context) => (ctx.identity === null ? signInFirst(ctx) : true), {
  name: 'isCaller',
  cache: CacheMode.Contextual,
});

/** A signed-in person. */
const isPerson = rule(
  (_parent, _args, ctx: Context) => {
    if (ctx.identity === null) {
      return signInFirst(ctx);
    }
    return ctx.identity.credential.kind === Caller.Person ? true : peopleOnly();
  },
  { name: 'isPerson', cache: CacheMode.Contextual },
);

/** Anyone but an API key: signing in, and setting a new server up. The resolvers decide the rest. */
const isNoKey = rule(
  (_parent, _args, { identity }: Context) => (identity?.credential.kind === Caller.Agent ? peopleOnly() : true),
  { name: 'isNoKey', cache: CacheMode.Contextual },
);

/**
 * Names the four ways a generated schema reads a table.
 *
 * @param single - The single-row field.
 * @param plural - The list field.
 * @returns A rule for each: any caller.
 */
function reads(single: string, plural: string): Record<string, Rule> {
  return Object.fromEntries([single, plural, `${plural}Aggregate`, `${plural}GroupBy`].map((name) => [name, isCaller]));
}

/**
 * Gives fields the same rule.
 *
 * @param allowed - The rule.
 * @param names - The fields.
 * @returns The rules.
 */
function all(allowed: Rule, names: readonly string[]): Record<string, Rule> {
  return Object.fromEntries(names.map((name) => [name, allowed]));
}

/** The schema's permissions. A subscription's are asked for each event: following one asks by itself (resolvers.ts). */
export const permissions = {
  '*': accept,
  Query: {
    '*': deny,
    ...reads('skill', 'skills'),
    ...reads('skillSource', 'skillSources'),
    ...reads('skillUsage', 'skillUsages'),
    ...reads('skillVersion', 'skillVersions'),
    ...reads('workspace', 'workspaces'),
    ...reads('workspaceSkill', 'workspaceSkills'),
    ...reads('setting', 'settings'),
    ...all(isCaller, ['serverStatus', 'skillFileContent']),
    ...all(isPerson, ['me', 'apiKeys', 'mySessions']),
    // The sign-in page reads these signed out.
    ...all(isNoKey, ['authConfig', 'ssoSetup']),
  },
  Mutation: {
    '*': deny,
    ...all(isCaller, [
      'createSkill',
      'importGitSkill',
      'updateSkill',
      'editSkill',
      'deleteSkill',
      'restoreSkillVersion',
      'linkSkillSource',
      'unlinkSkillSource',
      'syncSkill',
      'writeSkillFile',
      'createSkillFolder',
      'moveSkillPath',
      'deleteSkillPath',
      'createWorkspace',
      'updateWorkspace',
      'addSkillToWorkspace',
      'deleteWorkspace',
      'reload',
    ]),
    ...all(isPerson, ['updateSettings', 'createApiKey', 'revokeApiKey', 'signOut', 'endSession', 'endOtherSessions']),
    ...all(isNoKey, ['signInLocally', 'verifySignIn', 'pairSso', 'unpairSso']),
  },
  Subscription: { '*': deny, stateChanged: isCaller },
} satisfies PermissionsMap;
