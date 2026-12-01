// The export and import commands, over whichever vault holds the skills.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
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
  /** The folder of skills, absolute. */
  dir: string;
  /** Whether what differs is replaced. */
  isReplacing: boolean;
  /** `--data-dir`, for the bin. */
  dataDir: string | undefined;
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
 * Reads a transfer command's arguments.
 *
 * @param command - The command.
 * @param args - The arguments after it.
 * @returns The request.
 * @throws Error saying how it is used, when no folder is named.
 */
export function parseTransfer(command: TransferCommand, args: string[]): TransferRequest {
  const { values, positionals } = parseArgs({
    args,
    options: { replace: { type: 'boolean' }, 'data-dir': { type: 'string', short: 'd' } },
    allowPositionals: true,
  });
  const [dir, ...rest] = positionals;
  if (dir === undefined || rest.length > 0) {
    throw new Error(`Usage: ${command} <dir> [--replace]`);
  }
  return { command, dir: path.resolve(dir), isReplacing: values.replace === true, dataDir: values['data-dir'] };
}

/**
 * Writes every skill to a folder.
 *
 * @param vault - The skills.
 * @param request - Where to, and whether files that differ are overwritten.
 * @param log - Called with a line per skill left alone, then one that sums up.
 * @returns The exit code: 1 when a skill was left alone because something else is there.
 */
async function exportSkills(vault: SkillVault, request: TransferRequest, log: (line: string) => void): Promise<number> {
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
async function importSkills(vault: SkillVault, request: TransferRequest, log: (line: string) => void): Promise<number> {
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
 * Runs a transfer command.
 *
 * @param vault - The skills.
 * @param request - What to do.
 * @param log - Where to report.
 * @returns The exit code.
 */
export function runTransfer(vault: SkillVault, request: TransferRequest, log: (line: string) => void): Promise<number> {
  return request.command === TransferCommand.Export
    ? exportSkills(vault, request, log)
    : importSkills(vault, request, log);
}
