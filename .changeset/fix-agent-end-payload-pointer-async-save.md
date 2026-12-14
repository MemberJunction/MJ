---
"@memberjunction/core": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
---

Chain `FinalizeStepEntity` and post-action `QueueStepSave` updates after their `PayloadAtEndSourceStepID` source step instead of abandoning end-payload deduplication when an earlier step's save is still in flight (`PB7` SQL Server storage regression fix).
