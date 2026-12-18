---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# Every write goes through ConfigStore, and GraphQL generates no write

## Context and Problem Statement

`/graphql` is generated from the tables by `@vantreeseba/drizzle-graphql`, which can also generate
inserts, updates and deletes. The store does more than write a row: it keeps the version before a
save, refuses stale edits, keeps the copy in memory every endpoint reads, orders writes, and
announces each change for live updates (issue #36).

## Considered Options

| Option | Why not |
|---|---|
| Generate reads only; hand-write every mutation to call `ConfigStore` | Chosen |
| Generate writes too | A generated write goes around the store, and with it versions, guards, the copy in memory and live updates |

## Decision Outcome

Chosen option: "reads generated, writes hand-written", because the store is the one owner of state
([domain model](../domain-model.md), Invariants). `server/src/graphql/build-schema.ts::createSchema`
turns every generated write off; the operator's writes are parsed and checked once in
`server/src/api/actions.ts`, which the GraphQL resolvers and the file routes both call; the MCP
authoring tools call the same store with guards of their own.

### Consequences

* Good, because one set of rules covers every door.
* Bad, because each new write needs a resolver, an action and permission rule by hand.
* Revisit if the generator can route writes through the store.
