---
'@memberjunction/inbox-server': patch
'@memberjunction/sql-parser': patch
---

Two timing tests no longer fail when the CI runner is busy: the inbox `cid:` scan is limited by CPU time instead of wall time, and the SQL parser's known-slow template methods are measured again before the test fails.
