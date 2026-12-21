# Microsoft Teams Transcript Source

> [Core Actions Root](../../../../README.md) / [Meetings](../README.md) / **Microsoft Teams**

`TeamsTranscriptSource` retrieves Microsoft Teams meeting transcripts through Microsoft Graph v1.0 (`https://graph.microsoft.com/v1.0`), verifies host/attendee membership under application credentials, and normalizes WebVTT payloads into `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments`.

> **Scheduling note:** Teams online meeting join URLs are created via calendar events (`IsOnlineMeeting: true` in [`Manage My Calendar Event`](../../ai/docs/chief-of-staff-and-oauth.md)) rather than a standalone `BaseMeetingProvider` driver.

---

## Component Summary

| Class | Registration | Source File | Purpose |
|---|---|---|---|
| `TeamsTranscriptSource` | `@RegisterClass(BaseTranscriptSource, 'TeamsTranscriptSource')` | [`teams-transcript-source.ts`](../teams-transcript-source.ts) | Resolve Teams `onlineMeeting`, verify organizer/attendee/attendance membership, fetch latest WebVTT transcript |

Exported helper:
- `ClearTeamsTranscriptTokenCache()` — clears the in-process Microsoft Graph app-only token cache.

---

## Credentials & Microsoft Graph Permissions

Resolved via `DefaultMeetingCredentialResolver` (per-user OAuth first, org Azure AD Service Principal second):

### 1. Per-User Microsoft 365 OAuth (`UserOAuth`, Preferred)
- Calls Graph under `/v1.0/me/onlineMeetings`.
- Delegated permissions required:
  - `OnlineMeetings.Read`
  - `OnlineMeetingTranscript.Read.All`

### 2. Organization-Wide Azure AD Service Principal (`OrgCredential`, Fallback)
Store these fields on the `MJ: Credentials` record linked to `MJ: Meeting Providers.OrgCredentialID`:

| Credential Key (aliases accepted) | Required | Description |
|---|---|---|
| `tenant_id` (`tenantId`) | Yes | Azure AD / Entra ID tenant GUID or domain |
| `client_id` (`clientId`) | Yes | App registration Application (client) ID |
| `client_secret` (`clientSecret`) | Yes | App registration Client Secret |

Token exchange posts `grant_type=client_credentials` with `scope=https://graph.microsoft.com/.default` to `https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token` and caches tokens in-process with a 60-second safety margin.

**Microsoft Tenant Prerequisites for App-Only Transcripts:**
1. Application permissions granted with admin consent:
   - `OnlineMeetings.Read.All`
   - `OnlineMeetingTranscript.Read.All`
   - `OnlineMeetingArtifact.Read.All` (recommended so `attendanceReports` can verify ad-hoc joined attendees)
2. A Teams **Application Access Policy** (`New-CsApplicationAccessPolicy` + `Grant-CsApplicationAccessPolicy`) granting the app registration access to target organizers (or tenant-wide).
3. Tenant meeting transcription policy enabled (`EnableGraphTranscriptAccess = $true` where required by your Microsoft 365 tenant configuration).

---

## Retrieval & Security Flow

1. **User Scope Path Resolution:**
   - Under `UserOAuth`: uses `me`.
   - Under `OrgCredential`: uses `users/{organizer}`, taking `OrganizerEmail` from the request or falling back to `contextUser.Email`. The organizer identifier is strictly validated as either a UUID or a safe email/UPN (rejecting path traversal characters `/`, `\`, `?`, `#`, `..`).
2. **Meeting Instance Pinning (`ResolveMeetingInstance`):**
   - If `ExternalMeetingID` is supplied: calls `GET /{userScope}/onlineMeetings/{id}`.
   - Otherwise, if `JoinUrl` is supplied: calls `GET /{userScope}/onlineMeetings?$filter=JoinWebUrl eq '<escaped>'` (with single quotes OData-escaped).
   - Pins the returned `onlineMeeting.id` so authorization and transcript lookup operate on the exact same meeting.
3. **Org-Credential Participant Verification (`FetchMeetingParticipants`):**
   - Collects `participants.organizer` (role `Host`) and `participants.attendees` (`presenter` -> `CoHost`, others -> `Attendee`) using UPN and Azure AD object ID (`identity.user.id`).
   - Also queries `GET /{userScope}/onlineMeetings/{id}/attendanceReports?$expand=attendanceRecords` when permitted so ad-hoc participants who joined the call are included.
   - Deduplicates and passes the authoritative list back to `BaseTranscriptSource` for fail-closed caller verification.
4. **Transcript Discovery & Download (`FindTranscript` / `FetchTranscript`):**
   - Lists `GET /{userScope}/onlineMeetings/{id}/transcripts` and selects the most recent transcript by `createdDateTime`.
   - Downloads WebVTT content (`$format=text/vtt`, `Accept: text/vtt`) with `redirect: 'error'` and strict `https://graph.microsoft.com` host validation so Bearer tokens are never sent elsewhere.
   - Parses cues and `<v Speaker Name>` voice tags via `ParseWebVttTranscript`.
   - **Canonical External Key:** `teams:<onlineMeetingId>:<transcriptId>`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'JoinUrl', Value: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_...' },
        { Name: 'OrganizerEmail', Value: 'organizer@contoso.com' },
        { Name: 'Title', Value: 'Weekly Product Sync' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Meetings README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
- Related: [Zoom](./zoom.md) | [Google Meet](./google-meet.md) | [Attached Files & Persistence](./attached-files-and-persistence.md)
