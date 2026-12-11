---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
---

Speed up nested and action-started AI agent execution while keeping full `AIAgentRun`, `AIAgentRunStep`, and `AIPromptRun` persistence intact:

- **`@memberjunction/ai-core-plus`**: Add `AgentRunStepSaveQueue.SetRunReady` so queued step INSERTs wait in the background for an in-flight `AIAgentRun` INSERT (`FK_AIAgentRunStep_AgentRunID`), and add `ExecuteAgentParams.isNewConversation` to skip prior-turn DB lookups on turn 1.
- **`@memberjunction/ai-agents`**: Add `AgentRunPersistenceCoordinator` and `ActiveAgentRunTreeRegistry` so root runs keep synchronous initial INSERT durability/fail-fast behavior while child/sub-agent/action-started runs queue their `AIAgentRun` INSERT and terminal UPDATE asynchronously, deferring a single parallel tree-wide flush to the root run; roll up non-`Sub-Agent` `ParentRunID` child token/cost totals in memory inside `AgentTreeBudgetTracker.CalculateRunTokenStats`; and skip redundant turn-1 / unused `Conversation`-scoped skill queries.
