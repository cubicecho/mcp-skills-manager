// Ends what a credential has left open, when it is revoked or expires.
import { and, gt, inArray, isNull, or } from 'drizzle-orm';
import { CREDENTIAL_WATCH_DEFAULTS, type CredentialWatchSettings } from '../core/defaults.ts';
import { loggableError } from '../core/errors.ts';
import type { DB } from '../db/database.ts';
import { apikeys } from '../db/tables/apikeys.ts';
import { sessions } from '../db/tables/sessions.ts';
import { Caller, type Credential } from './caller.ts';

/** Something open that ends with its credential. */
interface Open {
  credential: Credential;
  end: () => void;
}

/**
 * Follows the credentials of open streams. A revocation here ends them at once, through {@link CredentialWatch.check};
 * an expiry, or a revocation by another server, at the next look at the database.
 */
export class CredentialWatch {
  /** The database sessions and keys are in. */
  private readonly db: DB;
  /** How often it looks. */
  private readonly intervalMs: number;
  /** What is open. */
  private readonly open = new Set<Open>();
  /** Runs while anything is open. */
  private timer: NodeJS.Timeout | undefined;
  /** Reads the clock, to tell an expired credential. */
  private readonly now: () => Date;

  /**
   * Builds a watch.
   *
   * @param db - The database.
   * @param [overrides] - Settings to change.
   * @param [now] - Reads the clock.
   */
  constructor(db: DB, overrides: Partial<CredentialWatchSettings> = {}, now: () => Date = () => new Date()) {
    this.db = db;
    this.intervalMs = { ...CREDENTIAL_WATCH_DEFAULTS, ...overrides }.intervalMs;
    this.now = now;
  }

  /**
   * Follows a credential.
   *
   * @param credential - The credential something was opened with.
   * @param end - Ends that, once the credential no longer holds. Called once at most.
   * @returns A function that stops following, for when it has ended by itself.
   */
  follow(credential: Credential, end: () => void): () => void {
    const entry: Open = { credential, end };
    this.open.add(entry);
    this.timer ??= setInterval(() => void this.check(), this.intervalMs).unref();
    return () => this.drop(entry);
  }

  /** Ends whatever was opened with a credential that no longer holds. */
  async check(): Promise<void> {
    const followed = [...this.open];
    if (followed.length === 0) {
      return;
    }
    let live: Set<string>;
    try {
      live = await this.liveIds(followed.map((entry) => entry.credential));
    } catch (error) {
      // Not known to be dead. The next look decides.
      console.error('[auth] could not check the credentials of open streams:', loggableError(error));
      return;
    }
    for (const entry of followed) {
      const hasEnded = live.has(entry.credential.id) === false && this.open.has(entry);
      if (hasEnded) {
        this.drop(entry);
        entry.end();
      }
    }
  }

  /** Stops looking, and forgets what is open; call on shutdown. */
  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.open.clear();
  }

  /**
   * Stops following one thing.
   *
   * @param entry - The thing.
   */
  private drop(entry: Open): void {
    this.open.delete(entry);
    if (this.open.size === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Finds which credentials hold.
   *
   * @param credentials - The credentials.
   * @returns The ids of those that do.
   */
  private async liveIds(credentials: readonly Credential[]): Promise<Set<string>> {
    const now = this.now();
    const idsOf = (kind: Caller) => [...new Set(credentials.filter((one) => one.kind === kind).map((one) => one.id))];
    const isUnexpired = or(isNull(apikeys.expiresAt), gt(apikeys.expiresAt, now));
    const people = await this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(inArray(sessions.id, idsOf(Caller.Person)), gt(sessions.expiresAt, now)));
    const agents = await this.db
      .select({ id: apikeys.id, enabled: apikeys.enabled })
      .from(apikeys)
      .where(and(inArray(apikeys.id, idsOf(Caller.Agent)), isUnexpired));
    return new Set([...people, ...agents.filter(({ enabled }) => enabled)].map(({ id }) => id));
  }
}
