# Zoom Meeting Provider & Transcript Source

> [Core Actions Root](../../../../README.md) / [Meetings](../README.md) / **Zoom**

Zoom is supported across both meeting lifecycle scheduling (`ZoomMeetingProvider`) and cloud-recording transcript ingestion (`ZoomTranscriptSource`), with full support for Commercial Zoom (`zoom.us`) and Zoom for Government (`zoomgov.com`).

---

## Components

| Class | Registration | Source File | Purpose |
|---|---|---|---|
| `ZoomMeetingProvider` | `@RegisterClass(BaseMeetingProvider, 'ZoomMeetingProvider')` | [`zoom-meeting-provider.ts`](../zoom-meeting-provider.ts) | Create, update, delete, and verify ownership of Zoom scheduled meetings (`type = 2`) |
| `ZoomTranscriptSource` | `@RegisterClass(BaseTranscriptSource, 'ZoomTranscriptSource')` | [`zoom-transcript-source.ts`](../zoom-transcript-source.ts) | Locate completed cloud-recording `TRANSCRIPT` / `audio_transcript` WebVTT files, verify occurrence participation, and persist normalized segments |

Exported helpers:
- `ExtractZoomMeetingIdFromUrl(joinUrl)` — extracts a 9–12 digit Zoom meeting ID from `zoom.us` or `zoomgov.com` URLs (`/j/`, `/w/`, `/wc/join/`, `/s/`).
- `EncodeZoomMeetingUuid(uuid)` — applies Zoom's required double URL-encoding whenever a meeting UUID starts with `/` or contains `//`.
- `ClearZoomMeetingTokenCache()` / `ClearZoomTranscriptTokenCache()` — clears in-process Server-to-Server OAuth token caches (for testing or rotation).

---

## Credentials & Configuration

Both drivers resolve credentials through `DefaultMeetingCredentialResolver` in strict priority order:

### 1. Per-User Zoom OAuth (`UserOAuth`, Preferred)
- Stored in `MJ: User Connected Accounts` + encrypted `MJ: User Connected Account Tokens`.
- Meeting creation targets `/users/me/meetings` with the caller's Bearer token.
- Transcript retrieval queries `/meetings/{id}/recordings` and downloads the WebVTT file directly as the authenticated user.

### 2. Organization-Wide Server-to-Server OAuth (`OrgCredential`, Fallback)
Configure a Zoom Server-to-Server OAuth app in the Zoom App Marketplace and store these fields in the `MJ: Credentials` record referenced by `MJ: Meeting Providers.OrgCredentialID`:

| Credential Key (aliases accepted) | Required | Description |
|---|---|---|
| `account_id` (`accountId`) | Yes | Zoom Account ID exchanged via `grant_type=account_credentials` |
| `client_id` (`clientId`) | Yes | Server-to-Server OAuth Client ID |
| `client_secret` (`clientSecret`) | Yes | Server-to-Server OAuth Client Secret |
| `host_user` (`hostUser`) | Optional | Fallback Zoom host email/user ID when scheduling with no organizer email (S2S tokens have no `/users/me` context) |

Tokens are cached in-process with a 60-second safety margin before expiry; `ZoomMeetingProvider` validates cached secret bytes with `crypto.timingSafeEqual`.

### `MJ: Meeting Providers.DefaultConfiguration` Options (`ZoomMeetingProvider`)

```json
{
  "apiBaseUrl": "https://api.zoom.us/v2",
  "host_user": "meetings@example.com",
  "join_before_host": true,
  "waiting_room": false
}
```

- `apiBaseUrl` is strictly validated via `ClassifyJoinUrl` to accept HTTPS URLs on `zoom.us` or `zoomgov.com` only. Using a `zoomgov.com` API base automatically routes S2S token exchange to `https://zoomgov.com/oauth/token`.

### Recommended Zoom Scopes
- **Meeting scheduling:** `meeting:write:meeting`, `meeting:read:meeting`, `meeting:update:meeting`, `meeting:delete:meeting`, `user:read:user` (for host lookup).
- **Cloud transcripts & org participant verification:** `cloud_recording:read:list_recording_files`, `cloud_recording:read:recording`, `meeting:read:list_past_participants`, `meeting:read:past_meeting`, `meeting:read:meeting`, `meeting:read:list_registrants`.

---

## Meeting Creation & Ownership Guardrails (`ZoomMeetingProvider`)

- **Create (`POST /users/{host}/meetings`):** Maps `Title` -> `topic`, `StartsAt`/`EndsAt` -> `start_time` + `duration`, `TimeZone` -> `timezone`, `Description` -> `agenda`, `Attendees` -> `settings.meeting_invitees`. Extracts `join_url`, `id`, `start_url`, `host_email`, and formatted `global_dial_in_numbers`.
- **Host anti-impersonation:** Non-Owner callers under `OrgCredential` can only schedule as their own email. When an Owner schedules on behalf of another host, `BaseMeetingProvider` strips `StartURL` from the response.
- **Update (`PATCH /meetings/{id}`) & Delete (`DELETE /meetings/{id}`):** Under `OrgCredential`, non-Owner callers must pass `DoGetMeetingOwner` (`GET /meetings/{id}`, falling back to `GET /users/{host_id}`) matching their email. HTTP `404` on delete is treated as idempotent success.
- **Retries:** Non-idempotent creates retry only `429` or `503` with `Retry-After`; idempotent calls (`GET`/`PATCH`/`DELETE`) retry `429`, `500`, `502`, `503`, `504` up to 3 attempts (hard cap 5).

---

## Transcript Retrieval & Security (`ZoomTranscriptSource`)

1. **Occurrence Pinning (`ResolveMeetingInstance`):** Calls `GET /meetings/{idOrDoubleEncodedUuid}/recordings`. Treats HTTP `404` and Zoom error code `3301` (recording not yet available) as `NotReady` so base-class backoff polling can retry. Selects a completed file where `file_type === 'TRANSCRIPT'` or `recording_type === 'audio_transcript'`, and pins the exact recorded occurrence `uuid` (failing closed if Zoom omits `uuid`).
2. **Org-Credential Participant Verification (`FetchMeetingParticipants`):** Bound strictly to the pinned occurrence UUID:
   - Authoritative host email from `/past_meetings/{encodedUuid}` (plus `/users/{host_id}` fallback).
   - Actual joined attendees from `/past_meetings/{encodedUuid}/participants` (paginated up to 10 pages x 300 = 3,000 participants).
   - Scheduled invitees, `alternative_hosts`, and manually approved registrants (`approval_type === 1`) for non-PMI, non-recurring meetings where the scheduled host email matches the observed occurrence host email. PMI rooms (`type = 4` / `use_pmi = true`), recurring series (`type = 3` or `8`), and auto-approved registration links (`approval_type = 0`) are deliberately excluded to prevent cross-occurrence leakage.
3. **Trusted Download & Redirect Guard (`FetchTranscript`):** Verifies the `download_url` is HTTPS on `zoom.us` or `zoomgov.com`, sends the Bearer token on the initial request with `redirect: 'manual'`, follows at most one verified Zoom-domain redirect **without** forwarding the `Authorization` header, and parses the WebVTT payload via `ParseWebVttTranscript`.
4. **Canonical External Key:** `zoom:<meetingId>:<instanceUuid>:<recordingFileId>` (or `:transcript` when file ID is absent).

### Cloud Recording & MJStorage Sync Readiness

Zoom's `/meetings/{id}/recordings` payload exposes both transcript files (`TRANSCRIPT` / `audio_transcript`) and media assets (MP4/M4A cloud recordings) under the same trusted `zoom.us` / `zoomgov.com` download-URL verification and S2S/UserOAuth credential pipeline. Downstream recording-to-MJStorage sync workflows build cleanly on top of this same credential resolver, occurrence UUID encoding (`EncodeZoomMeetingUuid`), and trusted-host download contract.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const transcript = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'MeetingProviderCode', Value: 'Zoom' },
        { Name: 'ExternalMeetingID', Value: '12345678901' },
        { Name: 'Title', Value: 'Customer Onboarding Call' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Meetings README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
- Related: [Microsoft Teams](./microsoft-teams.md) | [Google Meet](./google-meet.md) | [Attached Files & Persistence](./attached-files-and-persistence.md)
