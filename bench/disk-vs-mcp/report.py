"""Works out each run's result and timings, and writes them as CSV.

    python3 report.py <results dir>

Writes <results>/runs.csv (one row per run) and <results>/conditions.csv (one row per condition), and prints the
conditions as a Markdown table.

- passed: every check of the task held (tasks.py).
- found: the run loaded the task's skill: the Skill tool, the skill's own MCP tool, load_skill, read_skill_file of its
  SKILL.md, or a Read of its SKILL.md.
- confused: the run loaded the near-miss skill for the task's subject (corpus.CONFUSERS).
- wall_s: from launching `claude -p` to its exit, start-up and MCP connection included; duration_s is the session's
  own figure, from its first request to its answer.
- time_to_skill_s: from the start of the run to the call that loaded the task's skill.
- startup_tokens: the context of the run's first model request (input, cache read and cache write), before any tool
  ran: what the session pays for its tool list, skill list and instructions.
"""

import csv
import datetime
import json
import pathlib
import statistics
import sys

import corpus
from tasks import TASKS, grade

TASK_BY_ID = {t["id"]: t for t in TASKS}
CONFUSER_FOR = dict(zip(corpus.TARGETS, corpus.CONFUSERS))  # both are in subject order


def iso(ts):
    return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


def loads_skill(name, inp, skill):
    tool = name.removeprefix("mcp__skills__")
    return ((name == "Skill" and inp.get("skill") == skill)
            or (name.startswith("mcp__skills__") and tool.replace("_", "-") == skill.replace("_", "-"))
            or (tool == "load_skill" and inp.get("name") == skill)
            or (tool == "read_skill_file" and inp.get("skill") == skill and inp.get("path", "SKILL.md") == "SKILL.md")
            or (name == "Read" and inp.get("file_path", "").endswith(f"/skills/{skill}/SKILL.md")))


def parse(path):
    task_id, cond, rep = path.stem.split("__", 1)[0], *path.stem.split("__", 1)[1].rsplit("__", 1)
    arm, size, instr = cond.split("__")
    task = TASK_BY_ID[task_id]
    start, end, result, timeout, startup = None, None, None, False, None
    calls, t_skill, calls_before, confused = 0, None, None, False
    for line in path.read_text().splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        kind = d.get("type")
        if kind == "bench_start":
            start = d["at"]
        elif kind == "bench_end":
            end = d["at"]
        elif kind == "bench_timeout":
            timeout = True
        elif kind == "result":
            result = d
        elif kind == "assistant":
            usage = d["message"].get("usage") or {}
            if startup is None and usage:
                startup = usage.get("input_tokens", 0) + usage.get("cache_read_input_tokens", 0) + usage.get("cache_creation_input_tokens", 0)
            for c in d["message"]["content"]:
                if c.get("type") != "tool_use":
                    continue
                if t_skill is None and loads_skill(c["name"], c["input"], task["skill"]):
                    t_skill, calls_before = iso(d["timestamp"]) - start, calls
                if loads_skill(c["name"], c["input"], CONFUSER_FOR[task["skill"]]):
                    confused = True
                calls += 1
    answer = (result or {}).get("result") or ""
    checks, passed = grade(task, answer)
    usage = (result or {}).get("usage") or {}
    return {
        "task": task_id, "arm": arm, "catalogue": size, "instruction": instr, "rep": int(rep),
        "passed": int(passed), "checks_passed": sum(checks.values()), "checks": len(checks),
        "failed_checks": "; ".join(k for k, v in checks.items() if not v),
        "found": int(t_skill is not None), "confused": int(confused),
        "time_to_skill_s": round(t_skill, 1) if t_skill is not None else "",
        "calls_before_skill": calls_before if calls_before is not None else "",
        "wall_s": round(end - start, 1),
        "duration_s": round(((result or {}).get("duration_ms") or 0) / 1000, 1), "timeout": int(timeout),
        "cost_usd": round((result or {}).get("total_cost_usd") or 0, 4), "turns": (result or {}).get("num_turns") or 0,
        "tool_calls": calls, "startup_tokens": startup or 0,
        "input_tokens": usage.get("input_tokens", 0) + usage.get("cache_read_input_tokens", 0) + usage.get("cache_creation_input_tokens", 0),
        "output_tokens": usage.get("output_tokens", 0),
    }


def mean(rows, key):
    values = [r[key] for r in rows if r[key] != ""]
    return round(statistics.mean(values), 2) if values else ""


def summarize(rows):
    groups = {}
    for r in rows:
        groups.setdefault((r["arm"], r["catalogue"], r["instruction"]), []).append(r)
    out = []
    for (arm, size, instr), rs in sorted(groups.items()):
        out.append({
            "arm": arm, "catalogue": size, "instruction": instr, "runs": len(rs),
            "pass_rate": round(100 * mean(rs, "passed"), 1), "found_rate": round(100 * mean(rs, "found"), 1),
            "confused_rate": round(100 * mean(rs, "confused"), 1),
            "mean_time_to_skill_s": mean(rs, "time_to_skill_s"), "mean_wall_s": mean(rs, "wall_s"), "median_wall_s": round(statistics.median(r["wall_s"] for r in rs), 1),
            "mean_duration_s": mean(rs, "duration_s"),
            "mean_cost_usd": mean(rs, "cost_usd"), "mean_startup_tokens": round(mean(rs, "startup_tokens")),
            "mean_input_tokens": round(mean(rs, "input_tokens")), "mean_tool_calls": mean(rs, "tool_calls"),
            "timeouts": sum(r["timeout"] for r in rs),
        })
    return out


def write(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def main():
    results = pathlib.Path(sys.argv[1])
    rows = [parse(p) for p in sorted((results / "runs").glob("*.jsonl")) if '"type": "bench_end"' in p.read_text()]
    conds = summarize(rows)
    write(results / "runs.csv", rows)
    write(results / "conditions.csv", conds)
    cols = list(conds[0])
    print("| " + " | ".join(cols) + " |\n|" + "---|" * len(cols))
    for c in conds:
        print("| " + " | ".join(str(c[k]) for k in cols) + " |")


if __name__ == "__main__":
    main()
