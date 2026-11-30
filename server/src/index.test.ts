import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const SRC = import.meta.dirname;
/** It starts a real process. */
const PROCESS_TEST_TIMEOUT_MS = 30_000;

describe('the deployed server', { timeout: PROCESS_TEST_TIMEOUT_MS }, () => {
  it.each(['', 'file:./data/pg', 'mysql://db/skills'])('refuses to start with DATABASE_URL "%s"', async (url) => {
    const started = run(process.execPath, [path.join(SRC, 'index.ts')], { env: { ...process.env, DATABASE_URL: url } });
    await expect(started).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('DATABASE_URL must be a postgres:// URL'),
    });
  });

  it('never loads PGlite: only the bin and the tests import it', async () => {
    const files = (await readdir(SRC, { recursive: true })).filter((file) => file.endsWith('.ts'));
    const sources = files.filter((file) => /\.test\.ts$|^test\//.test(file) === false);
    const importers: string[] = [];
    for (const file of sources) {
      if (/['"](@electric-sql|.*\/pglite\.ts)/.test(await readFile(path.join(SRC, file), 'utf8'))) {
        importers.push(file);
      }
    }
    expect(importers.sort()).toEqual(['cli.ts', 'db/pglite.ts']);
  });
});
