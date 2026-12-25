import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { useTestDb } from '../test/test-db.ts';
import { MIGRATIONS_FOLDER } from './database.ts';

const MIGRATION = path.join(MIGRATIONS_FOLDER, '20261225004534_workspace_slugs_without_dots/migration.sql');

describe('the migration that takes the dots out of workspace slugs', () => {
  const temp = useTestDb();

  /** Stores workspaces of the given slugs, then migrates them. Returns each one's new slug by its old one. */
  async function migrate(slugs: string[]): Promise<Record<string, string>> {
    for (const slug of slugs) {
      await temp.db.execute(sql`insert into workspaces (name, slug) values (${slug}, ${slug})`);
    }
    await temp.db.execute(sql.raw(await readFile(MIGRATION, 'utf8')));
    const rows = await temp.db.select({ before: sql<string>`name`, after: sql<string>`slug` }).from(sql`workspaces`);
    return Object.fromEntries(rows.map(({ before, after }) => [before, after]));
  }

  it('turns dots into underscores, and leaves other slugs alone', async () => {
    expect(await migrate(['v1.2', 'back-end', 'a_b'])).toEqual({ 'v1.2': 'v1_2', 'back-end': 'back-end', a_b: 'a_b' });
  });

  it('numbers a slug that is taken', async () => {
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

  it('keeps a numbered slug within 64 characters', async () => {
    const tail = 'x'.repeat(62);
    const renamed = await migrate([`a.${tail}`, `a_${tail}`]);
    expect(renamed[`a.${tail}`]).toBe(`a_${'x'.repeat(59)}__2`);
  });

  it('keeps the workspace’s id, version, settings and members', async () => {
    const id = '01980000-0000-7000-8000-000000000001';
    await temp.db.execute(
      sql`insert into workspaces (id, name, slug, enabled, description, skill_tool_mode, version)
        values (${id}, 'Team', 'team.docs', false, 'Docs', 'loader', 4)`,
    );
    await temp.db.execute(sql`insert into skills (name) values ('guide')`);
    await temp.db.execute(
      sql`insert into workspace_skills (workspace_id, skill_id, position) select ${id}, id, 0 from skills`,
    );
    await migrate([]);
    const [row] = await temp.db
      .select({
        id: sql<string>`w.id`,
        name: sql<string>`w.name`,
        slug: sql<string>`w.slug`,
        enabled: sql<boolean>`w.enabled`,
        description: sql<string>`w.description`,
        skillToolMode: sql<string>`w.skill_tool_mode`,
        version: sql<number>`w.version`,
        skill: sql<string>`s.name`,
      })
      .from(sql`workspaces w join workspace_skills m on m.workspace_id = w.id join skills s on s.id = m.skill_id`);
    expect(row).toEqual({
      id,
      name: 'Team',
      slug: 'team_docs',
      enabled: false,
      description: 'Docs',
      skillToolMode: 'loader',
      version: 4,
      skill: 'guide',
    });
  });
});
