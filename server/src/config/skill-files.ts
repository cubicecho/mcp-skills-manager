import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus } from '@mcp-skills/shared';
import { HttpError } from '../core/errors.ts';

/**
 * Normalizes an OS-native path (which may use `\` on Windows) to POSIX separators.
 *
 * @param p - The path to normalize.
 * @returns The same path with `/` separators.
 */
export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Guesses whether a file is binary: it holds a NUL byte or is not decodable as UTF-8.
 *
 * @param buffer - The file's contents.
 * @returns True when the contents should be treated as binary.
 */
export function isBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) {
    return true;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return false;
  } catch {
    return true;
  }
}

/**
 * Resolves a caller-supplied path within a skill's directory, reading a leading slash as the skill root
 * and rejecting `..` traversal.
 *
 * @param relPath - The caller-supplied path, relative to the skill's directory.
 * @returns The safe POSIX-style relative path.
 * @throws {@link HttpError} When the path is empty or leaves the skill's directory (400).
 */
export function safeRelPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  // Any absolute directory answers the same; the path is only measured against it.
  const skillDir = path.resolve('skill');
  const full = path.resolve(skillDir, cleaned);
  const rel = path.relative(skillDir, full);
  const leavesSkillDir = rel === '..' || rel.startsWith(`..${path.sep}`);
  const hasNul = rel.includes('\0');
  const escapesSkillDir = hasNul || rel === '' || leavesSkillDir || path.isAbsolute(rel);
  if (escapesSkillDir) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `Unsafe file path "${relPath}"`,
      'paths must stay within the skill directory',
    );
  }
  return toPosix(rel);
}

/** One entry found while walking a directory tree. */
export interface WalkedEntry {
  /** The directory entry itself. */
  entry: Dirent;
  /** Absolute path of the entry. */
  full: string;
}

/**
 * Walks a directory tree depth-first, yielding each directory before its contents.
 *
 * @param dir - Absolute path of the directory to walk.
 * @returns Every entry under `dir`, in `readdir` order.
 */
export async function* walkEntries(dir: string): AsyncGenerator<WalkedEntry> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    yield { entry, full };
    if (entry.isDirectory()) {
      yield* walkEntries(full);
    }
  }
}
