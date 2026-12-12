---
"@memberjunction/ai-agents": patch
"@memberjunction/ai-bridge-base": patch
"@memberjunction/ai-bridge-livekit": patch
"@memberjunction/ai-bridge-livekit-native": patch
"@memberjunction/ai-bridge-server": patch
"@memberjunction/livekit-room-core": patch
"@memberjunction/livekit-room-server": patch
"@memberjunction/ng-livekit-room": patch
"@memberjunction/ng-mj-livekit-room": patch
"@memberjunction/telephony-adapters": patch
---

Upgrade LiveKit client/server SDK dependency floors (`livekit-client@^2.19.2`, `livekit-server-sdk@^2.15.4`), add canonical `mj.*/lk.*` topic/attribute registries with legacy `lk-*` read compatibility, extend L0 room controller and media-worker RPC/stream/telemetry seams, enforce selective bot metadata permissions and E2EE room refusal, wire server-backed participant audio mute, chat/hand-raise routing, and bridge transcript sink fidelity (`ReplacesPrevious`, `IsThought` exclusion, `narration` hiding, utterance timing, and `UserID` resolution).
