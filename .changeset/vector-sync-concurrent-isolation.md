---
"@memberjunction/ai-vector-sync": patch
---

Isolate per-run error lists and `ContextUser` inside `EntityVectorSyncer.VectorizeEntity` using a per-invocation run context instead of shared mutable instance fields, preventing cross-document error leakage and user substitution when multiple documents run concurrently (#6480).
