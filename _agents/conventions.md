# Conventions

How MCP Skills Manager does things where the shared standards don't decide, or where it decides
differently. This file lives at `_agents/conventions.md`. `AGENTS.md` links to it, which makes
these the project's written rules: they override the `coding-standards` preferences for this
project.

## Exceptions to the shared standards

| Rule | This project instead | Why |
|---|---|---|
| P20 | Negates a logic check with `=== false`, never `!`, enforced by the Biome plugin `no-negation.grit` | The rule this repo adopted before P20 changed to `!`. Being removed in issue #61; until then, follow the plugin |
| P37 (gitignored by default) | `app/src/routeTree.gen.ts`, `server/drizzle/` and `server/src/gateway/__snapshots__/` are in git | Each is read before anything would rebuild it: type checks, boot migrations, test expectations ([map](map.md), Generated and vendored) |

## Dependencies

| Job | Use | Avoid | Why |
|---|---|---|---|
| Validation and request shapes | `zod`, as schemas in `shared/src/` with types inferred | Hand-written types for a shape; a second validator | `shared/` is the contract between server and app |
| Database | `drizzle-orm` `1.0.0-rc.5` (pinned by the root `overrides`), `pg`, `@electric-sql/pglite` | Raw SQL clients beside it, another ORM | [0003 — two database entry points](decisions/0003-two-database-entry-points.md) |
| GraphQL server | `graphql-yoga`, `@vantreeseba/drizzle-graphql` for reads, `@vantreeseba/graphql-casl` for rules | Generated writes; resolver-level auth checks | [0002](decisions/0002-every-write-goes-through-configstore.md), [0007](decisions/0007-graphql-permissions-are-a-whitelist.md) |
| MCP | `@cubicecho/mcp-host`; `@modelcontextprotocol/server` and `/node` only for what mcp-host does not re-export; `@modelcontextprotocol/client` only in tests and the prompt hook (`server/src/hook/`) | Importing SDK names mcp-host re-exports | [0005 — MCP through mcp-host](decisions/0005-mcp-through-mcp-host.md) |
| Sign-in | `better-auth` through `@cubicecho/server-kit/auth`, `@better-auth/api-key`, `@better-auth/sso`, `@cubicecho/better-auth-oidc-pairing`, moved together in the kit's range | Calling better-auth's REST routes; cookies | [0006 — credentials in headers only](decisions/0006-credentials-in-headers-only.md) |
| Discovery and mDNS | `@cubicecho/mcp-discovery` | `bonjour-service` directly | One implementation shared with mcp-router |
| Local daemon | `@cubicecho/mcp-daemon` | A daemon of our own | [0011](decisions/0011-stdio-bridges-to-a-local-daemon.md) |
| Search | `minisearch` | A second search library | [0012](decisions/0012-search-is-an-in-process-bm25-index.md) |
| Zip | `fflate` | Other zip libraries | Used by server, app and shared alike |
| YAML frontmatter | `yaml` | Another YAML parser | |
| Web app data | TanStack Query over the typed client in `app/src/lib/api.ts`; TanStack Router; TanStack Form | Raw `fetch` in components | |
| Web app UI | shadcn/ui and cubeui primitives in `app/src/components/ui/`, `lucide-react` icons, Tailwind | Another component kit | |
| Markdown preview | `react-markdown` with `remark-gfm` | Another Markdown renderer | |
| Tests | Vitest (node, jsdom, and Storybook stories in Chromium through Playwright), `supertest` for HTTP | Jest, another browser runner | |

## House rules

- Missing lookups and failures: throw an `HttpError` whose message says how to fix it
  (`server/src/core/errors.ts`); GraphQL turns it into `extensions.code`
  (`server/src/graphql/errors.ts`). An error is logged through `loggableError` ([traps](traps.md)).
- Defaults and limits: `server/src/core/defaults.ts`, `shared/src/defaults.ts` (shared with the
  app), `app/src/lib/defaults.ts`; facts in `server/src/core/consts.ts` and `server/src/db/consts.ts`.
- Live changes: the store's `change` event, carried to the app by the `stateChanged` subscription.
- Shared shapes live in `shared/src/`; the app imports them from `@mcp-skills/shared`.
- Server test helpers live in `server/src/test/`; story fixtures in `app/src/storybook/fixtures.ts`;
  jsdom fixtures in `app/src/test/`.
- The app's GraphQL operations are in `app/src/lib/operations.graphql`; query keys in
  `app/src/lib/query-keys.ts`, invalidated after every mutation.
- Every app-owned component and route has a story beside it, which is a test (AGENTS.md, "Stories
  are tests").
