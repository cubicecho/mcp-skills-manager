import { sql } from 'drizzle-orm';
import { bytea, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** A supporting file's bytes, held once however many files and versions have them. */
export const fileBlobs = pgTable(
  'file_blobs',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** SHA-256 of the content, in hex. */
    sha256: text('sha256').notNull(),
    content: bytea('content').notNull(),
    /** Bytes of the content. */
    size: integer('size').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_file_blobs_sha256').on(table.sha256)],
);
