import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { MIN_POSTGRES_MAJOR, TESTED_POSTGRES_MAJOR } from './consts.ts';

// One Postgres major per repo: what is deployed, what development and CI run, and what the bin and the tests run.

/** The repository's root. */
const ROOT = resolve(import.meta.dirname, '../../..');
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.dev.yml'];
const WORKFLOWS = '.github/workflows';
/** A Postgres image and its major. */
const POSTGRES_IMAGE = /^\s*image:\s*["']?postgres:(\d+)/gm;

/**
 * Finds the Postgres majors a file's images name.
 *
 * @param file - Path from the root.
 * @returns One major per image.
 */
function postgresMajors(file: string): number[] {
  const source = readFileSync(join(ROOT, file), 'utf8');
  return [...source.matchAll(POSTGRES_IMAGE)].map(([, major]) => Number(major));
}

describe('Postgres version', () => {
  const [deployed] = postgresMajors('docker-compose.yml');

  it('is one that has uuidv7(), and the one boot says it is tested on', () => {
    expect(deployed).toBeGreaterThanOrEqual(MIN_POSTGRES_MAJOR);
    expect(deployed).toBe(TESTED_POSTGRES_MAJOR);
  });

  it.each(COMPOSE_FILES)('is the same in %s', (file) => {
    expect(new Set(postgresMajors(file))).toEqual(new Set([deployed]));
  });

  it('is the same in CI, which runs the migrations on it', () => {
    const workflows = readdirSync(join(ROOT, WORKFLOWS)).map((file) => join(WORKFLOWS, file));
    expect(new Set(workflows.flatMap(postgresMajors))).toEqual(new Set([deployed]));
  });

  it('is exactly PGlite’s, which holds the bin’s data', { timeout: 30_000 }, async () => {
    const client = new PGlite('memory://');
    const { rows } = await client.query<{ server_version: string }>('show server_version');
    await client.close();
    expect(Number.parseInt(rows[0]?.server_version ?? '', 10)).toBe(deployed);
  });
});
