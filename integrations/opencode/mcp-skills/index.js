// An OpenCode plugin that does for OpenCode what `mcp-skills-hook` does for Claude Code: on every prompt it searches a
// skills endpoint with the prompt and adds what it finds to the message, so the model starts with its skill in view.
//
// It runs the `mcp-skills-hook` bin and reads its answer, so the search, the wording and the fail-open timeout are the
// hook's own. In opencode.json:
//
//   "plugins": [{ "package": "./path/to/mcp-skills", "options": { "url": "https://skills.lan/mcp/w/backend", "mode": "load" } }]
//
// Options: `url` (required), `mode` (hint | load), `key`, `limit`, `timeout`, `tool`, as the hook takes them, and
// `command`, the hook to run when `mcp-skills-hook` is not on the PATH (a string, or an array such as
// ["node", ".../hook.js"]).
import { spawn } from 'node:child_process';

const DEFAULT_COMMAND = ['mcp-skills-hook'];
/** The options handed to the hook as `--<name> <value>`. */
const HOOK_FLAGS = ['url', 'mode', 'key', 'limit', 'timeout', 'tool'];

/**
 * Searches the endpoint with a prompt through the hook.
 *
 * @param {Record<string, unknown>} options - The plugin's options.
 * @param {string} prompt - What the person asked.
 * @returns {Promise<string>} The context to add, or '' when nothing matched or the hook failed.
 */
function search(options, prompt) {
  const [command, ...commandArgs] = [options.command ?? DEFAULT_COMMAND].flat().map(String);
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
