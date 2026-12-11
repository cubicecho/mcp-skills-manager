// The export and import commands, over whichever vault holds the skills.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { BackupScope } from '@mcp-skills/shared';
import { backupScopeSchema } from '@mcp-skills/shared';
import { readSkillsFolder, writeBundle } from '../config/skill-dir.ts';
import { errorMessage } from '../core/errors.ts';
import type { SkillVault } from './vault.ts';

/** The commands, as typed after the bin's name. */
export const TransferCommand = { Export: 'export', Import: 'import' } as const;
/** One of {@link TransferCommand}. */
export type TransferCommand = (typeof TransferCommand)[keyof typeof TransferCommand];

/** What a transfer command was asked to do. */
export interface TransferRequest {
  command: TransferCommand;
  /** The folder of skills, absolute; absent in zip mode, where the archive is named by `zip`. */
  dir: string | undefined;
  /** Whether what differs is replaced. */
  isReplacing: boolean;
  /** `--data-dir`, for the bin. */
  dataDir: string | undefined;
  /** The .zip to write or read, absolute; set, the command works on the whole server, not a folder. */
  zip: string | undefined;
  /** What a zip export carries; `all` when not named. Zip imports take it from the archive. */
  scope: BackupScope | undefined;
}

/**
 * Tells whether a word is a transfer command.
 *
 * @param word - The first argument.
 * @returns True when it is.
 */
export function isTransferCommand(word: string | undefined): word is TransferCommand {
  return word === TransferCommand.Export || word === TransferCommand.Import;
}

/**
 * The usage of one command, as its two shapes.
 *
 * @param command - The command.
 * @returns The usage line.
 */
function usage(command: TransferCommand): string {
  const zip =
    command === TransferCommand.Export ? ' --zip <file> [--scope skills|with-workspaces|all]' : ' --zip <file>';
  return `Usage: ${command} <dir> [--replace] |${zip}`;
}

/**
 * Reads a transfer command's arguments.
 *
 * @param command - The command.
 * @param args - The arguments after it.
 * @returns The request.
 * @throws Error saying how it is used, when neither a folder nor `--zip` is named, or both are.
 */
export function parseTransfer(command: TransferCommand, args: string[]): TransferRequest {
  const { values, positionals } = parseArgs({
    args,
    options: {
      replace: { type: 'boolean' },
      'data-dir': { type: 'string', short: 'd' },
      zip: { type: 'string', short: 'z' },
      scope: { type: 'string' },
    },
    allowPositionals: true,
  });
  const [dir, ...rest] = positionals;
  if (rest.length > 0) {
    throw new Error(usage(command));
  }
  const isReplacing = values.replace === true;
  const dataDir = values['data-dir'];
  if (values.zip !== undefined) {
    if (dir !== undefined) {
      throw new Error(`With --zip there is no folder: ${usage(command)}`);
    }
    const asked = values.scope ?? 'all';
    const scope = backupScopeSchema.safeParse(asked);
    if (scope.success === false) {
      throw new Error(`"--scope ${asked}" is no backup scope: skills, with-workspaces or all`);
    }
    if (command === TransferCommand.Import && values.scope !== undefined) {
      throw new Error('An import takes its scope from the archive: --scope is for exports only');
    }
    return { command, dir: undefined, isReplacing, dataDir, zip: path.resolve(values.zip), scope: scope.data };
  }
  if (dir === undefined) {
    throw new Error(usage(command));
  }
  if (values.scope !== undefined) {
    throw new Error('--scope is for --zip exports only');
  }
  return { command, dir: path.resolve(dir), isReplacing, dataDir, zip: undefined, scope: undefined };
}

/**
 * Writes every skill to a folder.
 *
 * @param vault - The skills.
 * @param request - Where to, and whether files that differ are overwritten.
 * @param log - Called with a line per skill left alone, then one that sums up.
 * @returns The exit code: 1 when a skill was left alone because something else is there.
 */
async function exportSkills(
  vault: SkillVault,
  request: TransferRequest & { dir: string },
  log: (line: string) => void,
): Promise<number> {
  const counts = { written: 0, unchanged: 0, differs: 0 };
  for (const { id, name } of await vault.list()) {
    const result = await writeBundle(request.dir, await vault.read(id), request.isReplacing);
    counts[result] += 1;
    if (result === 'differs') {
      const advice = request.isReplacing
        ? 'it is there in the other layout, as a file or a folder: move that away'
        : 'what is there differs (--replace overwrites it)';
      log(`${name}: not written, ${advice}`);
    }
  }
  log(`${counts.written} written, ${counts.unchanged} unchanged, ${counts.differs} not written, in ${request.dir}`);
  return counts.differs > 0 ? 1 : 0;
}

/**
 * Loads every skill in a folder.
 *
 * @param vault - Where to load them.
 * @param request - The folder, and whether skills that differ are replaced.
 * @param log - Called with a line per entry left alone, then one that sums up.
 * @returns The exit code: 1 when an entry was left alone.
 */
async function importSkills(
  vault: SkillVault,
  request: TransferRequest & { dir: string },
  log: (line: string) => void,
): Promise<number> {
  if (existsSync(request.dir) === false) {
    throw new Error(`There is no folder ${request.dir}`);
  }
  const folder = await readSkillsFolder(request.dir);
  const counts = { added: 0, replaced: 0, unchanged: 0, differs: 0 };
  let failed = 0;
  for (const { entry, reason } of folder.skipped) {
    log(`${entry}: skipped, ${reason}`);
  }
  for (const { bundle, omitted, mistyped } of folder.found) {
    try {
      const result = await vault.load(bundle, request.isReplacing);
      counts[result] += 1;
      if (result === 'differs') {
        log(`${bundle.name}: not imported, a skill of that name differs (--replace replaces it, keeping its history)`);
      }
      if (result === 'differs') {
        continue;
      }
      for (const key of mistyped) {
        log(`${bundle.name}: without the value of ${JSON.stringify(key)} as it is written`);
      }
      for (const link of omitted) {
        log(`${bundle.name}: without "${link}", a link or special file`);
      }
    } catch (error) {
      failed += 1;
      log(`${bundle.name}: not imported, ${errorMessage(error)}`);
    }
  }
  const { added, replaced, unchanged, differs } = counts;
  log(`${added} added, ${replaced} replaced, ${unchanged} unchanged, ${differs + failed} not imported`);
  return differs + failed > 0 ? 1 : 0;
}

/**
 * Runs a transfer command over a folder.
 *
 * @param vault - The skills.
 * @param request - What to do; a folder transfer needs its folder.
 * @param log - Where to report.
 * @returns The exit code: 1 when a skill was left alone.
 */
export function runTransfer(vault: SkillVault, request: TransferRequest, log: (line: string) => void): Promise<number> {
  const { dir } = request;
  if (dir === undefined) {
    throw new Error(`A folder transfer names a folder: ${usage(request.command)}`);
  }
  const folder: TransferRequest & { dir: string } = { ...request, dir };
  return request.command === TransferCommand.Export
    ? exportSkills(vault, folder, log)
    : importSkills(vault, folder, log);
}
