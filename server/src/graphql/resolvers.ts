import { ErrorCode } from '@cubicecho/server-kit/graphql';
import { MS_PER_SECOND, type Skill, type SkillFile } from '@mcp-skills/shared';
import { resolveSelection, singularizeMapper } from '@vantreeseba/drizzle-graphql';
import { GraphQLError, type GraphQLFieldResolver, type GraphQLResolveInfo } from 'graphql';
import { workspaceSlug } from '../config/records.ts';
import { readSkill, readVersionEntries } from '../config/skill-records.ts';
import { listEntries } from '../config/skill-tree.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { settings } from '../db/tables/settings.ts';
import { workspacePath } from '../discovery/endpoints.ts';
import type { Replacement } from '../skills/replacements.ts';
import { watchChanges } from './changes.ts';
import type { Context } from './context.ts';
import { asGraphQLError, requireId } from './errors.ts';
import { signInFirst } from './permissions.ts';

/** A hand-written field's resolver. */
export type Resolver = GraphQLFieldResolver<{ id?: string }, Context>;
/** An input object as GraphQL coerced it. */
type Input = Record<string, unknown>;

/** What a hand-written field is answered with. */
interface Call<Args> {
  args: Args;
  ctx: Context;
  info: GraphQLResolveInfo;
  /** The row the field is on; empty for a root field. */
  parent: { id?: string };
}

/**
 * Builds a resolver whose refusals are coded.
 *
 * @typeParam Args - The field's arguments, as the SDL declares them.
 * @param answer - Answers the field.
 * @returns The resolver.
 */
export function field<Args = Record<string, never>>(answer: (call: Call<Args>) => unknown): Resolver {
  return async (parent, args: Args, ctx, info) => {
    try {
      return await answer({ parent: parent ?? {}, args, ctx, info });
    } catch (error) {
      throw asGraphQLError(error);
    }
  };
}

/**
 * Drops an input's nulls: a field given as null is one left out.
 *
 * @param input - The input.
 * @param [meaningful] - The fields for which null says something.
 * @returns The input without them.
 */
function withoutNulls(input: object, meaningful: readonly string[] = []): Input {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== null || meaningful.includes(key)));
}

/**
 * Reads a row back as the field's selection wants it, relations included.
 *
 * @param call - The call.
 * @param call.ctx - The context.
 * @param call.info - The field's resolve info.
 * @param table - The table's schema key.
 * @param id - The row.
 * @returns The row, or null when it is gone.
 */
async function selectedRow(
  { ctx, info }: Pick<Call<unknown>, 'ctx' | 'info'>,
  table: string,
  id: string,
): Promise<unknown> {
  const row = await resolveSelection(info, {
    db: ctx.db,
    table,
    context: ctx,
    where: { id: { eq: id } },
    single: true,
    typeNameMapper: singularizeMapper,
  });
  // The derived fields need the id, selected or not.
  return row === null || row === undefined ? null : { ...row, id };
}

/**
 * Answers a field with a skill that was just written.
 *
 * @param call - The call.
 * @param name - The skill's name now.
 * @returns The row.
 */
function skillRow(call: Call<unknown>, name: string): Promise<unknown> {
  return selectedRow(call, 'skills', call.ctx.store.requireSkill(name).id);
}

/**
 * Says which skill a mutation means.
 *
 * @param args - Its arguments.
 * @param args.id - The skill's id.
 * @returns What the store takes.
 */
function skillRef({ id }: { id: string }): { id: string } {
  return { id: requireId(id) };
}

/**
 * Reads the id of the row a derived field is on.
 *
 * @param parent - The row.
 * @returns Its id.
 */
function parentId(parent: { id?: string }): string {
  if (parent.id === undefined) {
    throw new GraphQLError('Select "id" beside this field', { extensions: { code: ErrorCode.BadUserInput } });
  }
  return parent.id;
}

/**
 * Finds the skill a derived field is on.
 *
 * @param call - The call.
 * @returns The skill, from memory unless another server made it.
 */
async function parentSkill({ ctx, parent }: Call<unknown>): Promise<Skill> {
  const id = parentId(parent);
  return ctx.store.findSkill(id) ?? readSkill(ctx.db, id);
}

/**
 * Renders files and folders as the API shows them.
 *
 * @param files - The files and folders.
 * @returns The entries.
 */
function toEntries(files: readonly SkillFile[]) {
  return files.map(({ path, type, size, executable }) => ({
    path,
    isFolder: type === 'dir',
    size,
    executable: executable === true,
  }));
}

/**
 * Says how the server stands.
 *
 * @param ctx - The context.
 * @param ctx.store - The store, for the counts.
 * @param ctx.port - The port it listens on.
 * @param ctx.startedAt - When it started, in ms since the epoch.
 * @param [nowMs] - The time to measure the uptime to, in ms since the epoch.
 * @returns The status.
 */
function statusOf({ store, port, startedAt }: Context, nowMs: number = Date.now()) {
  return {
    version: SERVER_VERSION,
    uptimeSeconds: Math.floor((nowMs - startedAt) / MS_PER_SECOND),
    skillCount: store.getSkills().length,
    workspaceCount: store.getWorkspaces().length,
    port,
  };
}

/** An argument that names a path, based on a version. */
interface PathArgs {
  id: string;
  path: string;
  baseVersion?: number | null;
}

/** The derived fields of generated types, and what each is on. */
export const derivedFields: Readonly<Record<string, Record<string, Resolver>>> = {
  Skill: {
    path: field(async (call) => (await parentSkill(call)).path),
    files: field(async (call) => toEntries((await parentSkill(call)).files)),
  },
  SkillVersion: {
    files: field(async ({ ctx, parent }) => toEntries(listEntries(await readVersionEntries(ctx.db, parentId(parent))))),
  },
  Workspace: {
    path: field(async ({ ctx, parent }) => workspacePath((await workspaceSlug(ctx.db, parentId(parent))) ?? '')),
  },
};

/** The hand-written queries. */
export const queries: Readonly<Record<string, Resolver>> = {
  serverStatus: field(({ ctx }) => statusOf(ctx)),
  skillFileContent: field<{ skillId: string; path: string }>(({ args, ctx }) =>
    ctx.store.readSupportingFile(skillRef({ id: args.skillId }), args.path),
  ),
};

/** The mutations: every write there is. */
export const mutations: Readonly<Record<string, Resolver>> = {
  createSkill: field<{ input: Input }>(async (call) => {
    const skill = await call.ctx.actions.createSkill(withoutNulls(call.args.input));
    return skillRow(call, skill.name);
  }),
  importGitSkill: field<{ source: Input }>(async (call) => {
    const { source, ...named } = call.args;
    const skill = await call.ctx.actions.importGitSkill(withoutNulls({ ...source, ...named }));
    return skillRow(call, skill.name);
  }),
  updateSkill: field<{ id: string; input: Input }>(async (call) => {
    const skill = await call.ctx.actions.updateSkill(skillRef(call.args), withoutNulls(call.args.input));
    return skillRow(call, skill.name);
  }),
  editSkill: field<{
    id: string;
    edits: (Omit<Replacement, 'replaceAll'> & { replaceAll?: boolean | null })[];
    path?: string | null;
  }>(async (call) => {
    const { edits, path } = call.args;
    const replacements = edits.map((edit) => ({ ...edit, replaceAll: edit.replaceAll ?? undefined }));
    const skill = await call.ctx.actions.editSkill(skillRef(call.args), replacements, path ?? undefined);
    return skillRow(call, skill.name);
  }),
  deleteSkill: field<{ id: string; baseVersion?: number | null }>(async ({ args, ctx }) => {
    await ctx.actions.deleteSkill(skillRef(args), args.baseVersion ?? undefined);
    return args.id;
  }),
  restoreSkillVersion: field<{ id: string; version: number; baseVersion?: number | null }>(async (call) => {
    const { version, baseVersion } = call.args;
    const skill = await call.ctx.actions.restoreVersion(skillRef(call.args), version, baseVersion ?? undefined);
    return skillRow(call, skill.name);
  }),
  linkSkillSource: field<{ id: string; source: Input; baseVersion?: number | null }>(async (call) => {
    const { source, baseVersion } = call.args;
    const ref = skillRef(call.args);
    const skill = await call.ctx.actions.linkSource(ref, withoutNulls(source), baseVersion ?? undefined);
    return skillRow(call, skill.name);
  }),
  unlinkSkillSource: field<{ id: string }>(async (call) => {
    const skill = await call.ctx.actions.unlinkSource(skillRef(call.args));
    return skillRow(call, skill.name);
  }),
  syncSkill: field<{ id: string }>(async ({ args, ctx }) => {
    const { skill, changed } = await ctx.actions.syncSkill(skillRef(args));
    return { changed, id: skill.id };
  }),
  writeSkillFile: field<{ id: string; input: Input }>(async (call) => {
    const skill = await call.ctx.actions.writeFile(skillRef(call.args), withoutNulls(call.args.input));
    return skillRow(call, skill.name);
  }),
  createSkillFolder: field<PathArgs>(async (call) => {
    const skill = await call.ctx.actions.createFolder(skillRef(call.args), withoutNulls(call.args));
    return skillRow(call, skill.name);
  }),
  moveSkillPath: field<{ id: string }>(async (call) => {
    const skill = await call.ctx.actions.movePath(skillRef(call.args), withoutNulls(call.args));
    return skillRow(call, skill.name);
  }),
  deleteSkillPath: field<PathArgs>(async (call) => {
    const { path, baseVersion } = call.args;
    const skill = await call.ctx.actions.deletePath(skillRef(call.args), path, baseVersion ?? undefined);
    return skillRow(call, skill.name);
  }),
  createWorkspace: field<{ input: Input }>(async (call) => {
    const workspace = await call.ctx.actions.createWorkspace(withoutNulls(call.args.input));
    return selectedRow(call, 'workspaces', workspace.id);
  }),
  updateWorkspace: field<{ id: string; input: Input }>(async (call) => {
    const input = withoutNulls(call.args.input, ['skillToolMode']);
    const { id } = await call.ctx.actions.updateWorkspace({ id: requireId(call.args.id) }, input);
    return selectedRow(call, 'workspaces', id);
  }),
  addSkillToWorkspace: field<{ id: string; skillId: string }>(async (call) => {
    const { store } = call.ctx;
    const skill = skillRef({ id: call.args.skillId });
    store.requireSkill(skill);
    const { id } = await store.addSkillToWorkspace({ id: requireId(call.args.id) }, skill);
    return selectedRow(call, 'workspaces', id);
  }),
  deleteWorkspace: field<{ id: string; baseVersion?: number | null }>(async ({ args, ctx }) => {
    await ctx.actions.deleteWorkspace({ id: requireId(args.id) }, args.baseVersion ?? undefined);
    return args.id;
  }),
  updateSettings: field<{ input: Input }>(async (call) => {
    await call.ctx.actions.updateSettings(withoutNulls(call.args.input));
    const [row] = await call.ctx.db.select({ id: settings.id }).from(settings);
    return row === undefined ? null : selectedRow(call, 'settings', row.id);
  }),
  reload: field(async ({ ctx }) => {
    await ctx.store.reload();
    return statusOf(ctx);
  }),
};

/** Reads the skill a sync answered with. */
export const syncedSkill: Resolver = field(({ parent, ctx, info }) => {
  if (parent.id === undefined) {
    throw new Error('A sync answered with no skill');
  }
  return selectedRow({ ctx, info }, 'skills', parent.id);
});

/**
 * Follows the store's changes until the client leaves, or its session or key no longer holds. It asks who is there
 * itself: the permissions are asked about each change, not about following them.
 *
 * @param _parent - Unused.
 * @param _args - Unused.
 * @param ctx - The context.
 * @returns The changes.
 */
export const subscribeToChanges: GraphQLFieldResolver<unknown, Context & { request?: Request }> = (
  _parent,
  _args,
  ctx,
) => {
  const { store, request, identity, watch } = ctx;
  if (identity === null) {
    throw signInFirst(ctx);
  }
  // One of our own: the request's is not always the platform's kind, which `AbortSignal.any` insists on.
  const ended = new AbortController();
  const unfollow = watch.follow(identity.credential, () => ended.abort());
  const leave = (): void => {
    unfollow();
    ended.abort();
  };
  if (request?.signal.aborted) {
    leave();
  }
  request?.signal.addEventListener('abort', leave, { once: true });
  return watchChanges(store, ended.signal);
};
