import { sql } from 'drizzle-orm';
import { pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { skills } from './skills.ts';

/** The git folder a skill is linked to, and what its last sync fetched. */
export const skillSources = pgTable(
  'skill_sources',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    repo: text('repo').notNull(),
    /** Branch or tag; null for the repo's default branch. */
    ref: text('ref'),
    /** Folder inside the repo; null for its root. */
    path: text('path'),
    /** Commit of the last sync; null when an imported link names none. */
    commit: text('commit'),
    /** When the last sync was; null when an imported link names none. */
    syncedAt: timestamp('synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [uniqueIndex('uq_skill_sources_skill_id').on(table.skillId)],
);
