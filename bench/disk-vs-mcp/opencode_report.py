"""Works out each OpenCode run's result and timings, and writes them as CSV.

    python3 opencode_report.py <results dir>

Writes <results>/runs.csv (one row per run), <results>/turns.csv (one row per model request) and
<results>/conditions.csv (one row per condition), and prints the conditions as a Markdown table. Grading is report.py's:
the same checks of tasks.py on the final answer.

Per run, from OpenCode's events:
- passed, found, confused: as in report.py. A skill counts as found when the `skill` tool, its own MCP tool,
  load_skill, read_skill_file or a read of its SKILL.md loaded it, or when any tool's output carried its body.
- wall_s: from launching `opencode run` to its exit; startup_s: from launching it to its first model request (boot
  and MCP connection); time_to_skill_s: to the call that loaded the task's skill.

Per run, from the proxy's log of each model request (turns are the requests that offered tools: the agent's own):
- turns, model_s (the turns' time, summed), other_s (wall_s less model_s: start-up, tools, MCP).
- first_prompt_tokens, first_ttft_s: the first request's prompt (system prompt, tool list, skill list and the task) and
  the seconds to its first token, reasoning included. That is what the mode costs before the agent does anything.
- mean_ttft_s, mean_turn_s, mean_prompt_tokens: per turn.
- processed_tokens, cached_tokens: prompt tokens the server ran, and reused from its cache (llama.cpp's prompt_n and
  cache_n). On a cold run (the default) nothing is reused.
- pp_tok_s, gen_tok_s: prompt processing and generation speed, from the server's own timings.
- max_queue_ms: the longest a request waited for the server (gufo's queue_ms); anything but a few ms means the model
  was busy with someone else and the timings are off.
"""

import json
import pathlib
import statistics
import sys

from report import CONFUSER_FOR, marker, mean, write
from tasks import TASKS, grade

TASK_BY_ID = {t["id"]: t for t in TASKS}


def loads_skill(tool, inp, skill):
    mcp = tool.removeprefix("skills_")
    return ((tool == "skill" and inp.get("id") == skill)
            or (tool.startswith("skills_") and mcp.replace("_", "-") == skill.replace("_", "-"))
            or (mcp == "load_skill" and inp.get("name") == skill)
            or (mcp == "read_skill_file" and inp.get("skill") == skill and inp.get("path", "SKILL.md") == "SKILL.md")
            or (tool == "read" and str(inp.get("path") or inp.get("filePath") or "").endswith(f"/skills/{skill}/SKILL.md")))


def events(path):
    for line in path.read_text().splitlines():
        try:
            yield json.loads(line)
        except ValueError:
            continue


def requests(path):
    log = path.with_suffix(".llm.jsonl")
    if log.exists() is False:
        return []
    return [r for r in (json.loads(line) for line in log.read_text().splitlines() if line.strip()) if r["tools"]]


def ratio(num, den):
    return round(num / den, 1) if den else ""


def parse(path):
    task_id, cond, rep = path.stem.split("__", 1)[0], *path.stem.split("__", 1)[1].rsplit("__", 1)
    arm, size, instr = cond.split("__")
    task = TASK_BY_ID[task_id]
    target, confuser, mark = task["skill"], CONFUSER_FOR[task["skill"]], marker(task["skill"])
    start, end, cold, timeout, errors = None, None, None, False, []
    calls, t_skill, calls_before, confused, texts = 0, None, None, False, {}
    for d in events(path):
        kind, part = d.get("type"), d.get("part") or {}
        if kind == "bench_start":
            start, cold = d["at"], d.get("cold")
        elif kind == "bench_end":
            end = d["at"]
        elif kind == "bench_timeout":
            timeout = True
        elif kind == "error":
            errors.append(str(d.get("error"))[:200])
        elif kind == "text":
            texts.setdefault(part.get("messageID"), []).append(part.get("text") or "")
        elif kind == "tool_use":
            state = part.get("state") or {}
            tool, inp = part.get("tool") or "", state.get("input") or {}
            output = json.dumps(state.get("output") or "")
            at = ((state.get("time") or {}).get("start") or d["timestamp"]) / 1000
            if t_skill is None and (loads_skill(tool, inp, target) or (mark and json.dumps(mark)[1:-1] in output)):
                t_skill, calls_before = at - start, calls
            if loads_skill(tool, inp, confuser):
                confused = True
            calls += 1
    answer = "\n".join(list(texts.values())[-1]) if texts else ""
    checks, passed = grade(task, answer)
    reqs = requests(path)
    req1 = path.with_suffix(".req1.json")
    if mark and reqs and req1.exists() and json.dumps(mark)[1:-1] in req1.read_text():
        at = reqs[0]["at"] - start  # the prompt plugin put the skill in the first prompt
        if t_skill is None or at < t_skill:
            t_skill, calls_before = at, 0
    turns = []
    for i, r in enumerate(reqs, 1):
        t, u = r.get("timings") or {}, r.get("usage") or {}
        prompt = u.get("prompt_tokens") or 0
        cached = t.get("cache_n", u.get("cached_tokens", 0)) or 0
        turns.append({
            "run": path.stem, "arm": arm, "catalogue": size, "instruction": instr, "turn": i,
            "at_s": round(r["at"] - start, 2), "tools": r["tools"], "messages": r["messages"],
            "prompt_tokens": prompt, "processed_tokens": t.get("prompt_n", prompt - cached), "cached_tokens": cached,
            "ttft_s": r["ttft_s"], "turn_s": r["end_s"], "prompt_ms": round(t.get("prompt_ms") or 0),
            "output_tokens": u.get("completion_tokens") or t.get("predicted_n") or 0,
            "reasoning_tokens": (u.get("completion_tokens_details") or {}).get("reasoning_tokens", 0),
            "predicted_ms": round(t.get("predicted_ms") or 0), "queue_ms": round(t.get("server_queue_ms") or 0),
        })
    model_s = sum(t["turn_s"] for t in turns)
    wall = end - start
    row = {
        "task": task_id, "arm": arm, "catalogue": size, "instruction": instr, "rep": int(rep),
        "cold": int(bool(cold)), "passed": int(passed), "checks_passed": sum(checks.values()), "checks": len(checks),
        "failed_checks": "; ".join(k for k, v in checks.items() if v is False),
        "found": int(t_skill is not None), "confused": int(confused),
        "time_to_skill_s": round(t_skill, 1) if t_skill is not None else "",
        "calls_before_skill": calls_before if calls_before is not None else "",
        "wall_s": round(wall, 1), "startup_s": round(reqs[0]["at"] - start, 1) if reqs else "",
        "timeout": int(timeout), "errors": " | ".join(errors), "tool_calls": calls, "turns": len(turns),
        "model_s": round(model_s, 1), "other_s": round(wall - model_s, 1),
        "first_prompt_tokens": turns[0]["prompt_tokens"] if turns else "",
        "first_ttft_s": turns[0]["ttft_s"] if turns else "",
        "mean_ttft_s": round(statistics.mean(t["ttft_s"] for t in turns), 2) if turns else "",
        "mean_turn_s": round(model_s / len(turns), 2) if turns else "",
        "mean_prompt_tokens": round(statistics.mean(t["prompt_tokens"] for t in turns)) if turns else "",
        "prompt_tokens": sum(t["prompt_tokens"] for t in turns),
        "processed_tokens": sum(t["processed_tokens"] for t in turns),
        "cached_tokens": sum(t["cached_tokens"] for t in turns),
        "output_tokens": sum(t["output_tokens"] for t in turns),
        "reasoning_tokens": sum(t["reasoning_tokens"] for t in turns),
        "pp_tok_s": ratio(1000 * sum(t["processed_tokens"] for t in turns), sum(t["prompt_ms"] for t in turns)),
        "gen_tok_s": ratio(1000 * sum(t["output_tokens"] for t in turns), sum(t["predicted_ms"] for t in turns)),
        "max_queue_ms": max((t["queue_ms"] for t in turns), default=""),
        "ttft_per_turn_s": " ".join(str(t["ttft_s"]) for t in turns),
        "prompt_tokens_per_turn": " ".join(str(t["prompt_tokens"]) for t in turns),
    }
    return row, turns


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
            "mean_wall_s": mean(rs, "wall_s"), "median_wall_s": round(statistics.median(r["wall_s"] for r in rs), 1),
            "mean_startup_s": mean(rs, "startup_s"), "mean_time_to_skill_s": mean(rs, "time_to_skill_s"),
            "mean_turns": mean(rs, "turns"), "mean_tool_calls": mean(rs, "tool_calls"),
            "mean_model_s": mean(rs, "model_s"), "mean_turn_s": mean(rs, "mean_turn_s"),
            "first_prompt_tokens": mean(rs, "first_prompt_tokens"), "first_ttft_s": mean(rs, "first_ttft_s"),
            "mean_ttft_s": mean(rs, "mean_ttft_s"), "mean_prompt_tokens": mean(rs, "mean_prompt_tokens"),
            "mean_processed_tokens": mean(rs, "processed_tokens"), "mean_cached_tokens": mean(rs, "cached_tokens"),
            "pp_tok_s": mean(rs, "pp_tok_s"), "gen_tok_s": mean(rs, "gen_tok_s"),
            "max_queue_ms": max((r["max_queue_ms"] for r in rs if r["max_queue_ms"] != ""), default=""),
            "timeouts": sum(r["timeout"] for r in rs),
        })
    return out


def main():
    results = pathlib.Path(sys.argv[1])
    paths = [p for p in sorted((results / "runs").glob("*.jsonl")) if p.name.endswith(".llm.jsonl") is False]
    parsed = [parse(p) for p in paths if '"type": "bench_end"' in p.read_text()]
    rows, turns = [r for r, _ in parsed], [t for _, ts in parsed for t in ts]
    conds = summarize(rows)
    write(results / "runs.csv", rows)
    write(results / "conditions.csv", conds)
    if turns:
        write(results / "turns.csv", turns)
    cols = list(conds[0])
    print("| " + " | ".join(cols) + " |\n|" + "---|" * len(cols))
    for c in conds:
        print("| " + " | ".join(str(c[k]) for k in cols) + " |")


if __name__ == "__main__":
    main()
