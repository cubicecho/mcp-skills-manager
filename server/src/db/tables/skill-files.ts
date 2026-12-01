import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { fileBlobs } from './file-blobs.ts';
import { skills } from './skills.ts';

/** A supporting file of a skill, or a folder of it that was made on its own. */
export const skillFiles = pgTable(
  'skill_files',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    /** Relative to the skill's folder, with `/` separators. */
    path: text('path').notNull(),
    /** The file's bytes; null for a folder. */
    blobId: uuid('blob_id').references(() => fileBlobs.id),
    /** Whether an export marks it executable. */
    executable: boolean('executable').notNull().default(false),
  },
  (table) => [
    uniqueIndex('uq_skill_files_skill_id_path').on(table.skillId, table.path),
    index('idx_skill_files_blob_id').on(table.blobId),
  ],
);
