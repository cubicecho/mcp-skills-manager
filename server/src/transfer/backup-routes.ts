// The whole-server backup over HTTP: one route to download the archive, one to upload it. Mount them behind auth:
// they read and write every skill, the workspaces and the settings.

import type { BackupScope } from '@mcp-skills/shared';
import { BACKUP_FILES, backupScopeSchema, HttpStatus } from '@mcp-skills/shared';
import express, { Router } from 'express';
import type { ConfigStore } from '../config/store.ts';
import { BACKUP_DEFAULTS } from '../core/defaults.ts';
import { HttpError } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { buildBackupZip, restoreBackupZip } from './backup.ts';

/** Where the deployed server serves the backup. */
export const BACKUP_API_PATH = '/api/backup';
/** Where the bin's own server serves it, with the bridge token. */
export const BACKUP_LOCAL_PATH = '/local/backup';

/**
 * Reads the `scope` query parameter of an export request.
 *
 * @param req - The request.
 * @returns The scope, `all` when none is asked for. Throws 400 for one that is no scope.
 */
function requireScope(req: express.Request): BackupScope {
  const asked = req.query.scope ?? 'all';
  const parsed = backupScopeSchema.safeParse(asked);
  if (parsed.success === false) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `"${String(asked)}" is no backup scope`,
      'a backup carries skills, skills and workspaces, or everything: skills, with-workspaces, all',
    );
  }
  return parsed.data;
}

/**
 * Builds the backup routes. Mount them behind auth.
 *
 * @param store - The store they read and write.
 * @param mayChangeSettings - Whether a request's caller may change the settings; a restore skips them when not.
 * @returns The router, which takes raw zip bodies; errors thrown by its handlers reach the error middleware.
 */
export function createBackupRouter(store: ConfigStore, mayChangeSettings: (req: express.Request) => boolean): Router {
  const router = Router();
  router.use(express.raw({ type: () => true, limit: BACKUP_DEFAULTS.bodyLimit }));

  // The whole archive, for the scope asked.
  router.get('/', async (req, res) => {
    const scope = requireScope(req);
    const now = new Date();
    const zip = await buildBackupZip(store, scope, SERVER_VERSION, now);
    const date = now.toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="mcp-skills-backup-${scope}-${date}.zip"`);
    res.send(zip);
  });

  // A backup to restore, as the request body; skills that differ are replaced only when asked.
  router.post('/', async (req, res) => {
    const zip = req.body;
    if (Buffer.isBuffer(zip) === false || zip.length === 0) {
      throw new HttpError(
        HttpStatus.BadRequest,
        `Send the backup .zip — the one holding ${BACKUP_FILES.manifest} — as the body`,
      );
    }
    const options = { isReplacing: req.query.replace === 'true', mayChangeSettings: mayChangeSettings(req) };
    res.json(await restoreBackupZip(store, zip, options));
  });

  return router;
}
