---
"@memberjunction/ai-agents": patch
---

Deduplicate prior `SubAgentContextPaths` context messages in `AgentSubAgentExecutionHelper.PrepareSubAgentMessages` when a fresh `contextMessage` is supplied so multi-round sub-agent consults under `All`, `Latest`, and `Bookend` message modes replace the previous context injection instead of accumulating duplicates. Share `SUB_AGENT_CONTEXT_PREFIX` between `AgentStepDispatcher.PrepareRelatedSubAgentContextMessage` and `AgentSubAgentExecutionHelper` while leaving unrelated and persisted human messages untouched.
