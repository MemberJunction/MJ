---
"@memberjunction/integration-test-suite": patch
---

PB17's in-memory Redis L2 takes `WithKeyLock(key, category, work)`, the provider's real signature. It took `(key, fn)`, so `LocalCacheManager` passed the category string as the work: every one of PB17's 50 row deltas threw `fn is not a function`, was logged as `the in-place update of "MJ: Action Categories|_|_|0|0|pb17" failed`, and invalidated the slot, so PB17 timed the fallback instead of the in-place delta. The mock now lives in `pb17-mock-l2.ts`, typed with `satisfies` against the `RedisLocalStorageProvider` members it stands in for, so a drifted signature fails to compile.
