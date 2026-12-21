---
"@memberjunction/integration-engine": patch
---

Add flat non-paginated HTTP ETag conditional GET (`If-None-Match` → `304 Not Modified`) with engine-side `ChangeToken` watermark persistence, and incremental-only `GetParentExtraFilter` / `Configuration.parentExtraFilter` parent filtering skipped during full syncs.
