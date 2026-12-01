import { id, moment, timestamps } from '@cubicecho/server-kit/columns';
import { index, pgTable, text } from 'drizzle-orm/pg-core';

/** A pending sign-in: its state, or the hash of the one-time token it ends in, until spent or expired. Owned by better-auth. */
export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: moment('expires_at').notNull(),
    ...timestamps(),
  },
  (table) => [index('idx_verifications_identifier').on(table.identifier)],
);
