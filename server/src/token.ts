// Shows the deployed server's generated token: `docker compose exec mcp-skills-manager node server/dist/token.js`.
import { printToken, readTokenReport } from './auth-token.ts';
import { databaseUrl } from './db/database-url.ts';
import { openPostgres } from './db/postgres.ts';
import { errorMessage } from './errors.ts';

/** The NODE_ENV of a production run. */
const PRODUCTION = 'production';

const database = openPostgres(databaseUrl(), { isProduction: process.env.NODE_ENV === PRODUCTION });
try {
  process.exitCode = printToken(await readTokenReport(database.db), console);
} catch (error) {
  console.error(`Could not read the token from ${database.location}: ${errorMessage(error)}`);
  process.exitCode = 1;
} finally {
  await database.close();
}
