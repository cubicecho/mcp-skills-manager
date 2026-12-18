---
status: accepted
date: 2026-10-04
decision-makers: vantreeseba
---

# Git sync happens on request, and agents may sync but never link

## Context and Problem Statement

A skill can follow a folder in a git repo (`688e998`). Fetching changes the skill's content, runs
the `git` CLI against an outside host, and the repo URL is written into exports and served to
agents. Agents later needed to bring a linked skill up to date themselves (`e5ff2bd`).

## Considered Options

| Option | Why not |
|---|---|
| Sync only when asked (the operator, or an agent with `sync_skill`); only the operator links, relinks or unlinks; URLs are https or SSH with no credentials | Chosen |
| Sync on a timer | Content changes under agents with nobody asking; a schedule to configure and a host to poll |
| Let agents link | An agent could point a skill at any repo and pull in what it holds |

## Decision Outcome

Chosen option: "manual sync", because content changes only when someone asks, through the store
like any other save (a version is kept). `server/src/sources/git-fetch.ts` fetches without a shell;
`requireSyncable` in `server/src/gateway/authoring-tools.ts` limits agents to served, linked,
writable skills; `shared/src/skill-source.ts::gitSourceSchema` refuses URLs with credentials,
because the URL travels with the skill.

### Consequences

* Good, because nothing changes a skill unasked, and no secret is exported.
* Bad, because a linked skill is as old as its last sync; private repos need SSH keys on the host.
* Revisit if people ask for scheduled sync.
