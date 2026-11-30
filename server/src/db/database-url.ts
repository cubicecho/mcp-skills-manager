import { EnvVar } from '../core/defaults.ts';

/** The URL schemes Postgres is reached by. */
const POSTGRES_SCHEME = /^postgres(ql)?:\/\//;

/**
 * Reads where the deployed server's database is.
 *
 * @param [env] - The environment.
 * @returns `DATABASE_URL`.
 * @throws Error saying what to set, when it is unset or no Postgres URL. There is no fallback: a server that has lost
 * the variable must stop, not start on an empty database.
 */
export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env[EnvVar.DatabaseUrl]?.trim() ?? '';
  const isPostgres = POSTGRES_SCHEME.test(url) && URL.canParse(url);
  if (isPostgres === false) {
    throw new Error(
      `[db] ${EnvVar.DatabaseUrl} must be a postgres:// URL, for example ` +
        'postgres://mcp_skills:password@postgres:5432/mcp_skills. Settings, workspaces and usage now live in Postgres ' +
        '18 or later; those in DATA_DIR are imported on the first start. ' +
        'To run without Postgres on your own machine, use the mcp-skills command instead.',
    );
  }
  return url;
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
