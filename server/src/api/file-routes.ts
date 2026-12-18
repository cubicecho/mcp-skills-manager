// What moves files over plain HTTP, which carries bytes better than GraphQL. Everything else is at /graphql.
import type { Skill, UploadedSkill } from '@mcp-skills/shared';
import { HttpStatus } from '@mcp-skills/shared';
import express, { type Request, Router } from 'express';
import { z } from 'zod';
import type { ConfigStore } from '../config/store.ts';
import { HTTP_DEFAULTS } from '../core/defaults.ts';
import { HttpError } from '../core/errors.ts';
import type { Actions } from './actions.ts';

/** Where the routes are. */
export const FILE_ROUTES_PATH = '/api/skills';

/**
 * Shapes the answer to an upload.
 *
 * @param skill - The skill the files went to.
 * @returns Which one it is, and the version they made.
 */
function toUploaded({ id, name, version }: Skill): UploadedSkill {
  return { id, name, version };
}

/**
 * Says which skill a request under `/:id` means.
 *
 * @param req - The request.
 * @returns It, by id: a later skill of the same name is never meant. Throws 400 for what is no id.
 */
function skillRef(req: Request): { id: string } {
  const { success, data } = z.uuid().safeParse(req.params.id);
  if (success === false) {
    throw new HttpError(
      HttpStatus.BadRequest,
      `"${req.params.id}" is not the id of a skill`,
      'a skill is addressed by its id: POST /graphql answers it to { skills { id name } }',
    );
  }
  return { id: data };
}

/**
 * Reads the `path` query parameter of a request for a file.
 *
 * @param req - The request.
 * @returns The path, relative to the skill root. Throws 400 when there is none.
 */
function requirePathQuery(req: Request): string {
  const relPath = req.query.path;
  const isUsable = typeof relPath === 'string' && relPath !== '';
  if (isUsable === false) {
    throw new HttpError(HttpStatus.BadRequest, 'A "path" query parameter is required');
  }
  return relPath;
}

/**
 * Builds the routes that upload and download skills and their files. Mount them behind auth.
 *
 * @param store - The store they read.
 * @param actions - What they write through.
 * @returns The router, which parses its own bodies; errors thrown by its handlers reach the error middleware.
 */
export function createFileRoutes(store: ConfigStore, actions: Actions): Router {
  const router = Router();
  router.use(express.json({ limit: HTTP_DEFAULTS.bodyLimit }));

  // Create a skill from an uploaded .md, folder or .zip, or replace one. The client sends all three as files.
  router.post('/import', async (req, res) => {
    res.status(HttpStatus.Created).json(toUploaded(await actions.importSkill(req.body)));
  });

  // Add or overwrite a supporting file.
  router.put('/:id/files', async (req, res) => {
    res.json(toUploaded(await actions.writeFile(skillRef(req), req.body)));
  });

  router.get('/:id/files/content', async (req, res) => {
    const ref = skillRef(req);
    store.requireSkill(ref);
    res.json(await store.readSupportingFile(ref, requirePathQuery(req)));
  });

  router.get('/:id/export', async (req, res) => {
    const ref = skillRef(req);
    const { name } = store.requireSkill(ref);
    const zip = await store.exportSkillZip(ref);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.zip"`);
    res.send(zip);
  });

  return router;
}
