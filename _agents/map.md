# Map

Where things are in MCP Skills Manager. This file lives at `_agents/map.md` and describes the code
as it is on this branch. What the concepts are is in [domain-model.md](domain-model.md); why it is
shaped this way, in [decisions/](decisions/). Every path in it is written from the repo root,
folders with a trailing slash, so tools can follow it to the code.

## Running pieces

```mermaid
flowchart LR
  web[Web app] -->|GraphQL, file routes| server[Server]
  agent[MCP client] -->|HTTP /mcp, /mcp/w/slug| server
  local[Local MCP client] -->|stdio| bin[mcp-skills bin]
  coder[Claude Code] -->|each prompt| hook[mcp-skills-hook]
  hook -->|search_skills over HTTP| server
  opencode[OpenCode plugin] -->|each prompt, search_skills over fetch| server
  bin -->|bridge to /mcp, /local| daemon[Local daemon]
  server -->|SQL| pg[(Postgres 18+)]
  daemon -->|SQL| pglite[(PGlite in the data dir)]
  server -->|git CLI| repo[(Git repos)]
  daemon -->|git CLI| repo
  oidc[OIDC provider] -->|sign-in redirects| server
  server -.->|mDNS, opt-in| lan[Local network]
```

The deployed server and the local daemon are the same app (`server/src/http/app.ts::createApp`):
the server on Postgres, or on PGlite with `DATABASE_URL=local`; the daemon always on PGlite. The
transfer commands (`server/src/skills.ts`, `mcp-skills export|import`) talk to a running one over
its transfer routes, or open the database themselves.

## Packages

npm workspaces, from the root `package.json`, except `site/`, which has its own lockfile.

| Package | Is | Depends on |
|---|---|---|
| `shared/` (`@mcp-skills/shared`) | zod schemas and the types inferred from them: the contract. Source only, type-stripped at run time | zod |
| `server/` (`@mcp-skills/server`) | The Express server, the `mcp-skills` bin and the transfer commands | `shared/` |
| `app/` | The React web app, served by the server from `app/dist/` | `shared/`; the schema `server/` prints |
| `site/` | The Eleventy landing and docs site on GitHub Pages | nothing here |

## Folders

`server/src/` holds only the entry points at its root, each a path people run. Everything else is
in a folder, with its tests beside it.

| Folder | Holds |
|---|---|
| `server/src/core/` | What every other folder reads: environment, defaults, consts, errors, version, the bin's data dir |
| `server/src/http/` | The Express app (`createApp`), starting the server, `/healthz`, timeouts, graceful shutdown |
| `server/src/auth/` | Sign-in, sessions, API keys, the guards, the local daemon's bridge |
| `server/src/db/` | Tables, migrations, the two ways to open a database |
| `server/src/db/tables/` | One Drizzle table per file |
| `server/src/config/` | `ConfigStore`, and skills as rows, as a tree and as files |
| `server/src/api/` | The operator's actions, the routes for files, the error middleware |
| `server/src/graphql/` | The schema, its permissions and resolvers |
| `server/src/gateway/` | The MCP endpoints, their sessions, tools, prompts and resources |
| `server/src/skills/` | Pure functions on skills: names, Markdown, search, passage edits |
| `server/src/hook/` | The prompt hook (`mcp-skills-hook`): find the search tool, search with the prompt, word the context |
| `server/src/sources/` | Skills fetched from git |
| `server/src/transfer/` | The export and import commands, and the whole-server backup `.zip` |
| `server/src/discovery/` | The Server Cards and the AI Catalog |
| `server/src/test/` | Test helpers: a temp store, a test database, a fake OIDC provider, sign-in, tool results |
| `server/src/test/fixtures/` | An old data dir the bin's tests start on |
| `server/drizzle/` | The committed migrations, applied on boot |
| `shared/src/` | One schema module per concept (skill, skill name, workspace, settings, skill source, prompt, backup, slug), request bodies (`api.ts`), limits (`defaults.ts`) and the one order names and text are sorted in (`order.ts`) |
| `app/src/routes/` | One file per page, TanStack Router's file-based routes |
| `app/src/components/domain/` | The app's own components, by concept: `auth/`, `backup/`, `skill/`, `skill/editor/`, `workspace/` |
| `app/src/components/layouts/` | The app's page frame and the sign-in gate |
| `app/src/components/ui/` | Primitives from shadcn/ui and cubeui, with no app logic |
| `app/src/components/` | Vendored cubeui shells (the files at its root) |
| `app/src/lib/` | The GraphQL client and operations, TanStack Query hooks, the session, live updates, helpers |
| `app/src/storybook/` | The stories' mock server, fixtures and providers |
| `app/src/test/` | Fixtures and helpers for the jsdom tests |
| `site/src/` | The site's pages, layouts, data and assets |
| `integrations/claude-code/mcp-skills/` | The Claude Code plugin that runs the prompt hook, its options passed on as flags |
| `integrations/opencode/mcp-skills/` | The OpenCode plugin: searches over `fetch` as the prompt hook does, with no dependencies, or runs the hook when given a `command` |
| `.claude-plugin/` | The Claude Code plugin marketplace this repo is (`marketplace.json`) |
| `bench/disk-vs-mcp/` | A Python benchmark of skills on disk against skills over MCP, and the reports behind the site's page |
| `.claude/skills/cubeui/` | Vendored notes on the cubeui components, for agents |

## Architecture invariants

| Invariant | Enforced by |
|---|---|
| Relative imports in `server/` and `shared/` shall name `.ts` files, which `tsc` rewrites to `.js` in `server/dist/`. | `tsconfig.base.json` (`NodeNext`, `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`), run by `npm run check:types` |
| `/graphql` shall generate reads only; every write is a hand-written resolver that calls `ConfigStore`. | `server/src/graphql/build-schema.ts::createSchema` (`features` all off); a generated field would have no rule and fail `server/src/graphql/permissions.test.ts` |
| The deployed entry shall load PGlite only when `DATABASE_URL=local`. | `server/src/index.test.ts` |
| Every table shall have a UUIDv7 id, time-zoned timestamps and an index for every foreign key. | `server/src/db/schema-conventions.test.ts` |
| The migrations in `server/drizzle/` shall match the tables. | `.github/workflows/ci.yml` (job `postgres`: `npm run db:generate` writes nothing) |
| The Postgres major shall be one across compose, CI and the tested version. | `server/src/db/postgres-version.test.ts` |
| Every answer a story mocks shall fit the schema the server prints. | `app/src/storybook/mock-api.ts` |
| Every `/graphql` operation the app sends shall stay within the server's limits at the app's page sizes. | `server/src/graphql/app-operations.test.ts` |

## Entry points

| Entry | Starts or exposes |
|---|---|
| `server/src/index.ts` | The deployed server (Docker, `npm start`); needs `DATABASE_URL` |
| `server/src/cli.ts` | The `mcp-skills` bin: stdio bridged to the local daemon, `serve`, `daemon start\|stop\|status`, `export`, `import` |
| `server/src/skills.ts` | The deployed server's `export` and `import` commands |
| `server/src/hook.ts` | The `mcp-skills-hook` bin, a `UserPromptSubmit` hook; its own bin because `server/src/cli.ts` loads the whole server first |
| `integrations/claude-code/mcp-skills/hooks/run.mjs`, `integrations/opencode/mcp-skills/index.js` | The plugins: Claude Code's runs `mcp-skills-hook`; OpenCode's searches itself over `fetch` |
| `app/src/main.tsx` | The web app |
| `site/eleventy.config.js` | The docs site build |
| `/mcp`, `/mcp/w/<slug>` | MCP endpoints (`server/src/gateway/skill-doors.ts::SkillDoors`, routed by `server/src/gateway/routes.ts::createMcpRouter`) |
| `/graphql` | Everything the web app and scripts do but files (`server/src/graphql/handler.ts`) |
| `/api/skills` | Uploads, file reads and the `.zip` export, by skill id (`server/src/api/file-routes.ts`) |
| `/api/transfer`, `/local/skills` | The transfer commands' routes (`server/src/transfer/router.ts`) |
| `/api/backup`, `/local/backup` | Backup and restore (`server/src/transfer/backup-routes.ts`) |
| `/api/auth` | Only the two redirects of a sign-in (`server/src/http/app.ts`) |
| `/healthz` | Health, 503 while the database does not answer (`server/src/http/health.ts`) |
| `/.well-known/ai-catalog.json`, `<endpoint>/server-card` | Public discovery documents (`server/src/discovery/endpoints.ts`) |

## Outside systems

| System | Direction | Through |
|---|---|---|
| Postgres 18+ | Read and write | `server/src/db/postgres.ts` |
| PGlite | Read and write, in-process | `server/src/db/pglite.ts` |
| Git repos | Outbound: shallow fetch, no shell | `server/src/sources/git-fetch.ts` |
| OpenID Connect provider | Outbound discovery and token calls; inbound redirects | `server/src/auth/better-auth.ts` |
| Local network (mDNS) | Outbound announcement, opt-in | `server/src/http/serve.ts` (`@cubicecho/mcp-discovery/mdns`) |

## Generated and vendored

Not edited by hand.

| Path | Made by | In git |
|---|---|---|
| `server/__generated__/` | `npm run codegen` (`server/src/graphql/write-schema.ts`) | No |
| `app/src/__generated__/` | `npm run codegen` (`app/codegen.ts`) | No |
| `app/src/routeTree.gen.ts` | TanStack Router's Vite plugin, on `npm run dev:app` or a build | Yes: `npm run check:types` runs before any build makes it |
| `server/drizzle/` | `npm run db:generate`, from `server/src/db/tables/` | Yes: migrations are applied on boot |
| `server/src/gateway/__snapshots__/` | Vitest, `npx vitest run -u` | Yes: the snapshots are the tests' expectations |
| `server/dist/`, `app/dist/`, `app/storybook-static/`, `site/_site/` | `npm run build`, `npm run build-storybook`, the site's `npm run build` | No |
| `bench/disk-vs-mcp/results/` | The benchmark's `run.py`, given that folder | No |
| `app/src/components/ui/`, the root files of `app/src/components/`, `app/cubeui-*.css` and the listed `app/src/lib/` files | Vendored from shadcn/ui and cubeui; the list is the last override in `biome.json` | Yes |
| `.claude/skills/cubeui/` | Vendored with cubeui | Yes |

None of the generated paths in git is marked `linguist-generated` yet: there is no
`.gitattributes`.

## Deployment

| Environment | Runs on | Released by |
|---|---|---|
| Docker image | `ghcr.io/cubicecho/mcp-skills-manager` and Docker Hub `vantreeseba/mcp-skills-manager`, with Postgres by `docker-compose.yml`, or alone on PGlite by `docker-compose.local.yml` | semantic-release on `main` after CI passes (`.github/workflows/release.yml`, `.releaserc.json`), which tags the version and pushes the image |
| `mcp-skills` and `mcp-skills-hook` bins | Node 26+ on a person's computer, from a built checkout (the root `package.json` `bin`) | The same release; no npm publish (`npmPublish: false`) |
| Claude Code plugin | Installed from this repo as a marketplace (`.claude-plugin/marketplace.json`) | Whatever is on `main`; check it with `claude plugin validate .` |
| Docs site | GitHub Pages, `https://cubicecho.github.io/mcp-skills-manager/` | `.github/workflows/pages.yml` on a push to `main` that changes `site/` |
