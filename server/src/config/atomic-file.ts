import { randomUUID } from 'node:crypto';
import { chmod, rename, rm, writeFile } from 'node:fs/promises';

/** File mode for skill content: world-readable. */
const DEFAULT_FILE_MODE = 0o644;

/**
 * Writes raw bytes atomically: a temp file in the same dir, chmod, then rename over the target.
 *
 * @param file - Absolute path of the file to write.
 * @param content - The bytes to write.
 * @param [mode] - Permission bits for the file (octal).
 *
 * @remarks
 * The temp file's name is random, so two writes of one file never share it, and it is removed when the
 * write fails.
 */
export async function writeBufferAtomic(file: string, content: Buffer, mode = DEFAULT_FILE_MODE): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, content, { mode });
    await chmod(tmp, mode);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Writes UTF-8 text atomically.
 *
 * @param file - Absolute path of the file to write.
 * @param content - The text to write.
 * @param [mode] - Permission bits for the file (octal).
 */
export async function writeTextAtomic(file: string, content: string, mode = DEFAULT_FILE_MODE): Promise<void> {
  await writeBufferAtomic(file, Buffer.from(content, 'utf8'), mode);
}
