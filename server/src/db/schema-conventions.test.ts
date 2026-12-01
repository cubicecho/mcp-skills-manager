import { is, SQL } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as dbSchema from './schema.ts';

// Fails when a table breaks a rule of cubicecho_backend's database.md. Nothing else would say so.

/** Tables with no id of their own, and why: each is derived data. */
const DERIVED: Record<string, string> = {};

/** What an id column's default is. */
const UUID_V7_DEFAULT = 'uuidv7()';
/** The fewest columns a join table's key can have: one for each end. */
const JOIN_KEY_COLUMNS = 2;

type TableConfig = ReturnType<typeof getTableConfig>;
type Column = TableConfig['columns'][number];

const dialect = new PgDialect();
// Widened, so a schema that also exports types still narrows to its tables.
const exported: unknown[] = Object.values(dbSchema);
const configs = exported.flatMap((value) => (is(value, PgTable) ? [getTableConfig(value)] : []));
const tables = configs.map((config): [string, TableConfig] => [config.name, config]);
const entities = tables.filter(([name, config]) => isJoinTable(config) === false && name in DERIVED === false);

/**
 * Whether a table only links others: its primary key is its foreign keys.
 *
 * @param config - The table.
 * @returns true for a join table.
 */
function isJoinTable(config: TableConfig): boolean {
  const keyColumns = config.primaryKeys.at(0)?.columns ?? [];
  const references = foreignKeyColumns(config).flat();
  return keyColumns.length >= JOIN_KEY_COLUMNS && keyColumns.every((column) => references.includes(column.name));
}

/**
 * Lists the columns of each foreign key.
 *
 * @param config - The table.
 * @returns One list of column names per key.
 */
function foreignKeyColumns(config: TableConfig): string[][] {
  return config.foreignKeys.map((key) => key.reference().columns.map((column) => column.name));
}

/**
 * Renders a column's database default.
 *
 * @param column - The column.
 * @returns Its SQL, or undefined when it has none or it is a plain value.
 */
function defaultSql(column: Column | undefined): string | undefined {
  return is(column?.default, SQL) ? dialect.sqlToQuery(column.default).sql : undefined;
}

/**
 * Lists the columns a lookup can use an index for: those that come first in one.
 *
 * @param config - The table.
 * @returns Column names. A partial index does not count, since it misses rows.
 */
function leadingColumns(config: TableConfig): Set<string | undefined> {
  const wholeIndexes = config.indexes.filter((index) => index.config.where === undefined);
  return new Set([
    ...wholeIndexes.map((index) => {
      const [first] = index.config.columns;
      // An index on an expression has no column name.
      return first !== undefined && 'name' in first ? first.name : undefined;
    }),
    ...config.primaryKeys.map((key) => key.columns[0]?.name),
    ...config.columns.filter((column) => column.primary || column.isUnique).map((column) => column.name),
  ]);
}

describe('schema conventions', () => {
  it.each(entities)('%s has a UUIDv7 id', (_name, config) => {
    const id = config.columns.find((column) => column.name === 'id');
    expect(id?.primary).toBe(true);
    expect(id?.getSQLType()).toBe('uuid');
    expect(defaultSql(id)).toBe(UUID_V7_DEFAULT);
  });

  it.each(tables)('%s keeps a time zone with every timestamp', (_name, config) => {
    const types = config.columns.map((column) => column.getSQLType());
    expect(types.filter((type) => type.startsWith('timestamp') && type.endsWith('with time zone') === false)).toEqual(
      [],
    );
  });

  it.each(tables)('%s has an index for every foreign key', (_name, config) => {
    const indexed = leadingColumns(config);
    const firstColumns = foreignKeyColumns(config).map(([first]) => first);
    expect(firstColumns.filter((column) => indexed.has(column) === false)).toEqual([]);
  });
});
