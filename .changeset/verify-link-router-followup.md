---
"@memberjunction/server": patch
---

Log custom page-builder failures in `CreateVerifyLinkRouter` once per router instance instead of on every request, expand middleware 5xx and 4xx fallback test coverage, and update the server-extension `README.md` example to derive both mount path and `ActionPath` from `context.config.RootPath`. Note: setting `realtime.identityVerification.rateLimits.redeemPerIp` or `redeemWindowMs` to `0` is now a configuration error (both must be positive integers, with `redeemWindowMs` capped at `2_147_483_647` ms).
