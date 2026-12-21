---
"@memberjunction/server": patch
---

Expose the config-free `@memberjunction/server/realtime-sessions` subpath export (`realtimeSessions/core.ts`) and extract `CreateVerifyLinkRouter` (used by `CreateRealtimeVerifyRouter`), adding positive-integer validation for `redeemWindowMs` (`1`–`2_147_483_647` ms) and `redeemPerIp` (`>= 1`) and router-local 4xx/404 handling with security headers and shared per-IP throttling.
