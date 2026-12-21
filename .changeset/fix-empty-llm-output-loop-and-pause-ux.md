---
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-agents": patch
"@memberjunction/server": patch
---

Fix four interrelated bugs around empty/thought-only LLM completions, retry/failover handling, agent loop bounds, and user-facing pause messages:
- `@memberjunction/ai-gemini`: treat empty/thought-only responses (zero visible text and zero tool calls) as retriable failures (`success: false`) in both non-streaming and streaming paths, preserving token usage and rich `modelSpecificResponseDetails` diagnostics (`finishReason`, `thinkingOnly`, `thoughtsTokenCount`, `candidatesTokenCount`).
- `@memberjunction/ai-prompts`: normalize empty completions (no visible text and no tool calls) to retriable failures so model failover engages, retry empty completions across all `ValidationBehavior` modes (including `Warn` and `None`), and never return internal validation wrapper objects on failed runs.
- `@memberjunction/ai-agents`: guard `LoopAgentType.DetermineNextStep` against empty prompt results, cap consecutive empty/missing-`nextStep` loop failures cleanly at 2 turns instead of spinning into `ProgressStalled`, and format paused runaway-governance runs as friendly plain-English chat messages via `FormatUserFacingPauseMessage` while retaining full diagnostic telemetry on `AIAgentRun` and checkpoints.
- `@memberjunction/server`: surface the friendly plain-English pause message on client-facing serialized agent run payloads and task-graph continuation replies while keeping raw telemetry in DB records and logs.
