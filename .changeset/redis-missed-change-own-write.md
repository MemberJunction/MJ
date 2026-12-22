---
"@memberjunction/redis-provider": patch
---

Drop the local cache after a lost Redis subscription when another server's change was missed, even if this server wrote to the cache before the subscription returned.
