---
"@memberjunction/ai-bridge-server": patch
"@memberjunction/livekit-room-server": patch
---

Add domain-neutral `SuppressInboundAudioDuringGreeting` handling in `AIBridgeEngine` (explicit drop-vs-buffer inbound audio policy, hard-max failsafe timer, `WaitForReady` sequencing, and bounded mid-window model recovery greeting re-trigger) and propagate it through `LiveKitAgentRoomCoordinator` alongside clean room-close self-termination via `BridgeDisconnectReason`.
