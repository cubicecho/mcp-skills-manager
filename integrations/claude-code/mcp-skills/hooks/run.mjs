// The Claude Code plugin's UserPromptSubmit hook: runs `mcp-skills-hook` with the plugin's options, so the search, the
// wording and the fail-open timeout stay the hook's own. Claude Code hands each option to the hook's process as
// `CLAUDE_PLUGIN_OPTION_<KEY>`; only the ones that are set become flags, as an empty `--key` or `--tool` would be
// taken as a value. The event goes to the hook on stdin and its answer comes back on stdout as it is.
import { spawn } from 'node:child_process';

const DEFAULT_COMMAND = 'mcp-skills-hook';
/** The hook's flags, by the plugin option that sets each. */
const FLAGS = { url: 'url', mode: 'mode', api_key: 'key', limit: 'limit', timeout: 'timeout', tool: 'tool' };
/** The exit code with which Claude Code blocks the prompt, which this hook never means to. */
const BLOCKING_EXIT = 2;

/**
 * Reads one of the plugin's options.
 *
 * @param {string} name - The option's key in plugin.json.
 * @returns {string | undefined} Its value, or undefined when it is not set.
 */
function option(name) {
  const value = process.env[`CLAUDE_PLUGIN_OPTION_${name.toUpperCase()}`]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

if (option('url') === undefined) {
  console.error('mcp-skills plugin: no endpoint set, so it searches nothing (/plugin configure to set one)');
  process.exit(0);
}
const [command, ...commandArgs] = (option('command') ?? DEFAULT_COMMAND).split(/\s+/);
const flags = Object.entries(FLAGS).flatMap(([name, flag]) => {
  const value = option(name);
  return value === undefined ? [] : [`--${flag}`, value];
});
const child = spawn(command, [...commandArgs, ...flags], { stdio: 'inherit' });
child.on('error', (error) => {
  // Most often the hook is not installed; the prompt still goes, with the reason in verbose mode.
  console.error(`mcp-skills plugin: could not run ${command}: ${error.message}`);
  process.exit(0);
});
child.on('close', (code) => {
  process.exit(code === BLOCKING_EXIT ? 1 : (code ?? 0));
});
