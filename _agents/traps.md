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
- **Where:** `server/src/core/errors.ts::loggableError`, `server/src/auth/log.ts` · Biome's
  `raw-error-log.grit` refuses a raw `errorMessage(err)` in a log call · The CI `boot` job fails
  when a secret it made appears in the log (`.github/workflows/ci.yml`)

## A route's search can hold values its type rules out

- **Symptom:** `/skills/<name>?edit=no` opens the editor, although `validateSearch` leaves `edit` out
  unless it is true and `useSearch()` types it `boolean | undefined`.
- **Cause:** TanStack Router merges what `validateSearch` returns over the raw search, so a key it
  leaves out keeps the raw value from the URL.
- **Avoid it by:** treating a key `validateSearch` may leave out as unknown where `useSearch()` is
  read: compare with `true` itself, with a reasoned `biome-ignore`, as `SkillPage` does.
- **Where:** `app/src/routes/skills.$name.tsx::SkillPage` · The story `IgnoresAnUnknownEditValue`
  in `app/src/routes/skills.$name.stories.tsx` fails without the comparison
