---
"@memberjunction/sql-parser": patch
---

Time `Substitute` at 32,000 to 128,000 tags in the linear-time test. The smaller sizes straddled a one-time garbage collection step, so the test failed at random on CI.
