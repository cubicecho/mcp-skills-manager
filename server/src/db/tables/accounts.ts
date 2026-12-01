import { id, moment, timestamps } from '@cubicecho/server-kit/columns';
import { index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.ts';

/** How a person is known at a provider. Owned by better-auth. The tokens a provider sends are not kept. */
export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The person's id at the provider. */
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: moment('access_token_expires_at'),
    refreshTokenExpiresAt: moment('refresh_token_expires_at'),
    scope: text('scope'),
    /** Always null: nobody signs in with a password. */
    password: text('password'),
    ...timestamps(),
  },
  (table) => [
    index('idx_accounts_user_id').on(table.userId),
    uniqueIndex('uq_accounts_provider_id_account_id').on(table.providerId, table.accountId),
  ],
);
