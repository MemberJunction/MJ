---
"@memberjunction/integration-test-suite": patch
---

The SQL Server cold-compile check (TPG6) no longer fails just because a CI runner is slow. A compile over 300 ms is now judged against a limit that rises with a fixed reference compile measured at the same moment, up to 1,000 ms. The memory limit and the PostgreSQL limit are unchanged.
