// First start on an empty database: the settings, workspaces and usage an older version kept as files under DATA_DIR
// move into the tables.
import { existsSync } from 'node:fs';
import { readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import {
  type SettingsFile,
  type SkillUsage,
  settingsFileSchema,
  skillUsageSchema,
  type WorkspaceConfig,
  workspaceConfigSchema,
} from '@mcp-skills/shared';
import { z } from 'zod';
import type { DB } from '../db/database.ts';
import { errorMessage } from '../errors.ts';
import { parseJsonFile, readJsonFile } from './atomic-file.ts';
import { insertSettings, readSettings, upsertWorkspace, writeUsage } from './records.ts';

/** What an imported file is renamed to, so it is kept but never read again. */
export const IMPORTED_SUFFIX = '.imported';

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
 * Reads settings.json.
 *
 * @param file - The file.
 * @returns The settings; undefined when it is missing. Throws when it is invalid, as the server always refused it.
 */
async function readSettingsFile(file: string): Promise<Found<SettingsFile> | undefined> {
  if (existsSync(file) === false) {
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
  const ignored = [files.settings, files.usage, ...(await workspaceFiles(files.workspacesDir))].filter((file) =>
    existsSync(file),
  );
  for (const file of ignored) {
    console.warn(`[db] ignoring ${file}: settings, workspaces and usage are in the database`);
  }
}

/**
 * Fills an empty database from the files an older version kept, in one transaction, then renames each to
 * `<file>.imported`. With no files, it gets the default settings.
 *
 * @param db - The migrated database.
 * @param dataDir - The data dir.
 * @returns Nothing. A database that has settings already is left alone, and files it would not read are warned of.
 * Throws, storing nothing, when settings.json is invalid.
 */
export async function importFiles(db: DB, dataDir: string): Promise<void> {
  const files = oldFiles(dataDir);
  if ((await readSettings(db)) !== null) {
    await warnOfIgnored(files);
    return;
  }
  const settings = await readSettingsFile(files.settings);
  const workspaces = await readWorkspaceFiles(files.workspacesDir);
  const usage = await readUsageFile(files.usage);

  const isImported = await db.transaction(async (tx) => {
    // First, as it decides between two servers starting at once: the other one waits here, then finds the row.
    const isFirst = await insertSettings(tx, settings?.value ?? settingsFileSchema.parse({}));
    if (isFirst === false) {
      return false;
    }
    for (const workspace of workspaces) {
      await upsertWorkspace(tx, workspace.value);
    }
    await writeUsage(tx, usage?.value ?? new Map());
    return true;
  });
  if (isImported === false) {
    return;
  }

  const imported = [settings, ...workspaces, usage].flatMap((found) => (found === undefined ? [] : [found.file]));
  for (const file of imported) {
    await retire(file);
  }
  if (imported.length > 0) {
    const parts = [
      ...(settings === undefined ? [] : ['settings']),
      `${workspaces.length} workspaces`,
      `usage of ${usage?.value.size ?? 0} skills`,
    ];
    // stderr: stdout is the MCP channel of a stdio process.
    console.error(`[db] imported ${parts.join(', ')} from ${dataDir}; the files are kept as *${IMPORTED_SUFFIX}`);
  }
}
