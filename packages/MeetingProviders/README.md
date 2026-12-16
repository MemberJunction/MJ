# `@memberjunction/meeting-providers`

Unified external meeting platform infrastructure for MemberJunction. Provides strongly-typed provider registries, multi-account configuration (`MJ: Meeting Provider Accounts`), fail-closed credential resolution, meeting scheduling, transcript retrieval/normalization, and cloud recording archival into **MJStorage** (`@memberjunction/storage`) with optional `MJ: Files` registration.

## Table of Contents

- [Architecture](#architecture)
- [Providers](#providers)
- [Credential Resolution Precedence](#credential-resolution-precedence)
- [Recording Sync & Path Templates](#recording-sync--path-templates)
- [Programmatic Usage](#programmatic-usage)
- [Thin Core Actions](#thin-core-actions)

---

## Architecture

```mermaid
flowchart TD
    Caller["Server Code / CoreActions"] --> Engine["MeetingProviderEngine (BaseEngine)"]
    Caller --> Meeting["BaseMeetingProvider"]
    Caller --> Transcript["BaseTranscriptSource"]
    Caller --> Sync["MeetingRecordingSyncService"]

    Engine --> MP["MJ: Meeting Providers"]
    Engine --> MPA["MJ: Meeting Provider Accounts"]

    Meeting --> Cred["DefaultMeetingCredentialResolver"]
    Transcript --> Cred
    Sync --> Transcript

    Cred --> UserOAuth["1. Per-User OAuth (MJ: User Connected Accounts)"]
    Cred --> ExplicitAcct["2. Explicit MeetingProviderAccountID"]
    Cred --> DefaultAcct["3. Default Active MeetingProviderAccount"]
    Cred --> LegacyOrg["4. Legacy MeetingProvider.OrgCredentialID"]

    Sync --> Naming["meeting-recording-naming.ts"]
    Sync --> Download["DownloadBoundedRecording (SSRF + Size Cap)"]
    Sync --> Storage["MJStorage (FileStorageEngine + StorageAccessEvaluator)"]
    Storage --> Files["MJ: Files (optional registration)"]
```

### Key Modules

| Path | Responsibility |
|---|---|
| `src/engine/meeting-provider-engine.ts` | `MeetingProviderEngine` (`BaseEngine` / `BaseSingleton`) caching `MJ: Meeting Providers` and `MJ: Meeting Provider Accounts` |
| `src/base/meeting-provider-credentials.ts` | 4-tier fail-closed credential resolution (`UserOAuth` → explicit account → default account → legacy `OrgCredentialID`) |
| `src/base/base-meeting-provider.ts` | Abstract meeting lifecycle driver (`CreateMeeting`, `UpdateMeeting`, `DeleteMeeting`) with retry & owner enforcement |
| `src/base/base-transcript-source.ts` | Abstract transcript & recording driver with occurrence pinning, org-credential attendee authorization gate, retry, and idempotency |
| `src/base/meeting-recording-types.ts` | Strongly-typed recording descriptors, storage options, account `Configuration` JSON shape, and sync results |
| `src/base/meeting-recording-naming.ts` | Deterministic, path-traversal-safe directory & file name builder with token interpolation |
| `src/base/meeting-recording-download.ts` | SSRF-validated, redirect-safe, memory-bounded binary media downloader |
| `src/base/meeting-recording-sync.service.ts` | End-to-end orchestrator merging account defaults, uploading into MJStorage, and optionally registering `MJ: Files` |

---

## Providers

Each concrete provider lives in its own subfolder with platform-specific setup, OAuth scopes, API endpoints, and recording details:

| Provider | Driver Key(s) | Capabilities | Documentation |
|---|---|---|---|
| **Zoom** | `ZoomMeetingProvider`, `ZoomTranscriptSource` | Schedule/update/delete meetings, WebVTT transcripts, cloud audio (`M4A`) & video (`MP4`) recordings | [Zoom Provider README](./src/providers/zoom/README.md) |
| **Microsoft Teams** | `TeamsTranscriptSource` | Microsoft Graph WebVTT transcripts, Graph `/onlineMeetings/{id}/recordings` (`MP4`) | [Microsoft Teams Provider README](./src/providers/teams/README.md) |
| **Google Meet** | `GoogleMeetTranscriptSource` | Meet v2 API transcripts (RS256 DWD & OAuth), Meet recordings downloaded via Google Drive API | [Google Meet Provider README](./src/providers/google-meet/README.md) |
| **Attached File** | `AttachedFileTranscriptSource` | Local `MJ: Files` (via `FileStorageEngine.ResolveFileObject`) or inline VTT/SRT/JSON/text ingestion | [Attached File Provider README](./src/providers/attached-file/README.md) |
| **MJ Meet** | `MJMeetProvider`, `MJMeetTranscriptSource` | Native Core `MJ: Meetings` scheduling/update/cancel/get, `MJ: Transcripts` & `MJ: Transcript Segments` retrieval, MJ Storage recording URLs, `RequiresProviderCredentials = false` (zero OAuth required) | Built-in (`src/providers/mj-meet/`) |

---

## Credential Resolution Precedence

`DefaultMeetingCredentialResolver` resolves credentials strictly in this order:

1. **Per-user OAuth (`UserOAuth`)**: Looks up `contextUser`'s own `MJ: User Connected Accounts` + encrypted `MJ: User Connected Account Tokens`. If the user has a non-`Disconnected` account that is revoked, expired, unbound, or lacks required scopes, resolution **fails closed** (`null`) and never silently escalates to an organization credential.
2. **Explicit `MeetingProviderAccountID` (`OrgCredential`)**: When the caller specifies `MeetingProviderAccountID`, resolves that active `MJ: Meeting Provider Accounts` row (verifying it belongs to the requested provider) and loads its `CredentialID` via `CredentialEngine`.
3. **Default active `MJ: Meeting Provider Accounts` row (`OrgCredential`)**: Resolves the provider's active account with `IsDefault = 1` (enforced unique per `MeetingProviderID` by `UX_MeetingProviderAccount_DefaultPerProvider`).
4. **Legacy `MeetingProvider.OrgCredentialID` fallback (`OrgCredential`)**: Preserves full backward compatibility with deployments configured directly on `MJ: Meeting Providers`.

> **Security invariant:** Whenever `Mode === 'OrgCredential'`, `BaseTranscriptSource` enforces a **non-bypassable** host/attendee authorization gate (`FetchMeetingParticipants`) pinned to the exact meeting occurrence **before** reading transcripts or downloading recordings.
>
> **Native Providers (`RequiresProviderCredentials = false`):** Both `BaseMeetingProvider` and `BaseTranscriptSource` expose `RequiresProviderCredentials` (default `true`). Native drivers such as `MJMeetProvider` and `MJMeetTranscriptSource` override this to `false`, skipping external OAuth/connected-account lookup completely and operating directly on Core `MJ: Meetings`, `MJ: Transcripts`, and MJ Storage strictly under the calling `contextUser` (`CredentialMode: 'Native'`). Call `MeetingProviderEngine.Instance.ProviderRequiresCredentials(provider)` to query credential requirements dynamically.

---

## Recording Sync & Path Templates

### Account Defaults + Per-Call Overrides

An `MJ: Meeting Provider Accounts` record can store organization defaults:

- `DefaultStorageAccountID` — default `MJ: File Storage Accounts` destination
- `DefaultBaseDirectory` — default prefix inside the storage account (e.g., `meetings/recordings`)
- `Configuration` — optional JSON matching `MeetingProviderAccountConfiguration`:
  ```json
  {
    "DefaultMediaSelection": "audio",
    "DirectoryMode": "per-meeting",
    "SubdirectoryTemplate": "{{provider}}/{{year}}/{{month}}/{{date}}_{{title}}",
    "AudioFileNameTemplate": "{{title}}_audio_{{date}}",
    "VideoFileNameTemplate": "{{title}}_video_{{date}}",
    "AppendDate": true,
    "DateFormat": "YYYY-MM-DD",
    "RegisterMJFile": true,
    "SkipExisting": true,
    "MaxFileSizeBytes": 524288000
  }
  ```

Explicit call-time `MeetingRecordingStorageOptions` override account defaults cleanly.

### Directory Modes

| `DirectoryMode` | Default Subdirectory Layout |
|---|---|
| `flat` | *(none — writes directly under `BaseDirectory`)* |
| `per-meeting` | `{{date}}_{{title}}` (also enabled via `CreateMeetingDirectory: true`) |
| `per-provider` | `{{provider}}` |
| `per-date` | `{{year}}/{{month}}/{{day}}` |

Supply `SubdirectoryTemplate` to override the directory layout with any custom token combination.

### Supported Naming Tokens

| Token | Example Value |
|---|---|
| `{{title}}` | `Q4_Roadmap_Review` |
| `{{provider}}` | `zoom`, `microsoft_teams`, `google_meet` |
| `{{mediaType}}` | `audio`, `video`, `transcript` |
| `{{recordingType}}` | `audio_only`, `shared_screen_with_speaker_view`, `teams_recording` |
| `{{date}}` | `2026-12-09` (or `20261209`, `2026-12-09_143000` per `DateFormat`) |
| `{{datetime}}` | `2026-12-09_143000` (UTC) |
| `{{year}}`, `{{month}}`, `{{day}}` | `2026`, `12`, `09` (UTC) |
| `{{meetingId}}` | Provider meeting/occurrence ID (sanitized) |
| `{{recordingId}}` | Provider recording ID (sanitized) |
| `{{index}}` | 1-based index among recordings of the same `mediaType` |
| `{{ext}}` | `m4a`, `mp4`, `vtt` |

All segments are sanitized against path traversal (`..`), control/null bytes, percent-encoded slashes, and cross-platform illegal characters, and duplicate recordings in the same batch are automatically disambiguated.

---

## Programmatic Usage

```typescript
import {
    MeetingProviderEngine,
    RetrieveMeetingTranscript,
    SyncMeetingRecordings,
} from '@memberjunction/meeting-providers';

// 1. Inspect configured accounts
await MeetingProviderEngine.Instance.Config(false, contextUser, metadataProvider);
const defaultZoomAccount = MeetingProviderEngine.Instance.GetDefaultAccountForProvider(zoomProviderId);

// 2. Retrieve transcript
const transcript = await RetrieveMeetingTranscript(
    {
        JoinUrl: 'https://us02web.zoom.us/j/12345678901',
        Title: 'Architecture Sync',
        MeetingProviderAccountID: defaultZoomAccount?.ID,
    },
    contextUser,
    { MetadataProvider: metadataProvider }
);

// 3. Sync cloud audio + video recordings into MJStorage
const syncResult = await SyncMeetingRecordings(
    {
        JoinUrl: 'https://us02web.zoom.us/j/12345678901',
        Title: 'Architecture Sync',
        MeetingProviderAccountID: defaultZoomAccount?.ID,
    },
    contextUser,
    {
        Storage: {
            MediaSelection: 'both',
            StorageAccountName: 'Corporate Recordings S3',
            BaseDirectory: 'meetings/recordings',
            DirectoryMode: 'per-meeting',
            AppendDate: true,
            RegisterMJFile: true,
            SkipExisting: true,
        },
        MetadataProvider: metadataProvider,
    }
);
```

---

## Thin Core Actions

External agents, workflows, and GraphQL callers invoke this package through thin wrappers in `@memberjunction/core-actions`:

- **`Create Platform Meeting`** — schedules meetings via `CreatePlatformMeeting`
- **`Get Meeting Transcript`** — retrieves transcripts via `RetrieveMeetingTranscript` and optionally pulls recordings when `DownloadRecordings` is `'audio' | 'video' | 'both'`
- **`Sync Meeting Recordings`** — dedicated recording sync action delegating directly to `SyncMeetingRecordings`
