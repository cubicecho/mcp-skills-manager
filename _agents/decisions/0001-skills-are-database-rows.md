---
status: accepted
date: 2026-11-30
decision-makers: vantreeseba
---

# Skills are database rows, and nothing reads or watches skill files

## Context and Problem Statement

Through 4.x, skills were folders of `SKILL.md` and supporting files under `DATA_DIR/skills`, and
`ConfigStore` watched them, with settings and workspaces as JSON beside them. Version history,
refusing stale edits and one store shared by every writer were hard to build on files that anyone
could change underneath the server (issue #36).

## Considered Options

| Option | Why not |
|---|---|
| Keep skills, files, folders and metadata in the database; no hand edits | Chosen |
| Keep skills on disk and the rest in the database | No transaction across a save and its version; the watcher and folder swaps stay |
| Keep everything on disk | No version history or stale-edit check without building a database on files |

## Decision Outcome

Chosen option: "skills in the database", because a save, the version before it and the stale-edit
check then happen in one transaction (`server/src/config/store.ts::ConfigStore`), and the UI, the
API, MCP and git sync all change skills through the same store. Export and import
(`server/src/transfer/`) are how skills become files again.

### Consequences

* Good, because every write is versioned and checked, and the web app sees every change live.
* Good, because a deployed server writes nothing to disk.
* Bad, because editing a skill's file does nothing; people coming from 4.x must import their
  skills, and a PGlite store is an opaque folder.
* Revisit if skills must be edited as files in place; a one-way export to a folder is the
  intended answer (issue #59).
