---
"@memberjunction/server": patch
---

Log custom page-builder failures in `CreateVerifyLinkRouter` at most once per builder per rate-limit window with a count of suppressed failures since the previous log line so ongoing builder outages remain visible without per-request log amplification, expand unit tests for per-builder log isolation and the exact HTTP `500` middleware boundary, and update the server-extension `README.md` example to use `Initialize(context)` with `context.app.use(...)`.
