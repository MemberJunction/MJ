---
"@memberjunction/livekit-room-server": patch
"@memberjunction/server": patch
---

Extend `LiveKitEgressService` with additive `FileType` (`'MP4' | 'OGG'`) support on canonical `MeetingRecordingMode` (`'Composite' | 'AudioOnly' | 'PerTrack'`) plus `StartTrackRecording` (`startTrackEgress` + `DirectFileOutput`) while preserving zero `MJStorage` coupling, and harmonize shared `RegisterEgressRecordingFile` in `@memberjunction/server` for composite, audio-only, and per-track `MJ: Files` recording registration alongside multi-segment `RegisterMeetingRecordingFile`.
