import express, { Router } from 'express';
import { z } from 'zod';
import type { ConfigStore } from '../config/store.ts';
import { HTTP_DEFAULTS } from '../core/defaults.ts';
import { packBundle, storeVault, unpackBundle } from './vault.ts';

/** Where the export and import commands reach a server the bin started, with the bridge token. */
export const LOCAL_TRANSFER_PATH = '/local/skills';
/** Where they reach a deployed server, with a key of their own. */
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
  router.use(express.json({ limit: HTTP_DEFAULTS.localBodyLimit }));

  router.get('/', async (_req, res) => {
    res.json(await vault.list());
  });

  router.get('/:id', async (req, res) => {
    res.json(packBundle(await vault.read(z.uuid().parse(req.params.id))));
  });

  // The skill is named by what is sent, as a folder of skills names them: here it may not exist yet.
  router.post('/', async (req, res) => {
    res.json({ result: await vault.load(unpackBundle(req.body), req.query.replace === 'true') });
  });

  return router;
}
