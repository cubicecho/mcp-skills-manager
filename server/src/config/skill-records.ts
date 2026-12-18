// Skills in the database: the row, its files, its git link, and the versions before it.
import { createHash } from 'node:crypto';
import type { Skill, SkillChange, SkillSource } from '@mcp-skills/shared';
import { skillSchema } from '@mcp-skills/shared';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { SKILL_VERSION_DEFAULTS } from '../core/defaults.ts';
import type { DB, Transaction } from '../db/database.ts';
import { fileBlobs } from '../db/tables/file-blobs.ts';
import { skillFiles } from '../db/tables/skill-files.ts';
import { skillSources } from '../db/tables/skill-sources.ts';
import { skillVersionFiles } from '../db/tables/skill-version-files.ts';
import { type SkillVersionRow, skillVersions } from '../db/tables/skill-versions.ts';
import { type SkillRow, skills } from '../db/tables/skills.ts';
import { serializeMarkdown } from '../skills/markdown.ts';
import { frontmatterOf, type SkillContent, type SkillFlags } from './skill-content.ts';
import type { SkillBundle } from './skill-dir.ts';
import { skillPath } from './skill-layout.ts';
import { isSameTree, listEntries, type StoredBlob, type TreeEntry } from './skill-tree.ts';

/** Runs queries: the database, or a transaction in it. */
type Queries = Pick<DB, 'select' | 'insert' | 'update' | 'delete'>;

/** A skill row locked for a change, with what it holds. */
export interface LockedSkill {
  row: SkillRow;
  content: SkillContent;
}

/** What a new skill is stored with. */
export interface NewSkill extends SkillContent, SkillFlags {
  name: string;
  change: SkillChange;
  /** When its content was last changed; left out, when it is stored. */
  savedAt?: Date;
}

/** A file or folder row with the size of its bytes. */
interface EntryRow {
  ownerId: string;
  path: string;
  blobId: string | null;
  size: number | null;
  executable: boolean;
}

/**
 * Turns file rows into entries, grouped by what they belong to.
 *
 * @param rows - The rows.
 * @returns The entries by owner id.
 */
function groupEntries(rows: EntryRow[]): Map<string, TreeEntry[]> {
  const grouped = new Map<string, TreeEntry[]>();
  for (const { ownerId, path, blobId, size, executable } of rows) {
    const entries = grouped.get(ownerId) ?? [];
    entries.push({ path, blob: blobId === null ? null : { blobId, size: size ?? 0 }, executable });
    grouped.set(ownerId, entries);
  }
  return grouped;
}

/**
 * Reads the files of every skill, or of one.
 *
 * @param db - The database.
 * @param [skillId] - The one skill.
 * @returns The entries by skill id.
 */
async function readEntries(db: Queries, skillId?: string): Promise<Map<string, TreeEntry[]>> {
  const rows = await db
    .select({
      ownerId: skillFiles.skillId,
      path: skillFiles.path,
      blobId: skillFiles.blobId,
      size: fileBlobs.size,
      executable: skillFiles.executable,
    })
    .from(skillFiles)
    .leftJoin(fileBlobs, eq(fileBlobs.id, skillFiles.blobId))
    .where(skillId === undefined ? undefined : eq(skillFiles.skillId, skillId));
  return groupEntries(rows);
}

/**
 * Reads one skill's files.
 *
 * @param db - The database.
 * @param skillId - The skill.
 * @returns Its entries.
 */
export async function readSkillEntries(db: Queries, skillId: string): Promise<TreeEntry[]> {
  return (await readEntries(db, skillId)).get(skillId) ?? [];
}

/**
 * Turns a link row into a skill's source.
 *
 * @param row - The row; null or undefined for none.
 * @returns The source, without the keys that have no value.
 */
function sourceOf(row: typeof skillSources.$inferSelect | null | undefined): SkillSource | undefined {
  if (!row) {
    return undefined;
  }
  return {
    repo: row.repo,
    ...(row.ref === null ? {} : { ref: row.ref }),
    ...(row.path === null ? {} : { path: row.path }),
    ...(row.commit === null ? {} : { commit: row.commit }),
    ...(row.syncedAt === null ? {} : { syncedAt: row.syncedAt.toISOString() }),
  };
}

/**
 * Turns a row into the skill the store holds.
 *
 * @param row - The skill row.
 * @param entries - Its files.
 * @param source - Its git link.
 * @returns The skill.
 */
function toSkill(row: SkillRow, entries: TreeEntry[], source: SkillSource | undefined): Skill {
  const flags = { global: row.global, readOnly: row.readOnly, source };
  return skillSchema.parse({
    id: row.id,
    name: row.name,
    description: row.description,
    body: row.body,
    frontmatter: frontmatterOf(row.name, row, flags),
    format: row.format,
    ...flags,
    path: skillPath(row.format, row.name),
    updatedAt: row.updatedAt.toISOString(),
    files: listEntries(entries),
    tags: row.tags,
    version: row.version,
  });
}

/**
 * Reads every skill, or one.
 *
 * @param db - The database.
 * @param [skillId] - The one skill.
 * @returns The skills, in no particular order.
 */
export async function readSkills(db: Queries, skillId?: string): Promise<Skill[]> {
  const rows = await db
    .select()
    .from(skills)
    .leftJoin(skillSources, eq(skillSources.skillId, skills.id))
    .where(skillId === undefined ? undefined : eq(skills.id, skillId));
  const entries = await readEntries(db, skillId);
  return rows.map((row) => toSkill(row.skills, entries.get(row.skills.id) ?? [], sourceOf(row.skill_sources)));
}

/**
 * Reads one skill.
 *
 * @param db - The database.
 * @param skillId - The skill.
 * @returns The skill. Throws when there is none.
 */
export async function readSkill(db: Queries, skillId: string): Promise<Skill> {
  const [skill] = await readSkills(db, skillId);
  if (skill === undefined) {
    throw new Error(`No skill has the id ${skillId}`);
  }
  return skill;
}

/**
 * Reads a skill for a change, so no other server changes it meanwhile.
 *
 * @param tx - The transaction.
 * @param skillId - The skill.
 * @returns What it holds, or null when it has been deleted.
 */
export async function lockSkill(tx: Transaction, skillId: string): Promise<LockedSkill | null> {
  const [row] = await tx.select().from(skills).where(eq(skills.id, skillId)).for('update');
  if (row === undefined) {
    return null;
  }
  const entries = await readSkillEntries(tx, skillId);
  const { description, body, tags, frontmatter, format } = row;
  return { row, content: { description, body, tags, frontmatter, format, entries } };
}

/**
 * Stores a file's bytes, once however often they are stored.
 *
 * @param tx - The transaction.
 * @param content - The bytes.
 * @returns Where they are.
 */
export async function putBlob(tx: Queries, content: Buffer): Promise<StoredBlob> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const [stored] = await tx
    .insert(fileBlobs)
    .values({ sha256, content, size: content.length })
    // An update, so the row is returned, and kept from a concurrent clean-up, when it was there already.
    .onConflictDoUpdate({ target: fileBlobs.sha256, set: { sha256 } })
    .returning({ blobId: fileBlobs.id, size: fileBlobs.size });
  if (stored === undefined) {
    throw new Error('Storing a file returned no row');
  }
  return stored;
}

/**
 * Reads bytes.
 *
 * @param db - The database.
 * @param blobId - Where they are.
 * @returns The bytes. Throws when they are gone.
 */
export async function readBlob(db: Queries, blobId: string): Promise<Buffer> {
  const [row] = await db.select({ content: fileBlobs.content }).from(fileBlobs).where(eq(fileBlobs.id, blobId));
  if (row === undefined) {
    throw new Error(`No stored file has the id ${blobId}`);
  }
  return Buffer.from(row.content);
}

/**
 * Reads a skill's supporting file.
 *
 * @param db - The database.
 * @param skillId - The skill.
 * @param path - The file's path.
 * @returns The bytes, or null when there is no such file.
 */
export async function readFileAt(db: Queries, skillId: string, path: string): Promise<Buffer | null> {
  const [row] = await db
    .select({ content: fileBlobs.content })
    .from(skillFiles)
    .innerJoin(fileBlobs, eq(fileBlobs.id, skillFiles.blobId))
    .where(and(eq(skillFiles.skillId, skillId), eq(skillFiles.path, path)));
  return row === undefined ? null : Buffer.from(row.content);
}

/**
 * Deletes bytes no file and no version has any more.
 *
 * @param tx - The transaction.
 */
async function deleteUnusedBlobs(tx: Queries): Promise<void> {
  await tx.delete(fileBlobs).where(
    sql`not exists (select 1 from ${skillFiles} where ${skillFiles.blobId} = ${fileBlobs.id})
      and not exists (select 1 from ${skillVersionFiles} where ${skillVersionFiles.blobId} = ${fileBlobs.id})`,
  );
}

/**
 * Replaces a skill's file rows.
 *
 * @param tx - The transaction.
 * @param skillId - The skill.
 * @param entries - The files and folders it has now.
 */
async function writeEntries(tx: Queries, skillId: string, entries: TreeEntry[]): Promise<void> {
  await tx.delete(skillFiles).where(eq(skillFiles.skillId, skillId));
  if (entries.length > 0) {
    await tx
      .insert(skillFiles)
      .values(
        entries.map(({ path, blob, executable }) => ({ skillId, path, blobId: blob?.blobId ?? null, executable })),
      );
  }
}

/**
 * Replaces a skill's git link.
 *
 * @param tx - The transaction.
 * @param skillId - The skill.
 * @param source - The link; undefined for none.
 * @param now - When it is written.
 */
async function writeSource(tx: Queries, skillId: string, source: SkillSource | undefined, now: Date): Promise<void> {
  if (source === undefined) {
    await tx.delete(skillSources).where(eq(skillSources.skillId, skillId));
    return;
  }
  const syncedAt = new Date(source.syncedAt ?? Number.NaN);
  const values = {
    repo: source.repo,
    ref: source.ref ?? null,
    path: source.path ?? null,
    commit: source.commit ?? null,
    // An imported link is hand-written, so its date may be none.
    syncedAt: Number.isNaN(syncedAt.getTime()) ? null : syncedAt,
  };
  await tx
    .insert(skillSources)
    .values({ skillId, ...values })
    .onConflictDoUpdate({ target: skillSources.skillId, set: { ...values, updatedAt: now } });
}

/**
 * Stores a new skill.
 *
 * @param tx - The transaction.
 * @param skill - The skill.
 * @param now - When it is stored.
 * @param [isFilling] - Whether it fills the placeholder the migration made for its name: the first import only.
 * @returns Its id, or null, with nothing stored, when the name is taken. Another server may have taken it.
 */
export async function insertSkill(tx: Queries, skill: NewSkill, now: Date, isFilling = false): Promise<string | null> {
  const { name, format, description, body, tags, frontmatter, global, readOnly, change } = skill;
  const savedAt = skill.savedAt ?? now;
  const values = {
    format,
    description,
    body,
    tags,
    frontmatter,
    global,
    readOnly,
    change,
    savedAt,
    updatedAt: savedAt,
  };
  const insert = tx.insert(skills).values({ name, ...values });
  const [stored] = await (isFilling
    ? insert.onConflictDoUpdate({ target: skills.name, set: values })
    : insert.onConflictDoNothing({ target: skills.name })
  ).returning({ id: skills.id });
  if (stored === undefined) {
    return null;
  }
  await writeEntries(tx, stored.id, skill.entries);
  await writeSource(tx, stored.id, skill.source, now);
  return stored.id;
}

/**
 * Replaces a skill's content, keeping what it held as a version.
 *
 * @param tx - The transaction.
 * @param locked - The skill as it is.
 * @param next - What it is to hold.
 * @param change - What makes the new version.
 * @param now - When it is saved.
 * @param [keptVersions] - How many earlier versions are kept.
 */
export async function saveContent(
  tx: Transaction,
  locked: LockedSkill,
  next: SkillContent,
  change: SkillChange,
  now: Date,
  keptVersions = SKILL_VERSION_DEFAULTS.keptPerSkill,
): Promise<void> {
  const { row, content } = locked;
  const { id: skillId, version, savedAt } = row;
  const { entries: oldEntries, ...old } = content;
  const [kept] = await tx
    .insert(skillVersions)
    .values({ skillId, version, change: row.change, savedAt, ...old })
    .returning({ id: skillVersions.id });
  if (kept === undefined) {
    throw new Error(`Keeping version ${version} of skill "${row.name}" returned no row`);
  }
  if (oldEntries.length > 0) {
    await tx.insert(skillVersionFiles).values(
      oldEntries.map(({ path, blob, executable }) => ({
        versionId: kept.id,
        path,
        blobId: blob?.blobId ?? null,
        executable,
      })),
    );
  }
  const { entries, ...document } = next;
  await tx
    .update(skills)
    .set({ ...document, version: version + 1, change, savedAt: now })
    .where(eq(skills.id, skillId));
  if (isSameTree(oldEntries, entries) === false) {
    await writeEntries(tx, skillId, entries);
  }
  const expired = await tx
    .delete(skillVersions)
    .where(and(eq(skillVersions.skillId, skillId), lte(skillVersions.version, version - keptVersions)))
    .returning({ id: skillVersions.id });
  if (expired.length > 0) {
    await deleteUnusedBlobs(tx);
  }
}

/**
 * Changes a skill's settings, which no version holds.
 *
 * @param tx - The transaction.
 * @param skillId - The skill.
 * @param flags - The settings.
 * @param now - When they are written.
 */
export async function saveFlags(tx: Queries, skillId: string, flags: SkillFlags, now: Date): Promise<void> {
  await tx.update(skills).set({ global: flags.global, readOnly: flags.readOnly }).where(eq(skills.id, skillId));
  await writeSource(tx, skillId, flags.source, now);
}

/**
 * Renames a skill.
 *
 * @param db - The database.
 * @param skillId - The skill.
 * @param name - The new name, which must be free.
 */
export async function renameSkill(db: Queries, skillId: string, name: string): Promise<void> {
  await db.update(skills).set({ name }).where(eq(skills.id, skillId));
}

/**
 * Deletes a skill with its files, versions, usage and memberships.
 *
 * @param tx - The transaction.
 * @param skillId - The skill.
 */
export async function deleteSkill(tx: Queries, skillId: string): Promise<void> {
  await tx.delete(skills).where(eq(skills.id, skillId));
  await deleteUnusedBlobs(tx);
}

/**
 * Reads the files a kept version held.
 *
 * @param db - The database.
 * @param versionId - The version's id.
 * @returns Its entries.
 */
export async function readVersionEntries(db: Queries, versionId: string): Promise<TreeEntry[]> {
  const rows = await db
    .select({
      ownerId: skillVersionFiles.versionId,
      path: skillVersionFiles.path,
      blobId: skillVersionFiles.blobId,
      size: fileBlobs.size,
      executable: skillVersionFiles.executable,
    })
    .from(skillVersionFiles)
    .leftJoin(fileBlobs, eq(fileBlobs.id, skillVersionFiles.blobId))
    .where(eq(skillVersionFiles.versionId, versionId));
  return groupEntries(rows).get(versionId) ?? [];
}

/**
 * Reads one kept version of a skill.
 *
 * @param db - The database.
 * @param skillId - The skill.
 * @param version - The version.
 * @returns The version and what it held, or null when it is not kept.
 */
export async function readVersion(
  db: Queries,
  skillId: string,
  version: number,
): Promise<{ row: SkillVersionRow; content: SkillContent } | null> {
  const [row] = await db
    .select()
    .from(skillVersions)
    .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version)));
  if (row === undefined) {
    return null;
  }
  const { description, body, tags, frontmatter, format } = row;
  const entries = await readVersionEntries(db, row.id);
  return { row, content: { description, body, tags, frontmatter, format, entries } };
}

/**
 * Finds skills' ids.
 *
 * @param db - The database.
 * @param names - The names.
 * @returns The ids by name; a name no skill has is left out.
 */
export async function skillIds(db: Queries, names: readonly string[]): Promise<Map<string, string>> {
  if (names.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: skills.id, name: skills.name })
    .from(skills)
    .where(inArray(skills.name, [...names]));
  return new Map(rows.map((row) => [row.name, row.id]));
}

/**
 * Reads a skill as files: its document as an export writes it, and its supporting files' bytes.
 *
 * @param tx - The database, or a transaction in it, so the document and the files are of one moment.
 * @param skillId - The skill.
 * @returns The skill, or null when there is none.
 */
export async function readSkillBundle(tx: Queries, skillId: string): Promise<SkillBundle | null> {
  const [skill] = await readSkills(tx, skillId);
  if (skill === undefined) {
    return null;
  }
  const entries = await readSkillEntries(tx, skillId);
  const files: SkillBundle['files'] = [];
  for (const { path, blob, executable } of entries) {
    if (blob !== null) {
      files.push({ path, content: await readBlob(tx, blob.blobId), executable });
    }
  }
  return {
    name: skill.name,
    format: skill.format,
    document: serializeMarkdown(skill.frontmatter, skill.body),
    files,
    folders: entries.flatMap(({ path, blob }) => (blob === null ? [path] : [])),
  };
}

/**
 * Reads what tells whether each skill has changed, without its content: a content save moves its version, and any
 * other change (a rename, a flag, its link) its `updated_at`.
 *
 * @param db - The database.
 * @returns A stamp by skill id; two reads of a skill that has not changed give the same one.
 */
export async function readSkillStamps(db: Queries): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: skills.id, name: skills.name, version: skills.version, updatedAt: skills.updatedAt })
    .from(skills);
  return new Map(rows.map((row) => [row.id, `${row.name}@${row.version}@${row.updatedAt.toISOString()}`]));
}
