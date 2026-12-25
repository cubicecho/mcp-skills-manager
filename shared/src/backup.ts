import { z } from 'zod';
import { updateSettingsRequestSchema } from './settings.ts';
import { importedSkillNameSchema } from './skill-name.ts';
import { skillSourceSchema } from './skill-source.ts';
import { importedSlugSchema } from './slug.ts';
import { workspaceConfigSchema } from './workspace.ts';

/**
 * The whole-server backup: every skill, and — by scope — the workspaces and the settings,
 * in one .zip. The zip lays skills out the way a folder of skills does: each a folder holding
 * its `SKILL.md` and supporting files (a single-file skill as a lone `<name>.md`), except a
 * skill linked to a git repo, which carries a `git-info.json` instead of its content, so the
 * restore re-links it and syncs from the repo rather than copying bytes.
 */

/** The zip's format name: what tells a backup from any other .zip. */
export const BACKUP_FORMAT = 'mcp-skills-backup';
/** The zip format's version; a backup of another version is refused. */
export const BACKUP_VERSION = 1;

/** The file names a backup zip carries, beside the skill folders. */
export const BACKUP_FILES = {
  /** The manifest: always there, read first. */
  manifest: 'manifest.json',
  /** Where a git-linked skill's link lives, in place of its content. */
  gitInfo: 'git-info.json',
  /** The workspace configs; scopes `with-workspaces` and `all`. */
  workspaces: 'workspaces.json',
  /** The settings; scope `all`. */
  settings: 'settings.json',
} as const;

/**
 * What an export carries.
 *
 * @remarks
 * `skills` alone is shareable and safe to put in git. `with-workspaces` adds the groupings,
 * still safe between people. `all` adds the server settings, which may be sensitive: the UI
 * says so where it is offered, and accounts, sessions and API keys are never carried by any scope.
 */
export const backupScopeSchema = z.enum(['skills', 'with-workspaces', 'all']);
/** One of the three scopes a backup export can carry. */
export type BackupScope = z.infer<typeof backupScopeSchema>;

/** The zip's manifest, which says what it is and what it carries. */
export const backupManifestSchema = z.object({
  /** Always {@link BACKUP_FORMAT}. */
  format: z.literal(BACKUP_FORMAT),
  /** Always {@link BACKUP_VERSION}; a backup of another version is refused. */
  version: z.literal(BACKUP_VERSION),
  /** What the zip carries. */
  scope: backupScopeSchema,
  /** ISO 8601 time of the export. */
  exportedAt: z.string(),
  /** The server version that made the backup. */
  serverVersion: z.string(),
});
/** A backup zip's manifest. */
export type BackupManifest = z.infer<typeof backupManifestSchema>;

/**
 * A git-linked skill's `git-info.json`: where to fetch it from, and the flags to restore.
 *
 * @remarks
 * The stored source carries the commit and time of its last sync; they travel for reference,
 * and the restore fetches the newest copy regardless.
 */
export const backupGitInfoSchema = z.object({
  /** The link: repo, ref and folder, plus what the last sync fetched. */
  source: skillSourceSchema,
  /** Whether the skill is served on the root endpoint; restored where the target has none. */
  global: z.boolean().optional(),
  /** Whether the skill refuses edits; restored where the target has none. */
  readOnly: z.boolean().optional(),
});
/** A git-linked skill's `git-info.json`. */
export type BackupGitInfo = z.infer<typeof backupGitInfoSchema>;

/**
 * The `workspaces.json` a backup carries: every workspace as its config, without id or version.
 *
 * @remarks
 * Its skills are named as a restore names them; its slug may still hold dots, which the restore takes out.
 */
export const backupWorkspacesSchema = z.array(
  workspaceConfigSchema.extend({
    slug: importedSlugSchema,
    skills: z.array(importedSkillNameSchema).default([]),
  }),
);

/**
 * The settings a restore applies: the keys of `settings.json` an operator may change, the rest dropped.
 *
 * @remarks
 * A backup never carries `port` onto a target, where its environment decides.
 */
export const backupSettingsSchema = z.object(updateSettingsRequestSchema.shape);

/** What one skill's restore came to. */
export const backupSkillOutcomeSchema = z.object({
  /** The skill's name, as the zip gave it. */
  name: z.string(),
  /**
   * `added` or `replaced` or `unchanged` for a skill's files; `synced` for a skill that was
   * already linked to the same source and was fetched again; `linked` for one re-linked to its
   * source; `differs` for one left alone because it differs and replacement was not asked for;
   * `skipped` for an entry that is no skill, with why; `failed` for one whose restore threw.
   */
  result: z.enum(['added', 'replaced', 'unchanged', 'differs', 'synced', 'linked', 'skipped', 'failed']),
  /** Why, when the result is not simply what it is: a refusal, a fetch error. */
  detail: z.string().optional(),
});
/** One skill's restore outcome. */
export type BackupSkillOutcome = z.infer<typeof backupSkillOutcomeSchema>;

/** What one workspace's restore came to. */
export const backupWorkspaceOutcomeSchema = z.object({
  /** The workspace's slug. */
  slug: z.string(),
  /** `created`, `updated`, `unchanged`, or `failed` when the restore threw. */
  result: z.enum(['created', 'updated', 'unchanged', 'failed']),
  /** Why, when the result is not simply what it is. */
  detail: z.string().optional(),
});
/** One workspace's restore outcome. */
export type BackupWorkspaceOutcome = z.infer<typeof backupWorkspaceOutcomeSchema>;

/** What the settings' restore came to: `applied`, `skipped` (it carried nothing to change), or `failed`. */
export const backupSettingsOutcomeSchema = z.object({
  result: z.enum(['applied', 'skipped', 'failed']),
  /** Why, when it did not apply. */
  detail: z.string().optional(),
});
/** The settings' restore outcome. */
export type BackupSettingsOutcome = z.infer<typeof backupSettingsOutcomeSchema>;

/**
 * What a restore did, per skill and — when the zip carried them — per workspace and the settings.
 * The CLI prints it, the UI renders it.
 */
export const backupReportSchema = z.object({
  /** The zip's manifest, as read. */
  manifest: backupManifestSchema,
  /** Every skill in the zip, in the order it was restored. */
  skills: z.array(backupSkillOutcomeSchema),
  /** Every workspace in the zip; absent when the zip carried none. */
  workspaces: z.array(backupWorkspaceOutcomeSchema).optional(),
  /** The settings' outcome; absent when the zip carried none. */
  settings: backupSettingsOutcomeSchema.optional(),
});
/** A restore's report. */
export type BackupReport = z.infer<typeof backupReportSchema>;
