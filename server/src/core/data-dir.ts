import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { EnvVar } from './defaults.ts';

/** The folder the bin keeps its data in, under the user's data home. */
const APP_FOLDER = 'mcp-skills-manager';
/** Where the bin kept its data before: the folder it was started in. */
const OLD_DEFAULT = 'data';
/** What an older version's data dir holds. */
const OLD_CONTENTS = ['skills', 'config'];

/** The bin's data dir. */
export interface DataDir {
  /** Absolute path. */
  path: string;
  /** Something to tell the user on stderr; undefined when there is nothing. */
  warning?: string;
}

/**
 * Picks the bin's data dir.
 *
 * @param flag - `--data-dir`, when given.
 * @param [env] - The environment, for `DATA_DIR` and `XDG_DATA_HOME`.
 * @param [cwd] - The folder the bin was started in.
 * @returns `--data-dir`, else `DATA_DIR`, else one per user under `$XDG_DATA_HOME` (else `~/.local/share`), so every
 * agent on the machine shares it wherever it was started. With the last, a `./data` from when that was the default is
 * warned of, since it is not read.
 */
export function resolveDataDir(
  flag: unknown,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): DataDir {
  const named = typeof flag === 'string' ? flag : env[EnvVar.DataDir];
  if (named !== undefined) {
    return { path: path.resolve(cwd, named) };
  }
  const home = env[EnvVar.XdgDataHome] || path.join(homedir(), '.local', 'share');
  const dataDir = path.join(home, APP_FOLDER);
  const old = path.join(cwd, OLD_DEFAULT);
  const isOldInUse = old !== dataDir && OLD_CONTENTS.every((name) => existsSync(path.join(old, name)));
  if (isOldInUse === false) {
    return { path: dataDir };
  }
  return {
    path: dataDir,
    warning:
      `mcp-skills: the default data dir is now ${dataDir}, and ${old} is not read. ` +
      `To keep using it, pass --data-dir ${old} (or set DATA_DIR). ` +
      `To bring only its skills over: mcp-skills import ${path.join(old, 'skills')}`,
  };
}
