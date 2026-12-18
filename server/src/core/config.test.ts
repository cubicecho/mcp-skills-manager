import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataDir, skillsExportDir } from './config.ts';

describe('skillsExportDir', () => {
  it('is undefined when unset or blank', () => {
    expect(skillsExportDir({})).toBeUndefined();
    expect(skillsExportDir({ SKILLS_EXPORT_DIR: '  ' })).toBeUndefined();
  });

  it('resolves a relative folder', () => {
    expect(skillsExportDir({ SKILLS_EXPORT_DIR: 'out', DATA_DIR: '/data' })).toBe(path.resolve('out'));
  });

  it('allows a folder of its own inside the data dir', () => {
    expect(skillsExportDir({ SKILLS_EXPORT_DIR: '/data/export', DATA_DIR: '/data' })).toBe('/data/export');
  });

  it.each([
    ['the data dir', '/data'],
    ['the data dir, written another way', '/data/./'],
    ['a folder holding it', '/'],
    ['the local database', '/data/pg'],
    ['a folder inside the local database', '/data/pg/base'],
  ])('refuses %s', (_label, folder) => {
    expect(() => skillsExportDir({ SKILLS_EXPORT_DIR: folder, DATA_DIR: '/data' })).toThrow(/a folder of its own/);
  });
});

describe('dataDir', () => {
  it('is ./data unless DATA_DIR says otherwise', () => {
    expect(dataDir({})).toBe(path.resolve('data'));
    expect(dataDir({ DATA_DIR: '/srv/skills' })).toBe('/srv/skills');
  });
});
