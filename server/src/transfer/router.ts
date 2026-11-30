import { HttpStatus } from '@mcp-skills/shared';
import express, { Router } from 'express';
import type { ConfigStore } from '../config/store.ts';
import { LOCAL_BODY_LIMIT } from '../core/defaults.ts';
import { HttpError } from '../errors.ts';
import { packBundle, storeVault, unpackBundle } from './vault.ts';

/** Where the export and import commands reach a server the bin started, with the bridge token. */
export const LOCAL_TRANSFER_PATH = '/local/skills';
/** Where they reach a deployed server, with its own token. */
export const API_TRANSFER_PATH = '/api/transfer';

/**
 * Builds the routes the export and import commands use. Mount them behind auth: they read and write every skill.
 *
 * @param store - The store.
 * @returns The router, which parses its own, larger, bodies.
 */
export function createTransferRouter(store: ConfigStore): Router {
  const vault = storeVault(store);
  const router = Router();
  router.use(express.json({ limit: LOCAL_BODY_LIMIT }));

  router.get('/', async (_req, res) => {
    res.json(await vault.names());
  });

  router.get('/:name', async (req, res) => {
    res.json(packBundle(await vault.read(req.params.name)));
  });

  router.put('/:name', async (req, res) => {
    const bundle = unpackBundle(req.body);
    if (bundle.name !== req.params.name) {
      throw new HttpError(HttpStatus.BadRequest, `The body is skill "${bundle.name}"`);
    }
    res.json({ result: await vault.load(bundle, req.query.replace === 'true') });
  });

  return router;
}
