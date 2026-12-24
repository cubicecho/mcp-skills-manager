import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { useTestDb } from '../test/test-db.ts';
import { MIGRATIONS_FOLDER } from './database.ts';

const MIGRATION = path.join(MIGRATIONS_FOLDER, '20261224025429_skill_names_without_dots/migration.sql');

describe('the migration that takes the dots out of skill names', () => {
  const temp = useTestDb();

  /** Stores skills of the given names, then migrates them. Returns each one's new name by its old one. */
  async function migrate(names: string[]): Promise<Record<string, string>> {
    for (const name of names) {
      await temp.db.execute(sql`insert into skills (name, description) values (${name}, ${name})`);
    }
    await temp.db.execute(sql.raw(await readFile(MIGRATION, 'utf8')));
    const rows = await temp.db.select({ before: sql<string>`description`, after: sql<string>`name` }).from(sql`skills`);
    return Object.fromEntries(rows.map(({ before, after }) => [before, after]));
  }

  it('turns dots into underscores, and leaves other names alone', async () => {
    expect(await migrate(['commit.messages', 'pdf-forms', 'a_b'])).toEqual({
      'commit.messages': 'commit_messages',
      'pdf-forms': 'pdf-forms',
      a_b: 'a_b',
    });
  });

  it('numbers a name that is taken', async () => {
    expect(await migrate(['a.b.c', 'a.b_c', 'a_b.c', 'a_b_c', 'x.y', 'x_y', 'x_y__2'])).toEqual({
      a_b_c: 'a_b_c',
      'a.b.c': 'a_b_c__2',
      'a.b_c': 'a_b_c__3',
      'a_b.c': 'a_b_c__4',
      x_y: 'x_y',
      x_y__2: 'x_y__2',
      'x.y': 'x_y__3',
    });
  });

  it('keeps a numbered name within 64 characters', async () => {
    const tail = 'x'.repeat(62);
    const renamed = await migrate([`a.${tail}`, `a_${tail}`]);
    expect(renamed[`a.${tail}`]).toBe(`a_${'x'.repeat(59)}__2`);
  });

  it('keeps the skill’s id, version, files, usage and place in a workspace', async () => {
    const id = '01980000-0000-7000-8000-000000000001';
    await temp.db.execute(sql`insert into skills (id, name, version) values (${id}, 'a.b', 4)`);
    await temp.db.execute(sql`insert into skill_files (skill_id, path) values (${id}, 'refs')`);
    await temp.db.execute(sql`insert into skill_usage (skill_id, count) values (${id}, 7)`);
    await temp.db.execute(sql`insert into workspaces (name, slug) values ('Team', 'v1.2')`);
    await temp.db.execute(
      sql`insert into workspace_skills (workspace_id, skill_id, position) select id, ${id}, 0 from workspaces`,
    );
    await migrate([]);
    const [row] = await temp.db
      .select({
        id: sql<string>`s.id`,
        name: sql<string>`s.name`,
        version: sql<number>`s.version`,
        path: sql<string>`f.path`,
        count: sql<number>`u.count`,
        slug: sql<string>`w.slug`,
      })
      .from(
        sql`skills s join skill_files f on f.skill_id = s.id join skill_usage u on u.skill_id = s.id
          join workspace_skills m on m.skill_id = s.id join workspaces w on w.id = m.workspace_id`,
      );
    expect(row).toEqual({ id, name: 'a_b', version: 4, path: 'refs', count: 7, slug: 'v1.2' });
  });
});
