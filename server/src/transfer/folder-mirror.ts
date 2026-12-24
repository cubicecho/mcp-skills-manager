// A folder kept a copy of the skills, laid out as `export` writes them. Nothing reads it back.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { byText } from '@mcp-skills/shared';
import { z } from 'zod';
import { writeBufferAtomic, writeTextAtomic } from '../config/atomic-file.ts';
import { type BundleFile, EXECUTABLE_MODE, isExecutable, layOut, type SkillBundle } from '../config/skill-dir.ts';
import { safeRelPath } from '../config/skill-files.ts';
import { EXPORT_MANIFEST_FILE } from '../config/skill-layout.ts';

/** What one skill put in the folder. Paths are relative to the folder, with forward slashes. */
const exportedSkillSchema = z.object({
  /** Its stamp when it was written: while the skill has the same, it is not read again. */
  stamp: z.string(),
  /** The files written, each with the SHA-256 of its bytes. */
  files: z.record(z.string(), z.string()),
  /** Its empty folders. */
  folders: z.array(z.string()),
});

/** The manifest's shape: what the export wrote, by skill id. */
const manifestSchema = z.object({
  version: z.literal(1),
  skills: z.record(z.string(), exportedSkillSchema),
});

/** What one skill put in the folder. */
type ExportedSkill = z.infer<typeof exportedSkillSchema>;
/** What the export wrote. */
export type ExportManifest = z.infer<typeof manifestSchema>;

/** How the manifest is indented. */
const MANIFEST_INDENT = 2;

/** The skills to mirror, as the database holds them now. */
export interface MirrorSource {
  /** A stamp by skill id, which changes whenever anything an export writes of the skill does. */
  stamps: ReadonlyMap<string, string>;
  /** Reads a skill's files; null when it has been deleted since its stamp was read. */
  readBundle(id: string): Promise<SkillBundle | null>;
}

/** What bringing the folder up to date did. Paths are relative to it. */
export interface MirrorReport {
  /** Files written, new or changed. */
  written: string[];
  /** Files removed, as no skill has them any longer. */
  removed: string[];
  /** Files no skill has any longer but that were changed after the export wrote them, so are left where they are. */
  kept: string[];
}

/**
 * Tells whether a path the manifest gives stays inside the folder, and is written as the export writes paths.
 *
 * @param rel - The path.
 * @returns True when it may be removed: the manifest is a file anyone with the folder can edit.
 */
function isOwnPath(rel: string): boolean {
  try {
    return safeRelPath(rel) === rel && rel !== EXPORT_MANIFEST_FILE;
  } catch {
    return false;
  }
}

/**
 * Hashes bytes.
 *
 * @param content - The bytes.
 * @returns Their SHA-256, as hex.
 */
function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Reads what the export wrote before.
 *
 * @param dir - The folder.
 * @returns The manifest without the paths that leave the folder; null when there is none, or none that can be read, so
 * nothing is removed.
 */
export async function readManifest(dir: string): Promise<ExportManifest | null> {
  let text: string;
  try {
    text = await readFile(path.join(dir, EXPORT_MANIFEST_FILE), 'utf8');
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = manifestSchema.safeParse(json);
  if (parsed.success === false) {
    return null;
  }
  const skills = Object.entries(parsed.data.skills).map(([id, { stamp, files, folders }]): [string, ExportedSkill] => [
    id,
    {
      stamp,
      files: Object.fromEntries(Object.entries(files).filter(([rel]) => isOwnPath(rel))),
      folders: folders.filter(isOwnPath),
    },
  ]);
  return { version: 1, skills: Object.fromEntries(skills) };
}

/**
 * Tells whether everything a skill put in the folder is still there.
 *
 * @param dir - The folder.
 * @param exported - What it put there.
 * @returns True when every file and folder is.
 */
function isAllThere(dir: string, exported: ExportedSkill): boolean {
  return [...Object.keys(exported.files), ...exported.folders].every((rel) => existsSync(path.join(dir, rel)));
}

/**
 * Tells whether a file is there as a skill has it.
 *
 * @param full - Absolute path.
 * @param file - What the skill has.
 * @returns True when it has the same bytes and is executable or not alike.
 */
async function isSameFile(full: string, file: Omit<BundleFile, 'path'>): Promise<boolean> {
  const found = await stat(full).catch(() => null);
  if (found === null || found.isFile() === false || file.content.equals(await readFile(full)) === false) {
    return false;
  }
  return file.executable === undefined || file.executable === (await isExecutable(full));
}

/**
 * Removes a file the export wrote, when it is as the export wrote it.
 *
 * @param full - Absolute path.
 * @param hash - The SHA-256 it was written with.
 * @returns `removed`, `kept` when it was changed since, or `gone` when it is not there.
 */
async function removeOwnFile(full: string, hash: string): Promise<'removed' | 'kept' | 'gone'> {
  const found = await stat(full).catch(() => null);
  if (found === null) {
    return 'gone';
  }
  if (found.isFile() === false || sha256(await readFile(full)) !== hash) {
    return 'kept';
  }
  await rm(full, { force: true });
  return 'removed';
}

/**
 * Removes folders left empty, each with the folders above it that it leaves empty, up to the folder of skills.
 *
 * @param dir - The folder of skills, absolute.
 * @param rels - Folders that may now be empty, relative to it.
 */
async function pruneFolders(dir: string, rels: Iterable<string>): Promise<void> {
  const candidates = new Set<string>();
  for (const rel of rels) {
    for (let at = rel; at !== '.' && at !== ''; at = path.posix.dirname(at)) {
      candidates.add(at);
    }
  }
  // Deepest first, so a folder is looked at after the ones inside it.
  const deepestFirst = [...candidates].sort((a, b) => b.split('/').length - a.split('/').length);
  for (const rel of deepestFirst) {
    // Fails, and leaves it, when something is in it or it is no folder.
    await rmdir(path.join(dir, rel)).catch(() => undefined);
  }
}

/**
 * Brings a folder up to date with the skills: writes what changed, and removes what the export wrote for a skill that
 * no longer has it. Anything else in the folder is left alone.
 *
 * @param dir - The folder, absolute; made when missing.
 * @param source - The skills.
 * @returns What it did.
 *
 * @remarks
 * A skill whose stamp is the one the manifest has, and whose files are all there, is not read again, and its files
 * are not looked at. A file is removed only when its bytes are still the ones written. The manifest is written last,
 * so after a failure the next run finds everything the export wrote before still listed.
 */
export async function mirrorSkills(dir: string, source: MirrorSource): Promise<MirrorReport> {
  await mkdir(dir, { recursive: true });
  const previous = await readManifest(dir);
  const before = previous?.skills ?? {};
  const next: Record<string, ExportedSkill> = {};
  const toWrite = new Map<string, Omit<BundleFile, 'path'>>();
  const toMake: string[] = [];
  for (const id of [...source.stamps.keys()].sort(byText)) {
    const stamp = source.stamps.get(id) ?? '';
    const exported = before[id];
    if (exported?.stamp === stamp && isAllThere(dir, exported)) {
      next[id] = exported;
      continue;
    }
    const bundle = await source.readBundle(id);
    if (bundle === null) {
      continue;
    }
    const files = [...layOut(bundle)].sort(([a], [b]) => byText(a, b));
    const folders = bundle.folders.map((folder) => `${bundle.name}/${folder}`).sort(byText);
    next[id] = { stamp, files: Object.fromEntries(files.map(([rel, file]) => [rel, sha256(file.content)])), folders };
    for (const [rel, file] of files) {
      toWrite.set(rel, file);
    }
    toMake.push(...folders);
  }

  const report: MirrorReport = { written: [], removed: [], kept: [] };
  // Removed first, so a file may become a folder of the same name, and the other way round.
  const nextFiles = new Set(Object.values(next).flatMap((exported) => Object.keys(exported.files)));
  const nextFolders = new Set(Object.values(next).flatMap((exported) => exported.folders));
  const emptied: string[] = [];
  for (const exported of Object.values(before)) {
    for (const [rel, hash] of Object.entries(exported.files)) {
      if (nextFiles.has(rel)) {
        continue;
      }
      const outcome = await removeOwnFile(path.join(dir, rel), hash);
      if (outcome !== 'gone') {
        report[outcome].push(rel);
      }
      emptied.push(path.posix.dirname(rel));
    }
    emptied.push(...exported.folders.filter((folder) => nextFolders.has(folder) === false));
  }
  await pruneFolders(dir, emptied);

  for (const [rel, file] of toWrite) {
    const full = path.join(dir, rel);
    if (await isSameFile(full, file)) {
      continue;
    }
    await mkdir(path.dirname(full), { recursive: true });
    await writeBufferAtomic(full, file.content, file.executable === true ? EXECUTABLE_MODE : undefined);
    report.written.push(rel);
  }
  for (const folder of toMake) {
    await mkdir(path.join(dir, folder), { recursive: true });
  }

  const text = manifestText({ version: 1, skills: next });
  if (previous === null || text !== manifestText(previous)) {
    await writeTextAtomic(path.join(dir, EXPORT_MANIFEST_FILE), text);
  }
  return report;
}

/**
 * Writes a manifest out.
 *
 * @param manifest - The manifest.
 * @returns Its text, as the file holds it.
 */
function manifestText(manifest: ExportManifest): string {
  return `${JSON.stringify(manifest, null, MANIFEST_INDENT)}\n`;
}
