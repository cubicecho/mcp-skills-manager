// `mcp-skills hook`: a Claude Code UserPromptSubmit hook that searches a skills endpoint with the prompt and puts what
// it finds in the session's context before the model's first turn, so no tool call stands between a task and its skill.
import { parseArgs } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { errorMessage, loggableError } from '../core/errors.ts';
import { SERVER_VERSION } from '../core/version.ts';
import { LOAD_TOOL_NAME, SEARCH_TOOL_NAME } from '../gateway/meta-tools.ts';

/** The part of Claude Code's event the hook reads. */
const hookEventSchema = z.object({ prompt: z.string() });

/** A tool result's content blocks, of which the hook keeps the text ones. */
const toolContentSchema = z.array(z.object({ type: z.string(), text: z.string().optional() }));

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
  /**
   * The search tool's name, when the endpoint lists more than one: an aggregate such as mcp-router prefixes each
   * server's tools (`<server>__search_skills`). Left out, the hook finds it.
   */
  tool?: string;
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

/** What sits between a server's name and its tool's in an aggregate such as mcp-router. */
const NAMESPACE_SEPARATOR = '__';

/** The argument that has the search return the best match whole; older servers do not take it. */
const LOAD_BEST_ARG = 'load_best';

/** Claude Code's name for the hook event this answers. */
const HOOK_EVENT = 'UserPromptSubmit';

/**
 * Reads the hook's command line.
 *
 * @param args - The words after `hook`.
 * @returns Its settings.
 * @throws When `--url` is missing or a value is not one the hook takes.
 */
export function parseHookArgs(args: string[]): HookOptions {
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      key: { type: 'string' },
      tool: { type: 'string' },
      mode: { type: 'string', default: HOOK_DEFAULTS.mode },
      limit: { type: 'string', default: String(HOOK_DEFAULTS.limit) },
      timeout: { type: 'string', default: String(HOOK_DEFAULTS.timeoutMs) },
    },
  });
  if (values.url === undefined) {
    throw new Error('hook needs --url, the MCP endpoint to search');
  }
  const modes = Object.values(HookMode);
  const mode = modes.find((one) => one === values.mode);
  if (mode === undefined) {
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
    ...(values.tool === undefined ? {} : { tool: values.tool }),
    mode,
    limit,
    timeoutMs,
  };
}

/** The tools the hook calls on an endpoint, by the names it lists them under. */
export interface SkillTools {
  /** The search tool. */
  search: string;
  /** The tool that loads a skill by name; an endpoint that serves each skill as its own tool has none. */
  load?: string;
  /** Whether the search takes `load_best`. */
  loadsBest: boolean;
}

/** A tool as `tools/list` gives it, as far as the hook reads it. */
interface ListedTool {
  name: string;
  inputSchema?: { properties?: Record<string, unknown> };
}

/**
 * Finds the skill tools among an endpoint's tools.
 *
 * @param tools - What the endpoint lists.
 * @param wanted - The search tool's name, when the command line gave one.
 * @returns The tools to call.
 * @throws When there is no search tool, or several and none was named.
 *
 * @remarks
 * A skills endpoint lists `search_skills`; an aggregate such as mcp-router lists it as `<server>__search_skills`.
 * The load tool is looked for under the same prefix.
 */
export function findSkillTools(tools: readonly ListedTool[], wanted?: string): SkillTools {
  const candidates = tools.filter((tool) =>
    wanted === undefined
      ? tool.name === SEARCH_TOOL_NAME || tool.name.endsWith(`${NAMESPACE_SEPARATOR}${SEARCH_TOOL_NAME}`)
      : tool.name === wanted,
  );
  const bare = candidates.find((tool) => tool.name === SEARCH_TOOL_NAME);
  const search = bare ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (search === undefined) {
    const names = candidates.map((tool) => tool.name).join(', ');
    throw new Error(
      candidates.length === 0
        ? `the endpoint lists no ${wanted ?? SEARCH_TOOL_NAME} tool`
        : `the endpoint lists several search tools (${names}); name one with --tool`,
    );
  }
  const prefix = search.name.slice(0, search.name.length - SEARCH_TOOL_NAME.length);
  const loadName = search.name.endsWith(SEARCH_TOOL_NAME) ? `${prefix}${LOAD_TOOL_NAME}` : undefined;
  const load = tools.find((tool) => tool.name === loadName);
  return {
    search: search.name,
    ...(load === undefined ? {} : { load: load.name }),
    loadsBest: Object.hasOwn(search.inputSchema?.properties ?? {}, LOAD_BEST_ARG),
  };
}

/**
 * Words what a search found as context for the session.
 *
 * @param texts - The search result's text blocks: the hit list, then the best match's skill when it was loaded.
 * @param url - The endpoint searched, so the agent knows which server the skills are on.
 * @param loadTool - The name the endpoint lists its load tool under, if it has one.
 * @returns The context to add, or undefined when nothing matched.
 */
export function hookContext(texts: readonly string[], url: string, loadTool?: string): string | undefined {
  const [list, loaded] = texts;
  if (list === undefined || list.trim() === NO_HITS) {
    return undefined;
  }
  if (loaded === undefined) {
    const how = loadTool === undefined ? 'with its own tool' : `with \`${loadTool}\` and its name`;
    return [
      `Skills that may cover this request, found by searching the skills server at ${url} with it. If one applies, ` +
        `load it before you start (${how}) and follow it.`,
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
 * @returns The search result's text blocks, and the tools it found.
 */
async function searchSkills(options: HookOptions, prompt: string): Promise<SkillTools & { texts: string[] }> {
  const headers: Record<string, string> = options.key === undefined ? {} : { Authorization: `Bearer ${options.key}` };
  const transport = new StreamableHTTPClientTransport(new URL(options.url), { requestInit: { headers } });
  const client = new Client({ name: 'mcp-skills-hook', version: SERVER_VERSION });
  try {
    await client.connect(transport);
    const tools = findSkillTools((await client.listTools()).tools, options.tool);
    // Sent only when wanted and taken: a server older than `load_best` refuses an argument it does not know.
    const isLoadAsked = options.mode === HookMode.Load && tools.loadsBest;
    const result = await client.callTool({
      name: tools.search,
      arguments: { query: prompt, limit: options.limit, ...(isLoadAsked ? { [LOAD_BEST_ARG]: true } : {}) },
    });
    const blocks = toolContentSchema.parse(result.content);
    const texts = blocks.flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []));
    // In hint mode only the list is kept, even when the server's own setting loaded the best match.
    return { texts: options.mode === HookMode.Load ? texts : texts.slice(0, 1), ...tools };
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
  const prompt = hookEventSchema.safeParse(JSON.parse(event)).data?.prompt;
  if (prompt === undefined || prompt.trim().length === 0) {
    return '';
  }
  const clock = deadline(options.timeoutMs);
  try {
    const found = await Promise.race([searchSkills(options, prompt), clock.expired]);
    const context = hookContext(found.texts, options.url, found.load);
    if (context === undefined) {
      return '';
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: HOOK_EVENT, additionalContext: context } });
  } catch (error) {
    console.error(`mcp-skills hook: ${errorMessage(loggableError(error))}; nothing added`);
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
