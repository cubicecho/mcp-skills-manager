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
  always over stdio, and over HTTP when `httpLiveUpdates` is enabled.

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
fixed no matter how many skills exist).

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

The server needs **Postgres 18 or later** and a **`BETTER_AUTH_SECRET`**, and refuses to start without
`DATABASE_URL` or the secret. Then open it and [set up how people sign in](#signing-in). Coming from an earlier
version, see [Upgrading](#upgrading).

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

The daemon keeps its lock, state file and log in `$XDG_STATE_HOME/mcp-skills-manager/<hash of the data dir>/`
(`~/.local/state/...` by default), never in the data dir. Its state file is owner-only and carries the
credential the bridges send, made anew at each start. A session of a newer version replaces an older daemon. This comes from
[`@cubicecho/mcp-daemon`](https://github.com/cubicecho/mcp-daemon).

## Skills

Skills are kept in the database, with their supporting files and their earlier
versions. They are written in the web UI, over the REST API, by agents over MCP,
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

The frontmatter `name` must be a slug: lowercase letters, digits, `.`, `_`, `-`
(max 64 chars). `description` is surfaced as the MCP tool/resource description.
An optional `tags` key (a comma-separated string or a YAML list) organises
skills and feeds the `search_skills` filter. `readonly: true` stops agents from
modifying the skill over MCP (the web UI and REST API can still edit it).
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

An edit can say which version it was based on (`baseVersion` over REST,
`base_version` on the `update_skill` and `write_skill_file` MCP tools;
`list_skills` and every write answer the current one). It is refused, with a 409
and `code: "stale_edit"`, when the field or file it changes has changed since.
The web UI always sends it, and then shows both sides to keep one. A delete, a
restore and a new git link take it too, as each replaces the whole content, and
so does an upload that replaces a skill.

A name can be another skill's by then: yours deleted or renamed, and a new one
made. So the API also takes the skill's id (`skillId`), and every MCP tool that
addresses a skill an optional `skill_id`, answered wherever the version is. The
change is refused when the skill of that name has another id. A write with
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

- **Sync is manual.** *Sync now* (or `POST /api/skills/:name/sync`) replaces the
  skill's whole content with the repo's copy; files removed upstream are removed
  here, and what it held stays in the version history. Nothing syncs on a timer. Agents can sync too, with the `sync_skill`
  MCP tool: it only pulls from the source a human linked, and refuses a skill
  marked read-only. Add `sync_skill` to `disabledAuthoringTools` to turn it off.
- **Linked skills are locked.** Their content cannot be edited in the web UI,
  over the REST API or by agents over MCP. **Unlink** keeps the current content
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
  `-v ~/.ssh:/root/.ssh:ro`).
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
Disabled workspaces return 404. An optional `skillToolMode` (`per-skill` or
`loader`) overrides the global default for this workspace only. Manage workspaces
from the **Workspaces** page in the web UI or over the API.

## Configuration

Skills, settings, workspaces and usage counts are in the database:

| How it runs | Database |
| --- | --- |
| The server (`npm start`, Docker) | the Postgres 18 or later that `DATABASE_URL` names |
| The `mcp-skills` command, in every mode | its own, in `DATA_DIR/pg` (PGlite, nothing to install) |

### Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | Required by the server: a `postgres://` URL. The `mcp-skills` command ignores it |
| `DB_CONNECT_TIMEOUT_MS` | `60000` | How long the server waits for Postgres when it starts |
| `DATA_DIR` | `./data` for the server; `$XDG_DATA_HOME/mcp-skills-manager`, else `~/.local/share/mcp-skills-manager`, for the `mcp-skills` command | Where an earlier version's files are imported from, and the command's database |
| `PORT` | `3000` | HTTP listen port |
| `BETTER_AUTH_SECRET` | — | Required by the server: signs sessions. 32 random characters or more (`openssl rand -hex 32`); another one signs everybody out. The `mcp-skills` command makes its own |
| `APP_URL` | `http://localhost:<port>` | Where people open the server, such as `https://skills.example.com`. Sign-ins land there, and pages of other sites are refused |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | — | The OpenID Connect provider people sign in with; all three or none. Register the redirect URI `<APP_URL>/api/auth/sso/callback/oidc` there. The issuer is exactly what its discovery document says |
| `OIDC_NAME`, `OIDC_CLIENT_AUTH` | `SSO`, `client_secret_basic` | What the provider's button says, and how the server identifies itself there (or `client_secret_post`) |
| `SECURE_LOCAL_NET` | `false` | Set `true` to sign in whoever opens the web UI and to open `/mcp`. Trusted networks only; refused with a public `APP_URL` unless `I_KNOW_SECURE_LOCAL_NET_IS_PUBLIC=true` |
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
in**: use a provider you run or trust. A provider signs in to the account with the address it vouches for. Sessions last
30 days, are listed under **Settings → Your sessions**, and can be ended there. One that ends while you are editing is
asked for over the page, and your edits stay.

Run one server process per database where a provider is on a private network: another one that is already running does not
trust a provider paired later.

**Agents, MCP clients and scripts** send an API key, made under **Settings → API keys** and shown once; only its hash is
kept. A key reads and changes skills and workspaces over `/mcp`, `/graphql` and `/api`. It cannot touch settings, keys,
sessions or sign-in. Revoking one cuts off whatever uses it at once, open streams included.

On a **trusted network**, `SECURE_LOCAL_NET=true` signs whoever opens the web UI in as a local admin and leaves `/mcp`
open. `/api` and `/graphql` still take a key or a session. The first person to sign in through a provider is the admin
there too. Turning it off deletes the local admin and ends its sessions at the next start. API keys made there stay: revoke
the ones you do not know.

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

#### From the bearer token (breaking)

The one bearer token is gone, with no grace period, and is not carried over as a key. Every client that sends it gets a
401 until it has a key of its own.

1. **Set `BETTER_AUTH_SECRET`** (`openssl rand -hex 32`) before starting the server: it refuses to start without one. Set
   `APP_URL` too, unless you open it at `http://localhost:3000`.
2. **Sign in**: start the server and, within 15 minutes, open it and pair a provider, or set `OIDC_ISSUER`,
   `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or on a private network `SECURE_LOCAL_NET=true`. Be the first to sign in:
   that makes you the admin.
3. **Make an API key for each agent and script** under Settings, and put it where the token was
   (`Authorization: Bearer <key>`).
4. **Remove `MCP_SKILLS_TOKEN`.** It is ignored, with one warning at each start.

Also different:

- The stored token and the `authEnabled` setting are dropped from the database. A server that ran with `authEnabled: false`
  asks people to sign in now: use `SECURE_LOCAL_NET` on a private network instead. The old `settings.json.imported` may
  still hold the token, which opens nothing any more.
- Under `SECURE_LOCAL_NET`, `/mcp` is open as before, and **`/api` and `/graphql` now want a key or a session.**
- A key cannot change the settings (`PATCH /api/settings` answers 403), as the token could.
- `mcp-skills token`, `node server/dist/token.js`, `npm run dev:token` and the `setAuthToken` mutation are gone, and
  `authEnabled` is no longer in `/api/status`, `/api/settings` or `serverStatus`.
- `mcp-skills serve` **listens on 127.0.0.1** unless `--host` says otherwise, where it was every interface.
- `/graphql` takes only POST, and has no GraphiQL page.
- A page of another origin is refused with 403 at every route, whatever it sends.

#### To the database

Earlier versions kept everything as files under `DATA_DIR`. The first start imports `config/settings.json`,
`config/workspaces/*.json`, `usage.json` and the skills under `skills/`, all or nothing. It renames each file to
`*.imported` and moves the skills to `skills.imported/`. Keep mounting the old `DATA_DIR` for that first start.

- **The files are no longer read.** Editing `settings.json`, a workspace file or a skill by hand does nothing after the
  import; the server warns of any it finds. Use the web UI or the API, `mcp-skills import` for skills, and `PORT`
  for what they do not offer. Keys the server does not know are dropped from
  settings and workspaces (the `*.imported` file still has them).
- **What is no skill it can keep** (no valid name, not UTF-8 text, a name another one has, any other file) is logged and
  left in `skills/`. Symlinks inside a skill are not imported; `skills.imported/` still has them. Workspace members and
  usage of skills that are not there are dropped, and named.
- **A skill is named once:** one whose folder had another name is now exported under its own.
- **An invalid workspace file** is skipped with a logged line and left where it is. An invalid `settings.json` stops
  the start, with nothing imported.
- **The `mcp-skills` command's default data dir moved** from `./data`, which depended on where it was started, to one
  per user. It warns when it finds an old `./data`; pass `--data-dir ./data` to keep using it.
- **Going back** to an earlier version: restore the `*.imported` names. Changes made since are only in the database.
- **A database a newer version has migrated is refused**, with nothing changed.
- **The container runs as `node` (uid 1000)**, where it ran as root. A `./data` an older version made belongs to root, and
  its `settings.json` can be read by root alone, so the first start stops, importing nothing, and says what it cannot
  read. Give it the folder first: `sudo chown -R 1000:1000 data`. Nothing else needs it: with nothing to import, a
  folder it cannot write to only stops `skills.js export` to it. SSH keys for git belong in `/home/node/.ssh`.
- **Node 26 or later** is needed to run it without Docker.
- **The Docker healthcheck** is `GET /healthz`, which answers 503 while Postgres does not answer. Point your own there.

### Network discovery

The server describes its MCP endpoints so other tools, such as
[mcp-router](https://github.com/cubicecho/mcp-router), can find them without
being given each URL:

- `GET /.well-known/ai-catalog.json` lists `/mcp` and every enabled workspace.
- `GET /mcp/server-card` and `GET /mcp/w/<slug>/server-card` describe one endpoint
  each ([MCP Server Cards](https://modelcontextprotocol.io/seps/2127-mcp-server-cards)).

These are public, with no credential needed. They name the endpoints and workspaces
and say whether an API key is required, but never carry one.
Both come from [`@cubicecho/mcp-discovery`](https://github.com/cubicecho/mcp-discovery).

**Advertise on the local network** (Settings page; off by default) also announces the server over mDNS as an
`_mcp._tcp` service, so it can be found without knowing its address. mDNS needs
multicast, which Docker's default bridge network drops: in a container, use
`network_mode: host` for the announcement to reach the LAN.

## HTTP API

All routes want an API key or a session, in `Authorization: Bearer` (a key may be in `x-api-key`), and answer 401 with
`WWW-Authenticate` without one. `/mcp` takes keys alone.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/status` | Version, uptime, skill/workspace counts, port |
| `GET` | `/api/settings` | Read settings (authoring, tool mode, live updates) |
| `PATCH` | `/api/settings` | For a signed-in person: update `authoringEnabled` / `disabledAuthoringTools` / `skillToolMode` / `httpLiveUpdates` |
| `GET` | `/api/skills` | List skills (summaries) |
| `POST` | `/api/skills` | Create a skill |
| `POST` | `/api/skills/import` | Import an uploaded `.md` / directory / `.zip` |
| `POST` | `/api/skills/import-git` | Create a skill linked to a folder in a git repo |
| `GET` | `/api/skills/:name` | Get a skill (with body) |
| `PATCH` | `/api/skills/:name` | Update body/description/tags/global/readOnly, or rename |
| `DELETE` | `/api/skills/:name` | Delete a skill |
| `PUT` | `/api/skills/:name/source` | Link a skill to a git source and replace its content from it |
| `DELETE` | `/api/skills/:name/source` | Unlink it, keeping its content |
| `POST` | `/api/skills/:name/sync` | Re-fetch a linked skill → `{ skill, changed }` |
| `GET` | `/api/skills/:name/export` | Download the skill as a `.zip` |
| `GET` | `/api/skills/:name/files/content?path=` | Read one supporting file |
| `PUT` | `/api/skills/:name/files` | Add/overwrite a supporting file (promotes to a dir) |
| `POST` | `/api/skills/:name/folders` | Create an empty sub-folder |
| `POST` | `/api/skills/:name/files/move` | Rename / move a file or folder |
| `DELETE` | `/api/skills/:name/files?path=` | Delete a file or folder |
| `GET` | `/api/skills/:name/versions` | List a skill's earlier versions |
| `GET` | `/api/skills/:name/versions/:version` | Read one |
| `POST` | `/api/skills/:name/versions/:version/restore` | Put its content back, as a new version |
| `GET` | `/api/transfer`, `/api/transfer/:name` | What `export` reads: the names, and one skill with its files |
| `PUT` | `/api/transfer/:name?replace=` | What `import` writes |
| `GET` | `/api/workspaces` | List workspaces |
| `POST` | `/api/workspaces` | Create a workspace |
| `GET` | `/api/workspaces/:slug` | Get a workspace |
| `PATCH` | `/api/workspaces/:slug` | Update a workspace |
| `DELETE` | `/api/workspaces/:slug` | Delete a workspace |
| `POST` | `/api/reload` | Re-read everything from the database |
| `ALL` | `/mcp` | MCP endpoint — all skills |
| `ALL` | `/mcp/w/:slug` | MCP endpoint — a workspace's skills |

### GraphQL

`POST /graphql` (JSON, the same credentials) serves the same state. Reads are generated from the tables: `skills`,
`skillVersions`, `workspaces`, `settings` and more, each filtered, ordered and paged (50 rows unless `limit` says
otherwise, 500 at most). Every write is a mutation of its own, with the rules the REST API has, and names an existing
skill or workspace by **id**. `subscription { stateChanged { skills workspaces settings usage } }` says over SSE what to fetch
again. `npm run codegen` prints the schema to `server/__generated__/schema.graphql`.

Errors carry `extensions.code` (`NOT_FOUND`, `BAD_USER_INPUT`, `CONFLICT`, `UNAUTHENTICATED`, `FORBIDDEN`,
`TOO_MANY_REQUESTS`, `QUERY_TOO_COMPLEX`), and
`extensions.reason` says `stale_edit` for an edit based on a version since changed, or `path_exists` for a
new file over an old one. A body may be 5 MB.

Files and downloads stay on plain HTTP, which carries bytes better: `POST /api/skills/import`,
`PUT /api/skills/:name/files`, `GET /api/skills/:name/export` and `/api/transfer`. A REST call on an existing skill may
add `?skillId=<id>`: it is then answered 404 when that skill is gone, even when another has its name. `PUT …/files` takes `baseVersion` beside the file, and an import that replaces takes
`skillId` and `baseVersion` in its body. A workspace edit does the same: `PATCH` takes `baseVersion` in its body, `DELETE` takes `?baseVersion=`,
`?workspaceId=<id>` names the workspace by id, and `skillIds` lists its members by id.

`GET /healthz` needs no credential: `{ ok, version }`, and 503 while the database does not answer.

## Architecture

Monorepo with npm workspaces:

- **`shared/`** — zod schemas and inferred types; the single source of truth for
  config-file shapes and REST DTOs.
- **`server/`** — Express 5 + the MCP TypeScript SDK. A `ConfigStore` owns the
  state, in the database and in memory; the gateway builds an MCP
  `Server` exposing skills as tools and resources over HTTP
  (`StreamableHTTPServerTransport` — stateless by default, or stateful sessions
  with SSE push when `httpLiveUpdates` is on) or stdio.
- **`app/`** — React 19 + Vite + shadcn/ui + TanStack Router/Query. The
  markdown editor uses `react-markdown` + `remark-gfm`.

See [`AGENTS.md`](AGENTS.md) for development conventions.

## License

MIT
