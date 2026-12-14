---
"@memberjunction/ai-agent-harness": patch
---

Fix `Failed to launch <cli>: spawn E2BIG` on large harness turns. CLI harness adapters no longer put oversized prompts on argv: above `HARNESS_INLINE_PROMPT_ARG_MAX_BYTES` (64 KiB) the prompt is written to the process's stdin (then closed) via a new `BuildTurnStdin` hook. Claude Code uses `-p` with stdin (an oversized system prompt is folded into the stdin prompt instead of `--append-system-prompt`), Antigravity uses `--input-format stream-json` with a single `{"event":"user","message":{"content":...}}` message, Codex uses `exec -`, and Gemini CLI reads piped stdin. Normal-size prompts keep their existing inline argv form. Executors without a stdin stream fail the turn with a clear error instead of launching without the prompt.
