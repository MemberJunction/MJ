---
"@memberjunction/ai-agents": patch
"@memberjunction/server": patch
"@memberjunction/realtime-runtime": patch
---

Wire a collecting `SendContextNote` sink in `SessionManager.notifyChannelPluginsSessionStarted` and `RealtimeChannelServerHost.OnSessionStarted` so startup channel context notes (such as `MediaChannelServer`'s `[media-library]` kit manifest) are captured instead of dropped on client-direct realtime sessions, surfaced on `StartRealtimeClientSessionResult.InitialContextNotes` (filtered against excluded channels in `ClientPolicy`), and delivered by `RealtimeSessionRuntime` once the live control channel opens. Also emit a `LogWarning` in `MediaChannelServer.OnSessionStarted` if a media-kit note is built without a `SendContextNote` sink on the server channel context.
