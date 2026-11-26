---
"@memberjunction/testing-integration": patch
"@memberjunction/integration-test-suite": patch
---

The RLS fixture discovery prefers an entity whose reads are cached (`AllowCaching`, a trusted server cache, no external data source) for its two-user divergent pair, and records the choice as `RlsFixture.CacheEligible`. RLS4 and RLS7 assert that the first user's read writes a RunViewCache slot; on a database whose first divergent entity is uncached (a host's `Committees: Committees`, `AllowCaching = 0`) no slot is ever written and both checks failed on that precondition. They now run against a cached entity, and skip with the reason only when no cached divergent entity exists.
