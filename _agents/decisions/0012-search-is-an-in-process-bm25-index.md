---
status: accepted
date: 2026-11-15
decision-makers: vantreeseba
---

# Search is an in-process MiniSearch BM25 index over sections

## Context and Problem Statement

`search_skills` kept a skill only when every query word was a substring of its metadata or body,
unranked, and never looked at supporting files (`f70c56c`). Agents need the best skills first, and
the section that matched, across bodies and reference files. The server must also run on PGlite.

## Considered Options

| Option | Why not |
|---|---|
| A MiniSearch BM25 index in memory over metadata and heading-split sections of the body and text files, shared by all endpoints | Chosen |
| Postgres full-text search | Not decided yet; must work the same on PGlite (issue #42) |
| Keep the substring match | No ranking, no supporting files, no sections |

## Decision Outcome

Chosen option: "MiniSearch BM25", because it ranks by section with no database feature, and the
store already holds every skill in memory. It is `server/src/skills/search-index.ts::SkillSearchIndex`,
one per store (`server/src/gateway/endpoint.ts`), narrowed to the served skills per search and
re-indexed when the store replaces a skill. A skill with every word verbatim still ranks, after a
bonus, so old literal searches keep working. Issue #36 kept it when skills moved to the database.

### Consequences

* Good, because search runs the same on Postgres and PGlite, with no migration.
* Bad, because the index lives in memory and is rebuilt on start.
* Revisit with issue #42.
