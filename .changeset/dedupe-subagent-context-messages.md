---
"@memberjunction/ai-agents": patch
---

Stamp generated `SubAgentContextPaths` context messages with the recipient's `metadata.subAgentId` and deduplicate superseded copies in `AgentSubAgentExecutionHelper.PrepareSubAgentMessages` before `All`, `Latest`, and `Bookend` message windowing. Prior context messages are replaced only when addressed to the same recipient (`UUIDsEqual(metadata.subAgentId, subAgent.ID)`) or matching `role` and `content` verbatim, preserving inherited contexts addressed to different sub-agents (such as `Root -> A -> B` dispatches with distinct paths), unstamped messages with different content, persisted human messages, and typed sub-agent lifecycle messages.
