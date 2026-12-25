# MCP Skills Manager

An [MCP](https://modelcontextprotocol.io) server that serves **skills** —
reusable markdown documents (instructions, playbooks, references) — to agents.
Write and organize skills in a web UI; agents load them over MCP.

Every skill is exposed two ways at once:

- as an MCP **tool** — calling it returns the skill's markdown body (plus a note
  listing any bundled supporting files), so an agent can pull a skill on demand;
- as an MCP **resource** at `skill://<name>` — for clients that browse and
  attach resources. Bundled supporting files are resources too
  (`skill://<name>/<path>`), the endpoint advertises RFC 6570 **resource
  templates** with argument **completion** (skill names and file paths), and
  `resources/list` is **paginated**. Clients that subscribe get **live updates**
  (`resources/list_changed` + `resources/updated`) when skills change —
  always over stdio, and over HTTP when `httpLiveUpdates` is enabled: a 2025-era
  client in a session, and a 2026-07-28 client on a `subscriptions/listen` stream,
  which is told the lists changed.

Every endpoint also serves two meta-tools for **discovery**: `list_skills`
returns a text catalogue of the available skills, one line each — name, tags,
supporting files, last change and description — with no bodies, and
`search_skills` ranks that catalogue against a free-text query (BM25, via
MiniSearch, over each skill's metadata, body and text supporting files) and/or
filters it by tags, so an agent can find what's relevant by intent before
loading anything. Each hit is followed by `↳ path § heading` lines naming the
sections that matched, and `search_skills({ skill, query })` searches inside one
skill and returns its matching sections with a snippet each — so an agent can go
straight to the right reference file.

Skills are advertised as tools in one of two modes (a global default, optionally
overridden per workspace): **per-skill** (the default — one no-arg tool per skill)
or **loader** (a single `load_skill(name)` tool that keeps the tool footprint
fixed no matter how many skills exist). Since no skill is named in a loader
endpoint's tool list, it also sends MCP `instructions` telling the agent to
search it at the start of every task, which clients such as Claude Code put in
the system prompt (setting `loaderInstructions`, on by default). With
`searchAutoLoad` on, `search_skills` also returns the best match in full when it
clearly outranks the rest, saving the agent its `load_skill` call; a caller's own
`load_best` argument wins over the setting.

Agents can also **author skills over MCP**: every endpoint exposes authoring
tools (`create_skill`, `update_skill`, `edit_skill`, `rename_skill`,
`delete_skill`, plus supporting-file tools) so an agent can write and refine its
own skills. `edit_skill` swaps exact passages of a skill's body or of one of its
supporting files, so a small change does not resend the whole text. These are
gated on a setting (on by default), and `disabledAuthoringTools` in
the settings leaves named tools out while the rest stay. To protect an individual skill, mark it
**read-only** (the toggle in the skill editor, or `readonly: true` in its
frontmatter): agents can still load it, but every authoring tool refuses to
edit, rename or delete it — or, for a directory skill, anything in its folder.

The root endpoint `/mcp` serves **all** skills. **Workspaces** are named subsets
served at their own endpoint `/mcp/w/<slug>`, so you can hand a specific agent
just the skills it needs. Everything is also available over **stdio** for local
clients.

## Features

- 📝 **Markdown editor** in the web UI with live split-pane preview
- 🗂️ **Skill CRUD** — create, rename, edit, delete, import (`.md`/dir/`.zip`),
  and export skills; drag-and-drop supporting files for directory-format skills
- 🌿 **Git-linked skills** — point a skill at a folder in a git repo and pull
  the newest version with **Sync now**
- 🧩 **Workspaces** — group skills into filtered endpoints
- 🔍 **Discovery meta-tools** — `list_skills` and ranked `search_skills` (down to
  the section of a supporting file) on every endpoint, plus `tags` on skills for
  organising and filtering
- 🤖 **MCP authoring** — agents can create and refine their own skills over MCP
- ⌨️ **Skill prompts** — a skill's `prompts/*.md` files are served as MCP
  prompts, so a client can start the skill from a slash command
- 🔧 **Tool modes** — advertise skills as one tool each (`per-skill`) or a
  single `load_skill` loader, globally or per workspace
- 🕓 **Version history** — every save keeps the version before it, and a stale
  edit is refused rather than undoing someone else's
- 📦 **Export and import** — skills as ordinary `SKILL.md` folders, in both directions
- 💾 **Backup and restore** — the whole server as one `.zip` (skills, and by scope the
  workspaces and the settings), from the web UI or the CLI
- 📁 **Two skill formats** — a flat `<name>.md` file, or a
  `<name>/SKILL.md` directory (Claude Code convention) with supporting files
- 🔌 **HTTP and stdio** transports
- 📡 **Live resource updates** — subscribers are notified when skills change
  (always over stdio; over HTTP with `httpLiveUpdates`)
- 🗃️ **Postgres or nothing to install** — the server keeps everything in Postgres; the
  `mcp-skills` command keeps it in a local database of its own
- 🔐 **Sign-in and API keys** — people sign in through OpenID Connect, agents send a key
  of their own that can be revoked; nothing to set up on your own computer

## Quick start

```bash
npm install
npm run dev          # server on :3001, web UI on :3000 (proxies to the server)
```

Open http://localhost:3000: on your own computer, opening it signs you in. Development
uses a local database in `data/pg`, so it needs no Postgres.

### Production

```bash
npm run build        # shared → server → app
npm run start        # HTTP server on :3000, also serving the built web UI; DATABASE_URL names its Postgres
```

Or with Docker:

```bash
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" >> .env   # once; keep it
docker compose up --build      # the server on :3000 with ./data at /data, and its Postgres
```

The server needs **Postgres 18 or later** and **`DATABASE_URL`**, and refuses to start without them. The secret is
needed unless the network is trusted: on a local network, one file is the whole setup —

```bash
docker compose -f docker-compose.local.yml up -d   # one container, one volume, an embedded database, /mcp open
```

`docker-compose.local.yml` runs the same image with `DATABASE_URL=local` (PGlite in its volume),
`SECURE_LOCAL_NET=true` (whoever opens the web UI is signed in, and `/mcp` is open — private networks only) and no
secret: it makes one per run, so browsers sign in again after a restart. Set `APP_URL` to the address people open it
at when that is not `http://localhost:3000`. Then open it and [set up how people sign in](#signing-in). Coming from an
earlier version, see [Upgrading](#upgrading).

## Connecting an agent

### HTTP

Point an MCP client at the streamable-HTTP endpoint:

- All skills: `http://localhost:3000/mcp`
- A workspace: `http://localhost:3000/mcp/w/<slug>`

Send an API key as `Authorization: Bearer <key>`, or as `x-api-key: <key>`. Make one for each agent in the web UI under
**Settings → API keys**. In Claude Code:

```bash
claude mcp add --transport http mcp-skills http://localhost:3000/mcp --header "Authorization: Bearer <key>"
```

A server on your own computer (`mcp-skills serve`) and one under `SECURE_LOCAL_NET` ask for no key.

One request needs no key anywhere: a 2026-07-28 `server/discover` (a single POST, no batch), which a client asks
before it has a key. It holds only what the server declares, the same as its Server Card: its name, protocol versions
and capabilities. Every other request, a 2025-era one included, is refused 401 without a key, and a workspace that is
not served is a bare 404 to it.

### stdio

The `mcp-skills` bin (also installed as `mcp-skills-stdio`) is a stdio MCP server. It doesn't open the data dir
itself: it forwards to a local daemon that does, and starts that daemon the first time a session needs it. Every
session, in every client, shares the one daemon, so the data dir is only ever opened by one process. Sessions get
live updates whatever `httpLiveUpdates` says.

```bash
# all skills
mcp-skills --data-dir /path/to/data

# only a workspace's skills
mcp-skills --data-dir /path/to/data --workspace <slug>

# bridge to a server running elsewhere instead of a local daemon
mcp-skills --url https://skills.lan/mcp --key <API key>
```

Example Claude Desktop / MCP client config:

```json
{
  "mcpServers": {
    "skills": {
      "command": "mcp-skills",
      "args": ["--data-dir", "/path/to/data", "--workspace", "backend"]
    }
  }
}
```

The same bin runs the other modes:

| Command | Does |
| --- | --- |
| `mcp-skills serve` | the HTTP server and UI in the foreground, on 127.0.0.1 (`--port`; `--host` to listen elsewhere, [with sign-in](#on-your-own-computer)) |
| `mcp-skills daemon start` | the same server in the background, on 127.0.0.1 and a free port |
| `mcp-skills daemon status` | whether it runs, its version, pid and address |
| `mcp-skills daemon stop` | stops it |
| `mcp-skills export <dir>`, `mcp-skills import <dir>` | [skills to and from files](#export-and-import) |
| `mcp-skills export --zip <file>`, `mcp-skills import --zip <file>` | [the whole server as one .zip](#backup-and-restore) |
| `mcp-skills --help` | all of this |

It is not published to npm. Install it from a checkout: `npm install && npm run build && npm install -g .`

The daemon keeps its lock, state file and log in `~/.local/state/mcp-skills-manager/<hash of the data dir>/`
(`XDG_STATE_HOME` is not read), never in the data dir. Its state file is owner-only and carries the
credential the bridges send, made anew at each start. A new session replaces a daemon of another version, and the sessions
open on it carry on with the new one; a `serve` in the foreground is used as it is. So keep one version installed: an older
5.x takes over from a newer one too, unless the newer has migrated the database, which it then refuses. This comes from
[`@cubicecho/mcp-daemon`](https://github.com/cubicecho/mcp-daemon).

### Claude Code prompt hook

`mcp-skills-hook` is a Claude Code `UserPromptSubmit` hook: on every prompt it searches an endpoint with the prompt and
puts the matches in the session's context before the model's first turn, so the agent need not go looking. With
`--mode hint` (the default) it adds the best few as catalogue lines, for the agent to load; with `--mode load` it also
adds the best match in full when it clearly outranks the rest (twice the second's score), so no tool call stands
between the task and its skill. It fails open: a server that is down or slower than `--timeout` adds nothing.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "mcp-skills-hook --url https://skills.lan/mcp/w/backend --mode hint" }] }
    ]
  }
}
```

`--key` sends an API key, `--limit` sets how many matches to list (3). It runs as its own bin, not as a command of
`mcp-skills`, so a prompt waits only for the search (about half a second on a LAN), not for the whole server to load.

`--url` can also be an [mcp-router](https://github.com/cubicecho/mcp-router) endpoint that aggregates this server: the
hook lists the endpoint's tools and takes `search_skills` bare or as `<server>__search_skills`, and points the agent at
the load tool under the same prefix. When the endpoint aggregates more than one skills server, name the one to search
with `--tool` (e.g. `--tool work__search_skills`). `--mode load` against a server older than `load_best` gives the hint.

### Claude Code plugin

[`integrations/claude-code/mcp-skills`](integrations/claude-code/mcp-skills) installs the hook for you, with its
settings in a form instead of a command line. This repo is its marketplace:

```
/plugin install mcp-skills --marketplace cubicecho/mcp-skills-manager
```

(Before Claude Code 2.1.275: `/plugin marketplace add cubicecho/mcp-skills-manager`, then
`/plugin install mcp-skills@mcp-skills-manager`.) Installing asks for the endpoint; the mode, API key (kept in Claude
Code's credential store), number of matches, timeout and `--tool` are optional, and `/plugin configure
mcp-skills@mcp-skills-manager` changes them later. The plugin runs `mcp-skills-hook`, so install that first (above);
when it is not on the PATH, set the plugin's *Hook command*, e.g. `node /opt/mcp-skills-manager/server/dist/hook.js`.
Like the hook, it adds nothing when the server is down or the hook is missing, and never stops the prompt.

### OpenCode prompt plugin

[`integrations/opencode/mcp-skills`](integrations/opencode/mcp-skills) does the same in OpenCode: a plugin on its
`prompt` hook (`chat.message` in OpenCode 1) that searches the endpoint with each prompt and adds what it finds to the
message, after the prompt in a `<skills>` block. It takes the hook's settings as options:

```json
{
  "plugins": [
    {
      "package": "./plugins/mcp-skills",
      "options": { "url": "https://skills.lan/mcp/w/backend", "mode": "load" }
    }
  ]
}
```

`key`, `limit`, `timeout` and `tool` work as they do for the hook, and an mcp-router endpoint works the same way. The
plugin calls the endpoint itself over `fetch`, so a host needs nothing but OpenCode; set `command` (e.g.
`["node", "/opt/mcp-skills-manager/server/dist/hook.js"]`) to run `mcp-skills-hook` instead. Unlike Claude Code's hook
context, the block is part of the message, so it shows in the session.

On a host with no Node, Claude Code can do without the hook too: an `mcp_tool` hook calls `search_skills` on an MCP
server Claude Code already has, and adds its answer to the context:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "mcp_tool",
            "server": "skills",
            "tool": "search_skills",
            "input": { "query": "${prompt}", "limit": 3 },
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

Behind mcp-router, `server` is the router's entry and `tool` is `<server>__search_skills`. It adds the bare list,
without the hook's note on how to load a skill.

## Skills

Skills are kept in the database, with their supporting files and their earlier
versions. They are written in the web UI, over the API, by agents over MCP,
or synced from git; nothing reads them from disk. As files — uploaded, exported,
imported, or in a git repo — a skill is one of two shapes:

**Flat file** — `commit-messages.md`:

```markdown
---
name: commit-messages
description: Write clear, conventional git commit messages.
---

# Writing good commit messages

...the skill body...
```

**Directory** (Claude Code convention) — `pdf-forms/SKILL.md` plus any
supporting files (`reference.md`, scripts, templates). Supporting files are
listed on the skill and referenced in the rendered tool output so the agent
knows they exist.

The frontmatter `name` holds lowercase letters, digits, `_` and `-`, starts with a
letter or digit (max 64 chars), and is also the MCP tool name. A dot in the name of a skill
brought in from files, a git repo or a backup becomes `_`. `description` is surfaced as the MCP tool/resource description.
An optional `tags` key (a comma-separated string or a YAML list) organises
skills and feeds the `search_skills` filter. `readonly: true` stops agents from
modifying the skill over MCP (people and scripts still can).
Unknown frontmatter keys are preserved across round-trips, in their order; YAML
comments and quoting are not. A supporting file keeps whether it is executable
through import, export, git and `.zip`s. A skill whose own document is executable
(a network share that marks everything so) has that ignored. An import logs the
skill and key of each frontmatter value it cannot keep.

### Versions and conflicts

Each save of a skill's content keeps the version before it, up to 100 of them.
**Version history** in the skill's toolbar compares one with the current content
and restores it, as a new version. The name, `global`, `readonly` and the git
link belong to the skill, not to a version. Deleting a skill deletes its history.

An edit can say which version it was based on (`baseVersion` over GraphQL and HTTP,
`base_version` on the `update_skill` and `write_skill_file` MCP tools;
`list_skills` and every write answer the current one). It is refused, with a 409
and `code: "stale_edit"`, when the field or file it changes has changed since.
The web UI always sends it, and then shows both sides to keep one. A delete, a
restore and a new git link take it too, as each replaces the whole content, and
so does an upload that replaces a skill.

A name can be another skill's by then: yours deleted or renamed, and a new one
made. So the API addresses a skill by its id alone, and every MCP tool that
addresses one takes an optional `skill_id`, answered wherever the version is: the
call is refused when the skill of that name has another id. A write with
`mustBeNew` is refused when there is already something at the path.

### Export and import

```bash
mcp-skills export <dir>      # every skill as SKILL.md folders and .md files
mcp-skills import <dir>      # load such a folder
```

Both work whether or not the daemon is running. With the Docker image, whose
server must be running, and with a folder the container can reach:

```bash
docker compose exec mcp-skills-manager node server/dist/skills.js export /data/export
docker compose exec mcp-skills-manager node server/dist/skills.js import /data/export
```

A file or skill that differs is left alone and named, and the command exits 1;
`--replace` overwrites it (a replaced skill keeps its history). Neither command
deletes anything. The `mcp-skills` command's database is one opaque folder, so
an export is the way to back up readable skills.

#### Automatic export

Set `SKILLS_EXPORT_DIR` on the server, such as `/data/export`, and it keeps that
folder a copy of its skills in the same layout: at the start, a couple of
seconds after each change, and every 30 seconds. It is one-way: nothing reads
the folder back, and nobody who signs in can change where it is.

- A deleted or renamed skill's files are removed, and the folders they leave
  empty. Only files the export wrote go, as listed in `.mcp-skills-export.json`
  at the top of the folder; a file changed by hand since is left, and logged.
  Anything else there — a `README`, a `.git` folder — stays.
- A file at a path a skill has is overwritten.
- A failure is logged as `[export] …` and tried again, ever more slowly. It
  never fails the change.
- Of several servers on one Postgres, only one writes, and another takes over
  when it stops. Give them all the same folder (a shared volume): a server that
  is not writing leaves its own `SKILLS_EXPORT_DIR` as it is.
- Nothing is committed: put the folder in a git repository and commit from
  there, on your own schedule.

The folder may not be `DATA_DIR` itself or hold it, as a skill named `pg` would
then land on the embedded database. The `mcp-skills` command does not export on
its own; run `mcp-skills export` instead.

### Backup and restore

A whole-server backup is one `.zip` the server validates on both ends: every
skill as a folder holding its `SKILL.md` and supporting files (a file-format
skill as a lone `<name>.md`), and — by the scope you choose — the workspaces
and the server settings. Accounts, sessions and API keys are never carried.

```bash
mcp-skills export --zip backup.zip                  # everything, the default
mcp-skills export --zip backup.zip --scope skills   # skills only: shareable, git-safe
mcp-skills export --zip backup.zip --scope with-workspaces
mcp-skills import --zip backup.zip                  # restore; --replace overwrites what differs
```

The web UI carries the same thing (the backup button beside the skills' header):
export at a scope you pick, or restore an archive you have. The deployed server
serves it as `GET`/`POST /api/backup` too, and the daemon as `/local/backup`.

An archive always holds a `manifest.json` naming the format, the scope and the
server version, so a restore refuses anything that is not a backup of this
format. A skill linked to a git repo carries its link (`git-info.json`), not
its content: restoring it re-establishes the link and syncs from the repo. One
whose repo cannot be reached fails that skill, and the rest go on. A restore
leaves skills that differ alone unless `--replace` (or the dialog's toggle)
asks for them to be replaced, and a replaced skill keeps its version history.
The port stays the target's: a backup never carries it over.

### Skill prompts

A directory skill can carry **prompts**: each Markdown file directly inside its
`prompts/` folder is served as an MCP prompt named after the file, on every
endpoint that serves the skill. Clients that support MCP prompts offer them as
slash commands (Claude Code shows `prompts/refactor.md` as
`/mcp__<server>__refactor`), so a prompt is the way to start a skill by name
instead of asking the agent to go and find it.

`coding-standards/prompts/refactor.md`:

```markdown
---
description: Refactor a scope with the coding-standards workflow
arguments:
  - name: scope
    description: Files, directory or concept to refactor
    required: false
---
Refactor: {{scope}}

Load the `coding-standards` skill and follow its refactor workflow.
```

- The frontmatter is optional. `description` is shown in the client's prompt
  list; `arguments` declares what the prompt takes (`name`, and optionally
  `description` and `required`).
- `{{name}}` in the body is replaced by the argument of that name. An optional
  argument that is left out becomes an empty string; a required one that is left
  out fails the request. A placeholder that names no declared argument is left
  as written.
- The body is returned as a single user message.
- The file name (without `.md`) is the prompt name, so it must be letters,
  digits, `-` and `_`. Other files in `prompts/`, and files in its sub-folders,
  are ordinary supporting files.
- When two served skills have a prompt of the same name, the first skill by
  sorted name keeps the bare name and each later one is served as
  `<skill>__<name>`.
- Prompt files are written and read like any other supporting file
  (`write_skill_file` or the web UI). They are left out of the
  "bundled supporting files" list an agent sees when it loads the skill.

### Git-linked skills

A skill can be linked to a folder in a git repo — a published skill you want
this server to track rather than copy once. In the web UI use **New skill →
From Git**, or the **Link to Git source** button on an existing skill (which
replaces its content). Give a clone URL, optionally a branch or tag (blank
follows the default branch) and the folder holding the `SKILL.md` (blank is the
repo root); pasting a GitHub/GitLab folder link such as
`https://github.com/owner/repo/tree/main/skills/my-skill` fills all three.

The link is kept with the skill (an export writes it to the frontmatter), with the commit the last sync
fetched:

```markdown
---
name: my-skill
description: …
source:
  repo: https://github.com/owner/repo
  ref: main            # optional
  path: skills/my-skill  # optional
  commit: 4f2a9c1…     # written by sync
  syncedAt: 2026-10-04T12:00:00.000Z
---
```

- **Sync is manual.** *Sync now* (or the `syncSkill` mutation) replaces the
  skill's whole content with the repo's copy; files removed upstream are removed
  here, and what it held stays in the version history. Nothing syncs on a timer. Agents can sync too, with the `sync_skill`
  MCP tool: it only pulls from the source a human linked, and refuses a skill
  marked read-only. Add `sync_skill` to `disabledAuthoringTools` to turn it off.
- **Linked skills are locked.** Their content cannot be edited in the web UI,
  over the API or by agents over MCP. **Unlink** keeps the current content
  and makes the skill a normal, editable one again.
- **Local settings survive a sync:** the skill's id here (even when the repo's
  `SKILL.md` names it differently), `global`, `readonly` and workspace
  membership. The skill can still be renamed and deleted.
- **Repo URLs** must be `https://…`, `ssh://…` or `user@host:path`. An https URL
  may not embed a username or token — the URL is written into an exported `SKILL.md`,
  and served to agents. Symlinks in the repo folder are skipped, and a folder may hold at
  most 500 files.
- **Private repos** use the credentials of the machine (or container) running
  the server: an SSH key the server's user can read, or a git credential helper
  for https. git never prompts — a repo it cannot read fails the sync with git's
  own error. With Docker, mount a key and `known_hosts` (e.g.
  `-v ~/.ssh:/home/node/.ssh:ro`, readable by uid 1000).
- **`git` must be on the server's `PATH`.** The Docker image ships it.

## Workspaces

A workspace is a named list of skills:

```json
{
  "name": "Backend",
  "slug": "backend",
  "enabled": true,
  "description": "Skills for backend work.",
  "skills": ["commit-messages", "pdf-forms"]
}
```

It is served at `/mcp/w/backend` (HTTP) and via `--workspace backend` (stdio).
The `slug` holds lowercase letters, digits, `_` and `-`, and starts with a letter or digit
(max 64 chars). It is made from the name unless one is given.
Disabled workspaces return 404. An optional `skillToolMode` (`per-skill` or
`loader`) overrides the global default for this workspace only. Manage workspaces
from the **Workspaces** page in the web UI or over the API.

## Configuration

Skills, settings, workspaces and usage counts are in the database:

| How it runs | Database |
| --- | --- |
| The server (`npm start`, Docker) | the Postgres 18 or later that `DATABASE_URL` names, or its own embedded PGlite under `DATA_DIR` when `DATABASE_URL=local` |
| The `mcp-skills` command, in every mode | its own, in `DATA_DIR/pg` (PGlite, nothing to install) |

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | Required by the server: a `postgres://` URL, or `local` for the embedded PGlite database under `DATA_DIR` — one container and one volume, no Postgres. The `mcp-skills` command ignores it |
| `DB_CONNECT_TIMEOUT_MS` | `60000` | How long the server waits for Postgres when it starts |
| `DATA_DIR` | `./data` for the server; `$XDG_DATA_HOME/mcp-skills-manager`, else `~/.local/share/mcp-skills-manager`, for the `mcp-skills` command | The server's embedded database when `DATABASE_URL=local`, and the command's database. Nothing else is written to disk, but for `SKILLS_EXPORT_DIR` |
| `SKILLS_EXPORT_DIR` | — | A folder the server keeps a one-way copy of its skills in, as `mcp-skills export` writes them — see [Automatic export](#automatic-export). Not `DATA_DIR` or a folder holding it |
| `PORT` | `3000` | HTTP listen port |
| `BETTER_AUTH_SECRET` | — | Signs sessions: 32 random characters or more (`openssl rand -hex 32`); another one signs everybody out. Required by the server unless `SECURE_LOCAL_NET=true`, which makes one per run instead — browsers then sign in again after a restart. The `mcp-skills` command makes its own |
| `APP_URL` | `http://localhost:<port>` | Where people open the server, such as `https://skills.example.com`. Sign-ins land there, and pages of other sites are refused |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | — | The OpenID Connect provider people sign in with; all three or none. Register the redirect URI `<APP_URL>/api/auth/sso/callback/oidc` there. The issuer is exactly what its discovery document says |
| `OIDC_NAME`, `OIDC_CLIENT_AUTH` | `SSO`, `client_secret_basic` | What the provider's button says, and how the server identifies itself there (or `client_secret_post`) |
| `SECURE_LOCAL_NET` | `false` | Set `true` to sign in whoever opens the web UI and to open `/mcp`, with no secret to set: the server makes one per run. Trusted networks only; refused with a public `APP_URL` unless `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC=true` |
| `TRUST_PROXY` | `false` | How many reverse proxies in front may say who a client is (`1`), or their addresses. Sign-in attempts are counted by client address |
| `HTTP_KEEP_ALIVE_TIMEOUT_MS` | `75000` | How long an idle client connection stays open (Node's own default is 5 s). Keep it above the idle timeout of any reverse proxy in front; `0` never closes one |

The `mcp-skills` command ignores all of these but `PORT` and `DATA_DIR` while it listens on this computer alone, since
an agent may start it in a project that sets its own.

### Signing in

**People** sign in to the web UI through an OpenID Connect provider:

- **Pair one** by pasting the setup URL it gives you (`<issuer>#setup=<token>&name=<name>`, Dynamic Client Registration)
  on the sign-in page of a new server, or later under **Settings → Sign-in**. The button appears at once.
- **Or name one** with `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.

While nobody has an account, anyone who reaches the server may pair a provider, for 15 minutes after it starts (a restart
opens the window again). **The first person to sign in becomes the admin**, and from then on only the admin changes how
people sign in. Everyone else who signs in may do everything else, and **everyone the provider vouches for can sign
in**: use a provider you run or trust. A provider signs in to the account with the address it vouches for, so an account
there needs an email address (heautou's first admin has none until you give it one). Sessions last
30 days, are listed under **Settings → Your sessions**, and can be ended there. One that ends while you are editing is
asked for over the page, and your edits stay.

Run one server process per database where a provider is on a private network: another one that is already running does not
trust a provider paired later.

**Agents, MCP clients and scripts** send an API key, made under **Settings → API keys** and shown once; only its hash is
kept. A key reads and changes skills and workspaces over `/mcp`, `/graphql` and the [routes for files](#files). It cannot
change the settings, or reach keys, sessions or sign-in. Revoking one cuts off whatever uses it at once, open streams included.

On a **trusted network**, `SECURE_LOCAL_NET=true` signs whoever opens the web UI in as a local admin and leaves `/mcp`
open. `/graphql` and the routes for files still take a key or a session. The first person to sign in through a provider is the admin
there too. Turning it off deletes the local admin and ends its sessions at the next start. API keys made there stay: revoke
the ones you do not know. With it, `BETTER_AUTH_SECRET` is optional: without one the server makes a secret for that
run, which ends browser sessions at a restart and leaves API keys alone.

Requests from pages of other sites are refused, as are ones that reach a trusted server under a name it does not know:
set `APP_URL` to the address you open it at. Cookies are never read.

#### On your own computer

`mcp-skills`, its daemon and `mcp-skills serve` need nothing set up. They listen on 127.0.0.1, sign in whoever opens the
web UI there, leave `/mcp` open to it, and answer only requests made to `localhost`, not those of other web pages, of
names pointed at it, or through a proxy. What signs their sessions is in `<data dir>/session-secret`, readable by you
alone. **Other accounts on the same computer can reach it too**: on a shared one, deploy the server instead.

`mcp-skills serve --host 0.0.0.0` asks people to sign in as the server does (`OIDC_ISSUER` and the rest, `APP_URL`), or
trusts the network with `SECURE_LOCAL_NET=true`.

### Upgrading

#### From 6.x to 7

A workspace's address may no longer hold a dot: it follows the rule of a skill's name. The first start renames the ones
that have one: `/mcp/w/team.docs` becomes `/mcp/w/team_docs`, or `/mcp/w/team_docs__2` when that is taken. Skills, settings
and versions stay as they are. Back up the database first: 6.x does not start on one that 7 has opened. What changes for
you:

- Clients set up with a dotted address (`/mcp/w/team.docs`, `--workspace team.docs`) must be given the new one. The old
  address answers 404 from the first start on.
- An API call that makes a workspace with a dot in its `slug` is refused. A slug made from a name turns dots into `-`:
  `Node.js` is served at `/mcp/w/node-js`.
- Backups with dotted addresses still restore, onto the workspaces the first start renamed.

#### From 5.x to 6

A skill's name may no longer hold a dot, so that it is always a valid tool name. The first start renames the skills that
have one: `commit.messages` becomes `commit_messages`, or `commit_messages__2` when that is taken. Versions, files, usage
and workspaces follow. What changes for you:

- `load_skill` calls, `skill://` addresses, scripts and skill texts that use a dotted name must use the new one. Texts
  are not rewritten.
- In per-skill mode, a tool that was numbered because two names collided may have another number.
- Folders, git repos and backups with dotted names still import, under the new names. Of two that then share one, the
  first is kept and the other is reported as skipped.
- Workspace addresses keep their dots until [version 7](#from-6x-to-7).

#### From 4.x to 5

Everything that breaks is in this section. A start carries nothing over any more: the server reads only its database,
where 4.x kept files. Bring your skills across with [export and import](#export-and-import), and set settings,
workspaces and usage up again; the bearer token is not.

**The server (Docker or `npm start`)**

1. **Back up the data dir** (`./data`, the folder at `/data`), and stop the server. Nothing 5 does touches it.
2. **Take the new `docker-compose.yml`**, which brings Postgres with it — or `docker-compose.local.yml`, one container
   on an embedded database, for a local network. Without compose, have a Postgres 18 or later and
   set `DATABASE_URL`. The server starts on nothing else.
3. **Set `APP_URL`** to the address you open the server at, unless that is `http://localhost:3000`. Set
   **`BETTER_AUTH_SECRET`** once and keep it (`openssl rand -hex 32`, in `.env`), unless `SECURE_LOCAL_NET=true` on a
   private network, which makes one for every run.
4. **Start it.** Its first start seeds a starter skill and workspace, and imports nothing.
5. **Bring your skills across** from the old data dir, with the folder mounted where the server can reach it:
   `docker compose exec mcp-skills-manager node server/dist/skills.js import /data/skills`, or upload the folders
   through the web UI. Settings, workspaces and usage counts were files and are not read any more: make them again
   under **Settings** and **Workspaces**.
6. **Sign in within 15 minutes of the start:** pair an OpenID Connect provider on the sign-in page, or set `OIDC_ISSUER`,
   `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or on a private network `SECURE_LOCAL_NET=true`. Be the first: that makes
   you the admin. A restart opens the 15 minutes again.
7. **Make an API key for each agent and script** under **Settings → API keys**, and put it where the token was
   (`Authorization: Bearer <key>`). Until then they get 401.
8. **Remove `MCP_SKILLS_TOKEN`** from the environment. It is ignored, with one warning at each start.

**The `mcp-skills` command**

1. **Node 26 or later** is needed, as it is to run the server without Docker.
2. **The data dir is one per user now** (`~/.local/share/mcp-skills-manager`), where it was `./data` and so depended on
   where it was started. It warns when it finds an old `./data`, which it does not read. Pass `--data-dir ./data` to stay
   with that folder. Or stop the old daemon (`mcp-skills daemon stop --data-dir ./data`) and move the folder **to exactly
   that path, before version 5 first starts**: there must be no folder there yet.
3. **Its first start takes the data dir over**, and reads none of the old files: `mcp-skills import ./data/skills`
   brings the skills over afterwards, without settings, workspaces and usage. Sessions that are open carry on. It asks
   for no key, secret or sign-in.
4. **Update every copy of the command, and stop every 4.x daemon on the data dir.** A 4.x copy started later on a data
   dir 5 has used finds no files there, and starts over an empty database beside the one 5 keeps.

**What stops working**

| Was | Now |
| --- | --- |
| One bearer token (`MCP_SKILLS_TOKEN`, or the one in `settings.json`) | Gone, and not carried over as a key. People sign in, and each agent has an API key |
| `authEnabled: false` in `settings.json` | Dropped: a server that had it asks people to sign in. `SECURE_LOCAL_NET=true` on a private network instead |
| `SECURE_LOCAL_NET=true` opens everything | It opens `/mcp`, and signs whoever opens the web UI in. `/graphql` and the routes for files want a key or that session. It is refused with a public `APP_URL` |
| The REST API under `/api` | Gone: a JSON 404. [GraphQL](#graphql) has all of it; see the table below. [Files](#files) still go over HTTP, by a skill's id |
| Editing skills, workspaces and `settings.json` on disk | Nothing reads them any more. The web UI, the API, MCP and git sync change skills, and [`export` and `import`](#export-and-import) move them to and from files |
| No database | Postgres 18 or later for the server; the `mcp-skills` command has its own |
| The container runs as root | It runs as `node` (uid 1000). SSH keys for git belong in `/home/node/.ssh` |
| Node 22.18 | Node 26 |
| `mcp-skills serve` listens on every interface | It listens on 127.0.0.1, unless `--host` says otherwise |
| `./data` is the command's data dir | One per user |
| Any page may call the server | A page of another origin is refused with 403 at every route: set `APP_URL` |
| A healthcheck on `/api/status` | `GET /healthz`, 503 while Postgres does not answer. The old one still passes, and says nothing |
| `port` in `settings.json` | Not carried over: set `PORT` |

| REST, in 4.x | Now |
| --- | --- |
| `GET /api/status`, `POST /api/reload` | `{ serverStatus { … } }`, `mutation { reload { … } }` |
| `GET` and `PATCH /api/settings` | `{ settings { … } }`, `updateSettings` (signed-in people only: a key gets `FORBIDDEN`) |
| `GET /api/skills`, `GET /api/skills/:name` | `{ skills { … } }`, `{ skill(where: { name: { eq: "…" } }) { … } }` |
| `POST`, `PATCH`, `DELETE` on a skill | `createSkill`, `updateSkill` (which renames), `deleteSkill` |
| `POST /api/skills/import-git`, `…/source`, `…/sync` | `importGitSkill`, `linkSkillSource`, `unlinkSkillSource`, `syncSkill` |
| `…/folders`, `…/files/move`, `DELETE …/files` | `createSkillFolder`, `moveSkillPath`, `deleteSkillPath` |
| `/api/workspaces` | `{ workspaces { … } }`, `createWorkspace`, `updateWorkspace`, `deleteWorkspace` |
| `POST /api/skills/import` | The same, and it answers `{ id, name, version }` |
| `PUT …/files`, `GET …/files/content`, `GET …/export` | The same, with the skill's id where its name was. `PUT …/files` answers `{ id, name, version }` |

MCP is as it was: the endpoints, tools, resources and prompts are the same, and some tools take an optional `skill_id` or
`base_version`.

**Going back** to 4.x:

- **If you upgraded straight to a version that imports nothing** — this one — the 4.x data dir was never touched: stop
  the server and start 4.5.1 with the `docker-compose.yml` it came with (`MCP_SKILLS_TOKEN` too, if you set it). Skills
  changed in 5 are only in the database: while 5 still runs, [export](#export-and-import) them and copy them into
  `skills/`. API keys and sessions mean nothing to 4.x, and its command needs `--data-dir`, as its default is `./data`.
- **If you ran 5.0 to 5.3**, whose first start imported the files: `skills/` is now `skills.imported/`, and
  `config/settings.json` says "upgraded to 5.x", which stops a 4.x server. Put the dir back first:

  ```bash
  cd data
  mkdir -p skills && mv skills.imported/* skills/ && rmdir skills.imported
  rm -f config/settings.json       # "upgraded to 5.x", which stops a 4.x server
  find . -path ./skills -prune -o -name '*.imported' -print | while read -r file; do mv "$file" "${file%.imported}"; done
  ```

  and give it to root again, if a container is to write to it: `sudo chown -R root:root data`.

5's database is left as it is. **To upgrade again**, 5 goes on with what that database holds, and imports nothing: give
it an empty one, or remove `pg/` from the data dir of the `mcp-skills` command. A database that a newer version has
migrated is refused by an older one, with nothing changed.

### Network discovery

The server describes its MCP endpoints so other tools, such as
[mcp-router](https://github.com/cubicecho/mcp-router), can find them without
being given each URL:

- `GET /.well-known/ai-catalog.json` lists `/mcp` and every enabled workspace.
- `GET /mcp/server-card` and `GET /mcp/w/<slug>/server-card` describe one endpoint
  each ([MCP Server Cards](https://modelcontextprotocol.io/seps/2127-mcp-server-cards)).

These are public, with no credential needed. They name the endpoints and workspaces
and say whether an API key is required, but never carry one. So is a 2026-07-28 `server/discover` request to `/mcp`
or an enabled workspace, which answers only what the server declares (its name, protocol versions and capabilities).
mDNS says an endpoint exists, and a client asks it what it is that way.
Both come from [`@cubicecho/mcp-discovery`](https://github.com/cubicecho/mcp-discovery).

**Advertise on the local network** (Settings page; off by default) also announces the server over mDNS as an
`_mcp._tcp` service, so it can be found without knowing its address. mDNS needs
multicast, which Docker's default bridge network drops: in a container, use
`network_mode: host` for the announcement to reach the LAN.

## API

People, scripts and the web UI use GraphQL, and plain HTTP for files. Every route below wants an API key or a session, in
`Authorization: Bearer` (a key may be in `x-api-key`), and answers 401 with `WWW-Authenticate` without one. `/mcp` takes
keys alone, and needs none for a 2026-07-28 `server/discover` (see [Connecting an agent](#http)).

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/graphql` | [GraphQL](#graphql): skills, workspaces, settings, keys and sessions |
| | `/api/skills/…`, `/api/transfer` | [Files](#files) |
| `ALL` | `/mcp` | MCP endpoint — all skills |
| `ALL` | `/mcp/w/:slug` | MCP endpoint — a workspace's skills |
| `GET` | `/healthz` | `{ ok, version }`, and 503 while the database does not answer. No credential needed |

Two more, `/api/auth/oidc-pairing/sign-in/:provider` and `/api/auth/sso/callback/:provider`, send a browser through a
sign-in. Any other path under these answers a JSON 404.

### GraphQL

`POST /graphql` takes JSON. Reads are generated from the tables: `skills`, `skillVersions`, `workspaces`, `settings` and
more, each filtered, ordered and paged (50 rows unless `limit` says otherwise, 500 at most). Every write is a mutation of
its own, and names an existing skill or workspace by **id**. `subscription { stateChanged { skills workspaces settings
usage } }` says over SSE what to fetch again. `npm run codegen` prints the schema to
`server/__generated__/schema.graphql`.

```bash
ask() { curl -s -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d "$(jq -n --arg query "$1" '{$query}')" http://localhost:3000/graphql; }

ask '{ skill(where: { name: { eq: "commit-messages" } }) { id version body } }'
ask 'mutation { createSkill(input: { name: "notes", body: "# Notes" }) { id version } }'
```

Errors carry `extensions.code` (`NOT_FOUND`, `BAD_USER_INPUT`, `CONFLICT`, `UNAUTHENTICATED`, `FORBIDDEN`,
`TOO_MANY_REQUESTS`, `QUERY_TOO_COMPLEX`), and `extensions.reason` says `stale_edit` for an edit based on a version since
changed, or `path_exists` for a new file over an old one. A body may be 5 MB. A page cannot use it from another origin,
and there is no GraphiQL.

### Files

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/skills/import` | Create a skill from an uploaded `.md`, folder or `.zip`, sent as its files. `replace: true` replaces the skill of that name; `skillId` and `baseVersion` beside it refuse another skill, or a version since changed |
| `PUT` | `/api/skills/:id/files` | Add or overwrite a supporting file. Takes `baseVersion` and `mustBeNew` beside it |
| `GET` | `/api/skills/:id/files/content?path=` | Read a supporting file, base64 when it is no text |
| `GET` | `/api/skills/:id/export` | Download the skill as a `.zip` |
| `GET` | `/api/transfer`, `/api/transfer/:id` | What `export` reads: each skill's id and name, and one skill with its files |
| `POST` | `/api/transfer?replace=` | What `import` writes: one skill, named by what is sent |

A skill is addressed by its **id**, which GraphQL and every answer to an upload give: a later skill of the same name is
never meant. Only what makes a skill names it, in the body. An upload may be 25 MB of JSON (a file is in it as base64), a
skill sent to `/api/transfer` 512 MB. Errors are `{ error, detail?, code? }` with the HTTP status; `code` is `stale_edit`,
`skill_exists` or `path_exists`.

## Architecture

Monorepo with npm workspaces:

- **`shared/`** — zod schemas and inferred types; the single source of truth for
  what the operator's actions take, whichever door they come through.
- **`server/`** — Express 5, graphql-yoga and `@cubicecho/mcp-host` (MCP SDK 2), on Drizzle over
  Postgres (the server) or PGlite (the `mcp-skills` command). A `ConfigStore` owns the
  state, in the database and in memory; `/graphql` is generated from the tables, with
  every mutation hand-written; the gateway builds an MCP
  server exposing skills as tools and resources over HTTP
  (through mcp-host: 2026-07-28 clients per request, `server/discover` included, and
  2025-era clients without sessions; or, when `httpLiveUpdates` is on, 2025-era
  clients in sessions with SSE push and 2026-07-28 clients told of list changes on
  `subscriptions/listen`) or stdio.
- **`app/`** — React 19 + Vite + shadcn/ui + TanStack Router/Query, over GraphQL
  operations typed by codegen. The markdown editor uses `react-markdown` + `remark-gfm`.

See [`AGENTS.md`](AGENTS.md) for development conventions.

## License

MIT
