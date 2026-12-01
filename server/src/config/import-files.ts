// First start: what an older version kept as files under DATA_DIR moves into the tables. Settings, workspaces and usage
// are read when the database is empty, and skills when none have been imported, which may be a version later.
import { type Dirent, existsSync } from 'node:fs';
import { access, constants, mkdir, readdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type SettingsFile,
  SkillChange,
  type SkillUsage,
  settingsFileSchema,
  skillUsageSchema,
  type WorkspaceConfig,
  workspaceConfigSchema,
} from '@mcp-skills/shared';
import { z } from 'zod';
import { errorMessage } from '../core/errors.ts';
import type { DB, Transaction } from '../db/database.ts';
import { parseJsonFile, readJsonFile } from './atomic-file.ts';
import {
  claimSkillsImport,
  deletePlaceholders,
  hasImportedSkills,
  insertSettings,
  readSettings,
  upsertWorkspace,
  writeUsage,
} from './records.ts';
import { parseDocument } from './skill-content.ts';
import { type FoundSkill, readSkillsFolder, type SkillsFolder } from './skill-dir.ts';
import { insertSkill, putBlob } from './skill-records.ts';

/** What an imported file is renamed to, so it is kept but never read again. */
export const IMPORTED_SUFFIX = '.imported';

/**
 * What stands where settings.json was. It is no JSON, so 4.x refuses to start and quotes it: without that, it would
 * start over on an emptied data dir. Any longer and it would quote only a part.
 */
const UPGRADED_MARK = 'upgraded to 5.x';

/** A file read and validated. */
interface Found<T> {
  file: string;
  value: T;
}

/** Where the old files are. */
interface OldFiles {
  settings: string;
  workspacesDir: string;
  usage: string;
  skillsDir: string;
}

/**
 * Names the files an older version kept under a data dir.
 *
 * @param dataDir - The data dir.
 * @returns Their paths, whether or not they exist.
 */
function oldFiles(dataDir: string): OldFiles {
  return {
    settings: path.join(dataDir, 'config', 'settings.json'),
    workspacesDir: path.join(dataDir, 'config', 'workspaces'),
    usage: path.join(dataDir, 'usage.json'),
    skillsDir: path.join(dataDir, 'skills'),
  };
}

/**
 * Lists the workspace files in a folder.
 *
 * @param dir - The folder; a missing one holds nothing.
 * @returns Their paths, by name.
 */
async function workspaceFiles(dir: string): Promise<string[]> {
  if (existsSync(dir) === false) {
    return [];
  }
  const names = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort();
  return names.map((name) => path.join(dir, name));
}

/**
 * Reads the workspace files, skipping with a logged line one that is invalid or repeats a slug.
 *
 * @param dir - The folder.
 * @returns The workspaces, by file name. A skipped file stays where it is.
 */
async function readWorkspaceFiles(dir: string): Promise<Found<WorkspaceConfig>[]> {
  const found: Found<WorkspaceConfig>[] = [];
  for (const file of await workspaceFiles(dir)) {
    try {
      const value = await parseJsonFile(file, workspaceConfigSchema.parse.bind(workspaceConfigSchema));
      const earlier = found.find((other) => other.value.slug === value.slug);
      if (earlier === undefined) {
        found.push({ file, value });
      } else {
        console.warn(`[db] not importing ${file}: ${earlier.file} already declares the slug "${value.slug}"`);
      }
    } catch (error) {
      console.error(`[db] not importing ${file}: ${errorMessage(error)}`);
    }
  }
  return found;
}

/**
 * Reads usage.json, less any malformed entry.
 *
 * @param file - The file.
 * @returns The stats by skill name; undefined when it is missing or unreadable, which is logged.
 */
async function readUsageFile(file: string): Promise<Found<Map<string, SkillUsage>> | undefined> {
  if (existsSync(file) === false) {
    return undefined;
  }
  try {
    const entries = Object.entries(z.record(z.string(), z.unknown()).parse(await readJsonFile(file)));
    const value = entries.flatMap(([name, stats]): [string, SkillUsage][] => {
      const result = skillUsageSchema.safeParse(stats);
      return result.success ? [[name, result.data]] : [];
    });
    return { file, value: new Map(value) };
  } catch (error) {
    console.error(`[db] not importing ${file}: ${errorMessage(error)}`);
    return undefined;
  }
}

/**
 * Tells whether a file is the mark this version leaves for an older one.
 *
 * @param file - The file; a missing one is not.
 * @returns True when it is; false for one this process may not read, which an older version's user wrote.
 */
async function isMark(file: string): Promise<boolean> {
  return (await readFile(file, 'utf8').catch(() => null)) === UPGRADED_MARK;
}

/**
 * Leaves the mark that stops an older version, unless there is a settings.json.
 *
 * @param file - Where settings.json would be.
 */
async function leaveMark(file: string): Promise<void> {
  if (existsSync(file)) {
    return;
  }
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, UPGRADED_MARK, { flag: 'wx' });
  } catch (error) {
    // A read-only mount, for one.
    console.warn(
      `[db] could not mark ${file} as upgraded, so a 4.x server would start over here: ${errorMessage(error)}`,
    );
  }
}

/**
 * Reads settings.json.
 *
 * @param file - The file.
 * @returns The settings; undefined when it is missing. Throws when it is invalid, as the server always refused it.
 */
async function readSettingsFile(file: string): Promise<Found<SettingsFile> | undefined> {
  const isAbsent = existsSync(file) === false || (await isMark(file));
  if (isAbsent) {
    return undefined;
  }
  return { file, value: await parseJsonFile(file, settingsFileSchema.parse.bind(settingsFileSchema)) };
}

/**
 * Renames an imported file.
 *
 * @param file - The file.
 */
async function retire(file: string): Promise<void> {
  try {
    await rename(file, `${file}${IMPORTED_SUFFIX}`);
  } catch (error) {
    // A read-only mount, for one. The import stands; the next start says the file is no longer read.
    console.warn(`[db] imported ${file} but could not rename it: ${errorMessage(error)}`);
  }
}

/**
 * Warns of files that are no longer read: left by an import that could not finish, or written by hand since.
 *
 * @param files - Where they would be.
 */
async function warnOfIgnored(files: OldFiles): Promise<void> {
  const settings = (await isMark(files.settings)) ? [] : [files.settings];
  const ignored = [...settings, files.usage, ...(await workspaceFiles(files.workspacesDir))].filter((file) =>
    existsSync(file),
  );
  for (const file of ignored) {
    console.warn(`[db] ignoring ${file}: settings, workspaces and usage are in the database`);
  }
}

/**
 * Warns of skills that are no longer read.
 *
 * @param skillsDir - The folder they would be in.
 */
async function warnOfIgnoredSkills(skillsDir: string): Promise<void> {
  const entries = existsSync(skillsDir) ? await readdir(skillsDir) : [];
  if (entries.length > 0) {
    console.warn(
      `[db] ignoring ${skillsDir}: skills are in the database. To load what is there: mcp-skills import ${skillsDir}`,
    );
  }
}

/**
 * Stores the skills found, and removes the placeholders of those that were not.
 *
 * @param tx - The transaction.
 * @param folder - What the folder of skills holds.
 */
async function importSkills(tx: Transaction, folder: SkillsFolder): Promise<void> {
  for (const { bundle, changedAt } of folder.found) {
    const entries = [];
    for (const file of bundle.files) {
      entries.push({
        path: file.path,
        blob: await putBlob(tx, file.content),
        executable: file.executable ?? false,
      });
    }
    const { name: _declared, ...document } = parseDocument(bundle.document);
    const skill = {
      ...document,
      name: bundle.name,
      format: bundle.format,
      entries: [...entries, ...bundle.folders.map((path) => ({ path, blob: null, executable: false }))],
      change: SkillChange.Imported,
      savedAt: changedAt,
    };
    await insertSkill(tx, skill, true);
  }
  const dropped = await deletePlaceholders(
    tx,
    folder.found.map((found) => found.bundle.name),
  );
  if (dropped.length > 0) {
    console.warn(`[db] dropped workspace memberships and usage of skills that are not there: ${dropped.join(', ')}`);
  }
}

/**
 * Moves the imported skills out of their folder, into one beside it, and removes the folder once nothing is left in it.
 *
 * @param skillsDir - The folder of skills.
 * @param found - The skills that were imported.
 */
async function retireSkills(skillsDir: string, found: FoundSkill[]): Promise<void> {
  if (found.length === 0) {
    return;
  }
  const retired = `${skillsDir}${IMPORTED_SUFFIX}`;
  try {
    await mkdir(retired, { recursive: true });
    for (const { entry } of found) {
      await rename(path.join(skillsDir, entry), path.join(retired, entry));
    }
    const left = await readdir(skillsDir);
    if (left.length === 0) {
      await rmdir(skillsDir);
    }
  } catch (error) {
    // A read-only mount, for one. The import stands; the next start says the folder is no longer read.
    console.warn(`[db] imported ${skillsDir} but could not move its skills to ${retired}: ${errorMessage(error)}`);
  }
}

/**
 * Says what of the folder of skills was not imported, and stays where it is.
 *
 * @param skillsDir - The folder.
 * @param folder - What it holds.
 */
function warnOfSkipped(skillsDir: string, folder: SkillsFolder): void {
  for (const { entry, reason } of folder.skipped) {
    console.error(`[db] not importing ${path.join(skillsDir, entry)}: ${reason}. It is left where it is`);
  }
  for (const { entry, bundle, omitted, mistyped } of folder.found) {
    for (const key of mistyped) {
      // The key only: a value may be a secret.
      console.warn(
        `[db] imported skill "${bundle.name}" without the value of ${JSON.stringify(key)} as it was written`,
      );
    }
    for (const link of omitted) {
      console.warn(`[db] imported ${path.join(skillsDir, entry)} without "${link}", a link or special file`);
    }
  }
}

/**
 * Refuses to import files this process may not read: the import runs once, so one it skipped would stay behind.
 *
 * @param file - A file, or a folder with all that is in it; a missing one is fine.
 * @throws Error naming the first unreadable one, and how to make it readable.
 */
async function requireReadable(file: string): Promise<void> {
  if (existsSync(file) === false) {
    return;
  }
  let entries: Dirent[] = [];
  try {
    const isFolder = (await stat(file)).isDirectory();
    await access(file, isFolder ? constants.R_OK | constants.X_OK : constants.R_OK);
    entries = isFolder ? await readdir(file, { withFileTypes: true }) : [];
  } catch (cause) {
    const user = process.getuid?.();
    throw new Error(
      `[db] Cannot read ${file}${user === undefined ? '' : ` as user ${user}`}, so nothing was imported. Give the data ` +
        `dir to the server's user and start again${user === undefined ? '' : `: chown -R ${user}:${process.getgid?.() ?? user} <data dir>`}`,
      { cause },
    );
  }
  for (const entry of entries) {
    // A link is never followed: no skill holds one.
    if (entry.isSymbolicLink() === false) {
      await requireReadable(path.join(file, entry.name));
    }
  }
}

/**
 * Fills the database from the files an older version kept, in one transaction, then renames each to
 * `<file>.imported`, and moves the skills to `skills.imported`. With no files, it gets the default settings. Either way
 * it marks the data dir, so 4.x refuses to start on it.
 *
 * @param db - The migrated database.
 * @param dataDir - The data dir.
 * @returns Nothing. What the database has already is left alone, and files it would not read are warned of. Throws,
 * storing nothing, when settings.json is invalid or a file cannot be read.
 */
export async function importFiles(db: DB, dataDir: string): Promise<void> {
  const files = oldFiles(dataDir);
  const hasSettings = (await readSettings(db)) !== null;
  const hasSkills = await hasImportedSkills(db);
  if (hasSettings) {
    await warnOfIgnored(files);
  }
  if (hasSkills) {
    await warnOfIgnoredSkills(files.skillsDir);
    await leaveMark(files.settings);
    return;
  }
  const readable = hasSettings
    ? [files.skillsDir]
    : [files.settings, files.workspacesDir, files.usage, files.skillsDir];
  for (const file of readable) {
    await requireReadable(file);
  }
  const settings = hasSettings ? undefined : await readSettingsFile(files.settings);
  const workspaces = hasSettings ? [] : await readWorkspaceFiles(files.workspacesDir);
  const usage = hasSettings ? undefined : await readUsageFile(files.usage);
  const skills = await readSkillsFolder(files.skillsDir);

  const isImported = await db.transaction(async (tx) => {
    // First, as it decides between two servers starting at once: the other one waits here, then finds the row.
    const isFirst =
      hasSettings === false && (await insertSettings(tx, settings?.value ?? settingsFileSchema.parse({})));
    const isClaimed = await claimSkillsImport(tx);
    if (isClaimed === false) {
      return false;
    }
    await importSkills(tx, skills);
    if (isFirst) {
      for (const workspace of workspaces) {
        await upsertWorkspace(tx, workspace.value);
      }
      await writeUsage(tx, usage?.value ?? new Map());
    }
    return true;
  });
  if (isImported === false) {
    return;
  }

  warnOfSkipped(files.skillsDir, skills);
  const imported = [settings, ...workspaces, usage].flatMap((found) => (found === undefined ? [] : [found.file]));
  for (const file of imported) {
    await retire(file);
  }
  await retireSkills(files.skillsDir, skills.found);
  await leaveMark(files.settings);
  const parts = [
    ...(settings === undefined ? [] : ['settings']),
    ...(hasSettings ? [] : [`${workspaces.length} workspaces`, `usage of ${usage?.value.size ?? 0} skills`]),
    `${skills.found.length} skills`,
  ];
  const hasFound = imported.length > 0 || skills.found.length > 0;
  if (hasFound) {
    // stderr: stdout is the MCP channel of a stdio process.
    console.error(`[db] imported ${parts.join(', ')} from ${dataDir}; the files are kept as *${IMPORTED_SUFFIX}`);
  }
}
