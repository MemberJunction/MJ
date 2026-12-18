# @memberjunction/mj-livekit-core

Framework-agnostic **L0 runtime** (`mjUILayer: "runtime"`) binding LiveKit rooms to MemberJunction's `RealtimeBridge` GraphQL surface — zero `@angular/*` and zero DOM dependencies so Angular (`@memberjunction/ng-mj-livekit-room`), React Native / Expo (`MobileApp`), Electron (`DesktopApp`), and Node clients share one implementation.

## Architectural Boundary

```
@memberjunction/livekit-room-core          L0 pure TS · MJ-server-agnostic (zero @memberjunction/core)
        ▲                         ▲
@memberjunction/ng-livekit-room   @memberjunction/mj-livekit-core   L0 pure TS · MJ RealtimeBridge GraphQL binding
        ▲                         ▲
        └──── @memberjunction/ng-mj-livekit-room (thin Angular L2 wrapper)
              MobileApp / DesktopApp (direct L0 consumption)
```

`@memberjunction/livekit-room-core` intentionally remains zero-`@memberjunction/core` and zero-GraphQL so portable non-MJ room UIs (`@memberjunction/ng-livekit-room`) stay lightweight and MJ-agnostic. `@memberjunction/mj-livekit-core` sits beside it at L0 to provide the MJ-specific `RealtimeBridge` GraphQL wiring:

- **`MJLiveKitSessionBinding`**: Token minting (`MintClientToken`), agent room session startup (`StartAgentSession` with automatic Realtime co-agent resolution and timeout protection), multi-agent room management (`AddAgentToRoom`, `StopAgentSession`, `GetRoomAgents`, `MergeAgentsInRoom`), meeting/room teardown (`EndMeetingOrRoom`), recording egress controls (`StartRecording`, `PauseRecording`, `ResumeRecording`, `StopRecording`, `ResolveActiveRecordingEgressId`), `GetRealtimeModelVoices`, and `SetAgentVision`.
- **Agent Catalog (`meet-agent-catalog.ts`)**: `LoadMeetAgentCatalog`, `BuildMeetAgentCatalog`, `FilterMeetAgentOptions`, `ResolveAgentDefaultModelId`, `IsAgentModelOverrideAllowed`.
- **Turn-Taking (`turn-state-poller.ts`, `turn-taking-options.ts`)**: `TurnStatePoller`, `BuildRosterTurnBadge`, `ShouldPollTurnState`, `ParseTurnMode`, `ParseTurnAddressing`.

## License

Business Source License 1.1 — see [LICENSE](../../LICENSE).
