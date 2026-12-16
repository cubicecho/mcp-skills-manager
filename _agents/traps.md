# Traps

Things in MCP Skills Manager that have already caught someone. This file lives at
`_agents/traps.md`. Read the entries for the area you are about to change. When the code is fixed
so a trap can no longer happen, remove its entry.

## A subscription is not guarded by its permission rule

- **Symptom:** a new `Subscription` field streams changes to a caller with no session or key,
  although `server/src/graphql/permissions.ts` gives it a rule.
- **Cause:** graphql-middleware wraps a field's `resolve`, not its `subscribe`. The rule is asked
  about each event sent, not about opening the stream.
- **Avoid it by:** checking the caller in the field's `subscribe` itself, as
  `server/src/graphql/resolvers.ts::subscribeToChanges` does, and following the credential so the
  stream ends when it is revoked.
- **Where:** `server/src/graphql/resolvers.ts::subscribeToChanges`, `server/src/graphql/permissions.ts::permissions` ·
  Tracked as: #72

## Yoga's request signal is not the platform's AbortSignal

- **Symptom:** a subscription throws, or never lets go of a client that left, on some Node
  versions.
- **Cause:** graphql-yoga's `request.signal` is not always the platform's own `AbortSignal`, and
  `AbortSignal.any` refuses one that is not (`3784f82`).
- **Avoid it by:** making an `AbortController` of your own and aborting it from the request
  signal's `abort` event, as `subscribeToChanges` does. Don't pass the request's signal to
  `AbortSignal.any`.
- **Where:** `server/src/graphql/resolvers.ts::subscribeToChanges`

## A logged error can carry a token or a skill's body

- **Symptom:** a session token, an API key or a skill's content in the server's log.
- **Cause:** a failed database query carries its values, and Postgres's detail can quote the whole
  row; better-auth wraps errors with that as their cause (`f562dc5`, `609348e`).
- **Avoid it by:** logging every caught error through `server/src/core/errors.ts::loggableError`,
  and better-auth through `server/src/auth/log.ts::logAuth`. Never log a request body.
- **Where:** `server/src/core/errors.ts::loggableError`, `server/src/auth/log.ts`,
  `server/src/gateway/routes.ts::createSkillDoor` (still logs `errorMessage` raw) · The CI `boot`
  job fails when a secret it made appears in the log (`.github/workflows/ci.yml`) · Tracked as: #74

## Two orders for names give two answers to which skill keeps a name

- **Symptom:** of two skills whose names differ only in `.`, `-` or `_`, one keeps the bare tool or
  prompt name in one place and the other elsewhere.
- **Cause:** names were sorted in code-unit order in one place and with `localeCompare` in
  another (`86b0b65`).
- **Avoid it by:** ordering skills, tool names, prompt names and file paths on the server only with
  `server/src/skills/skill-name.ts::byName` (or its `ORDER_LOCALE`). A bare `sort()` is safe only
  where the order decides nothing, such as comparing two sets.
- **Where:** `server/src/skills/skill-name.ts::byName`, `server/src/skills/skill-view.ts::skillToolNames`,
  `server/src/gateway/skill-prompts.ts::listPromptRefs` · Tracked as: #75
