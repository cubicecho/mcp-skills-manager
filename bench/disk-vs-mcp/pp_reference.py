"""Measures a model server's raw prompt-processing speed, to turn the report's prompt tokens into seconds.

    python3 pp_reference.py [upstream base url] [model] [sizes ...] [--out file.json]

For each size (default 4000 and 16000 tokens), sends one chat request whose prompt is that long, with
`cache_prompt: false` so nothing is reused, thinking off and one token to generate, twice, and prints the time to the
first token as the client sees it, with the server's own prompt_n and prompt_ms when it reports them (llama.cpp). The
prompt is the benchmark's own skill text, so it tokenizes like a real session's.
"""

import json
import pathlib
import sys
import time
import urllib.request

import corpus

UPSTREAM = "http://framework.lan:13306/v1"
MODEL = "Qwen4-35B-A3B"
SIZES = [4000, 16000]
TRIES = 2
CHARS_PER_TOKEN = 4.4  # a first guess: the server's count of each prompt is what gets reported


def filler(tokens, salt):
    text = "\n\n".join(f"## {name}\n{description}\n\n{body}" for name, (description, body) in corpus.catalogue(200).items())
    want = int(tokens * CHARS_PER_TOKEN)
    return f"Reference run {salt} at {time.time()}.\n\n" + (text * (want // len(text) + 1))[:want]


def measure(upstream, model, tokens, salt):
    body = {"model": model, "stream": True, "stream_options": {"include_usage": True}, "max_tokens": 1,
            "cache_prompt": False, "reasoning_effort": "none",
            "messages": [{"role": "user", "content": filler(tokens, salt) + "\n\nReply with one word: ok."}]}
    req = urllib.request.Request(f"{upstream.rstrip('/')}/chat/completions", json.dumps(body).encode(),
                                 {"Content-Type": "application/json"})
    start, ttft, last = time.time(), None, {}
    with urllib.request.urlopen(req, timeout=900) as res:
        for line in res:
            line = line.strip()
            if line.startswith(b"data:") is False or line == b"data: [DONE]":
                continue
            d = json.loads(line[5:])
            deltas = [c.get("delta") or {} for c in d.get("choices") or []]
            if ttft is None and any(x.get("content") or x.get("reasoning_content") for x in deltas):
                ttft = time.time() - start
            if d.get("usage") or d.get("timings"):
                last = d
    t, u = last.get("timings") or {}, last.get("usage") or {}
    prompt = u.get("prompt_tokens") or t.get("prompt_n")
    return {"target_tokens": tokens, "prompt_tokens": prompt, "processed_tokens": t.get("prompt_n"),
            "ttft_s": round(ttft if ttft is not None else time.time() - start, 3),
            "server_prompt_ms": round(t["prompt_ms"]) if "prompt_ms" in t else None,
            "pp_tok_s": round(1000 * t["prompt_n"] / t["prompt_ms"]) if t.get("prompt_ms") else None,
            "client_tok_s": round(prompt / ttft) if prompt and ttft else None}


def main():
    args = sys.argv[1:]
    out = None
    if "--out" in args:
        out = args[args.index("--out") + 1]
        args = args[:args.index("--out")] + args[args.index("--out") + 2:]
    upstream = args[0] if args else UPSTREAM
    model = args[1] if len(args) > 1 else MODEL
    sizes = [int(s) for s in args[2:]] or SIZES
    rows = [measure(upstream, model, size, f"{size}-{i}") for size in sizes for i in range(TRIES)]
    cols = list(rows[0])
    print("| " + " | ".join(cols) + " |\n|" + "---|" * len(cols))
    for r in rows:
        print("| " + " | ".join(str(r[k]) for k in cols) + " |")
    if out:
        pathlib.Path(out).parent.mkdir(parents=True, exist_ok=True)
        with open(out, "w") as f:
            json.dump({"upstream": upstream, "model": model, "at": time.time(), "runs": rows}, f, indent=1)


if __name__ == "__main__":
    main()
