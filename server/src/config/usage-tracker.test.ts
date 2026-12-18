import { SkillChange } from '@mcp-skills/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORE_DEFAULTS } from '../core/defaults.ts';
import { useTestDb } from '../test/test-db.ts';
import { readUsage } from './records.ts';
import { insertSkill } from './skill-records.ts';
import { UsageTracker } from './usage-tracker.ts';

describe('UsageTracker', () => {
  const database = useTestDb();

  beforeEach(async () => {
    for (const name of ['demo', 'first', 'second']) {
      await insertSkill(
        database.db,
        {
          name,
          format: 'file',
          description: '',
          body: '',
          tags: [],
          frontmatter: {},
          entries: [],
          global: true,
          readOnly: false,
          source: undefined,
          change: SkillChange.Created,
        },
        new Date(),
      );
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const storedCount = async (name: string) => (await readUsage(database.db)).get(name)?.count;

  it('writes a change still waiting on its timer when closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const usedAt = new Date('2026-12-18T10:00:00.000Z');
    const tracker = new UsageTracker(database.db, undefined, () => usedAt);
    tracker.record('demo');
    expect(tracker.get('demo').lastUsedAt).toBe(usedAt.toISOString());
    await tracker.close();
    expect(await storedCount('demo')).toBe(1);
  });

  it('waits on close for a write its timer has already started', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    tracker.record('demo');
    // The timer fires and starts the write; nothing has awaited it yet.
    vi.advanceTimersByTime(STORE_DEFAULTS.usageFlushMs);
    await tracker.close();
    expect(await storedCount('demo')).toBe(1);
  });

  it('writes what a failed write left owed with the next one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    vi.spyOn(database.db, 'transaction').mockRejectedValueOnce(new Error('refused'));
    tracker.record('first');
    await vi.advanceTimersByTimeAsync(STORE_DEFAULTS.usageFlushMs);
    tracker.record('second');
    await tracker.close();
    expect(await storedCount('first')).toBe(1);
    expect(await storedCount('second')).toBe(1);
  });

  it('logs a failed write without the values of its query', async () => {
    const secret = 'THE-SKILL-NAME';
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    vi.spyOn(database.db, 'transaction').mockRejectedValueOnce(
      new DrizzleQueryError('update skill_usage set count = $1 where name = $2', [1, secret], new Error('disk full')),
    );
    tracker.record('demo');
    await vi.advanceTimersByTimeAsync(STORE_DEFAULTS.usageFlushMs);
    await tracker.close();
    const lines = logged.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(lines).not.toContain(secret);
    expect(lines).toContain('Persisting skill usage failed: A database query failed');
  });

  it('skips a skill that was deleted meanwhile', async () => {
    const tracker = new UsageTracker(database.db);
    tracker.record('gone');
    tracker.record('demo');
    await tracker.close();
    expect(await storedCount('gone')).toBeUndefined();
    expect(await storedCount('demo')).toBe(1);
  });
});
