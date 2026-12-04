// `server/discover` (MCP 2026-07-28) asks an endpoint which protocol versions it speaks, its capabilities and its
// name, before a client has any credential to send. It says no more than the public Server Card does.
import type { RequestHandler } from 'express';

/** The JSON-RPC method of the 2026-07-28 discovery request. */
export const DISCOVER_METHOD = 'server/discover';

/**
 * Tells whether a parsed body is a single `server/discover` request.
 *
 * @param body - The request's body, as `express.json` parsed it.
 * @returns True for one JSON-RPC message whose method is `server/discover`; false for a batch or anything else.
 */
export function isDiscoverRequest(body: unknown): boolean {
  const isMessage = typeof body === 'object' && body !== null && Array.isArray(body) === false;
  return isMessage && 'method' in body && body.method === DISCOVER_METHOD;
}

/**
 * Lets a `server/discover` request through, and hands any other request to the usual guard.
 *
 * @param guard - The usual guard.
 * @returns A guard that never asks a discovery request for a credential.
 */
export function letDiscoverThrough(guard: RequestHandler): RequestHandler {
  return (req, res, next) => (isDiscoverRequest(req.body) ? next() : guard(req, res, next));
}
