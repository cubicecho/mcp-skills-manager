// The UI's one client. Everything with a GraphQL field goes through /graphql with a generated document; uploads and the
// .zip export, which have none, use their HTTP routes.
import {
  type ApiErrorCode,
  type BackupReport,
  type BackupScope,
  backupReportSchema,
  fileEncodingSchema,
  type GitSource,
  HttpStatus,
  type ImportSkillRequest,
  normalizeTags,
  PAGE_DEFAULTS,
  SkillChange,
  type SkillFileContent,
  skillFormatSchema,
  skillToolModeSchema,
  type UploadedSkill,
  uploadedSkillSchema,
} from '@mcp-skills/shared';
import { z } from 'zod';
import {
  ApiKeysDocument,
  CreateApiKeyDocument,
  CreateSkillDocument,
  CreateSkillFolderDocument,
  type CreateSkillInput,
  CreateWorkspaceDocument,
  type CreateWorkspaceInput,
  DeleteSkillDocument,
  DeleteSkillPathDocument,
  DeleteWorkspaceDocument,
  EndOtherSessionsDocument,
  EndSessionDocument,
  ImportGitSkillDocument,
  LinkSkillSourceDocument,
  MeDocument,
  MoveSkillPathDocument,
  MySessionsDocument,
  PairSsoDocument,
  ReloadDocument,
  RestoreSkillVersionDocument,
  RevokeApiKeyDocument,
  ServerStatusDocument,
  type SettingFieldsFragment,
  SettingsDocument,
  SignInLocallyDocument,
  SignInOptionsDocument,
  SignOutDocument,
  SkillByIdDocument,
  SkillByNameDocument,
  type SkillDetailFieldsFragment,
  SkillFileContentDocument,
  type SkillSummaryFieldsFragment,
  SkillsDocument,
  SkillVersionDocument,
  SkillVersionsDocument,
  SyncSkillDocument,
  UnlinkSkillSourceDocument,
  UnpairSsoDocument,
  UpdateSettingsDocument,
  type UpdateSettingsInput,
  UpdateSkillDocument,
  type UpdateSkillInput,
  UpdateWorkspaceDocument,
  type UpdateWorkspaceInput,
  VerifySignInDocument,
  WorkspaceSkillsDocument,
  WorkspacesDocument,
  WriteSkillFileDocument,
  type WriteSkillFileInput,
} from '@/__generated__/graphql';
import { ApiRequestError, authorizedFetch, execute, toRequestError } from './graphql-client';
import { acceptSession } from './session';

export { ApiRequestError } from './graphql-client';

/** One page's place in a list. */
interface PageArgs {
  limit: number;
  after: string | null;
}

/**
 * Reads a whole list, page by page. The server cuts every list at a page's length.
 *
 * @typeParam Row - A row, which carries its cursor.
 * @param limit - A page's length.
 * @param readPage - Reads one page.
 * @returns Every row.
 */
async function readAll<Row extends { cursor: string | null }>(
  limit: number,
  readPage: (page: PageArgs) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;
  do {
    const page: Row[] = await readPage({ limit, after });
    rows.push(...page);
    const isLast = page.length < limit;
    after = isLast ? null : (page.at(-1)?.cursor ?? null);
  } while (after !== null);
  return rows;
}

/**
 * Shapes a file or folder as the file tree takes it.
 *
 * @param entry - As the server lists it.
 * @returns The entry.
 */
function toFile({ path, isFolder, size }: SkillSummaryFieldsFragment['files'][number]) {
  return { path, type: isFolder ? ('dir' as const) : ('file' as const), size };
}

/**
 * Shapes a git link as the forms and panels take it, where what it lacks is absent.
 *
 * @param source - As the server has it; null for a skill with none.
 * @returns The link, or undefined.
 */
function toSource(source: SkillSummaryFieldsFragment['source']) {
  if (source === null) {
    return undefined;
  }
  const { repo, ref, path, commit, syncedAt } = source;
  return {
    repo,
    ref: ref ?? undefined,
    path: path ?? undefined,
    commit: commit ?? undefined,
    syncedAt: syncedAt ?? undefined,
  };
}

/**
 * Shapes a skill as the UI shows it, checking what the schema leaves open.
 *
 * @param row - The skill, as the server has it.
 * @returns The skill, without its body.
 */
function toSummary(row: SkillSummaryFieldsFragment) {
  const { id, name, description, global, readOnly, path, updatedAt, version } = row;
  return {
    id,
    name,
    description,
    global,
    readOnly,
    path,
    updatedAt,
    version,
    format: skillFormatSchema.parse(row.format),
    tags: normalizeTags(row.tags),
    files: row.files.map(toFile),
    source: toSource(row.source),
    usage: row.usage ?? { count: 0, lastUsedAt: null },
  };
}

/**
 * Shapes a skill with its body.
 *
 * @param row - The skill, as the server has it.
 * @returns The skill.
 */
function toDetail(row: SkillDetailFieldsFragment) {
  return { ...toSummary(row), body: row.body };
}

/** A skill without its body. */
export type SkillSummary = ReturnType<typeof toSummary>;
/** A skill with its Markdown body. */
export type SkillDetail = ReturnType<typeof toDetail>;
/** A supporting file or folder of a skill. */
export type SkillFile = SkillSummary['files'][number];
/** Where a linked skill comes from. */
export type SkillSource = NonNullable<SkillSummary['source']>;
/** Which skill a change is made to, and the version it is based on. */
export type SkillBase = Pick<SkillSummary, 'id' | 'version'>;

/**
 * Finds a skill, failing as a missing one does.
 *
 * @param row - What a query found.
 * @param message - What to say when it found nothing.
 * @returns The skill.
 */
function found(row: SkillDetailFieldsFragment | null, message: string): SkillDetail {
  if (row === null) {
    throw new ApiRequestError(HttpStatus.NotFound, message);
  }
  return toDetail(row);
}

/**
 * Reads how the server stands.
 *
 * @returns Version, uptime, counts and port.
 */
export async function getStatus() {
  const { serverStatus } = await execute(ServerStatusDocument, {});
  acceptSession();
  return serverStatus;
}

/**
 * Shapes the settings the UI shows.
 *
 * @param row - The settings, as the server has them.
 * @returns The settings.
 */
function toSettings({ skillToolMode, ...settings }: SettingFieldsFragment) {
  return { ...settings, skillToolMode: skillToolModeSchema.parse(skillToolMode) };
}

/**
 * Reads the settings.
 *
 * @returns The settings.
 */
export async function getSettings() {
  const { setting } = await execute(SettingsDocument, {});
  if (setting === null) {
    throw new ApiRequestError(HttpStatus.NotFound, 'The server has no settings yet');
  }
  return toSettings(setting);
}

/**
 * Changes settings.
 *
 * @param input - The ones to change.
 * @returns The settings now.
 */
export async function updateSettings(input: UpdateSettingsInput) {
  return toSettings((await execute(UpdateSettingsDocument, { input })).updateSettings);
}

/**
 * Lists every skill, however many there are.
 *
 * @returns The skills by name, without bodies.
 */
export async function listSkills(): Promise<SkillSummary[]> {
  const rows = await readAll(PAGE_DEFAULTS.skills, async (page) => (await execute(SkillsDocument, page)).skills);
  return rows.map(toSummary).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Reads the skill a page is opened for.
 *
 * @param name - Skill slug.
 * @returns The skill. Throws 404 when none has the name.
 */
export async function getSkillNamed(name: string): Promise<SkillDetail> {
  return found((await execute(SkillByNameDocument, { name })).skill, `Unknown skill "${name}"`);
}

/**
 * Reads a skill that is open, whatever it is called by now.
 *
 * @param id - Its id.
 * @returns The skill. Throws 404 once it is deleted.
 */
export async function getSkill(id: string): Promise<SkillDetail> {
  return found((await execute(SkillByIdDocument, { id })).skill, 'That skill has been deleted');
}

/**
 * Creates a skill.
 *
 * @param input - The skill.
 * @returns It.
 */
export async function createSkill(input: CreateSkillInput): Promise<SkillDetail> {
  return toDetail((await execute(CreateSkillDocument, { input })).createSkill);
}

/**
 * Creates a skill linked to a folder in a git repo.
 *
 * @param request - Repo, ref and folder to fetch, and the name when one was chosen.
 * @returns The skill.
 */
export async function importGitSkill({ name, ...source }: GitSource & { name?: string }): Promise<SkillDetail> {
  return toDetail((await execute(ImportGitSkillDocument, { source, name })).importGitSkill);
}

/**
 * Changes a skill's name, content fields or settings.
 *
 * @param skill - The skill, and the version the change is based on.
 * @param changes - The fields to change.
 * @returns The skill. Throws 409 (`stale_edit`) when a content field it changes has changed since that version.
 */
export async function updateSkill(
  { id, version }: SkillBase,
  changes: Omit<UpdateSkillInput, 'baseVersion'>,
): Promise<SkillDetail> {
  const input = { ...changes, baseVersion: version };
  return toDetail((await execute(UpdateSkillDocument, { id, input })).updateSkill);
}

/**
 * Deletes a skill.
 *
 * @param skill - The skill, and the version it was seen at.
 * @returns Its id.
 */
export async function deleteSkill({ id, version }: SkillBase): Promise<string> {
  return (await execute(DeleteSkillDocument, { id, baseVersion: version })).deleteSkill;
}

/**
 * Links a skill to a git source and replaces its content from it.
 *
 * @param skill - The skill, and the version that is replaced.
 * @param source - Repo, ref and folder to fetch.
 * @returns The skill as synced.
 */
export async function linkSkillSource({ id, version }: SkillBase, source: GitSource): Promise<SkillDetail> {
  const { linkSkillSource: row } = await execute(LinkSkillSourceDocument, { id, source, baseVersion: version });
  return toDetail(row);
}

/**
 * Drops a skill's git link, keeping the content.
 *
 * @param id - The skill.
 * @returns The skill, editable again.
 */
export async function unlinkSkillSource(id: string): Promise<SkillDetail> {
  return toDetail((await execute(UnlinkSkillSourceDocument, { id })).unlinkSkillSource);
}

/**
 * Fetches a linked skill from its git source again.
 *
 * @param id - The skill.
 * @returns The skill as synced, and whether the source had moved on.
 */
export async function syncSkill(id: string): Promise<{ skill: SkillDetail; changed: boolean }> {
  const { skill, changed } = (await execute(SyncSkillDocument, { id })).syncSkill;
  return { skill: toDetail(skill), changed };
}

/**
 * Writes a supporting text file.
 *
 * @param id - The skill.
 * @param input - Path, text, and the version the write is based on.
 * @returns The skill with its updated file list.
 */
export async function writeSkillFile(id: string, input: WriteSkillFileInput): Promise<SkillDetail> {
  return toDetail((await execute(WriteSkillFileDocument, { id, input })).writeSkillFile);
}

/**
 * Reads a supporting file.
 *
 * @param id - The skill.
 * @param path - File path relative to the skill root.
 * @returns The content, base64 when binary, and the version it was read at.
 */
export async function readSkillFile(id: string, path: string) {
  const { skillFileContent } = await execute(SkillFileContentDocument, { id, path });
  return { ...skillFileContent, encoding: fileEncodingSchema.parse(skillFileContent.encoding) };
}

/** A supporting file with its content. */
export type SkillFileRead = Awaited<ReturnType<typeof readSkillFile>>;

/** A path inside a skill, and the version a change to it is based on. */
interface PathChange {
  path: string;
  baseVersion: number;
}

/**
 * Creates an empty folder in a skill.
 *
 * @param id - The skill.
 * @param change - The folder's path, and the version it is based on.
 * @returns The skill with its updated file list.
 */
export async function createSkillFolder(id: string, change: PathChange): Promise<SkillDetail> {
  return toDetail((await execute(CreateSkillFolderDocument, { id, ...change })).createSkillFolder);
}

/**
 * Renames or moves a file or folder of a skill.
 *
 * @param id - The skill.
 * @param change - The old and new paths, and the version it is based on.
 * @returns The skill with its updated file list.
 */
export async function moveSkillPath(
  id: string,
  change: { from: string; to: string; baseVersion: number },
): Promise<SkillDetail> {
  return toDetail((await execute(MoveSkillPathDocument, { id, ...change })).moveSkillPath);
}

/**
 * Deletes a file or folder of a skill.
 *
 * @param id - The skill.
 * @param change - The path, and the version it is deleted from.
 * @returns The skill with its updated file list.
 */
export async function deleteSkillPath(id: string, change: PathChange): Promise<SkillDetail> {
  return toDetail((await execute(DeleteSkillPathDocument, { id, ...change })).deleteSkillPath);
}

const skillChangeSchema = z.enum(SkillChange);

/**
 * Lists the versions before a skill's current one.
 *
 * @param id - The skill.
 * @returns The versions, newest first.
 */
export async function listSkillVersions(id: string) {
  const rows = await readAll(
    PAGE_DEFAULTS.versions,
    async (page) => (await execute(SkillVersionsDocument, { id, ...page })).skillVersions,
  );
  return rows.map(({ version, change, savedAt }) => ({ version, change: skillChangeSchema.parse(change), savedAt }));
}

/**
 * Reads an earlier version of a skill.
 *
 * @param id - The skill.
 * @param version - The version.
 * @returns What it held. Throws 404 when it is no longer kept.
 */
export async function getSkillVersion(id: string, version: number) {
  const { skillVersion } = await execute(SkillVersionDocument, { id, version });
  if (skillVersion === null) {
    throw new ApiRequestError(HttpStatus.NotFound, `Version ${version} is no longer kept`);
  }
  return { ...skillVersion, tags: normalizeTags(skillVersion.tags), files: skillVersion.files.map(toFile) };
}

/**
 * Puts an earlier version's content back, as a new version.
 *
 * @param skill - The skill, and the version that is replaced.
 * @param restored - The version to put back.
 * @returns The skill as it now is.
 */
export async function restoreSkillVersion({ id, version }: SkillBase, restored: number): Promise<SkillDetail> {
  const variables = { id, version: restored, baseVersion: version };
  return toDetail((await execute(RestoreSkillVersionDocument, variables)).restoreSkillVersion);
}

/**
 * Lists every workspace with its members.
 *
 * @returns The workspaces by name.
 */
export async function listWorkspaces() {
  const [rows, members] = await Promise.all([
    readAll(PAGE_DEFAULTS.workspaces, async (page) => (await execute(WorkspacesDocument, page)).workspaces),
    readAll(PAGE_DEFAULTS.memberships, async (page) => (await execute(WorkspaceSkillsDocument, page)).workspaceSkills),
  ]);
  return rows
    .map(({ id, name, slug, enabled, description, skillToolMode, path, version }) => ({
      id,
      name,
      slug,
      enabled,
      path,
      version,
      description: description ?? undefined,
      skillToolMode: skillToolMode === null ? undefined : skillToolModeSchema.parse(skillToolMode),
      skills: members
        .filter(({ workspaceId }) => workspaceId === id)
        .sort((a, b) => a.position - b.position)
        .flatMap(({ skill }) => skill ?? []),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A workspace with its skills, in order. */
export type Workspace = Awaited<ReturnType<typeof listWorkspaces>>[number];
/** Which workspace a change is made to, and the version it is based on. */
export type WorkspaceBase = Pick<Workspace, 'id' | 'version'>;

/**
 * Creates a workspace.
 *
 * @param input - The workspace.
 * @returns Its id.
 */
export async function createWorkspace(input: CreateWorkspaceInput): Promise<string> {
  return (await execute(CreateWorkspaceDocument, { input })).createWorkspace.id;
}

/**
 * Changes a workspace.
 *
 * @param workspace - The workspace, and the version the change is based on.
 * @param changes - The fields to change. A `skillToolMode` of null clears the override.
 * @returns Its id. Throws 409 (`stale_edit`) when it has changed since that version.
 */
export async function updateWorkspace(
  { id, version }: WorkspaceBase,
  changes: Omit<UpdateWorkspaceInput, 'baseVersion'>,
): Promise<string> {
  const input = { ...changes, baseVersion: version };
  return (await execute(UpdateWorkspaceDocument, { id, input })).updateWorkspace.id;
}

/**
 * Deletes a workspace.
 *
 * @param workspace - The workspace, and the version it was seen at.
 * @returns Its id. Throws 409 (`stale_edit`) when it has changed since that version.
 */
export async function deleteWorkspace({ id, version }: WorkspaceBase): Promise<string> {
  return (await execute(DeleteWorkspaceDocument, { id, baseVersion: version })).deleteWorkspace;
}

/**
 * Has the server read its database again.
 *
 * @returns How it stands then.
 */
export async function reloadConfig() {
  return (await execute(ReloadDocument, {})).reload;
}

/**
 * Reads how to sign in, and how that is set up. Answered signed out.
 *
 * @returns The ways in, and the providers with whether the caller may change them.
 */
export async function getSignInOptions() {
  const { authConfig, ssoSetup } = await execute(SignInOptionsDocument, {});
  return { ...authConfig, setup: ssoSetup };
}

/** How to sign in. */
export type SignInOptions = Awaited<ReturnType<typeof getSignInOptions>>;

/**
 * Signs in on the strength of where the app was opened.
 *
 * @returns The session's token.
 */
export async function signInLocally(): Promise<string> {
  return (await execute(SignInLocallyDocument, {})).signInLocally.token;
}

/**
 * Ends a sign-in through a provider.
 *
 * @param token - The one-time token the browser came back with.
 * @returns The session's token.
 */
export async function verifySignIn(token: string): Promise<string> {
  return (await execute(VerifySignInDocument, { token })).verifySignIn.token;
}

/**
 * Ends the session at the server.
 *
 * @returns True.
 */
export async function signOut(): Promise<boolean> {
  return (await execute(SignOutDocument, {})).signOut;
}

/**
 * Reads who is signed in.
 *
 * @returns The person.
 */
export async function getMe() {
  return (await execute(MeDocument, {})).me;
}

/**
 * Lists the person's sessions.
 *
 * @returns The sessions, newest first.
 */
export async function listMySessions() {
  return (await execute(MySessionsDocument, {})).mySessions;
}

/**
 * Ends one of the person's sessions.
 *
 * @param id - The session.
 * @returns Its id.
 */
export async function endSession(id: string): Promise<string> {
  return (await execute(EndSessionDocument, { id })).endSession;
}

/**
 * Ends every session of the person but this one.
 *
 * @returns True.
 */
export async function endOtherSessions(): Promise<boolean> {
  return (await execute(EndOtherSessionsDocument, {})).endOtherSessions;
}

/**
 * Lists the API keys.
 *
 * @returns The keys, newest first, and never the keys themselves.
 */
export async function listApiKeys() {
  return (await execute(ApiKeysDocument, {})).apiKeys;
}

/** An API key, as it is listed. */
export type ApiKey = Awaited<ReturnType<typeof listApiKeys>>[number];

/**
 * Makes an API key.
 *
 * @param request - Its name, and in how many days it expires; never, when left out.
 * @returns The key, this once, and how it is listed.
 */
export async function createApiKey(request: { name: string; expiresInDays?: number }) {
  return (await execute(CreateApiKeyDocument, request)).createApiKey;
}

/** A key that was just made. */
export type CreatedApiKey = Awaited<ReturnType<typeof createApiKey>>;

/**
 * Revokes an API key.
 *
 * @param id - The key.
 * @returns Its id.
 */
export async function revokeApiKey(id: string): Promise<string> {
  return (await execute(RevokeApiKeyDocument, { id })).revokeApiKey;
}

/**
 * Pairs with a sign-in provider.
 *
 * @param setupUrl - The setup URL it gave.
 * @returns How sign-in is set up now.
 */
export async function pairSso(setupUrl: string) {
  return (await execute(PairSsoDocument, { setupUrl })).pairSso;
}

/**
 * Forgets a paired provider.
 *
 * @param id - The provider.
 * @returns How sign-in is set up now.
 */
export async function unpairSso(id: string) {
  return (await execute(UnpairSsoDocument, { id })).unpairSso;
}

/** Where the routes for files are. */
const FILE_ROUTES = '/api/skills';

/**
 * Sends files to an HTTP route.
 *
 * @param method - The route's method.
 * @param path - The route.
 * @param body - The files.
 * @returns The skill they went to.
 */
async function upload(method: 'POST' | 'PUT', path: string, body: unknown): Promise<UploadedSkill> {
  const response = await authorizedFetch(path, { method, body });
  const isRefused = response.ok === false;
  if (isRefused) {
    throw await toRequestError(response);
  }
  return uploadedSkillSchema.parse(await response.json());
}

/**
 * Builds the HTTP route of one skill.
 *
 * @param id - The skill.
 * @returns The path, to append sub-resources to.
 */
function skillRoute(id: string): string {
  return `${FILE_ROUTES}/${id}`;
}

/**
 * Creates a skill from an upload, or replaces one.
 *
 * @param body - The files, normalized by skill-upload.
 * @returns The skill.
 */
export function importSkill(body: ImportSkillRequest): Promise<UploadedSkill> {
  return upload('POST', `${FILE_ROUTES}/import`, body);
}

/**
 * Uploads one supporting file.
 *
 * @param skill - The skill, and the version the upload is based on.
 * @param file - The file.
 * @returns The skill. Throws 409 (`stale_edit`) when that file has changed since that version.
 */
export function uploadSkillFile({ id, version }: SkillBase, file: SkillFileContent): Promise<SkillBase> {
  return upload('PUT', `${skillRoute(id)}/files`, { ...file, baseVersion: version });
}

/**
 * Fetches a skill's .zip export.
 *
 * @param id - The skill.
 * @returns The archive, for the caller to offer as a download.
 */
export async function exportSkill(id: string): Promise<Blob> {
  const response = await authorizedFetch(`${skillRoute(id)}/export`);
  const isRefused = response.ok === false;
  if (isRefused) {
    throw await toRequestError(response);
  }
  return response.blob();
}

/** Where the whole-server backup routes are. */
const BACKUP_ROUTE = '/api/backup';

/**
 * Fetches a whole-server backup: every skill, and by scope the workspaces and the settings.
 *
 * @param scope - What the archive carries.
 * @returns The archive, for the caller to offer as a download.
 */
export async function exportBackup(scope: BackupScope): Promise<Blob> {
  const response = await authorizedFetch(`${BACKUP_ROUTE}?scope=${scope}`);
  const isRefused = response.ok === false;
  if (isRefused) {
    throw await toRequestError(response);
  }
  return response.blob();
}

/**
 * Restores a whole-server backup.
 *
 * @param zip - The archive, as the file picker handed it over.
 * @param isReplacing - Whether skills that differ are replaced, keeping their history.
 * @returns What the server did with it, per skill and — when the zip carried them — per workspace and the settings.
 */
export async function importBackup(zip: Blob, isReplacing: boolean): Promise<BackupReport> {
  const response = await authorizedFetch(`${BACKUP_ROUTE}?replace=${isReplacing}`, {
    method: 'POST',
    rawBody: zip,
    contentType: 'application/zip',
  });
  const isRefused = response.ok === false;
  if (isRefused) {
    throw await toRequestError(response);
  }
  return backupReportSchema.parse(await response.json());
}

/**
 * Tells whether a request failed for a reason the UI does something about.
 *
 * @param error - What a request threw.
 * @param code - The reason.
 * @returns True when it did.
 */
export function failedWith(error: unknown, code: ApiErrorCode): boolean {
  return error instanceof ApiRequestError && error.code === code;
}

/**
 * Tells whether a request failed because what it asked for is not there.
 *
 * @param error - What a request threw; null when it did not.
 * @returns True when it did.
 */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === HttpStatus.NotFound;
}
