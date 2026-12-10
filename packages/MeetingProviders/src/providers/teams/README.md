# Microsoft Teams Meeting Provider (`TeamsTranscriptSource`)

Part of [`@memberjunction/meeting-providers`](../../../README.md).

## Registered Drivers

| Base Class | Driver Key | Purpose |
|---|---|---|
| `BaseTranscriptSource` | `TeamsTranscriptSource` | Retrieve WebVTT transcripts and cloud MP4 recordings via Microsoft Graph v1.0 |

## Authentication Modes

1. **Per-User Microsoft 365 OAuth (`UserOAuth`)**: Queries `/v1.0/me/onlineMeetings` with the caller's delegated token (`OnlineMeetings.Read`, `OnlineMeetingTranscript.Read.All`, `OnlineMeetingRecording.Read.All`).
2. **Organization-Wide Azure Service Principal (`OrgCredential`)**: Resolved from `MJ: Meeting Provider Accounts.CredentialID` (explicit or default active account) or legacy `MJ: Meeting Providers.OrgCredentialID`.
   - Required credential fields: `tenant_id`, `client_id`, `client_secret`
   - Token endpoint: `https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/token` (`scope=https://graph.microsoft.com/.default`)
   - Requires Graph application permissions (`OnlineMeetings.Read.All`, `OnlineMeetingTranscript.Read.All`, `OnlineMeetingRecording.Read.All`) plus a Teams Application Access Policy.
   - Enforces host/attendee authorization against organizer, invited attendees, and `attendanceReports` before returning transcripts or recordings.

## Cloud Recording Support

`TeamsTranscriptSource.FetchRecordingCatalog` queries:

- Delegated: `GET https://graph.microsoft.com/v1.0/me/onlineMeetings/{meetingId}/recordings`
- Application: `GET https://graph.microsoft.com/v1.0/users/{organizer}/onlineMeetings/{meetingId}/recordings`

Each recording entry maps to `MediaKind: 'video'`, `FileExtension: 'mp4'`, `MimeType: 'video/mp4'`, downloading from `recordingContentUrl` or the canonical `/recordings/{recordingId}/content` endpoint.

### Download Security

- **SSRF host allowlist:** Strictly HTTPS on `graph.microsoft.com`, `*.sharepoint.com`, `*.onedrive.com`, or `*.svc.ms`.
- **Bearer token isolation:** The Microsoft Graph `Authorization: Bearer` header is sent **only** to `graph.microsoft.com` and is **stripped** on verified redirects to SharePoint/OneDrive/svc.ms CDN URLs.
- **Memory safety:** Enforces `MaxFileSizeBytes` on both `Content-Length` and incremental stream chunks.
