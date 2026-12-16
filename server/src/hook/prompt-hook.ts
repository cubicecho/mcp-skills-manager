// `mcp-skills hook`: a Claude Code UserPromptSubmit hook that searches a skills endpoint with the prompt and puts what
// it finds in the session's context before the model's first turn, so no tool call stands between a task and its skill.
import { parseArgs } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { errorMessage } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { SEARCH_TOOL_NAME } from '../gateway/meta-tools.ts';

/** What the hook puts in context. */
export const HookMode = {
  /** The best few matches as catalogue lines; the agent loads one itself. */
  Hint: 'hint',
  /** The same, and the best match's whole skill when it clearly outranks the rest. */
  Load: 'load',
} as const;
/** One of the hook's modes. */
export type HookMode = (typeof HookMode)[keyof typeof HookMode];

/** The hook's settings, from its command line. */
export interface HookOptions {
  /** The MCP endpoint to search: `/mcp` or a workspace's `/mcp/w/<slug>`. */
  url: string;
  /** An API key to send, when the endpoint asks for one. */
  key?: string;
  mode: HookMode;
  /** Most matches to list. */
  limit: number;
  /** How long to wait for the server before giving up and adding nothing, in milliseconds. */
  timeoutMs: number;
}

/** What the hook does when its command line leaves a setting out. */
export const HOOK_DEFAULTS = Object.freeze({
  mode: HookMode.Hint,
  limit: 3,
  timeoutMs: 3000,
});

/** What the search answers when nothing matched (`renderSearchHits`). */
const NO_HITS = 'No skills.';

/** Claude Code's name for the hook event this answers. */
const HOOK_EVENT = 'UserPromptSubmit';

/**
 * Reads the hook's command line.
 *
 * @param args - The words after `hook`.
 * @returns Its settings.
 * @throws Error when `--url` is missing or a value is not one the hook takes.
 */
export function parseHookArgs(args: string[]): HookOptions {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      key: { type: 'string' },
      mode: { type: 'string', default: HOOK_DEFAULTS.mode },
      limit: { type: 'string', default: String(HOOK_DEFAULTS.limit) },
      timeout: { type: 'string', default: String(HOOK_DEFAULTS.timeoutMs) },
    },
  });
  if (values.url === undefined) {
    throw new Error('hook needs --url, the MCP endpoint to search');
  }
  const modes: readonly string[] = Object.values(HookMode);
  if (modes.includes(values.mode) === false) {
    throw new Error(`hook --mode is ${modes.join(' or ')}, not "${values.mode}"`);
  }
  const limit = Number(values.limit);
  const timeoutMs = Number(values.timeout);
  if (Number.isInteger(limit) === false || limit < 1 || Number.isFinite(timeoutMs) === false || timeoutMs <= 0) {
    throw new Error('hook --limit takes a whole number from 1, and --timeout a number of milliseconds');
  }
  return {
    url: values.url,
    ...(values.key === undefined ? {} : { key: values.key }),
    mode: values.mode as HookMode,
    limit,
    timeoutMs,
  };
}

/**
 * Words what a search found as context for the session.
 *
 * @param texts - The search result's text blocks: the hit list, then the best match's skill when it was loaded.
 * @param url - The endpoint searched, so the agent knows which server the skills are on.
 * @returns The context to add, or undefined when nothing matched.
 */
export function hookContext(texts: readonly string[], url: string): string | undefined {
  const [list, loaded] = texts;
  if (list === undefined || list.trim() === NO_HITS) {
    return undefined;
  }
  if (loaded === undefined) {
    return [
      `Skills that may cover this request, found by searching the skills server at ${url} with it. If one applies, ` +
        'load it before you start (`load_skill` with its name, or its own tool) and follow it.',
      '',
      list,
    ].join('\n');
  }
  return [
    `The skills server at ${url} was searched with this request. Its best match clearly outranks the rest, so it is ` +
      'loaded below: follow it if it applies. The other matches are listed too; load one only if it fits better.',
    '',
    list,
    '',
    loaded,
  ].join('\n');
}

/**
 * Searches the endpoint with a prompt.
 *
 * @param options - The hook's settings.
 * @param prompt - What the person asked.
 * @returns The search result's text blocks.
 */
async function searchSkills(options: HookOptions, prompt: string): Promise<string[]> {
  const headers: Record<string, string> = options.key === undefined ? {} : { Authorization: `Bearer ${options.key}` };
  const transport = new StreamableHTTPClientTransport(new URL(options.url), { requestInit: { headers } });
  const client = new Client({ name: 'mcp-skills-hook', version: SERVER_VERSION });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: SEARCH_TOOL_NAME,
      arguments: { query: prompt, limit: options.limit, load_best: options.mode === HookMode.Load },
    });
    const blocks = result.content as { type: string; text?: string }[];
    return blocks.flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []));
  } finally {
    await client.close();
  }
}

/**
 * Fails after a while, so a server that does not answer never holds up the prompt.
 *
 * @param ms - How long to wait.
 * @returns A promise that rejects when the time is up, and a function that stops the clock.
 */
function deadline(ms: number): { expired: Promise<never>; stop: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return { expired, stop: () => clearTimeout(timer) };
}

/**
 * Runs the hook on the event Claude Code sends it.
 *
 * @param options - The hook's settings.
 * @param event - The event's JSON, as read from stdin.
 * @returns What to write to stdout: the hook's answer, or nothing when there is nothing to add.
 *
 * @remarks
 * It fails open: a server that is down, slow or refuses adds nothing and lets the prompt through, with the reason on
 * stderr, which Claude Code shows only in verbose mode.
 */
export async function runPromptHook(options: HookOptions, event: string): Promise<string> {
  const prompt = (JSON.parse(event) as { prompt?: unknown }).prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    return '';
  }
  const clock = deadline(options.timeoutMs);
  try {
    const texts = await Promise.race([searchSkills(options, prompt), clock.expired]);
    const context = hookContext(texts, options.url);
    if (context === undefined) {
      return '';
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: HOOK_EVENT, additionalContext: context } });
  } catch (error) {
    console.error(`mcp-skills hook: ${errorMessage(error)}; nothing added`);
    return '';
  } finally {
    clock.stop();
  }
}

/**
 * The `hook` command: reads the event from stdin and answers on stdout.
 *
 * @param args - The words after `hook`.
 * @returns The exit code: 0 whatever the server did, so the prompt always goes through.
 */
export async function hookCommand(args: string[]): Promise<number> {
  const options = parseHookArgs(args);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  const answer = await runPromptHook(options, Buffer.concat(chunks).toString('utf8'));
  if (answer.length > 0) {
    process.stdout.write(`${answer}\n`);
  }
  return 0;
}
