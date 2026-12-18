---
"@memberjunction/server": patch
---

Expose the config-free `@memberjunction/server/realtime-sessions` subpath export (`realtimeSessions/core.ts`) and extract the reusable config-free `CreateVerifyLinkRouter` helper (with `CreateRealtimeVerifyRouter` delegating to it with no behavior change).
