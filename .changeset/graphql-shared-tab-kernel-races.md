---
"@memberjunction/graphql-dataprovider": patch
---

Prevent stale JWT token rollbacks during cross-tab token synchronization in `SharedTabKernelHost` and `SharedTabKernelClient` by rejecting earlier-expiring JWT updates and out-of-order token sync generations, while still accepting an earlier-expiring token that comes from a token refresh or belongs to a different user, and prevent orphaned `kernel_rv_complete` messages without an active in-flight RunView entry from bypassing mutation epoch checks and writing stale data into the shared RunView L1 cache. Tabs whose user is not loaded yet now share a kernel scope only when their JWTs have the same issuer and subject, so one user's tab can no longer take another user's token.
