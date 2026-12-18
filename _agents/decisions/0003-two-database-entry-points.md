---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# Postgres for the deployed server, PGlite for the bin, and no fallback between them

## Context and Problem Statement

A deployed server is shared and must be backed up and run like any service; the `mcp-skills` bin
must work on one computer with nothing installed. Both need the same tables and migrations
(issue #36, following the `cubicecho_backend` standard).

## Considered Options

| Option | Why not |
|---|---|
| Two entry points: `server/src/index.ts` requires `DATABASE_URL` (a Postgres 18+ URL, or `local` for PGlite); `server/src/cli.ts` always opens PGlite in its data dir | Chosen |
| Fall back to PGlite when `DATABASE_URL` is missing | A misconfigured server would start on an empty database beside the real one |
| The bin reads `DATABASE_URL` too | An agent may run in a project that sets its own `DATABASE_URL` |

## Decision Outcome

Chosen option: "two entry points, never a fallback", because a server that starts on the wrong
database loses writes silently, while one that refuses to start says why. PGlite's Postgres major
is pinned to the one compose deploys (`server/src/db/postgres-version.test.ts`), as it holds
people's data, and a database migrated by a newer version is refused
(`server/src/db/database.ts::requireKnownMigrations`).

### Consequences

* Good, because one schema, one set of migrations and one SQL dialect serve both.
* Bad, because the Docker image needs Postgres, or `DATABASE_URL=local` stated on purpose.
* Bad, because one process holds a PGlite data dir at a time (`server/src/db/data-dir-lock.ts`).
* Revisit if PGlite's major cannot follow the deployed Postgres.
