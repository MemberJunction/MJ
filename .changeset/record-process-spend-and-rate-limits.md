---
"@memberjunction/record-set-processor-base": patch
"@memberjunction/record-set-processor": patch
---

Add fail-closed `OnBeforeBatch` gate hook to `RecordSetProcessor`, typed runtime configuration (`rateLimit`, `spendCeiling` with UTC-day `TotalCostRollup` aggregation under System-user visibility, and default `scope` stamping) to `RecordProcessExecutor`, and `AIAgentRunID` forwarding in `WriteBackProcessor` `RunProvenance`.
