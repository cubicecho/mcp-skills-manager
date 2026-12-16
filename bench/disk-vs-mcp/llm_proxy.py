"""A logging proxy between an agent and an OpenAI-compatible model server (llama.cpp, gufo, ollama's /v1).

    python3 llm_proxy.py <upstream base url> <log dir> [port] [--cold]

The agent's base URL is http://127.0.0.1:<port>/<tag>/v1: the first path segment names the run, the rest is passed on
to the upstream. Each request is one line in <log dir>/<tag>.llm.jsonl:

- at, ttfb_s, ttft_s, end_s: when the request came in, and the seconds until the first byte of the answer, its first
  token (text, reasoning or tool call) and its end, as the agent sees them.
- messages, tools, tool_names, body_bytes: what the request carried.
- usage: the server's usage (prompt_tokens, cached tokens, ...) when it sends one.
- timings: llama.cpp's `timings` (prompt_n = tokens processed, cache_n = tokens reused, prompt_ms, predicted_n,
  predicted_ms), with gufo's own ttft_ms and queue_ms when it adds them; or ollama's prompt_eval_count and
  prompt_eval_duration turned into the same names.

The first request of each tag that offers tools is also kept whole as <tag>.req1.json, to see what the agent put in its prompt.
`--cold` adds `cache_prompt: false` to every request, so llama.cpp reprocesses the whole prompt each time.
"""

import http.client
import http.server
import json
import pathlib
import sys
import threading
import time
import urllib.parse

HOP = {"connection", "keep-alive", "transfer-encoding", "content-length", "host", "accept-encoding"}


def _timings(d):
    """llama.cpp/gufo timings from a final chunk or answer, or ollama's eval counts in the same names."""
    t = dict(d.get("timings") or {})
    t.pop("component_cache", None)
    gufo = (d.get("usage") or {}).get("gufo") or {}
    for k in ("ttft_ms", "queue_ms", "prefill_ms", "decode_ms"):
        if k in gufo:
            t[f"server_{k}"] = gufo[k]
    if "prompt_eval_count" in d:  # ollama
        t.setdefault("prompt_n", d["prompt_eval_count"])
        t.setdefault("prompt_ms", d.get("prompt_eval_duration", 0) / 1e6)
        t.setdefault("predicted_n", d.get("eval_count"))
        t.setdefault("predicted_ms", d.get("eval_duration", 0) / 1e6)
    return t


def _usage(d):
    u = dict(d.get("usage") or {})
    u.pop("gufo", None)
    return u


class Proxy(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    upstream = None  # urllib.parse.SplitResult of the upstream base URL
    log_dir = None
    cold = False
    lock = threading.Lock()
    seen = set()

    def log_message(self, *_):
        pass

    def _forward(self):
        at = time.time()
        parts = self.path.lstrip("/").split("/", 1)
        tag, rest = (parts[0], parts[1]) if len(parts) == 2 else ("untagged", parts[0])
        base = self.upstream.path.rstrip("/")
        rest = rest.removeprefix("v1/") if base.endswith("/v1") else rest
        path = f"{base}/{rest}"
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        req = None
        if body and "json" in (self.headers.get("Content-Type") or ""):
            try:
                req = json.loads(body)
            except ValueError:
                req = None
        if req is not None and self.cold and isinstance(req, dict):
            req["cache_prompt"] = False
            body = json.dumps(req).encode()
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        headers["Content-Length"] = str(len(body))
        conn_cls = http.client.HTTPSConnection if self.upstream.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(self.upstream.netloc, timeout=900)
        conn.request(self.command, path, body=body if body else None, headers=headers)
        res = conn.getresponse()
        ttfb = time.time() - at
        self.send_response(res.status)
        for k, v in res.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        ttft, buf, last, stream = None, b"", None, "event-stream" in (res.getheader("Content-Type") or "")
        while True:
            chunk = res.read1(65536)
            if not chunk:
                break
            self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
            self.wfile.flush()
            buf += chunk
            if stream:
                *lines, buf = buf.split(b"\n")
                for line in lines:
                    line = line.strip()
                    if line.startswith(b"data:") and line != b"data: [DONE]":
                        try:
                            d = json.loads(line[5:])
                        except ValueError:
                            continue
                        if ttft is None:
                            for c in d.get("choices") or []:
                                delta = c.get("delta") or {}
                                if delta.get("content") or delta.get("reasoning_content") or delta.get("reasoning") or delta.get("tool_calls"):
                                    ttft = time.time() - at
                        if d.get("usage") or d.get("timings"):
                            last = d
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        end = time.time() - at
        conn.close()
        if stream is False:
            try:
                last = json.loads(buf)
            except ValueError:
                last = None
        if req is None or not any(p in path for p in ("/completions", "/api/chat", "/api/generate")):
            return
        rec = {
            "at": at, "path": path, "status": res.status, "stream": stream,
            "ttfb_s": round(ttfb, 3), "ttft_s": round(ttft if ttft is not None else end, 3), "end_s": round(end, 3),
            "messages": len(req.get("messages") or []), "tools": len(req.get("tools") or []),
            "tool_names": [(t.get("function") or {}).get("name") for t in req.get("tools") or []],
            "body_bytes": len(body),
            "usage": _usage(last) if isinstance(last, dict) else {},
            "timings": _timings(last) if isinstance(last, dict) else {},
        }
        with self.lock:
            with open(self.log_dir / f"{tag}.llm.jsonl", "a") as f:
                f.write(json.dumps(rec) + "\n")
            if rec["tools"] and tag not in self.seen:  # the first request of the agent itself, not a title or summary
                self.seen.add(tag)
                (self.log_dir / f"{tag}.req1.json").write_text(json.dumps(req, indent=1))

    def do_POST(self):
        self._forward()

    def do_GET(self):
        self._forward()


def start(upstream, log_dir, port=0, cold=False):
    """Starts the proxy on a thread and returns its port."""
    log_dir = pathlib.Path(log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = type("BenchProxy", (Proxy,), {"upstream": urllib.parse.urlsplit(upstream), "log_dir": log_dir,
                                             "cold": cold, "seen": set()})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--cold"]
    port = start(args[0], args[1], int(args[2]) if len(args) > 2 else 0, "--cold" in sys.argv)
    print(f"proxy on http://127.0.0.1:{port}/<tag>/v1 -> {args[0]}", flush=True)
    threading.Event().wait()
