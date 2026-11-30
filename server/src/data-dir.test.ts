import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveDataDir } from './data-dir.ts';

describe('resolveDataDir', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'mcp-skills-cwd-'));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it('takes --data-dir, then DATA_DIR, relative to where it was started', () => {
    const env = { DATA_DIR: '/from/env' };
    expect(resolveDataDir('mine', env, cwd)).toEqual({ path: path.join(cwd, 'mine') });
    expect(resolveDataDir(undefined, env, cwd)).toEqual({ path: '/from/env' });
  });

  it('is else one per user, the same wherever it is started', () => {
    expect(resolveDataDir(undefined, { XDG_DATA_HOME: '/xdg' }, cwd)).toEqual({ path: '/xdg/mcp-skills-manager' });
    expect(resolveDataDir(undefined, {}, '/elsewhere').path).toBe(
      path.join(homedir(), '.local/share/mcp-skills-manager'),
    );
  });

  it('warns of a data dir from when ./data was the default, unless one is named', async () => {
    await mkdir(path.join(cwd, 'data/skills'), { recursive: true });
    expect(resolveDataDir(undefined, {}, cwd).warning).toBeUndefined();
    await mkdir(path.join(cwd, 'data/config'));
    expect(resolveDataDir(undefined, {}, cwd).warning).toContain(`--data-dir ${path.join(cwd, 'data')}`);
    expect(resolveDataDir('data', {}, cwd).warning).toBeUndefined();
  });
});
