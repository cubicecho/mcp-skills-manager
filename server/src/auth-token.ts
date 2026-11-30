// Showing the generated bearer token to whoever runs the server. It is never logged.
import { HttpStatus, type SettingsFile } from '@mcp-skills/shared';
import { z } from 'zod';
import { resolveAuth } from './auth.ts';
import { readSettings } from './config/records.ts';
import { EnvVar, TOKEN_REQUEST_TIMEOUT_MS } from './core/defaults.ts';
import type { DB } from './db/database.ts';

/** Where a server the bin started answers with its {@link TokenReport}, to the bridge token only. */
export const LOCAL_TOKEN_PATH = '/local/token';

const tokenReportSchema = z.object({
  /** The generated token; null when there is none to show. */
  token: z.string().nullable(),
  /** Why there is none. */
  reason: z.string().optional(),
});

/** The generated token, or why there is none to show. */
export type TokenReport = z.infer<typeof tokenReportSchema>;

/**
 * Says which token clients send, unless whoever runs the server set it and so has it.
 *
 * @param settings - The settings in force.
 * @param [env] - The environment the server runs in.
 * @returns The generated token, or why there is none to show.
 */
export function reportToken(
  settings: Pick<SettingsFile, 'authEnabled' | 'authToken'>,
  env: NodeJS.ProcessEnv = process.env,
): TokenReport {
  const { enabled, token, tokenSource } = resolveAuth(settings, env);
  if (enabled === false) {
    return { token: null, reason: 'Auth is off: clients send no token.' };
  }
  if (tokenSource === 'env') {
    return { token: null, reason: `The token is the one set in ${EnvVar.Token}.` };
  }
  if (token === null) {
    return { token: null, reason: 'No token yet: the server generates one the first time it starts.' };
  }
  return { token };
}

/**
 * Reads the report from a database.
 *
 * @param db - The migrated database.
 * @returns The report.
 */
export async function readTokenReport(db: DB): Promise<TokenReport> {
  return reportToken((await readSettings(db)) ?? { authEnabled: true, authToken: null });
}

/**
 * Asks a server the bin started for its report.
 *
 * @param server - Its URL and bridge token, from the daemon's state file.
 * @returns The report, or null when nothing answers there. Throws when the answer is no report.
 */
export async function requestToken(server: { url: string; token: string }): Promise<TokenReport | null> {
  let response: Response;
  try {
    response = await fetch(`${server.url}${LOCAL_TOKEN_PATH}`, {
      headers: { Authorization: `Bearer ${server.token}` },
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (response.status !== HttpStatus.Ok) {
    throw new Error(`The server at ${server.url} answered ${response.status}. Is it an older version? Restart it.`);
  }
  return tokenReportSchema.parse(await response.json());
}

/**
 * Prints a report: the token alone on stdout, so it can be piped, and anything else on stderr.
 *
 * @param report - The report.
 * @param output - Where to write.
 * @returns The exit code: 0 with a token, 1 with none.
 */
export function printToken(report: TokenReport, output: Pick<Console, 'log' | 'error'>): number {
  if (report.token === null) {
    output.error(report.reason ?? 'There is no token to show.');
    return 1;
  }
  output.log(report.token);
  return 0;
}
