import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { PAGE_DEFAULTS } from '@mcp-skills/shared';
import { parse, print, separateOperations, validate } from 'graphql';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { useTempStore } from '../test/temp-store.ts';
import { createSchema } from './build-schema.ts';

const OPERATIONS = path.resolve(import.meta.dirname, '../../../app/src/lib/operations.graphql');
const document = parse(readFileSync(OPERATIONS, 'utf8'));
/** Each operation with its fragments, by name. */
const operations = Object.entries(separateOperations(document));

/** The pages the web app asks for, by operation. */
const PAGES: Readonly<Record<string, number>> = {
  Skills: PAGE_DEFAULTS.skills,
  SkillVersions: PAGE_DEFAULTS.versions,
  Workspaces: PAGE_DEFAULTS.workspaces,
  WorkspaceSkills: PAGE_DEFAULTS.memberships,
};

const ID = '01980000-0000-7000-8000-000000000000';

describe("the web app's operations", () => {
  const temp = useTempStore();
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    vi.stubEnv('SECURE_LOCAL_NET', 'true');
    app = createApp({ db: temp.db, store: temp.store, port: 4321, appDistDir: `${temp.dir}/no-app` });
    return () => vi.unstubAllEnvs();
  });

  it('are all valid', () => {
    expect(validate(createSchema(temp.db), document)).toEqual([]);
  });

  it('are within the limits, at the page sizes it asks for', async () => {
    const queries = operations.map(([name, query]) => ({ name, query: print(query) }));
    expect(queries.map(({ name }) => name)).toEqual(expect.arrayContaining(Object.keys(PAGES)));
    for (const { name, query } of queries.filter((operation) => /^query /m.test(operation.query))) {
      const limit = PAGES[name];
      const variables = { id: ID, name: 'x', path: 'x', version: 1, limit };
      const { body } = await request(app).post('/graphql').send({ query, variables });
      const codes = (body.errors ?? []).map((error: { extensions: { code: string } }) => error.extensions.code);
      // The skill asked for does not exist; a limit would refuse it before that was known.
      expect([name, codes.filter((code: string) => code !== 'NOT_FOUND')]).toEqual([name, []]);
    }
    expect(Math.max(...Object.values(PAGES))).toBeLessThanOrEqual(OPERATION_LIMIT_DEFAULTS.maxPageSize);
  });

  it('read a list longer than a page whole, by cursor', async () => {
    const count = 7;
    for (let index = 0; index < count; index += 1) {
      await temp.store.createSkill({ name: `skill-${index}`, description: '', body: '' });
    }
    const query = print(separateOperations(document).Skills ?? document);
    const names: string[] = [];
    let after: string | null = null;
    do {
      const { body } = await request(app)
        .post('/graphql')
        .send({ query, variables: { limit: 3, after } });
      const rows: { name: string; cursor: string }[] = body.data.skills;
      names.push(...rows.map((row) => row.name));
      after = rows.length < 3 ? null : (rows.at(-1)?.cursor ?? null);
    } while (after !== null);
    expect(names).toEqual(
      temp.store
        .getSkills()
        .map(({ name }) => name)
        .sort(),
    );
  });
});
