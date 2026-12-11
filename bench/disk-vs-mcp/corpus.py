"""The skill catalogue for the disk-vs-MCP benchmark.

Eight target skills hold a made-up company's house rules (Acme), which no model can know, so a task only passes when
its skill was found and followed. Each target has a confuser: a near-miss skill on the same subject for another
context, which a session has to pass over. Distractors are generic filler that only grow the catalogue.

    python3 corpus.py <out dir> <size>     # writes <size> skills as <name>/SKILL.md folders (size >= 16)
"""

import itertools
import json
import pathlib
import random
import sys

SEED = 7  # fixed, so every arm and every rerun sees the same catalogue

TARGETS = {
    "release-notes": (
        "Acme's release notes format for product releases: version heading, the three fixed sections, contributor "
        "handles and the generator footer. Use whenever writing or editing release notes for an Acme product release.",
        """# Release notes

Every Acme product release gets notes in this exact shape, because the release bot parses them.

1. The heading is `## vMAJOR.MINOR.PATCH — YYYY-MM-DD` (an em dash between version and date).
2. Then exactly three sections, in this order: `### Highlights`, `### Fixes`, `### Upgrade notes`. Keep a section with
   nothing in it and write `- None.` under it.
3. Every bullet ends with the contributor's handle in parentheses: `- Faster search (@mira)`.
4. The last line is the footer `<!-- generated-by: relnotes -->`. The bot skips notes without it.

Never use Keep a Changelog headings (Added, Changed, Removed) here: those are for the SDK changelogs.
""",
    ),
    "commit-messages": (
        "How Acme writes git commit messages in its product monorepo: the [AREA] prefix, the 60-character subject, "
        "and the Ticket and Risk trailers. Use whenever writing, reviewing or fixing a commit message for Acme work.",
        """# Commit messages

The product monorepo's merge queue reads these, so the shape is strict.

- Subject: `[AREA] Imperative summary`, where AREA is one of `API`, `WEB`, `OPS`, `DOCS`. At most 60 characters in all,
  no trailing period.
- A blank line, then a body wrapped at 72 that says why, not what.
- Two trailers at the end, each on its own line:
  - `Ticket: ACME-<number>`
  - `Risk: low`, `Risk: medium` or `Risk: high` (high when a migration or a public API changes).

Not Conventional Commits (`feat(scope): …`): those are only for the open-source SDK repos.
""",
    ),
    "api-errors": (
        "Acme's HTTP API error response contract: status codes, the error envelope with code, message, retryable and "
        "docs link. Use whenever an Acme service returns an error, validates a request, or a handler needs error responses.",
        """# API errors

Every Acme HTTP service answers errors with one envelope, so clients can handle them in one place.

```json
{ "error": { "code": "E_QUANTITY_TOO_LOW", "message": "Quantity must be at least 1.", "retryable": false,
             "docs": "https://errors.acme.dev/E_QUANTITY_TOO_LOW" } }
```

- `code` is `E_` plus SCREAMING_SNAKE_CASE, and the `docs` link is `https://errors.acme.dev/<code>`.
- `retryable` is always present: `true` only for timeouts and 503s.
- Status codes: validation failures are **422**, never 400. 400 is only for a body that is not valid JSON. 404 for a
  missing resource, 409 for a version conflict.
""",
    ),
    "feature-flags": (
        "Acme's feature flag naming and registration: the ff.team.yyyymm.slug name, the owner and expires fields in "
        "flags.yaml, and the 90-day limit. Use whenever adding, naming, extending or removing an Acme feature flag.",
        """# Feature flags

Flags live in `flags.yaml` at the repo root. A flag nobody owns becomes permanent, so every flag says who and until when.

- Name: `ff.<team>.<yyyymm>.<slug>`, where `<yyyymm>` is the month it was added and `<slug>` is kebab-case.
  Example: `ff.search.202611.fuzzy-matching`.
- Fields: `owner` (a team handle like `@team-search`), `expires` (an ISO date at most 90 days after today) and
  `description`.

```yaml
ff.search.202611.fuzzy-matching:
  owner: "@team-search"
  expires: 2027-02-01
  description: Fuzzy matching in the product search box.
```
""",
    ),
    "incident-report": (
        "Acme's incident report (postmortem) template: severity line, the six fixed sections, UTC timeline and the action "
        "items table. Use whenever writing up an outage, incident or postmortem for Acme.",
        """# Incident report

Write every Acme incident up in this template, so reports can be compared and their actions tracked.

The first line is `Severity: SEV-1` to `SEV-4`. Then these sections, as `##` headings, in order:

1. `## Summary`
2. `## Impact`
3. `## Timeline (UTC)`: one line per event, `HH:MM` in UTC.
4. `## Root cause`
5. `## What went well`
6. `## Action items`: a table with exactly the columns `Action | Owner | Due | Ticket`.

Blameless: name systems and decisions, never people, in Root cause.
""",
    ),
    "structured-logging": (
        "Acme's structured logging rules for TypeScript services: logger.event with a domain.past_tense_event name, "
        "trace_id on every event, never console.log. Use whenever adding, changing or reviewing logging in Acme code.",
        """# Structured logging

Acme services log events, not sentences, so they can be queried.

- Use `logger.event('<domain>.<event>', fields)` from `@acme/log`. Never `console.log`, `console.error` or a bare
  `logger.info('text')`.
- The event name is `<domain>.<snake_case_past_tense>`: `payment.capture_failed`, `order.created`.
- Every event's fields include `trace_id` (from `ctx.traceId`).
- Never log a full card number, email or token.

```ts
logger.event('order.created', { trace_id: ctx.traceId, order_id: order.id });
```
""",
    ),
    "docker-service": (
        "Acme's rules for a service in docker-compose: image pinned by digest, restart policy, read-only root, "
        "healthcheck and the com.acme owner and tier labels. Use whenever adding or editing a compose service for Acme.",
        """# Docker compose services

Every Acme compose service follows these, so ops can run any of them the same way.

- `image:` pinned by digest: `redis:7.4@sha256:<digest>` (a placeholder digest is fine in a draft).
- `restart: unless-stopped`
- `read_only: true`, with a `tmpfs` for any path it must write.
- A `healthcheck:` with `test`, `interval` and `retries`.
- Labels `com.acme.owner: <team>` and `com.acme.tier: 1|2|3`.
""",
    ),
    "sql-migrations": (
        "Acme's SQL migration rules: the V<timestamp>__name.sql file name, migrate:up and migrate:down sections, and "
        "expand-then-contract instead of renaming or dropping columns. Use whenever writing a database migration for Acme.",
        """# SQL migrations

Acme deploys run old and new code side by side, so a migration may never break the code that is still running.

- File name: `V<yyyymmddHHMM>__<snake_case_summary>.sql`.
- The file has a `-- migrate:up` section and a `-- migrate:down` section.
- **No `RENAME COLUMN` and no `DROP COLUMN` in the same release.** Expand, then contract: add the new column, backfill
  it, and leave the old one until a later migration removes it.
""",
    ),
}

CONFUSERS = {
    "sdk-changelog": "Keep a Changelog format (Added, Changed, Fixed, Removed) for Acme's open-source SDK repositories only. Not for product releases.",
    "conventional-commits-oss": "Conventional Commits (feat, fix, chore, with scopes) for commit messages in Acme's open-source SDK repositories only.",
    "graphql-errors": "Error handling in Acme's GraphQL gateway: errors array, extensions.code and partial data. Not for REST/HTTP services.",
    "experiment-flags": "A/B experiment configuration in the experimentation platform: variants, traffic split and metrics. Not for feature flags in flags.yaml.",
    "security-disclosure": "Responding to an external security vulnerability report: triage, CVE request, embargo and disclosure timeline.",
    "frontend-analytics": "Product analytics events in the web app: track() calls, event naming in Title Case and the tracking plan. Not for service logging.",
    "kubernetes-deployment": "Kubernetes Deployment manifests for Acme's production cluster: resources, probes, PodDisruptionBudget. Not for docker-compose.",
    "data-warehouse-models": "dbt models in Acme's data warehouse: staging and mart layers, naming, tests. Not for application database migrations.",
}

TECH = ["terraform", "kubernetes", "react", "vue", "svelte", "django", "rails", "spring", "go", "rust", "python", "kotlin",
        "swift", "flutter", "postgres", "mysql", "redis", "kafka", "graphql", "grpc", "nginx", "aws-lambda", "gcp", "azure",
        "ansible", "helm", "jest", "playwright", "webpack", "vite", "tailwind", "pandas", "airflow", "spark", "elastic",
        "prometheus", "grafana", "sentry", "stripe", "auth0"]
ASPECT = [("style", "code style and formatting conventions"), ("testing", "how to write and organize tests"),
          ("performance", "performance tuning checklist"), ("security", "security hardening checklist"),
          ("debugging", "how to debug common failures"), ("upgrade", "upgrading between major versions"),
          ("project-layout", "folder and module layout"), ("ci", "CI pipeline setup and caching")]
RULES = ["Prefer explicit configuration over defaults.", "Keep each change small and reviewable.",
         "Write a test that fails before the fix.", "Pin versions in lockfiles.", "Log the inputs of a failure, not secrets.",
         "Document every environment variable.", "Measure before optimizing.", "Fail fast on invalid configuration.",
         "Name things after what they mean, not how they work.", "Remove dead code in the same change."]


def distractors(count):
    rng = random.Random(SEED)
    combos = list(itertools.product(TECH, ASPECT))
    rng.shuffle(combos)
    out = {}
    for tech, (aspect, what) in combos[:count]:
        name = f"{tech}-{aspect}"
        title = f"{tech.replace('-', ' ').title()} {aspect.replace('-', ' ')}"
        description = f"{title}: {what} for {tech} projects. Use when working on {tech} {aspect.replace('-', ' ')}."
        body = f"# {title}\n\n{what.capitalize()} for {tech}.\n\n" + "\n".join(f"- {r}" for r in rng.sample(RULES, 4)) + "\n"
        out[name] = (description, body)
    return out


def catalogue(size):
    """The targets, the confusers, and enough distractors to make `size` skills."""
    skills = dict(TARGETS)
    skills.update({n: (d, f"# {n.replace('-', ' ').capitalize()}\n\n{d}\n") for n, d in CONFUSERS.items()})
    skills.update(distractors(size - len(skills)))
    return skills


def write(out, size):
    out = pathlib.Path(out)
    for name, (description, body) in catalogue(size).items():
        (out / name).mkdir(parents=True, exist_ok=True)
        # A JSON string is a valid double-quoted YAML scalar, so a description with ': ' in it stays one value.
        (out / name / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {json.dumps(description)}\n---\n\n{body}")


if __name__ == "__main__":
    write(sys.argv[1], int(sys.argv[2]))
