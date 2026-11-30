import { sql } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** How often one skill's body was loaded over MCP. Skills are files, so the skill is named rather than referenced. */
export const skillUsage = pgTable(
  'skill_usage',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    skillName: text('skill_name').notNull(),
    count: integer('count').notNull().default(0),
    /** Null when it was never loaded. */
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('uq_skill_usage_skill_name').on(table.skillName)],
);
