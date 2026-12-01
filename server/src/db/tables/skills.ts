import type { SkillChange, SkillFormat } from '@mcp-skills/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, json, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** A skill as it stands. Its supporting files are in `skill_files`, and the versions before it in `skill_versions`. */
export const skills = pgTable(
  'skills',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** The slug clients know it by. A rename changes it, and nothing references it. */
    name: text('name').notNull(),
    /** Whether an export is one `<name>.md` or a folder with a SKILL.md. */
    format: text('format').$type<SkillFormat>().notNull().default('file'),
    description: text('description').notNull().default(''),
    /** The Markdown under the frontmatter. */
    body: text('body').notNull().default(''),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    /** Frontmatter keys no column holds, in their order, which `jsonb` would lose. */
    frontmatter: json('frontmatter').$type<Record<string, unknown>>().notNull().default({}),
    /** Whether the root /mcp endpoint serves it. */
    global: boolean('global').notNull().default(true),
    /** Whether agents are barred from changing it. */
    readOnly: boolean('read_only').notNull().default(false),
    /** Counts its content's saves, from 1. An edit carries the one it was based on. */
    version: integer('version').notNull().default(1),
    /** What made the current version. */
    change: text('change').$type<SkillChange>().notNull().default('created'),
    /** When the current version was made. */
    savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('uq_skills_name').on(table.name),
    check('ck_skills_format', sql`${table.format} in ('file', 'dir')`),
  ],
);

/** A skill row as read. */
export type SkillRow = typeof skills.$inferSelect;
