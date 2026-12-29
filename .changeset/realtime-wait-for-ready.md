---
"@memberjunction/ai": patch
"@memberjunction/ai-bridge-base": patch
"@memberjunction/ai-bridge-livekit": patch
"@memberjunction/ai-bridge-zoom": patch
"@memberjunction/ai-bridge-teams": patch
"@memberjunction/ai-bridge-slack": patch
"@memberjunction/ai-bridge-discord": patch
"@memberjunction/ai-bridge-googlemeet": patch
"@memberjunction/ai-bridge-webex": patch
"@memberjunction/ai-bridge-server": patch
"@memberjunction/ai-assemblyai": patch
"@memberjunction/ai-inworld": patch
"@memberjunction/ai-openai": patch
"@memberjunction/server": patch
"@memberjunction/telephony-adapters": patch
---

Add optional `WaitForReady?(timeoutMs?: number, signal?: AbortSignal): Promise<void>` to `IRealtimeSession` along with `RealtimeReadinessGate` in `@memberjunction/ai`, `BridgeReadinessGate` and `BaseRealtimeBridge.WaitForReady` in `@memberjunction/ai-bridge-base`, readiness lifecycle wiring across all shipping realtime bridge drivers (`LiveKitBridge`, `ZoomBridge`, `TeamsBridge`, `SlackBridge`, `DiscordBridge`, `GoogleMeetBridge`, `WebexBridge`, `LoopbackBridge`, `OpenAISipBridge`, and `BaseTelephonyBridge`), `WaitForReady(timeoutMs?, signal?)` gate conformance on `AssemblyAIRealtimeSession` and `InworldRealtimeSession` with deterministic timeout, `AbortSignal`, and timer/listener cleanup, and closed JSON value types for `RealtimeConfigValue`/`RealtimeConfigRecord` and `BridgeConfigurationValue`/`BridgeConfigurationRecord`.

**Driver Obligation (`BaseRealtimeBridge`):** `BaseRealtimeBridge` defaults to `'pending'` readiness until `Connect` completes. Custom or third-party `BaseRealtimeBridge` subclasses MUST call `beginConnectAttempt()`, `completeConnectAttempt(generation)` (throwing if superseded), and `endConnectAttempt(reason?, generation?)` in `Connect`, `Disconnect`, and endpoint-ended handlers so `WaitForReady()` settles deterministically rather than remaining pending.
