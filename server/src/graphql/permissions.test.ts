import { describe, expect, it } from 'vitest';
import { useTestDb } from '../test/test-db.ts';
import { createSchema } from './build-schema.ts';
import { permissions } from './permissions.ts';

describe('permissions', () => {
  const database = useTestDb();

  it.each(['Query', 'Mutation', 'Subscription'] as const)(
    'has a rule of its own for every %s, and for no other',
    (root) => {
      const type = createSchema(database.db).getRootType(root.toLowerCase() as never);
      const fields = Object.keys(type?.getFields() ?? {}).sort();
      expect(fields.length).toBeGreaterThan(0);
      const { '*': _rest, ...ruled } = permissions[root];
      expect(Object.keys(ruled).sort()).toEqual(fields);
    },
  );
});
