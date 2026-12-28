---
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
---

Deduplicate prior `SubAgentContextPaths` context messages in `AgentSubAgentExecutionHelper.PrepareSubAgentMessages` when a fresh `contextMessage` is supplied so multi-round sub-agent consults under `All`, `Latest`, and `Bookend` message modes replace the previous context injection instead of accumulating duplicates. Tag generated related sub-agent context messages with `messageType: 'sub-agent-context'` in `AgentStepDispatcher.PrepareRelatedSubAgentContextMessage` and share `SUB_AGENT_CONTEXT_PREFIX` as a single source of truth.
