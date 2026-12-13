---
"@memberjunction/task-graph": patch
---

Stop `TaskGraphDispatcher` instances without a `continuationDeliverer` from re-queuing settled graphs via `keepRetryingSettlement` and re-running full graph settlement and cost rollups (`GetAgentRunTree`) on every poll tick while leaving continuation delivery to a capable peer.
