import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitSource } from '@mcp-skills/shared';
import { HttpStatus, skillNameFromImport, skillNameSchema } from '@mcp-skills/shared';
import { type ParsedDocument, parseDocument } from '../config/skill-content.ts';
import { readSkillFiles, type SkillBundle } from '../config/skill-dir.ts';
import { SKILL_FILE } from '../config/skill-layout.ts';
import { HttpError } from '../core/errors.ts';
import type { SkillSourceFetcher } from './git-fetch.ts';

/** A skill fetched from git. */
export interface FetchedSkill extends Pick<SkillBundle, 'files' | 'folders'> {
  document: ParsedDocument;
  /** Commit it was fetched from. */
  commit: string;
}

/** Fetches skills from git. Storing them is the store's. */
export class SkillSync {
  /** Fetches a source's folder into a directory and reports the commit it came from. */
  private readonly fetchSource: SkillSourceFetcher;
  /** Keys of skills with a sync or link in flight; a second one is refused rather than interleaved. */
  private readonly syncing = new Set<string>();

  /**
   * Creates a sync.
   *
   * @param fetchSource - Fetches a linked skill's folder from its git source.
   */
  constructor(fetchSource: SkillSourceFetcher) {
    this.fetchSource = fetchSource;
  }

  /**
   * Runs a sync for one skill, refusing a second one while the first is still in flight.
   *
   * @typeParam T - What the sync resolves to.
   * @param name - The skill being synced, for the refusal.
   * @param run - The sync itself.
   * @param [key] - What tells the skill apart: its id, once it has one.
   * @returns What `run` resolved to. Throws HttpError 409 when the skill is already syncing.
   */
  async exclusiveSync<T>(name: string, run: () => Promise<T>, key: string = name): Promise<T> {
    if (this.syncing.has(key)) {
      throw new HttpError(HttpStatus.Conflict, `Skill "${name}" is already syncing`);
    }
    this.syncing.add(key);
    try {
      return await run();
    } finally {
      this.syncing.delete(key);
    }
  }

  /**
   * Fetches a source.
   *
   * @param source - The repo, ref and folder to fetch.
   * @returns The skill there. Throws HttpError 400 when the folder has no SKILL.md at its root.
   */
  async fetch(source: GitSource): Promise<FetchedSkill> {
    const dir = await mkdtemp(path.join(tmpdir(), 'mcp-skills-sync-'));
    try {
      const { commit } = await this.fetchSource(source, dir);
      const file = path.join(dir, SKILL_FILE);
      if (existsSync(file) === false) {
        throw new HttpError(HttpStatus.BadRequest, 'The source folder has no SKILL.md at its root');
      }
      const { files, folders } = await readSkillFiles(dir);
      return { document: parseDocument(await readFile(file, 'utf8')), files, folders, commit };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Names a freshly imported source: its declared `name`, else its folder's name, or its repo's when it has no folder.
   *
   * @param source - Where the folder was fetched from.
   * @param fetched - The skill there.
   * @returns The name, a valid one. Throws HttpError 400 when neither the declared name nor the derived one is.
   */
  sourceSkillName(source: GitSource, fetched: FetchedSkill): string {
    if (fetched.document.name !== undefined) {
      return fetched.document.name;
    }
    const basename = (source.path ?? source.repo.replace(/\.git$/, '')).split(/[/:]/).pop() ?? '';
    const derived = skillNameSchema.safeParse(skillNameFromImport(basename));
    if (!derived.success) {
      throw new HttpError(
        HttpStatus.BadRequest,
        'Could not derive a skill name from the source; give the skill a name',
      );
    }
    return derived.data;
  }
}
