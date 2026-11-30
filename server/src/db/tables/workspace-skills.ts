import { sql } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { workspaces } from './workspaces.ts';

/**
 * A skill's place in a workspace. Skills are files, so the skill is named rather than referenced: a name no skill has
 * is kept until the workspace is next saved, as a skill may come back.
 */
export const workspaceSkills = pgTable(
  'workspace_skills',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    skillName: text('skill_name').notNull(),
    /** Its place in the workspace's list, from 0. */
    position: integer('position').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_workspace_skills_workspace_id_skill_name').on(table.workspaceId, table.skillName)],
);
