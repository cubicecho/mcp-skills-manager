// What a story's server answers with: rows as GraphQL serves them, which `mock-api.ts` runs through the real schema.
import type {
  ApiKeyFieldsFragment,
  MeQuery,
  MySessionsQuery,
  ServerStatusFieldsFragment,
  SettingFieldsFragment,
  SignInOptionsQuery,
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
  port: 3000,
};

/** The settings. */
export const SETTINGS: SettingFieldsFragment = {
  authoringEnabled: true,
  skillToolMode: 'per-skill',
  httpLiveUpdates: false,
  lanAdvertise: false,
  searchAutoLoad: false,
  loaderInstructions: true,
};

/** A server people sign in to through a provider, as the admin sees it. */
export const SIGN_IN_OPTIONS: SignInOptionsQuery = {
  authConfig: { isLocal: false, providers: [{ id: 'home', name: 'Home', signInUrl: '#sign-in-with-home' }] },
  ssoSetup: {
    canPair: true,
    maxProviders: 5,
    setupEndsAt: null,
    providers: [
      {
        id: 'home',
        name: 'Home',
        source: 'PAIRED',
        issuer: 'https://id.example.com',
        redirectUri: 'https://skills.example.com/api/auth/sso/callback/home',
      },
    ],
  },
};

/** A server that asks nobody to sign in. */
export const LOCAL_OPTIONS: SignInOptionsQuery = {
  authConfig: { isLocal: true, providers: [] },
  ssoSetup: { canPair: false, maxProviders: 5, setupEndsAt: null, providers: [] },
};

/** A new server, which whoever opens it may set up. */
export const NEW_SERVER_OPTIONS: SignInOptionsQuery = {
  authConfig: { isLocal: false, providers: [] },
  ssoSetup: { canPair: true, maxProviders: 5, setupEndsAt: SAVED_AT, providers: [] },
};

/** The admin. */
export const ME: MeQuery = { me: { id: A_SKILL_ID, email: 'ada@example.com', name: 'Ada', role: 'ADMIN' } };

/** A key that has been used. */
export const API_KEY: ApiKeyFieldsFragment = {
  id: OTHER_SKILL_ID,
  name: 'Claude Code',
  start: 'mcps_a',
  createdAt: SAVED_AT,
  expiresAt: null,
  lastUsedAt: SAVED_AT,
};

/** This browser's session, and another's. */
export const MY_SESSIONS: MySessionsQuery = {
  mySessions: [
    { id: A_SKILL_ID, createdAt: SAVED_AT, expiresAt: SAVED_AT, userAgent: 'Firefox on Linux', isCurrent: true },
    { id: OTHER_SKILL_ID, createdAt: SAVED_AT, expiresAt: SAVED_AT, userAgent: 'Safari on a phone', isCurrent: false },
  ],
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
    SignInOptions: SIGN_IN_OPTIONS,
    Me: ME,
    ApiKeys: { apiKeys: [API_KEY] },
    MySessions: MY_SESSIONS,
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
