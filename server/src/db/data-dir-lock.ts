import { randomUUID } from 'node:crypto';
import { link, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { DATABASE_DEFAULTS } from '../core/defaults.ts';
import { isErrnoError } from '../core/errors.ts';

/** Owner read and write only. */
const PRIVATE_FILE_MODE = 0o600;

/** A held lock. */
export interface DataDirLock {
  /** Gives the lock up. */
  release: () => Promise<void>;
}

/** Who holds a lock, as its file says. */
const holderSchema = z.object({
  pid: z.number(),
  host: z.string(),
  /** Tells this run of the process from an earlier one with the same pid. */
  run: z.string().default(''),
});
/** Who holds a lock. */
type Holder = z.infer<typeof holderSchema>;

/** This run of the process. */
const RUN = randomUUID();

/**
 * Tells whether a process is running on this machine.
 *
 * @param pid - The process id.
 * @returns True when it exists, including one owned by another user.
 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrnoError(error, 'EPERM');
  }
}

/**
 * Reads who holds a lock.
 *
 * @param file - The lock file.
 * @returns Its holder, or null when there is no file or it is unreadable.
 */
async function readHolder(file: string): Promise<Holder | null> {
  try {
    return holderSchema.safeParse(JSON.parse(await readFile(file, 'utf8'))).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Tells whether a lock's holder is gone.
 *
 * @param holder - Who holds it; null for an unreadable lock, which nobody can be shown to hold.
 * @returns True when it is. A holder on another machine is never known to be.
 */
function isGone(holder: Holder | null): boolean {
  if (holder === null) {
    return true;
  }
  if (holder.pid === process.pid && holder.host === hostname()) {
    // A restarted container's process has the same pid every run.
    return holder.run !== RUN;
  }
  return holder.host === hostname() && !isAlive(holder.pid);
}

/**
 * Takes the lock on a local database, so one process at a time opens it.
 *
 * @param file - The lock file.
 * @returns The lock. Throws when a live process holds it.
 *
 * @remarks
 * The daemon's own lock (`@cubicecho/mcp-daemon`) is per machine and user, and the data dir may be shared by more than
 * that, so this one lies beside the data and names the machine too. It is written aside and hard-linked into place, so
 * it is never read half-written.
 */
export async function lockDataDir(file: string): Promise<DataDirLock> {
  let isClaimed = await claim(file);
  while (!isClaimed) {
    const holder = await readHolder(file);
    if (holder !== null && !isGone(holder)) {
      throw new Error(
        `[db] ${file} is held by pid ${holder.pid} on ${holder.host}. Stop that process first. If it is on another ` +
          'machine and no longer runs, delete the file.',
      );
    }
    await removeLeftBehind(file);
    isClaimed = await claim(file);
  }
  return { release: () => rm(file, { force: true }) };
}

/**
 * Writes a lock, unless there is one.
 *
 * @param file - The lock file.
 * @returns True when this call made it.
 */
async function claim(file: string): Promise<boolean> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const holder: Holder = { pid: process.pid, host: hostname(), run: RUN };
  await writeFile(temporary, JSON.stringify(holder), { mode: PRIVATE_FILE_MODE });
  try {
    await link(temporary, file);
    return true;
  } catch (error) {
    if (isErrnoError(error, 'EEXIST')) {
      return false;
    }
    throw new Error(`[db] Could not lock ${file}`, { cause: error });
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Removes a lock a crashed process left.
 *
 * @param file - The lock file.
 *
 * @remarks
 * Only the holder of the takeover file removes a lock, and it looks again first: without that, a process that read the
 * dead holder could remove the lock another process has since taken.
 */
async function removeLeftBehind(file: string): Promise<void> {
  const takeover = `${file}.takeover`;
  const isTakeoverOurs = await claim(takeover);
  if (!isTakeoverOurs) {
    const other = await readHolder(takeover);
    if (other !== null && isGone(other)) {
      await rm(takeover, { force: true });
    }
    await sleep(DATABASE_DEFAULTS.lockRetryMs);
    return;
  }
  try {
    if (isGone(await readHolder(file))) {
      await rm(file, { force: true });
    }
  } finally {
    await rm(takeover, { force: true });
  }
}
