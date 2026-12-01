import { id, moment, timestamps } from '@cubicecho/server-kit/columns';
import { boolean, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

/**
 * An API key of an agent, an MCP client or a script. Owned by better-auth's api-key plugin. Only the key's hash is
 * stored, and deleting the row revokes it.
 */
export const apikeys = pgTable(
  'apikeys',
  {
    id: id(),
    /** The plugin's configuration it was made under. There is only `default`. */
    configId: text('config_id').notNull().default('default'),
    /** What whoever made it called it. */
    name: text('name'),
    /** Its first characters, to tell keys apart. */
    start: text('start'),
    prefix: text('prefix'),
    /** Its SHA-256, which a presented key is looked up by. */
    key: text('key').notNull(),
    /** The user who made it; no foreign key, as the skills command's passing key has no user. */
    referenceId: text('reference_id').notNull(),
    refillInterval: integer('refill_interval'),
    refillAmount: integer('refill_amount'),
    lastRefillAt: moment('last_refill_at'),
    enabled: boolean('enabled').notNull().default(true),
    rateLimitEnabled: boolean('rate_limit_enabled').notNull().default(false),
    rateLimitTimeWindow: integer('rate_limit_time_window'),
    rateLimitMax: integer('rate_limit_max'),
    requestCount: integer('request_count').notNull().default(0),
    remaining: integer('remaining'),
    /** When it last let a request in. */
    lastRequest: moment('last_request'),
    /** Null for a key that never expires. */
    expiresAt: moment('expires_at'),
    permissions: text('permissions'),
    metadata: text('metadata'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('uq_apikeys_key').on(table.key),
    index('idx_apikeys_reference_id').on(table.referenceId),
    index('idx_apikeys_config_id').on(table.configId),
  ],
);

/** An API key row as read. */
export type ApiKeyRow = typeof apikeys.$inferSelect;
