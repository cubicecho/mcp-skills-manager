import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { ConfigStore, type ConfigStoreOptions } from '../config/store.ts';
import type { DB } from '../db/database.ts';
import { useTestDb } from './test-db.ts';

/** The store a test is running against, and what it reads and writes. */
export interface TempStore {
  /** Absolute path of the test's own temp directory, for what it writes beside the store. */
  dir: string;
  /** The test's database, empty before the store's first start. */
  db: DB;
  /** A store over `db`, already initialised. */
  store: ConfigStore;
}

/**
 * Gives each test in the enclosing `describe` a fresh store over its own temp data directory and an
 * empty database, and closes the store and removes the directory afterwards.
 *
 * @param [options] - Passed to the store, e.g. a fake `fetchSource`.
 * @returns The current test's store, database and directory, replaced before each test.
 *
 * @remarks
 * Call it in the `describe` body; read `dir`, `db` and `store` inside the tests.
 */
export function useTempStore(options?: Pick<ConfigStoreOptions, 'fetchSource'>): TempStore {
  // Filled in before each test; nothing reads it earlier.
  const temp = {} as TempStore;
  const database = useTestDb();

  beforeEach(async () => {
    temp.dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-test-'));
    temp.db = database.db;
    temp.store = new ConfigStore({ ...options, db: temp.db });
    await temp.store.init();
  });

  afterEach(async () => {
    await temp.store.close();
    await rm(temp.dir, { recursive: true, force: true });
  });

  return temp;
}
