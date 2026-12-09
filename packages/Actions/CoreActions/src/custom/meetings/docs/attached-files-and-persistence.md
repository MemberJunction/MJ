# Attached File Ingestion, Transcript Parsing & Persistence

> [Core Actions Root](../../../../README.md) / [Meetings](../README.md) / **Attached Files & Persistence**

This guide covers local/uploaded transcript ingestion (`AttachedFileTranscriptSource`), the multi-format transcript parser (`transcript-parsing.ts`), and the idempotent, RLS-aware persistence layer (`DefaultTranscriptPersistenceStore`) shared by all meeting transcript drivers.

---

## 1. Attached File Transcript Source (`AttachedFileTranscriptSource`)

| Property | Value |
|---|---|
| Registration | `@RegisterClass(BaseTranscriptSource, 'AttachedFileTranscriptSource')` |
| Source File | [`attached-file-transcript-source.ts`](../attached-file-transcript-source.ts) |
| `RequiresProviderCredentials` | `false` (reports `CredentialMode = 'LocalFile'`) |
| `TranscriptSourceKind` | `'FileUpload'` |
| Max File Size | `10 MiB` (`10 * 1024 * 1024` bytes) |

### Input Modes (Mutually Exclusive)

1. **`TranscriptFileID` (`MJ: Files.ID`):**
   - Loads the `MJ: Files` entity **strictly as `contextUser`** so callers can never read another user's private file.
   - Resolves the backing storage driver and object key via `FileStorageEngine.Instance.ResolveFileObject(..., contextUser, 'Read')` and fails closed if authorization fails (never falls back to an unrelated storage account).
   - Canonical external key: `file:<fileId>`.
2. **`InlineContent` (programmatic / direct text ingestion):**
   - Accepts raw VTT, SRT, JSON, or plain-text content directly on `TranscriptMeetingRequest.InlineContent` (with optional `InlineFormat` hint).
   - Canonical external key: `inline:<sha256(InlineContent)>`.

> **Security invariant:** `TranscriptFileID` and `InlineContent` are **mutually exclusive** — passing both throws an error so inline text can never bypass `MJ: Files` ACL checks or hijack a `file:<id>` idempotency key.

---

## 2. Multi-Format Transcript Parsing (`transcript-parsing.ts`)

All parsers are pure, browser- and server-safe, and implemented with linear-time index scanning (no catastrophic backtracking / ReDoS risk).

| Function | Input Format | Key Capabilities |
|---|---|---|
| `NormalizeTranscriptText(raw, formatHint?)` | Auto-detect (`vtt` \| `srt` \| `json` \| `text`) | Strips UTF-8 BOM, detects `WEBVTT`, VTT/SRT timestamp arrows (`-->`), JSON payloads, or plain text |
| `ParseWebVttTranscript(vtt)` | WebVTT (Zoom, Microsoft Teams) | Parses `HH:MM:SS.mmm` and `MM:SS.mmm` ranges, `<v Speaker>` / `<v.class Speaker>` voice tags, skips `NOTE`/`STYLE`/`REGION` blocks, strips inline tags (`<c>`, `<i>`, `<b>`, `<u>`, `<lang>`, `<ruby>`, `<rt>`) |
| `ParseSrtTranscript(srt)` | SubRip (`.srt`) | Parses `HH:MM:SS,mmm --> HH:MM:SS,mmm` cues, numeric cue counters, and speaker prefixes |
| `ParseGoogleMeetTranscriptEntries(entries, namesByResource?)` | Google Meet REST API v2 `TranscriptEntry[]` | Maps `participant` resource names to speaker display names and converts protobuf duration offsets or RFC-3339 timestamps to relative ms |
| JSON & Plain Text (via `NormalizeTranscriptText`) | `{ entries }`, `{ segments }`, `{ utterances }`, `Segment[]`, or speaker-prefixed lines | Extracts `Speaker: Text` while ignoring directives (`ACTION:`, `TODO:`, `DECISION:`, `NOTE:`, `SUMMARY:`, `TOPIC:`) |

### Normalized Output (`ParsedTranscript`)
- `Segments`: zero-based monotonic `Sequence`, `StartMs`, `EndMs`, `Speaker`, stable machine `SpeakerKey` (`SPEAKER_1`, `SPEAKER_2`, ...), and `Text`.
- `Turns`: consecutive utterances by the same speaker merged into readable turns.
- `PlainText`: newline-delimited `Speaker: Text` representation.
- `Speakers`, `DurationMs`, `WordCount`, and resolved `Format`.

---

## 3. Idempotent Persistence & Authorization (`DefaultTranscriptPersistenceStore`)

Implemented in [`transcript-persistence-store.ts`](../transcript-persistence-store.ts), writing normalized records across three MJ Core entities:

| Entity | Purpose | Key Defaults / Semantics |
|---|---|---|
| `MJ: Transcripts` | Master transcript record | `VisibilityScope = 'Private'`, `OwnerUserID = contextUser.ID`, `Status` transitions `Processing` -> `Ready` (or `Failed`), stores `MetadataJSON`, `SegmentCount`, `WordCount`, `DurationMs`, `ActiveTranscriptionRunID` |
| `MJ: Transcription Runs` | Execution/import run lineage | `RunNumber` (`1`, or `MAX(RunNumber) + 1` on retry), `RunKind = 'Import'`, `ExecutionLocation = 'ExternalProvider'`, `DiarizationMethod` (`ProviderLabels` \| `None`) |
| `MJ: Transcript Segments` | Ordered, timestamped utterances | `Sequence`, `StartMs`, `EndMs`, `AudioChannel = 'External'`, `SpeakerKey`, `SpeakerLabel`, `Text`, `IsFinal = true` |

### Deduplication, Privacy & Non-Destructive Retries

1. **Pre-dedup host record authorization (`VerifyHostRecordReadAccess`):** Whenever `HostEntityID` + `HostRecordID` are supplied to link a transcript polymorphically to another entity record, the store verifies `contextUser` has `CanRead` on the host entity **and** can actually read that exact record via a caller-scoped `RunView` before deduplication or persistence. Unauthorized requests throw `TranscriptAuthorizationError('HOST_RECORD_NOT_READABLE')`.
2. **Privacy-preserving idempotency (`FindExistingByExternalKey`):**
   - Looks up `(MeetingProviderID, ExternalTranscriptKey)`.
   - If the caller owns or can read the existing row (checked via caller-scoped `RunView` honoring DB RLS / `ResourcePermission`):
     - `Status === 'Ready'` + `ActiveTranscriptionRunID` -> returns `Deduplicated: true` immediately without re-downloading from the provider.
     - `Status === 'Pending' | 'Processing' | 'Streaming'` -> returns `Status: 'NotReady'` (never falsely reports `Ready`).
     - `Status === 'Failed'` -> resumes non-destructively on the same `MJ: Transcripts` row with a new `MJ: Transcription Runs` row (`RunNumber + 1`), preserving failed run history.
   - If **another user** owns a `Private` copy under the canonical key, the store never discloses or returns it; instead `BaseTranscriptSource` derives a deterministic owner-scoped key (`<canonicalKey>#owner:<userId>`, SHA-256 clamped to 500 chars) and persists the caller's own `Private` copy.

---

## Usage Example (Attached `MJ: Files` Transcript)

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'TranscriptFileID', Value: '7d1c4b2e-9a8f-4e11-8d2a-1234567890ab' },
        { Name: 'Title', Value: 'Board Meeting Recording Transcript' },
        { Name: 'LanguageCode', Value: 'en-US' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Meetings README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
- Related: [Zoom](./zoom.md) | [Microsoft Teams](./microsoft-teams.md) | [Google Meet](./google-meet.md)
