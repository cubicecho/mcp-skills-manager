import { randomBytes } from 'node:crypto';
import { chmod, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describeWeakSecret } from '../core/config.ts';
import { SIGN_IN_DEFAULTS } from '../core/defaults.ts';

/** The file in the data dir that holds it. */
const SECRET_FILE = 'session-secret';
/** Its mode: only the user who runs the server reads it. */
const OWNER_ONLY = 0o600;
/** How it is written. */
const ENCODING = 'hex';

/**
 * Reads what a local server signs sessions with, making it the first time.
 *
 * @param dataDir - The data dir, which this process has locked.
 * @returns The secret.
 */
export async function localSecret(dataDir: string): Promise<string> {
  const file = path.join(dataDir, SECRET_FILE);
  const stored = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return '';
    }
    throw error;
  });
  const secret = stored.trim();
  const isUsable = describeWeakSecret(secret) === undefined;
  if (isUsable) {
    // Copied or restored with a looser mode, it would be readable.
    await chmod(file, OWNER_ONLY);
    return secret;
  }
  const made = randomBytes(SIGN_IN_DEFAULTS.localSecretBytes).toString(ENCODING);
  const handle = await open(file, 'w', OWNER_ONLY);
  try {
    await handle.chmod(OWNER_ONLY);
    await handle.writeFile(`${made}\n`);
  } finally {
    await handle.close();
  }
  return made;
}
