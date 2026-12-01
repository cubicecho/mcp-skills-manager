import { getTableName, is, sql, Table } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import type { DB } from '../db/database.ts';
import { openMemoryDatabase, type PgliteDatabase } from '../db/pglite.ts';
import * as dbSchema from '../db/schema.ts';

/** Every table, quoted for a statement that names them all. */
const TABLE_LIST = Object.values(dbSchema)
  .flatMap((value) => (is(value, Table) ? [`"${getTableName(value)}"`] : []))
  .join(', ');

// One database per file: booting one takes about a second.
let database: PgliteDatabase | undefined;

beforeAll(async () => {
  database = openMemoryDatabase();
  await database.ensureSchema();
});

afterAll(async () => {
  await database?.close();
});

/** The test file's database. */
export interface TestDb {
  /** Read it inside a test or a hook. */
  readonly db: DB;
}

/**
 * Gives each test in the enclosing `describe` the file's in-memory database, emptied.
 *
 * @returns The database.
 */
export function useTestDb(): TestDb {
  const testDb: TestDb = {
    get db() {
      if (database === undefined) {
        throw new Error('The test database is made in beforeAll');
      }
      return database.db;
    },
  };
  beforeEach(async () => {
    await testDb.db.execute(sql.raw(`TRUNCATE TABLE ${TABLE_LIST}`));
  });
  return testDb;
}
