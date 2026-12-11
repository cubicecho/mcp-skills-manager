# Skills on disk vs from MCP Skills Manager

A benchmark that gives Claude Code the same skills in three ways and measures whether it finds and follows them, and
how fast and at what cost:

| Arm | How the session gets the skills |
| --- | --- |
| `disk` | Folders in the project's `.claude/skills`, as Claude Code loads them natively |
| `mcp-tools` | A workspace on an MCP Skills Manager server in `per-skill` mode: each skill is its own MCP tool |
| `mcp-loader` | The same workspace in `loader` mode: `list_skills`, `search_skills` and `load_skill` only |

Each arm runs with a 20-skill and a 200-skill catalogue, and with and without an "always look for a skill first" line
in the project's `CLAUDE.md`: twelve conditions.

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

# 3. Every task in every condition, twice, eight at a time (192 runs). Pass a model to pin one.
python3 run.py /tmp/bench-conds results 2 8

# 4. The tables.
python3 report.py results
```

Each run is `claude -p` in a condition's folder with `--setting-sources project` and `--strict-mcp-config`, so your own
settings, CLAUDE.md, plugins and MCP servers stay out of it. Tools are read-only, and the server's authoring tools are
blocked so no session changes the catalogue. A rerun of `run.py` skips the runs that finished.
