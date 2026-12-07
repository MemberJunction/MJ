---
"@memberjunction/core": patch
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

- **F22**: Enforce verified identity matching and invited-attendee authorization across Zoom (manual-approval registrants only, paginated; excluding auto-approval self-registrants, PMI, and unpinned recurring series), Microsoft Teams, and Google Meet (authoritative joined-participant Calendar lookup with ±2h occurrence window); derive Google delegation subject strictly server-side from `contextUser` and connected accounts; enforce non-Owner immutability on `MJ: Users.Email`; export `RunHostOwnedScheduledTranscriptFetch` library entry point ready for scheduled-job wiring.
- **F23**: Expose `Notetaker.*` lifecycle entry points (`StartSession`, `IngestShard`, `AppendScratchpadAnchor`, `FinalizeAndTranscribe`, `GenerateEnhancedNotes`, `PublishNoteToArtifact`) as typed `BaseRemotableOperation` Remote Operations (`RequiredScope = 'entity:update'`, `DisallowMagicLinkScope = true`, sanitized non-policy errors), register them in `ServerBootstrap` and `ServerBootstrapLite`, and restrict transitions past `'Preparing'` to authorized server operations. `Notetaker.StartSession` is the sole create path for new `MJ: Notetaker Sessions` records.
- **F24**: Protect `OwnerUserID`, `AudioRetentionPolicy`, and `VisibilityScope` on `MJNotetakerSessionEntityServer`, fail closed when user context is missing on `MJNotetakerRecordingShardEntityServer`, enforce entity server guards independent of provider type, and add an opt-in `EnforceSyncValidateOnTransactionVariable` hook on `BaseEntity` (enabled only on `MJUserEntityServer`, `MJNotetakerSessionEntityServer`, and `MJNotetakerRecordingShardEntityServer`) so `TransactionVariable` substitution cannot bypass synchronous server invariants without adding repo-wide transaction-group overhead.
- **F25**: Verify `contextUser` Read permission on target `(HostEntityID, HostRecordID)` records using shared `BuildValidatedHostRecordWhereClause` in `@memberjunction/core` before linking transcripts or starting notetaker sessions (validating initial participants prior to persisting a `'Recording'` session).
- **F26**: Validate `LocalWhisperSpeechToText` loopback hosts at call time and label local STT runs accurately; bound client-supplied `DisclosurePostedAt`, shard `RecordedAt`, and `AudioDeleteAfterAt` (90-day ceiling) against server time; redact raw upstream HTTP error bodies from caller-facing errors; withhold `StartURL` when an Owner creates a meeting on behalf of another host; deduplicate attached-file transcript imports; consolidate shared provider parsing and retry helpers into base classes.
