---
status: accepted
date: 2026-10-01
decision-makers: vantreeseba
---

# Read-only and git-linked locks stop agents, not the operator

## Context and Problem Statement

Operators wanted to protect some skills from agents that author over MCP (`1d3ef65`), and a
git-linked skill's content must only change by a sync (`688e998`). The operator still needs to
fix, rename or delete such a skill.

## Considered Options

| Option | Why not |
|---|---|
| Check read-only in the MCP authoring tools only; lock linked content in both the tools and the operator's content actions, leaving flags, rename and delete to the operator | Chosen |
| Enforce read-only in `ConfigStore` | The operator could no longer edit a skill they protected without unprotecting it first |
| Let an agent set or clear the flag | An agent could unprotect what it was protected from |

## Decision Outcome

Chosen option: "locks for agents in the MCP layer", because the flag is about what agents may do,
and the operator is trusted. `server/src/gateway/authoring-tools.ts` (`requireWritable`) refuses a
read-only or linked skill and its whole folder; `server/src/api/actions.ts` (`requireUnlinked`)
answers 409 to the operator's content actions on a linked skill; no authoring tool sets or clears
the flag. The store's mutators stay unrestricted.

### Consequences

* Good, because protection never gets in the operator's way.
* Bad, because a new door for agents must add the guards itself; the store will not.
