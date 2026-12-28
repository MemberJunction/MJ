---
"@memberjunction/actions-bizapps-accounting": patch
---

Batch and deduplicate Business Central G/L entry account name lookups against the API v2.0 `accounts` endpoint instead of issuing one HTTP request per entry, with graceful fallback to `accountNumber` on lookup failure. Also supports an optional code-level `ResolveAccountNames` parameter (default `true`) for programmatic callers—including calls routed through `GetGLEntries`—to opt out of account name lookups; declaring `ResolveAccountNames` in `GetGLEntries` action metadata for agents and workflow builders is tracked as a follow-up.
