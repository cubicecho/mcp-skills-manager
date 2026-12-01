import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  GitSource,
  SettingsFile,
  SettingsView,
  Skill,
  SkillFileRead,
  SkillSource,
  SkillUsage,
  SkillVersionDetail,
  SkillVersionSummary,
  UpdateSkillRequest,
  Workspace,
  WorkspaceConfig,
} from '@mcp-skills/shared';
import {
  ApiErrorCode,
  HttpStatus,
  normalizeTags,
  SkillChange,
  settingsFileSchema,
  settingsViewSchema,
  slugSchema,
  workspaceConfigSchema,
} from '@mcp-skills/shared';
import { type Zippable, zipSync } from 'fflate';
import { resolveAuth } from '../auth.ts';
import { AUTH_TOKEN_BYTES, CHANGE_DEBOUNCE_MS } from '../core/defaults.ts';
import type { DB, Transaction } from '../db/database.ts';
import { HttpError } from '../errors.ts';
import { serializeMarkdown } from '../skills/markdown.ts';
import { byName } from '../skills/skill-name.ts';
import { fetchGitFolder, type SkillSourceFetcher } from '../sources/git-fetch.ts';
import { SkillSync } from '../sources/skill-sync.ts';
import { importFiles } from './import-files.ts';
import * as records from './records.ts';
import {
  isSameDocument,
  parseDocument,
  requireStorable,
  type SkillContent,
  type SkillFlags,
  savedBody,
} from './skill-content.ts';
import { type BundleFile, layOut, type SkillBundle } from './skill-dir.ts';
import { isBinary, safeRelPath } from './skill-files.ts';
import { SKILL_FILE } from './skill-layout.ts';
import type { LockedSkill, NewSkill } from './skill-records.ts';
import * as skillRecords from './skill-records.ts';
import {
  addFolder,
  entriesAt,
  isSameTree,
  listEntries,
  movePath,
  putFile,
  removePath,
  type TreeEntry,
} from './skill-tree.ts';
import { STARTER_SKILL, STARTER_WORKSPACE } from './starter-skill.ts';
import { UsageTracker } from './usage-tracker.ts';

/** The fields of a skill's document an edit may carry, each checked on its own for a stale edit. */
const DOCUMENT_FIELDS = ['description', 'body', 'tags'] as const;

/** The zip format's number for Unix, whose entries carry a mode. */
const ZIP_OS_UNIX = 3;
/** The mode of a regular file. */
const ZIP_FILE_MODE = 0o100644;
/** The mode of an executable file. */
const ZIP_EXECUTABLE_MODE = 0o100755;
/** A zip entry's mode is in the upper 16 bits of its attributes. */
const ZIP_MODE_SHIFT = 65_536;

/** What loading a bundle came to. */
export type LoadResult = 'added' | 'replaced' | 'unchanged' | 'differs';

/** Which skill a call means: by name, or by id, which a later skill of the same name does not have. */
export type SkillRef = string | { id: string };

/** A point-in-time copy of everything the store holds; the payload of its `change` event. */
export interface ConfigState {
  /** Settings as stored, auth token included. */
  settings: SettingsFile;
  /** Every skill, sorted by name. */
  skills: Skill[];
  /** Every workspace, sorted by display name. */
  workspaces: Workspace[];
}

/** Which workspace a call means: by slug, or by id, which a later workspace of the same slug does not have. */
export type WorkspaceRef = string | { id: string };

/** A change to a workspace. */
export interface WorkspacePatch {
  name?: string;
  slug?: string;
  enabled?: boolean;
  description?: string;
  /** Every member, in order. */
  skills?: readonly SkillRef[];
  /** Null clears the override. */
  skillToolMode?: WorkspaceConfig['skillToolMode'] | null;
}

/** How a store starts. */
export interface InitOptions {
  /**
   * Whether an empty store gets the starter skill and workspace.
   *
   * @defaultValue `true`
   */
  isSeeding?: boolean;
}

/** What a store is built with. */
export interface ConfigStoreOptions {
  /** The migrated database. */
  db: DB;
  /** Where an older version's files are imported from, the first time. */
  dataDir: string;
  /**
   * Fetches a linked skill's folder from its git source.
   *
   * @defaultValue `fetchGitFolder`
   */
  fetchSource?: SkillSourceFetcher;
}

/**
 * Refuses a path that names the skill's own document, which is not a supporting file.
 *
 * @param rel - Safe path relative to the skill's folder.
 * @throws HttpError 400 when the path is SKILL.md.
 */
function requireNotSkillFile(rel: string): void {
  if (rel === SKILL_FILE) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `${SKILL_FILE} is the skill's own document, not a supporting file`,
      'change it by editing the skill body (update_skill or edit_skill over MCP)',
    );
  }
}

/**
 * Tells whether the fields an edit changes are as they were in the version it was based on.
 *
 * @param patch - The edit.
 * @param base - That version.
 * @param current - The skill now.
 * @returns True when they are.
 */
function isFreshDocument(patch: UpdateSkillRequest, base: SkillContent, current: SkillContent): boolean {
  const isSame = {
    description: base.description === current.description,
    body: base.body.trim() === current.body.trim(),
    tags: JSON.stringify(base.tags) === JSON.stringify(current.tags),
  };
  return DOCUMENT_FIELDS.every((field) => patch[field] === undefined || isSame[field]);
}

/**
 * Tells whether two versions hold the same content, files included.
 *
 * @param a - One version.
 * @param b - The other.
 * @returns True when they do.
 */
function isSameContent(a: SkillContent, b: SkillContent): boolean {
  return a.format === b.format && isSameDocument(a, b) && isSameTree(a.entries, b.entries);
}

/**
 * Says an edit was based on what is no longer there.
 *
 * @param message - What has become of it.
 * @returns The error.
 */
function staleEdit(message: string): HttpError {
  return new HttpError(HttpStatus.Conflict, message, 'load it again, and make the change to what it says now', {
    code: ApiErrorCode.StaleEdit,
  });
}

/**
 * Says no skill has a name.
 *
 * @param name - The name.
 * @returns The error.
 */
function unknownSkill(name: string): HttpError {
  return new HttpError(
    HttpStatus.NotFound,
    `Unknown skill "${name}"`,
    'no skill has that name; list the skills to see the names that exist',
  );
}

/**
 * Says no skill has an id.
 *
 * @returns The error.
 */
function goneSkill(): HttpError {
  return new HttpError(
    HttpStatus.NotFound,
    'That skill has been deleted',
    'list the skills to see the ones that exist',
  );
}

/**
 * Says a name is taken.
 *
 * @param name - The name.
 * @returns The error.
 */
function takenName(name: string): HttpError {
  return new HttpError(HttpStatus.Conflict, `Skill "${name}" already exists`);
}

/**
 * Says a workspace's slug is taken.
 *
 * @param slug - The slug.
 * @returns The error.
 */
function takenSlug(slug: string): HttpError {
  return new HttpError(HttpStatus.Conflict, `Workspace "${slug}" already exists`);
}

/**
 * Says a skill has no such file.
 *
 * @param name - The skill.
 * @param rel - The path.
 * @returns The error.
 */
function unknownFile(name: string, rel: string): HttpError {
  return new HttpError(HttpStatus.NotFound, `No file "${rel}" in skill "${name}"`);
}

/**
 * Says a path is a folder.
 *
 * @param rel - The path.
 * @returns The error.
 */
function notAFile(rel: string): HttpError {
  return new HttpError(HttpStatus.BadRequest, `"${rel}" is a directory, not a file`);
}

/**
 * Renders a file's bytes as the API gives them.
 *
 * @param path - The file's path.
 * @param buffer - Its bytes.
 * @param version - The skill's version it was read at.
 * @returns The content as UTF-8 text, or as base64 when it is binary.
 */
function toFileRead(path: string, buffer: Buffer, version: number): SkillFileRead {
  const binary = isBinary(buffer);
  const encoding = binary ? 'base64' : 'utf8';
  return { path, content: buffer.toString(encoding), encoding, size: buffer.length, binary, version };
}

/**
 * Says a skill has no such version.
 *
 * @param name - The skill.
 * @param version - The version.
 * @returns The error.
 */
function unknownVersion(name: string, version: number): HttpError {
  return new HttpError(HttpStatus.NotFound, `Skill "${name}" has no version ${version} to go back to`);
}

/**
 * Builds the link a sync leaves.
 *
 * @param source - Where the skill was fetched from.
 * @param commit - The commit it was at.
 * @returns The link, without the keys that have no value.
 */
function syncedSource(source: GitSource, commit: string): SkillSource {
  return {
    repo: source.repo,
    ...(source.ref ? { ref: source.ref } : {}),
    ...(source.path ? { path: source.path } : {}),
    commit,
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Stores a bundle's files.
 *
 * @param tx - The transaction.
 * @param bundle - The files and empty folders.
 * @param [replaced] - The entries they replace, which decide what is executable where the files do not say.
 * @returns The entries. Throws 400 for an unsafe path, and 409 when two cannot both be there.
 */
async function storeFiles(
  tx: Transaction,
  { files, folders }: Pick<SkillBundle, 'files' | 'folders'>,
  replaced: readonly TreeEntry[] = [],
): Promise<TreeEntry[]> {
  const wasExecutable = new Map(replaced.map((entry) => [entry.path, entry.executable]));
  let entries: TreeEntry[] = [];
  for (const file of files) {
    const rel = safeRelPath(file.path);
    requireNotSkillFile(rel);
    const executable = file.executable ?? wasExecutable.get(rel);
    entries = putFile(entries, rel, await skillRecords.putBlob(tx, file.content), executable);
  }
  for (const folder of folders) {
    const rel = safeRelPath(folder);
    if (entriesAt(entries, rel).length === 0) {
      entries = addFolder(entries, rel);
    }
  }
  return entries;
}

/**
 * Checks an upload and turns it into a bundle.
 *
 * @param input - The name to save under, the layout and the files.
 * @returns The bundle. Throws 400 when the files make no skill of that layout.
 */
function uploadedBundle(input: { name: string; format: Skill['format']; files: BundleFile[] }): SkillBundle {
  const { name, format, files } = input;
  const [only] = files;
  if (only === undefined) {
    throw new HttpError(HttpStatus.BadRequest, 'An imported skill must contain at least one file');
  }
  if (format === 'file') {
    const isOneMarkdown = files.length === 1 && only.path.toLowerCase().endsWith('.md');
    if (isOneMarkdown === false) {
      throw new HttpError(HttpStatus.BadRequest, 'A file-format skill must contain exactly one Markdown file');
    }
    return { name, format, document: only.content.toString('utf8'), files: [], folders: [] };
  }
  const entries = files.map((file) => ({ ...file, path: safeRelPath(file.path) }));
  const document = entries.find((entry) => entry.path === SKILL_FILE);
  if (document === undefined) {
    throw new HttpError(HttpStatus.BadRequest, 'A directory skill must include a SKILL.md at its root');
  }
  const supporting = entries.filter((entry) => entry.path !== SKILL_FILE);
  return { name, format, document: document.content.toString('utf8'), files: supporting, folders: [] };
}

/**
 * Tells whether two bundles have the same supporting files.
 *
 * @param a - One bundle.
 * @param b - The other.
 * @returns True when every path has the same bytes, is executable or not alike where both tell, and the same folders are empty.
 */
function isSameFiles(a: SkillBundle, b: SkillBundle): boolean {
  const others = new Map(b.files.map((file) => [file.path, file]));
  const isSame = (file: BundleFile): boolean => {
    const other = others.get(file.path);
    if (other === undefined || other.content.equals(file.content) === false) {
      return false;
    }
    const isUntold = file.executable === undefined || other.executable === undefined;
    return isUntold || file.executable === other.executable;
  };
  const hasSameFiles = a.files.length === b.files.length && a.files.every(isSame);
  return hasSameFiles && [...a.folders].sort().join('\n') === [...b.folders].sort().join('\n');
}

/**
 * Owns the server's state: settings, workspaces, usage and skills are in the database, and all but the supporting
 * files' bytes are also kept in memory.
 *
 * @remarks
 * Skill changes are queued one after another, and each is one transaction. Once announcing, it emits `change` with the
 * new state a moment after the skills, the settings or a workspace changed, and `usage` once new use counts are stored.
 */
export class ConfigStore extends EventEmitter<{ change: [ConfigState]; usage: [] }> {
  /** The database. */
  private readonly db: DB;
  /** Where an older version's files are imported from. */
  private readonly dataDir: string;

  /** Settings in force; the schema defaults until the first load. */
  private settings: SettingsFile = settingsFileSchema.parse({});
  /** The catalogue, keyed by canonical skill name. */
  private skills = new Map<string, Skill>();
  /** Workspaces keyed by slug. */
  private workspaces = new Map<string, Workspace>();
  /** The last database access queued; each waits for the one before, so writes land in the order they were made. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Whether changes are emitted: from `startAnnouncing` until `close`. */
  private isAnnouncing = false;
  /** The `change` waiting for a burst of changes to end; null when none is waiting. */
  private changeDebounce: NodeJS.Timeout | null = null;
  /** Usage stats, authoritative in memory once loaded; flushed to the database after each record. */
  private readonly usage: UsageTracker;
  /** Fetches linked skills from git. */
  private readonly sync: SkillSync;

  /**
   * Sets up the paths and collaborators; nothing is read until `init`.
   *
   * @param options - The database, the data dir, and collaborators to swap in, such as a fake `fetchSource` in tests.
   */
  constructor(options: ConfigStoreOptions) {
    super();
    // Each live stateful-HTTP MCP session holds a `change` listener until it disconnects, so the count
    // tracks concurrent clients and is no leak signal: turn the 10-listener warning off.
    this.setMaxListeners(0);
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.usage = new UsageTracker(options.db, () => {
      if (this.isAnnouncing) {
        this.emit('usage');
      }
    });
    this.sync = new SkillSync(options.fetchSource ?? fetchGitFolder);
  }

  /**
   * Imports an older version's files, loads everything, then seeds the defaults when the store is empty.
   *
   * @param options - How to start.
   * @param [options.isSeeding] - Whether an empty store gets the starter skill and workspace.
   */
  async init({ isSeeding = true }: InitOptions = {}): Promise<void> {
    await importFiles(this.db, this.dataDir);
    await this.loadAll();
    // Usage stays authoritative in memory, so it is loaded once here rather than in loadAll() (which reruns on every
    // reload).
    await this.usage.load();
    if (isSeeding) {
      await this.seedDefaults();
    }
  }

  /**
   * Writes a starter skill and a workspace listing it when no skill and no workspace is loaded.
   *
   * @remarks
   * A fresh install then has working content on the web UI and the MCP endpoints. It runs only from
   * `init`, so a setup emptied mid-session stays empty until the server next starts.
   */
  private async seedDefaults(): Promise<void> {
    if (this.skills.size > 0 || this.workspaces.size > 0) {
      return;
    }
    console.log('No skills or workspaces found; seeding a starter skill and workspace.');
    // Another server starting on the same database may get there first.
    await this.unlessTaken(() => this.createSkill(STARTER_SKILL));
    await this.unlessTaken(() => this.createWorkspace(workspaceConfigSchema.parse(STARTER_WORKSPACE)));
  }

  /**
   * Makes something, unless another server has: then it reads what that one made.
   *
   * @param make - Makes it.
   */
  private async unlessTaken(make: () => Promise<unknown>): Promise<void> {
    try {
      await make();
    } catch (error) {
      const isTaken = error instanceof HttpError && error.status === HttpStatus.Conflict;
      if (isTaken === false) {
        throw error;
      }
      await this.loadAll();
    }
  }

  /**
   * Re-reads everything from the database, for changes another server made.
   *
   * @returns The new snapshot.
   */
  async reload(): Promise<ConfigState> {
    await this.loadAll();
    this.scheduleChange();
    return this.snapshot();
  }

  /** Starts emitting `change` after changes to the skills, the settings or the workspaces. */
  startAnnouncing(): void {
    this.isAnnouncing = true;
  }

  /** Emits `change` once things have been quiet for `CHANGE_DEBOUNCE_MS`; does nothing unless announcing. */
  private scheduleChange(): void {
    if (this.isAnnouncing === false) {
      return;
    }
    if (this.changeDebounce) {
      clearTimeout(this.changeDebounce);
    }
    this.changeDebounce = setTimeout(() => {
      this.changeDebounce = null;
      this.emit('change', this.snapshot());
    }, CHANGE_DEBOUNCE_MS);
  }

  /**
   * Runs a database access after those queued before it.
   *
   * @typeParam T - What it resolves to.
   * @param access - The access.
   * @returns What it resolved to.
   */
  private enqueue<T>(access: () => Promise<T>): Promise<T> {
    const result = this.queue.then(access);
    this.queue = result.catch(() => {});
    return result;
  }

  /** Drops a pending `change`, flushes pending usage and waits for owed writes; call on shutdown. */
  async close(): Promise<void> {
    this.isAnnouncing = false;
    if (this.changeDebounce) {
      clearTimeout(this.changeDebounce);
      this.changeDebounce = null;
    }
    // Flush any pending usage write so counts survive a graceful shutdown.
    await this.usage.close();
    await this.queue;
  }

  /**
   * Captures the current settings, skills and workspaces.
   *
   * @returns The state, with skills and workspaces sorted by name.
   */
  snapshot(): ConfigState {
    return {
      settings: this.settings,
      skills: this.getSkills(),
      workspaces: this.getWorkspaces(),
    };
  }

  /**
   * Reads the settings as stored, auth token included.
   *
   * @returns The settings in memory.
   */
  getSettings(): SettingsFile {
    return this.settings;
  }

  /**
   * Merges a partial update into the settings, stores it and applies it in memory.
   *
   * @param patch - The keys to change; the merged result is validated before anything is written.
   * @returns The settings now in force.
   */
  async updateSettings(patch: Partial<SettingsFile>): Promise<SettingsFile> {
    return this.enqueue(async () => {
      const next = records.storedSettings(settingsFileSchema.parse({ ...this.settings, ...patch }));
      await records.updateSettings(this.db, next);
      this.settings = next;
      this.scheduleChange();
      return next;
    });
  }

  /**
   * Lists every skill, global or not.
   *
   * @returns The skills sorted by name.
   */
  getSkills(): Skill[] {
    return [...this.skills.values()].sort(byName);
  }

  /**
   * Lists the skills served on the root `/mcp` aggregate.
   *
   * @returns Every skill except those flagged `global: false`, sorted by name.
   */
  getGlobalSkills(): Skill[] {
    return this.getSkills().filter((skill) => skill.global);
  }

  /**
   * Reads `settings.authoringEnabled`.
   *
   * @returns True when agents may author skills over MCP.
   */
  isAuthoringEnabled(): boolean {
    return this.settings.authoringEnabled;
  }

  /**
   * Reads `settings.disabledAuthoringTools`.
   *
   * @returns Names of the authoring tools left out of every MCP endpoint.
   */
  getDisabledAuthoringTools(): string[] {
    return this.settings.disabledAuthoringTools;
  }

  /**
   * Reads `settings.skillToolMode`.
   *
   * @returns How skills are exposed as MCP tools: one tool per skill, or a single loader tool.
   */
  getSkillToolMode(): SettingsFile['skillToolMode'] {
    return this.settings.skillToolMode;
  }

  /**
   * Reads `settings.httpLiveUpdates`.
   *
   * @returns True when the HTTP `/mcp` endpoints run stateful so they can push live updates.
   */
  isHttpLiveUpdates(): boolean {
    return this.settings.httpLiveUpdates;
  }

  /**
   * Resolves the skill-tool mode a workspace endpoint uses.
   *
   * @param workspace - The workspace being served.
   * @returns Its own override when it has one, else `settings.skillToolMode`.
   */
  getSkillToolModeForWorkspace(workspace: WorkspaceConfig): SettingsFile['skillToolMode'] {
    return workspace.skillToolMode ?? this.settings.skillToolMode;
  }

  /**
   * Builds the settings as the management API exposes them.
   *
   * @returns The subset `settingsViewSchema` picks, which leaves the auth token out.
   */
  getSettingsView(): SettingsView {
    return settingsViewSchema.parse(this.settings);
  }

  /**
   * Looks a skill up by its canonical name.
   *
   * @param name - Skill slug.
   * @returns The skill, or undefined when there is none.
   */
  getSkill(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  /**
   * Lists the skills a workspace serves.
   *
   * @param workspace - The workspace whose member list is resolved.
   * @returns Its skills in the declared order, without repeats or members that no longer exist.
   */
  getSkillsForWorkspace(workspace: WorkspaceConfig): Skill[] {
    const seen = new Set<string>();
    const result: Skill[] = [];
    for (const name of workspace.skills) {
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      const skill = this.skills.get(name);
      if (skill) {
        result.push(skill);
      }
    }
    return result;
  }

  /**
   * Reads a skill's usage stats.
   *
   * @param name - Skill slug.
   * @returns The stats; zeros when the skill has never been loaded.
   */
  getUsage(name: string): SkillUsage {
    return this.usage.get(name);
  }

  /**
   * Records one load of a skill's body over MCP: bumps its count and stamps `lastUsedAt`.
   *
   * @param name - Skill slug.
   *
   * @remarks
   * The write to the database is delayed and best-effort, so it never blocks or fails a load.
   */
  recordSkillUse(name: string): void {
    this.usage.record(name);
  }

  /**
   * Creates a skill.
   *
   * @param input - The skill to write.
   * @returns The new skill. Throws 409 when the name is taken.
   */
  async createSkill(input: {
    /** Skill slug; it must be free. */
    name: string;
    /** One-line summary. */
    description: string;
    /** Markdown body. */
    body: string;
    /**
     * Layout: `file` exports as `<name>.md`, `dir` as `<name>/SKILL.md`.
     *
     * @defaultValue `'file'`
     */
    format?: Skill['format'];
    /**
     * False hides the skill from the root aggregate.
     *
     * @defaultValue `true`
     */
    global?: boolean;
    /** Tags, normalized first. */
    tags?: string[];
  }): Promise<Skill> {
    return this.addSkill(
      {
        name: slugSchema.parse(input.name),
        format: input.format ?? 'file',
        description: input.description,
        body: savedBody(input.body),
        tags: normalizeTags(input.tags),
        frontmatter: {},
        global: input.global !== false,
        readOnly: false,
        source: undefined,
        change: SkillChange.Created,
      },
      { files: [], folders: [] },
    );
  }

  /**
   * Stores a new skill.
   *
   * @param skill - The skill, apart from its files.
   * @param files - Its files.
   * @returns The new skill. Throws 409 when the name is taken.
   */
  private addSkill(skill: Omit<NewSkill, 'entries'>, files: Pick<SkillBundle, 'files' | 'folders'>): Promise<Skill> {
    requireStorable(skill);
    return this.enqueue(async () => {
      this.requireFreeName(skill.name);
      const id = await this.db.transaction(async (tx) => {
        const entries = await storeFiles(tx, files);
        const stored = await skillRecords.insertSkill(tx, { ...skill, entries });
        if (stored === null) {
          throw takenName(skill.name);
        }
        return stored;
      });
      return this.reloadSkill(id);
    });
  }

  /**
   * Changes a skill's content, keeping what it held as a version.
   *
   * @param ref - The skill.
   * @param change - What makes the new version.
   * @param edit - Builds the new content from the present one, in the transaction that stores it.
   * @param [onCommitted] - Applies in memory what else the transaction stored, before the skill is read back.
   * @returns The skill as it now is; a change that leaves the content as it was makes no version.
   */
  private changeContent(
    ref: SkillRef,
    change: SkillChange,
    edit: (locked: LockedSkill, tx: Transaction) => Promise<SkillContent> | SkillContent,
    onCommitted: (previous: Skill) => void = () => {},
  ): Promise<Skill> {
    return this.enqueue(async () => {
      const previous = this.requireSkill(ref);
      const { id } = previous;
      await this.db.transaction(async (tx) => {
        const locked = await skillRecords.lockSkill(tx, id);
        if (locked === null) {
          throw unknownSkill(previous.name);
        }
        const next = await edit(locked, tx);
        requireStorable(next);
        if (isSameContent(locked.content, next) === false) {
          await skillRecords.saveContent(tx, locked, next, change);
        }
      });
      onCommitted(previous);
      return this.reloadSkill(id);
    });
  }

  /**
   * Refuses an edit based on a version whose part it changes has changed since.
   *
   * @param tx - The transaction.
   * @param locked - The skill as it is.
   * @param baseVersion - The version the edit was based on; undefined skips the check.
   * @param isSamePart - Compares the part the edit changes, as that version had it, with the present one.
   * @throws HttpError 409 when it differs, or that version is no longer kept.
   */
  private async requireFresh(
    tx: Transaction,
    { row, content }: LockedSkill,
    baseVersion: number | undefined,
    isSamePart: (base: SkillContent, current: SkillContent) => boolean,
  ): Promise<void> {
    if (baseVersion === undefined || baseVersion === row.version) {
      return;
    }
    const base = await skillRecords.readVersion(tx, row.id, baseVersion);
    const isFresh = base !== null && isSamePart(base.content, content);
    if (isFresh === false) {
      throw staleEdit(
        `Skill "${row.name}" has changed since version ${baseVersion}: it is now at version ${row.version}`,
      );
    }
  }

  /**
   * Updates a skill's name, description, body, tags, root visibility and read-only flag in place.
   *
   * @param ref - The skill.
   * @param patch - The fields to change; an omitted one is kept, and an empty `tags` list clears them.
   * @returns The updated skill. Throws 409, changing nothing, when the new name is taken, or a content field it changes
   * has changed since its `baseVersion`.
   *
   * @remarks
   * Other frontmatter keys and the skill's layout are preserved. The name, visibility and read-only flag make no
   * version. Usage stats, versions and workspace memberships follow a skill to its new name.
   */
  async updateSkill(ref: SkillRef, patch: UpdateSkillRequest): Promise<Skill> {
    const { baseVersion, global, readOnly } = patch;
    const rename = patch.name === undefined ? undefined : slugSchema.parse(patch.name);
    const edit = async (locked: LockedSkill, tx: Transaction): Promise<SkillContent> => {
      const { content, row } = locked;
      await this.requireFresh(tx, locked, baseVersion, (base, current) => isFreshDocument(patch, base, current));
      const isRenaming = rename !== undefined && rename !== row.name;
      if (isRenaming) {
        this.requireFreeName(rename);
        const taken = await skillRecords.skillIds(tx, [rename]);
        if (taken.size > 0) {
          throw takenName(rename);
        }
        await skillRecords.renameSkill(tx, row.id, rename);
      }
      const hasFlags = global !== undefined || readOnly !== undefined;
      if (hasFlags) {
        await skillRecords.saveFlags(tx, row.id, {
          global: global ?? row.global,
          readOnly: readOnly ?? row.readOnly,
          source: this.requireSkill({ id: row.id }).source,
        });
      }
      return {
        ...content,
        description: patch.description ?? content.description,
        body: patch.body === undefined ? content.body : savedBody(patch.body),
        // Tags: undefined → keep existing; a list → replace (empty clears them).
        tags: patch.tags === undefined ? content.tags : normalizeTags(patch.tags),
      };
    };
    return this.changeContent(ref, SkillChange.Edited, edit, (previous) =>
      this.renameInMemory(previous.name, rename ?? previous.name),
    );
  }

  /**
   * Renames a skill.
   *
   * @param ref - The skill.
   * @param nextName - The new slug; it must be free.
   * @returns The renamed skill.
   */
  renameSkill(ref: SkillRef, nextName: string): Promise<Skill> {
    return this.updateSkill(ref, { name: nextName });
  }

  /**
   * Moves what is kept in memory by a skill's name to its new one.
   *
   * @param from - The old name.
   * @param to - The new name.
   */
  private renameInMemory(from: string, to: string): void {
    if (from === to) {
      return;
    }
    this.skills.delete(from);
    this.usage.retarget(from, to);
    this.mapWorkspaceSkills((member) => (member === from ? to : member));
  }

  /**
   * Replaces the member names of every workspace in memory. The database names members by id.
   *
   * @param map - Maps a name to the one that replaces it, or to undefined to drop it.
   */
  private mapWorkspaceSkills(map: (name: string) => string | undefined): void {
    for (const workspace of this.workspaces.values()) {
      const skills = workspace.skills.flatMap((name) => map(name) ?? []);
      this.workspaces.set(workspace.slug, { ...workspace, skills });
    }
  }

  /**
   * Deletes a skill, its supporting files, its versions, its usage stats and its workspace memberships.
   *
   * @param ref - The skill.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when its content has changed since, as that
   * would be lost for good.
   */
  async deleteSkill(ref: SkillRef, baseVersion?: number): Promise<void> {
    await this.enqueue(async () => {
      const { id, name } = this.requireSkill(ref);
      await this.db.transaction(async (tx) => {
        const locked = await skillRecords.lockSkill(tx, id);
        if (locked !== null) {
          await this.requireFresh(tx, locked, baseVersion, isSameContent);
        }
        await skillRecords.deleteSkill(tx, id);
      });
      this.skills.delete(name);
      this.usage.forget(name);
      this.mapWorkspaceSkills((member) => (member === name ? undefined : member));
      this.scheduleChange();
    });
  }

  /**
   * Creates a skill from an uploaded `.md`, directory or zip, already unpacked into files.
   *
   * @param input - The name to save under, the layout, and the files with paths relative to the skill's root.
   * @returns The new skill, or the replaced one. Throws 409 when the name is taken and not to be replaced,
   * or has another skill or other content than the one it was to replace.
   *
   * @remarks
   * A skill document that declares another `name` gets the chosen one. A `dir` import must include a SKILL.md at its
   * root; a `file` import is exactly one file. A replaced skill keeps its settings.
   */
  async importSkill(input: {
    name: string;
    format: Skill['format'];
    files: BundleFile[];
    /** Replaces the skill that has the name. */
    isReplacing?: boolean;
    /** The skill it replaces, when the caller means a certain one. */
    replacedId?: string;
    /** The version of it the caller saw. */
    baseVersion?: number;
  }): Promise<Skill> {
    const name = slugSchema.parse(input.name);
    const bundle = uploadedBundle({ ...input, name });
    const existing = this.skills.get(name);
    const { replacedId, baseVersion } = input;
    const isAnother = replacedId !== undefined && existing?.id !== replacedId;
    if (isAnother) {
      throw staleEdit(`The skill named "${name}" is no longer the one to replace`);
    }
    if (existing === undefined) {
      return this.addBundle(bundle, SkillChange.Imported);
    }
    if (input.isReplacing !== true) {
      throw new HttpError(HttpStatus.Conflict, `Skill "${name}" already exists`, undefined, {
        code: ApiErrorCode.SkillExists,
      });
    }
    return this.replaceContent({ id: existing.id }, bundle, SkillChange.Replaced, baseVersion);
  }

  /**
   * Stores a bundle as a new skill.
   *
   * @param bundle - The skill as files.
   * @param change - What makes its first version.
   * @returns The new skill. Throws 409 when the name is taken.
   */
  private addBundle(bundle: SkillBundle, change: SkillChange): Promise<Skill> {
    const { name: _declared, ...document } = parseDocument(bundle.document);
    return this.addSkill({ ...document, name: bundle.name, format: bundle.format, change }, bundle);
  }

  /**
   * Replaces a skill's content with a bundle's, keeping its settings.
   *
   * @param ref - The skill.
   * @param bundle - The content, as files.
   * @param change - What makes the new version.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when the content has changed since.
   * @returns The skill as it now is.
   */
  private replaceContent(
    ref: SkillRef,
    bundle: SkillBundle,
    change: SkillChange,
    baseVersion?: number,
  ): Promise<Skill> {
    const { description, body, tags, frontmatter } = parseDocument(bundle.document);
    return this.changeContent(ref, change, async (locked, tx) => {
      await this.requireFresh(tx, locked, baseVersion, isSameContent);
      const entries = await storeFiles(tx, bundle, locked.content.entries);
      return { description, body, tags, frontmatter, format: bundle.format, entries };
    });
  }

  /**
   * Loads a bundle, for the import command.
   *
   * @param bundle - The skill as files.
   * @param isReplacing - Whether a skill of its name that differs is replaced, its settings too.
   * @returns What it came to; `differs` when there is such a skill and it is not to be replaced.
   */
  async loadBundle(bundle: SkillBundle, isReplacing: boolean): Promise<LoadResult> {
    const name = slugSchema.parse(bundle.name);
    if (this.skills.has(name) === false) {
      await this.addBundle(bundle, SkillChange.Imported);
      return 'added';
    }
    const { global, readOnly, source, ...document } = parseDocument(bundle.document);
    const present = await this.readBundle(name);
    const current = parseDocument(present.document);
    const flagsOf = (parsed: SkillFlags) => JSON.stringify([parsed.global, parsed.readOnly, parsed.source ?? null]);
    const isUnchanged =
      present.format === bundle.format &&
      isSameDocument(current, document) &&
      flagsOf(current) === flagsOf({ global, readOnly, source }) &&
      isSameFiles(present, bundle);
    if (isUnchanged) {
      return 'unchanged';
    }
    if (isReplacing === false) {
      return 'differs';
    }
    await this.replaceContent(name, bundle, SkillChange.Replaced);
    await this.setFlags(name, { global, readOnly, source });
    return 'replaced';
  }

  /**
   * Reads a skill as files.
   *
   * @param name - Skill slug.
   * @returns The bundle.
   */
  async readBundle(name: string): Promise<SkillBundle> {
    const { id } = this.requireSkill(name);
    return this.db.transaction(async (tx) => {
      const skill = await skillRecords.readSkill(tx, id);
      const entries = await skillRecords.readSkillEntries(tx, id);
      const files: SkillBundle['files'] = [];
      for (const { path, blob, executable } of entries) {
        if (blob !== null) {
          files.push({ path, content: await skillRecords.readBlob(tx, blob.blobId), executable });
        }
      }
      return {
        name: skill.name,
        format: skill.format,
        document: serializeMarkdown(skill.frontmatter, skill.body),
        files,
        folders: entries.flatMap(({ path, blob }) => (blob === null ? [path] : [])),
      };
    });
  }

  /**
   * Stores a skill's settings.
   *
   * @param ref - The skill.
   * @param flags - The settings, or what makes them of the skill as it is when they are stored.
   * @returns The skill as it now is.
   */
  private setFlags(ref: SkillRef, flags: SkillFlags | ((skill: Skill) => SkillFlags)): Promise<Skill> {
    return this.enqueue(async () => {
      const skill = this.requireSkill(ref);
      const { id } = skill;
      const next = typeof flags === 'function' ? flags(skill) : flags;
      await this.db.transaction((tx) => skillRecords.saveFlags(tx, id, next));
      return this.reloadSkill(id);
    });
  }

  /**
   * Creates a skill linked to a folder in a git repo, fetching it right away.
   *
   * @param input - The source, plus an optional local name and root visibility.
   * @returns The new, linked skill.
   * @throws HttpError 409 when the name is taken, 400 when the folder has no SKILL.md or yields no name.
   *
   * @remarks
   * A skill given no name takes the upstream frontmatter `name`, else the source folder's (or repo's) name.
   */
  async importSkillFromSource(input: { name?: string; source: GitSource; global?: boolean }): Promise<Skill> {
    const fetched = await this.sync.fetch(input.source);
    const name = input.name ?? this.sync.sourceSkillName(input.source, fetched);
    const { description, body, tags, frontmatter } = fetched.document;
    return this.sync.exclusiveSync(name, () =>
      this.addSkill(
        {
          name,
          format: 'dir',
          description,
          body,
          tags,
          frontmatter,
          global: input.global !== false,
          readOnly: false,
          source: syncedSource(input.source, fetched.commit),
          change: SkillChange.Imported,
        },
        fetched,
      ),
    );
  }

  /**
   * Links an existing skill to a folder in a git repo and replaces its content with that folder.
   *
   * @param ref - The skill.
   * @param source - Where to fetch the skill from.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when the content has changed since.
   * @returns The skill as synced from the source.
   *
   * @remarks
   * The skill keeps its name, root visibility and read-only flag; a `file` skill becomes a `dir`.
   */
  async linkSkillSource(ref: SkillRef, source: GitSource, baseVersion?: number): Promise<Skill> {
    const { id, name } = this.requireSkill(ref);
    return this.sync.exclusiveSync(name, () => this.replaceFromSource({ id }, source, baseVersion), id);
  }

  /**
   * Replaces a linked skill's content with the newest copy from its source.
   *
   * @param ref - The skill.
   * @returns The synced skill, and whether the source had moved since the last sync.
   * @throws HttpError 400 when the skill is not linked, 409 when it is already syncing.
   */
  async syncSkill(ref: SkillRef): Promise<{ skill: Skill; changed: boolean }> {
    const { id, name, source: linked } = this.requireSkill(ref);
    if (!linked) {
      throw new HttpError(HttpStatus.BadRequest, `Skill "${name}" is not linked to a git source`);
    }
    const source: GitSource = { repo: linked.repo, ref: linked.ref, path: linked.path };
    const skill = await this.sync.exclusiveSync(name, () => this.replaceFromSource({ id }, source), id);
    return { skill, changed: skill.source?.commit !== linked.commit };
  }

  /**
   * Drops a skill's git link, leaving its content as last synced and editable again.
   *
   * @param ref - The skill.
   * @returns The now unlinked skill.
   */
  async unlinkSkillSource(ref: SkillRef): Promise<Skill> {
    return this.setFlags(ref, ({ global, readOnly }) => ({ global, readOnly, source: undefined }));
  }

  /**
   * Fetches `source` and swaps it in for the skill's content.
   *
   * @param ref - The skill.
   * @param source - Where to fetch the skill from.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when the content has changed since.
   * @returns The skill as it now is, linked, its name, visibility and read-only flag untouched.
   */
  private async replaceFromSource(ref: SkillRef, source: GitSource, baseVersion?: number): Promise<Skill> {
    const fetched = await this.sync.fetch(source);
    const { description, body, tags, frontmatter } = fetched.document;
    // Looked up after the fetch, so a rename or delete that landed meanwhile is seen.
    return this.changeContent(ref, SkillChange.Synced, async (locked, tx) => {
      const { row } = locked;
      await this.requireFresh(tx, locked, baseVersion, isSameContent);
      const { global, readOnly } = row;
      await skillRecords.saveFlags(tx, row.id, { global, readOnly, source: syncedSource(source, fetched.commit) });
      return { description, body, tags, frontmatter, format: 'dir', entries: await storeFiles(tx, fetched) };
    });
  }

  /**
   * Lists the versions kept of a skill.
   *
   * @param ref - The skill.
   * @returns The versions before the current one, newest first.
   */
  async getVersions(ref: SkillRef): Promise<SkillVersionSummary[]> {
    return skillRecords.readVersions(this.db, this.requireSkill(ref).id);
  }

  /**
   * Reads one kept version of a skill.
   *
   * @param name - Skill slug.
   * @param version - The version.
   * @returns What it held.
   * @throws HttpError 404 when it is not kept.
   */
  async getVersion(name: string, version: number): Promise<SkillVersionDetail> {
    const found = await skillRecords.readVersion(this.db, this.requireSkill(name).id, version);
    if (found === null) {
      throw unknownVersion(name, version);
    }
    const { row, content } = found;
    const { entries, format, description, body, tags } = content;
    return {
      version: row.version,
      change: row.change,
      savedAt: row.savedAt.toISOString(),
      format,
      description,
      body,
      tags,
      files: listEntries(entries),
    };
  }

  /**
   * Puts a kept version's content back, as a new version.
   *
   * @param ref - The skill.
   * @param version - The version.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when the content has changed since.
   * @returns The skill as it now is, its name, visibility, read-only flag and link untouched.
   * @throws HttpError 404 when the version is not kept.
   */
  async restoreVersion(ref: SkillRef, version: number, baseVersion?: number): Promise<Skill> {
    return this.changeContent(ref, SkillChange.Restored, async (locked, tx) => {
      const { row } = locked;
      await this.requireFresh(tx, locked, baseVersion, isSameContent);
      const found = await skillRecords.readVersion(tx, row.id, version);
      if (found === null) {
        throw unknownVersion(row.name, version);
      }
      return found.content;
    });
  }

  /**
   * Changes a skill's files.
   *
   * @param ref - The skill.
   * @param edit - Builds the new entries from the present ones.
   * @param [fresh] - The version the change was based on, and the paths it touches.
   * @returns The skill with its file list refreshed, a `file` skill as a `dir`.
   */
  private changeFiles(
    ref: SkillRef,
    edit: (entries: TreeEntry[], tx: Transaction, row: LockedSkill['row']) => Promise<TreeEntry[]> | TreeEntry[],
    fresh?: { baseVersion: number | undefined; paths: string[] },
  ): Promise<Skill> {
    return this.changeContent(ref, SkillChange.Files, async (locked, tx) => {
      await this.requireFresh(tx, locked, fresh?.baseVersion, (base, current) =>
        (fresh?.paths ?? []).every((path) =>
          isSameTree(entriesAt(base.entries, path), entriesAt(current.entries, path)),
        ),
      );
      const { content } = locked;
      return { ...content, format: 'dir', entries: await edit(content.entries, tx, locked.row) };
    });
  }

  /**
   * Adds or overwrites a supporting file.
   *
   * @param ref - The skill.
   * @param relPath - Where to write, relative to the skill's folder; SKILL.md is refused.
   * @param content - The file's bytes.
   * @param [options] - What the write says beside the bytes.
   * @param [options.baseVersion] - The version it was based on; it is refused when the file has changed since.
   * @param [options.executable] - Whether the file is executable; left out, a file it replaces decides.
   * @param [options.mustBeNew] - Throws 409 when the path already holds something.
   * @returns The skill with its file list refreshed.
   *
   * @remarks
   * A `file`-format skill becomes a `dir`.
   */
  async writeSupportingFile(
    ref: SkillRef,
    relPath: string,
    content: Buffer,
    {
      baseVersion,
      executable,
      mustBeNew = false,
    }: { baseVersion?: number; executable?: boolean; mustBeNew?: boolean } = {},
  ): Promise<Skill> {
    this.requireSkill(ref);
    const rel = safeRelPath(relPath);
    requireNotSkillFile(rel);
    return this.changeFiles(
      ref,
      async (entries, tx) => {
        // In the transaction that holds the skill, so of two clients making one file the second is refused.
        const isTaken = mustBeNew && entriesAt(entries, rel).length > 0;
        if (isTaken) {
          throw new HttpError(HttpStatus.Conflict, `"${rel}" already exists`, undefined, {
            code: ApiErrorCode.PathExists,
          });
        }
        return putFile(entries, rel, await skillRecords.putBlob(tx, content), executable);
      },
      { baseVersion, paths: [rel] },
    );
  }

  /**
   * Reads one supporting file of a `dir` skill.
   *
   * @param ref - The skill.
   * @param relPath - The file's path, relative to the skill's folder.
   * @returns The content as UTF-8 text, or as base64 when the file is binary, with its size in bytes.
   */
  async readSupportingFile(ref: SkillRef, relPath: string): Promise<SkillFileRead> {
    const existing = this.requireSkill(ref);
    const rel = this.requireDirRelPath(existing, relPath);
    const listed = existing.files.find((file) => file.path === rel);
    if (listed?.type === 'dir') {
      throw notAFile(rel);
    }
    const buffer = await skillRecords.readFileAt(this.db, existing.id, rel);
    if (buffer === null) {
      throw unknownFile(existing.name, rel);
    }
    // The version from before the read: never newer than the bytes.
    return toFileRead(rel, buffer, existing.version);
  }

  /**
   * Rewrites a skill's body from what it is when the write lands, so two rewrites at once both count.
   *
   * @param ref - The skill.
   * @param rewrite - Builds the new body; what it throws changes nothing.
   * @returns The skill as it now is.
   */
  async rewriteBody(ref: SkillRef, rewrite: (body: string) => string): Promise<Skill> {
    return this.changeContent(ref, SkillChange.Edited, ({ content }) => ({
      ...content,
      body: savedBody(rewrite(content.body)),
    }));
  }

  /**
   * Rewrites a supporting file from what it is when the write lands, so two rewrites at once both count.
   *
   * @param ref - The skill.
   * @param relPath - The file's path, relative to the skill's folder.
   * @param rewrite - Builds the new bytes; what it throws changes nothing.
   * @returns The skill as it now is.
   */
  async rewriteFile(ref: SkillRef, relPath: string, rewrite: (file: SkillFileRead) => Buffer): Promise<Skill> {
    const rel = this.requireDirRelPath(this.requireSkill(ref), relPath);
    return this.changeFiles(ref, async (entries, tx, { name, version }) => {
      const entry = entries.find((candidate) => candidate.path === rel);
      if (entry === undefined) {
        throw entriesAt(entries, rel).length > 0 ? notAFile(rel) : unknownFile(name, rel);
      }
      if (entry.blob === null) {
        throw notAFile(rel);
      }
      const file = toFileRead(rel, await skillRecords.readBlob(tx, entry.blob.blobId), version);
      return putFile(entries, rel, await skillRecords.putBlob(tx, rewrite(file)));
    });
  }

  /**
   * Rewrites a text file from what it is when the write lands, keeping the CRLF line endings of a file that has them.
   *
   * @param ref - The skill.
   * @param relPath - The file's path, relative to the skill's folder; a binary file is refused.
   * @param rewrite - Builds the new text; what it throws changes nothing.
   * @returns The skill as it now is.
   */
  async rewriteTextFile(ref: SkillRef, relPath: string, rewrite: (text: string) => string): Promise<Skill> {
    return this.rewriteFile(ref, relPath, (file) => {
      if (file.binary) {
        throw new HttpError(
          HttpStatus.BadRequest,
          `"${relPath}" is a binary file: replace it whole with write_skill_file`,
        );
      }
      const text = rewrite(file.content);
      return Buffer.from(file.content.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text, 'utf8');
    });
  }

  /**
   * Creates an empty sub-directory under a skill, making a `file` skill a `dir`.
   *
   * @param ref - The skill.
   * @param relPath - The folder's path, relative to the skill's folder; nothing may exist there yet.
   * @param [baseVersion] - The version the request was based on; it is refused when something came there since.
   * @returns The skill with its file list refreshed.
   */
  async createSupportingFolder(ref: SkillRef, relPath: string, baseVersion?: number): Promise<Skill> {
    this.requireSkill(ref);
    const rel = safeRelPath(relPath);
    requireNotSkillFile(rel);
    return this.changeFiles(ref, (entries) => addFolder(entries, rel), { baseVersion, paths: [rel] });
  }

  /**
   * Renames or moves a supporting file or folder within a `dir` skill's folder.
   *
   * @param ref - The skill.
   * @param fromPath - The existing path, relative to the skill's folder.
   * @param toPath - The new path; nothing may exist there yet.
   * @param [baseVersion] - The version the move was based on; it is refused when what it moves, or where it goes, has changed since.
   * @returns The skill with its file list refreshed, or the skill untouched when both paths are the same.
   *
   * @remarks
   * Directories the move leaves empty are removed.
   */
  async moveSupportingPath(ref: SkillRef, fromPath: string, toPath: string, baseVersion?: number): Promise<Skill> {
    const existing = this.requireSkill(ref);
    const from = this.requireDirRelPath(existing, fromPath);
    const to = safeRelPath(toPath);
    requireNotSkillFile(to);
    if (from === to) {
      return existing;
    }
    return this.changeFiles(ref, (entries) => movePath(entries, from, to), { baseVersion, paths: [from, to] });
  }

  /**
   * Deletes one supporting file or folder of a `dir` skill, then removes the directories that leaves empty.
   *
   * @param ref - The skill.
   * @param relPath - Path relative to the skill's folder; a folder goes with its contents, a missing path is no error.
   * @param [baseVersion] - The version the delete was based on; it is refused when what it deletes has changed since.
   * @returns The skill with its file list refreshed.
   */
  async deleteSupportingFile(ref: SkillRef, relPath: string, baseVersion?: number): Promise<Skill> {
    const existing = this.requireSkill(ref);
    const rel = this.requireDirRelPath(existing, relPath);
    return this.changeFiles(ref, (entries) => removePath(entries, rel), { baseVersion, paths: [rel] });
  }

  /**
   * Zips a skill for download.
   *
   * @param name - Skill slug.
   * @returns The archive: a `dir` skill's files nested under `<name>/`, a `file` skill as a lone `<name>.md`.
   */
  async exportSkillZip(name: string): Promise<Buffer> {
    const bundle = await this.readBundle(name);
    const entries: Zippable = {};
    for (const [rel, { content, executable }] of layOut(bundle)) {
      const mode = executable === true ? ZIP_EXECUTABLE_MODE : ZIP_FILE_MODE;
      entries[rel] = [content, { os: ZIP_OS_UNIX, attrs: mode * ZIP_MODE_SHIFT }];
    }
    return Buffer.from(zipSync(entries));
  }

  /**
   * Requires a `dir`-format skill and makes a caller's path within it safe.
   *
   * @param skill - The skill the path belongs to.
   * @param relPath - Caller-supplied path, relative to the skill's folder.
   * @returns The safe relative path. Throws 400 for a `file` skill, an unsafe path or SKILL.md.
   */
  private requireDirRelPath(skill: Skill, relPath: string): string {
    if (skill.format !== 'dir') {
      throw new HttpError(
        HttpStatus.BadRequest,
        `Skill "${skill.name}" is a single file, so it has no supporting files`,
        'writing a supporting file to it turns it into a folder skill',
      );
    }
    const rel = safeRelPath(relPath);
    requireNotSkillFile(rel);
    return rel;
  }

  /**
   * Looks a skill up, failing when there is none.
   *
   * @param ref - Its name or id.
   * @returns The skill.
   * @throws HttpError 404 when no skill has that name or id.
   */
  requireSkill(ref: SkillRef): Skill {
    if (typeof ref === 'string') {
      const named = this.skills.get(ref);
      if (named === undefined) {
        throw unknownSkill(ref);
      }
      return named;
    }
    const skill = this.findSkill(ref.id);
    if (skill === undefined) {
      throw goneSkill();
    }
    return skill;
  }

  /**
   * Looks a skill up by id.
   *
   * @param id - The skill's id.
   * @returns The skill, or undefined when there is none.
   */
  findSkill(id: string): Skill | undefined {
    for (const skill of this.skills.values()) {
      if (skill.id === id) {
        return skill;
      }
    }
    return undefined;
  }

  /**
   * Refuses a name that is taken.
   *
   * @param name - The slug about to be claimed.
   * @throws HttpError 409 when a skill has it.
   */
  private requireFreeName(name: string): void {
    if (this.skills.has(name)) {
      throw takenName(name);
    }
  }

  /**
   * Lists every workspace, enabled or not.
   *
   * @returns The workspaces sorted by display name.
   */
  getWorkspaces(): Workspace[] {
    return [...this.workspaces.values()].sort(byName);
  }

  /**
   * Looks a workspace up by slug.
   *
   * @param slug - Workspace slug.
   * @returns The workspace, or undefined when there is none.
   */
  getWorkspace(slug: string): Workspace | undefined {
    return this.workspaces.get(slug);
  }

  /**
   * Looks a workspace up by slug, failing when there is none.
   *
   * @param slug - Workspace slug.
   * @returns The workspace.
   * @throws HttpError 404 when no workspace has that slug.
   */
  requireWorkspace(slug: string): Workspace {
    const workspace = this.workspaces.get(slug);
    if (!workspace) {
      throw new HttpError(HttpStatus.NotFound, `Unknown workspace "${slug}"`, this.knownWorkspaces());
    }
    return workspace;
  }

  /**
   * Finds the skills a workspace is to list.
   *
   * @param members - The skills, named as they are now.
   * @returns Their ids, each once; one that is not there is left out.
   */
  private memberIds(members: readonly SkillRef[]): string[] {
    const ids = members.flatMap((ref) => (typeof ref === 'string' ? (this.getSkill(ref)?.id ?? []) : ref.id));
    return [...new Set(ids)];
  }

  /**
   * Creates a workspace.
   *
   * @param config - What it holds.
   * @param [members] - Its skills, instead of the names in `config`.
   * @returns The workspace as stored, with members that no longer exist dropped.
   * @throws HttpError 409 when the slug is taken.
   */
  async createWorkspace(config: WorkspaceConfig, members: readonly SkillRef[] = config.skills): Promise<Workspace> {
    const { skills: _names, ...content } = records.storedWorkspace(workspaceConfigSchema.parse(config));
    // Now, so that a rename queued ahead of the write does not lose a member.
    const skillIds = this.memberIds(members);
    return this.enqueue(async () => {
      const id = await this.db.transaction((tx) => records.insertWorkspace(tx, { ...content, skillIds }));
      if (id === null) {
        throw takenSlug(content.slug);
      }
      return this.reloadWorkspace(id);
    });
  }

  /**
   * Changes a workspace.
   *
   * @param ref - The workspace.
   * @param patch - The fields to change; one left out is kept.
   * @param [baseVersion] - The version the change was based on. Throws 409 when the workspace has changed since.
   * @returns The workspace as stored, with members that no longer exist dropped.
   * @throws HttpError 404 when it is not there, 409 when the new slug is taken.
   */
  async updateWorkspace(ref: WorkspaceRef, patch: WorkspacePatch, baseVersion?: number): Promise<Workspace> {
    const { skills, ...fields } = patch;
    const skillIds = skills && this.memberIds(skills);
    return this.changeWorkspace(ref, baseVersion, async (tx, locked) => {
      const { name, slug, enabled, description, skillToolMode } = locked.row;
      const present = { name, slug, enabled, description, skillToolMode, skillIds: locked.skillIds };
      const next = { ...present, ...fields, ...(skillIds && { skillIds }) };
      await this.requireFreeSlug(tx, next.slug, locked.row.id);
      const isSame = JSON.stringify(next) === JSON.stringify(present);
      if (isSame === false) {
        await records.saveWorkspace(tx, locked, next);
      }
    });
  }

  /**
   * Removes a workspace.
   *
   * @param ref - The workspace.
   * @param [baseVersion] - The version it was last seen at. Throws 409 when it has changed since.
   * @throws HttpError 404 when it is not there.
   */
  async deleteWorkspace(ref: WorkspaceRef, baseVersion?: number): Promise<void> {
    const { id } = this.workspaceFor(ref);
    await this.enqueue(async () => {
      await this.db.transaction(async (tx) => {
        await this.lockFresh(tx, id, baseVersion);
        await records.deleteWorkspace(tx, id);
      });
      this.forgetWorkspace(id);
      this.scheduleChange();
    });
  }

  /**
   * Appends a skill to a workspace's member list; a no-op when it is already listed.
   *
   * @param ref - The workspace.
   * @param skill - The skill; one that is not there is left out.
   * @returns The workspace as stored.
   */
  async addSkillToWorkspace(ref: WorkspaceRef, skill: SkillRef): Promise<Workspace> {
    const added = this.memberIds([skill]);
    return this.changeWorkspace(ref, undefined, async (tx, locked) => {
      const missing = added.filter((id) => locked.skillIds.includes(id) === false);
      if (missing.length > 0) {
        const { name, slug, enabled, description, skillToolMode } = locked.row;
        const skillIds = [...locked.skillIds, ...missing];
        await records.saveWorkspace(tx, locked, { name, slug, enabled, description, skillToolMode, skillIds });
      }
    });
  }

  /**
   * Finds the workspace a call means.
   *
   * @param ref - Its slug, or its id.
   * @returns The workspace.
   * @throws HttpError 404 when it is not there.
   */
  workspaceFor(ref: WorkspaceRef): Workspace {
    if (typeof ref === 'string') {
      return this.requireWorkspace(ref);
    }
    const workspace = [...this.workspaces.values()].find(({ id }) => id === ref.id);
    if (workspace === undefined) {
      throw this.goneWorkspace();
    }
    return workspace;
  }

  /**
   * Changes a workspace in one transaction, in turn with every other change, and puts what is then stored in memory.
   *
   * @param ref - The workspace.
   * @param baseVersion - The version the change was based on; undefined skips the check.
   * @param edit - Stores the change, given the workspace as it is.
   * @returns The workspace as stored.
   */
  private async changeWorkspace(
    ref: WorkspaceRef,
    baseVersion: number | undefined,
    edit: (tx: Transaction, locked: records.LockedWorkspace) => Promise<void>,
  ): Promise<Workspace> {
    const { id } = this.workspaceFor(ref);
    return this.enqueue(async () => {
      await this.db.transaction(async (tx) => edit(tx, await this.lockFresh(tx, id, baseVersion)));
      return this.reloadWorkspace(id);
    });
  }

  /**
   * Locks a workspace for a change, refusing one based on a version since changed.
   *
   * @param tx - The transaction.
   * @param id - The workspace's id.
   * @param baseVersion - The version the change was based on; undefined skips the check.
   * @returns The workspace as it is.
   * @throws HttpError 404 when it is gone, 409 when it has changed.
   */
  private async lockFresh(
    tx: Transaction,
    id: string,
    baseVersion: number | undefined,
  ): Promise<records.LockedWorkspace> {
    const locked = await records.lockWorkspace(tx, id);
    if (locked === null) {
      throw this.goneWorkspace();
    }
    const { name, version } = locked.row;
    const isStale = baseVersion !== undefined && baseVersion !== version;
    if (isStale) {
      throw staleEdit(`Workspace "${name}" has changed since version ${baseVersion}: it is now at version ${version}`);
    }
    return locked;
  }

  /**
   * Refuses a slug another workspace has.
   *
   * @param tx - The transaction.
   * @param slug - The slug.
   * @param id - The workspace that is to have it.
   * @throws HttpError 409 when it is taken.
   */
  private async requireFreeSlug(tx: Transaction, slug: string, id: string): Promise<void> {
    const holder = await records.workspaceWithSlug(tx, slug);
    const isTaken = holder !== null && holder !== id;
    if (isTaken) {
      throw takenSlug(slug);
    }
  }

  /**
   * Reads a workspace from the database and puts it in memory.
   *
   * @param id - Its id.
   * @returns The workspace.
   */
  private async reloadWorkspace(id: string): Promise<Workspace> {
    const workspace = await records.readWorkspace(this.db, id);
    this.forgetWorkspace(id);
    this.workspaces.set(workspace.slug, workspace);
    this.scheduleChange();
    return workspace;
  }

  /**
   * Takes a workspace out of memory.
   *
   * @param id - Its id.
   */
  private forgetWorkspace(id: string): void {
    this.workspaces = new Map([...this.workspaces].filter(([, workspace]) => workspace.id !== id));
  }

  /**
   * Says a workspace is not there any more.
   *
   * @returns The error.
   */
  private goneWorkspace(): HttpError {
    return new HttpError(HttpStatus.NotFound, 'That workspace has been deleted', this.knownWorkspaces());
  }

  /**
   * Names the workspaces there are, for the error about one there is not.
   *
   * @returns One clause listing every slug, or saying there are none.
   */
  knownWorkspaces(): string {
    const slugs = this.getWorkspaces().map((workspace) => workspace.slug);
    return slugs.length > 0 ? `the workspaces are ${slugs.join(', ')}` : 'there are no workspaces yet';
  }

  /**
   * Reads a skill from the database and puts it in the catalogue.
   *
   * @param id - The skill's id.
   * @returns The skill.
   */
  private async reloadSkill(id: string): Promise<Skill> {
    const skill = await skillRecords.readSkill(this.db, id);
    this.skills.set(skill.name, skill);
    this.scheduleChange();
    return skill;
  }

  /** Replaces the in-memory settings, skills and workspaces with what is stored. */
  private async loadAll(): Promise<void> {
    await this.enqueue(() => this.loadRecords());
  }

  /**
   * Replaces the in-memory settings, workspaces and skills with the database's, generating an auth token when auth is
   * enforced and none is configured.
   *
   * @remarks
   * Every change is queued as this is, so none can be newer than what it read. A token is never logged:
   * `mcp-skills token` shows a generated one.
   */
  private async loadRecords(): Promise<void> {
    const loaded = (await records.readSettings(this.db)) ?? settingsFileSchema.parse({});
    const workspaces = await records.readWorkspaces(this.db);
    const skills = await skillRecords.readSkills(this.db);
    const auth = resolveAuth(loaded);
    const needsGeneratedToken = auth.enabled && auth.token === null;
    const settings = needsGeneratedToken
      ? { ...loaded, authToken: await records.claimAuthToken(this.db, randomBytes(AUTH_TOKEN_BYTES).toString('hex')) }
      : loaded;
    this.skills = new Map(skills.map((skill) => [skill.name, skill]));
    this.settings = settings;
    this.workspaces = new Map(workspaces.map((workspace) => [workspace.slug, workspace]));
  }
}
