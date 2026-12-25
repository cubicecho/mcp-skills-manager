# AGENTS.md — MCP Skills Manager

MCP Skills Manager is an MCP server that serves **skills** — markdown documents
(instructions, playbooks, references) — to agents over MCP. Each skill is
exposed both as an MCP **tool** (calling it returns the skill body) and as an
MCP **resource** (`skill://<name>`). The root endpoint `/mcp` serves every
skill; **workspaces** are named subsets served at `/mcp/w/<slug>` (the analog of
mcp-router's projects). The same content is also available over **stdio** for
local clients (`mcp-skills`, optionally `--workspace <slug>`), bridged to a local daemon that owns the data dir
(`@cubicecho/mcp-daemon`; `server/src/cli.ts`).
Skills, settings, workspaces and usage live in a database (`server/src/db/`); a React web
UI provides a markdown editor and CRUD for skills and workspaces.

As files (uploads, exports, imports, git) skills come in two shapes, both supported:
- **Flat file:** `<name>.md`
- **Directory (Claude Code convention):** `<name>/SKILL.md`
  plus any supporting files, which are listed on the skill and mentioned in the
  rendered tool output.

Both use YAML frontmatter (`name`, `description`) followed by the markdown body.

**Skills are rows, and nothing reads or watches skill files.** A `skills` row holds the body, the known frontmatter keys
as columns, and the rest as ordered `json`; `config/skill-content.ts` maps a document to those and back. Supporting
files are `skill_files` (`config/skill-tree.ts`: a flat list, folders implied unless made empty), their bytes
content-addressed in `file_blobs`. Each content save (`ConfigStore.changeContent`) is one transaction that keeps the
version before it in `skill_versions` (`SKILL_VERSION_DEFAULTS`); the name, `global`, `readonly` and the link make no
version. An edit with a `baseVersion` is refused (`requireFresh`, 409 `stale_edit`) when the field or path it changes
differs from that version's. A write that must make a file (`mustBeNew`) is refused in the same transaction when the
path holds something (409 `path_exists`). A workspace counts its
changes too (`workspaces.version`): an edit or delete with a `baseVersion` that is not the present one is refused
(`lockFresh`), and an append (`addSkillToWorkspace`) takes none. A migration may leave placeholder skills (named, empty) that only the first import meets.

**Export and import** (`server/src/transfer/`) go through a `SkillVault`: the store itself, or a running server's
transfer routes (`/local/skills` with the bridge token for the bin, `/api/transfer` with a key it makes for itself for
`skills.js`), which read a skill by id and load one by the name it has in the bundle. `config/skill-dir.ts` reads and writes skills as files for them, for git, and for the first-start import.

**Automatic export** (`SKILLS_EXPORT_DIR`, deployed server only, read in `core/config.ts`): `transfer/auto-export.ts`
runs `transfer/folder-mirror.ts` at the start, `AUTO_EXPORT_DEFAULTS.debounceMs` after the store's `change`, and every
`pollMs`, retrying failures with backoff. It reads the **database**, not the store's copy (`readSkillStamps`,
`readSkillBundle`), since other servers' writes never reach this one's memory, and writes only while it holds
`Database.leaderLock(EXPORT_LOCK)` (a Postgres session advisory lock; PGlite always holds it). The folder's
`.mcp-skills-export.json` lists each skill's stamp and the hashes of what it wrote: an unchanged stamp is not read
again, and only listed files still holding those bytes are ever removed. Nothing reads the folder back.

**Backup and restore** (`server/src/transfer/backup.ts`, routes in `backup-routes.ts`) is the same folder's whole-server
shape: one `.zip` — skills as folders the way `skill-dir.ts` lays them out, `git-info.json` for a linked skill instead
of its content, `workspaces.json` and `settings.json` by scope (`skills`, `with-workspaces`, `all`; the port never
travels), and a `manifest.json` that makes a restore refuse anything else. Served as `/api/backup` behind `requireCaller`
(where a restore with an agent's key skips the settings, which only a person may change: `mayActAsPerson`) and `/local/backup` behind `requireBridge`; the CLI's `--zip` uses them, or opens the database itself. The contract is
`shared/src/backup.ts`.

A directory skill's **prompts** — each `prompts/<name>.md` — are served as MCP
prompts (`prompts/list`, `prompts/get`) on every endpoint that serves the skill,
which clients surface as slash commands. Optional frontmatter declares
`description` and `arguments` (schema in `shared/src/skill-prompt.ts`);
`{{argument}}` placeholders in the body are substituted and the body is returned
as one user message. Naming, the collision rule (first skill by sorted name
keeps the bare name, later ones are `<skill>__<name>`) and substitution are pure
functions in `server/src/gateway/skill-prompts.ts`; the handlers are in
`skill-server.ts` and read the files through `readSupportingFile`. Prompt files
stay ordinary supporting files for the authoring tools and resources, and are
only left out of the loaded skill's "Bundled supporting files" footer.

**Agents can author their own skills over MCP** (self-improvement): every MCP
endpoint also exposes authoring tools (`create_skill`, `update_skill`,
`edit_skill`, `rename_skill`, `delete_skill`, `write_skill_file`, `read_skill_file`,
`create_skill_folder`, `move_skill_file`, `delete_skill_file`, `sync_skill`) that delegate to
the same `ConfigStore` mutators as the operator's actions. They live in
`server/src/gateway/authoring-tools.ts` and are gated on the
`settings.authoringEnabled` flag (default true), less any tool named in
`settings.disabledAuthoringTools`; the names are `authoringToolNameSchema` in
`shared/src/settings.ts`. `edit_skill` swaps exact passages of a skill's body, or
of a supporting file given a `path` (`server/src/skills/replacements.ts`): all of
its edits are written or none. Every tool carries MCP annotations (`readOnlyHint`,
`destructiveHint`, `idempotentHint`, `openWorldHint`), which `AuthoringTool`
requires; a host that trusts them runs reads together and caches repeats, so a
hint must say what the handler does — anything that overwrites is destructive, and
`sync_skill` is the one open-world tool. A tool that addresses a skill takes an optional `skill_id` (added by
`skillTool`), and refuses when the name is another skill's by now; the id is answered wherever the version is. `list_skills` and `search_skills` answer in text,
one line per skill (`renderIndex` / `renderSearchHits` in `skill-render.ts`), not JSON.
`search_skills` ranks with a MiniSearch BM25 index (`server/src/skills/search-index.ts`)
over each skill's metadata plus every heading-split section (`sections.ts`) of its
body and text supporting files. A section's heading is indexed with the headings above it, and a name joined by
`_ . / : -` (`max_batch`, `src/cli.ts`) is a term whole as well as by its words. One index per store is shared by all endpoints
(`searchIndexFor` in `endpoint.ts`) and each search narrows it to the served skills;
it re-indexes any skill whose object the store replaced, so changes keep it
current. Hits list their best sections as `↳ path § heading`; `skill` + `query`
searches inside one skill. A skill holding every query word verbatim (the old
substring match) still ranks, after a bonus, so mid-word literals keep working.
`search_skills` takes `load_best`, and `settings.searchAutoLoad` is its default: the best hit is then returned whole
as a second content block when it clearly outranks the next (`clearMatch`, `CLEAR_MATCH_RATIO` in `search-index.ts`),
counted as a load. A loader endpoint sends MCP `instructions` (`serverInstructions` in `meta-tools.ts`) unless
`settings.loaderInstructions` is off; they name nothing that changes, such as a count, so a client's cached system
prompt survives an edit. `mcp-skills-hook` (`server/src/hook.ts`, logic in `hook/prompt-hook.ts`) is a Claude Code
`UserPromptSubmit` hook over `search_skills`; it is its own bin because `cli.ts` loads the whole server first. It
finds the tool by listing (`findSkillTools`: bare, or `<server>__search_skills` behind an aggregate such as mcp-router),
and sends `load_best` only in `load` mode and only when the tool's schema has it, as older servers refuse it.
`integrations/claude-code/mcp-skills` packages it as a Claude Code plugin (marketplace: the root
`.claude-plugin/marketplace.json`): its options reach `hooks/run.mjs` as `CLAUDE_PLUGIN_OPTION_*`, and only the ones set
become the hook's flags. Check it with `claude plugin validate .`. Its `plugin.json` version is the package's: the
`version` script (`scripts/sync-plugin-version.mjs`) sets it whenever `npm version` runs, as it does on each release. `integrations/opencode/mcp-skills` is the same for OpenCode: a dependency-free plugin on its `prompt` hook (V1
`chat.message`) that appends the context to the prompt. It searches over `fetch` with a minimal MCP client, as agent
hosts may have no Node, and mirrors `findSkillTools` and `hookContext`: change them together. With a `command` option
it runs the bin instead.
A skill authored **via a workspace endpoint** is scoped to that workspace by default: written with a
`global: false` frontmatter key (which hides it from the root `/mcp` aggregate —
see `ConfigStore.getGlobalSkills`) and appended to the workspace's member list.
Root-authored skills are global. A workspace endpoint authors only the skills it
serves: every authoring tool aimed at another skill is refused (`requireServed`),
while the root endpoint reaches them all. `create_skill`/`update_skill` take a `global`
argument to override either default (e.g. promote a workspace skill to global).
New skills default to the `dir` layout so ref files can be attached.

A skill can be marked **read-only** (frontmatter `readonly: true` → `Skill.readOnly`,
toggled from the web UI through `updateSkill`). Every mutating authoring
tool then refuses it (`requireWritable` in `authoring-tools.ts`), covering the
skill and its whole folder. The check lives in the MCP layer only — the
`ConfigStore` mutators and the operator's actions stay unrestricted so a human can still edit —
and no authoring tool can set or clear the flag.

A skill can be **linked to a folder in a git repo** (`skill_sources`; frontmatter `source` in an export → `Skill.source`; schemas in
`shared/src/skill-source.ts`). `ConfigStore.importSkillFromSource` /
`linkSkillSource` / `syncSkill` / `unlinkSkillSource` fetch the folder with the
git CLI (`server/src/sources/git-fetch.ts`, no shell, injected as the store's
`fetchSource` option so tests use a fake) into a temp dir (`SkillSync` in
`server/src/sources/skill-sync.ts`), and the store swaps it in for the skill's content. Sync is manual
(the `syncSkill` mutation, or the `sync_skill` authoring tool, which
`requireSyncable` limits to served, linked, not-read-only skills — agents can
sync but never link, relink or unlink); it forces the local `name` and carries
`global`/`readonly` over, so identity and workspace membership survive. A linked
skill's content is **locked**: the operator's content actions answer 409
(`requireUnlinked` in `api/actions.ts`) and every mutating authoring tool refuses it
(`requireWritable`), while `global`, `readOnly`, rename and delete stay allowed
to the operator. Repo URLs are https/SSH only with no embedded credentials — the URL
is written into an exported SKILL.md and served to agents.

The server is **discoverable**: `server/src/discovery/endpoints.ts` builds an MCP
Server Card for `/mcp` and each enabled workspace, and `http/app.ts` serves them with
the AI Catalog at `/.well-known/ai-catalog.json` through
`@cubicecho/mcp-discovery`'s `discoveryMiddleware`. It is mounted **ahead of the
guards**, because the documents are public (they never carry a credential; a
card just says `Authorization` is required where `/mcp` is not open). For the same reason a `server/discover`
request to `/mcp` or a workspace passes the guards (`auth/discover.ts`) when it carries no credential and mcp-host's
`isKeylessDiscover` holds: one 2026-07-28 POST, no batch, after `express.json`. It answers only what the server declares
(name, versions, capabilities), so the skill server's factory reads no caller and declares `tools` itself. Such a
request only reaches the mcp-host door, never a live session, and a workspace that is not served is a bare 404 to
anyone with no identity, naming no other. The mDNS
announcement (`_mcp._tcp`) is opt-in: `settings.lanAdvertise`, default false.
`createAdvertiser` (from `@cubicecho/mcp-discovery/mdns`) starts and stops it to match the setting on every store
`change` event (a toggle in the UI writes the settings, so it arrives there too),
and it closes first on shutdown so the goodbye goes out.

A monorepo of npm workspaces; its packages and folders are in the [map](_agents/map.md).

## Project notes

- [Vision](_agents/vision.md): what this is for, and what it won't do.
- [Domain model](_agents/domain-model.md): concepts, actors, invariants, glossary.
- [Map](_agents/map.md): packages, every source folder, entry points, generated files, and where it runs.
- [Decisions](_agents/decisions/): why things are the way they are.
- [Conventions](_agents/conventions.md): where this project differs from the shared coding standards. These override
  them.
- [Traps](_agents/traps.md): read before changing GraphQL subscriptions, logging or a route's search.

## Commands

All from the project root.

```bash
# Dev
npm run dev              # server (watch) + Vite dev server, concurrently
npm run dev:server       # Express + MCP server only (port 3001, on ./data and the bin's local database)
npm run dev:app          # Vite dev server only (port 3000, proxies /graphql, /api, /mcp and /healthz)

# Quality — run before every commit
npm run codegen          # print the GraphQL schema to server/__generated__, then type the app's operations (both gitignored)
npm run check            # codegen, then biome check --write (fixes what it can) + tsc --noEmit; CI runs `biome ci`
npm run check:fix        # biome with auto-fix
npm run lint / lint:fix  # biome lint only
npm test                 # vitest run: server (node), app (jsdom), then the stories in Chromium
npm run storybook        # Storybook dev server (port 6006)
npm run build-storybook  # static Storybook into app/storybook-static
npx playwright install chromium   # once per machine: the stories run in it

# Build / deploy
npm run build            # shared typecheck → server tsc → app vite build
npm run start            # node server/dist/index.js (serves app/dist over HTTP; needs DATABASE_URL)
npm run stdio            # node server/dist/cli.js: stdio MCP, bridged to the local daemon (started if needed)
npm run build:docker     # docker build -t mcp-skills-manager .
docker compose up        # run the container and its Postgres; ./data mounted at /data

# Database
npm run db:generate      # a migration from the tables in server/src/db/tables; commit server/drizzle
npm run db:migrate       # apply them to DATABASE_URL (the server also does on boot)
npm run db:up / db:down  # a local Postgres (docker-compose.dev.yml)
```

## Tech Stack

| Choice | Why |
| --- | --- |
| **Biome** | Single formatter+linter on the org config: `useImportType`, `noUnusedImports`, `useBlockStatements`, `noMagicNumbers`, kebab-case filenames, `raw-error-log.grit` (log an error only through `loggableError`), `name-order.grit` (sort with `byText` or `byName` from `shared/src/order.ts`; no `localeCompare`, no bare `sort()`, outside tests), and `negation.grit` (negate with `!`; no comparison with `true` or `false`, and no `!( … )`: name the check first). A comparison stays only where `undefined` or another truthy value must not match (an explicit `false`, an `unknown`), named and with a `biome-ignore lint/plugin` that says why. Vendored cubeui files are excluded |
| **Express 5 + `@cubicecho/mcp-host` (MCP SDK 2)** | `/mcp` is served through two mcp-host doors from one factory (`SkillDoors` in `gateway/skill-doors.ts`, closed on shutdown): a stateless one, serving 2026-07-28 requests per request (`server/discover` among them) and 2025-era ones without sessions, and a live one with `legacy: 'sessions'`, which keeps a session per 2025-era client. mcp-host fixes how 2025 clients are served when a door is built, so the router picks the live door per request while `httpLiveUpdates` is on (always on the daemon). A session is usable only by the credential that opened it and closes with it. A store change is pushed through the live door: list changes by `notify` to sessions and `subscriptions/listen` streams, `resources/updated` to each session that subscribed through `sessions.server(id)`. Import SDK names from mcp-host; the app lists no `@modelcontextprotocol/server` or `/node`, which mcp-host installs as its peers. The CLI entry (`server/src/cli.ts`) bridges stdio to a local daemon's `/mcp` through `@cubicecho/mcp-daemon`. One `McpServer` per request or session, its handlers low-level ones on `.server`. Tests run on both eras with `BOTH_ERAS` from `@cubicecho/mcp-host/testing`; `@modelcontextprotocol/client` is for the tests and the prompt hook |
| **Drizzle `1.0.0-rc.5`** | Everything that is kept. Two entry points, never a fallback between them: `index.ts` (Docker) requires `DATABASE_URL` — a Postgres 18+ URL (`db/postgres.ts`), or `local` for the embedded PGlite under `DATA_DIR` (`db/pglite.ts`, imported only on that branch); `cli.ts` (the bin) opens PGlite in `DATA_DIR/pg` and ignores `DATABASE_URL`, since an agent may run in a project that sets its own. PGlite is pinned: its Postgres major must equal compose's, as it holds users' data. Boot refuses a database with migrations it does not know |
| **graphql-yoga 6 + @vantreeseba/drizzle-graphql** | `/graphql`: reads generated from the tables, no generated write; every mutation is hand-written in `server/src/graphql/resolvers.ts` |
| **Node ≥26 type stripping** | Server dev runs `.ts` directly (`node --watch`), no build step; `tsc` with `rewriteRelativeImportExtensions` emits `dist/` for prod — so **use `.ts` extensions in all relative imports** in `server/` and `shared/` |
| **Vite + React 19 + shadcn/ui + TanStack Router/Query** | Same frontend stack as sibling repos — GraphQL documents typed by codegen, with TanStack Query as the cache; `react-markdown` + `remark-gfm` for the editor preview |
| **better-auth (through `@cubicecho/server-kit/auth`) + `@better-auth/api-key` + `@cubicecho/better-auth-oidc-pairing`** | People sign in through OIDC, agents send keys; see "Signing in". `better-auth`, `@better-auth/sso` and `@better-auth/api-key` move together, in the kit's range |
| **@vantreeseba/graphql-casl** | Who may call what on `/graphql`, applied to the schema |

## Signing in

`server/src/auth/` holds it. `Access` (`access.ts`) says who gets in without a credential: nobody (`guarded`), anyone on a
trusted network (`SECURE_LOCAL_NET`), or anyone on this computer (`loopback`: the bin on 127.0.0.1, which ignores the
sign-in environment and keeps its secret in `<data dir>/session-secret`). The last two sign whoever opens the web app in
as the local admin (`signInLocally`) and leave `/mcp` open.

- **Credentials come in headers only.** `caller.ts` reads them; a bearer that starts with `mcps_` is a key, any other a
  session. No cookie is read, so no page can spend one. better-auth's REST routes are not mounted, but for the two
  redirects of a sign-in.
- **`createOriginGuard` runs before everything:** a request whose `Origin` is not ours is refused, and where nobody signs
  in so is a `Host` that is not (DNS rebinding).
- **`/graphql` is guarded by `graphql/permissions.ts`**, a whitelist of every field; a test pins that each has a rule. An
  API key never reaches keys, sessions, sign-in or settings. A subscription checks its caller itself
  (`subscribeToChanges`): graphql-middleware does not wrap `subscribe`.
- **Anything left open follows its credential** (`credential-watch.ts`): a revocation calls `watch.check()`, an expiry is
  found by looking.
- **The tables of signing in are never generated into GraphQL** (`PRIVATE_TABLES`).
- **No secret is logged.** better-auth logs through `auth/log.ts`, errors through `loggableError`: a failed query's
  message holds its values. `raw-error-log.grit` refuses a `console.*` call given `errorMessage(err)` or a caught error
  that has not been through it; it cannot see a message first put in a variable.
- In the app, `lib/session.ts` holds the session. One that ends is asked for over the page (`SignInGate`), which stays
  mounted with its unsaved edits.

## Key Conventions

**One set of rules for the operator's writes.** `server/src/api/actions.ts` parses and checks every one; the GraphQL
mutations and the routes for files (`api/file-routes.ts`) only call it. Agents' tools have their own, narrower, guards. All of them write through
`ConfigStore`, whose methods take a skill's name or `{ id }`. Never enable a generated GraphQL write: it would go around
the store, and with it versions, guards, the copy in memory and live updates.

**HTTP is for files.** Uploads, downloads, the `.zip` export and the transfer routes are on `/api`, each behind
`requireCaller`, and name a skill by **id**; a name only says what an upload or an import makes. Everything else is a
GraphQL field. An unknown path under any backend prefix is a JSON 404 (`BACKEND_PATHS` in the app), never the web UI.

**The `shared/` package is the contract.** Config-file shapes and request bodies are
zod schemas in `shared/src/`. The server validates with them at every boundary
(config load, request bodies); the app imports the inferred types via
`@mcp-skills/shared`. Never duplicate these shapes — extend the schema and let
types flow.

**Type inference — never hand-write types zod can infer:**
```typescript
export type Skill = z.infer<typeof skillSchema>;
```

**Validate at boundaries, trust inside:**
```typescript
const input = createSkillRequestSchema.parse(request); // throws → BAD_USER_INPUT, or 400 via error middleware
```

**Database writes go through `ConfigStore`,** in the order they were made (`enqueue`), and it keeps the copy everyone
reads. `config/records.ts` and `config/skill-records.ts` map rows to the shared shapes. Nothing reads or watches skill
files: a deployed server writes nothing to disk but the copy in `SKILLS_EXPORT_DIR`, when that is set, and the bin's data
dir holds only its database and session secret.

**Frontmatter parses leniently** (`.passthrough()`), so unknown keys survive round-trips.

**Skill names are valid tool names:** `^[a-z0-9][a-z0-9_-]*$`, max 64 (`skillNameSchema` in
`shared/src/skill-name.ts`), since a skill's name is its MCP tool name as it stands, and its resource URI
(`skill://<name>`). A workspace's slug may also hold dots (`slugSchema`): it is only a URL. A name that comes in with a
skill (files, git, a backup, an older command) is read with `importedSkillNameSchema`, which turns dots into `_`; a
title becomes a name through `skillNameFromTitle`, where they become `-`; a name typed or sent with a dot is refused.
A skill read from files is named by its frontmatter `name` when
that is a slug, else by its file or folder; one with neither is skipped with a
warning, and of two with one name the first (sorted) is kept — never crash the import.

**Frontend:** shadcn/ui primitives in `app/src/components/ui/` (no app logic
there); feature components in `app/src/components/domain/`; file-based routes in
`app/src/routes/`; `@/` maps to `app/src/`. Data fetching via TanStack Query
hooks (`src/lib/queries.ts`) wrapping the typed client in `src/lib/api.ts` — no raw `fetch` in
components. Invalidate the relevant query keys after every mutation.

**The app's operations** are in `app/src/lib/operations.graphql`; codegen types them, and `api.ts` shapes what they
answer (`SkillSummary` and the rest are inferred from those functions, never written out). Uploads and the `.zip` export
have no GraphQL field and go to `/api/skills`. Every edit of a skill names it by id and sends the version it was based on.
Lists are read page by page (`readAll`), since the server cuts every list; `server/src/graphql/app-operations.test.ts`
holds each operation to the server's limits at the page sizes in `shared/src/defaults.ts`.

**Live updates:** `app/src/lib/live-updates.ts` follows the `stateChanged` subscription over SSE with `fetch`, as an
`EventSource` can send no header and a session never goes in a URL. It reconnects, and while it is not connected the
queries poll instead (`useIsLive`). It lets go of the stream while the page is hidden.

**Stories are tests.** Every app-owned component in `components/domain/` and `components/layouts/`, and every route, has an
`x.stories.tsx` beside it (none for `components/ui/` or the vendored shells in `components/*.tsx`). Each story is one
state, has a `play` that asserts it by role and name, and must pass axe (`a11y.test: 'error'`). `parameters.api` is the
story's server (`app/src/storybook/mock-api.ts`): each operation's `data` is run through the printed schema, and a wrong
or forgotten answer fails the story. `parameters.route` renders the real route tree at that path. Rows come from
`app/src/storybook/fixtures.ts`. Tests about behaviour rather than what is on screen stay in jsdom (`x.test.tsx`). One
Chromium run at a time on a machine.

## Code Style

- Biome-enforced: single quotes, semicolons, trailing commas, 2-space indent,
  120 line width, `import type` for type-only imports, arrow parens always
- Files `kebab-case.ts(x)`; components `PascalCase`; vars/functions
  `camelCase`; types/interfaces `PascalCase`; true constants
  `SCREAMING_SNAKE_CASE`
- Prefix unused params with `_`
- `unknown` over `any` (`noExplicitAny` warns)

## Git

- `git pull --no-rebase` (merge, not rebase)
- Run `npm run check` before every commit
- Use **Conventional Commits** (`feat: …`, `fix: …`, `chore: …`, breaking
  changes via `!` or `BREAKING CHANGE:`)

## Finding code

Prefer an LSP (definitions/references) over grep when navigating the codebase.
