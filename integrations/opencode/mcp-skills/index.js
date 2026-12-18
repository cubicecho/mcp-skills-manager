// An OpenCode plugin that does for OpenCode what `mcp-skills-hook` does for Claude Code: on every prompt it searches a
// skills endpoint with the prompt and adds what it finds to the message, so the model starts with its skill in view.
// In opencode.json:
//
//   "plugins": [{ "package": "./path/to/mcp-skills", "options": { "url": "https://skills.lan/mcp/w/backend", "mode": "load" } }]
//
// Options: `url` (required), `mode` (hint | load), `key`, `limit`, `timeout`, `tool`, as `mcp-skills-hook` takes them.
//
// It calls the endpoint itself, over `fetch`, so it needs nothing on the host but OpenCode: no Node, no hook. That
// search follows the hook's (`server/src/hook/prompt-hook.ts`): the search tool is found by listing, bare or as
// `<server>__search_skills` behind an aggregate such as mcp-router, and `load_best` is sent only in load mode and only
// when the tool takes it. Give `command` (a string, or an array such as ["node", ".../hook.js"]) to run
// `mcp-skills-hook` instead, and leave the search and its wording to it.
import { spawn } from 'node:child_process';

/** The options handed to the hook as `--<name> <value>`. */
const HOOK_FLAGS = ['url', 'mode', 'key', 'limit', 'timeout', 'tool'];
/** The hook's defaults, which the direct search keeps too. */
const DEFAULTS = { mode: 'hint', limit: 3, timeout: 3000 };
const SEARCH_TOOL = 'search_skills';
const LOAD_TOOL = 'load_skill';
/** What sits between a server's name and its tool's in an aggregate such as mcp-router. */
const NAMESPACE_SEPARATOR = '__';
/** The MCP version the direct search speaks: one every server and mcp-router take, with a session. */
const PROTOCOL_VERSION = '2025-06-18';
/** What the search answers when nothing matched. */
const NO_HITS = 'No skills.';

/**
 * Runs `mcp-skills-hook` with a prompt.
 *
 * @param {Record<string, unknown>} options - The plugin's options.
 * @param {string} prompt - What the person asked.
 * @returns {Promise<string>} The context to add, or '' when nothing matched or the hook failed.
 */
function searchThroughHook(options, prompt) {
  const [command, ...commandArgs] = [options.command].flat().map(String);
  const flags = HOOK_FLAGS.filter((name) => options[name] !== undefined).flatMap((name) => [
    `--${name}`,
    String(options[name]),
  ]);
  return new Promise((resolve) => {
    const child = spawn(command, [...commandArgs, ...flags], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', () => resolve(''));
    child.on('close', () => {
      try {
        const context = JSON.parse(out).hookSpecificOutput?.additionalContext;
        resolve(typeof context === 'string' ? context : '');
      } catch {
        resolve(''); // no output: nothing matched, or the server was down
      }
    });
    child.stdin.end(JSON.stringify({ prompt }));
  });
}

/**
 * A minimal MCP client over Streamable HTTP: enough to list tools and call one, in a session.
 *
 * @param {string} url - The endpoint.
 * @param {string | undefined} key - An API key to send.
 * @param {AbortSignal} signal - Ends every request when the time is up.
 */
function mcpClient(url, key, signal) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': PROTOCOL_VERSION,
    ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
  };
  let nextId = 1;
  return {
    /**
     * Sends one request, or a notification when `isNotification`, and reads its answer from JSON or an event stream.
     *
     * @param {string} method - The JSON-RPC method.
     * @param {Record<string, unknown>} params - Its params.
     * @param {boolean} [isNotification] - Whether no answer is wanted.
     * @returns {Promise<any>} The result.
     */
    async send(method, params, isNotification = false) {
      const id = isNotification ? undefined : nextId++;
      const response = await fetch(url, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) }),
      });
      const session = response.headers.get('mcp-session-id');
      if (session !== null) {
        headers['mcp-session-id'] = session;
      }
      const text = await response.text();
      if (isNotification) {
        return undefined;
      }
      const isStream = (response.headers.get('content-type') ?? '').includes('text/event-stream');
      const messages = isStream
        ? text
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => JSON.parse(line.slice('data:'.length)))
        : [JSON.parse(text)];
      const answer = messages.find((message) => message.id === id);
      if (answer === undefined || answer.error !== undefined) {
        throw new Error(answer?.error?.message ?? `${method}: HTTP ${response.status}`);
      }
      return answer.result;
    },
    /** Ends the session, when the server gave one. */
    async close() {
      if (headers['mcp-session-id'] !== undefined) {
        await fetch(url, { method: 'DELETE', headers, signal }).catch(() => undefined);
      }
    },
  };
}

/**
 * Finds the skill tools among an endpoint's tools, as the hook's `findSkillTools` does.
 *
 * @param {{ name: string, inputSchema?: { properties?: Record<string, unknown> } }[]} tools - What it lists.
 * @param {string | undefined} wanted - The search tool's name, when the options give one.
 * @returns {{ search: string, load?: string, loadsBest: boolean }} The tools to call.
 */
function findSkillTools(tools, wanted) {
  const candidates = tools.filter((tool) =>
    wanted === undefined
      ? tool.name === SEARCH_TOOL || tool.name.endsWith(`${NAMESPACE_SEPARATOR}${SEARCH_TOOL}`)
      : tool.name === wanted,
  );
  const search = candidates.find((tool) => tool.name === SEARCH_TOOL) ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (search === undefined) {
    throw new Error(candidates.length === 0 ? 'no search tool' : 'several search tools; set the `tool` option');
  }
  const loadName = search.name.endsWith(SEARCH_TOOL) ? `${search.name.slice(0, -SEARCH_TOOL.length)}${LOAD_TOOL}` : undefined;
  return {
    search: search.name,
    load: tools.find((tool) => tool.name === loadName)?.name,
    loadsBest: Object.hasOwn(search.inputSchema?.properties ?? {}, 'load_best'),
  };
}

/**
 * Words what a search found, as the hook's `hookContext` does.
 *
 * @param {string[]} texts - The hit list, then the best match's skill when it was loaded.
 * @param {string} url - The endpoint searched.
 * @param {string | undefined} loadTool - The name the endpoint lists its load tool under.
 * @returns {string} The context, or '' when nothing matched.
 */
function wordContext(texts, url, loadTool) {
  const [list, loaded] = texts;
  if (list === undefined || list.trim() === NO_HITS) {
    return '';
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
 * Searches the endpoint with a prompt over MCP, with nothing but `fetch`.
 *
 * @param {Record<string, unknown>} options - The plugin's options.
 * @param {string} prompt - What the person asked.
 * @returns {Promise<string>} The context to add, or '' when nothing matched or the server failed.
 */
async function searchDirect(options, prompt) {
  const url = String(options.url);
  const mode = String(options.mode ?? DEFAULTS.mode);
  const client = mcpClient(
    url,
    options.key === undefined ? undefined : String(options.key),
    AbortSignal.timeout(Number(options.timeout ?? DEFAULTS.timeout)),
  );
  try {
    await client.send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'opencode-mcp-skills', version: '1' },
    });
    await client.send('notifications/initialized', {}, true);
    const tools = [];
    let cursor;
    do {
      const page = await client.send('tools/list', cursor === undefined ? {} : { cursor });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    const found = findSkillTools(tools, options.tool === undefined ? undefined : String(options.tool));
    const isLoadAsked = mode === 'load' && found.loadsBest;
    const result = await client.send('tools/call', {
      name: found.search,
      arguments: { query: prompt, limit: Number(options.limit ?? DEFAULTS.limit), ...(isLoadAsked ? { load_best: true } : {}) },
    });
    const texts = result.content.filter((block) => block.type === 'text').map((block) => block.text);
    return wordContext(mode === 'load' ? texts : texts.slice(0, 1), url, found.load);
  } catch (error) {
    console.error(`mcp-skills plugin: ${error instanceof Error ? error.message : String(error)}; nothing added`);
    return '';
  } finally {
    await client.close();
  }
}

/**
 * Searches the endpoint with a prompt: directly, or through `mcp-skills-hook` when `command` names it.
 *
 * @param {Record<string, unknown>} options - The plugin's options.
 * @param {string} prompt - What the person asked.
 * @returns {Promise<string>} The context to add, or ''.
 */
function search(options, prompt) {
  if (prompt.trim() === '') {
    return Promise.resolve('');
  }
  return options.command === undefined ? searchDirect(options, prompt) : searchThroughHook(options, prompt);
}

/**
 * The prompt with the skills found for it after it.
 *
 * @param {string} text - The prompt.
 * @param {string} context - What the search found.
 * @returns {string} The text to send.
 */
function withSkills(text, context) {
  return `${text}\n\n<skills>\n${context}\n</skills>`;
}

export default {
  id: 'mcp-skills',
  /**
   * Hooks the search into OpenCode 2's `prompt` hook, which may edit a prompt before the session admits it.
   *
   * @param {{ options?: Record<string, unknown>, session: { hook: Function } }} ctx - The plugin's options and session.
   * @returns {Promise<void>} Resolves once the hook is registered, or at once when no `url` is set.
   */
  async setup(ctx) {
    const options = ctx.options ?? {};
    if (typeof options.url !== 'string') {
      console.error('mcp-skills plugin: no `url` option, so it searches nothing');
      return;
    }
    await ctx.session.hook('prompt', async (event) => {
      const context = await search(options, event.prompt.text ?? '');
      if (context !== '') {
        event.prompt.text = withSkills(event.prompt.text, context);
      }
    });
  },
  /**
   * Hooks the search into OpenCode 1's `chat.message`, for the version that calls this and ignores `setup`.
   *
   * @param {unknown} _input - Unused.
   * @param {Record<string, unknown>} [options] - The plugin's options.
   * @returns {Promise<object>} The hooks, none when no `url` is set.
   */
  async server(_input, options = {}) {
    if (typeof options.url !== 'string') {
      return {};
    }
    return {
      'chat.message': async (_message, output) => {
        const part = output.parts.find((p) => p.type === 'text' && p.synthetic !== true);
        if (part === undefined) {
          return;
        }
        const context = await search(options, part.text);
        if (context !== '') {
          part.text = withSkills(part.text, context);
        }
      },
    };
  },
};
