import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OPERATION_LIMIT_DEFAULTS } from '@cubicecho/server-kit/graphql';
import { PAGE_DEFAULTS } from '@mcp-skills/shared';
import { parse, print, separateOperations, validate } from 'graphql';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../http/app.ts';
import { bearer, signInDeps, signInPerson } from '../test/sign-in.ts';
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

describe("the web app's operations", () => {
  const temp = useTempStore();
  let app: ReturnType<typeof createApp>;
  let authorization: string;

  beforeEach(async () => {
    const signIn = signInDeps(temp.db);
    authorization = bearer((await signInPerson(signIn.auth)).token);
    app = createApp({ db: temp.db, store: temp.store, port: 4321, appDistDir: `${temp.dir}/no-app`, ...signIn });
  });

  it('are all valid', () => {
    expect(validate(createSchema(temp.db), document)).toEqual([]);
  });

  it('are answered, and within the limits, at the page sizes it asks for', async () => {
    const { id } = await temp.store.createSkill({ name: 'notes', description: '', body: 'one' });
    await temp.store.writeSupportingFile('notes', 'a.md', Buffer.from('a'));
    const queries = operations.map(([name, query]) => ({ name, query: print(query) }));
    expect(queries.map(({ name }) => name)).toEqual(expect.arrayContaining(Object.keys(PAGES)));
    for (const { name, query } of queries.filter((operation) => /^query /m.test(operation.query))) {
      const limit = PAGES[name];
      const variables = { id, name: 'notes', path: 'a.md', version: 1, limit };
      const { body } = await request(app)
        .post('/graphql')
        .set('Authorization', authorization)
        .send({ query, variables });
      expect([name, body.errors]).toEqual([name, undefined]);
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
        .set('Authorization', authorization)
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
