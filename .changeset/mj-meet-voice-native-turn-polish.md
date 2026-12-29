---
"@memberjunction/ai-agents": patch
"@memberjunction/ai-bridge-server": patch
"@memberjunction/livekit-room-server": patch
"@memberjunction/telephony-adapters": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/ng-realtime-media": patch
"@memberjunction/ng-livekit-room": patch
"@memberjunction/ng-mj-livekit-room": patch
"@memberjunction/ng-explorer-core": patch
---

MJ Meet polish: restore model, voice, and persona/avatar selection on Meet Home and the in-room AI Agents panel (honoring `REALTIME_ADVANCED_SESSION_CONTROLS` and per-agent `realtime.allowUserModelOverride` / default model); hydrate active room agent rosters (`GetLiveKitRoomAgents`), surface removal errors cleanly, and replace "Remove & Ban" with "Remove Agent" on AI participants; switch default multi-agent turn-taking to model-native live roster awareness (preserving `MJ_REALTIME_MODERATOR_MODE=on`); fix chat message duplication via server-ID reconciliation, project the stage action strip cleanly above the footer control bar without overlapping chat or video nameplates, polish Green Room pre-join layout and device defaults, enable Whiteboard and Pinning in Meet, and refresh `ServerBootstrap` class registrations.
