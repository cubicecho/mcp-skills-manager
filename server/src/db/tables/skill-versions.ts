import type { SkillChange, SkillFormat } from '@mcp-skills/shared';
import { sql } from 'drizzle-orm';
import { check, integer, json, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { skills } from './skills.ts';

/** A skill's content as a save found it, kept so it can be read and restored. */
export const skillVersions = pgTable(
  'skill_versions',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    format: text('format').$type<SkillFormat>().notNull(),
    description: text('description').notNull(),
    body: text('body').notNull(),
    tags: jsonb('tags').$type<string[]>().notNull(),
    frontmatter: json('frontmatter').$type<Record<string, unknown>>().notNull(),
    /** What made it. */
    change: text('change').$type<SkillChange>().notNull(),
    /** When it was made. */
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_skill_versions_skill_id_version').on(table.skillId, table.version),
    check('ck_skill_versions_format', sql`${table.format} in ('file', 'dir')`),
  ],
);

/** A version row as read. */
export type SkillVersionRow = typeof skillVersions.$inferSelect;
