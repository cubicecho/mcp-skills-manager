---
status: accepted
date: 2026-11-29
decision-makers: vantreeseba
---

# The stdio bin bridges to one local daemon that owns the data dir

## Context and Problem Statement

Each MCP client starts its own stdio process, and one person runs several clients at once. With
skills in an embedded database, only one process may open a data dir (`e25acbb`, issue #36).

## Considered Options

| Option | Why not |
|---|---|
| Each stdio session forwards to a local daemon, started on first use and shared, which owns the data dir (`@cubicecho/mcp-daemon`) | Chosen |
| Each stdio process opens the data dir | PGlite cannot be opened by two processes; sessions would fight for it |
| A stdio process per client, with no shared store | Changes in one client never reach another |

## Decision Outcome

Chosen option: "a shared daemon", because one process holds the database and every session sees
the same skills, with pushed updates. `server/src/cli.ts` is the bin; the daemon is the HTTP server
on 127.0.0.1 with live sessions, reached by a bridge token (`server/src/auth/bridge.ts`). A session
replaces a daemon of another version, and a database a newer version migrated is refused.

### Consequences

* Good, because sessions in every client share one store and the web app.
* Bad, because a background process outlives the sessions; `mcp-skills daemon stop` ends it.
