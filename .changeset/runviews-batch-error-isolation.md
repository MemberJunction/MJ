---
"@memberjunction/server": patch
---

Isolate per-item clause-screening and validation errors in batched `RunViews` and `RunViewsWithCacheCheck` requests so a single invalid view fails only its own slot (without reaching the database provider) instead of failing unrelated sibling views coalesced into the same GraphQL batch.
