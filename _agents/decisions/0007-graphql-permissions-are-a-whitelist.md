---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# Every GraphQL field has a permission rule of its own

## Context and Problem Statement

`/graphql` grows by generation: a new table or column adds fields without anyone writing a
resolver. People, keys and anonymous callers must each reach a different set of fields, and keys
must never reach settings, keys, sessions or sign-in (`4ab3707`).

## Considered Options

| Option | Why not |
|---|---|
| graphql-casl rules per root field, `'*': deny`, with a test that every field has its own rule; sign-in tables never generated | Chosen |
| Check the caller in each resolver | Generated reads have no hand-written resolver to check in |
| Deny by default with no test | A new field would be silently unreachable, or silently opened by a wildcard |

## Decision Outcome

Chosen option: "a whitelist pinned by a test", because a field nobody thought about fails CI
instead of shipping open. Rules are `server/src/graphql/permissions.ts::permissions`; the test is
`server/src/graphql/permissions.test.ts`; the sign-in tables are `PRIVATE_TABLES` in
`server/src/graphql/build-schema.ts`. graphql-middleware does not wrap `subscribe`, so a
subscription checks its caller itself ([traps](../traps.md)).

### Consequences

* Good, because adding a field forces a decision about who may call it.
* Bad, because every new field needs a rule.
