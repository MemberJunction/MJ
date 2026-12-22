---
"@memberjunction/integration-test-suite": patch
---

Stop the TPG1–TPG6 query-speed checks (IT233) from failing on one slow moment of a shared CI runner: a timing over its limit is measured up to two more times, and the check fails only if every measurement is over. The limits, and the I/O and compile-memory checks, are unchanged.
