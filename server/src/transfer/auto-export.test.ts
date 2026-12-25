import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../config/store.ts';
import { type LeaderLock, SOLE_LEADER } from '../db/database.ts';
import { useTempStore } from '../test/temp-store.ts';
import { AutoExport, reportLines } from './auto-export.ts';

/** Short enough for a test to wait out. */
const FAST = { debounceMs: 20, pollMs: 60_000, firstRetryMs: 20, maxRetryMs: 80, retryBackoffFactor: 2 };

/** A lock another server may hold. */
class FakeLock implements LeaderLock {
  isFree = true;
  released = 0;

  acquire(): Promise<boolean> {
    return Promise.resolve(this.isFree);
  }

  release(): Promise<void> {
    this.released += 1;
    return Promise.resolve();
  }
}

describe('AutoExport', () => {
  const temp = useTempStore();
  let dir: string;
  let lines: string[];
  let exporter: AutoExport | undefined;

  beforeEach(() => {
    dir = path.join(temp.dir, 'export');
    lines = [];
  });

  afterEach(async () => {
    await exporter?.close();
    exporter = undefined;
  });

  /** Starts an export of the test's store. */
  const start = (options: { lock?: LeaderLock; settings?: Partial<typeof FAST> } = {}): AutoExport => {
    exporter = new AutoExport({
      db: temp.db,
      dir,
      lock: options.lock ?? SOLE_LEADER,
      log: (line) => lines.push(line),
      settings: { ...FAST, ...options.settings },
    });
    exporter.start();
    return exporter;
  };

  /** The skills in the folder, by entry. */
  const exported = async (): Promise<string[]> =>
    existsSync(dir) ? (await readdir(dir)).filter((entry) => entry.startsWith('.') === false).sort() : [];

  it('writes the folder at the start', async () => {
    await temp.store.createSkill({ name: 'note', description: 'd', body: 'b' });
    start();

    await vi.waitFor(async () => expect(await exported()).toContain('note.md'));
    expect(lines).toContain(`[export] keeping a copy of the skills in ${dir}`);
  });

  it('writes several changes once, shortly after them', async () => {
    // Longer than the three saves take.
    const auto = start({ settings: { debounceMs: 500 } });
    await vi.waitFor(() => expect(lines.some((line) => line.includes('written'))).toBe(true));
    lines = [];

    for (const name of ['one', 'two', 'three']) {
      await temp.store.createSkill({ name, description: 'd', body: 'b' });
      auto.notify();
    }

    await vi.waitFor(async () => expect(await exported()).toEqual(expect.arrayContaining(['one.md', 'three.md'])));
    expect(lines.filter((line) => line.includes('written'))).toEqual([`[export] 3 written, 0 removed in ${dir}`]);
  });

  it('follows a rename and a delete', async () => {
    const skill = await temp.store.createSkill({ name: 'note', description: 'd', body: 'b' });
    const auto = start();
    await vi.waitFor(async () => expect(await exported()).toContain('note.md'));

    await temp.store.updateSkill({ id: skill.id }, { name: 'memo' });
    auto.notify();
    await vi.waitFor(async () => expect(await exported()).toContain('memo.md'));
    expect(await exported()).not.toContain('note.md');

    await temp.store.deleteSkill({ id: skill.id });
    auto.notify();
    await vi.waitFor(async () => expect(await exported()).not.toContain('memo.md'));
  });

  it('follows a change of a flag, which makes no version', async () => {
    const skill = await temp.store.createSkill({ name: 'note', description: 'd', body: 'b' });
    const auto = start();
    await vi.waitFor(async () => expect(await exported()).toContain('note.md'));
    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).not.toMatch(/^readonly: true$/m);

    await temp.store.updateSkill({ id: skill.id }, { readOnly: true });
    auto.notify();
    await vi.waitFor(async () =>
      expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toMatch(/^readonly: true$/m),
    );
  });

  it('logs a failure and tries again until it works, while changes go on', async () => {
    // A file where the folder should be.
    await writeFile(dir, 'in the way');
    start();
    await vi.waitFor(() => expect(lines.filter((line) => line.includes('failed')).length).toBeGreaterThan(1));
    expect(lines.find((line) => line.includes('failed'))).toMatch(/Trying again in \d+ s\.$/);

    await expect(temp.store.createSkill({ name: 'note', description: 'd', body: 'b' })).resolves.toBeDefined();
    await rm(dir);

    await vi.waitFor(async () => expect(await exported()).toContain('note.md'));
    await vi.waitFor(() => expect(lines).toContain(`[export] ${dir} is up to date again`));
  });

  it('leaves the folder to the server holding the lock, and takes over when it stops', async () => {
    const lock = new FakeLock();
    lock.isFree = false;
    await temp.store.createSkill({ name: 'note', description: 'd', body: 'b' });
    const auto = start({ lock, settings: { pollMs: 30 } });
    await vi.waitFor(() => expect(lines.some((line) => line.includes('another server'))).toBe(true));
    auto.notify();
    expect(await exported()).toEqual([]);

    lock.isFree = true;

    await vi.waitFor(async () => expect(await exported()).toContain('note.md'));
    await auto.close();
    expect(lock.released).toBe(1);
  });

  it('finds another server’s changes, which its own store never hears of', async () => {
    start({ settings: { pollMs: 30 } });
    await vi.waitFor(async () => expect(await exported()).not.toEqual([]));
    const other = new ConfigStore({ db: temp.db });
    await other.init({ isSeeding: false });
    try {
      await other.createSkill({ name: 'elsewhere', description: 'd', body: 'from the other server' });

      await vi.waitFor(async () => expect(await exported()).toContain('elsewhere.md'));
      expect(await readFile(path.join(dir, 'elsewhere.md'), 'utf8')).toContain('from the other server');
    } finally {
      await other.close();
    }
  });

  it('finishes the run in progress before it closes', async () => {
    await temp.store.createSkill({ name: 'note', description: 'd', body: 'b' });
    const auto = new AutoExport({ db: temp.db, dir, lock: SOLE_LEADER, log: () => {}, settings: FAST });
    const running = auto.run();

    await auto.close();

    await running;
    expect(await exported()).toContain('note.md');
  });
});

describe('reportLines', () => {
  it('says nothing when nothing changed', () => {
    expect(reportLines('/x', { written: [], removed: [], kept: [] })).toEqual([]);
  });

  it('counts what changed, and names each file left', () => {
    expect(reportLines('/x', { written: ['a.md'], removed: [], kept: ['b.md'] })).toEqual([
      '[export] 1 written, 0 removed in /x',
      '[export] left b.md in /x: it was changed after it was exported',
    ]);
  });
});
