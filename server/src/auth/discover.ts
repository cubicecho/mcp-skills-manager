// `server/discover` (the modern MCP revision) asks an endpoint which protocol versions it speaks, its capabilities and its
// name, before a client has any credential to send. It says no more than the public Server Card does.
import { isKeylessDiscover } from '@cubicecho/mcp-host';
import type { Request, RequestHandler } from 'express';
import { API_KEY_HEADER } from './caller.ts';

/** The requests let through without a credential, so the MCP router answers them as no one's. */
const KEYLESS = new WeakSet<Request>();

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
      KEYLESS.add(req);
      next();
      return;
    }
    await guard(req, res, next);
  };
}

/**
 * Tells whether a request passed {@link letDiscoverThrough} as a key-less `server/discover`.
 *
 * @param req - The request.
 * @returns True when no guard saw it: it is a modern `server/discover`, and nothing more may be answered.
 */
export function isKeyless(req: Request): boolean {
  return KEYLESS.has(req);
}
