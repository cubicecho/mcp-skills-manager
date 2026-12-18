import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SkillBundle } from '../config/skill-dir.ts';
import { EXPORT_MANIFEST_FILE } from '../config/skill-layout.ts';
import { type MirrorSource, mirrorSkills, readManifest } from './folder-mirror.ts';

/** A skill in the fake database: its stamp moves with every change, as the real one's does. */
interface Row {
  stamp: number;
  bundle: SkillBundle;
}

/** A dir skill with a script and a reference. */
const guide = (): SkillBundle => ({
  name: 'guide',
  format: 'dir',
  document: '---\nname: guide\n---\n\nbody\n',
  files: [
    { path: 'bin/run.sh', content: Buffer.from('echo hi\n'), executable: true },
    { path: 'refs/a.md', content: Buffer.from('a\n'), executable: false },
  ],
  folders: ['empty'],
});

/** A flat skill. */
const note = (): SkillBundle => ({
  name: 'note',
  format: 'file',
  document: '---\nname: note\n---\n\nnote\n',
  files: [],
  folders: [],
});

describe('mirrorSkills', () => {
  let dir: string;
  let rows: Map<string, Row>;
  let reads: string[];

  beforeEach(async () => {
    dir = path.join(await mkdtemp(path.join(tmpdir(), 'mcp-skills-mirror-')), 'out');
    rows = new Map([
      ['id-guide', { stamp: 1, bundle: guide() }],
      ['id-note', { stamp: 1, bundle: note() }],
    ]);
    reads = [];
  });

  afterEach(async () => {
    await rm(path.dirname(dir), { recursive: true, force: true });
  });

  /** The fake database as a source. */
  const source = (): MirrorSource => ({
    stamps: new Map([...rows].map(([id, row]) => [id, String(row.stamp)])),
    readBundle: (id) => {
      reads.push(id);
      return Promise.resolve(rows.get(id)?.bundle ?? null);
    },
  });

  /** Changes a skill as a save would. */
  const change = (id: string, edit: (bundle: SkillBundle) => void): void => {
    const row = rows.get(id);
    if (row === undefined) {
      throw new Error(`no ${id}`);
    }
    edit(row.bundle);
    row.stamp += 1;
  };

  /** Lists the folder's files, relative to it. */
  const listFiles = async (): Promise<string[]> => {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
      .sort();
  };

  it('writes every skill as export lays it out, with a manifest', async () => {
    const report = await mirrorSkills(dir, source());

    expect(await listFiles()).toEqual([
      EXPORT_MANIFEST_FILE,
      'guide/SKILL.md',
      'guide/bin/run.sh',
      'guide/refs/a.md',
      'note.md',
    ]);
    expect(report.written.sort()).toEqual(['guide/SKILL.md', 'guide/bin/run.sh', 'guide/refs/a.md', 'note.md']);
    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toBe(note().document);
    expect((await stat(path.join(dir, 'guide/bin/run.sh'))).mode & 0o111).not.toBe(0);
    expect((await stat(path.join(dir, 'guide/refs/a.md'))).mode & 0o111).toBe(0);
    expect((await stat(path.join(dir, 'guide/empty'))).isDirectory()).toBe(true);
  });

  it('reads and writes nothing again while nothing changed', async () => {
    await mirrorSkills(dir, source());
    const manifest = await stat(path.join(dir, EXPORT_MANIFEST_FILE));
    reads = [];

    const report = await mirrorSkills(dir, source());

    expect(report).toEqual({ written: [], removed: [], kept: [] });
    expect(reads).toEqual([]);
    expect((await stat(path.join(dir, EXPORT_MANIFEST_FILE))).mtimeMs).toBe(manifest.mtimeMs);
  });

  it('rewrites only the files of a skill that changed', async () => {
    await mirrorSkills(dir, source());
    reads = [];
    change('id-guide', (bundle) => {
      bundle.document = '---\nname: guide\n---\n\nnew body\n';
    });

    const report = await mirrorSkills(dir, source());

    expect(reads).toEqual(['id-guide']);
    expect(report.written).toEqual(['guide/SKILL.md']);
    expect(await readFile(path.join(dir, 'guide/SKILL.md'), 'utf8')).toContain('new body');
  });

  it('puts back a file of an unchanged skill that someone removed', async () => {
    await mirrorSkills(dir, source());
    await rm(path.join(dir, 'note.md'));

    const report = await mirrorSkills(dir, source());

    expect(report.written).toEqual(['note.md']);
  });

  it('removes a deleted skill, and the folders it leaves empty', async () => {
    await mirrorSkills(dir, source());
    rows.delete('id-guide');

    const report = await mirrorSkills(dir, source());

    expect(report.removed.sort()).toEqual(['guide/SKILL.md', 'guide/bin/run.sh', 'guide/refs/a.md']);
    expect(await readdir(dir)).toEqual([EXPORT_MANIFEST_FILE, 'note.md']);
  });

  it('moves a renamed skill', async () => {
    await mirrorSkills(dir, source());
    change('id-guide', (bundle) => {
      bundle.name = 'manual';
    });

    await mirrorSkills(dir, source());

    expect(await listFiles()).toEqual([
      EXPORT_MANIFEST_FILE,
      'manual/SKILL.md',
      'manual/bin/run.sh',
      'manual/refs/a.md',
      'note.md',
    ]);
    expect((await readdir(dir)).includes('guide')).toBe(false);
  });

  it('swaps two skills that took each other’s names', async () => {
    await mirrorSkills(dir, source());
    change('id-guide', (bundle) => {
      bundle.name = 'note';
      bundle.format = 'file';
      bundle.files = [];
      bundle.folders = [];
      bundle.document = 'was guide\n';
    });
    change('id-note', (bundle) => {
      bundle.name = 'guide';
      bundle.format = 'dir';
      bundle.document = 'was note\n';
    });

    await mirrorSkills(dir, source());

    expect(await listFiles()).toEqual([EXPORT_MANIFEST_FILE, 'guide/SKILL.md', 'note.md']);
    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toBe('was guide\n');
    expect(await readFile(path.join(dir, 'guide/SKILL.md'), 'utf8')).toBe('was note\n');
  });

  it('turns a flat skill into a folder, and a file into a folder of the same name', async () => {
    await mirrorSkills(dir, source());
    change('id-note', (bundle) => {
      bundle.format = 'dir';
      bundle.files = [{ path: 'refs', content: Buffer.from('a file\n'), executable: false }];
    });
    await mirrorSkills(dir, source());
    change('id-note', (bundle) => {
      bundle.files = [{ path: 'refs/inside.md', content: Buffer.from('now a folder\n'), executable: false }];
    });

    await mirrorSkills(dir, source());

    expect((await listFiles()).filter((rel) => rel.startsWith('note'))).toEqual([
      'note/SKILL.md',
      'note/refs/inside.md',
    ]);
  });

  it('removes a supporting file and an empty folder the skill no longer has', async () => {
    await mirrorSkills(dir, source());
    change('id-guide', (bundle) => {
      bundle.files = bundle.files.filter((file) => file.path !== 'refs/a.md');
      bundle.folders = [];
    });

    const report = await mirrorSkills(dir, source());

    expect(report.removed).toEqual(['guide/refs/a.md']);
    expect((await readdir(path.join(dir, 'guide'))).sort()).toEqual(['SKILL.md', 'bin']);
  });

  it('changes a file’s executable bit alone', async () => {
    await mirrorSkills(dir, source());
    change('id-guide', (bundle) => {
      const [script] = bundle.files;
      if (script !== undefined) {
        script.executable = false;
      }
    });

    const report = await mirrorSkills(dir, source());

    expect(report.written).toEqual(['guide/bin/run.sh']);
    expect((await stat(path.join(dir, 'guide/bin/run.sh'))).mode & 0o111).toBe(0);
  });

  it('leaves alone what it did not write, in the folder and in a skill’s', async () => {
    await mkdir(path.join(dir, '.git'), { recursive: true });
    await writeFile(path.join(dir, 'README.md'), 'mine\n');
    await mkdir(path.join(dir, 'guide'), { recursive: true });
    await writeFile(path.join(dir, 'guide/notes.txt'), 'mine too\n');
    await mirrorSkills(dir, source());
    rows.delete('id-guide');

    await mirrorSkills(dir, source());

    expect(await listFiles()).toEqual([EXPORT_MANIFEST_FILE, 'README.md', 'guide/notes.txt', 'note.md']);
    expect((await stat(path.join(dir, '.git'))).isDirectory()).toBe(true);
  });

  it('keeps a file changed by hand after it was written, and says so', async () => {
    await mirrorSkills(dir, source());
    await writeFile(path.join(dir, 'note.md'), 'edited\n');
    rows.delete('id-note');

    const report = await mirrorSkills(dir, source());

    expect(report).toEqual({ written: [], removed: [], kept: ['note.md'] });
    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toBe('edited\n');
    // Kept once: it is no longer the export's.
    expect(await mirrorSkills(dir, source())).toEqual({ written: [], removed: [], kept: [] });
  });

  it('overwrites a file at a path a skill has', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'note.md'), 'old\n');

    await mirrorSkills(dir, source());

    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toBe(note().document);
  });

  it('removes nothing when the manifest is missing or broken', async () => {
    await mirrorSkills(dir, source());
    await writeFile(path.join(dir, EXPORT_MANIFEST_FILE), '{ not json');
    rows.delete('id-note');

    const report = await mirrorSkills(dir, source());

    expect(report.removed).toEqual([]);
    expect(await readFile(path.join(dir, 'note.md'), 'utf8')).toBe(note().document);
  });

  it('ignores manifest paths that leave the folder', async () => {
    const outside = path.join(path.dirname(dir), 'outside.md');
    await writeFile(outside, 'x\n');
    await mkdir(dir, { recursive: true });
    const sha = 'b3ba4d2f8d4e0ad6d0b3e06ff2a1c34df3b4dfc0c5f5d4f2d0ab5f2e3c1d6f7a';
    const manifest = { version: 1, skills: { gone: { stamp: '1', files: { '../outside.md': sha }, folders: ['..'] } } };
    await writeFile(path.join(dir, EXPORT_MANIFEST_FILE), JSON.stringify(manifest));

    expect((await readManifest(dir))?.skills.gone).toEqual({ stamp: '1', files: {}, folders: [] });
    await mirrorSkills(dir, source());

    expect(await readFile(outside, 'utf8')).toBe('x\n');
  });

  it('skips a skill deleted between its stamp and its read', async () => {
    const stale = source();
    rows.delete('id-note');

    await mirrorSkills(dir, stale);

    expect((await listFiles()).includes('note.md')).toBe(false);
    expect(Object.keys((await readManifest(dir))?.skills ?? {})).toEqual(['id-guide']);
  });

  // Root writes anywhere.
  it.skipIf(process.getuid?.() === 0)('fails, and writes no manifest, when the folder cannot be written', async () => {
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o500);
    try {
      await expect(mirrorSkills(dir, source())).rejects.toThrow();
      expect(await readManifest(dir)).toBeNull();
    } finally {
      await chmod(dir, 0o700);
    }
  });
});
