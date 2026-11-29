---
"@memberjunction/core-entities": patch
"@memberjunction/core-actions": patch
---

Enforce strict graph-scoped concept lookups across `CanonGraphEngine`, `CanonGraphExpansionService`, and CoreActions (`Get Graph Context`, `Find Graph Path`, `Get Entity Details`) with backward-compatible `ExplainConceptOptions`, zero Draft/Proposed/unreadable shadowing, fail-closed unknown/inactive graph handling, and owning-graph seed expansion in `CanonContext`.
