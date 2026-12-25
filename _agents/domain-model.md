# Domain model

What MCP Skills Manager is made of: its concepts, who may change them, and what always holds.
This file lives at `_agents/domain-model.md` and describes the code **as it is on this branch**.
Proposed changes go in the pull request that makes them, and are written in here by the commit
that makes them true. Use these terms, and only these, in code, tests, docs and reviews.

Code is named as a path from the repo root or as `path::Symbol`, never by a bare name, so tools
can follow each reference to the code.

## Purpose

A server that keeps skills and serves them to agents over MCP. Goals, users and non-goals are in
[vision.md](vision.md); where the code is, in [map.md](map.md).

## Flow

```mermaid
flowchart LR
  operator[Operator] -->|web app, GraphQL, file routes| store[ConfigStore]
  agent[Agent] -->|authoring tools| store
  repo[(Git repo)] -->|sync| store
  files[SKILL.md folders, .zip] -->|import, restore| store
  store --> skill[Skill + versions]
  store --> workspace[Workspace]
  skill --> endpoint[Endpoint]
  workspace --> endpoint
  endpoint -->|tools, resources, prompts| agent
  store -->|export, backup| files
```

- **Serve:** an agent connects to an endpoint, finds skills with `list_skills` and `search_skills`,
  and loads one as a tool, a resource or a prompt.
- **Author:** the operator (web app) or an agent (authoring tools) changes a skill; the store keeps
  the version before it and tells every endpoint.
- **Link:** the operator links a skill to a folder in a git repo; a sync replaces its content.
- **Move:** export and import carry skills as files; backup and restore carry the whole server.

Dependencies point inward: endpoints, GraphQL, the file routes and the transfer commands all
depend on `ConfigStore`; the store knows none of them and announces changes by its `change` event.

## Actors

Read from `server/src/graphql/permissions.ts::permissions`, `server/src/auth/access.ts::Access` and
the guards in `server/src/gateway/authoring-tools.ts`.

| Actor | Is | Reaches the system through | May change |
|---|---|---|---|
| Operator | A person signed in through an OpenID Connect provider | The web app: a session on `/graphql` and the file routes | Skills, workspaces, settings, their own API keys and sessions; read-only and git-linked skills' flags, name and membership |
| Admin | The first person to sign in (`server/src/auth/admin.ts::claimFirstAdmin`) | As an operator | Also how people sign in: pairing or unpairing a provider (`server/src/auth/admin.ts::mayChangeSignIn`) |
| Local admin | Whoever opens the web app on a trusted network or on this computer | `signInLocally` under `SECURE_LOCAL_NET` or `loopback` access | As an operator |
| Agent | An MCP client, the prompt hook, a script or the transfer commands, sending an API key | `/mcp` and workspace endpoints; `/graphql` and the file routes with a key | Skills and workspaces; never settings, keys, sessions or sign-in. Over MCP, only served skills that are neither read-only nor git-linked |
| Git repo | A folder in a remote repository a skill is linked to | A sync the operator or an agent asks for (`git` CLI, outbound) | The content of the one skill linked to it |
| The server | Its own start and timers | Boot, the store's first load, the mDNS advertiser | Migrations; the starter skill and workspace on an empty database; usage counts |

## Lifecycles

### Skill content

```mermaid
stateDiagram-v2
  [*] --> Saved: create or import, by operator or agent
  Saved --> Saved: edit, files change, sync, replace or restore — keeps the version before it
  Saved --> Refused: edit based on a version whose part it changes has changed since
  Refused --> Saved: retried on the present version
  Saved --> [*]: delete
```

Every content save is one transaction that keeps the version before it, up to
`server/src/core/defaults.ts::SKILL_VERSION_DEFAULTS` per skill; what made each version is a
`shared/src/skill.ts::SkillChange`. A restore is a new version, never a rewind. A rename and the
`global` and read-only flags make no version. Owner: `server/src/config/store.ts::ConfigStore`
(`changeContent`, `requireFresh`).

### Linked skill

```mermaid
stateDiagram-v2
  [*] --> Unlinked
  Unlinked --> Linked: link or import from git, by operator
  Linked --> Linked: sync replaces content, by operator or agent
  Linked --> Unlinked: unlink keeps the content, by operator
```

While linked, the content is locked: only a sync changes it. A sync keeps the local name,
`global` and read-only, so membership survives. Owner: `server/src/config/store.ts::ConfigStore`
(`linkSkillSource`, `syncSkill`, `unlinkSkillSource`) with `server/src/sources/skill-sync.ts::SkillSync`.

### Workspace

A workspace's `version` counts its changes. An edit or delete based on another version is refused;
adding a skill to it takes no version. Owner: `server/src/config/store.ts::ConfigStore`
(`lockFresh`, `addSkillToWorkspace`).

## Invariants

| Invariant | Enforced by |
|---|---|
| Every write to skills, workspaces and settings shall go through `ConfigStore`, one at a time in the order made. | `server/src/config/store.ts::ConfigStore` (`enqueue`); `server/src/graphql/build-schema.ts::createSchema` generates no write |
| When a content save happens, the store shall keep the version before it in the same transaction. | `server/src/config/store.ts::ConfigStore` (`changeContent`) |
| If an edit names a base version and the part it changes differs from that version's, then the store shall refuse it with 409 `stale_edit`. | `server/src/config/store.ts::ConfigStore` (`requireFresh`) |
| If a write that must make a file finds its path taken, then the store shall refuse it with 409 `path_exists`. | `server/src/config/store.ts::ConfigStore` (`writeSupportingFile`, `mustBeNew`) |
| If a workspace edit or delete names a version that is not the present one, then the store shall refuse it. | `server/src/config/store.ts::ConfigStore` (`lockFresh`) |
| The system shall accept only valid tool names (`^[a-z0-9][a-z0-9_-]*$`, at most 64) as skill names. | `shared/src/skill-name.ts::skillNameSchema` |
| When a skill is brought in under a name with dots, the system shall name it with underscores in their place. | `shared/src/skill-name.ts::importedSkillNameSchema` |
| The system shall accept only slugs (`^[a-z0-9][a-z0-9_-]*$`, at most 64) as workspace addresses. | `shared/src/slug.ts::slugSchema` |
| When a backup holds workspaces whose slugs have dots, the system shall restore them all, with underscores in place of the dots and a number where the slug is taken. | `server/src/transfer/backup.ts` (`withoutDottedSlugs`) |
| While a skill is linked to git, the operator's content actions shall answer 409. | `server/src/api/actions.ts` (`requireUnlinked`) |
| If an authoring tool would change a read-only or linked skill, or anything in its folder, then it shall refuse. | `server/src/gateway/authoring-tools.ts` (`requireWritable`) |
| If a workspace endpoint's authoring tool names a skill the workspace does not serve, then it shall refuse. | `server/src/gateway/authoring-tools.ts` (`requireServed`) |
| No authoring tool shall set or clear the read-only flag, or link, relink or unlink a skill. | `server/src/gateway/authoring-tools.ts` (no such tool; `sync_skill` checks `requireSyncable`) |
| A skill authored through a workspace endpoint shall be `global: false` and a member of that workspace, unless the call says otherwise. | `server/src/gateway/authoring-tools.ts` |
| The root `/mcp` shall serve only skills with `global` true. | `server/src/config/store.ts::ConfigStore` (`getGlobalSkills`) |
| When two served skills have a prompt of one name, the first by sorted name shall keep it and later ones shall be `<skill>__<name>`. | `server/src/gateway/skill-prompts.ts::listPromptRefs`, ordered by `shared/src/order.ts::byName` |
| A git repo URL shall be https or SSH, with no embedded credentials. | `shared/src/skill-source.ts::gitSourceSchema` |
| Every `/graphql` root field shall have a permission rule of its own. | `server/src/graphql/permissions.test.ts` |
| The sign-in tables shall never be generated into GraphQL. | `server/src/graphql/build-schema.ts` (`PRIVATE_TABLES`) |
| An API key shall never reach settings, keys, sessions or sign-in. | `server/src/graphql/permissions.ts::permissions` (`isPerson`, `isNoKey`) |
| Unknown frontmatter, workspace and settings keys shall survive a round trip. | `.passthrough()` in `shared/src/skill.ts::skillFrontmatterSchema`, `shared/src/workspace.ts::workspaceConfigSchema`, `shared/src/settings.ts::settingsFileSchema` |
| If a backup archive has no manifest of this format, then a restore shall refuse it. | `server/src/transfer/backup.ts::restoreBackupZip`, `shared/src/backup.ts::backupManifestSchema` |
| When the store first loads an empty database, it shall seed the starter skill and workspace once, never over one another server made. | `server/src/config/store.ts::ConfigStore` (`seedDefaults`, `unlessTaken`) |

## Glossary

### Skills

#### Skill

A Markdown document (instructions, a playbook, a reference) that agents load. It has a name, a
description, optional tags and a body. Owner: `shared/src/skill.ts::skillSchema`; stored as a
`skills` row (`server/src/db/tables/skills.ts`).

#### Skill name

The lowercase name a skill is known by, which is also its tool name and its address: letters, digits,
`-` and `_`. Owner: `shared/src/skill-name.ts::skillNameSchema`.

#### Format (flat file, directory)

How a skill is laid out as files: a single `<name>.md`, or a `<name>/SKILL.md` folder with
supporting files. Owner: `shared/src/skill.ts::skillFormatSchema` (`file`, `dir`).

#### Frontmatter

The YAML at the top of a skill's Markdown: `name`, `description` and any other keys, which are
kept. Owner: `shared/src/skill.ts::skillFrontmatterSchema`; known keys are columns, the rest ordered
`json` (`server/src/config/skill-content.ts`).

#### Supporting file

Any other file in a directory skill's folder, such as a reference or a script. The loaded skill
lists them. Owner: `shared/src/skill.ts::skillFileSchema`; rows in `skill_files`
(`server/src/db/tables/skill-files.ts`), as a tree in `server/src/config/skill-tree.ts`.

#### Skill prompt

A file in a skill's `prompts/` folder that clients offer as a slash command, with optional
arguments filled into its text. Owner: `shared/src/skill-prompt.ts::promptFrontmatterSchema`;
served by `server/src/gateway/skill-prompts.ts`.

#### Version

A saved state of a skill's content. Each save keeps the one before it, and any kept version can be
restored. Owner: `skill_versions` (`server/src/db/tables/skill-versions.ts`); a skill's `version`
number in `shared/src/skill.ts::skillSchema`.

#### Stale edit

A change based on a version that is no longer the present one, refused so it does not undo someone
else's change. Owner: `server/src/config/store.ts::ConfigStore` (`requireFresh`); the 409 code
`stale_edit`; the request field `baseVersion`.

#### Read-only

A flag that stops agents from changing a skill; people still can. Owner: frontmatter `readonly`,
`Skill.readOnly` in `shared/src/skill.ts::skillSchema`.

#### Global

Whether the root endpoint serves a skill. A skill an agent writes through a workspace endpoint is
not global. Owner: frontmatter `global`, `Skill.global`.

#### Tags

Words on a skill used to organize and filter the list. Owner: `Skill.tags` in
`shared/src/skill.ts::skillSchema`.

#### Git-linked skill (source, link)

A skill whose content comes from a folder in a git repo and changes only by a sync. Owner:
`shared/src/skill-source.ts::skillSourceSchema`; `skill_sources`
(`server/src/db/tables/skill-sources.ts`).

#### Sync

Fetching a linked skill's folder from its repo and making it the skill's content. Only on request.
Owner: `server/src/config/store.ts::ConfigStore` (`syncSkill`); the `sync_skill` tool.

#### Usage

How often and when each skill was last loaded. Owner:
`server/src/config/usage-tracker.ts::UsageTracker`; `shared/src/api.ts::skillUsageSchema`.

### Serving

#### Endpoint

An MCP address that serves a set of skills: `/mcp` for every global skill, or a workspace's.
Owner: `server/src/gateway/endpoint.ts::endpointDeps`, `server/src/gateway/skill-server.ts::createSkillServer`.

#### Workspace

A named set of skills served at its own endpoint, `/mcp/w/<slug>`, which can be turned off without
deleting it. Its slug follows the same rule as a skill name. Owner:
`shared/src/workspace.ts::workspaceConfigSchema`, `shared/src/slug.ts::slugSchema`; `workspaces` and
`workspace_skills` (`server/src/db/tables/`).

#### Tool mode (per-skill, loader)

How an endpoint offers skills as tools: one tool per skill, or one `load_skill` tool. Set for all,
and per workspace. Owner: `shared/src/settings.ts::skillToolModeSchema`.

#### Meta-tools

The tools on every endpoint that list and search skills: `list_skills`, `search_skills` and, in
loader mode, `load_skill`. Owner: `server/src/gateway/meta-tools.ts`.

#### Search

Finding skills, and the sections inside them, that match a query, best first. Owner:
`server/src/skills/search-index.ts::SkillSearchIndex`; sections from `server/src/skills/sections.ts`.

#### Clear match (`load_best`)

A search's best hit when it outranks the next by enough that `search_skills` returns the whole
skill with the results, counted as a load. Asked for per call, defaulted by `searchAutoLoad`.
Owner: `server/src/skills/search-index.ts::clearMatch`; `shared/src/settings.ts::settingsFileSchema`.

#### Loader instructions

The MCP `instructions` a loader endpoint sends, telling the agent to search it first. They name
nothing that changes, so a client's cached prompt survives an edit; on unless `loaderInstructions`
is off. Owner: `server/src/gateway/meta-tools.ts::serverInstructions`.

#### Prompt hook

The `mcp-skills-hook` bin: run by a coding agent on each prompt, it searches an endpoint with the
prompt and adds the best matches (`hint`), or also the clear match whole (`load`), to the context.
Packaged as Claude Code and OpenCode plugins. Owner: `server/src/hook/prompt-hook.ts::hookCommand`.

#### Skill resource

A skill or one of its files read by address, `skill://<name>` or `skill://<name>/<path>`. Owner:
`server/src/gateway/resource-uri.ts`.

#### Authoring tools

The MCP tools agents use to write skills (`create_skill`, `edit_skill`, `sync_skill` and the rest),
which a setting can turn off together or one by one. Owner:
`server/src/gateway/authoring-tools.ts`; `shared/src/settings.ts::authoringToolNameSchema`.

#### Live updates

Notices sent to a connected client when skills change. Always over stdio; over HTTP only when
the setting is on, to older (2025-era) clients in a session and to newer ones that listen for
them. Owner: `httpLiveUpdates` in `shared/src/settings.ts::settingsFileSchema`;
`server/src/gateway/skill-doors.ts::SkillDoors`.

#### Server Card and AI Catalog

Public documents that describe the server's endpoints so other tools can find them, never carrying
a credential. Owner: `server/src/discovery/endpoints.ts::discoveryEndpoints`.

#### Network advertising

Announcing the server on the local network over mDNS. Off by default. Owner: `lanAdvertise` in
`shared/src/settings.ts::settingsFileSchema`; started in `server/src/http/serve.ts::startServer`.

### Moving skills

#### Export and import

Writing skills out as ordinary `SKILL.md` folders or a `.zip`, and loading them back. Owner:
`server/src/transfer/commands.ts::runTransfer`; files by `server/src/config/skill-dir.ts`.

#### Backup and restore

The whole server as one `.zip`: skills and, by scope, workspaces and settings. Owner:
`shared/src/backup.ts`; `server/src/transfer/backup.ts::buildBackupZip`, `restoreBackupZip`.

#### Backup scope

What a backup carries: `skills`, `with-workspaces` or `all`. Owner:
`shared/src/backup.ts::backupScopeSchema`.

### Signing in

#### API key

A secret an agent or script sends to reach the server, shown once and revocable. Owner:
`server/src/auth/keys.ts`; better-auth's `apikeys` table. Keys start with `mcps_`.

#### Session

A signed-in person's credential, lasting 30 days, listed and ended under Settings. Owner:
`server/src/auth/sessions.ts`; better-auth's `sessions` table.

#### Sign-in provider (OIDC provider)

The OpenID Connect service people sign in through, paired by a setup URL or named in the
environment. Owner: `server/src/auth/better-auth.ts`; `sso_providers`.

#### Trusted network

A setting (`SECURE_LOCAL_NET`) under which whoever opens the web app is signed in and `/mcp` is
open. Owner: `server/src/auth/access.ts::Access`.

### Internals

#### ConfigStore

The one owner of state: every write goes through it, it keeps the copy everyone reads, and it
emits `change`. Owner: `server/src/config/store.ts::ConfigStore`.

#### Operator's actions

The parsing and checks for every write the operator makes, shared by GraphQL and the file routes.
Owner: `server/src/api/actions.ts`.

#### SkillVault

Where the export and import commands read and write skills: the store itself, or a running server
over its transfer routes. Owner: `server/src/transfer/vault.ts::SkillVault`.

#### Door

One of the two mcp-host handlers that answer `/mcp` and workspace endpoints: the stateless door,
and the live door, which keeps a session for each older client while live updates are on. Owner:
`server/src/gateway/skill-doors.ts::SkillDoors`.

#### Daemon and bridge

The local background server the `mcp-skills` bin starts, which owns the data dir, and the stdio
bridge each session uses to reach it. Owner: `server/src/cli.ts`, `server/src/auth/bridge.ts`;
`@cubicecho/mcp-daemon`.

#### Data dir

The bin's folder holding its local database and session secret, one per user. Owner:
`server/src/core/data-dir.ts::resolveDataDir`; locked by `server/src/db/data-dir-lock.ts::lockDataDir`.

#### Caller

Who a request comes from: a session, a key, the bridge, or nobody. Owner:
`server/src/auth/caller.ts::readCaller`.

## Explain test

Operators sign in through a sign-in provider, or on a trusted network, and write skills in the web
app; agents send an API key. Every write goes through the ConfigStore, which keeps a version of each
skill's content before it changes and refuses a stale edit. A skill is a flat file or a directory
with supporting files and skill prompts; it may be read-only to agents, global or not, and
git-linked, in which case only a sync changes it. Workspaces group skills; each workspace, and the
root for global skills, is an endpoint that offers skills as tools in a tool mode, as skill
resources and as prompts, with meta-tools to list and search them, and authoring tools for agents.
Export and import, and backup and restore, move skills and the server to and from files.
