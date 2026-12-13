# Google Meet Transcript Source

> [Core Actions Root](../../../../README.md) / [Meetings](../README.md) / **Google Meet**

`GoogleMeetTranscriptSource` retrieves structured meeting transcripts from the **Google Meet REST API v2** (`https://meet.googleapis.com/v2`), verifies participant and invitee authorization using Google's verified `userinfo.sub` and Google Calendar API v3, and persists normalized segments into MJ Core.

> **Scheduling note:** Google Meet conference links are attached natively when creating Google Calendar events (`IsOnlineMeeting: true` via [`Manage My Calendar Event`](../../ai/docs/chief-of-staff-and-oauth.md)).

---

## Component Summary

| Class | Registration | Source File | Purpose |
|---|---|---|---|
| `GoogleMeetTranscriptSource` | `@RegisterClass(BaseTranscriptSource, 'GoogleMeetTranscriptSource')` | [`google-meet-transcript-source.ts`](../google-meet-transcript-source.ts) | Resolve `conferenceRecords`, verify caller participation, and paginate structured `/transcripts/{id}/entries` |

Exported helpers:
- `ExtractGoogleMeetCodeFromUrl(joinUrl)` — extracts a `xxx-xxxx-xxx` meeting code from `meet.google.com` join URLs.
- `CreateGoogleServiceAccountJwt({ ServiceAccountEmail, PrivateKeyPem, SubjectEmail, Scope, NowEpochSeconds? })` — signs an RS256 Domain-Wide Delegation JWT using Node's built-in `crypto.sign` (zero external JWT dependencies).
- `ClearGoogleMeetTranscriptTokenCache()` — clears the in-process DWD token cache.

---

## Credentials & Google Workspace Configuration

Resolved via `DefaultMeetingCredentialResolver` (per-user OAuth first, Google Workspace Domain-Wide Delegation service account second):

### 1. Per-User Google Workspace OAuth (`UserOAuth`, Preferred)
- Uses the calling user's connected Google OAuth Bearer token.
- Scopes:
  - `https://www.googleapis.com/auth/meetings.space.readonly` (required for conference records, participants, and transcript entries)
  - `https://www.googleapis.com/auth/calendar.events.readonly` (optional, enables invited-but-not-joined verification)

### 2. Organization-Wide Domain-Wide Delegation (`OrgCredential`, Fallback)
Configure a Google Cloud Service Account with **Domain-Wide Delegation (DWD)** authorized in Google Workspace Admin Console, and store these fields in `MJ: Credentials` (`MJ: Meeting Providers.OrgCredentialID`):

| Credential Key | Required | Description |
|---|---|---|
| `client_email` / `service_account_email` | Yes | Service account email (`iss` claim in RS256 JWT) |
| `private_key` / `privateKey` | Yes | PEM-encoded RSA private key (`\n` escapes automatically normalized) |
| `subject` / `delegated_subject` (optional) | Optional | Delegated Workspace user email; otherwise derived from the authenticated caller's server-verified email |

**Required Workspace Admin DWD Scopes:**
- `https://www.googleapis.com/auth/meetings.space.readonly`
- `https://www.googleapis.com/auth/userinfo.email` (required under DWD so `FetchMeetingParticipants` can verify `userinfo.sub` <-> `signedinUser.user`)
- `https://www.googleapis.com/auth/calendar.events.readonly` (recommended so invited colleagues who did not join the Meet call can still authorize against verified joined-participant calendars)

Tokens are cached per `(serviceAccountEmail, subject, scope)` with a 60-second safety margin before expiry.

---

## Retrieval & Security Flow

1. **Conference Record Pinning (`ResolveMeetingInstance`):**
   - If `ExternalMeetingID` starts with `conferenceRecords/`, fetches `GET /v2/{conferenceRecordName}` directly (validating against `..` traversal).
   - Otherwise extracts the `xxx-xxxx-xxx` code from `ExternalMeetingID` or `JoinUrl`, queries `GET /v2/conferenceRecords?filter=space.meeting_code="<code\>"&pageSize=5`, and pins the most recent conference record by `startTime`.
2. **Org-Credential Participant & Invitee Authorization (`FetchMeetingParticipants`):**
   - Paginates `/v2/{conferenceRecord}/participants` (up to 25 pages x 100 = 2,500 participants).
   - **Verified `sub` mapping:** Because Meet v2 participants expose `signedinUser.user = "users/<googleSub>"` rather than raw emails, under `OrgCredential` the driver calls `https://www.googleapis.com/oauth2/v3/userinfo` using a DWD token for the caller's server-verified email (never trusting caller-supplied `OrganizerEmail`) to match `users/<sub\>` authoritatively.
   - **Calendar Invitee Fallback (Anti-Forgery):** If the caller did not join the call, the driver inspects Google Calendar events (`calendars/primary/events?q=<meetingCode>&singleEvents=true`) on up to 3 **verified joined participants'** calendars (never the unjoined caller's own calendar, preventing forged self-created events). It requires:
     - Event is not `cancelled`
     - Event matches the meeting code and starts within a **2-hour window** of the `conferenceRecord.startTime`
     - Under `OrgCredential`, `item.organizer.email` is itself a verified joined participant
     - Attendees marked `resource` or `responseStatus === 'declined'` are excluded.
3. **Transcript Discovery (`FindTranscript`):**
   - Lists `GET /v2/{conferenceRecord}/transcripts` and waits until an entry has `state === 'FILE_GENERATED'` (returning `null` while `STARTED`/`ENDED` so base-class exponential-backoff polling retries).
   - **Canonical External Key:** `googlemeet:<conferenceRecords/.../transcripts/...>`.
4. **Paginated Entry Download (`FetchTranscript`):**
   - Maps participant resource names (`conferenceRecords/.../participants/...`) to human display names.
   - Paginates `GET /v2/{transcriptName}/entries?pageSize=100` up to `MaxEntryPages` (100 pages = 10,000 utterances). **Fails closed** with an error if `nextPageToken` remains after 100 pages so a truncated transcript is never persisted as `Ready`.
   - Normalizes structured entries via `ParseGoogleMeetTranscriptEntries`, computing relative millisecond offsets from `startOffset`/`endOffset` or RFC-3339 `startTime`/`endTime`.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'JoinUrl', Value: 'https://meet.google.com/abc-defg-hij' },
        { Name: 'Title', Value: 'Design Critique' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Meetings README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
- Related: [Zoom](./zoom.md) | [Microsoft Teams](./microsoft-teams.md) | [Attached Files & Persistence](./attached-files-and-persistence.md)
