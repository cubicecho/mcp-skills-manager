import type { SkillUsage } from '@mcp-skills/shared';
import { STORE_DEFAULTS } from '../core/defaults.ts';
import { errorMessage, loggableError } from '../core/errors.ts';
import type { DB } from '../db/database.ts';
import { readUsage, writeUsage } from './records.ts';

/**
 * Holds per-skill load statistics.
 *
 * @remarks
 * They are authoritative in memory once loaded. Each change schedules a write to the database, which is
 * delayed so that changes close together share one write, and is best-effort.
 */
export class UsageTracker {
  /** Stats keyed by skill name; a skill never loaded has no entry. */
  private usage = new Map<string, SkillUsage>();
  /** The skills whose stats changed since the last write. */
  private readonly changed = new Set<string>();
  /** The scheduled write; null when nothing is waiting to be written. */
  private flushTimer: NodeJS.Timeout | null = null;
  /** The write a fired timer started, settled once it has finished or failed. */
  private writing: Promise<void> = Promise.resolve();
  /** The database. */
  private readonly db: DB;
  /** Called once new counts are stored. */
  private readonly onWritten: () => void;
  /** Reads the clock. */
  private readonly now: () => Date;

  /**
   * Sets where the stats are kept; nothing is read until `load`.
   *
   * @param db - The database.
   * @param [onWritten] - Called once new counts are stored.
   * @param [now] - Reads the clock, for `lastUsedAt`.
   */
  constructor(db: DB, onWritten: () => void = () => {}, now: () => Date = () => new Date()) {
    this.db = db;
    this.onWritten = onWritten;
    this.now = now;
  }

  /** Replaces the in-memory stats with what the database holds. */
  async load(): Promise<void> {
    this.usage = await readUsage(this.db);
  }

  /**
   * Reads a skill's usage stats.
   *
   * @param name - Skill slug.
   * @returns The stats, or zeros when the skill has never been loaded.
   */
  get(name: string): SkillUsage {
    return this.usage.get(name) ?? { count: 0, lastUsedAt: null };
  }

  /**
   * Records one load of a skill: bumps its count and stamps `lastUsedAt` with the current time.
   *
   * @param name - Skill slug.
   */
  record(name: string): void {
    const prev = this.usage.get(name);
    this.usage.set(name, { count: (prev?.count ?? 0) + 1, lastUsedAt: this.now().toISOString() });
    this.scheduleFlush(name);
  }

  /**
   * Carries a skill's stats over to its new name on rename, so history is not lost.
   *
   * @param from - The skill's old name.
   * @param to - The skill's new name.
   *
   * @remarks
   * The row follows by itself: it names the skill by id.
   */
  retarget(from: string, to: string): void {
    const stats = this.usage.get(from);
    if (stats) {
      this.usage.delete(from);
      this.usage.set(to, stats);
      this.changed.delete(from);
      this.scheduleFlush(to);
    }
  }

  /**
   * Drops a deleted skill's stats, whose row went with the skill.
   *
   * @param name - Skill slug.
   */
  forget(name: string): void {
    this.usage.delete(name);
    this.changed.delete(name);
  }

  /** Finishes the writes owed, so counts survive a graceful shutdown; a failure is ignored. */
  async close(): Promise<void> {
    // A write already under way is waited for first, so the two never race for the file.
    await this.writing;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      await this.flush().catch(() => {});
    }
  }

  /**
   * Schedules a write `STORE_DEFAULTS.usageFlushMs` from now, unless one is already waiting; a failed write is logged.
   *
   * @param name - The skill whose stats changed.
   */
  private scheduleFlush(name: string): void {
    this.changed.add(name);
    if (this.flushTimer) {
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      // After the write before it, so an older count never lands on a newer one.
      this.writing = this.writing
        .then(() => this.flush())
        .catch((err: unknown) => {
          console.error(`Persisting skill usage failed: ${errorMessage(loggableError(err))}`);
        });
    }, STORE_DEFAULTS.usageFlushMs);
  }

  /** Writes the changed stats; those a failed write leaves owed go with the next one. */
  private async flush(): Promise<void> {
    const names = [...this.changed];
    this.changed.clear();
    try {
      const stats = names.flatMap((name): [string, SkillUsage][] => {
        const usage = this.usage.get(name);
        return usage === undefined ? [] : [[name, usage]];
      });
      await this.db.transaction((tx) => writeUsage(tx, new Map(stats)));
      this.onWritten();
    } catch (error) {
      for (const name of names) {
        this.changed.add(name);
      }
      throw error;
    }
  }
}
