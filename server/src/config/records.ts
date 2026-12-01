// What the store keeps in the database: settings, workspaces and usage, in the shapes the rest of the server reads.
import type { SettingsFile, SkillUsage, WorkspaceConfig } from '@mcp-skills/shared';
import { asc, eq, isNull, notInArray } from 'drizzle-orm';
import type { DB, Transaction } from '../db/database.ts';
import { settings } from '../db/tables/settings.ts';
import { skillUsage } from '../db/tables/skill-usage.ts';
import { skills as skillRows } from '../db/tables/skills.ts';
import { workspaceSkills } from '../db/tables/workspace-skills.ts';
import { workspaces } from '../db/tables/workspaces.ts';
import { skillIds } from './skill-records.ts';

/** The largest count a usage row holds: Postgres's integer. */
const MAX_COUNT = 2_147_483_647;

/** Runs queries: the database, or a transaction in it. */
type Queries = Pick<DB, 'select' | 'insert' | 'update' | 'delete'>;

/**
 * Keeps the settings that have a column, dropping keys nobody reads.
 *
 * @param config - Validated settings.
 * @returns The settings as a row holds them.
 */
export function storedSettings(config: SettingsFile): SettingsFile {
  return {
    port: config.port,
    authToken: config.authToken,
    authEnabled: config.authEnabled,
    authoringEnabled: config.authoringEnabled,
    disabledAuthoringTools: config.disabledAuthoringTools,
    skillToolMode: config.skillToolMode,
    httpLiveUpdates: config.httpLiveUpdates,
    lanAdvertise: config.lanAdvertise,
  };
}

/**
 * Keeps the parts of a workspace that have a column, and each skill once.
 *
 * @param config - A validated workspace.
 * @returns The workspace as the rows hold it.
 */
export function storedWorkspace(config: WorkspaceConfig): WorkspaceConfig {
  return {
    name: config.name,
    slug: config.slug,
    enabled: config.enabled,
    ...(config.description === undefined ? {} : { description: config.description }),
    skills: [...new Set(config.skills)],
    ...(config.skillToolMode === undefined ? {} : { skillToolMode: config.skillToolMode }),
  };
}

/**
 * Reads the settings row.
 *
 * @param db - The database.
 * @returns The settings, or null when there is no row yet.
 */
export async function readSettings(db: Queries): Promise<SettingsFile | null> {
  const [row] = await db.select().from(settings);
  return row === undefined ? null : storedSettings(row);
}

/**
 * Makes the settings row, unless there is one.
 *
 * @param db - The database.
 * @param config - The settings.
 * @returns True when this call made it.
 */
export async function insertSettings(db: Queries, config: SettingsFile): Promise<boolean> {
  const made = await db
    .insert(settings)
    .values(storedSettings(config))
    .onConflictDoNothing({ target: settings.singleton })
    .returning({ id: settings.id });
  return made.length > 0;
}

/**
 * Replaces the settings row's columns.
 *
 * @param db - The database.
 * @param config - The settings.
 */
export async function updateSettings(db: Queries, config: SettingsFile): Promise<void> {
  await db.update(settings).set(storedSettings(config));
}

/**
 * Stores a generated token, unless one is stored already: two servers starting together must end up with the same one.
 *
 * @param db - The database.
 * @param generated - The token to store.
 * @returns The token now stored.
 */
export async function claimAuthToken(db: Queries, generated: string): Promise<string> {
  const [claimed] = await db
    .update(settings)
    .set({ authToken: generated })
    .where(isNull(settings.authToken))
    .returning({ authToken: settings.authToken });
  const stored = claimed ?? (await readSettings(db));
  const token = stored?.authToken ?? null;
  if (token === null) {
    throw new Error('[db] The generated auth token could not be stored');
  }
  return token;
}

/**
 * Reads every workspace, each with its skills in order.
 *
 * @param db - The database.
 * @returns The workspaces.
 */
export async function readWorkspaces(db: Queries): Promise<WorkspaceConfig[]> {
  const rows = await db.select().from(workspaces);
  const members = await db
    .select({ workspaceId: workspaceSkills.workspaceId, name: skillRows.name })
    .from(workspaceSkills)
    .innerJoin(skillRows, eq(skillRows.id, workspaceSkills.skillId))
    .orderBy(asc(workspaceSkills.position));
  return rows.map((row) =>
    storedWorkspace({
      name: row.name,
      slug: row.slug,
      enabled: row.enabled,
      description: row.description ?? undefined,
      skillToolMode: row.skillToolMode ?? undefined,
      skills: members.filter((member) => member.workspaceId === row.id).map((member) => member.name),
    }),
  );
}

/**
 * Creates or replaces a workspace by slug, with exactly the skills it names; a name no skill has is dropped.
 *
 * @param tx - The transaction.
 * @param config - A validated workspace.
 */
export async function upsertWorkspace(tx: Transaction, config: WorkspaceConfig): Promise<void> {
  const { skills, slug, name, enabled, description, skillToolMode } = storedWorkspace(config);
  const values = { name, enabled, description: description ?? null, skillToolMode: skillToolMode ?? null };
  const [stored] = await tx
    .insert(workspaces)
    .values({ slug, ...values })
    .onConflictDoUpdate({ target: workspaces.slug, set: { ...values, updatedAt: new Date() } })
    .returning({ id: workspaces.id });
  if (stored === undefined) {
    throw new Error(`Saving workspace "${slug}" returned no row`);
  }
  await tx.delete(workspaceSkills).where(eq(workspaceSkills.workspaceId, stored.id));
  const ids = await skillIds(tx, skills);
  const members = skills.flatMap((skillName) => ids.get(skillName) ?? []);
  if (members.length > 0) {
    await tx
      .insert(workspaceSkills)
      .values(members.map((skillId, position) => ({ workspaceId: stored.id, skillId, position })));
  }
}

/**
 * Moves a workspace to another slug, which must be free.
 *
 * @param db - The database.
 * @param from - The slug it has.
 * @param to - The slug it is to have.
 */
export async function moveWorkspace(db: Queries, from: string, to: string): Promise<void> {
  await db.update(workspaces).set({ slug: to }).where(eq(workspaces.slug, from));
}

/**
 * Finds a workspace's slug.
 *
 * @param db - The database.
 * @param id - The workspace's id.
 * @returns The slug, or null when no workspace has the id.
 */
export async function workspaceSlug(db: Queries, id: string): Promise<string | null> {
  const [row] = await db.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, id));
  return row?.slug ?? null;
}

/**
 * Deletes a workspace and its memberships.
 *
 * @param db - The database.
 * @param slug - The workspace's slug.
 */
export async function deleteWorkspace(db: Queries, slug: string): Promise<void> {
  await db.delete(workspaces).where(eq(workspaces.slug, slug));
}

/**
 * Reads every skill's usage.
 *
 * @param db - The database.
 * @returns The stats by skill name.
 */
export async function readUsage(db: Queries): Promise<Map<string, SkillUsage>> {
  const rows = await db
    .select({ name: skillRows.name, count: skillUsage.count, lastUsedAt: skillUsage.lastUsedAt })
    .from(skillUsage)
    .innerJoin(skillRows, eq(skillRows.id, skillUsage.skillId));
  return new Map(
    rows.map((row) => [row.name, { count: row.count, lastUsedAt: row.lastUsedAt?.toISOString() ?? null }]),
  );
}

/**
 * Writes the usage of the skills named. A name no skill has is skipped.
 *
 * @param tx - The transaction.
 * @param changed - The stats by skill name.
 */
export async function writeUsage(tx: Transaction, changed: ReadonlyMap<string, SkillUsage>): Promise<void> {
  const ids = await skillIds(tx, [...changed.keys()]);
  for (const [name, stats] of changed) {
    const skillId = ids.get(name);
    if (skillId !== undefined) {
      const values = { count: Math.min(stats.count, MAX_COUNT), lastUsedAt: dateOf(stats.lastUsedAt) };
      await tx
        .insert(skillUsage)
        .values({ skillId, ...values })
        .onConflictDoUpdate({ target: skillUsage.skillId, set: values });
    }
  }
}

/**
 * Claims the import of the skills folder, which one server does once.
 *
 * @param db - The database.
 * @returns True for the caller that is to do it.
 */
export async function claimSkillsImport(db: Queries): Promise<boolean> {
  const claimed = await db
    .update(settings)
    .set({ skillsImportedAt: new Date() })
    .where(isNull(settings.skillsImportedAt))
    .returning({ id: settings.id });
  return claimed.length > 0;
}

/**
 * Tells whether the skills folder has been imported.
 *
 * @param db - The database.
 * @returns True once it has.
 */
export async function hasImportedSkills(db: Queries): Promise<boolean> {
  const [row] = await db.select({ at: settings.skillsImportedAt }).from(settings);
  return row !== undefined && row.at !== null;
}

/**
 * Removes the placeholders the import found no skill for, with their memberships and usage.
 *
 * @param db - The database.
 * @param imported - The names of the skills there are.
 * @returns The names removed.
 */
export async function deletePlaceholders(db: Queries, imported: readonly string[]): Promise<string[]> {
  const rows = await db
    .delete(skillRows)
    .where(imported.length > 0 ? notInArray(skillRows.name, [...imported]) : undefined)
    .returning({ name: skillRows.name });
  return rows.map((row) => row.name);
}

/**
 * Reads a stored time.
 *
 * @param value - An ISO date; a hand-edited usage.json may hold anything.
 * @returns The date, or null for none or no date.
 */
function dateOf(value: string | null): Date | null {
  const date = new Date(value ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? null : date;
}
