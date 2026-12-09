# Google Meet Provider (`GoogleMeetTranscriptSource`)

Part of [`@memberjunction/meeting-providers`](../../../README.md).

## Registered Drivers

| Base Class | Driver Key | Purpose |
|---|---|---|
| `BaseTranscriptSource` | `GoogleMeetTranscriptSource` | Retrieve Meet v2 API transcripts and Drive-hosted cloud recordings |

## Authentication Modes

1. **Per-User Google Workspace OAuth (`UserOAuth`)**: Uses the caller's Google OAuth access token (`https://www.googleapis.com/auth/meetings.space.readonly`, plus `https://www.googleapis.com/auth/drive.readonly` for recording downloads).
2. **Organization-Wide Google Workspace Domain-Wide Delegation (`OrgCredential`)**: Resolved from `MJ: Meeting Provider Accounts.CredentialID` (explicit or default active account) or legacy `MJ: Meeting Providers.OrgCredentialID`.
   - Required credential fields: `service_account_email` (or `client_email`), `private_key` (PEM)
   - Signs RS256 JWT assertions using Node's native `crypto.sign` (zero external dependencies) with the server-verified caller email as subject.
   - Verifies participation via Google `userinfo.sub` ↔ Meet `signedinUser.user` matching and joined-participant Google Calendar event checks.
   - Requests `https://www.googleapis.com/auth/drive.readonly` DWD tokens automatically when reading recording metadata or bytes from Google Drive.

## Cloud Recording Support

1. `GoogleMeetTranscriptSource.FetchRecordingCatalog` lists `GET https://meet.googleapis.com/v2/{conferenceRecord}/recordings` and selects entries in `FILE_GENERATED` state with a `driveDestination.file` ID.
2. Fetches Drive file metadata (`GET https://www.googleapis.com/drive/v3/files/{fileId}?fields=id,name,mimeType,size`) to classify `audio` vs `video`, file extension, MIME type, and size.
3. Downloads recording bytes via `GET https://www.googleapis.com/drive/v3/files/{fileId}?alt=media`.

### Download Security

- **Drive ID validation:** Rejects any `driveDestination.file` outside `^[A-Za-z0-9_-]+$`.
- **SSRF host allowlist:** Strictly HTTPS on `www.googleapis.com` or `*.googleusercontent.com`.
- **Bearer token isolation:** Google OAuth `Authorization: Bearer` is sent **only** to `www.googleapis.com` and stripped on verified redirects to `*.googleusercontent.com`.
- **Memory safety:** Enforces `MaxFileSizeBytes` on both `Content-Length` and incremental stream chunks.
