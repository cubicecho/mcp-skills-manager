"""Sets up every condition of the benchmark.

    python3 setup.py <server url> <bearer token file> <conditions dir> [arm ...]

On the server: each catalogue's skills (workspace-scoped, so the root endpoint is unchanged) and one workspace per
catalogue size and skill tool mode. On disk: one working folder per condition, with the skills in `.claude/skills` for
the disk arm, the MCP config for the server arms, and the instruction in CLAUDE.md for the instructed conditions.

Keep the conditions dir out of Claude Code's own scratchpad: a CLAUDE.md under it is not loaded.
"""

import json
import pathlib
import shutil
import sys
import urllib.request

import corpus

SIZES = {"small": 20, "large": 200}
MODES = {"tools": "per-skill", "loader": "loader"}  # arm suffix -> the workspace's skillToolMode
INSTRUCTION = {
    "disk": "- **Always check your skills first.** At the start of any task, look for a skill that covers the work and "
            "load it before starting, even when the task looks small.\n",
    "mcp": "- **Always check the `skills` MCP server for relevant skills first.** At the start of any task, search it "
           "(`search_skills` or `list_skills`) for a skill that covers the work and load any that match before "
           "starting, even when the task looks small.\n",
}
# Hook arms: the loader workspace, plus a UserPromptSubmit hook (`mcp-skills hook`) that searches it with the prompt.
HOOK_ARMS = {"mcp-hint": "hint", "mcp-load": "load"}
ARMS = ("disk", "mcp-tools", "mcp-loader", *HOOK_ARMS)
HOOK = pathlib.Path(__file__).resolve().parents[2] / "server" / "src" / "hook.ts"
README = "# Acme product monorepo\n\nOrders, payments and search services, and the web app.\n"


def gql(url, token, query, variables=None):
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    req = urllib.request.Request(f"{url}/graphql", body, {"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
    answer = json.load(urllib.request.urlopen(req))
    if answer.get("errors"):
        raise RuntimeError(answer["errors"][0]["message"])
    return answer["data"]


def load_server(url, token):
    existing = {s["name"] for s in gql(url, token, "{ skills(limit: 500) { name } }")["skills"]}
    for name, (description, body) in corpus.catalogue(SIZES["large"]).items():
        if name in existing:
            continue
        gql(url, token, "mutation($i: CreateSkillInput!) { createSkill(input: $i) { name } }",
            {"i": {"name": name, "description": description, "body": body, "format": "dir", "global": False}})
    workspaces = {w["slug"] for w in gql(url, token, "{ workspaces(limit: 100) { slug } }")["workspaces"]}
    for size, count in SIZES.items():
        names = list(corpus.catalogue(count))
        for suffix, mode in MODES.items():
            slug = f"bench-{size}-{suffix}"
            if slug in workspaces:
                continue
            gql(url, token, "mutation($i: CreateWorkspaceInput!) { createWorkspace(input: $i) { slug } }",
                {"i": {"name": slug, "slug": slug, "skills": names, "skillToolMode": mode}})


def conditions(arms=ARMS):
    """Every condition of the given arms: (name, arm, size, instructed)."""
    for size in SIZES:
        for arm in arms:
            for instructed in (False, True):
                yield f"{arm}__{size}__{'instructed' if instructed else 'plain'}", arm, size, instructed


def workspace(arm, size):
    """The workspace an MCP arm is served."""
    return f"bench-{size}-{'tools' if arm == 'mcp-tools' else 'loader'}"


def make_dirs(url, root, arms=ARMS):
    root = pathlib.Path(root)
    for name, arm, size, instructed in conditions(arms):
        d = root / name
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        (d / "README.md").write_text(README)
        if arm == "disk":
            corpus.write(d / ".claude" / "skills", SIZES[size])
            config = {"mcpServers": {}}
        else:
            endpoint = f"{url}/mcp/w/{workspace(arm, size)}"
            config = {"mcpServers": {"skills": {"type": "http", "url": endpoint}}}
            if arm in HOOK_ARMS:
                hook = {"type": "command", "command": f"node {HOOK} --url {endpoint} --mode {HOOK_ARMS[arm]}"}
                settings = {"hooks": {"UserPromptSubmit": [{"hooks": [hook]}]}}
                (d / ".claude").mkdir()
                (d / ".claude" / "settings.json").write_text(json.dumps(settings, indent=2))
        (d / ".mcp-config.json").write_text(json.dumps(config))
        if instructed:
            (d / "CLAUDE.md").write_text("# Instructions\n\n" + INSTRUCTION["disk" if arm == "disk" else "mcp"])


if __name__ == "__main__":
    server, token_file, out, arms = sys.argv[1], sys.argv[2], sys.argv[3], tuple(sys.argv[4:]) or ARMS
    load_server(server, pathlib.Path(token_file).read_text().strip())
    make_dirs(server, out, arms)
    print("ready:", len(list(conditions(arms))), "conditions")
