import { id, timestamps } from '@cubicecho/server-kit/columns';
import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

/** What a person may do. Both run the server; only an admin may change how people sign in. */
export const Role = { Admin: 'admin', User: 'user' } as const;
/** One of {@link Role}. */
export type Role = (typeof Role)[keyof typeof Role];

/** A person who signs in to the web app. Owned by better-auth, except for `role`. */
export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name'),
    /** Whether a provider vouched for the address. */
    emailVerified: boolean('email_verified').notNull().default(false),
    /** A picture, from the provider's profile. */
    image: text('image'),
    /** The first person to sign in is made an admin. */
    role: text('role', { enum: [Role.Admin, Role.User] })
      .notNull()
      .default(Role.User),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('uq_users_email').on(table.email),
    check('ck_users_role', sql`${table.role} in ('admin', 'user')`),
  ],
);
