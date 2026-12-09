# Meetings Actions & Provider Drivers

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/meetings/`)

Platform-agnostic meeting scheduling and transcript retrieval for MemberJunction agents, workflows, and automation. This branch owns the thin Action wrappers (`Create Platform Meeting`, `Get Meeting Transcript`), the shared security-enforcing base classes (`BaseMeetingProvider`, `BaseTranscriptSource`), dual-mode credential resolution (`DefaultMeetingCredentialResolver`), multi-format transcript parsing, and idempotent database persistence (`DefaultTranscriptPersistenceStore`).

---

## Provider & Subsystem Deep-Dives

| Area | Documentation | Drivers / Components |
|---|---|---|
| **Zoom** | [Zoom Provider & Transcripts](./docs/zoom.md) | `ZoomMeetingProvider`, `ZoomTranscriptSource`, S2S OAuth & per-user OAuth, occurrence pinning, recording-to-storage extensibility |
| **Microsoft Teams** | [Microsoft Teams Transcripts](./docs/microsoft-teams.md) | `TeamsTranscriptSource`, Microsoft Graph v1.0, delegated & app-only Azure AD auth, attendance report verification |
| **Google Meet** | [Google Meet Transcripts](./docs/google-meet.md) | `GoogleMeetTranscriptSource`, Meet REST API v2, Domain-Wide Delegation RS256 JWT, `userinfo.sub` + Calendar invitee verification |
| **Attached Files & Persistence** | [Attached Files, Parsing & Persistence](./docs/attached-files-and-persistence.md) | `AttachedFileTranscriptSource`, `transcript-parsing.ts` (WebVTT / SRT / JSON / plain text), `DefaultTranscriptPersistenceStore` |

---

## Architecture Overview

```mermaid
graph TD
    subgraph Actions["Core Actions (Thin Wrappers)"]
        CPM["Create Platform Meeting\n(CreatePlatformMeetingAction)"]
        GMT["Get Meeting Transcript\n(GetMeetingTranscriptAction)"]
    end

    subgraph Base["Shared Base Classes (Security & Orchestration)"]
        BMP["BaseMeetingProvider\n• Input validation & IANA TZ\n• Host anti-impersonation\n• Bounded exponential retry"]
        BTS["BaseTranscriptSource\n• Occurrence pinning\n• Mandatory org-cred participant gate\n• Capped readiness polling\n• Idempotent dedup"]
        CRED["DefaultMeetingCredentialResolver\n1. Per-user OAuth (MJ: User Connected Accounts)\n2. Org fallback (MJ: Meeting Providers.OrgCredentialID)"]
        STORE["DefaultTranscriptPersistenceStore\n• MJ: Transcripts (Private default)\n• MJ: Transcription Runs\n• MJ: Transcript Segments"]
        PARSE["transcript-parsing.ts\n• WebVTT, SRT, Meet JSON, Plain text"]
    end

    subgraph Drivers["Registered Platform Drivers"]
        ZM["ZoomMeetingProvider"]
        ZT["ZoomTranscriptSource"]
        TT["TeamsTranscriptSource"]
        GT["GoogleMeetTranscriptSource"]
        AF["AttachedFileTranscriptSource"]
    end

    CPM --> BMP
    GMT --> BTS
    BMP --> CRED
    BTS --> CRED
    BTS --> STORE
    BMP --> ZM
    BTS --> ZT
    BTS --> TT
    BTS --> GT
    BTS --> AF
    ZT --> PARSE
    TT --> PARSE
    GT --> PARSE
    AF --> PARSE
```

### Key Security Invariants

1. **Per-user OAuth takes strict precedence over org credentials.** `DefaultMeetingCredentialResolver` checks `MJ: User Connected Accounts` first and enforces `EvaluateConnectedAccountAccess` (explicit polymorphic agent/app bindings, enabled account type, required scopes). If a user has a non-`Disconnected` connected account that is revoked, expired, errored, or denied, resolution **fails closed** rather than silently escalating to the organization-wide credential.
2. **Mandatory base-class participant authorization under `OrgCredential`.** When `BaseTranscriptSource` falls back to `OrgCredential`, it resolves and pins the exact meeting occurrence **once** (`ResolveMeetingInstance`) and calls `FetchMeetingParticipants` to verify the calling `ContextUser` appears in the authoritative participant list **before** `FindTranscript`, deduplication, `FetchTranscript`, or any database write. Subclasses cannot bypass this gate.
3. **Anti-impersonation on scheduling & mutation.** `BaseMeetingProvider` prevents non-Owner callers from scheduling, updating, or cancelling another host's meeting under `OrgCredential`, and strips `StartURL` whenever an Owner creates a meeting for a different host.
4. **Private-by-default, RLS-safe persistence.** `DefaultTranscriptPersistenceStore` writes `MJ: Transcripts` with `VisibilityScope = 'Private'`, verifies caller `Read` permission on any `(HostEntityID, HostRecordID)` polymorphic link before deduplication, and scopes duplicate external keys per owner (`#owner:<userId>`) so another user's private transcript row is never leaked.

---

## Action & Driver Catalog

### Registered Core Actions

| Action Name | Class Name | Key Input Parameters | Output Parameters / Returns | Notes |
|---|---|---|---|---|
| `Create Platform Meeting` | `CreatePlatformMeetingAction` | `MeetingProviderID` or `MeetingProviderCode`, `Title`, `StartsAt`, `EndsAt`, `TimeZone` (default `UTC`), `Description`, `HostEmail` | `JoinURL`, `ProviderMeetingID`, `DialInDetails`, `StartURL`, `MeetingProviderID`, `CredentialMode`, `HostEmail` | Result codes: `SUCCESS`, `INVALID_PARAMS`, `NOT_AUTHORIZED`, `NOT_CONFIGURED`, `UNSUPPORTED_PROVIDER`, `OPERATION_FAILED`. |
| `Get Meeting Transcript` | `GetMeetingTranscriptAction` | At least one of `JoinUrl`, `MeetingProviderCode`, `MeetingProviderID`, `TranscriptFileID`; optional `ExternalMeetingID`, `Title`, `OrganizerEmail`, `HostEntityID` + `HostRecordID`, `LanguageCode`, `MaxRetryAttempts` | `Status` (`Ready` \| `NotReady` \| `NotConfigured` \| `UnsupportedProvider`), `TranscriptID`, `TranscriptionRunID`, `MeetingProviderID`, `ExternalTranscriptKey`, `CredentialMode`, `Deduplicated`, `SegmentCount`, `WordCount`, `DurationMs`, `Speakers`, `PlainText` | Result codes: `SUCCESS`, `NOT_READY`, `NOT_CONFIGURED`, `UNSUPPORTED_PROVIDER`, `NOT_AUTHORIZED`, `INVALID_PARAMS`, `OPERATION_FAILED`. |

### Registered Provider & Transcript Drivers

| Registration Base | Driver Key | Class Name | Role | Deep-Dive |
|---|---|---|---|---|
| `BaseMeetingProvider` | `ZoomMeetingProvider` | `ZoomMeetingProvider` | Standalone Zoom meeting create, update, delete, owner lookup | [Zoom](./docs/zoom.md) |
| `BaseTranscriptSource` | `ZoomTranscriptSource` | `ZoomTranscriptSource` | Zoom Cloud Recording WebVTT transcript retrieval & occurrence participant verification | [Zoom](./docs/zoom.md) |
| `BaseTranscriptSource` | `TeamsTranscriptSource` | `TeamsTranscriptSource` | Microsoft Teams Graph v1.0 WebVTT transcript retrieval & attendance verification | [Microsoft Teams](./docs/microsoft-teams.md) |
| `BaseTranscriptSource` | `GoogleMeetTranscriptSource` | `GoogleMeetTranscriptSource` | Google Meet REST API v2 structured transcript entry retrieval & DWD/Calendar verification | [Google Meet](./docs/google-meet.md) |
| `BaseTranscriptSource` | `AttachedFileTranscriptSource` | `AttachedFileTranscriptSource` | `MJ: Files` storage & inline text transcript ingestion (no provider credentials required) | [Attached Files & Persistence](./docs/attached-files-and-persistence.md) |

### Supporting Services & Utilities

| File | Primary Exports | Purpose |
|---|---|---|
| `base-meeting-provider.ts` | `BaseMeetingProvider`, `CreatePlatformMeeting`, `MeetingProviderOperationError` | Scheduling lifecycle, retry/backoff (3 attempts default, capped at 5), host ownership checks |
| `base-transcript-source.ts` | `BaseTranscriptSource`, `RetrieveMeetingTranscript`, `ResolveMeetingProviderIDFromJoinUrl`, `MapJoinUrlPlatformToMeetingProviderID` | Transcript orchestration, join-URL classification via `@memberjunction/ai-bridge-server`, retry polling (default 3, capped at 5) |
| `meeting-provider-credentials.ts` | `DefaultMeetingCredentialResolver`, `IMeetingCredentialResolver`, `ResolvedMeetingCredential` | Dual-mode per-user OAuth / org-credential resolution via `CredentialEngine` |
| `transcript-parsing.ts` | `NormalizeTranscriptText`, `ParseWebVttTranscript`, `ParseSrtTranscript`, `ParseGoogleMeetTranscriptEntries` | Linear-time, ReDoS-safe parsers for WebVTT, SRT, Google Meet entries, JSON segments, and plain text |
| `transcript-persistence-store.ts` | `DefaultTranscriptPersistenceStore`, `ITranscriptPersistenceStore`, `TranscriptAuthorizationError` | Idempotent writes to `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments` |

---

## Credential & Configuration Requirements

Each meeting platform is configured through an active row in `MJ: Meeting Providers` (`Code`, `MeetingDriverClass`, `TranscriptDriverClass`, `ConnectedAccountProvider`, `OrgCredentialID`, `DefaultConfiguration`):

- **Per-user OAuth (`UserOAuth`, preferred):** End users connect their own Zoom, Microsoft 365, or Google Workspace account in `MJ: User Connected Accounts`, with encrypted tokens stored in `MJ: User Connected Account Tokens` and explicit agent/application access granted in `MJ: User Connected Account Bindings`.
- **Organization-wide (`OrgCredential`, fallback):** Administrators attach a credential record (`MJ: Credentials`) to `MJ: Meeting Providers.OrgCredentialID`. See each provider's leaf guide for the exact credential keys and API scopes required.

---

## Usage Examples

### Schedule a Standalone Zoom Meeting

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Create Platform Meeting',
    Params: [
        { Name: 'MeetingProviderCode', Value: 'Zoom' },
        { Name: 'Title', Value: 'Q3 Architecture Review' },
        { Name: 'StartsAt', Value: '2026-07-15T16:00:00Z' },
        { Name: 'EndsAt', Value: '2026-07-15T17:00:00Z' },
        { Name: 'TimeZone', Value: 'America/New_York' },
        { Name: 'Description', Value: 'Walk through Q3 milestones and risk log.' },
    ],
    ContextUser: currentUser,
});
```

### Retrieve & Persist a Meeting Transcript from a Join URL

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'JoinUrl', Value: 'https://us02web.zoom.us/j/12345678901' },
        { Name: 'Title', Value: 'Q3 Architecture Review' },
        { Name: 'MaxRetryAttempts', Value: 3 },
    ],
    ContextUser: currentUser,
});
```

> **Note for Teams and Google Meet scheduling:** Microsoft Teams and Google Meet links are created natively through calendar events (`IsOnlineMeeting: true` via [`Manage My Calendar Event`](../ai/docs/chief-of-staff-and-oauth.md)) rather than a standalone `BaseMeetingProvider` driver.

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Zoom Provider & Transcripts](./docs/zoom.md)
- [Microsoft Teams Transcripts](./docs/microsoft-teams.md)
- [Google Meet Transcripts](./docs/google-meet.md)
- [Attached Files, Parsing & Persistence](./docs/attached-files-and-persistence.md)
