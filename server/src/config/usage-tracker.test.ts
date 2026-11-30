import { afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE_FLUSH_MS } from '../core/defaults.ts';
import { useTestDb } from '../test/test-db.ts';
import { readUsage } from './records.ts';
import { UsageTracker } from './usage-tracker.ts';

describe('UsageTracker', () => {
  const database = useTestDb();

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const storedCount = async (name: string) => (await readUsage(database.db)).get(name)?.count;

  it('writes a change still waiting on its timer when closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    tracker.record('demo');
    await tracker.close();
    expect(await storedCount('demo')).toBe(1);
  });

  it('waits on close for a write its timer has already started', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    tracker.record('demo');
    // The timer fires and starts the write; nothing has awaited it yet.
    vi.advanceTimersByTime(USAGE_FLUSH_MS);
    await tracker.close();
    expect(await storedCount('demo')).toBe(1);
  });

  it('writes what a failed write left owed with the next one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tracker = new UsageTracker(database.db);
    vi.spyOn(database.db, 'transaction').mockRejectedValueOnce(new Error('refused'));
    tracker.record('first');
    await vi.advanceTimersByTimeAsync(USAGE_FLUSH_MS);
    tracker.record('second');
    await tracker.close();
    expect(await storedCount('first')).toBe(1);
    expect(await storedCount('second')).toBe(1);
  });
});
