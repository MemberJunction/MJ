---
"@memberjunction/core": patch
---

Fix `BaseEntity.GetDescendants()` for intermediate records by following visible children in batches and measuring depth from the starting record. Failed or incomplete lookups now reject the call so callers can distinguish an error from an empty subtree.
