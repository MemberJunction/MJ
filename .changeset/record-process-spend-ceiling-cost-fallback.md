---
"@memberjunction/record-set-processor": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/server-bootstrap": patch
---

Fall back from `NULL` or `0` `TotalCostRollup` to `TotalCost` in `RecordProcessExecutor.buildSpendCeilingGate` (`SUM(COALESCE(NULLIF(TotalCostRollup, 0), TotalCost, 0))`) so standalone `AgentRunner` runs (which leave `TotalCostRollup` null outside `TaskGraph`) are counted toward the per-UTC-day spend ceiling on both SQL Server and PostgreSQL, add live integration check `record-process.AP12`, and regenerate `@memberjunction/server-bootstrap`'s class-registration manifest to align chunk boundaries after PR #7981.
