---
"@memberjunction/livekit-room-server": patch
"@memberjunction/server": patch
---

Refine LiveKit observer token lifetime, participant removal/permission concurrency, and egress recording helper ergonomics:

- Default `LiveKitTokenService.MintObserverToken` to a 300-second TTL (`DEFAULT_OBSERVER_TTL_SECONDS`, overridable via `TtlSeconds`) and add optional `RevokeToken` / `RevokeTokenTs` options on `LiveKitParticipantService.RemoveParticipant` forwarding `revokeTokenTs` to `RoomServiceClient.removeParticipant`.
- Serialize concurrent `LiveKitParticipantService.UpdateParticipantPermissions` calls per `(roomName, identity)` within a server instance so simultaneous partial updates preserve all requested changes.
- Add optional `RoomName` ownership verification and caller-authorization precondition JSDoc to `StopAndRegisterEgressRecording`, and clean up JSDoc placement on `RegisterEgressRecordingFile` and `StartAudioOnlyRecordingStorageParams`.
- Update `LiveKitRoomServer` and `REALTIME_BRIDGES_GUIDE.md` notes on barge `Hidden: false` and empty `CanPublishSources` semantics, and tighten `room-handoff-context` and `waitForReady` test assertions.
