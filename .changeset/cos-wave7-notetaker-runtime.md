---
"@memberjunction/ai": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-llamacpp": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/desktop-app": minor
"@memberjunction/realtime-runtime": minor
---

Add Workstream D normalized transcript and pluggable Notetaker runtime (Wave 7): diarized `BaseSpeechToText` / `AISpeechToTextRunner` with OpenAI diarization and `LocalWhisperSpeechToText` driver + benchmark, `BaseNotetaker` / `StandardNotetaker` with mandatory disclosure enforcement, dual-track `MJOPUS1` shard assembly and immediate default retention purge, `NotetakerArtifactPermissionDelegate`, `NotetakerAudioRetentionJanitorDriver` (shipped Disabled), `DesktopNotetakerController` (menu-bar/tray pulse, floating scratchpad HUD, global shortcut, meeting-start notifications, `mj://notetaker/:sessionId` deep links, `ElectronAudioCaptureHost`), `MobileNotetakerController` + `EncryptedOfflineShardQueue`, and `NotetakerBrowserCaptureSession`.
