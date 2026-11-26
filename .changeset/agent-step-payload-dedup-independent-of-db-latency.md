---
"@memberjunction/core": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
---

Agent run step payload deduplication no longer depends on how fast the database answers. A step finalized while its INSERT was in flight was re-hydrated by that INSERT (`SaveReturnMode: 'datestamps_only'` merges the values the save started with) and read `Running`, with its creation-time end, until its finalize UPDATE re-applied the real state; a dedup lookup in that window skipped it and stored a full payload copy. `BaseAgent` now records the end each step finished with and dedups against that. An unchanged end whose source step is still INSERTing now keeps its pointer: the finalize UPDATE (and a completed-at-creation step's INSERT) waits for the source's INSERT through the new `BaseEntitySaveQueue.UpdateAfter` / `AgentRunStepSaveQueue.QueueUpdateAfter`, and stores the end inline if that INSERT failed.
