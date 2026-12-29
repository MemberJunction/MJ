---
"@memberjunction/testing-cli": patch
"@memberjunction/testing-integration": patch
---

`mj test` and the integration test bootstrap now let one SQL Server statement run for 2 minutes. Before, neither connection pool set a request timeout, so the `mssql` driver stopped every statement after 15 seconds. On a busy CI machine the first run of a large query can take longer than that, and the check failed. `MJ_TEST_REQUEST_TIMEOUT` (milliseconds, `0` = no limit) sets another value for both pools.
