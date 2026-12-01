import { id } from '@cubicecho/server-kit/columns';
import { boolean, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.ts';

/**
 * The OIDC providers people sign in with: `@better-auth/sso`'s model with the pairing plugin's columns, written only by
 * the plugin. It holds client secrets, so it is never served.
 */
export const ssoProviders = pgTable(
  'sso_providers',
  {
    id: id(),
    issuer: text('issuer').notNull(),
    /** JSON as @better-auth/sso reads it, client secret included. */
    oidcConfig: text('oidc_config'),
    samlConfig: text('saml_config'),
    /** Always null: a provider is the server's, not a user's. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    organizationId: text('organization_id'),
    domain: text('domain').notNull(),
    domainVerified: boolean('domain_verified'),
    /** What its sign-in button says. */
    name: text('name'),
    /** `env` or `paired`. */
    source: text('source'),
    registrationAccessToken: text('registration_access_token'),
    registrationClientUri: text('registration_client_uri'),
  },
  (table) => [
    uniqueIndex('uq_sso_providers_provider_id').on(table.providerId),
    index('idx_sso_providers_user_id').on(table.userId),
  ],
);
