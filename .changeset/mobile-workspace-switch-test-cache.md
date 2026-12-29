---
"@memberjunction/mobile-app": patch
---

The workspace-switch tests no longer hang now and then: each test drops the delayed metadata save of the one before it, which could make the next sign-in load from the local cache.
