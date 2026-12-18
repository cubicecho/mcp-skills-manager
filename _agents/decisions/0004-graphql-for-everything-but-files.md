---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# GraphQL does everything but files, and file routes name a skill by id

## Context and Problem Statement

4.x had about 44 hand-written REST routes under `/api`. Moving to the database brought a GraphQL
API generated from the tables, and two APIs for the same writes would need the same rules twice.
Routes named a skill by name, so a request could reach a later skill that took the name of a
deleted or renamed one (`a105d34`).

## Considered Options

| Option | Why not |
|---|---|
| Remove REST; keep HTTP for what moves bytes, by skill id | Chosen |
| Keep REST beside GraphQL | Two doors with one set of rules each, and two clients to keep |
| Move uploads and downloads to GraphQL too | Bytes travel better as HTTP bodies than as base64 in JSON |

## Decision Outcome

Chosen option: "GraphQL, and HTTP for files", because one API for state keeps the rules in one
place, and an id never means a later skill of the same name. Uploading a skill or a file, reading
a file, the `.zip` export and the transfer and backup routes stay on `/api`, each behind
`requireCaller` (`server/src/http/app.ts`); only what makes a skill names it, in the body. An
unknown path under a backend prefix is a JSON 404.

### Consequences

* Good, because scripts and the web app use the same typed API.
* Bad, because it broke every 4.x REST client (major release 5, README "Upgrading").
