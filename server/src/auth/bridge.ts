// The local daemon's own credential, which its stdio bridges read from an owner-only state file. It is made anew at each
// start, opens only /mcp and the bin's own routes, and is nothing a user sees.
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@mcp-skills/shared';
import type { RequestHandler } from 'express';
import { sendError } from '../core/errors.ts';

/** The credential in an `Authorization` header. */
const BEARER = /^Bearer\s+(.+)$/i;

/**
 * Compares two credentials in constant time, without leaking their length: it compares their sha256 digests.
 *
 * @param a - One.
 * @param b - The other.
 * @returns True when they are the same string.
 */
function isSame(a: string, b: string): boolean {
  const digestOf = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digestOf(a), digestOf(b));
}

/**
 * Tells whether a request is a bridge's.
 *
 * @param authorization - Its `Authorization` header.
 * @param bridgeToken - The daemon's credential.
 * @returns True when it carries it.
 */
function isBridge(authorization: string | undefined, bridgeToken: string): boolean {
  const provided = authorization?.match(BEARER)?.[1];
  return provided !== undefined && isSame(provided, bridgeToken);
}

/**
 * Lets a bridge through, and hands any other request to the usual guard.
 *
 * @param bridgeToken - The daemon's credential; undefined when not running as one.
 * @param guard - The usual guard.
 * @returns The guard itself when there is no bridge.
 */
export function acceptBridge(bridgeToken: string | undefined, guard: RequestHandler): RequestHandler {
  if (bridgeToken === undefined) {
    return guard;
  }
  return (req, res, next) => (isBridge(req.headers.authorization, bridgeToken) ? next() : guard(req, res, next));
}

/**
 * Builds the guard of the bin's own routes.
 *
 * @param bridgeToken - The daemon's credential.
 * @returns A handler that answers 401 to anything but a bridge.
 */
export function requireBridge(bridgeToken: string): RequestHandler {
  return acceptBridge(bridgeToken, (_req, res) => sendError(res, HttpStatus.Unauthorized, 'Unauthorized'));
}
