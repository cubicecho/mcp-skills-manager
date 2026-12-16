# Skills on disk vs from MCP Skills Manager

A benchmark that gives Claude Code the same skills in three ways and measures whether it finds and follows them, and
how fast and at what cost:

| Arm | How the session gets the skills |
| --- | --- |
| `disk` | Folders in the project's `.claude/skills`, as Claude Code loads them natively |
| `mcp-tools` | A workspace on an MCP Skills Manager server in `per-skill` mode: each skill is its own MCP tool |
| `mcp-loader` | The same workspace in `loader` mode: `list_skills`, `search_skills` and `load_skill` only |
| `mcp-hint` | The loader, plus `mcp-skills-hook --mode hint` as a `UserPromptSubmit` hook: the best matches, a line each |
| `mcp-load` | The same hook in `--mode load`: also the best match whole, when it clearly outranks the rest |

Each arm runs with a 20-skill and a 200-skill catalogue, and with and without an "always look for a skill first" line
in the project's `CLAUDE.md`: twenty conditions. `reports/` holds the reports behind the site's benchmark page.

## The catalogue and the tasks

The skills hold the house rules of a made-up company, Acme (`corpus.py`): release notes, commit messages, API errors,
feature flags, incident reports, structured logging, compose services and SQL migrations. No model can know these
rules, so a task passes only when the session found its skill and followed it. Each of those eight has a near-miss
skill on the same subject for another context (the SDK changelog, GraphQL errors, …), and the rest of the catalogue is
generated filler.

The eight tasks (`tasks.py`) are written the way a person asks, never naming a skill. Each is graded by regular
expressions on the answer, with no model judging: the release notes' heading and footer, the commit's trailers, a 422
and not a 400, and so on.

## What is measured

Per run (`report.py`): whether every check passed, whether the task's skill was loaded (and whether its near miss was),
the seconds until it was loaded, wall-clock time, the session's cost, its tool calls, and **startup tokens**: the
context of the first model request, which is what the skill list or tool list costs every session before it does
anything.

## Running it

Needs Claude Code (`claude`) signed in, Python 3, and an MCP Skills Manager server you can sign in to.

```bash
# 1. The server: anything recent works. On a trusted network, SECURE_LOCAL_NET opens it with no sign-in.
APP_URL=http://localhost:3002 SECURE_LOCAL_NET=true docker compose -p bench up -d --build
curl -s localhost:3002/graphql -H 'Content-Type: application/json' \
  -d '{"query":"mutation { signInLocally { token } }"}' | jq -r .data.signInLocally.token > token

# 2. Skills and workspaces on the server, and a folder per condition. Keep the folder out of Claude Code's scratchpad.
python3 setup.py http://localhost:3002 token /tmp/bench-conds

# 3. Every task in every condition, twice, eight at a time (320 runs). Pass a model to pin one.
python3 run.py /tmp/bench-conds results 2 8

# 4. The tables.
python3 report.py results
```

Each run is `claude -p` in a condition's folder with `--setting-sources project` and `--strict-mcp-config`, so your own
settings, CLAUDE.md, plugins and MCP servers stay out of it. Tools are read-only, and the server's authoring tools are
blocked so no session changes the catalogue. A rerun of `run.py` skips the runs that finished.

## OpenCode and a local model

The same arms in OpenCode (v2) on a local OpenAI-compatible server, by default the `gufo` llama.cpp server with
Qwen4-35B-A3B. On a local model prompt processing is slow, so what each arm puts in the prompt shows up directly in the
time to first token, and this kit measures it per model request.

```bash
# 1. OpenCode folders from the Claude Code ones (setup.py's): AGENTS.md instead of CLAUDE.md, skills in
#    .opencode/skills, the workspace as a remote MCP server, read-only tools. The hook arms are skipped.
python3 opencode_setup.py /tmp/bench-conds /tmp/bench-conds-oc        # --codemode keeps MCP tools behind Code Mode

# 2. The model's raw prompt-processing speed: time to first token for a ~4k and a ~16k token prompt.
python3 pp_reference.py http://framework.lan:13306/v1 Qwen4-35B-A3B --out results-oc/pp_reference.json

# 3. Every task in every condition, twice, one at a time (192 runs): parallel runs would queue on the one model.
python3 opencode_run.py /tmp/bench-conds-oc results-oc 2              # --task feature-flag --cond disk__small__plain

# 4. The tables: pass rate, skill found, wall time, turns, and per turn the time to first token, prompt tokens and
#    the server's prompt-processing speed.
python3 opencode_report.py results-oc
```

Each run is `opencode run --standalone --format json --auto` in a condition's folder with a HOME of its own, so your
OpenCode config, skills and `~/.claude` stay out of it. Every model request goes through `llm_proxy.py`, which logs its
time to first token, its prompt and llama.cpp's own `timings` (tokens processed and reused, and how long they took).
The proxy sends `cache_prompt: false` so each request's prompt is processed whole and its time follows its size;
`--warm` lets the server reuse its cache, as in everyday use. Keep the model otherwise idle while it runs:
`max_queue_ms` in the report shows when a request had to wait for it.

What differs from Claude Code: OpenCode lists the disk skills' names and descriptions in its system prompt for its
`skill` tool, as Claude Code does. MCP tools are listed directly here (`codemode: false`), each with its full schema in
every request; OpenCode's default, Code Mode, would instead put them behind one `execute` tool and a search.
