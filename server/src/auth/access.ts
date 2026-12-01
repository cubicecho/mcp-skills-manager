// Who may reach the server without signing in, and which browsers may talk to it.
import { isIP } from 'node:net';
import { HttpStatus } from '@mcp-skills/shared';
import type { Request, RequestHandler } from 'express';
import { sendError } from '../core/errors.ts';

/** Who gets in without a credential. */
export const Access = {
  /** Nobody. */
  Guarded: 'guarded',
  /** Anyone on the network (SECURE_LOCAL_NET): the web app signs them in as the local admin, and /mcp is open. */
  TrustedNetwork: 'trusted-network',
  /** The same, for a server that only this computer reaches. */
  Loopback: 'loopback',
} as const;
/** One of {@link Access}. */
export type Access = (typeof Access)[keyof typeof Access];

/** Suffixes that name a machine on a private network. */
const PRIVATE_SUFFIXES: readonly string[] = ['.local', '.lan', '.home', '.internal', '.home.arpa', '.localhost'];
/** Every address that means this computer, but 127.0.0.0/8. */
const LOOPBACK_NAMES: readonly string[] = ['localhost', '::1'];
/** The addresses that mean this computer. */
const LOOPBACK_IPV4 = /^127\.\d+\.\d+\.\d+$/;
/** What a proxy adds. */
const PROXY_HEADERS: readonly string[] = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'];

/**
 * Reads the hostname of a `Host` header.
 *
 * @param host - The header.
 * @returns The hostname, with no brackets, or null when the header is none.
 */
function hostnameOf(host: string | undefined): string | null {
  const url = `http://${host}`;
  if (!host || URL.canParse(url) === false) {
    return null;
  }
  const { hostname, host: normalized } = new URL(url);
  // A user, a path or the like in the header is no host.
  const isHost = normalized === host.toLowerCase().replace(/:80$/, '');
  return isHost ? hostname.replace(/^\[|\]$/g, '') : null;
}

/**
 * Tells whether a hostname means this computer.
 *
 * @param hostname - The hostname, with no brackets.
 * @returns True for localhost, 127.0.0.0/8 and ::1.
 */
export function isLoopback(hostname: string): boolean {
  return LOOPBACK_NAMES.includes(hostname) || LOOPBACK_IPV4.test(hostname);
}

/**
 * Tells whether a hostname cannot be one a page on the internet was served from: an address, or a name only a private
 * network resolves. A page that has its own name point here (DNS rebinding) still sends its own name.
 *
 * @param hostname - The hostname, with no brackets.
 * @returns True when it cannot.
 */
export function isPrivateName(hostname: string): boolean {
  const isAddress = isIP(hostname) !== 0;
  const isSingleLabel = hostname.includes('.') === false;
  return isAddress || isSingleLabel || PRIVATE_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

/** Which requests {@link createOriginGuard} lets through. */
export interface OriginOptions {
  access: Access;
  /** Where people reach the server: an origin. */
  appUrl: string;
}

/**
 * Says why a request is not one for this server.
 *
 * @param req - The request.
 * @param options - Who the server is for.
 * @returns The reason, or null when it may go on.
 */
function refusal(req: Request, { access, appUrl }: OriginOptions): string | null {
  const { host, origin } = req.headers;
  const hostname = hostnameOf(host);
  const isLocal = hostname !== null && isLoopback(hostname);
  const isOurName = hostname !== null && (isPrivateName(hostname) || new URL(appUrl).hostname === hostname);
  // Where nobody signs in, the name a request came to is all that tells our page from a rebound one.
  if (access === Access.Loopback && isLocal === false) {
    return 'This server only answers on localhost.';
  }
  if (access === Access.Loopback && PROXY_HEADERS.some((name) => req.headers[name] !== undefined)) {
    return 'This server does not answer through a proxy. Deploy it with sign-in instead.';
  }
  if (access === Access.TrustedNetwork && isOurName === false) {
    return 'This server does not know that host name. Set APP_URL to the address you open it at.';
  }
  if (origin === undefined || origin === appUrl) {
    return null;
  }
  const isSameHost = URL.canParse(origin) && new URL(origin).host === host?.toLowerCase();
  const isOurs = isSameHost && isOurName;
  return isOurs
    ? null
    : 'This server does not answer pages from that origin. Set APP_URL to the address you open it at.';
}

/**
 * Builds the guard that refuses a request a web page of another site makes, or makes by having its own name point here.
 *
 * @param options - Who the server is for.
 * @returns A handler that answers those with 403.
 *
 * @remarks
 * A browser says in `Origin` which page a request is from, and a page cannot change that. MCP clients send none.
 */
export function createOriginGuard(options: OriginOptions): RequestHandler {
  return (req, res, next) => {
    const reason = refusal(req, options);
    if (reason !== null) {
      sendError(res, HttpStatus.Forbidden, reason);
      return;
    }
    next();
  };
}
