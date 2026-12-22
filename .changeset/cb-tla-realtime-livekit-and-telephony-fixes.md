---
"@memberjunction/ai-bridge-livekit-native": patch
"@memberjunction/ai-bridge-server": patch
"@memberjunction/ai-realtime-client": patch
"@memberjunction/livekit-room-core": patch
"@memberjunction/livekit-room-server": patch
"@memberjunction/meeting-providers": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/telephony-adapters": patch
---

Fix concurrency, lifecycle, and state-transition bugs across realtime bridge, LiveKit room, realtime client, meeting provider, realtime runtime, and telephony adapter packages:
- Guard connect/disconnect races, worker restarts, late worker messages, avatar disposal callbacks, and audio/video clock segment synchronization in `@memberjunction/ai-bridge-livekit-native`.
- Fix scheduled bridge row transitions, webhook replay-cache poisoning, bridge session teardown re-entrancy, transcript scribe transfer, room turn moderator exclusion, calendar watcher cursor advancement, and SIP connect/disconnect races in `@memberjunction/ai-bridge-server`.
- Fix OpenAI realtime response-create queue and error-frame handling, ElevenLabs tool-result nudge timers and pending connect cancellation, and post-mic-capture disconnect leaks in `@memberjunction/ai-realtime-client`.
- Guard room controller connect/disconnect ownership, device hot-swap listener lifecycle, and screen-share policy revocation in `@memberjunction/livekit-room-core`.
- Add optimistic CAS updates for `RoomStateJSON` with sticky `E2EEEnabled`, atomic handoff offer status transitions, and synchronous dial-in rate-limit reservation in `@memberjunction/livekit-room-server`.
- Refresh stale Zoom recording caches during transcript retry polling, guard concurrent `Failed -> Processing` transcript resume transitions, and ensure atomic recording upload and `MJ: Files` registration in `@memberjunction/meeting-providers`.
- Isolate per-start local media, external audio tap, and hardware microphone leases across session restarts, guard late driver callbacks, keep in-flight recording shards durable for keepalive flush and retry failed terminal ACKs, and harden `RealtimeSessionEventHub` reconnect/teardown fencing in `@memberjunction/realtime-runtime`.
- Add pre-attach tombstones and `Dispose()` fencing in `CallLifecycleTracker`, epoch-fenced SIP room claims and `roomByBridge` cleanup in `LiveKitSipTelephonyService`, reference-counted shared `Interaction` ownership across handoffs and cold starts in `RoomCallSessionStarter`, and prevent outbound capacity lease leaks when provider resolution fails in `@memberjunction/telephony-adapters`.
