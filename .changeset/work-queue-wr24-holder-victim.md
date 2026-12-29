---
"@memberjunction/integration-test-suite": patch
---

Integration check WR24 now tries again when SQL Server ends the test's own transaction to resolve the planned deadlock. Before, the check failed with "Transaction has been aborted".
