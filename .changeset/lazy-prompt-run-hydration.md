---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ng-ai-test-harness": patch
---

Stop `MJAIAgentRunStepEntityExtended` from automatically loading full `MJ: AI Prompt Runs` entities (including heavyweight `Messages` and `Result` blobs) during `LoadFromData`/`InnerLoad` hydration (#6399). Opening conversations with long agent histories no longer triggers an N+1 `SingleMJAIPromptRun` GraphQL flood on MJAPI. Added an explicit `LoadPromptRun()` method for on-demand full loading and a read-only `PromptRunSummary` projection (`ID`, `TokensUsed`, `TotalCost`, plus optional token `*Rollup` breakdown columns), populated in a single batched `ResultType: 'simple'` query by the AI Test Harness when viewing a historical agent run and by `AgentRunInitializationHelper.RestorePausedRunFromCheckpoint` so checkpoint resume preserves pre-pause prompt, completion, cache, and thinking token totals in `AgentTreeBudgetTracker.CalculateRunTokenStats`.
