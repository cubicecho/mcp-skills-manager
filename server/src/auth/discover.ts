// `server/discover` (the modern MCP revision) asks an endpoint which protocol versions it speaks, its capabilities and its
// name, before a client has any credential to send. It says no more than the public Server Card does.
import { isKeylessDiscover } from '@cubicecho/mcp-host';
import type { RequestHandler } from 'express';
import { API_KEY_HEADER } from './caller.ts';

/**
 * Lets a single modern `server/discover` POST that carries no credential through, and hands any other request to
 * the usual guard: a 2025-era request, a batch, a GET and every other method still need a key, and one that sends a
 * credential is held to it.
 *
 * @param guard - The usual guard.
 * @returns A guard that never asks that one request for a credential. It reads `req.body`, so it runs after
 * `express.json`.
 */
export function letDiscoverThrough(guard: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    const hasCredential = req.headers.authorization !== undefined || req.headers[API_KEY_HEADER] !== undefined;
    const isDiscover = hasCredential === false && (await isKeylessDiscover(req));
    if (isDiscover) {
      next();
      return;
    }
    await guard(req, res, next);
  };
}
