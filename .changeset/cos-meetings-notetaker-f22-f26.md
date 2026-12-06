---
"@memberjunction/core": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/ai": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-llamacpp": patch
"@memberjunction/ai-agents": patch
"@memberjunction/core-actions": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Harden meeting transcript sources, meeting providers, and notetaker server operations (F22–F26):

- **F22**: Enforce verified identity matching and invited-attendee authorization across Zoom, Microsoft Teams, and Google Meet transcript sources; derive Google delegation subject strictly server-side from `contextUser` and connected accounts; enforce non-Owner immutability on `MJ: Users.Email`; add host-owned scheduled transcript fetch support.
- **F23**: Expose `Notetaker.*` lifecycle entry points (`StartSession`, `IngestShard`, `AppendScratchpadAnchor`, `FinalizeAndTranscribe`, `GenerateEnhancedNotes`, `PublishNoteToArtifact`) as typed `BaseRemotableOperation` Remote Operations, register them in `ServerBootstrap` and `ServerBootstrapLite`, and restrict transitions past `'Preparing'` to authorized server operations.
- **F24**: Protect `OwnerUserID`, `AudioRetentionPolicy`, and `VisibilityScope` on `MJNotetakerSessionEntityServer`, fail closed when `ContextCurrentUser` is missing on `MJNotetakerRecordingShardEntityServer`, and enforce entity server guards independent of provider type.
- **F25**: Verify `contextUser` Read permission on target `(HostEntityID, HostRecordID)` records before `DefaultTranscriptPersistenceStore.PersistTranscript` links a transcript.
- **F26**: Pin `LocalWhisperSpeechToText` to loopback hosts and label local STT runs accurately; bound client-supplied `DisclosurePostedAt` and `RecordedAt` timestamps against server time; redact raw upstream HTTP error bodies from caller-facing errors; withhold `StartURL` when an Owner creates a meeting on behalf of another host; deduplicate attached-file transcript imports; consolidate shared provider parsing and retry helpers into base classes.
