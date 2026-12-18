import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lockDataDir } from './data-dir-lock.ts';

/** A pid no process has: above Linux's pid_max. */
const DEAD_PID = 99_999_999;

describe('lockDataDir', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-lock-'));
    file = path.join(dir, 'pg.lock');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const heldBy = (pid: number, host = hostname()) => writeFile(file, JSON.stringify({ pid, host }));

  it('refuses a second holder until the first gives it up', async () => {
    const first = await lockDataDir(file);
    await expect(lockDataDir(file)).rejects.toThrow('is held by');
    await first.release();
    const second = await lockDataDir(file);
    await second.release();
    expect(existsSync(file)).toBe(false);
  });

  it('refuses one a live process holds', async () => {
    await heldBy(process.ppid);
    await expect(lockDataDir(file)).rejects.toThrow(`pid ${process.ppid}`);
  });

  it('refuses one from another machine, whose processes it cannot see', async () => {
    await heldBy(DEAD_PID, 'another-machine');
    await expect(lockDataDir(file)).rejects.toThrow('another-machine');
  });

  it('takes over one a crash left, also when the pid is now its own', async () => {
    await heldBy(DEAD_PID);
    await (await lockDataDir(file)).release();
    await heldBy(process.pid);
    await (await lockDataDir(file)).release();
  });

  it('takes over one whose file names no holder', async () => {
    await writeFile(file, 'not json');
    await (await lockDataDir(file)).release();
    await writeFile(file, JSON.stringify({ pid: String(process.ppid), host: hostname() }));
    await (await lockDataDir(file)).release();
  });

  it('is taken over by one of many that try at once', async () => {
    await heldBy(DEAD_PID);
    const taken = await Promise.allSettled(Array.from({ length: 10 }, () => lockDataDir(file)));
    expect(taken.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
  });
});
