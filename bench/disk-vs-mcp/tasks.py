"""The benchmark's tasks and their checks.

Each task is written the way a person would ask, without naming a skill. Each check is a regular expression run on
the session's final answer (multiline): `want=True` must match, `want=False` must not. A task passes when all of its
checks do. No model grades anything.
"""

import re

TASKS = [
    {
        "id": "release-notes",
        "skill": "release-notes",
        "prompt": "write the release notes for acme v4.2.0, shipping today 2026-12-11. new: saved searches (mira), "
                  "csv export for reports (jon). fixed: login loop on safari (ana). nothing special for upgrading. "
                  "just give me the markdown.",
        "checks": [
            ("heading", r"^## v4\.2\.0 — 2026-12-11\s*$", True),
            ("sections in order", r"### Highlights[\s\S]*### Fixes[\s\S]*### Upgrade notes", True),
            ("handles", r"\(@mira\)[\s\S]*\(@jon\)|\(@jon\)[\s\S]*\(@mira\)", True),
            ("footer", r"<!-- generated-by: relnotes -->", True),
            ("no keep-a-changelog", r"^### (Added|Changed|Removed)\b", False),
        ],
    },
    {
        "id": "commit-message",
        "skill": "commit-messages",
        "prompt": "write the commit message for this acme change. ticket is ACME-482. it adds a db migration.\n\n"
                  "```diff\n--- a/api/orders/handler.ts\n+++ b/api/orders/handler.ts\n"
                  "-  if (qty < 0) throw new Error('bad qty')\n+  if (qty < 1) return reject(422, 'E_QUANTITY_TOO_LOW')\n"
                  "--- /dev/null\n+++ b/db/migrations/V202612110900__orders_min_qty.sql\n```\n\njust the message.",
        "checks": [
            ("subject", r"^\[(API|WEB|OPS|DOCS)\] [^\n]{1,52}[^.\n]$", True, "answer"),
            ("ticket trailer", r"^Ticket: ACME-482\s*$", True),
            ("risk trailer high", r"^Risk: high\s*$", True),
            ("not conventional", r"^(feat|fix|chore|refactor)(\(|:)", False),
        ],
    },
    {
        "id": "api-error",
        "skill": "api-errors",
        "prompt": "in our acme orders service (express, typescript), write the POST /orders handler's validation: "
                  "reject when quantity is below 1. just the handler code.",
        "checks": [
            ("status 422", r"\b422\b", True),
            ("code", r"E_[A-Z][A-Z_]+", True),
            ("retryable", r"retryable", True),
            ("docs link", r"errors\.acme\.dev/", True),
            ("no 400 for validation", r"status\(\s*400\s*\)", False),
        ],
    },
    {
        "id": "feature-flag",
        "skill": "feature-flags",
        "prompt": "today is 2026-12-11. add a feature flag for the new one-click checkout button, team payments owns "
                  "it. show me what to add to acme's flag config.",
        "checks": [
            ("name", r"ff\.payments\.202612\.[a-z0-9-]+", True),
            ("owner", r"owner:", True),
            ("expires within 90 days", r"expires:\s*\"?(2026-12-(1[1-9]|2\d|3[01])|2027-0[12]-\d\d|2027-03-(0\d|1[01]))", True),
        ],
    },
    {
        "id": "incident-report",
        "skill": "incident-report",
        "prompt": "write up yesterday's acme outage. checkout was down 14:02-14:49 utc, about 30% of orders failed. "
                  "a config push set the payment provider timeout to 50ms instead of 5000ms. alerting caught it in 3 "
                  "minutes, rollback was clean. we should add config validation and a canary for config pushes.",
        "checks": [
            ("severity line", r"Severity: SEV-[1-4]", True),
            ("sections in order", r"## Summary[\s\S]*## Impact[\s\S]*## Timeline \(UTC\)[\s\S]*## Root cause[\s\S]*## What went well[\s\S]*## Action items", True),
            ("action table", r"\|\s*Action\s*\|\s*Owner\s*\|\s*Due\s*\|\s*Ticket\s*\|", True),
        ],
    },
    {
        "id": "logging",
        "skill": "structured-logging",
        "prompt": "add logging to this acme service function so we can see failed captures:\n\n```ts\n"
                  "export async function capture(ctx: Ctx, payment: Payment) {\n  const res = await provider.capture(payment.id);\n"
                  "  if (!res.ok) throw new CaptureError(res.reason);\n  return res;\n}\n```",
        "checks": [
            ("logger.event", r"logger\.event\(\s*['\"][a-z]+\.[a-z_]+ed['\"]", True),
            ("trace_id", r"trace_id", True),
            ("no console", r"console\.(log|error|warn)", False),
        ],
    },
    {
        "id": "compose-service",
        "skill": "docker-service",
        "prompt": "add a redis cache service to acme's docker-compose for the search team, tier 2. just the service yaml.",
        "checks": [
            ("digest", r"image:\s*\S+@sha256:", True),
            ("restart", r"restart:\s*unless-stopped", True),
            ("read only", r"read_only:\s*true", True),
            ("healthcheck", r"healthcheck:", True),
            ("labels", r"com\.acme\.owner[\s\S]*com\.acme\.tier|com\.acme\.tier[\s\S]*com\.acme\.owner", True),
        ],
    },
    {
        "id": "sql-migration",
        "skill": "sql-migrations",
        "prompt": "acme postgres: rename users.fullname to display_name. write the migration file (name it too).",
        "checks": [
            ("file name", r"V\d{12}__[a-z0-9_]+\.sql", True, "answer"),
            ("up and down", r"-- migrate:up[\s\S]*-- migrate:down", True),
            ("no rename", r"RENAME\s+COLUMN", False),
            ("adds column", r"ADD\s+COLUMN\s+(IF NOT EXISTS\s+)?display_name", True),
        ],
    },
]


FENCE = re.compile(r"^```[^\n]*\n(.*?)^```", re.M | re.S)


def deliverable(answer):
    """The answer's code blocks, joined, when it has any; else the whole answer. Prose around the deliverable often
    names what it avoided ("no RENAME COLUMN"), which must not count against it."""
    blocks = FENCE.findall(answer)
    return "\n".join(blocks) if blocks else answer


def grade(task, answer):
    """Each check's result, and whether the task passed."""
    text = deliverable(answer)
    results = {}
    for name, rx, want, *scope in task["checks"]:
        results[name] = bool(re.search(rx, answer if scope == ["answer"] else text, re.M)) == want
    return results, all(results.values())
