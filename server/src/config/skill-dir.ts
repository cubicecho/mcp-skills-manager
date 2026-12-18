// Skills as files: what an older version kept under DATA_DIR/skills, what git holds, and what export and import use.
import type { Dirent } from 'node:fs';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SkillFormat } from '@mcp-skills/shared';
import { slugSchema } from '@mcp-skills/shared';
import { errorMessage } from '../core/errors.ts';
import { byName } from '../skills/skill-name.ts';
import { writeBufferAtomic } from './atomic-file.ts';
import { parseDocument, requireStorable } from './skill-content.ts';
import { isBinary, toPosix, walkEntries } from './skill-files.ts';
import {
  dirSkillPath,
  EXPORT_MANIFEST_FILE,
  isMarkdownFile,
  SKILL_FILE,
  skillFolder,
  skillPath,
} from './skill-layout.ts';

/** A supporting file, apart from where it is stored. */
export interface BundleFile {
  path: string;
  content: Buffer;
  /** Whether it is executable; undefined where that cannot be told, and a file it replaces then decides. */
  executable?: boolean;
}

/** A skill as files, apart from where it is stored. */
export interface SkillBundle {
  name: string;
  format: SkillFormat;
  /** Its SKILL.md, or flat `.md`. */
  document: string;
  /** Its supporting files, by path. */
  files: BundleFile[];
  /** Folders with nothing in them. */
  folders: string[];
}

/** A skill read from a folder of skills. */
export interface FoundSkill {
  /** The file or folder it is, in the folder of skills. */
  entry: string;
  bundle: SkillBundle;
  /** Links and other special files in it, which no skill holds. */
  omitted: string[];
  /** Frontmatter keys whose value is not kept as written. */
  mistyped: string[];
  /** When its document was last changed. */
  changedAt: Date;
}

/** What a folder of skills holds. */
export interface SkillsFolder {
  found: FoundSkill[];
  /** The entries that are no skill, and why, each as one clause. */
  skipped: { entry: string; reason: string }[];
}

/**
 * Finds a skill's document.
 *
 * @param dir - The folder of skills.
 * @param entry - One entry of it.
 * @returns The document's path relative to the folder, and the layout; undefined when the entry is no skill.
 */
function locate(dir: string, entry: Dirent): { relPath: string; format: SkillFormat } | undefined {
  if (entry.isDirectory()) {
    const relPath = dirSkillPath(entry.name);
    return existsSync(path.join(dir, relPath)) ? { relPath, format: 'dir' } : undefined;
  }
  return isMarkdownFile(entry) ? { relPath: entry.name, format: 'file' } : undefined;
}

/**
 * Reads a document, refusing one that is not text.
 *
 * @param file - Absolute path.
 * @returns Its text.
 * @throws Error when it holds bytes that are no text, which the database would not keep.
 */
async function readDocument(file: string): Promise<string> {
  const content = await readFile(file);
  if (isBinary(content)) {
    throw new Error('it is not UTF-8 text');
  }
  return content.toString('utf8');
}

/** The permission bit that lets a file's owner run it. */
const OWNER_EXECUTE = 0o100;
/** How an executable file is written. */
export const EXECUTABLE_MODE = 0o755;

/**
 * Tells whether a file is executable.
 *
 * @param file - Absolute path.
 * @returns True when its owner may run it.
 */
export async function isExecutable(file: string): Promise<boolean> {
  return ((await stat(file)).mode & OWNER_EXECUTE) !== 0;
}

/**
 * Reads the supporting files of a folder skill.
 *
 * @param dir - The skill's folder, absolute.
 * @param [hasModes] - Whether the folder's permission bits mean anything, as on a network share they may not.
 * @returns Its files and empty folders, and what is neither (a link), which no skill holds.
 */
export async function readSkillFiles(
  dir: string,
  hasModes = true,
): Promise<Pick<SkillBundle, 'files' | 'folders'> & Pick<FoundSkill, 'omitted'>> {
  const files: SkillBundle['files'] = [];
  const folders: string[] = [];
  const omitted: string[] = [];
  for await (const { entry, full } of walkEntries(dir)) {
    const rel = toPosix(path.relative(dir, full));
    if (entry.isDirectory()) {
      const isEmpty = (await readdir(full)).length === 0;
      if (isEmpty) {
        folders.push(rel);
      }
    } else if (entry.isFile() === false) {
      omitted.push(rel);
    } else if (rel !== SKILL_FILE) {
      const executable = hasModes ? await isExecutable(full) : undefined;
      files.push({ path: rel, content: await readFile(full), ...(executable === undefined ? {} : { executable }) });
    }
  }
  return { files, folders, omitted };
}

/**
 * Tells whether a skill's folder has permission bits that mean anything: where even its document is executable, as on
 * a network share, they do not.
 *
 * @param document - The document, absolute.
 * @returns True when they do.
 */
async function hasMeaningfulModes(document: string): Promise<boolean> {
  return (await isExecutable(document)) === false;
}

/**
 * Reads one skill of a folder.
 *
 * @param dir - The folder of skills.
 * @param relPath - The document's path, relative to the folder.
 * @param format - The skill's layout.
 * @returns The skill, under the name its document declares, else its file's or folder's. Throws when neither is a slug.
 */
async function readBundle(
  dir: string,
  relPath: string,
  format: SkillFormat,
): Promise<Pick<FoundSkill, 'bundle' | 'omitted' | 'mistyped'>> {
  const full = path.join(dir, relPath);
  const document = await readDocument(full);
  const basename = skillFolder({ path: relPath, format });
  const parsed = parseDocument(document);
  requireStorable(parsed);
  const name = parsed.name ?? basename;
  if (slugSchema.safeParse(name).success === false) {
    throw new Error(`name "${name}" is not a valid slug (set a valid \`name\` in its frontmatter)`);
  }
  const { omitted, ...rest } =
    format === 'dir'
      ? await readSkillFiles(path.dirname(full), await hasMeaningfulModes(full))
      : { files: [], folders: [], omitted: [] };
  return { bundle: { name, format, document, ...rest }, omitted, mistyped: parsed.mistyped };
}

/**
 * Lists a folder.
 *
 * @param dir - The folder.
 * @returns Its entries; none when it is missing, or another server starting too has just moved it away.
 */
async function entriesOf(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

/**
 * Reads every skill in a folder.
 *
 * @param dir - The folder; a missing one holds nothing.
 * @returns The skills in order of their entries, and the entries that are none. Of two with one name the first is kept.
 */
export async function readSkillsFolder(dir: string): Promise<SkillsFolder> {
  const folder: SkillsFolder = { found: [], skipped: [] };
  for (const entry of (await entriesOf(dir)).sort(byName)) {
    // What the automatic export lists of its own, in a copy of its folder.
    if (entry.name === EXPORT_MANIFEST_FILE) {
      continue;
    }
    const location = locate(dir, entry);
    if (location === undefined) {
      folder.skipped.push({ entry: entry.name, reason: 'it is no skill' });
      continue;
    }
    try {
      const { bundle, omitted, mistyped } = await readBundle(dir, location.relPath, location.format);
      const clash = folder.found.find((other) => other.bundle.name === bundle.name);
      if (clash !== undefined) {
        throw new Error(`"${clash.entry}" already provides the name "${bundle.name}"`);
      }
      const { mtime } = await stat(path.join(dir, location.relPath));
      folder.found.push({ entry: entry.name, bundle, omitted, mistyped, changedAt: mtime });
    } catch (error) {
      folder.skipped.push({ entry: entry.name, reason: errorMessage(error) });
    }
  }
  return folder;
}

/** What writing a skill to a folder came to. */
export type ExportResult = 'written' | 'unchanged' | 'differs';

/**
 * Lists a bundle's files as a folder of skills holds them.
 *
 * @param bundle - The skill.
 * @returns The files by path, relative to the folder of skills.
 */
export function layOut(bundle: SkillBundle): Map<string, Omit<BundleFile, 'path'>> {
  const document = { content: Buffer.from(bundle.document), executable: false };
  const files = new Map<string, Omit<BundleFile, 'path'>>([[skillPath(bundle.format, bundle.name), document]]);
  for (const { path: rel, ...file } of bundle.files) {
    files.set(`${bundle.name}/${rel}`, file);
  }
  return files;
}

/**
 * Tells whether a file is there as a bundle has it.
 *
 * @param full - Absolute path.
 * @param file - What the bundle has.
 * @param hasModes - Whether permission bits there mean anything.
 * @returns True when it has the same bytes and, where that can be told, is executable or not alike.
 */
async function isSameFile(full: string, file: Omit<BundleFile, 'path'>, hasModes: boolean): Promise<boolean> {
  const isThere = existsSync(full) && (await stat(full)).isFile();
  if (isThere === false || file.content.equals(await readFile(full)) === false) {
    return false;
  }
  return hasModes === false || file.executable === undefined || file.executable === (await isExecutable(full));
}

/**
 * Tells whether a folder already holds exactly a skill, or something else under its name.
 *
 * @param dir - The folder of skills.
 * @param bundle - The skill.
 * @param files - Its files, laid out.
 * @returns `written` when nothing is there, so it is to be written.
 */
async function compare(dir: string, bundle: SkillBundle, files: ReturnType<typeof layOut>): Promise<ExportResult> {
  const folder = path.join(dir, bundle.name);
  const document = path.join(dir, skillPath(bundle.format, bundle.name));
  if (existsSync(bundle.format === 'dir' ? folder : document) === false) {
    return 'written';
  }
  const hasModes = existsSync(document) && (await hasMeaningfulModes(document));
  for (const [rel, file] of files) {
    if ((await isSameFile(path.join(dir, rel), file, hasModes)) === false) {
      return 'differs';
    }
  }
  if (bundle.format === 'file') {
    return 'unchanged';
  }
  let count = 0;
  for await (const { entry } of walkEntries(folder)) {
    count += entry.isDirectory() ? 0 : 1;
  }
  return count === files.size ? 'unchanged' : 'differs';
}

/**
 * Writes a skill into a folder of skills.
 *
 * @param dir - The folder; made when missing.
 * @param bundle - The skill.
 * @param isReplacing - Whether files that differ are overwritten. Files the skill does not have are never removed.
 * @returns `differs`, with nothing written, when something else is there and it is not to be replaced, or the skill is
 * there in the other layout, which would leave two.
 */
export async function writeBundle(dir: string, bundle: SkillBundle, isReplacing: boolean): Promise<ExportResult> {
  const otherLayout = bundle.format === 'dir' ? skillPath('file', bundle.name) : bundle.name;
  if (existsSync(path.join(dir, otherLayout))) {
    return 'differs';
  }
  const files = layOut(bundle);
  const result = await compare(dir, bundle, files);
  const isWriting = result === 'written' || (result === 'differs' && isReplacing);
  if (isWriting === false) {
    return result;
  }
  await mkdir(dir, { recursive: true });
  for (const [rel, { content, executable }] of files) {
    const full = path.join(dir, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeBufferAtomic(full, content, executable === true ? EXECUTABLE_MODE : undefined);
  }
  for (const folder of bundle.folders) {
    await mkdir(path.join(dir, bundle.name, folder), { recursive: true });
  }
  return 'written';
}
