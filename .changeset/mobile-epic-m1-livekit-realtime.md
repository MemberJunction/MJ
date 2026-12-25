---
"@memberjunction/mobile-app": patch
"@memberjunction/livekit-room-core": patch
"@memberjunction/livekit-room-server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/mj-livekit-core": patch
"@memberjunction/server": patch
"@memberjunction/ai-agents": patch
---

Port and harden LiveKit-only realtime voice and MJ Meet room support (`cpv1-2A`) onto `origin/next`, backed by `@livekit/react-native`, `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core`. Pin `@livekit/react-native-expo-plugin` to `1.1.0` so peer ranges and native WebRTC imports match `@livekit/react-native@2.12.0` and `@livekit/react-native-webrtc@144.2.0`. Add canonical `mj.callControl` L0 call-control messaging (`EndVoiceCall`, `StopScreenShare`, `StopCamera`) with server-side bridge host tools, server-originated/agent-only client authorization, and composed local tool handlers. Forward optional `ConversationID` through `StartLiveKitAgentRoomSession`, `MJLiveKitSessionBinding`, `MobileVoiceSession`, and `app/voice-mode.tsx` with server-side ownership validation and `CreateBridgeSessionTranscriptSink` transcript persistence. Expand Metro bundle-diet rules and polyfill deduplication (`web-streams-polyfill`, `buffer`, `expo/virtual/streams`, ES built-in shims, unused `@livekit/react-native` and server-only transitive modules) so exported iOS and Android Hermes `.hbc` bundles remain below the 12.0 MB target.
