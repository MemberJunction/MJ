---
'@memberjunction/server': patch
---

Security fix for multi-tenancy header mode: the tenant identifier is validated at the request boundary (400 on a malformed or repeated header), escaped where the tenant filter is built, and stamped on a per-request copy of the user rather than the shared cached user.
