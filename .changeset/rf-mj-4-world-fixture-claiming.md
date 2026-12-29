---
"@memberjunction/testing-engine-base": patch
"@memberjunction/testing-engine": patch
---

Add mutex-style atomic world fixture claiming (`world.claim()` and `world.claimGraph()`) with in-memory, cross-process POSIX lockfile, and dual-dialect SQL Server / PostgreSQL parameterized stores, keeping canonical read-only `Scratch: false` fixtures immutable.
