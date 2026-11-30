import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { fileBlobs } from './file-blobs.ts';
import { skillVersions } from './skill-versions.ts';

/** A supporting file or folder of a kept version, as `skill_files` had it. */
export const skillVersionFiles = pgTable(
  'skill_version_files',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    versionId: uuid('version_id')
      .notNull()
      .references(() => skillVersions.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    /** The file's bytes; null for a folder. */
    blobId: uuid('blob_id').references(() => fileBlobs.id),
    /** Whether an export marks it executable. */
    executable: boolean('executable').notNull().default(false),
  },
  (table) => [
    uniqueIndex('uq_skill_version_files_version_id_path').on(table.versionId, table.path),
    index('idx_skill_version_files_blob_id').on(table.blobId),
  ],
);
