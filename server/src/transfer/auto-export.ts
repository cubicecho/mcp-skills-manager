// Keeps `SKILLS_EXPORT_DIR` a copy of the skills, written shortly after they change. Nothing reads it back.
import { readSkillBundle, readSkillStamps } from '../config/skill-records.ts';
import { AUTO_EXPORT_DEFAULTS, type AutoExportSettings } from '../core/defaults.ts';
import { errorMessage, loggableError } from '../core/errors.ts';
import type { DB, LeaderLock } from '../db/database.ts';
import { type MirrorReport, mirrorSkills } from './folder-mirror.ts';

/** The advisory lock the server that writes the copy holds: an arbitrary number no other lock in the database uses. */
export const EXPORT_LOCK = 4_203_603;

/** Milliseconds in a second, for the log. */
const MS_PER_SECOND = 1000;

/** What an automatic export needs. */
export interface AutoExportOptions {
  /** The database, read directly: other servers' changes never reach this one's store. */
  db: DB;
  /** The folder, absolute. */
  dir: string;
  /** Held by the one server of those sharing the database that writes the folder. */
  lock: LeaderLock;
  /** Writes progress lines. */
  log: (line: string) => void;
  /** Timings, for tests. */
  settings?: Partial<AutoExportSettings>;
}

/**
 * Keeps a folder a copy of the skills: once at the start, shortly after each change, and every `pollMs` in case another
 * server changed something. Of the servers sharing a database only the one holding the lock writes it.
 *
 * @remarks
 * A failure is logged and tried again later, ever more slowly. It never reaches the change that set it off, which
 * has already been written by the time this hears of it.
 */
export class AutoExport {
  readonly #options: AutoExportOptions;
  readonly #settings: AutoExportSettings;
  /** The run waiting to start. */
  #timer: NodeJS.Timeout | undefined;
  #poll: NodeJS.Timeout | undefined;
  /** The run in progress, with any that follow it because something changed meanwhile. */
  #running: Promise<void> | undefined;
  /** Whether something changed while a run was in progress. */
  #isDirty = false;
  /** Failed runs in a row. */
  #failures = 0;
  /** Whether this server wrote the folder last time it looked; undefined before the first look. */
  #isLeader: boolean | undefined;
  #isClosed = false;

  /**
   * Makes the export; {@link start} starts it.
   *
   * @param options - What it needs.
   */
  constructor(options: AutoExportOptions) {
    this.#options = options;
    this.#settings = { ...AUTO_EXPORT_DEFAULTS, ...options.settings };
  }

  /** Writes the folder now, and keeps it up to date until {@link close}. */
  start(): void {
    this.#poll = setInterval(() => this.#onPoll(), this.#settings.pollMs);
    this.#poll.unref();
    this.#schedule(0);
  }

  /** Says something changed: the folder is written once changes stop for `debounceMs`. */
  notify(): void {
    // While failing, the retry already waiting writes whatever changed.
    if (this.#failures === 0) {
      this.#schedule(this.#settings.debounceMs);
    }
  }

  /**
   * Brings the folder up to date now, or once the run in progress has.
   *
   * @returns Once it has, or has failed and logged it.
   */
  run(): Promise<void> {
    if (this.#isClosed) {
      return Promise.resolve();
    }
    if (this.#running !== undefined) {
      this.#isDirty = true;
      return this.#running;
    }
    const running = this.#runWhileDirty().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  /** Stops it: waits for a run in progress, and gives up the lock. A change not yet written is written at the next start. */
  async close(): Promise<void> {
    this.#isClosed = true;
    clearTimeout(this.#timer);
    clearInterval(this.#poll);
    await this.#running;
    await this.#options.lock.release();
  }

  /** Runs once, and again for as long as something changed meanwhile. */
  async #runWhileDirty(): Promise<void> {
    do {
      this.#isDirty = false;
      await this.#runOnce();
    } while (this.#isDirty && this.#isClosed === false && this.#failures === 0);
  }

  /** Writes the folder when this server holds the lock; on a failure, logs it and tries again later. */
  async #runOnce(): Promise<void> {
    const { db, dir, lock, log } = this.#options;
    try {
      const isLeader = await lock.acquire();
      this.#sayWhoWrites(isLeader);
      if (isLeader === false) {
        return;
      }
      const report = await mirrorSkills(dir, {
        stamps: await readSkillStamps(db),
        readBundle: (id) => db.transaction((tx) => readSkillBundle(tx, id)),
      });
      if (this.#failures > 0) {
        log(`[export] ${dir} is up to date again`);
      }
      this.#failures = 0;
      for (const line of reportLines(dir, report)) {
        log(line);
      }
    } catch (error) {
      this.#failures += 1;
      const { firstRetryMs, retryBackoffFactor, maxRetryMs } = this.#settings;
      const delay = Math.min(firstRetryMs * retryBackoffFactor ** (this.#failures - 1), maxRetryMs);
      log(
        `[export] writing ${dir} failed: ${errorMessage(loggableError(error))}. ` +
          `Trying again in ${Math.ceil(delay / MS_PER_SECOND)} s.`,
      );
      if (this.#isClosed === false) {
        this.#schedule(delay);
      }
    }
  }

  /**
   * Logs which server writes the folder, when that changes.
   *
   * @param isLeader - Whether this one does.
   */
  #sayWhoWrites(isLeader: boolean): void {
    if (isLeader === this.#isLeader) {
      return;
    }
    this.#isLeader = isLeader;
    const { dir, log } = this.#options;
    log(
      isLeader
        ? `[export] keeping a copy of the skills in ${dir}`
        : `[export] another server on this database writes ${dir}; this one takes over should it stop`,
    );
  }

  /** Looks for other servers' changes, unless a run is due anyway. */
  #onPoll(): void {
    const isDue = this.#timer !== undefined || this.#failures > 0;
    if (isDue === false) {
      void this.run();
    }
  }

  /**
   * Starts a run after a wait, instead of any already waiting.
   *
   * @param delayMs - The wait.
   */
  #schedule(delayMs: number): void {
    if (this.#isClosed) {
      return;
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.run();
    }, delayMs);
    this.#timer.unref();
  }
}

/**
 * Says what a run did.
 *
 * @param dir - The folder.
 * @param report - What it did.
 * @returns The lines to log; none when nothing changed.
 */
export function reportLines(dir: string, { written, removed, kept }: MirrorReport): string[] {
  const lines = kept.map((rel) => `[export] left ${rel} in ${dir}: it was changed after it was exported`);
  const isChanged = written.length > 0 || removed.length > 0;
  if (isChanged) {
    lines.unshift(`[export] ${written.length} written, ${removed.length} removed in ${dir}`);
  }
  return lines;
}
