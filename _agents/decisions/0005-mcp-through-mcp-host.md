---
status: accepted
date: 2026-12-05
decision-makers: vantreeseba
---

# MCP is served through one mcp-host door, per request by default

## Context and Problem Statement

MCP's 2026-07-28 revision is served per request and adds `server/discover`, which mDNS discovery
now relies on; clients of the 2025 revisions are still in use. Other cubicecho servers serve MCP
through `@cubicecho/mcp-host`. A per-session server keeps state on one process and costs memory
for clients that never subscribe (`3233d32`, `712f908`).

## Considered Options

| Option | Why not |
|---|---|
| One mcp-host door: 2026-07-28 requests per request, 2025-era ones without sessions; stateful sessions only with `httpLiveUpdates` or on the daemon | Chosen |
| The MCP SDK's own handler and transports, per request | Each cubicecho server would keep its own copy of the routing |
| Stateful sessions for every client | Session state for clients that never use push |

## Decision Outcome

Chosen option: "one mcp-host door", because one factory builds the skill server for any revision,
and push is paid for only where someone asked for it. Since issue #63 the opt-in sessions are
mcp-host's own too: `server/src/gateway/skill-doors.ts::SkillDoors` builds a stateless door and a
live door (`legacy: 'sessions'`) from the one factory, and serves through the live one while
`httpLiveUpdates` is on, and always on the local daemon, so stdio sessions keep pushed updates.
SDK names are imported from mcp-host.

### Consequences

* Good, because both revisions are tested together (`BOTH_ERAS` from `@cubicecho/mcp-host/testing`).
* Bad, because HTTP clients get live updates only when the setting is on.
* Revisited in issue #63: mcp-host's legacy sessions replaced the hand-written session manager.
