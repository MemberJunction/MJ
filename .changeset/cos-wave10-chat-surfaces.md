---
"@memberjunction/ai-agents": minor
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add Wave 10 chat work-surface drivers (`SlackSurface` and `TeamsChatSurface`) under `BaseWorkSurfaceSource` with fail-closed per-channel selection, separate opt-in `IncludeDirectMessages` switch, pre-write exclusions, HMAC-SHA256 Slack signature + replay-window verification, Microsoft Graph `clientState` verification, and channel member identity resolution for Collaboration space channel bindings (MJ PR #7139 Section 8A / Wave 10).
