import { DEFAULT_PORT, type SkillToolMode } from '@mcp-skills/shared';
import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** The server's settings: one row, whose columns are the keys `settingsFileSchema` describes. */
export const settings = pgTable(
  'settings',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** Always true, and unique, so there is one row at most. */
    singleton: boolean('singleton').notNull().default(true),
    /** HTTP port. Env PORT wins. */
    port: integer('port').notNull().default(DEFAULT_PORT),
    /** The bearer token for /api and /mcp. Null until a token is generated. Env MCP_SKILLS_TOKEN wins. */
    authToken: text('auth_token'),
    authEnabled: boolean('auth_enabled').notNull().default(true),
    /** Whether agents may author skills over MCP. */
    authoringEnabled: boolean('authoring_enabled').notNull().default(true),
    /** Authoring tools left out of every MCP endpoint. */
    disabledAuthoringTools: jsonb('disabled_authoring_tools').$type<string[]>().notNull().default([]),
    skillToolMode: text('skill_tool_mode').$type<SkillToolMode>().notNull().default('per-skill'),
    httpLiveUpdates: boolean('http_live_updates').notNull().default(false),
    lanAdvertise: boolean('lan_advertise').notNull().default(false),
    /** When DATA_DIR/skills was imported; null until the first start that looks for it. */
    skillsImportedAt: timestamp('skills_imported_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('uq_settings_singleton').on(table.singleton),
    check('ck_settings_singleton', sql`${table.singleton}`),
    check('ck_settings_skill_tool_mode', sql`${table.skillToolMode} in ('per-skill', 'loader')`),
  ],
);

/** The settings row as read. */
export type SettingsRow = typeof settings.$inferSelect;
