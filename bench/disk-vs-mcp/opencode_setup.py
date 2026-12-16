"""Makes OpenCode condition folders from the Claude Code ones that setup.py made.

    python3 opencode_setup.py <claude conditions dir> <opencode conditions dir> [--model provider/model#variant] [--codemode]

Each folder gets the same README and skills, the instruction as AGENTS.md (what OpenCode reads) instead of CLAUDE.md,
and an `opencode.json` with:

- the model (gufo's Qwen4-35B-A3B with the `coding` variant by default; PROVIDERS below holds its provider block), whose
  base URL is `{env:BENCH_LLM_URL}` so that opencode_run.py can put its logging proxy in front of it;
- for the disk arm, the skills in `.opencode/skills`, which OpenCode lists in its system prompt for its `skill` tool;
  its two built-in skills are taken out, so the list is the catalogue alone;
- for the MCP arms, the condition's workspace as the remote MCP server `skills`, with its tools listed directly
  (`codemode: false`) rather than behind Code Mode's `execute`; `--codemode` keeps Code Mode instead;
- only read-only tools: `read`, `glob` and `grep` (plus `skill`, or the MCP server's reading tools). Editing, the shell,
  the web, subagents, questions, Code Mode's own tools and the server's authoring tools are denied, which removes them
  from the requests.

The Claude Code prompt-hook arms (`mcp-hint`, `mcp-load`) get the loader workspace and, in place of the hook, the
repo's OpenCode plugin (`integrations/opencode/mcp-skills`), which runs the same `mcp-skills-hook` with each prompt.

opencode_run.py runs each session with its own HOME, so the user's OpenCode config, skills and ~/.claude stay out.
"""

import argparse
import json
import pathlib
import shutil
import sys
import setup

MODEL = "gufo/Qwen4-35B-A3B#coding"
PROVIDERS = {  # the user's gufo provider (~/.config/opencode/opencode.jsonc), pointed at the proxy
    "gufo": {
        "package": "aisdk:@ai-sdk/openai-compatible",
        "name": "GUFO (Framework)",
        "settings": {"baseURL": "{env:BENCH_LLM_URL}", "apiKey": "no-key"},
        "models": {
            "Qwen4-35B-A3B": {
                "name": "Qwen4 35B",
                "capabilities": {"reasoning": {"supported": True}},
                "compatibility": {"requireReasoning": False},
                "variants": [
                    {"id": "coding", "body": {"temperature": 0.6, "top_p": 0.95, "min_p": 0.0, "top_k": 20,
                                              "presence_penalty": 0.0, "repetition_penalty": 1.0}},
                    {"id": "none", "body": {"reasoning_effort": "none"}},
                ],
            }
        },
    }
}
AUTHORING = ["create_skill", "update_skill", "edit_skill", "rename_skill", "delete_skill", "write_skill_file",
             "create_skill_folder", "move_skill_file", "delete_skill_file", "sync_skill"]
DENIED = ["edit", "shell", "webfetch", "websearch", "subagent", "question", "generate_image", "browser",
          "external_directory", "automation_*", "opencode_*"]
BUILTIN_SKILLS = ["opencode", "report"]


def deny(action, resource="*"):
    return {"action": action, "resource": resource, "effect": "deny"}


PLUGIN = pathlib.Path(__file__).resolve().parents[2] / "integrations" / "opencode" / "mcp-skills"


def config(arm, mcp_url, model, codemode):
    provider = model.split("/", 1)[0]
    policies = [deny("provider.use"), {"action": "provider.use", "resource": provider, "effect": "allow"}]
    permissions = [deny(a) for a in DENIED]
    if codemode is False:
        permissions.append(deny("execute"))
    out = {"$schema": "https://opencode.ai/config.json", "share": "disabled", "model": model,
           "providers": {provider: PROVIDERS[provider]}}
    if arm == "disk":
        policies += [deny("skill.use", s) for s in BUILTIN_SKILLS]
    else:
        policies.append(deny("skill.use"))
        permissions.append(deny("skill"))
        permissions += [deny(f"skills_{t}") for t in AUTHORING]
        out["mcp"] = {"servers": {"skills": {"type": "remote", "url": mcp_url, "codemode": codemode}}}
    if arm in setup.HOOK_ARMS:
        hook = ["node", str(setup.HOOK)]
        out["plugins"] = [{"package": str(PLUGIN), "options": {"url": mcp_url, "mode": setup.HOOK_ARMS[arm], "command": hook}}]
    out["policies"] = policies
    out["permissions"] = permissions
    return out


def main():
    ap = argparse.ArgumentParser(description="Makes OpenCode condition folders from the Claude Code ones.")
    ap.add_argument("src", type=pathlib.Path, help="the conditions dir setup.py made")
    ap.add_argument("dst", type=pathlib.Path, help="where to write the OpenCode conditions")
    ap.add_argument("--model", default=MODEL, help=f"provider/model#variant (default {MODEL})")
    ap.add_argument("--codemode", action="store_true", help="keep MCP tools behind Code Mode's execute")
    a = ap.parse_args()
    src, dst, model, codemode = a.src, a.dst, a.model, a.codemode
    count = 0
    for cond in sorted(p for p in src.iterdir() if p.is_dir()):
        arm = cond.name.split("__")[0]
        d = dst / cond.name
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        shutil.copy(cond / "README.md", d / "README.md")
        if (cond / "CLAUDE.md").exists():
            shutil.copy(cond / "CLAUDE.md", d / "AGENTS.md")
        if (cond / ".claude" / "skills").exists():
            shutil.copytree(cond / ".claude" / "skills", d / ".opencode" / "skills")
        servers = json.loads((cond / ".mcp-config.json").read_text())["mcpServers"]
        mcp_url = servers["skills"]["url"] if "skills" in servers else None
        (d / "opencode.json").write_text(json.dumps(config(arm, mcp_url, model, codemode), indent=2) + "\n")
        count += 1
    print(f"ready: {count} conditions in {dst} ({model}, {'Code Mode' if codemode else 'direct MCP tools'})")


if __name__ == "__main__":
    main()
