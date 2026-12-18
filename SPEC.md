# SPEC — Skill-management roadmap

Enhancements from the skill-management review. The ones that shipped are checked
off; the rest are scoped todos for future work. Effort tags: `(S)` small, `(M)` medium, `(L)`
large. ⭐ marks the highest-leverage picks.

## Shipped

- [x] **E1 · The standard backend** (#36) — skills, their files and versions,
      workspaces, settings and usage in a database: Postgres 18 for the server,
      PGlite for the `mcp-skills` command. The first start imports what an older
      version kept as files — since removed; the deployed server keeps nothing on
      disk, and `DATABASE_URL=local` runs the embedded PGlite in one container. GraphQL in place of the REST API, with plain HTTP
      left for files. People sign in through OpenID Connect and agents send API
      keys, in place of one bearer token. `export` and `import` move skills to
      and from ordinary `SKILL.md` folders, and `SKILLS_EXPORT_DIR` keeps one
      such folder a one-way copy on its own (#59). Not done: a search in the
      database (#42).
- [x] **B3 · Version history + diff + revert** — every save keeps the version
      before it (100 per skill); the web UI compares one with the present and
      restores it as a new version. An edit based on a version since changed is
      refused, and the UI shows both sides to keep one.
- [x] **B0 · Surface the `authoringEnabled` toggle in Settings** — control the
      global agent-authoring flag from the UI.
- [x] **A1 · Search, filter, and sort the skill list** — free-text search plus
      scope/format/tag filters and name/updated/most-used sorting.
- [x] **A2 · Tags / categories** — normalized `tags` frontmatter, round-tripped
      through the schema, API, MCP catalogue, and the editor; drives the
      list filter.
- [x] **B1 · Usage analytics** ⭐ — per-skill load count + last-used timestamp,
      kept in the database, surfaced as
      list columns and a "most used" sort.
- [x] **B6 · `search_skills` MCP tool** — full-text search over skill name,
      description, tags, and body (plus a tag filter) for agents, returning the
      body-less catalogue shape.
- [x] **C1 · `skill://` resource metadata (Tier 1)** — resource listings now
      carry `size` on bundled files, `annotations.lastModified` (= `updatedAt`)
      and `annotations.audience: ["assistant"]`, and unknown resources return the
      spec's resource-not-found error with the URI as its `data` (code `-32002`
      until SDK 2, which answers `-32602` on every revision, as the 2026-07-28
      spec requires).
- [x] **C2 · Live resource updates over stdio (Tier 2)** — the long-lived stdio
      server advertises `resources.listChanged` + `subscribe` and pushes
      `notifications/resources/list_changed` (and `resources/updated` for
      subscribed URIs) when a skill changes. Wired via
      the `ConfigStore` `change` event. The HTTP route omits it by default (a
      stateless server can't push); C3 below extends the same push to HTTP behind
      an opt-in stateful mode.

- [x] **D1 · Skill prompts** — each `prompts/<name>.md` in a `dir` skill is
      served as the MCP prompt `<name>` (`prompts/list`, `prompts/get`) on every
      endpoint that serves the skill, so a client can start a skill from a slash
      command. Optional frontmatter declares `description` and `arguments`;
      `{{argument}}` placeholders in the body are substituted and the result is
      returned as one user message. Two skills with the same prompt name: the
      first by sorted name keeps the bare name, later ones are `<skill>__<name>`.
      `prompts.listChanged` is advertised only with live updates.
      Not done: the web UI treats a prompt file as any other supporting file, and
      prompt arguments have no completions.

## Theme A — Better management UX

- [ ] **A3 · "Preview as the agent sees it"** *(S)* — Show the exact
      `renderSkill` output (body + metadata footer + bundled-file footer) and
      the `list_skills` catalogue entry in the editor. Demystifies what actually
      reaches the model.
- [ ] **A4 · Clone a skill + manage workspace membership from the skill page**
      *(S)* — Duplicate-as-starting-point, and a "Workspaces" checklist on the
      skill so it can be added to / removed from workspaces without opening each
      workspace.

## Theme B — Better agent self-improvement

- [ ] **B2 · Draft / review queue for agent-authored skills** *(M)* ⭐ — Agents
      author into `draft: true` (served only to the author's endpoint, or not at
      all) and a human approves/publishes in the UI. Human-in-the-loop
      governance — the safe way to leave `authoringEnabled` on.
- [ ] **B4 · Authoring guardrails** *(M)* — Per-workspace authoring toggle (today
      it's global-only), "protected" skills agents can't edit/delete, and an
      audit log of who-created/edited-what. (Subsumes the earlier "B7 · workspace
      authoring tools" idea — per-workspace control lands here.)
- [ ] **B5 · An authoring guide the agent actually reads + create-time
      templates** *(S–M)* — A built-in meta-skill / scaffolded template so
      self-authored skills follow good structure (clear description, when-to-use,
      ref-file splitting). Improves the *quality* of self-improvement, not just
      the mechanics.

## Theme C — MCP resource conformance

Gaps between our `skill://` resource surface and the [MCP 2025-06-18 Resources
spec](https://modelcontextprotocol.io/specification/2025-06-18/server/resources).
Tier 1 (metadata) and Tier 2 (stdio live updates) shipped above; the rest:

- [x] **C3 · Live resource updates over HTTP** — opt-in (`settings.httpLiveUpdates`,
      default off; always on for the daemon). `/mcp` is served through two
      mcp-host doors built from one factory (`SkillDoors` in
      `gateway/skill-doors.ts`): a stateless one, and a live one with
      `legacy: 'sessions'` that keeps a session per 2025-era client
      (`Mcp-Session-Id`). The setting is read per request to pick the door, so the
      toggle needs no restart. A store change is pushed through the live door:
      list changes by mcp-host's `notify` to 2025 sessions and to modern clients'
      `subscriptions/listen` streams, and `resources/updated` to each session that
      subscribed to the URI. A session is usable only by the credential that
      opened it, and closes on DELETE, on that credential's revocation, on
      shutdown or after its idle timeout.
- [x] **C4 · Resource templates + argument completion** — `resources/templates/list`
      advertises two RFC 6570 templates (`skill://{name}` and, when file reads are
      wired, `skill://{name}/{+path}` — reserved expansion so nested paths keep their
      `/`), and a `completion/complete` handler autocompletes skill names for `{name}`
      and a skill's bundled-file paths for `{+path}` (scoped by the `name` already
      chosen via completion `context`). The `completions` capability is declared.
- [x] **C5 · `resources/list` pagination** — the resource list honors the
      `cursor` / `nextCursor` protocol, paging at 100 resources with opaque
      base64url offset cursors (stateless-safe); a malformed cursor is a clean
      `InvalidParams` (-32602).
- [x] **C6 · Resource `title` + URI-encoding round-trip fix** — an optional
      human-readable `title` (from frontmatter, distinct from the slug `name`)
      rides the resource listing, and bundled-file path segments are
      percent-encoded when building the advertised `skill://<name>/<path>` URI so
      it round-trips through the `decodeURIComponent` read path for filenames
      containing `%`, spaces, etc.
