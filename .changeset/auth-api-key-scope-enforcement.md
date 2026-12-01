---
"@memberjunction/server": patch
---

API-key scope checks fail closed. `CheckAPIKeyScopeAndLog` now enforces the application-active ceiling (shared decision path with `CheckAPIKeyScope`); `RESTEndpointHandler` normalizes its include/exclude lists to lowercase. (The timed scope-cache refresh in this change already shipped on this line via #6509.)
