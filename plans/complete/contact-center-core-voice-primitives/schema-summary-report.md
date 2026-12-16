# Contact Center Core Voice Primitives — Schema & Entity Summary

- **Status:** Complete (Archived)
- **SQL Schema Migrations:** **0** (No SQL Server `migrations/` or PostgreSQL `migrations-pg/` changes)
- **Declarative Metadata Changes:** **0** (No `metadata/` or `metadata-optional/` changes)

---

## 1. Database Schema & Migrations Summary

No schema changes were introduced. All voice, realtime bridge, LiveKit observation/intervention, human handoff, and egress recording capabilities compose existing MemberJunction Core entities, constraints, and generated ORM classes.

| Category | Count | Details |
|---|---|---|
| **New Tables Added** | **0** | No schema DDL changes |
| **Existing Tables Altered** | **0** | All features compose existing MJ Core entities and constraints |
| **SQL Server Migrations (`migrations/`)** | **0** | None |
| **PostgreSQL Migrations (`migrations-pg/`)** | **0** | None |
| **Declarative Metadata Artifacts (`metadata/`)** | **0** | None |
| **Generated ORM / CodeGen Drift** | **0** | Existing generated entity subclasses in `@memberjunction/core-entities` used directly |

---

## 2. Existing Entities & Constraints Composed

| Entity (`MJ:` Name) | Generated Class | Usage & Invariants |
|---|---|---|
| `MJ: AI Prompt Runs` | `MJAIPromptRunEntity` | Co-agent prompt run attribution created via `GetPromptRunLogEntityObject` with explicit `UserID` propagation (`ResolvePromptRunUserID`) so INSERT and read-back succeed under sensitive row-level security without schema changes. |
| `MJ: AI Agent Run Steps` | `MJAIAgentRunStepEntity` | Links the initial co-agent `Prompt` step (`TargetLogID`) to the persisted `MJ: AI Prompt Runs` record. |
| `MJ: AI Agent Sessions` | `MJAIAgentSessionEntity` | Tracks active realtime voice/bridge sessions and closes cleanly on room disconnect, webhook `room_finished`, or explicit teardown. |
| `MJ: AI Agent Session Bridges` | `MJAIAgentSessionBridgeEntity` | Tracks bridge lifecycle transitions (`Pending` → `Connecting` → `Connected` → `Disconnected` / `Failed`), `BridgeDisconnectReason` teardown (`'HostEnded'` on room close), and `SuppressInboundAudioDuringGreeting` state in `AIBridgeEngine`. |
| `MJ: Interaction Events` | `MJInteractionEventEntity` | Records room observation, whisper, and barge transitions (`RecordObservationTransition` / `RecordRoomObservationTransition`) under `CK_InteractionEvent_EventType` (`'Escalated'` for `*Started`, `'Declined'` for `*Denied`, `'Resumed'` for `*Ended`) with `Details.AuditCategory = 'RoomObservation'`. Operations metrics (`CalculateOperationsMetrics`) filter out `RoomObservation` audit rows. |
| `MJ: Interaction Offers` | `MJInteractionOfferEntity` | Backstops human handoff offers (`RoomHandoffEngine`, `HandoffOfferRegistry`). Optional `HandoffContext` (`EscalationTrigger`, `Verified`, `PersonID`, `OrganizationID`, `ConversationID`) is validated by `ValidateHandoffContext` and replicated across instances in memory; `MJ: Interaction Offers` adds no new column, so `Context` is not persisted across full cluster restarts. |
| `MJ: Conversations` | `MJConversationEntity` | Stores `EgressID` and `RecordingFileID` for Meeting-Room conversations (`Type = 'Meeting Room'`, `ApplicationScope = 'Application'`) stamped by `CorrelateRecordingStart`, `RegisterEgressRecordingFile`, and `RegisterMeetingRecordingFile`. |
| `MJ: Files` | `MJFileEntity` | Stores canonical recording file metadata (`ProviderID`, `ProviderKey`, `ContentType`, `Status = 'Uploaded'`) for composite MP4, audio-only MP4/OGG, and per-track LiveKit egress artifacts via `RegisterEgressRecordingFile`. |

---

## 3. Permanent Evergreen Documentation & Specifications

- [`guides/REALTIME_BRIDGES_GUIDE.md`](../../../guides/REALTIME_BRIDGES_GUIDE.md) — Realtime bridges architecture, `WaitForReady` / `BridgeReadinessGate`, `SuppressInboundAudioDuringGreeting`, LiveKit room-close self-termination, room observation & intervention (`RoomAuthorizationService`, `LiveKitTokenService`, `LiveKitParticipantService`, `LIVEKIT_ENABLE_SIP_WHISPER`), interaction lifecycle audit, and human handoff with `HandoffContext` (`ValidateHandoffContext`, `HumanHandoffResolver`, `GraphQLHandoffClient`).
- [`guides/REALTIME_CO_AGENTS_GUIDE.md`](../../../guides/REALTIME_CO_AGENTS_GUIDE.md) — Realtime Co-Agent architecture, `IRealtimeSession.WaitForReady` / `RealtimeReadinessGate`, and sensitive-RLS-safe co-agent `AIPromptRun` attribution.
- [`guides/REALTIME_SESSION_CAPTURE_GUIDE.md`](../../../guides/REALTIME_SESSION_CAPTURE_GUIDE.md) — Session capture and LiveKit egress recording (`LiveKitEgressService.StartRoomRecording` with `AudioOnly` / `FileType`, `StartTrackRecording`, `StartAudioOnlyRoomRecording`, `StartTrackEgressRecording`, `StopAndRegisterEgressRecording`, and `RegisterEgressRecordingFile` / `RegisterMeetingRecordingFile`).
- [`plans/complete/contact-center-core-voice-primitives/livekit-sip-whisper-spike.md`](./livekit-sip-whisper-spike.md) — LiveKit SIP whisper technical spike specification and fail-closed feature-gate (`LIVEKIT_ENABLE_SIP_WHISPER`) verification checklist.
- Package READMEs: `@memberjunction/ai`, `@memberjunction/ai-agents`, `@memberjunction/ai-bridge-base`, `@memberjunction/ai-bridge-server`, `@memberjunction/ai-bridge-livekit`, `@memberjunction/livekit-room-server`, `@memberjunction/telephony-adapters`, `@memberjunction/server`, and `@memberjunction/graphql-dataprovider`.
