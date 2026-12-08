---
"@memberjunction/integration-test-suite": patch
---

Replace PB18's runner-speed-sensitive aggregate absolute-ms gates with hard-gated same-run paired calibration ratios (`suite_ms / median(calibration_ms)`) for Aggregate Primitives, Aggregate Agent Framework, and each individual deterministic agent check (`PB7`, `PB8`, `PB9`). Calibration executes pure-V8 CPU work plus raw-driver (`mssql.ConnectionPool` / `pg.Pool`) SQL read/write probes directly on the active connection pool (bypassing `ExecuteSQL`, SQL logging, RLS session stamping, and PostgreSQL identifier quoting; falling back to `ExecuteSQL({ isMutation, ignoreLogging: true })` only if a provider does not expose a raw driver handle). Preserve local per-metric hard `FAIL` gates, fail closed on `NaN`/missing inputs, and keep all structural invariants and paired self-normalized speedup ratios hard `FAIL` on both CI and local runs.
