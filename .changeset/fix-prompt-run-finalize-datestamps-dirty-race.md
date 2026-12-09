---
"@memberjunction/ai-prompts": patch
---

Fix a `BaseModelRunner.FinalizeRunRecord` race where an in-flight `MJ: AI Prompt Runs` INSERT under `saveReturnMode: 'datestamps_only'` can leave finalized fields clean (`Dirty === false`) before the chained UPDATE runs — either when finalize lands before `GenerateSaveSQL` reads fields (e.g., while an async `PreSave` hook awaits, so `MJAIPromptRunEntityServer.ShouldCalculateCost()` ran on INSERT entry with `CompletedAt = null` while the INSERT wrote and settled the finalized values) or between `GenerateSaveSQL` and `capturePreSaveValues()`. Restoring `OldValue` to the pre-finalize baseline when a changed field is no longer dirty ensures the queued UPDATE sees `CompletedAt` dirty and runs cost calculation.
