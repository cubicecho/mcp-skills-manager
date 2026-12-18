#!/usr/bin/env node
// The `mcp-skills-hook` bin: a Claude Code UserPromptSubmit hook that searches a skills endpoint with the prompt and
// adds what it finds to the session's context. Its own entry, not a command of `mcp-skills`, because a hook runs on
// every prompt and that bin loads the whole server before it reads its arguments.
import { errorMessage, loggableError } from './core/errors.ts';
import { hookCommand } from './hook/prompt-hook.ts';

const USAGE = `Usage: mcp-skills-hook --url <mcp endpoint> [options]

A Claude Code UserPromptSubmit hook: searches the endpoint with the prompt and adds the matches to the session's
context before the model's first turn. It fails open: when the server is down or slow it adds nothing.

Options:
  --mode hint|load   hint (default): the best matches as catalogue lines, for the agent to load;
                     load: the same, plus the best match in full when it clearly outranks the rest
  --key <key>        The API key to send
  --tool <name>      The search tool, when the endpoint lists several (e.g. an mcp-router aggregate with two
                     skills servers); found by itself otherwise, bare or as <server>__search_skills
  --limit <n>        Most matches to list (3)
  --timeout <ms>     How long to wait for the server (3000)
  -h, --help         Show this`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.error(USAGE);
  process.exit(0);
}
hookCommand(args)
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    // A bad command line is the one failure worth stopping on; Claude Code shows it, and the prompt still goes.
    console.error(`mcp-skills-hook: ${errorMessage(loggableError(err))}\n\n${USAGE}`);
    process.exit(1);
  });
