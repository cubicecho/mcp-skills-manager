import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { authoringToolNameSchema } from '@mcp-skills/shared';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConfigStore } from '../config/store.ts';
import { useTempStore } from '../test/temp-store.ts';
import { firstText } from '../test/tool-result.ts';
import { buildAuthoringTools } from './authoring-tools.ts';
import { versionNote } from './skill-render.ts';
import { createSkillServer } from './skill-server.ts';

/** Wire a Client to a skill server for the given endpoint (root, or a workspace). */
async function connect(store: ConfigStore, workspaceSlug?: string): Promise<Client> {
  const getSkills = workspaceSlug
    ? () => {
        const workspace = store.getWorkspace(workspaceSlug);
        return workspace ? store.getSkillsForWorkspace(workspace) : [];
      }
    : () => store.getGlobalSkills();
  const server = createSkillServer({ label: workspaceSlug ?? 'all', getSkills, authoring: { store, workspaceSlug } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** One call an agent might make. */
type Attempt = { name: string; arguments: Record<string, unknown> };

/**
 * The authoring tools left out of the mutating attempts: two change no existing skill, and sync_skill only works
 * on a git-linked skill, so it has its own tests.
 */
const NON_MUTATING_TOOLS = ['create_skill', 'read_skill_file', 'sync_skill'];

/**
 * Builds a call to every tool that changes an existing skill, for a skill holding a body passage and a file.
 * @param skill - The skill to aim at.
 * @param passage - Text present in its body.
 * @param file - A supporting file it holds.
 * @returns The attempts; they cover every mutating authoring tool, which the function asserts.
 */
function mutatingAttempts(skill: string, passage: string, file: string): Attempt[] {
  const attempts: Attempt[] = [
    { name: 'update_skill', arguments: { name: skill, body: 'hacked' } },
    { name: 'update_skill', arguments: { name: skill, global: false } },
    { name: 'edit_skill', arguments: { name: skill, edits: [{ old_text: passage, new_text: 'hacked' }] } },
    { name: 'edit_skill', arguments: { name: skill, path: file, edits: [{ old_text: 'notes', new_text: 'hacked' }] } },
    { name: 'rename_skill', arguments: { name: skill, new_name: 'renamed-away' } },
    { name: 'delete_skill', arguments: { name: skill } },
    { name: 'write_skill_file', arguments: { skill, path: file, content: 'hacked' } },
    { name: 'write_skill_file', arguments: { skill, path: 'new.md', content: 'new' } },
    { name: 'create_skill_folder', arguments: { skill, path: 'extra' } },
    { name: 'move_skill_file', arguments: { skill, from: file, to: 'moved.md' } },
    { name: 'delete_skill_file', arguments: { skill, path: file } },
  ];
  const mutating = authoringToolNameSchema.options.filter((name) => NON_MUTATING_TOOLS.includes(name) === false);
  expect([...new Set(attempts.map((attempt) => attempt.name))].sort()).toEqual([...mutating].sort());
  return attempts;
}

describe('MCP authoring tools', () => {
  /** What a tool answers beside a skill's change: its version and id. */
  const noteOf = (name: string): string => versionNote(temp.store.requireSkill(name));

  it('refuses a change aimed by id at a skill whose name another one has by now, with every tool', async () => {
    const { store } = temp;
    await store.createSkill({ name: 'notes', description: '', body: 'first', format: 'dir' });
    const { id, version } = store.requireSkill('notes');
    await store.deleteSkill('notes');
    await store.createSkill({ name: 'notes', description: '', body: 'second passage', format: 'dir' });
    await store.writeSupportingFile('notes', 'a.md', Buffer.from('notes'));
    await connect(store).then(async (client) => {
      const before = store.requireSkill('notes');
      for (const attempt of mutatingAttempts('notes', 'passage', 'a.md')) {
        const refused = await client.callTool({ ...attempt, arguments: { ...attempt.arguments, skill_id: id } });
        expect([attempt.name, refused.isError]).toEqual([attempt.name, true]);
        expect(firstText(refused)).toContain(`has the id ${id}`);
      }
      const stale = { name: 'notes', body: 'third', base_version: version, skill_id: id };
      expect((await client.callTool({ name: 'update_skill', arguments: stale })).isError).toBe(true);
      expect(store.requireSkill('notes')).toBe(before);
    });
  });

  it('answers the id wherever it answers the version, and takes it back', async () => {
    const client = await connect(temp.store);
    const created = await client.callTool({ name: 'create_skill', arguments: { name: 'notes', body: 'one' } });
    const { id } = temp.store.requireSkill('notes');
    expect(firstText(created)).toContain(`version 1; id ${id}`);
    expect(firstText(await client.callTool({ name: 'list_skills' }))).toContain(`version 1; id ${id}`);
    const update = { name: 'notes', body: 'two', base_version: 1, skill_id: id };
    const updated = await client.callTool({ name: 'update_skill', arguments: update });
    expect(firstText(updated)).toContain(`version 2; id ${id}`);
    const file = { skill: 'notes', path: 'a.md', content: 'a', base_version: 2, skill_id: id };
    expect(firstText(await client.callTool({ name: 'write_skill_file', arguments: file }))).toContain(
      `version 3; id ${id}`,
    );
  });

  /** What the fake repo holds: tests change it to stand in for a new upstream commit. */
  const upstream = { body: 'upstream', commit: 'c1' };
  // The store seeds getting-started and the examples workspace.
  const temp = useTempStore({
    // Stands in for git: every source resolves to the same tiny skill folder.
    fetchSource: async (_source, destDir) => {
      await writeFile(path.join(destDir, 'SKILL.md'), `---\nname: upstream\n---\n\n${upstream.body}\n`);
      await writeFile(path.join(destDir, 'notes.md'), 'notes');
      return { commit: upstream.commit };
    },
  });
  beforeEach(() => {
    upstream.body = 'upstream';
    upstream.commit = 'c1';
  });

  it('advertises authoring tools on the root endpoint', async () => {
    const client = await connect(temp.store);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('create_skill');
    expect(names).toContain('update_skill');
    expect(names).toContain('write_skill_file');
    expect(names).toContain('read_skill_file');
    expect(names).toContain('delete_skill');
  });

  it('creates a global skill (dir format by default) from the root endpoint', async () => {
    const client = await connect(temp.store);
    const text = firstText(
      await client.callTool({
        name: 'create_skill',
        arguments: { name: 'my-skill', description: 'A test skill', body: '# Hi' },
      }),
    );
    expect(text).toContain('Created skill "my-skill"');
    const skill = temp.store.getSkill('my-skill');
    expect(skill?.format).toBe('dir');
    expect(skill?.global).toBe(true);
    // Loadable via its tool name over MCP.
    expect(firstText(await client.callTool({ name: 'my-skill' }))).toContain('# Hi');
  });

  it('scopes a skill authored via a workspace: hidden from root, present in the workspace', async () => {
    const workspaceClient = await connect(temp.store, 'examples');
    await workspaceClient.callTool({
      name: 'create_skill',
      arguments: { name: 'workspace-only', description: 'scoped', body: 'body' },
    });

    const scoped = temp.store.getSkill('workspace-only');
    expect(scoped?.global).toBe(false);
    // Added to the workspace's member list.
    expect(temp.store.getWorkspace('examples')?.skills).toContain('workspace-only');
    // Served on the workspace endpoint...
    expect((await workspaceClient.listTools()).tools.map((t) => t.name)).toContain('workspace-only');
    // ...but not on the root endpoint.
    const rootClient = await connect(temp.store);
    expect((await rootClient.listTools()).tools.map((t) => t.name)).not.toContain('workspace-only');
    expect(temp.store.getGlobalSkills().map((s) => s.name)).not.toContain('workspace-only');
  });

  it('lets a workspace author opt a skill into global visibility', async () => {
    const workspaceClient = await connect(temp.store, 'examples');
    await workspaceClient.callTool({
      name: 'create_skill',
      arguments: { name: 'promoted', body: 'body', global: true },
    });
    expect(temp.store.getSkill('promoted')?.global).toBe(true);
    // Both in the workspace and on the root aggregate.
    expect(temp.store.getWorkspace('examples')?.skills).toContain('promoted');
    expect(temp.store.getGlobalSkills().map((s) => s.name)).toContain('promoted');
  });

  it('toggles global visibility via update_skill', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'toggle-me', body: 'b' } });
    expect(temp.store.getSkill('toggle-me')?.global).toBe(true);
    await client.callTool({ name: 'update_skill', arguments: { name: 'toggle-me', global: false } });
    expect(temp.store.getSkill('toggle-me')?.global).toBe(false);
    expect(temp.store.getGlobalSkills().map((s) => s.name)).not.toContain('toggle-me');
    await client.callTool({ name: 'update_skill', arguments: { name: 'toggle-me', global: true } });
    expect(temp.store.getSkill('toggle-me')?.global).toBe(true);
  });

  it('updates a skill body in place', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'edit-me', body: 'old' } });
    await client.callTool({ name: 'update_skill', arguments: { name: 'edit-me', body: 'new body' } });
    // Bodies round-trip through frontmatter (de)serialization, which normalizes surrounding whitespace.
    expect(temp.store.getSkill('edit-me')?.body.trim()).toBe('new body');
  });

  it('writes and reads a supporting ref file', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'with-files', body: 'b' } });
    const write = firstText(
      await client.callTool({
        name: 'write_skill_file',
        arguments: { skill: 'with-files', path: 'reference/notes.md', content: 'hello notes' },
      }),
    );
    expect(write).toContain('reference/notes.md');
    const read = firstText(
      await client.callTool({
        name: 'read_skill_file',
        arguments: { skill: 'with-files', path: 'reference/notes.md' },
      }),
    );
    expect(read).toBe('hello notes');
    // The written file surfaces in the catalogue.
    expect(temp.store.getSkill('with-files')?.files.map((f) => f.path)).toContain('reference/notes.md');
  });

  it('renames and deletes a skill', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'temp', body: 'b' } });
    await client.callTool({ name: 'rename_skill', arguments: { name: 'temp', new_name: 'renamed' } });
    expect(temp.store.getSkill('temp')).toBeUndefined();
    expect(temp.store.getSkill('renamed')).toBeDefined();
    await client.callTool({ name: 'delete_skill', arguments: { name: 'renamed' } });
    expect(temp.store.getSkill('renamed')).toBeUndefined();
  });

  it('advertises the same tool definitions on the root endpoint and, scoped, on a workspace', () => {
    expect(buildAuthoringTools({ store: temp.store }).map((tool) => tool.definition)).toMatchSnapshot('root');
    const scoped = buildAuthoringTools({ store: temp.store, workspaceSlug: 'examples' }).map((tool) => tool.definition);
    expect(scoped).toMatchSnapshot('workspace');
  });

  it('creates a folder, moves a file into it and deletes the file', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'tree', body: 'b' } });
    await client.callTool({ name: 'write_skill_file', arguments: { skill: 'tree', path: 'a.md', content: 'a' } });
    const paths = () => temp.store.getSkill('tree')?.files.map((f) => f.path);

    const folder = await client.callTool({ name: 'create_skill_folder', arguments: { skill: 'tree', path: 'docs' } });
    expect(firstText(folder)).toBe('Created folder "docs" in skill "tree".');
    expect(paths()).toEqual(['a.md', 'docs']);

    const moved = await client.callTool({
      name: 'move_skill_file',
      arguments: { skill: 'tree', from: 'a.md', to: 'docs/a.md' },
    });
    expect(firstText(moved)).toBe('Moved "a.md" to "docs/a.md" in skill "tree".');
    expect(paths()).toEqual(['docs', 'docs/a.md']);

    const deleted = await client.callTool({
      name: 'delete_skill_file',
      arguments: { skill: 'tree', path: 'docs/a.md' },
    });
    expect(firstText(deleted)).toBe('Deleted "docs/a.md" from skill "tree". It has no supporting files.');
    // The folder the file left empty goes with it.
    expect(paths()).toEqual([]);
  });

  it("serves a workspace only its own skills: another workspace's skill is not listed, loadable or readable", async () => {
    await temp.store.createWorkspace({ name: 'Other', slug: 'other', enabled: true, skills: [] });
    const other = await connect(temp.store, 'other');
    await other.callTool({ name: 'create_skill', arguments: { name: 'theirs', body: 'private' } });

    const mine = await connect(temp.store, 'examples');
    expect((await mine.listTools()).tools.map((t) => t.name)).not.toContain('theirs');
    expect(firstText(await mine.callTool({ name: 'list_skills' }))).not.toContain('theirs');
    await expect(mine.callTool({ name: 'theirs' })).rejects.toThrow('Unknown skill tool "theirs"');
    await expect(mine.readResource({ uri: 'skill://theirs' })).rejects.toThrow();
  });

  it('refuses, from a workspace endpoint, every authoring tool aimed at a skill the workspace does not serve', async () => {
    await temp.store.createWorkspace({ name: 'Other', slug: 'other', enabled: true, skills: [] });
    const other = await connect(temp.store, 'other');
    await other.callTool({ name: 'create_skill', arguments: { name: 'theirs', body: 'private passage' } });
    await other.callTool({
      name: 'write_skill_file',
      arguments: { skill: 'theirs', path: 'notes.md', content: 'private notes' },
    });
    const before = JSON.stringify(temp.store.getSkill('theirs'));

    const mine = await connect(temp.store, 'examples');
    const attempts: Attempt[] = [
      ...mutatingAttempts('theirs', 'private', 'notes.md'),
      { name: 'read_skill_file', arguments: { skill: 'theirs', path: 'notes.md' } },
    ];
    for (const attempt of attempts) {
      const res = (await mine.callTool(attempt)) as { isError?: boolean };
      expect(res.isError, attempt.name).toBe(true);
      expect(firstText(res), attempt.name).toBe(
        'Skill "theirs" is not served by workspace "examples", so it cannot be read or changed from this endpoint.',
      );
    }
    expect(JSON.stringify(temp.store.getSkill('theirs'))).toBe(before);
    expect(temp.store.getSkill('renamed-away')).toBeUndefined();
    expect((await temp.store.readSupportingFile('theirs', 'notes.md')).content).toBe('private notes');

    // The root endpoint, and the skill's own workspace, still reach it.
    const root = await connect(temp.store);
    const read = await root.callTool({ name: 'read_skill_file', arguments: { skill: 'theirs', path: 'notes.md' } });
    expect(firstText(read)).toBe('private notes');
    const edited = await other.callTool({ name: 'update_skill', arguments: { name: 'theirs', body: 'changed' } });
    expect((edited as { isError?: boolean }).isError).toBeFalsy();
  });

  it('refuses every mutating tool on a read-only skill, while still letting it be read', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'locked', description: 'd', body: 'original' } });
    await client.callTool({
      name: 'write_skill_file',
      arguments: { skill: 'locked', path: 'reference/notes.md', content: 'notes' },
    });
    // A human marks it read-only (the web UI's path).
    await temp.store.updateSkill('locked', { readOnly: true });

    const attempts = mutatingAttempts('locked', 'original', 'reference/notes.md');
    for (const attempt of attempts) {
      const res = await client.callTool(attempt);
      expect((res as { isError?: boolean }).isError, attempt.name).toBe(true);
      expect(firstText(res)).toContain('read-only');
    }

    // Nothing changed on disk.
    const skill = temp.store.getSkill('locked');
    expect(skill?.readOnly).toBe(true);
    expect(skill?.body.trim()).toBe('original');
    expect(skill?.files.map((f) => f.path)).toEqual(['reference', 'reference/notes.md']);
    expect(temp.store.getSkill('unlocked')).toBeUndefined();

    // Loading and reading still work, and the catalogue flags it.
    expect(firstText(await client.callTool({ name: 'locked' }))).toContain('original');
    expect(
      firstText(
        await client.callTool({ name: 'read_skill_file', arguments: { skill: 'locked', path: 'reference/notes.md' } }),
      ),
    ).toBe('notes');
    const catalogue = firstText(await client.callTool({ name: 'list_skills' }));
    expect(catalogue).toMatch(/^locked \(read-only; /m);
    expect(catalogue).toMatch(/^getting-started \((?!read-only)/m);
  });

  it('refuses every mutating tool on a git-linked skill, and flags it in the catalogue', async () => {
    await temp.store.importSkillFromSource({ source: { repo: 'https://example.com/acme/skills.git' }, name: 'linked' });
    const client = await connect(temp.store);

    const attempts = mutatingAttempts('linked', 'upstream', 'notes.md');
    for (const attempt of attempts) {
      const res = await client.callTool(attempt);
      expect((res as { isError?: boolean }).isError, attempt.name).toBe(true);
      expect(firstText(res)).toContain('managed from a git source');
    }
    expect(temp.store.getSkill('linked')?.body.trim()).toBe('upstream');
    expect(temp.store.getSkill('linked')?.files.map((f) => f.path)).toEqual(['notes.md']);

    expect(firstText(await client.callTool({ name: 'linked' }))).toContain('upstream');
    expect(firstText(await client.callTool({ name: 'list_skills' }))).toMatch(/^linked \(read-only; /m);
  });

  it('points a git-linked refusal at sync_skill only while sync_skill is served', async () => {
    await temp.store.importSkillFromSource({ source: { repo: 'https://example.com/acme/skills.git' }, name: 'linked' });
    const client = await connect(temp.store);
    const attempt = { name: 'update_skill', arguments: { name: 'linked', body: 'hacked' } };
    expect(firstText(await client.callTool(attempt))).toContain('Call sync_skill');

    await temp.store.updateSettings({ disabledAuthoringTools: ['sync_skill'] });
    expect(firstText(await client.callTool(attempt))).toContain('Only a human can sync or unlink it');
  });

  it('syncs a git-linked skill to its newest upstream copy, keeping its name and workspaces', async () => {
    await temp.store.importSkillFromSource({ source: { repo: 'https://example.com/acme/skills.git' }, name: 'linked' });
    await temp.store.addSkillToWorkspace('examples', 'linked');
    const client = await connect(temp.store);

    const same = await client.callTool({ name: 'sync_skill', arguments: { name: 'linked' } });
    expect((same as { isError?: boolean }).isError).toBeFalsy();
    expect(firstText(same)).toBe('Skill "linked" was already up to date at commit c1. Supporting files: notes.md.');

    upstream.body = 'newer';
    upstream.commit = 'c2';
    const moved = await client.callTool({ name: 'sync_skill', arguments: { name: 'linked' } });
    expect(firstText(moved)).toBe('Synced skill "linked" to the newest copy at commit c2. Supporting files: notes.md.');
    const skill = temp.store.getSkill('linked');
    expect(skill?.body.trim()).toBe('newer');
    expect(skill?.source?.commit).toBe('c2');
    expect(temp.store.getWorkspace('examples')?.skills).toContain('linked');
  });

  it('refuses to sync a skill that is not linked, is read-only, or that the workspace does not serve', async () => {
    const root = await connect(temp.store);
    const plain = await root.callTool({ name: 'sync_skill', arguments: { name: 'getting-started' } });
    expect((plain as { isError?: boolean }).isError).toBe(true);
    expect(firstText(plain)).toContain('not linked to a git source');

    await temp.store.importSkillFromSource({ source: { repo: 'https://example.com/acme/skills.git' }, name: 'linked' });
    await temp.store.updateSkill('linked', { readOnly: true });
    upstream.body = 'newer';
    const locked = await root.callTool({ name: 'sync_skill', arguments: { name: 'linked' } });
    expect((locked as { isError?: boolean }).isError).toBe(true);
    expect(firstText(locked)).toContain('read-only');
    expect(temp.store.getSkill('linked')?.body.trim()).toBe('upstream');

    await temp.store.updateSkill('linked', { readOnly: false });
    const workspace = await connect(temp.store, 'examples');
    const unserved = await workspace.callTool({ name: 'sync_skill', arguments: { name: 'linked' } });
    expect((unserved as { isError?: boolean }).isError).toBe(true);
    expect(firstText(unserved)).toContain('not served by workspace "examples"');
    expect(temp.store.getSkill('linked')?.body.trim()).toBe('upstream');
  });

  it('gives agents no way to lift the read-only flag, and allows edits again once a human does', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'locked', body: 'original' } });
    await temp.store.updateSkill('locked', { readOnly: true });

    // `readOnly` is not an update_skill argument, so smuggling it in changes nothing.
    await client.callTool({ name: 'update_skill', arguments: { name: 'locked', readOnly: false } });
    expect(temp.store.getSkill('locked')?.readOnly).toBe(true);
    // Nor can a same-named skill be created over it.
    const dupe = await client.callTool({ name: 'create_skill', arguments: { name: 'locked', body: 'replacement' } });
    expect((dupe as { isError?: boolean }).isError).toBe(true);
    expect(temp.store.getSkill('locked')?.body.trim()).toBe('original');

    await temp.store.updateSkill('locked', { readOnly: false });
    await client.callTool({ name: 'update_skill', arguments: { name: 'locked', body: 'edited' } });
    expect(temp.store.getSkill('locked')?.body.trim()).toBe('edited');
  });

  it('reports a friendly error for a duplicate skill name', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'dupe', body: 'b' } });
    const res = await client.callTool({ name: 'create_skill', arguments: { name: 'dupe', body: 'b' } });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(firstText(res)).toContain('already exists');
  });

  it('pins the error text of create_skill name failures', async () => {
    const client = await connect(temp.store);
    const missing = await client.callTool({ name: 'create_skill', arguments: { body: 'b' } });
    expect((missing as { isError?: boolean }).isError).toBe(true);
    expect(firstText(missing)).toMatchInlineSnapshot(`"Provide a "name" or a "title" to create a skill"`);
    const emptySlug = await client.callTool({ name: 'create_skill', arguments: { title: '!!!' } });
    expect(firstText(emptySlug)).toMatchInlineSnapshot(`"Provide a "name" or a "title" to create a skill"`);
    const invalid = await client.callTool({ name: 'create_skill', arguments: { name: 'Not A Slug' } });
    expect((invalid as { isError?: boolean }).isError).toBe(true);
    expect(firstText(invalid)).toMatchInlineSnapshot(
      `"name: lowercase letters, digits, dashes, underscores; must start with a letter or digit"`,
    );
    const derived = await client.callTool({ name: 'create_skill', arguments: { title: 'My First Skill!' } });
    expect(firstText(derived)).toContain('Created skill "my-first-skill"');
    expect(temp.store.getSkills().map((s) => s.name)).toEqual(['getting-started', 'my-first-skill']);
  });

  it('pins the error text of rename_skill with an invalid new name', async () => {
    const client = await connect(temp.store);
    const res = await client.callTool({
      name: 'rename_skill',
      arguments: { name: 'getting-started', new_name: 'Not A Slug' },
    });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(firstText(res)).toMatchInlineSnapshot(
      `"Invalid skill name "Not A Slug": lowercase letters, digits, dashes, underscores; must start with a letter or digit"`,
    );
    expect(temp.store.getSkill('getting-started')).toBeDefined();
  });

  it('refuses a dot in a name, and makes one of a title without it', async () => {
    const client = await connect(temp.store);
    const created = await client.callTool({ name: 'create_skill', arguments: { name: 'commit.messages' } });
    expect((created as { isError?: boolean }).isError).toBe(true);
    const renamed = await client.callTool({
      name: 'rename_skill',
      arguments: { name: 'getting-started', new_name: 'getting.started' },
    });
    expect((renamed as { isError?: boolean }).isError).toBe(true);
    await client.callTool({ name: 'create_skill', arguments: { title: 'Node.js tips' } });
    expect(temp.store.getSkills().map((s) => s.name)).toEqual(['getting-started', 'node-js-tips']);
  });

  it('refuses to rename a skill into the active workspace when it was not a member', async () => {
    await temp.store.createSkill({ name: 'outsider', description: '', body: 'b', format: 'file' });
    expect(temp.store.getWorkspace('examples')?.skills).toEqual(['getting-started']);
    const client = await connect(temp.store, 'examples');
    const res = (await client.callTool({
      name: 'rename_skill',
      arguments: { name: 'outsider', new_name: 'insider' },
    })) as { isError?: boolean };
    expect(res.isError).toBe(true);
    expect(temp.store.getSkill('outsider')).toBeDefined();
    expect(temp.store.getSkill('insider')).toBeUndefined();
    expect(temp.store.getWorkspace('examples')?.skills).toEqual(['getting-started']);
  });

  it('edits passages of a skill body, leaving the rest and the frontmatter as they were', async () => {
    const client = await connect(temp.store);
    await client.callTool({
      name: 'create_skill',
      arguments: {
        name: 'backups',
        description: 'Backups',
        body: '# Backups\n\nRun pg_restore twice.\n',
        tags: ['ops'],
      },
    });

    const text = firstText(
      await client.callTool({
        name: 'edit_skill',
        arguments: {
          name: 'backups',
          edits: [
            { old_text: 'twice', new_text: 'once' },
            { old_text: '# Backups', new_text: '# Restores' },
          ],
        },
      }),
    );

    expect(text).toBe(`Edited skill "backups" (replaced 2; ${noteOf('backups')}).`);
    const skill = temp.store.getSkill('backups');
    expect(skill?.body.trim()).toBe('# Restores\n\nRun pg_restore once.');
    expect(skill).toMatchObject({ description: 'Backups', tags: ['ops'] });
  });

  it('writes none of the edits when one does not apply, and shows the nearest passage', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'backups', body: 'Run pg_restore twice.' } });

    const res = await client.callTool({
      name: 'edit_skill',
      arguments: {
        name: 'backups',
        edits: [
          { old_text: 'twice', new_text: 'once' },
          { old_text: 'Run  pg_restore', new_text: 'Use pg_restore' },
        ],
      },
    });

    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(firstText(res)).toMatch(/^edit 2 of 2: old_text is not in the text.*\nRun pg_restore$/s);
    expect(temp.store.getSkill('backups')?.body.trim()).toBe('Run pg_restore twice.');
  });

  it('edits a supporting file by path, keeping its CRLF line endings, and refuses a binary one', async () => {
    const client = await connect(temp.store);
    await client.callTool({ name: 'create_skill', arguments: { name: 'backups', body: 'b' } });
    await temp.store.writeSupportingFile('backups', 'notes.md', Buffer.from('One\r\nTwo\r\n'));
    await temp.store.writeSupportingFile('backups', 'logo.bin', Buffer.from([0, 1, 2, 0]));

    const text = firstText(
      await client.callTool({
        name: 'edit_skill',
        arguments: { name: 'backups', path: 'notes.md', edits: [{ old_text: 'One\nTwo', new_text: '1\n2' }] },
      }),
    );
    expect(text).toBe(`Edited "notes.md" in skill "backups" (replaced 1; ${noteOf('backups')}).`);
    expect((await temp.store.readSupportingFile('backups', 'notes.md')).content).toBe('1\r\n2\r\n');

    const binary = await client.callTool({
      name: 'edit_skill',
      arguments: { name: 'backups', path: 'logo.bin', edits: [{ old_text: 'a', new_text: 'b' }] },
    });
    expect((binary as { isError?: boolean }).isError).toBe(true);
    expect(firstText(binary)).toContain('binary file');
  });

  it('serves an authoring tool for every name the settings can disable', async () => {
    const client = await connect(temp.store);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([...authoringToolNameSchema.options]));
    // list_skills, search_skills and the starter skill are the only others.
    expect(names).toHaveLength(authoringToolNameSchema.options.length + 3);
  });

  it('leaves out the authoring tools named in disabledAuthoringTools, and only those', async () => {
    await temp.store.updateSettings({ disabledAuthoringTools: ['delete_skill', 'no_such_tool'] });
    const client = await connect(temp.store);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('delete_skill');
    expect(names).toContain('create_skill');
    expect(names).toContain('edit_skill');

    await client.callTool({ name: 'create_skill', arguments: { name: 'keeper', body: 'b' } });
    await expect(client.callTool({ name: 'delete_skill', arguments: { name: 'keeper' } })).rejects.toThrow(
      /Unknown skill tool/,
    );
    expect(temp.store.getSkill('keeper')).toBeDefined();
  });

  it('omits authoring tools when authoringEnabled is false', async () => {
    await temp.store.updateSettings({ authoringEnabled: false });
    const client = await connect(temp.store);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('create_skill');
    // With authoring off the tool no longer exists — the call is rejected as an unknown tool, not executed.
    await expect(client.callTool({ name: 'create_skill', arguments: { name: 'nope', body: 'b' } })).rejects.toThrow(
      /Unknown skill tool/,
    );
    expect(temp.store.getSkill('nope')).toBeUndefined();
  });
});
