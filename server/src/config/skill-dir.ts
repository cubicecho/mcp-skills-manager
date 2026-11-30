// Skills as files: what an older version kept under DATA_DIR/skills, what git holds, and what export and import use.
import type { Dirent } from 'node:fs';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SkillFormat } from '@mcp-skills/shared';
import { slugSchema } from '@mcp-skills/shared';
import { errorMessage } from '../errors.ts';
import { byName } from '../skills/skill-name.ts';
import { writeBufferAtomic } from './atomic-file.ts';
import { parseDocument, requireStorable } from './skill-content.ts';
import { isBinary, toPosix, walkEntries } from './skill-files.ts';
import { dirSkillPath, isMarkdownFile, SKILL_FILE, skillFolder, skillPath } from './skill-layout.ts';

/** A skill as files, apart from where it is stored. */
export interface SkillBundle {
  name: string;
  format: SkillFormat;
  /** Its SKILL.md, or flat `.md`. */
  document: string;
  /** Its supporting files, by path. */
  files: { path: string; content: Buffer }[];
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

/**
 * Reads the supporting files of a folder skill.
 *
 * @param dir - The skill's folder, absolute.
 * @returns Its files and empty folders, and what is neither (a link), which no skill holds.
 */
export async function readSkillFiles(
  dir: string,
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
      files.push({ path: rel, content: await readFile(full) });
    }
  }
  return { files, folders, omitted };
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
): Promise<Pick<FoundSkill, 'bundle' | 'omitted'>> {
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
    format === 'dir' ? await readSkillFiles(path.dirname(full)) : { files: [], folders: [], omitted: [] };
  return { bundle: { name, format, document, ...rest }, omitted };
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
    const location = locate(dir, entry);
    if (location === undefined) {
      folder.skipped.push({ entry: entry.name, reason: 'it is no skill' });
      continue;
    }
    try {
      const { bundle, omitted } = await readBundle(dir, location.relPath, location.format);
      const clash = folder.found.find((other) => other.bundle.name === bundle.name);
      if (clash !== undefined) {
        throw new Error(`"${clash.entry}" already provides the name "${bundle.name}"`);
      }
      const { mtime } = await stat(path.join(dir, location.relPath));
      folder.found.push({ entry: entry.name, bundle, omitted, changedAt: mtime });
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
export function layOut(bundle: SkillBundle): Map<string, Buffer> {
  const files = new Map<string, Buffer>([[skillPath(bundle.format, bundle.name), Buffer.from(bundle.document)]]);
  for (const file of bundle.files) {
    files.set(`${bundle.name}/${file.path}`, file.content);
  }
  return files;
}

/**
 * Tells whether a folder already holds exactly a skill, or something else under its name.
 *
 * @param dir - The folder of skills.
 * @param bundle - The skill.
 * @param files - Its files, laid out.
 * @returns `written` when nothing is there, so it is to be written.
 */
async function compare(dir: string, bundle: SkillBundle, files: Map<string, Buffer>): Promise<ExportResult> {
  const folder = path.join(dir, bundle.name);
  const own = bundle.format === 'dir' ? folder : path.join(dir, skillPath('file', bundle.name));
  if (existsSync(own) === false) {
    return 'written';
  }
  for (const [rel, content] of files) {
    const full = path.join(dir, rel);
    const isSame = existsSync(full) && (await stat(full)).isFile() && content.equals(await readFile(full));
    if (isSame === false) {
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
  for (const [rel, content] of files) {
    const full = path.join(dir, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeBufferAtomic(full, content);
  }
  for (const folder of bundle.folders) {
    await mkdir(path.join(dir, bundle.name, folder), { recursive: true });
  }
  return 'written';
}
