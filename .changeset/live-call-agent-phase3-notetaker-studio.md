---
"@memberjunction/ai-agents": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Implement Live Call Agent Phase 3 for Browser Notetaker Studio: add dual-track `BrowserNotetakerMediaHost.CreateRealtimeAudioTap()` with RMS VAD hysteresis and WebRTC stream mixing without touching `MJOPUS1` shards, add org-gated Live Call Agent multi-agent picker (`DefaultAgentResolver` + `UserInfoEngine` persistence) and side-by-side silent Live Cards rail in `<mj-notetaker-studio>`, wire L3 `NotetakerStudioResourceComponent` navigation and confirmation handlers, and add post-call `LoadNotetakerSessionCardContext` + `AttachLiveAgentSession` verified card citations in `BaseNotetaker`.
