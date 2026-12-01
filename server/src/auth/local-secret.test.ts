import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeWeakSecret } from '../core/config.ts';
import { localSecret } from './local-secret.ts';

const OWNER_ONLY = 0o600;
const MODE_BITS = 0o777;

describe('the secret a local server makes for itself', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-secret-'));
    file = path.join(dir, 'session-secret');
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('is strong, kept, and its owner’s alone', async () => {
    const secret = await localSecret(dir);
    expect(describeWeakSecret(secret)).toBeUndefined();
    expect((await stat(file)).mode & MODE_BITS).toBe(OWNER_ONLY);
    await chmod(file, 0o644);
    expect(await localSecret(dir)).toBe(secret);
    expect((await stat(file)).mode & MODE_BITS).toBe(OWNER_ONLY);
  });

  it.each(['', 'short', 'a'.repeat(64)])('is made anew over one that is no secret: "%s"', async (content) => {
    await writeFile(file, content);
    const secret = await localSecret(dir);
    expect(describeWeakSecret(secret)).toBeUndefined();
    expect((await readFile(file, 'utf8')).trim()).toBe(secret);
    expect((await stat(file)).mode & MODE_BITS).toBe(OWNER_ONLY);
  });
});
