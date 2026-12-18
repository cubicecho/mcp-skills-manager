import { LISTEN_DEFAULTS, type SkillToolMode } from '@mcp-skills/shared';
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
    port: integer('port').notNull().default(LISTEN_DEFAULTS.port),
    /** Whether agents may author skills over MCP. */
    authoringEnabled: boolean('authoring_enabled').notNull().default(true),
    /** Authoring tools left out of every MCP endpoint. */
    disabledAuthoringTools: jsonb('disabled_authoring_tools').$type<string[]>().notNull().default([]),
    skillToolMode: text('skill_tool_mode').$type<SkillToolMode>().notNull().default('per-skill'),
    httpLiveUpdates: boolean('http_live_updates').notNull().default(false),
    lanAdvertise: boolean('lan_advertise').notNull().default(false),
    /** Whether `search_skills` returns the best match's whole skill when it clearly outranks the rest. */
    searchAutoLoad: boolean('search_auto_load').notNull().default(false),
    /** Whether a loader endpoint sends MCP instructions to search it first. */
    loaderInstructions: boolean('loader_instructions').notNull().default(true),
    /** When an older version's skills folder was imported; left by 5.x's first release, now always null. */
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
