---
status: accepted
date: 2026-12-05
decision-makers: vantreeseba
---

# Discovery is public: the documents and a key-less server/discover pass the guards

## Context and Problem Statement

Tools such as mcp-router find servers by mDNS and then ask what each one is, by Server Card, AI
Catalog or a 2026-07-28 `server/discover` request (`e915174`, `3233d32`). A client cannot have a key
before it knows the server exists. The first exemption let any body with that method through,
2025-era ones included, which could reach a live session (`8bc12ba`).

## Considered Options

| Option | Why not |
|---|---|
| Serve the documents ahead of the guards, and let through only a single key-less 2026-07-28 `server/discover` POST | Chosen |
| Require a key for discovery | Nothing could find the server without being given its URL and a key first |
| Exempt any `server/discover` | A 2025-era discover reached the legacy path |

## Decision Outcome

Chosen option: "public discovery, narrowly", because what is said is what a card says: names,
versions and capabilities, never a credential. `server/src/http/app.ts` mounts the discovery
middleware before the guards; `server/src/auth/discover.ts::letDiscoverThrough` asks mcp-host's
`isKeylessDiscover`, after `express.json`. Such a request reaches only the door, never a live
session, and a workspace that is not served is a bare 404 that names no other. mDNS stays opt-in
(`lanAdvertise`).

### Consequences

* Good, because a router on the network links the server with no setup.
* Bad, because anyone who reaches the server learns its endpoint and enabled workspace names.
