---
"@memberjunction/integration-test-suite": patch
---

IT128's teardown deletes a run's steps before its sub-agent runs. Deleting an `MJ: AI Agent Run Steps` row loads the record its `TargetLogID` points at, and the purge deleted each sub-agent run first, so every parent Sub-Agent step logged `Error in BaseEntity.Load(MJ: AI Agent Runs, …)` (one per sub-agent: PB8, PB9, PB11). The purge is `PurgeBenchmarkRunTree` in `benchmark-run-purge.ts`, with a unit test of its order.
