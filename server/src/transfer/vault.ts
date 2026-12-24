// Where the export and import commands read and write skills: a running server, or the store itself.
import { HttpStatus, importedSkillNameSchema, skillFormatSchema } from '@mcp-skills/shared';
import { z } from 'zod';
import type { SkillBundle } from '../config/skill-dir.ts';
import type { ConfigStore, LoadResult } from '../config/store.ts';
import { TRANSFER_DEFAULTS, type TransferSettings } from '../core/defaults.ts';

/** A bundle as JSON, its files base64. An older server or command may still name it with dots. */
export const bundleSchema = z.object({
  name: importedSkillNameSchema,
  format: skillFormatSchema,
  document: z.string(),
  files: z.array(z.object({ path: z.string(), content: z.string(), executable: z.boolean().optional() })),
  folders: z.array(z.string()),
});

const listSchema = z.array(z.object({ id: z.uuid(), name: importedSkillNameSchema }));
const loadResultSchema = z.object({ result: z.enum(['added', 'replaced', 'unchanged', 'differs']) });
const errorSchema = z.object({ error: z.string() });

/** Skills to export, or to import into. */
export interface SkillVault {
  /** Lists every skill. */
  list: () => Promise<{ id: string; name: string }[]>;
  /** Reads one as files. */
  read: (id: string) => Promise<SkillBundle>;
  /** Loads one by the name it has in the bundle, replacing one that differs only when told to. */
  load: (bundle: SkillBundle, isReplacing: boolean) => Promise<LoadResult>;
}

/**
 * Writes a bundle as JSON.
 *
 * @param bundle - The bundle.
 * @returns What {@link bundleSchema} reads.
 */
export function packBundle(bundle: SkillBundle): z.infer<typeof bundleSchema> {
  return { ...bundle, files: bundle.files.map((file) => ({ ...file, content: file.content.toString('base64') })) };
}

/**
 * Reads a bundle from JSON.
 *
 * @param value - What {@link packBundle} wrote.
 * @returns The bundle. Throws a ZodError when it is none.
 */
export function unpackBundle(value: unknown): SkillBundle {
  const packed = bundleSchema.parse(value);
  return { ...packed, files: packed.files.map((file) => ({ ...file, content: Buffer.from(file.content, 'base64') })) };
}

/**
 * Uses a store directly.
 *
 * @param store - The store, initialised.
 * @returns The vault.
 */
export function storeVault(store: ConfigStore): SkillVault {
  return {
    list: async () => store.getSkills().map(({ id, name }) => ({ id, name })),
    read: (id) => store.readBundle({ id }),
    load: (bundle, isReplacing) => store.loadBundle(bundle, isReplacing),
  };
}

/** Nothing answers where a server should be. */
export class ServerUnreachableError extends Error {}

/**
 * Makes one call to a running server within the commands' time limit, reading its body included.
 *
 * @typeParam T - What the call comes to.
 * @param url - Where the server is, for the error.
 * @param run - The call, which hands the signal to `fetch`.
 * @param [overrides] - The time limit, where a test needs a short one.
 * @returns What the call came to.
 * @throws {@link ServerUnreachableError} When nothing answers, or the call runs past the limit.
 */
export async function callWithinLimit<T>(
  url: string,
  run: (signal: AbortSignal) => Promise<T>,
  overrides: Partial<TransferSettings> = {},
): Promise<T> {
  const { requestTimeoutMs } = { ...TRANSFER_DEFAULTS, ...overrides };
  const signal = AbortSignal.timeout(requestTimeoutMs);
  try {
    return await run(signal);
  } catch (cause) {
    if (signal.aborted) {
      throw new ServerUnreachableError(`No server answered at ${url} within ${requestTimeoutMs} ms`, { cause });
    }
    throw cause;
  }
}

/**
 * Uses a running server.
 *
 * @param url - Where its transfer routes are.
 * @param token - Its bearer token; null when it wants none.
 * @param [overrides] - The time limit on each call, where a test needs a short one.
 * @returns The vault. Its calls throw {@link ServerUnreachableError} when nothing answers in time.
 */
export function httpVault(url: string, token: string | null, overrides: Partial<TransferSettings> = {}): SkillVault {
  /** Makes one call and parses what it answers. */
  const call = <T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> =>
    callWithinLimit(
      url,
      async (signal) => {
        let response: Response;
        try {
          const auth: Record<string, string> = token === null ? {} : { Authorization: `Bearer ${token}` };
          const headers = { 'Content-Type': 'application/json', ...auth };
          response = await fetch(`${url}${path}`, { ...init, headers, signal });
        } catch (cause) {
          throw new ServerUnreachableError(`No server answers at ${url}`, { cause });
        }
        const body: unknown = await response.json().catch(() => null);
        if (response.status !== HttpStatus.Ok) {
          const reason = errorSchema.safeParse(body).data?.error ?? `status ${response.status}`;
          throw new Error(`The server at ${url} answered: ${reason}`);
        }
        return schema.parse(body);
      },
      overrides,
    );
  return {
    list: () => call('/', listSchema),
    read: async (id) => unpackBundle(await call(`/${id}`, bundleSchema)),
    load: async (bundle, isReplacing) => {
      const path = `/?replace=${isReplacing}`;
      const init = { method: 'POST', body: JSON.stringify(packBundle(bundle)) };
      return (await call(path, loadResultSchema, init)).result;
    },
  };
}

/**
 * Tells whether a server answers.
 *
 * @param vault - The vault of a server that may have stopped.
 * @returns False when nothing answers. Throws when what answers refuses.
 */
export async function isReachable(vault: SkillVault): Promise<boolean> {
  try {
    await vault.list();
    return true;
  } catch (error) {
    if (error instanceof ServerUnreachableError) {
      return false;
    }
    throw error;
  }
}
