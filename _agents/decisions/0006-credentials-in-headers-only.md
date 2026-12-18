---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# Credentials come in headers only, and a foreign Origin is refused first

## Context and Problem Statement

4.x had one bearer token. Sign-in for people (OpenID Connect) and API keys for agents replaced it
(`4ab3707`). A cookie is sent by the browser on any page's request, so any web page could spend
one, and the server also listens on `localhost`, where a page or a rebound DNS name can reach it.

## Considered Options

| Option | Why not |
|---|---|
| Sessions and keys in `Authorization` (a key may be in `x-api-key`); never read a cookie; refuse a foreign `Origin`, and a foreign `Host` where nobody signs in | Chosen |
| better-auth's cookie sessions and REST routes | Any page could spend the cookie; CSRF defences on every write |

## Decision Outcome

Chosen option: "headers only", because a credential a page cannot send for you needs no CSRF
defence. `server/src/auth/caller.ts::readCaller` reads only headers (a bearer starting `mcps_` is a
key, any other a session); `server/src/auth/access.ts::createOriginGuard` runs before every route;
better-auth's REST routes are not mounted but for the two redirects of a sign-in. Live updates in
the web app go over `fetch`, since an `EventSource` cannot send a header and a session never goes
in a URL (`app/src/lib/live-updates.ts`).

### Consequences

* Good, because DNS rebinding and cross-site requests are refused at the door.
* Bad, because `APP_URL` must be the address people open the server at, or the web app is refused.
* Bad, because the web app holds its session itself (`app/src/lib/session.ts`).
