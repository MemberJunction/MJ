---
"@memberjunction/integration-test-suite": patch
---

Stabilize `PB15` (`BaseEngine` PKMap delta merge and `UserCache.UserByEmail`) and `PB17` (`FrozenRow` wire serialization) speedup ratio measurements asserted by `PB18` using JIT warmup and median paired interleaved trials, preventing transient GC or scheduler stalls on shared CI runners without lowering any structural or speedup threshold.
