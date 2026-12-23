---
"@memberjunction/integration-test-suite": patch
---

Integration check WR24 now makes one planned deadlock instead of running 12 publishers against the same keys, so it no longer hits the 15-second SQL Server request timeout by chance and always tests the retry.
