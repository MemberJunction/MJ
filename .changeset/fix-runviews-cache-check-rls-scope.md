---
"@memberjunction/generic-database-provider": patch
---

Ensure `RunViewsWithCacheCheck` verifies freshness against the database for reads scoped by row-level security instead of trusting unverified server cache slots, preventing stale empty results after access is granted via a related table (#6060).
