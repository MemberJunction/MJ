---
"@memberjunction/server": patch
---

When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck) and the REST view endpoints now return a fixed message. The provider's message is written to the server log.
