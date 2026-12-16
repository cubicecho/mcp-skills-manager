# OpenCode 2.5.1, Qwen4-35B-A3B on llama.cpp, prompt cache off — 2026-12-11

`python3 opencode_report.py results-oc`: 192 runs, 12 conditions, each task twice.

| arm | catalogue | instruction | runs | pass_rate | found_rate | confused_rate | mean_wall_s | median_wall_s | mean_startup_s | mean_time_to_skill_s | mean_turns | mean_tool_calls | mean_model_s | mean_turn_s | first_prompt_tokens | first_ttft_s | mean_ttft_s | mean_prompt_tokens | mean_processed_tokens | mean_cached_tokens | pp_tok_s | gen_tok_s | max_queue_ms | timeouts |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| disk | large | instructed | 16 | 100 | 100 | 0 | 46.15 | 22.2 | 0.5 | 5.63 | 4.69 | 4.5 | 44.94 | 8.41 | 13370.88 | 4.0 | 4.29 | 14429.94 | 73511.88 | 0 | 3390.76 | 103.97 | 28 | 0 |
| disk | large | plain | 16 | 94.0 | 100 | 0 | 40.27 | 23.9 | 0.5 | 5.65 | 4 | 3.56 | 39.5 | 9.02 | 13296.88 | 3.97 | 4.2 | 14138.19 | 60450.56 | 0 | 3391.2 | 105.14 | 27 | 0 |
| disk | small | instructed | 16 | 100 | 100 | 0 | 23.73 | 16.4 | 0.5 | 2.48 | 3.75 | 3.38 | 23.0 | 5.32 | 2949.88 | 0.89 | 1.08 | 3644.12 | 14739.19 | 0 | 3472.54 | 105.09 | 25 | 0 |
| disk | small | plain | 16 | 94.0 | 100 | 0 | 23.52 | 13.6 | 0.49 | 2.42 | 3.44 | 3.12 | 22.83 | 6.0 | 2875.88 | 0.85 | 1.01 | 3450.69 | 12584.56 | 0 | 3490.04 | 106.73 | 25 | 0 |
| mcp-loader | large | instructed | 16 | 94.0 | 100 | 0 | 33.81 | 31.1 | 0.5 | 5.7 | 4.56 | 5.25 | 33.03 | 6.97 | 2292.12 | 0.7 | 1.92 | 6461.94 | 28569.38 | 0 | 3447.78 | 101.88 | 27 | 0 |
| mcp-loader | large | plain | 16 | 100 | 100 | 0 | 30.09 | 18.0 | 0.5 | 5.47 | 4.31 | 4.5 | 29.33 | 6.19 | 2197.88 | 0.67 | 1.63 | 5484.94 | 25168.69 | 0 | 3446.71 | 102.47 | 26 | 0 |
| mcp-loader | small | instructed | 16 | 100 | 100 | 0 | 31.76 | 20.5 | 0.51 | 4.42 | 4.75 | 4.88 | 30.98 | 6.04 | 2292.12 | 0.7 | 1.09 | 3663.94 | 19897.62 | 0 | 3434.84 | 104.77 | 30 | 0 |
| mcp-loader | small | plain | 16 | 100 | 100 | 0 | 25.29 | 21.9 | 0.5 | 4.53 | 3.75 | 4.38 | 24.55 | 6.2 | 2197.88 | 0.67 | 1.03 | 3466.19 | 13606.56 | 0 | 3445.65 | 103.08 | 25 | 0 |
| mcp-tools | large | instructed | 16 | 94.0 | 100 | 0 | 45.14 | 31.4 | 0.5 | 7.97 | 4.12 | 3.88 | 44.37 | 9.79 | 15808.56 | 4.71 | 5.0 | 16792.75 | 71423.12 | 0 | 3388.24 | 100.88 | 32 | 0 |
| mcp-tools | large | plain | 16 | 100 | 100 | 0 | 33.39 | 24.6 | 0.51 | 6.71 | 3.12 | 2.69 | 32.65 | 10.28 | 15701.88 | 4.7 | 4.89 | 16368.75 | 52496.56 | 0 | 3369.68 | 101.08 | 30 | 0 |
| mcp-tools | small | instructed | 16 | 94.0 | 100 | 0 | 24.73 | 13.6 | 0.52 | 3.47 | 3.88 | 3.38 | 23.98 | 5.24 | 3663.31 | 1.08 | 1.31 | 4386.88 | 18833.25 | 0 | 3429.92 | 104.38 | 28 | 0 |
| mcp-tools | small | plain | 16 | 100 | 100 | 0 | 17.67 | 12.1 | 0.5 | 2.92 | 2.88 | 2.56 | 16.99 | 5.37 | 3567.88 | 1.04 | 1.19 | 4067.75 | 12536.31 | 0 | 3509.17 | 104.16 | 29 | 0 |

Prompt-processing reference (`pp_reference.py`):

```json
{
 "upstream": "http://localhost:13306/v1",
 "model": "Qwen4-35B-A3B",
 "at": 1797013863.9722867,
 "runs": [
  {
   "target_tokens": 4000,
   "prompt_tokens": 4238,
   "processed_tokens": 4238,
   "ttft_s": 1.32,
   "server_prompt_ms": 1291,
   "pp_tok_s": 3283,
   "client_tok_s": 3212
  },
  {
   "target_tokens": 4000,
   "prompt_tokens": 4239,
   "processed_tokens": 4239,
   "ttft_s": 1.306,
   "server_prompt_ms": 1296,
   "pp_tok_s": 3270,
   "client_tok_s": 3245
  },
  {
   "target_tokens": 16000,
   "prompt_tokens": 15768,
   "processed_tokens": 15768,
   "ttft_s": 4.675,
   "server_prompt_ms": 4670,
   "pp_tok_s": 3376,
   "client_tok_s": 3373
  },
  {
   "target_tokens": 16000,
   "prompt_tokens": 15770,
   "processed_tokens": 15770,
   "ttft_s": 4.684,
   "server_prompt_ms": 4679,
   "pp_tok_s": 3370,
   "client_tok_s": 3367
  }
 ]
}```
