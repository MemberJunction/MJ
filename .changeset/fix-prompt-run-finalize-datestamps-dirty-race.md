---
"@memberjunction/ai-prompts": patch
---

Fix a `BaseModelRunner.FinalizeRunRecord` race where an in-flight `AI Prompt Runs` INSERT completing under `saveReturnMode: 'datestamps_only'` resets `EntityField` dirty baselines (`OldValue = Value`) for already-finalized in-memory fields, causing the chained UPDATE to see `Dirty === false` on `CompletedAt` and token columns and skip cost calculation.
