import { EnvVar } from '../core/defaults.ts';

/** The URL schemes Postgres is reached by. */
const POSTGRES_SCHEME = /^postgres(ql)?:\/\//;
/** The value that runs the server on an embedded PGlite database under `DATA_DIR`. */
const LOCAL = 'local';

/** What `DATABASE_URL` names: a Postgres to reach, or an embedded database to open. */
export type DatabaseTarget =
  | { kind: 'postgres'; url: string }
  | {
      kind: 'pglite';
    };

/**
 * Reads where the deployed server's database is.
 *
 * @param [env] - The environment.
 * @returns The target: a `postgres://` URL, or `local` for the embedded PGlite under `DATA_DIR`.
 * @throws Error saying what to set, when it is unset or neither. There is no fallback: a server that has lost
 * the variable must stop, not start on an empty database.
 */
export function databaseTarget(env: NodeJS.ProcessEnv = process.env): DatabaseTarget {
  const url = env[EnvVar.DatabaseUrl]?.trim() ?? '';
  if (url.toLowerCase() === LOCAL) {
    return { kind: 'pglite' };
  }
  if (POSTGRES_SCHEME.test(url) && URL.canParse(url)) {
    return { kind: 'postgres', url };
  }
  throw new Error(
    `[db] ${EnvVar.DatabaseUrl} must be a postgres:// URL, for example ` +
      'postgres://mcp_skills:password@postgres:5432/mcp_skills, or `local` to run the embedded PGlite database ' +
      `under ${EnvVar.DataDir}. Settings, workspaces and usage live in the database either way.`,
  );
}

/**
 * Reads how long boot waits for Postgres.
 *
 * @param fallback - Used when `DB_CONNECT_TIMEOUT_MS` is unset or no positive number.
 * @param [env] - The environment.
 * @returns The wait, in ms.
 */
export function connectTimeoutMs(fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number(env[EnvVar.DbConnectTimeoutMs]?.trim() || Number.NaN);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
