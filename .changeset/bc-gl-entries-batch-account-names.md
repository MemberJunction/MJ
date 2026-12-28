---
"@memberjunction/actions-bizapps-accounting": patch
---

Batch and deduplicate Business Central G/L entry account name lookups against the API v2.0 `accounts` endpoint instead of issuing one HTTP request per entry, with graceful fallback to `accountNumber` on lookup failure and an optional `ResolveAccountNames` parameter (default `true`) to opt out.
