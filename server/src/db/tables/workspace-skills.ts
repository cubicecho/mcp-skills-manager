import { sql } from 'drizzle-orm';
import { index, integer, pgTable, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { skills } from './skills.ts';
import { workspaces } from './workspaces.ts';

/** A skill's place in a workspace. */
export const workspaceSkills = pgTable(
  'workspace_skills',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    /** Its place in the workspace's list, from 0. */
    position: integer('position').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_workspace_skills_workspace_id_skill_id').on(table.workspaceId, table.skillId),
    index('idx_workspace_skills_skill_id').on(table.skillId),
  ],
);
