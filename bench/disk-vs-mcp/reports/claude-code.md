# Claude Code, Opus 5.5 — 2026-12-11

`python3 report.py results-cc`: 320 runs, 20 conditions, each task twice. The page: site/src/benchmark.njk.

| arm | catalogue | instruction | runs | pass_rate | found_rate | confused_rate | mean_time_to_skill_s | mean_wall_s | median_wall_s | mean_duration_s | mean_cost_usd | mean_startup_tokens | mean_input_tokens | mean_tool_calls | timeouts |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| disk | large | instructed | 16 | 100 | 100 | 0 | 1.12 | 7.72 | 6.2 | 7.26 | 0.07 | 22726 | 53111 | 1.31 | 0 |
| disk | large | plain | 16 | 100 | 100 | 0 | 1.2 | 7.46 | 5.6 | 6.97 | 0.07 | 22536 | 51164 | 1.25 | 0 |
| disk | small | instructed | 16 | 100 | 100 | 0 | 1.1 | 7.08 | 6.2 | 6.61 | 0.04 | 16240 | 36991 | 1.25 | 0 |
| disk | small | plain | 16 | 100 | 100 | 0 | 1.18 | 7.19 | 5.7 | 6.74 | 0.04 | 16050 | 35526 | 1.19 | 0 |
| mcp-hint | large | instructed | 16 | 100 | 100 | 0 | 2.18 | 8.3 | 7.0 | 7.8 | 0.05 | 15795 | 52510 | 2.25 | 0 |
| mcp-hint | large | plain | 16 | 100 | 100 | 0 | 2.28 | 8.6 | 7.8 | 8.14 | 0.05 | 15571 | 51611 | 2.44 | 0 |
| mcp-hint | small | instructed | 16 | 100 | 100 | 0 | 2.17 | 8.26 | 6.9 | 7.78 | 0.05 | 15806 | 53393 | 2.31 | 0 |
| mcp-hint | small | plain | 16 | 100 | 100 | 0 | 2.27 | 8.5 | 7.0 | 8.06 | 0.05 | 15582 | 50607 | 2.25 | 0 |
| mcp-load | large | instructed | 16 | 100 | 100 | 0 | 0.84 | 7.56 | 5.9 | 7.07 | 0.04 | 15998 | 28234 | 0.75 | 0 |
| mcp-load | large | plain | 16 | 100 | 100 | 0 | 0.86 | 7.61 | 6.4 | 7.13 | 0.04 | 15775 | 28852 | 0.81 | 0 |
| mcp-load | small | instructed | 16 | 100 | 100 | 0 | 0.88 | 7.14 | 5.4 | 6.64 | 0.04 | 16008 | 28262 | 0.75 | 0 |
| mcp-load | small | plain | 16 | 100 | 100 | 0 | 0.87 | 7.84 | 6.8 | 7.37 | 0.04 | 15786 | 28872 | 0.81 | 0 |
| mcp-loader | large | instructed | 16 | 100 | 100 | 0 | 2.94 | 9.72 | 9.1 | 9.26 | 0.06 | 15312 | 65468 | 3.06 | 0 |
| mcp-loader | large | plain | 16 | 100 | 100 | 0 | 3.42 | 9.86 | 8.6 | 9.39 | 0.06 | 15088 | 58216 | 3 | 0 |
| mcp-loader | small | instructed | 16 | 100 | 100 | 0 | 2.82 | 9.32 | 8.1 | 8.86 | 0.06 | 15312 | 64345 | 2.88 | 0 |
| mcp-loader | small | plain | 16 | 100 | 100 | 0 | 3.23 | 9.87 | 8.4 | 9.43 | 0.06 | 15088 | 59339 | 3 | 0 |
| mcp-tools | large | instructed | 16 | 100 | 100 | 0 | 2.17 | 8.8 | 7.7 | 8.31 | 0.06 | 17978 | 61638 | 2.62 | 0 |
| mcp-tools | large | plain | 16 | 100 | 100 | 0 | 2.44 | 9.03 | 8.1 | 8.56 | 0.06 | 17754 | 57666 | 2.44 | 0 |
| mcp-tools | small | instructed | 16 | 100 | 100 | 0 | 2.11 | 8.69 | 7.6 | 8.24 | 0.05 | 15427 | 52260 | 2.25 | 0 |
| mcp-tools | small | plain | 16 | 100 | 100 | 0 | 2.57 | 9.52 | 8.0 | 9.06 | 0.05 | 15203 | 47752 | 2.5 | 0 |
