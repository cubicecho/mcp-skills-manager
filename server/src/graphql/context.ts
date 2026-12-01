import type { ThrottleContext } from '@cubicecho/server-kit/auth';
import type { Actions } from '../api/actions.ts';
import type { Access } from '../auth/access.ts';
import type { Auth } from '../auth/better-auth.ts';
import type { Identity } from '../auth/caller.ts';
import type { CredentialWatch } from '../auth/credential-watch.ts';
import type { ConfigStore } from '../config/store.ts';
import type { DB } from '../db/database.ts';

/** What every request is served with. */
export interface ServerContext {
  db: DB;
  store: ConfigStore;
  /** What whoever runs the server may do, checked as the routes for files check it. */
  actions: Actions;
  auth: Auth;
  /** Who gets in without a credential. */
  access: Access;
  /** Where people reach the server. */
  appUrl: string;
  /** Ends streams whose credential no longer holds. */
  watch: CredentialWatch;
  /** Counts sign-in attempts. */
  limiter: ThrottleContext['limiter'];
  /** The port the server listens on. */
  port: number;
  /** When it started, in ms since the epoch. */
  startedAt: number;
}

/** What a resolver works with. */
export interface Context extends ServerContext {
  /** Who the request is from; null when it carries no live credential. */
  identity: Identity | null;
  /** The client's address, which counts its attempts. Never an identity. */
  ip: string;
  headers: Headers;
}
