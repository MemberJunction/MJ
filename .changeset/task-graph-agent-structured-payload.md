---
"@memberjunction/server": patch
---

`TaskGraphAgentRunner` now passes a task's `InputPayload` to the agent run as its starting `payload` (a copy, when the input is a name → value object) in addition to the prompt text. Deterministic Flow agents can now read step inputs such as `HookRunID` through payload bindings; LLM agents still receive the input in their prompt.
