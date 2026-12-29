---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/graphql-dataprovider": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/livekit-room-core": minor
"@memberjunction/livekit-room-server": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-livekit-room": minor
"@memberjunction/ng-mj-livekit-room": minor
---

Add persistent public/DM/reply/file meeting chat (`MeetingChatMessage` with strict DB DM row-level security and `Meeting.ChatPolicy`), chronological FIFO raise-hand queues (`mj.handRaised`), floating emoji burst reactions (`mj.reaction`), opt-in server `BaseSpeechToText` live captions (`lk.transcription`) persisted to `MJ: Transcripts` and a WebVTT sidecar (`Meeting.TranscriptID`, `Meeting.CaptionsFileID`), and chunk-free `mj.whiteboard` Text Streams with late-joiner sync (`mj.whiteboard.syncReq`) and Save to MJ Artifact persistence.
