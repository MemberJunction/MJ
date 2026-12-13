# Zoom Meeting Provider (`ZoomMeetingProvider` & `ZoomTranscriptSource`)

Part of [`@memberjunction/meeting-providers`](../../../README.md).

## Registered Drivers

| Base Class | Driver Key | Purpose |
|---|---|---|
| `BaseMeetingProvider` | `ZoomMeetingProvider` | Schedule, update, and delete standalone Zoom meetings via `/v2/users/{userId}/meetings` and `/v2/meetings/{meetingId}` |
| `BaseTranscriptSource` | `ZoomTranscriptSource` | Retrieve WebVTT transcripts and cloud audio/video recordings via `/v2/meetings/{meetingId}/recordings` |

## Authentication Modes

1. **Per-User OAuth (`UserOAuth`)**: Uses the caller's `MJ: User Connected Accounts` Zoom token (`meeting:write` for scheduling, `cloud_recording:read` for transcripts/recordings).
2. **Organization-Wide Server-to-Server OAuth (`OrgCredential`)**: Resolved from `MJ: Meeting Provider Accounts.CredentialID` (explicit or default active account) or legacy `MJ: Meeting Providers.OrgCredentialID`.
   - Required credential fields: `account_id`, `client_id`, `client_secret`
   - Token endpoint: `https://zoom.us/oauth/token?grant_type=account_credentials` (or `https://zoomgov.com/oauth/token` for Zoom for Government)
   - Enforces occurrence-pinned host/attendee authorization via `/v2/past_meetings/{uuid}`, `/v2/past_meetings/{uuid}/participants`, and scheduled invitees / manually approved registrants (rejecting PMI and recurring-series master fallbacks).

## Cloud Recording Support

`ZoomTranscriptSource.FetchRecordingCatalog` inspects `recording_files[]` from `GET /v2/meetings/{id}/recordings` (filtering to `status === 'completed'` with a `download_url`):

| Zoom `recording_type` / `file_type` | Normalized `MediaKind` | Extension | MIME Type |
|---|---|---|---|
| `audio_only`, `audio_interpretation`, `M4A` / `MP3` / `WAV` | `audio` | `m4a` / `mp3` / `wav` | `audio/mp4` / `audio/mpeg` / `audio/wav` |
| `MP4`, `shared_screen_with_speaker_view`, `shared_screen_with_gallery_view`, `active_speaker`, `gallery_view`, `shared_screen`, `speaker_view` | `video` | `mp4` | `video/mp4` |
| `TRANSCRIPT`, `audio_transcript` | `transcript` | `vtt` | `text/vtt` |

### Download Security

- **SSRF host allowlist:** Strictly HTTPS on `*.zoom.us` or `*.zoomgov.com`.
- **Redirect handling:** Follows at most 1 verified Zoom-domain redirect and **strips** the `Authorization: Bearer` header on the redirected CDN request.
- **Memory safety:** Enforces `MaxFileSizeBytes` on both `Content-Length` and incremental stream chunks.
