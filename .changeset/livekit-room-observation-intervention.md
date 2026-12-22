---
"@memberjunction/livekit-room-server": patch
"@memberjunction/telephony-adapters": patch
"@memberjunction/ng-dashboards": patch
---

Add domain-neutral room observation and intervention primitives across `@memberjunction/livekit-room-server` and `@memberjunction/telephony-adapters`: hidden observer tokens (`Hidden` mapped to `VideoGrant.hidden` and `'observer'` role in `LiveKitTokenService`), live permission elevation and feature-gated fail-closed selective track subscriptions (`UpdateParticipantPermissions` and `UpdateTrackSubscriptions` in `LiveKitParticipantService`), fail-closed injectable observer authorization (`RegisterObserverAuthorizer` / `AuthorizeRoomObservation` in `RoomAuthorizationService`), structured interaction lifecycle observation/intervention audit helpers (`RecordObservationTransition` / `RecordRoomObservationTransition` via `InteractionLifecycleService.RecordEvent`), exclusion of `RoomObservation` audit events in `CalculateOperationsMetrics` (`@memberjunction/ng-dashboards`), and the LiveKit SIP whisper technical spike specification.
