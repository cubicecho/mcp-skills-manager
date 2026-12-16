"""Runs every task in every OpenCode condition and records what happened, with each model request's timings.

    python3 opencode_run.py <conditions dir> <results dir> <reps> [parallel] [--upstream URL] [--warm]
                            [--task id,...] [--cond name,...]

The conditions are opencode_setup.py's. Each run is one headless `opencode run --standalone --format json --auto` in a
condition's folder, with a HOME of its own under <results>/home, so only that folder's opencode.json, AGENTS.md and
skills apply. The model is reached through llm_proxy.py, started here: the folder's base URL is `{env:BENCH_LLM_URL}`,
set per run to the proxy with the run's name as its tag.

Kept per run, in <results>/runs: <task>__<condition>__<rep>.jsonl (OpenCode's JSON events, with the wall-clock start
and end written around them), .llm.jsonl (one line per model request: time to first token, prompt tokens, the server's
own timings) and .req1.json (the first request whole: system prompt and tool list). A rerun skips the runs that
finished; `opencode_report.py` works it all out.

parallel defaults to 1: runs sharing one local model would queue on it and distort every timing.

The proxy sends `cache_prompt: false`, so the server processes each request's whole prompt and its time to first token
follows the prompt's size, as on a cold start. `--warm` lets llama.cpp reuse what it has cached instead, as in
everyday use; the server then reports what it reused (cache_n), so the report can tell them apart.
"""

import argparse
import concurrent.futures as cf
import json
import os
import pathlib
import signal
import subprocess
import time

import llm_proxy
from tasks import TASKS

UPSTREAM = "http://framework.lan:13306/v1"  # gufo: the user's llama.cpp-based server
TIMEOUT_S = 600  # the tasks are short answers: a run past 10 minutes has gone wrong


def run(cond_dir, out, task, port, home, cold):
    env = dict(os.environ, HOME=str(home), BENCH_LLM_URL=f"http://127.0.0.1:{port}/{out.stem}/v1",
               OPENCODE_DISABLE_AUTOUPDATE="1")
    for k in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG",
              "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT"):
        env.pop(k, None)
    cmd = ["opencode", "run", "--standalone", "--format", "json", "--auto", "--title", out.stem, "--", task["prompt"]]
    for stale in (out.with_suffix(".llm.jsonl"), out.with_suffix(".req1.json")):
        stale.unlink(missing_ok=True)
    start = time.time()
    with open(out, "w") as f:
        f.write(json.dumps({"type": "bench_start", "at": start, "cold": cold}) + "\n")
        f.flush()
        proc = subprocess.Popen(cmd, cwd=cond_dir, env=env, stdout=f, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            proc.wait(timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)  # the standalone server is a child of its own
            proc.wait()
            f.write(json.dumps({"type": "bench_timeout"}) + "\n")
        f.write(json.dumps({"type": "bench_end", "at": time.time(), "exit": proc.returncode}) + "\n")
    print(f"{out.stem} {time.time() - start:.0f}s", flush=True)


def done(path):
    return path.exists() and '"type": "bench_end"' in path.read_text()


def main():
    ap = argparse.ArgumentParser(description="Runs the benchmark's tasks in OpenCode.")
    ap.add_argument("conds", type=pathlib.Path)
    ap.add_argument("results", type=pathlib.Path)
    ap.add_argument("reps", type=int)
    ap.add_argument("parallel", type=int, nargs="?", default=1)
    ap.add_argument("--upstream", default=UPSTREAM, help=f"the model server's OpenAI base URL (default {UPSTREAM})")
    ap.add_argument("--warm", action="store_true", help="let the server reuse its prompt cache")
    ap.add_argument("--task", help="only these task ids, comma-separated")
    ap.add_argument("--cond", help="only these conditions, comma-separated")
    a = ap.parse_args()
    runs, home = a.results / "runs", (a.results / "home").resolve()
    runs.mkdir(parents=True, exist_ok=True)
    home.mkdir(exist_ok=True)
    tasks = [t for t in TASKS if a.task is None or t["id"] in a.task.split(",")]
    conds = sorted(p.resolve() for p in a.conds.iterdir() if (p / "opencode.json").exists()
                   and (a.cond is None or p.name in a.cond.split(",")))
    jobs = []
    for rep in range(1, a.reps + 1):
        for task in tasks:
            for cond in conds:
                out = runs / f"{task['id']}__{cond.name}__{rep}.jsonl"
                if done(out) is False:
                    jobs.append((cond, out, task))
    port = llm_proxy.start(a.upstream, runs, cold=a.warm is False)
    print(f"{len(jobs)} runs to do, model at {a.upstream} through :{port} ({'warm' if a.warm else 'cold'})", flush=True)
    with cf.ThreadPoolExecutor(a.parallel) as pool:
        list(pool.map(lambda j: run(*j, port, home, a.warm is False), jobs))


if __name__ == "__main__":
    main()
