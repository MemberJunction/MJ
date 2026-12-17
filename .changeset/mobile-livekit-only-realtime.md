---
"@memberjunction/mobile-app": patch
---

Switch MobileApp realtime voice and meetings to LiveKit-only transport backed by `@livekit/react-native`, `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core` (ADR-2), removing the legacy direct OpenAI WebRTC client path. Adds iOS background audio (`UIBackgroundModes: ["audio"]`), Android foreground microphone permissions, LiveKit Expo config plugins, wired voice-mode controls (mute, speaker/earpiece route, `pref.voiceResponses` audio toggle, model/voice metadata), and multi-person + agent MJ Meet room support with optional video rendering.
