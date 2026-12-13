---
"@memberjunction/server": patch
---

Allow scoped `mj_sk_*` API keys with the `view:run` scope (such as Skip Brain's auto-provisioned callback key) to call `EntityPermissionResolver.CheckEntityPermissionsSystemUser`, while continuing to reject regular OAuth/JWT users, impersonation sessions, unauthenticated callers, and API keys lacking `view:run`.
