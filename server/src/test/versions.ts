import { desc, eq } from 'drizzle-orm';
import { readVersion } from '../config/skill-records.ts';
import type { ConfigStore } from '../config/store.ts';
import type { DB } from '../db/database.ts';
import { skillVersions } from '../db/tables/skill-versions.ts';

/** A store, and the database it is over. */
interface Versioned {
  db: DB;
  store: ConfigStore;
}

/**
 * Lists the versions kept of a skill.
 *
 * @param temp - The store.
 * @param name - The skill.
 * @returns The versions before the current one, newest first, each with what made it.
 */
export function versionsOf({ db, store }: Versioned, name: string): Promise<{ version: number; change: string }[]> {
  return db
    .select({ version: skillVersions.version, change: skillVersions.change })
    .from(skillVersions)
    .where(eq(skillVersions.skillId, store.requireSkill(name).id))
    .orderBy(desc(skillVersions.version));
}

/**
 * Reads what a kept version held.
 *
 * @param temp - The store.
 * @param name - The skill.
 * @param version - The version.
 * @returns Its content; undefined when it is not kept.
 */
export async function versionOf({ db, store }: Versioned, name: string, version: number) {
  return (await readVersion(db, store.requireSkill(name).id, version))?.content;
}
