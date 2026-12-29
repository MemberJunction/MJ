---
'@memberjunction/server': patch
---

Security fix for multi-tenancy header mode: REST requests now run with the request's tenant context, as GraphQL requests do.
