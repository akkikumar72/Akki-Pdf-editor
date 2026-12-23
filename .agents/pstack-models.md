# pstack model configuration. One line per role. Delete a line to fall back to the skill default.
# `inherit-parent` or `auto` as a value: the role runs on the parent chat model (omit the subagent `model` and spawn a general-purpose subagent). Alias entries in a panel list still count toward its fan-out.
# A value `<model> <effort>` maps to the harness subagent `model` and `effort` fields when supported.
# defaults: 3
# budget: large (xhigh)
feature, refactoring: Claude Opus 5.5 xhigh
bug-fix: Claude Opus 5.5 xhigh
perf-issue: Claude Opus 5.5 xhigh
hillclimb: Claude Opus 5.5 xhigh
judgment and prose: Claude Opus 5.5 xhigh
arena runners: inherit-parent, Claude Opus 5.5 high, Gemini 4 Neon (Vercel)
arena cross-judge pool: Claude Opus 5.5 high, Gemini 4 Neon (Vercel)
swarm workers: Claude Opus 5.5 high
interrogate reviewers: inherit-parent, Claude Opus 5.5 high, Gemini 4 Neon (Vercel)
