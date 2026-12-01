import type { SkillToolMode } from '@mcp-skills/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** A named group of skills, served at /mcp/w/<slug>. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** Display name. */
    name: text('name').notNull(),
    /** The route segment at /mcp/w/<slug>. */
    slug: text('slug').notNull(),
    /** Off 404s the endpoint without deleting the workspace. */
    enabled: boolean('enabled').notNull().default(true),
    description: text('description'),
    /** Overrides `settings.skillToolMode`. Null inherits it. */
    skillToolMode: text('skill_tool_mode').$type<SkillToolMode>(),
    /** Counts its changes, its members' included, from 1. An edit carries the one it was based on. */
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('uq_workspaces_slug').on(table.slug),
    check('ck_workspaces_skill_tool_mode', sql`${table.skillToolMode} in ('per-skill', 'loader')`),
  ],
);

/** A workspace row as read. */
export type WorkspaceRow = typeof workspaces.$inferSelect;
