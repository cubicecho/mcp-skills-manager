import type { Actions } from '../api/actions.ts';
import type { ConfigStore } from '../config/store.ts';
import type { DB } from '../db/database.ts';

/** What a resolver works with. Every caller is the operator: /graphql is behind the bearer token. */
export interface Context {
  db: DB;
  store: ConfigStore;
  /** What the operator may do, with the checks the REST API makes. */
  actions: Actions;
  /** The port the server listens on. */
  port: number;
  /** When it started, in ms since the epoch. */
  startedAt: number;
}
