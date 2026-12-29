---
"@memberjunction/ai-agents": patch
---

Fix `AgentRunner.lookupTargetPriorRunId` to pass `BypassCache: true`, use `MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter`, and avoid chaining `lastRunId` to a user-stopped predecessor run during agent handoffs.
