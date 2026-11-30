import { sql } from 'drizzle-orm';
import { integer, pgTable, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { skills } from './skills.ts';

/** How often one skill's body was loaded over MCP. */
export const skillUsage = pgTable(
  'skill_usage',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    count: integer('count').notNull().default(0),
    /** Null when it was never loaded. */
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('uq_skill_usage_skill_id').on(table.skillId)],
);
