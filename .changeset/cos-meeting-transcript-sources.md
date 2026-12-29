---
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add the core `BaseTranscriptSource` framework (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`) and `Get Meeting Transcript` action in `@memberjunction/core-actions`, reusing `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`, preferring per-user OAuth over org-wide credentials, enforcing base-class host/attendee authorization under org credentials, retrying with capped backoff, and persisting idempotent private transcripts into `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments`.
