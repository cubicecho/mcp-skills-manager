// What a story's server answers with: rows as GraphQL serves them, which `mock-api.ts` runs through the real schema.
import type {
  ServerStatusFieldsFragment,
  SettingFieldsFragment,
  SkillDetailFieldsFragment,
  SkillFileContentQuery,
  SkillVersionQuery,
  WorkspacesQuery,
} from '@/__generated__/graphql';
import { A_SKILL_ID } from '@/test/fixtures';
import type { ApiRoutes } from './mock-api';

const SAVED_AT = '2026-01-01T00:00:00.000Z';

/** A skill whose name another id has. */
export const OTHER_SKILL_ID = '01980000-0000-7000-8000-000000000001';
/** The workspace of a story. */
export const WORKSPACE_ID = '01980000-0000-7000-8000-0000000000a0';

/** What a story changes about a skill. */
type SkillOverrides = Partial<SkillDetailFieldsFragment>;

/**
 * Builds a skill as the server has it.
 *
 * @param [overrides] - The fields that differ from a folder skill with two files.
 * @returns The row.
 */
export function skillRow(overrides: SkillOverrides = {}): SkillDetailFieldsFragment & { cursor: string } {
  const name = overrides.name ?? 'commit-messages';
  return {
    id: A_SKILL_ID,
    name,
    description: 'Write commit messages',
    body: '# Commit messages\n\nSay what changed and why.',
    format: 'dir',
    global: true,
    readOnly: false,
    path: `${name}/SKILL.md`,
    updatedAt: SAVED_AT,
    tags: ['git'],
    version: 3,
    files: [
      { path: 'docs', isFolder: true, size: 0 },
      { path: 'docs/notes.md', isFolder: false, size: 1536 },
      { path: 'logo.png', isFolder: false, size: 12 },
    ],
    source: null,
    usage: { count: 4, lastUsedAt: SAVED_AT },
    cursor: `after-${name}`,
    ...overrides,
  };
}

/** A git link as the server has it. */
export const SOURCE_ROW: NonNullable<SkillDetailFieldsFragment['source']> = {
  repo: 'https://github.com/cubicecho/skills',
  ref: 'main',
  path: 'skills/commits',
  commit: 'abc1234def5678',
  syncedAt: SAVED_AT,
};

/** A second skill: one file, workspace-scoped, never used. */
export const SECOND_SKILL = skillRow({
  id: OTHER_SKILL_ID,
  name: 'deploy',
  description: 'Ship a release',
  format: 'file',
  path: 'deploy.md',
  global: false,
  tags: ['ops'],
  files: [],
  usage: null,
});

/**
 * Builds a supporting file as the server reads it.
 *
 * @param [overrides] - The fields that differ from a Markdown file.
 * @returns What `SkillFileContent` answers.
 */
export function fileContent(overrides: Partial<SkillFileContentQuery['skillFileContent']> = {}): SkillFileContentQuery {
  return {
    skillFileContent: {
      path: 'docs/notes.md',
      content: '# Notes\n\nKeep them short.',
      encoding: 'utf8',
      size: 25,
      binary: false,
      version: 3,
      ...overrides,
    },
  };
}

/** The versions before the current one, as `SkillVersions` lists them. */
export const VERSION_ROWS = [
  { version: 2, change: 'edited', savedAt: SAVED_AT, cursor: 'after-2' },
  { version: 1, change: 'created', savedAt: SAVED_AT, cursor: 'after-1' },
];

/** What version 1 held. */
export const FIRST_VERSION: SkillVersionQuery = {
  skillVersion: {
    id: '01980000-0000-7000-8000-0000000000b1',
    version: 1,
    description: 'Write commits',
    body: '# First draft',
    tags: [],
    files: [],
  },
};

/** The server's status. */
export const STATUS: ServerStatusFieldsFragment = {
  version: '4.5.1',
  uptimeSeconds: 3661,
  skillCount: 2,
  workspaceCount: 1,
  authEnabled: true,
  port: 3000,
};

/** The settings. */
export const SETTINGS: SettingFieldsFragment = {
  authoringEnabled: true,
  skillToolMode: 'per-skill',
  httpLiveUpdates: false,
  lanAdvertise: false,
};

/** A workspace with one member. */
export const WORKSPACE_ROW: WorkspacesQuery['workspaces'][number] = {
  id: WORKSPACE_ID,
  name: 'Backend',
  slug: 'backend',
  enabled: true,
  description: 'Server work',
  skillToolMode: null,
  path: '/mcp/w/backend',
  version: 3,
  cursor: 'after-backend',
};

/**
 * Builds the answers the whole app needs, for a story about a page.
 *
 * @param [overrides] - The answers that differ.
 * @returns The value of a story's `parameters.api`.
 */
export function appRoutes(overrides: ApiRoutes = {}): ApiRoutes {
  return {
    ServerStatus: { serverStatus: STATUS },
    Settings: { setting: SETTINGS },
    Skills: { skills: [skillRow(), SECOND_SKILL] },
    SkillByName: ({ name }: { name: string }) => ({
      skill: [skillRow(), SECOND_SKILL].find((row) => row.name === name) ?? null,
    }),
    SkillById: ({ id }: { id: string }) => ({
      skill: [skillRow(), SECOND_SKILL].find((row) => row.id === id) ?? null,
    }),
    SkillFileContent: fileContent(),
    SkillVersions: { skillVersions: VERSION_ROWS },
    SkillVersion: FIRST_VERSION,
    Workspaces: { workspaces: [WORKSPACE_ROW] },
    WorkspaceSkills: {
      workspaceSkills: [
        {
          workspaceId: WORKSPACE_ID,
          position: 0,
          skill: { id: A_SKILL_ID, name: 'commit-messages' },
          cursor: 'after-member',
        },
      ],
    },
    ...overrides,
  };
}
