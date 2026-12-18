// A skill's supporting files as a flat list of entries. A folder is listed on its own only when it was made on its own;
// any other is implied by the files under it.
import type { SkillFile } from '@mcp-skills/shared';
import { HttpStatus } from '@mcp-skills/shared';
import { HttpError } from '../core/errors.ts';
import { ORDER_LOCALE } from '../skills/skill-name.ts';

/** The bytes of a file, as stored. */
export interface StoredBlob {
  blobId: string;
  /** Bytes. */
  size: number;
}

/** A supporting file, or a folder made on its own. */
export interface TreeEntry {
  /** Relative to the skill's folder, with `/` separators. */
  path: string;
  /** The file's bytes; null for a folder. */
  blob: StoredBlob | null;
  /** Whether an export marks it executable; false for a folder. */
  executable: boolean;
}

/**
 * Names the folders a path is in.
 *
 * @param path - A path in the skill.
 * @returns The folders, nearest first.
 */
function ancestors(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, parts.length - index).join('/'));
}

/**
 * Tells whether a path is a given one or lies under it.
 *
 * @param path - The path to test.
 * @param root - The file or folder.
 * @returns True when it is.
 */
function isWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/**
 * Finds the entries at a path and under it.
 *
 * @param entries - The skill's entries.
 * @param path - A file or folder.
 * @returns The entries; empty when nothing is there.
 */
export function entriesAt(entries: readonly TreeEntry[], path: string): TreeEntry[] {
  return entries.filter((entry) => isWithin(entry.path, path));
}

/**
 * Lists the entries with the folders they imply, as the API shows them.
 *
 * @param entries - The skill's entries.
 * @returns Files and folders sorted by path; a folder's size is 0.
 */
export function listEntries(entries: readonly TreeEntry[]): SkillFile[] {
  const listed = new Map<string, SkillFile>();
  for (const { path, blob, executable } of entries) {
    for (const folder of ancestors(path)) {
      listed.set(folder, { path: folder, type: 'dir', size: 0 });
    }
    if (blob === null) {
      listed.set(path, { path, type: 'dir', size: 0 });
    } else {
      listed.set(path, { path, type: 'file', size: blob.size, ...(executable ? { executable } : {}) });
    }
  }
  return [...listed.values()].sort((a, b) => a.path.localeCompare(b.path, ORDER_LOCALE));
}

/**
 * Refuses a path under something that is a file.
 *
 * @param entries - The skill's entries.
 * @param path - The path about to be taken.
 * @throws {@link HttpError} When a path clashes, naming the file (409).
 */
function requireFoldersAbove(entries: readonly TreeEntry[], path: string): void {
  const folders = ancestors(path);
  const file = entries.find((entry) => entry.blob !== null && folders.includes(entry.path));
  if (file !== undefined) {
    throw new HttpError(HttpStatus.Conflict, `"${file.path}" is a file, so it cannot hold "${path}"`);
  }
}

/**
 * Adds or replaces a file.
 *
 * @param entries - The skill's entries.
 * @param path - Where it goes.
 * @param blob - Its bytes.
 * @param [executable] - Whether it is executable; left out, a file it replaces decides, and a new one is not.
 * @returns The new entries. Throws 409 when a folder is there, or a file is where a folder would have to be.
 */
export function putFile(
  entries: readonly TreeEntry[],
  path: string,
  blob: StoredBlob,
  executable?: boolean,
): TreeEntry[] {
  requireFoldersAbove(entries, path);
  const isFolder = entriesAt(entries, path).some((entry) => entry.path !== path || entry.blob === null);
  if (isFolder) {
    throw new HttpError(HttpStatus.Conflict, `"${path}" is a folder`);
  }
  const replaced = entries.find((entry) => entry.path === path);
  const entry = { path, blob, executable: executable ?? replaced?.executable ?? false };
  return [...entries.filter((other) => other.path !== path), entry];
}

/**
 * Adds an empty folder.
 *
 * @param entries - The skill's entries.
 * @param path - Where it goes; nothing may be there.
 * @returns The new entries. Throws 409 when something is there, or a file is where a folder would have to be.
 */
export function addFolder(entries: readonly TreeEntry[], path: string): TreeEntry[] {
  requireFoldersAbove(entries, path);
  if (entriesAt(entries, path).length > 0) {
    throw new HttpError(HttpStatus.Conflict, `"${path}" already exists`);
  }
  return [...entries, { path, blob: null, executable: false }];
}

/**
 * Removes a file, or a folder with what is in it, and each folder that leaves empty.
 *
 * @param entries - The skill's entries.
 * @param path - What to remove; one that is not there is no error.
 * @returns The new entries.
 */
export function removePath(entries: readonly TreeEntry[], path: string): TreeEntry[] {
  let kept = entries.filter((entry) => isWithin(entry.path, path) === false);
  for (const folder of ancestors(path)) {
    const isEmpty = kept.every((entry) => entry.path === folder || isWithin(entry.path, folder) === false);
    if (isEmpty === false) {
      break;
    }
    kept = kept.filter((entry) => entry.path !== folder);
  }
  return kept;
}

/**
 * Moves a file, or a folder with what is in it, removing each folder that leaves empty.
 *
 * @param entries - The skill's entries.
 * @param from - What to move; something must be there.
 * @param to - Where it goes; nothing may be there.
 * @returns The new entries. Throws 404 or 409 when either is not so, and 400 for a folder moved into itself.
 */
export function movePath(entries: readonly TreeEntry[], from: string, to: string): TreeEntry[] {
  if (to.startsWith(`${from}/`)) {
    throw new HttpError(HttpStatus.BadRequest, 'Cannot move a folder into itself');
  }
  const moving = entriesAt(entries, from);
  if (moving.length === 0) {
    throw new HttpError(HttpStatus.NotFound, `No file or folder "${from}"`);
  }
  const isTaken = entriesAt(entries, to).length > 0;
  if (isTaken) {
    throw new HttpError(HttpStatus.Conflict, `"${to}" already exists`);
  }
  requireFoldersAbove(entries, to);
  const moved = moving.map((entry) => ({ ...entry, path: `${to}${entry.path.slice(from.length)}` }));
  return [...removePath(entries, from), ...moved];
}

/**
 * Tells whether two lists hold the same files and folders.
 *
 * @param a - One list.
 * @param b - The other.
 * @returns True when every path has the same bytes, and is executable or not, in both.
 */
export function isSameTree(a: readonly TreeEntry[], b: readonly TreeEntry[]): boolean {
  const keyOf = ({ blob, executable }: TreeEntry) => `${blob?.blobId ?? ''} ${executable}`;
  const others = new Map(b.map((entry) => [entry.path, keyOf(entry)]));
  return a.length === b.length && a.every((entry) => others.get(entry.path) === keyOf(entry));
}
