// The whole-server backup: every skill, and — by scope — the workspaces and the settings, in one .zip.
// Skills lay out the way a folder of skills does; a git-linked skill carries a git-info.json instead
// of its content, so a restore re-links it and syncs from the repo rather than copying bytes.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type {
  BackupGitInfo,
  BackupManifest,
  BackupReport,
  BackupScope,
  BackupSettingsOutcome,
  BackupSkillOutcome,
  BackupWorkspaceOutcome,
  GitSource,
  SkillFormat,
  SkillSource,
  UpdateSettingsRequest,
  Workspace,
  WorkspaceConfig,
} from '@mcp-skills/shared';
import {
  BACKUP_FILES,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupGitInfoSchema,
  backupManifestSchema,
  backupReportSchema,
  backupSettingsSchema,
  backupWorkspacesSchema,
  byName,
  HttpStatus,
  importedSkillNameSchema,
  readZipModes,
  SLUG_MAX_LENGTH,
  settingsFileSchema,
  slugWithoutDots,
} from '@mcp-skills/shared';
import { type UnzipFileInfo, unzipSync, type Zippable, zipSync } from 'fflate';
import { PEOPLE_ONLY } from '../auth/middleware.ts';
import { parseDocument, requireStorable } from '../config/skill-content.ts';
import type { BundleFile, SkillBundle } from '../config/skill-dir.ts';
import { layOut } from '../config/skill-dir.ts';
import { isBinary } from '../config/skill-files.ts';
import { SKILL_FILE } from '../config/skill-layout.ts';
import type { ConfigStore, WorkspacePatch } from '../config/store.ts';
import { ZIP_EXECUTABLE_MODE, ZIP_FILE_MODE, ZIP_MODE_SHIFT, ZIP_OS_UNIX } from '../config/store.ts';
import { BACKUP_DEFAULTS, type BackupSettings, type TransferSettings } from '../core/defaults.ts';
import { errorMessage, HttpError } from '../core/errors.ts';
import { callWithinLimit, ServerUnreachableError } from './vault.ts';

/** How a backup is restored. */
export interface RestoreOptions {
  /** Whether a skill that differs is replaced, its history kept. */
  isReplacing: boolean;
  /** Whether the caller may change the settings: a person, the bridge or the skills command, never another key. */
  mayChangeSettings: boolean;
}

/** What one entry of the zip turned out to be, for the report when it is no skill. */
interface SkippedEntry {
  entry: string;
  reason: string;
}

/** A skill the zip holds, before it is restored: a folder's or a lone file's entry, and the name to restore it under. */
interface ZipSkill {
  /** The entry it came from — the folder or the lone file — for reports. */
  entry: string;
  /** The name to restore it under, already a valid one. */
  name: string;
}

/** A skill the zip holds as files. */
interface ZipFileSkill extends ZipSkill {
  gitInfo?: undefined;
  bundle: SkillBundle;
}

/** A skill the zip holds as a link to a git repo. */
interface ZipGitSkill extends ZipSkill {
  gitInfo: BackupGitInfo;
  bundle?: undefined;
}

/** One file a skill's folder holds beside its document. */
interface ZipFile {
  /** The entry's path in the archive, to look its mode up by. */
  entry: string;
  /** Its path within the skill's folder. */
  rel: string;
  bytes: Uint8Array;
}

/** What one top-level folder of the zip holds. */
interface ZipFolder {
  document?: Uint8Array;
  gitInfo?: Uint8Array;
  files: ZipFile[];
}

/**
 * Tells whether a zip entry's path stays inside the archive: no `..` segment, no absolute path, no
 * backslash. A path that fails is no skill, whatever else it holds.
 *
 * @param entry - The entry's path, as the zip holds it.
 * @returns True when it is safe to read.
 */
function isSafeZipPath(entry: string): boolean {
  return (
    entry !== '' &&
    entry.includes('\\') === false &&
    entry.startsWith('/') === false &&
    entry.split('/').includes('..') === false
  );
}

/**
 * Builds the options a zip entry is written with: a Unix mode, so an executable file stays executable
 * on the far side of the archive.
 *
 * @param executable - Whether the file may be run.
 * @returns The options for `zipSync`.
 */
function zipModeOptions(executable: boolean): { os: number; attrs: number } {
  const mode = executable ? ZIP_EXECUTABLE_MODE : ZIP_FILE_MODE;
  return { os: ZIP_OS_UNIX, attrs: mode * ZIP_MODE_SHIFT };
}

/**
 * Writes text into a zip entry.
 *
 * @param text - The text.
 * @returns The entry for `zipSync`.
 */
function zipText(text: string): [Uint8Array, { os: number; attrs: number }] {
  return [Buffer.from(text), zipModeOptions(false)];
}

/**
 * Takes a workspace as its config, without the id and version a target makes for itself.
 *
 * @param workspace - The stored workspace.
 * @returns Its config.
 */
function workspaceConfigOf({ id: _id, version: _version, ...config }: Workspace): WorkspaceConfig {
  return config;
}

/**
 * Builds the whole-server backup.
 *
 * @param store - The store to read.
 * @param scope - What it carries: skills alone, skills plus workspaces, or everything.
 * @param serverVersion - The version to record in the manifest.
 * @param [exportedAt] - When it is made, as the manifest records it.
 * @returns The archive.
 */
export async function buildBackupZip(
  store: ConfigStore,
  scope: BackupScope,
  serverVersion: string,
  exportedAt: Date = new Date(),
): Promise<Buffer> {
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    scope,
    exportedAt: exportedAt.toISOString(),
    serverVersion,
  };
  const entries: Zippable = { [BACKUP_FILES.manifest]: zipText(JSON.stringify(manifest, null, 2)) };
  for (const skill of store.getSkills()) {
    if (skill.source !== undefined) {
      const info: BackupGitInfo = { source: skill.source, global: skill.global, readOnly: skill.readOnly };
      entries[`${skill.name}/${BACKUP_FILES.gitInfo}`] = zipText(JSON.stringify(info, null, 2));
      continue;
    }
    const bundle = await store.readBundle({ id: skill.id });
    for (const [rel, { content, executable }] of layOut(bundle)) {
      entries[rel] = [content, zipModeOptions(executable === true)];
    }
  }
  if (scope !== 'skills') {
    entries[BACKUP_FILES.workspaces] = zipText(JSON.stringify(store.getWorkspaces().map(workspaceConfigOf), null, 2));
  }
  if (scope === 'all') {
    entries[BACKUP_FILES.settings] = zipText(JSON.stringify(store.getSettings(), null, 2));
  }
  return Buffer.from(zipSync(entries));
}

/**
 * Parses a zip entry's JSON.
 *
 * @param entry - The entry's bytes.
 * @param name - The entry's file name, for the error.
 * @returns What it holds.
 * @throws {@link HttpError} When it is no JSON (400).
 */
function parseJson(entry: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(Buffer.from(entry).toString('utf8'));
  } catch {
    throw new HttpError(HttpStatus.BadRequest, `Its ${name} is no JSON`);
  }
}

/**
 * Reads a backup's manifest, refusing an archive that is none.
 *
 * @param files - The zip's entries.
 * @returns The manifest.
 * @throws {@link HttpError} When there is no manifest, or it is not one of this version (400).
 */
function readManifest(files: Record<string, Uint8Array>): BackupManifest {
  const entry = files[BACKUP_FILES.manifest];
  if (entry === undefined) {
    throw new HttpError(HttpStatus.BadRequest, 'That .zip holds no manifest.json, so it is no backup');
  }
  const parsed = backupManifestSchema.safeParse(parseJson(entry, BACKUP_FILES.manifest));
  if (parsed.success === false) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `Its manifest is not one of this version: ${parsed.error.issues[0]?.message ?? 'it is malformed'}`,
      'a backup is mcp-skills-backup, version 1',
    );
  }
  return parsed.data;
}

/**
 * Tells whether two git sources point at the same place: the same repo, ref and folder.
 *
 * @param stored - The link the skill has, if any.
 * @param link - The link the backup carries.
 * @returns True when they are the same source.
 */
function isSameGitSource(stored: SkillSource | undefined, link: GitSource): boolean {
  return (
    stored !== undefined &&
    stored.repo === link.repo &&
    stored.ref === link.ref &&
    (stored.path ?? '') === (link.path ?? '')
  );
}

/**
 * Reads one skill's document out of the zip, the way a folder of skills reads it.
 *
 * @param fallbackName - The folder's or file's stem, when the document declares no name.
 * @param format - The layout.
 * @param bytes - The document's bytes.
 * @returns The bundle, or the reason it is no skill.
 */
function skillFromDocument(
  fallbackName: string,
  format: SkillFormat,
  bytes: Uint8Array,
): { bundle: SkillBundle } | { reason: string } {
  const content = Buffer.from(bytes);
  if (isBinary(content)) {
    return { reason: 'it is not UTF-8 text' };
  }
  const document = content.toString('utf8');
  try {
    const parsed = parseDocument(document);
    requireStorable(parsed);
    const name = parsed.name ?? importedSkillNameSchema.safeParse(fallbackName).data;
    if (name === undefined) {
      return { reason: `name "${fallbackName}" is not a valid slug (set a valid \`name\` in its frontmatter)` };
    }
    return { bundle: { name, format, document, files: [], folders: [] } };
  } catch (error) {
    return { reason: errorMessage(error) };
  }
}

/**
 * Lists the supporting files of a skill's folder, with the executable bits the archive says.
 *
 * @param folder - What the zip holds for the folder.
 * @param modes - Which entries are executable.
 * @returns The supporting files.
 */
function supportFiles(folder: ZipFolder, modes: Map<string, boolean>): BundleFile[] {
  return folder.files.map(({ entry, rel, bytes }) => ({
    path: rel,
    content: Buffer.from(bytes),
    ...(modes.has(entry) ? { executable: modes.get(entry) === true } : {}),
  }));
}

/**
 * Groups the zip's entries into skills, the way `readSkillsFolder` groups a folder: a folder with a
 * SKILL.md is a directory skill, a lone `.md` is a single-file skill, a folder with a `git-info.json`
 * is a link to re-establish, and everything else is no skill.
 *
 * @param files - The zip's entries.
 * @param modes - Which entries are executable, as the archive's central directory says.
 * @returns The skills in order of their entries, and the entries that are none, each with its reason.
 */
function groupZipSkills(
  files: Record<string, Uint8Array>,
  modes: Map<string, boolean>,
): { found: (ZipFileSkill | ZipGitSkill)[]; skipped: SkippedEntry[] } {
  const skipped: SkippedEntry[] = [];
  const flat: { entry: string; bytes: Uint8Array }[] = [];
  const folders = new Map<string, ZipFolder>();

  for (const [entry, bytes] of Object.entries(files)) {
    if (entry.endsWith('/') || entry === '') {
      continue; // A folder holds nothing itself.
    }
    if (entry === BACKUP_FILES.manifest || entry === BACKUP_FILES.workspaces || entry === BACKUP_FILES.settings) {
      continue; // Metadata, read elsewhere.
    }
    if (isSafeZipPath(entry) === false) {
      skipped.push({ entry, reason: 'its path is not safe' });
      continue;
    }
    const slash = entry.indexOf('/');
    if (slash === -1) {
      if (entry.endsWith('.md')) {
        flat.push({ entry, bytes });
      } else {
        skipped.push({ entry, reason: 'it is no skill' });
      }
      continue;
    }
    const top = entry.slice(0, slash);
    const folder = folders.get(top) ?? { files: [] };
    folders.set(top, folder);
    const rest = entry.slice(slash + 1);
    if (rest === BACKUP_FILES.gitInfo) {
      folder.gitInfo = bytes;
    } else if (rest === SKILL_FILE) {
      folder.document = bytes;
    } else {
      folder.files.push({ entry, rel: rest, bytes });
    }
  }

  const found: (ZipFileSkill | ZipGitSkill)[] = [];
  for (const [top, folder] of folders) {
    if (folder.gitInfo !== undefined && folder.document !== undefined) {
      skipped.push({ entry: top, reason: 'it holds both git-info.json and SKILL.md' });
      continue;
    }
    if (folder.gitInfo !== undefined) {
      const link = parseGitInfo(folder.gitInfo);
      if ('reason' in link) {
        skipped.push({ entry: top, reason: link.reason });
        continue;
      }
      const name = importedSkillNameSchema.safeParse(top).data;
      if (name === undefined) {
        skipped.push({ entry: top, reason: `name "${top}" is not a valid slug` });
        continue;
      }
      found.push({ entry: top, name, gitInfo: link.gitInfo });
      continue;
    }
    if (folder.document === undefined) {
      skipped.push({ entry: top, reason: 'it has no SKILL.md' });
      continue;
    }
    const skill = skillFromDocument(top, 'dir', folder.document);
    if ('reason' in skill) {
      skipped.push({ entry: top, reason: skill.reason });
      continue;
    }
    skill.bundle.files = supportFiles(folder, modes);
    found.push({ entry: top, name: skill.bundle.name, bundle: skill.bundle });
  }
  for (const { entry, bytes } of flat) {
    const skill = skillFromDocument(entry.slice(0, -'.md'.length), 'file', bytes);
    if ('reason' in skill) {
      skipped.push({ entry, reason: skill.reason });
      continue;
    }
    found.push({ entry, name: skill.bundle.name, bundle: skill.bundle });
  }

  found.sort(byName);
  const kept: (ZipFileSkill | ZipGitSkill)[] = [];
  for (const skill of found) {
    const clash = kept.find((other) => other.name === skill.name);
    if (clash !== undefined) {
      skipped.push({ entry: skill.entry, reason: `"${clash.entry}" already provides the name "${skill.name}"` });
      continue;
    }
    kept.push(skill);
  }
  return { found: kept, skipped };
}

/**
 * Reads a git-linked skill's `git-info.json`.
 *
 * @param bytes - The entry's bytes.
 * @returns The link, or the reason it is none.
 */
function parseGitInfo(bytes: Uint8Array): { gitInfo: BackupGitInfo } | { reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return { reason: 'its git-info.json is no JSON' };
  }
  const parsed = backupGitInfoSchema.safeParse(value);
  if (parsed.success === false) {
    return { reason: `its git-info.json is no link: ${parsed.error.issues[0]?.message ?? 'it is malformed'}` };
  }
  return { gitInfo: parsed.data };
}

/**
 * Restores one skill: its files through `loadBundle`, or its link re-established and synced.
 *
 * @param store - Where to restore it.
 * @param skill - What the zip holds.
 * @param isReplacing - Whether a skill that differs is replaced.
 * @returns What it came to.
 */
async function restoreSkill(
  store: ConfigStore,
  skill: ZipFileSkill | ZipGitSkill,
  isReplacing: boolean,
): Promise<BackupSkillOutcome> {
  if (skill.gitInfo !== undefined) {
    return restoreGitSkill(store, skill, isReplacing);
  }
  try {
    const result = await store.loadBundle(skill.bundle, isReplacing);
    return {
      name: skill.name,
      result,
      ...(result === 'differs' ? { detail: 'it differs (--replace replaces it, keeping its history)' } : {}),
    };
  } catch (error) {
    return { name: skill.name, result: 'failed', detail: errorMessage(error) };
  }
}

/**
 * Restores a git-linked skill: a new one is linked and fetched, one already linked to the same source
 * is synced, and one that exists otherwise is left alone unless replacement is asked for.
 *
 * @param store - Where to restore it.
 * @param skill - What the zip holds.
 * @param isReplacing - Whether an existing skill is re-linked to its source.
 * @returns What it came to.
 */
async function restoreGitSkill(
  store: ConfigStore,
  skill: ZipGitSkill,
  isReplacing: boolean,
): Promise<BackupSkillOutcome> {
  const { gitInfo } = skill;
  const { source } = gitInfo;
  const link: GitSource = {
    repo: source.repo,
    ...(source.ref !== undefined && { ref: source.ref }),
    ...(source.path !== undefined && { path: source.path }),
  };
  const failed = (detail: string): BackupSkillOutcome => ({ name: skill.name, result: 'failed', detail });
  const existing = store.getSkill(skill.name);
  if (existing === undefined) {
    try {
      const made = await store.importSkillFromSource({ name: skill.name, source: link, global: gitInfo.global });
      if (gitInfo.readOnly === true) {
        await store.updateSkill({ id: made.id }, { readOnly: true });
      }
      return { name: skill.name, result: 'added' };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
  if (isSameGitSource(existing.source, link)) {
    try {
      await store.syncSkill({ id: existing.id });
      return { name: skill.name, result: 'synced' };
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
  if (isReplacing === false) {
    return {
      name: skill.name,
      result: 'differs',
      detail:
        existing.source === undefined
          ? 'it exists, unlinked (--replace re-links it to the source)'
          : 'it exists, linked elsewhere (--replace re-links it)',
    };
  }
  try {
    await store.linkSkillSource({ id: existing.id }, link);
    return { name: skill.name, result: 'linked' };
  } catch (error) {
    return failed(errorMessage(error));
  }
}

/**
 * Tells whether two lists hold the same names, in any order.
 *
 * @param a - One list, each name once.
 * @param b - The other.
 * @returns True when they hold the same names.
 */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name) => b.includes(name));
}

/**
 * Tells whether a workspace is already what the backup carries. Skills the target does not have are
 * left out of the comparison: they cannot be members there, so they change nothing.
 *
 * @param existing - The workspace the target has.
 * @param config - The workspace the backup carries.
 * @param store - The target, to ask which skills exist.
 * @returns True when restoring would change nothing.
 */
function isSameWorkspace(existing: Workspace, config: WorkspaceConfig, store: ConfigStore): boolean {
  const kept = [...new Set(config.skills)].filter((name) => store.getSkill(name) !== undefined);
  return (
    existing.name === config.name &&
    existing.enabled === config.enabled &&
    (existing.description ?? undefined) === (config.description ?? undefined) &&
    (existing.skillToolMode ?? undefined) === (config.skillToolMode ?? undefined) &&
    sameNames(existing.skills, kept)
  );
}

/**
 * Finds a free slug for a workspace whose own holds dots: `a.b` is `a_b`, or `a_b__2` when that is taken.
 *
 * @param slug - The slug with dots.
 * @param taken - The slugs that are not free.
 * @returns The slug, at most {@link SLUG_MAX_LENGTH} characters long.
 */
function freeSlugFor(slug: string, taken: ReadonlySet<string>): string {
  const base = slugWithoutDots(slug);
  let candidate = base;
  for (let number = 2; taken.has(candidate); number += 1) {
    const suffix = `__${number}`;
    candidate = base.slice(0, SLUG_MAX_LENGTH - suffix.length) + suffix;
  }
  return candidate;
}

/**
 * Takes the dots out of the workspaces' slugs.
 *
 * @param configs - What the zip carries.
 * @returns The workspaces in the same order, each with a slug of its own.
 *
 * @remarks
 * Slugs are numbered in byte order, as the `workspace_slugs_without_dots` migration numbers them, so a backup made
 * before that migration is restored onto the workspaces it renamed.
 */
function withoutDottedSlugs(configs: WorkspaceConfig[]): WorkspaceConfig[] {
  const taken = new Set(configs.map((config) => config.slug));
  const newSlugs = new Map<WorkspaceConfig, string>();
  const dotted = configs
    .filter((config) => config.slug.includes('.'))
    .sort((a, b) => Buffer.compare(Buffer.from(a.slug), Buffer.from(b.slug)));
  for (const config of dotted) {
    const slug = freeSlugFor(config.slug, taken);
    taken.add(slug);
    newSlugs.set(config, slug);
  }
  return configs.map((config) => ({ ...config, slug: newSlugs.get(config) ?? config.slug }));
}

/**
 * Restores the workspaces: each created, updated to the backup's shape, or left as it is when it
 * already matches.
 *
 * @param store - Where to restore them.
 * @param configs - What the zip carries.
 * @returns One outcome per workspace, in the zip's order.
 */
async function restoreWorkspaces(store: ConfigStore, configs: WorkspaceConfig[]): Promise<BackupWorkspaceOutcome[]> {
  const outcomes: BackupWorkspaceOutcome[] = [];
  for (const config of configs) {
    const existing = store.getWorkspace(config.slug);
    const failed = (detail: string): BackupWorkspaceOutcome => ({ slug: config.slug, result: 'failed', detail });
    if (existing === undefined) {
      try {
        await store.createWorkspace(config);
        outcomes.push({ slug: config.slug, result: 'created' });
      } catch (error) {
        outcomes.push(failed(errorMessage(error)));
      }
      continue;
    }
    if (isSameWorkspace(existing, config, store)) {
      outcomes.push({ slug: config.slug, result: 'unchanged' });
      continue;
    }
    const patch: WorkspacePatch = {
      name: config.name,
      enabled: config.enabled,
      skills: config.skills,
      ...(config.description !== undefined && { description: config.description }),
      ...(config.skillToolMode !== undefined && { skillToolMode: config.skillToolMode }),
    };
    try {
      await store.updateWorkspace({ id: existing.id }, patch);
      outcomes.push({ slug: config.slug, result: 'updated' });
    } catch (error) {
      outcomes.push(failed(errorMessage(error)));
    }
  }
  return outcomes;
}

/**
 * Restores the settings: the keys an operator may change, as the backup carries them. The port is
 * left to the target's environment, and accounts and keys are never in a backup at all.
 *
 * @param store - Where to restore them.
 * @param patch - The keys of `settings.json` an operator may change, as it holds them.
 * @returns What it came to.
 */
async function restoreSettings(store: ConfigStore, patch: UpdateSettingsRequest): Promise<BackupSettingsOutcome> {
  if (Object.keys(patch).length === 0) {
    return { result: 'skipped', detail: 'it carries no setting an operator may change' };
  }
  try {
    await store.updateSettings(patch);
    return { result: 'applied' };
  } catch (error) {
    return { result: 'failed', detail: errorMessage(error) };
  }
}

/**
 * Unpacks an uploaded archive, refusing one whose entries would unpack past the backup's limits.
 *
 * @param zip - The archive.
 * @param [limits] - How much it may unpack to.
 * @returns Its entries, by path.
 * @throws {@link HttpError} When it is no .zip, or holds more entries or bytes than the limits allow (400).
 */
export function unpackBounded(
  zip: Buffer,
  limits: Pick<BackupSettings, 'maxUnpackedBytes' | 'maxEntries'> = BACKUP_DEFAULTS,
): Record<string, Uint8Array> {
  const { maxUnpackedBytes, maxEntries } = limits;
  let entries = 0;
  let unpackedBytes = 0;
  const countEntry = ({ originalSize }: UnzipFileInfo): boolean => {
    entries += 1;
    unpackedBytes += originalSize;
    if (entries > maxEntries) {
      throw new HttpError(HttpStatus.BadRequest, `The archive holds more than ${maxEntries} entries`);
    }
    if (unpackedBytes > maxUnpackedBytes) {
      throw new HttpError(HttpStatus.BadRequest, `The archive unpacks to more than ${maxUnpackedBytes} bytes`);
    }
    return true;
  };
  try {
    return unzipSync(new Uint8Array(zip), { filter: countEntry });
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(HttpStatus.BadRequest, 'That is not a .zip archive');
  }
}

/**
 * Restores a backup zip into the store.
 *
 * @param store - Where to restore it.
 * @param zip - The archive.
 * @param options - How it is restored.
 * @param options.isReplacing - Whether a skill that differs is replaced, its history kept.
 * @param options.mayChangeSettings - Whether the caller may change the settings; when not, they are skipped.
 * @returns What it did, per skill and — when the zip carried them — per workspace and the settings.
 * @throws {@link HttpError} When the archive is no backup of this version, or its metadata is malformed (400);
 * nothing is restored then. A skill whose restore throws is reported `failed` and the rest go on.
 */
export async function restoreBackupZip(
  store: ConfigStore,
  zip: Buffer,
  { isReplacing, mayChangeSettings }: RestoreOptions,
): Promise<BackupReport> {
  const files = unpackBounded(zip);
  const manifest = readManifest(files);

  let workspaceConfigs: WorkspaceConfig[] | undefined;
  const workspacesEntry = files[BACKUP_FILES.workspaces];
  if (workspacesEntry !== undefined) {
    const parsed = backupWorkspacesSchema.safeParse(parseJson(workspacesEntry, BACKUP_FILES.workspaces));
    if (parsed.success === false) {
      throw new HttpError(
        HttpStatus.BadRequest,
        `Its workspaces.json is malformed: ${parsed.error.issues[0]?.message ?? ''}`,
      );
    }
    workspaceConfigs = withoutDottedSlugs(parsed.data);
  }

  let settingsPatch: UpdateSettingsRequest | undefined;
  const settingsEntry = files[BACKUP_FILES.settings];
  if (settingsEntry !== undefined) {
    const settingsRaw = parseJson(settingsEntry, BACKUP_FILES.settings);
    const checked = settingsFileSchema.safeParse(settingsRaw);
    if (checked.success === false) {
      throw new HttpError(
        HttpStatus.BadRequest,
        `Its settings.json is no settings: ${checked.error.issues[0]?.message ?? ''}`,
      );
    }
    settingsPatch = backupSettingsSchema.parse(settingsRaw);
  }

  const { found, skipped } = groupZipSkills(files, readZipModes(new Uint8Array(zip)));
  const skills: BackupSkillOutcome[] = skipped.map(({ entry, reason }) => ({
    name: entry,
    result: 'skipped',
    detail: reason,
  }));
  for (const skill of found) {
    skills.push(await restoreSkill(store, skill, isReplacing));
  }

  const report: BackupReport = { manifest, skills };
  if (workspaceConfigs !== undefined) {
    report.workspaces = await restoreWorkspaces(store, workspaceConfigs);
  }
  if (settingsPatch !== undefined) {
    report.settings = mayChangeSettings
      ? await restoreSettings(store, settingsPatch)
      : { result: 'skipped', detail: PEOPLE_ONLY };
  }
  return report;
}

/**
 * Reads a backup archive from a file.
 *
 * @param zipPath - The file, absolute.
 * @returns Its bytes.
 * @throws When there is no such file.
 */
export async function readBackupZip(zipPath: string): Promise<Buffer> {
  if (existsSync(zipPath) === false) {
    throw new Error(`There is no file ${zipPath}`);
  }
  return readFile(zipPath);
}

/**
 * Reads a server's refusal of a backup request.
 *
 * @param response - The failed response.
 * @returns What it says, or its status.
 */
async function refusal(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const error =
    typeof body === 'object' && body !== null && 'error' in body ? (body as { error: unknown }).error : undefined;
  return typeof error === 'string' && error !== '' ? error : `status ${response.status}`;
}

/**
 * Downloads a backup from a running server.
 *
 * @param baseUrl - Where its backup route is.
 * @param token - Its bearer token; null when it wants none.
 * @param scope - What to ask for.
 * @param [overrides] - The time limit, where a test needs a short one.
 * @returns The archive.
 * @throws {@link ServerUnreachableError} When nothing answers in time.
 */
export function downloadBackupZip(
  baseUrl: string,
  token: string | null,
  scope: BackupScope,
  overrides: Partial<TransferSettings> = {},
): Promise<Buffer> {
  return callWithinLimit(
    baseUrl,
    async (signal) => {
      let response: Response;
      try {
        const headers: Record<string, string> = token === null ? {} : { Authorization: `Bearer ${token}` };
        response = await fetch(`${baseUrl}?scope=${scope}`, { headers, signal });
      } catch (cause) {
        throw new ServerUnreachableError(`No server answers at ${baseUrl}`, { cause });
      }
      if (response.ok === false) {
        throw new Error(`The server at ${baseUrl} answered: ${await refusal(response)}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
    overrides,
  );
}

/**
 * Uploads a backup to a running server, and reads what it did with it.
 *
 * @param baseUrl - Where its backup route is.
 * @param token - Its bearer token; null when it wants none.
 * @param zip - The archive.
 * @param isReplacing - Whether skills that differ are replaced.
 * @param [overrides] - The time limit, where a test needs a short one.
 * @returns The report.
 * @throws {@link ServerUnreachableError} When nothing answers in time.
 */
export function uploadBackupZip(
  baseUrl: string,
  token: string | null,
  zip: Buffer,
  isReplacing: boolean,
  overrides: Partial<TransferSettings> = {},
): Promise<BackupReport> {
  return callWithinLimit(
    baseUrl,
    async (signal) => {
      let response: Response;
      try {
        const headers: Record<string, string> = token === null ? {} : { Authorization: `Bearer ${token}` };
        response = await fetch(`${baseUrl}?replace=${isReplacing}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/zip', ...headers },
          body: new Uint8Array(zip),
          signal,
        });
      } catch (cause) {
        throw new ServerUnreachableError(`No server answers at ${baseUrl}`, { cause });
      }
      if (response.ok === false) {
        throw new Error(`The server at ${baseUrl} answered: ${await refusal(response)}`);
      }
      return backupReportSchema.parse(await response.json());
    },
    overrides,
  );
}

/**
 * Prints a restore's report as lines, one per skill and workspace, then one that sums up.
 *
 * @param report - What the restore did.
 * @returns The lines.
 */
export function backupReportLines(report: BackupReport): string[] {
  const withDetail = (name: string, result: string, detail: string | undefined): string =>
    `${name}: ${result}${detail === undefined ? '' : `, ${detail}`}`;
  const lines = report.skills.map(({ name, result, detail }) => withDetail(name, result, detail));
  for (const { slug, result, detail } of report.workspaces ?? []) {
    lines.push(withDetail(`workspace ${slug}`, result, detail));
  }
  if (report.settings !== undefined) {
    lines.push(withDetail('settings', report.settings.result, report.settings.detail));
  }
  const count = (result: BackupSkillOutcome['result']) =>
    report.skills.filter((skill) => skill.result === result).length;
  const synced = count('synced') + count('linked');
  const notImported = count('differs') + count('failed') + count('skipped');
  lines.push(
    `${count('added')} added, ${count('replaced')} replaced, ${count('unchanged')} unchanged, ` +
      `${synced} synced, ${notImported} not imported`,
  );
  return lines;
}

/**
 * Tells whether a restore left something behind: a skill that differs or failed, a workspace or the
 * settings that failed. Skipped entries are no skill, not a failure.
 *
 * @param report - What the restore did.
 * @returns True when the caller should exit non-zero.
 */
export function backupImportFailed(report: BackupReport): boolean {
  const left = (result: string) => result === 'differs' || result === 'failed';
  return (
    report.skills.some((skill) => left(skill.result)) ||
    (report.workspaces ?? []).some((workspace) => workspace.result === 'failed') ||
    report.settings?.result === 'failed'
  );
}
