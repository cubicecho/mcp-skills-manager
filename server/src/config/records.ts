// What the store keeps in the database: settings, workspaces and usage, in the shapes the rest of the server reads.
import type { SettingsFile, SkillUsage, WorkspaceConfig } from '@mcp-skills/shared';
import { asc, eq, inArray, isNull } from 'drizzle-orm';
import type { DB, Transaction } from '../db/database.ts';
import { settings } from '../db/tables/settings.ts';
import { skillUsage } from '../db/tables/skill-usage.ts';
import { workspaceSkills } from '../db/tables/workspace-skills.ts';
import { workspaces } from '../db/tables/workspaces.ts';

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
  const members = await db.select().from(workspaceSkills).orderBy(asc(workspaceSkills.position));
  return rows.map((row) =>
    storedWorkspace({
      name: row.name,
      slug: row.slug,
      enabled: row.enabled,
      description: row.description ?? undefined,
      skillToolMode: row.skillToolMode ?? undefined,
      skills: members.filter((member) => member.workspaceId === row.id).map((member) => member.skillName),
    }),
  );
}

/**
 * Creates or replaces a workspace by slug, with exactly the skills it names.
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
  if (skills.length > 0) {
    await tx
      .insert(workspaceSkills)
      .values(skills.map((skillName, position) => ({ workspaceId: stored.id, skillName, position })));
  }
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
  const rows = await db.select().from(skillUsage);
  return new Map(
    rows.map((row) => [row.skillName, { count: row.count, lastUsedAt: row.lastUsedAt?.toISOString() ?? null }]),
  );
}

/**
 * Writes the usage of the skills named, dropping those with none.
 *
 * @param tx - The transaction.
 * @param changed - The stats by skill name; null drops the skill's row.
 */
export async function writeUsage(tx: Transaction, changed: ReadonlyMap<string, SkillUsage | null>): Promise<void> {
  const removed = [...changed].flatMap(([name, stats]) => (stats === null ? [name] : []));
  if (removed.length > 0) {
    await tx.delete(skillUsage).where(inArray(skillUsage.skillName, removed));
  }
  for (const [skillName, stats] of changed) {
    if (stats !== null) {
      const values = { count: Math.min(stats.count, MAX_COUNT), lastUsedAt: dateOf(stats.lastUsedAt) };
      await tx
        .insert(skillUsage)
        .values({ skillName, ...values })
        .onConflictDoUpdate({ target: skillUsage.skillName, set: values });
    }
  }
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
