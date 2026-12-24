---
"@memberjunction/mobile-app": patch
---

Port and harden LiveKit-only realtime voice and MJ Meet room support (`cpv1-2A`) onto `origin/next`, backed by `@livekit/react-native`, `@memberjunction/livekit-room-core`, and `@memberjunction/mj-livekit-core`. Removes the legacy direct WebRTC driver path (`rn-media-host.ts`, `rn-realtime-driver.ts`), adds iOS background audio and Android foreground microphone permissions plus LiveKit Expo config plugins while preserving `app.config.ts` white-label stamping, wires mute/unmute, speaker/earpiece route switching, `UserInfoEngine`-synced `pref.voiceResponses` (keeping human participants audible in Meet rooms), epoch-guarded teardown, optional `MeetVideoGrid`, and Hermes bundle-diet stubs (`sql-schema-ddl-stub.cjs`, `livekit-effects-stub.cjs`) without regressing `viewing-core` or `tours` Metro diet rules.
