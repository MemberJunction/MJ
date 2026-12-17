# @memberjunction/telephony-adapters

Telephony and meeting platform adapters for MemberJunction AI agents. Connects inbound and outbound voice calls (Twilio Programmable Voice, Vonage Voice, RingCentral SIP, LiveKit SIP) and Microsoft Teams meetings (Graph Cloud Communications + ACS application-hosted media) to MJ's realtime bridge engine via `@memberjunction/server-extensions-core`.

```
Carrier / Meeting Ingress (Webhooks, WebSocket Media, SIP, Graph)
        │
        ▼
@memberjunction/telephony-adapters   ← you are here (MJAPI Server Extensions + Resolvers)
        ├─ TelephonyCallSessionStarter / RoomCallSessionStarter
        ├─ BuildTelephonyCallConfiguration → BridgeConfiguration
        └─ AIBridgeEngine.StartBridgeSession (@memberjunction/ai-bridge-server)
                │
                ▼
Bridge Drivers (@memberjunction/ai-bridge-twilio, -vonage, -ringcentral, -livekit, -teams)
```

## Installation

```bash
npm install @memberjunction/telephony-adapters
```

## Server extensions & GraphQL resolvers

`MJ_SERVER_EXTENSIONS` declares the pre-auth MJServer extensions, and `LoadTelephonyAdapters()` prevents tree-shaking while registering driver aliases (`twilio-telephony`, `vonage-telephony`, `ringcentral-telephony`, `livekit-sip-telephony`, `teams-meetings`) on `MJGlobal.Instance.ClassFactory`:

| Extension | Driver Class | Default Mount Path | Resolver |
|---|---|---|---|
| Twilio Programmable Voice | `TwilioTelephonyExtension` | `/telephony/twilio` | `TelephonyResolver` |
| Vonage Voice | `VonageTelephonyExtension` | `/telephony/vonage` | `VonageTelephonyResolver` |
| RingCentral SIP | `RingCentralTelephonyExtension` | `/telephony/ringcentral` | `RingCentralTelephonyResolver` |
| LiveKit SIP Trunking | `LiveKitSipExtension` | `/telephony/livekit-sip` | `LiveKitSipResolver` |
| Microsoft Teams Meetings | `TeamsMeetingsExtension` | `/meetings/teams` | `TeamsMeetingsResolver` |

`RESOLVER_PATHS` exports the glob for TypeGraphQL schema assembly in MJAPI.

## Shared call session & configuration API

- **`TelephonyCallSessionStarter`** (`src/telephony/telephonyCallSession.ts`) — unified call-session starter shared across carrier adapters. Resolves the co-agent via `ResolveRealtimeCoAgentID`, acquires/releases `CallCapacityLease` slots, manages `InteractionLifecycleService` records, persists call transcripts, handles barge-in interruption, and coordinates single-retry model recovery.
- **`BuildTelephonyCallConfiguration(input: CallConfigurationInput): BridgeConfiguration`** — builds a strongly-typed `BridgeConfiguration` object (`@memberjunction/ai-bridge-base`) preserving direction, agent DID (`FROM_NUMBER_CONFIG_KEY`), caller number (`CALLER_NUMBER_CONFIG_KEY`), inbound call ID (`INBOUND_CALL_ID_CONFIG_KEY`), and carrier-specific `Extra` keys. Consumed by `TelephonyCallStartArgs.Configuration` and carrier services (`TwilioTelephonyService`, `VonageTelephonyService`, `RingCentralTelephonyService`).
- **`CallEndObserverSdk`** (`src/telephony/callEndObserver.ts`) — transparent `ITelephonyCallSdk` decorator whose `dial(toNumber, fromNumber, args?: BridgeConfigurationRecord)` forwards carrier call arguments and reports deterministic call termination via `onEnded(callId)` across hang-up, carrier disconnect, detach, and goodbye flows.
- **`RoomCallSessionStarter`** (`src/telephony/roomCallSession.ts`) — LiveKit-room counterpart to `TelephonyCallSessionStarter` used by `LiveKitSipTelephonyService` for SIP trunk calls landed in LiveKit rooms, supporting room handoffs via `RoomHandoffEngine`.
- **`TeamsMeetingsService`** (`src/telephony/TeamsMeetingsService.ts`) — joins Microsoft Teams meetings by URL (`JoinMeetingByUrl`), builds a strongly-typed `BridgeConfiguration`, and routes Graph call lifecycle events and ACS media frames into `AIBridgeEngine`.
- **`StartCalendarScheduler`** (`src/telephony/calendar-scheduler.ts`) — polls scheduled calendar invites via Microsoft Graph (`CalendarWatcher` + `ScheduledBridgeRunner`) and starts Teams meeting bridge sessions automatically.
- **`IAgentSessionManager` / `DefaultAgentSessionManager`** (`src/sessionManager.ts`) — creates `MJ: Conversations` and `MJ: AI Agent Sessions` records when no custom host session manager is supplied.
- **Security & admission guards** — `ResolveInboundContext` enforces a dedicated least-privilege `inboundRunAsUserEmail` for inbound calls; `AuthorizeOutboundCallOrRelease` and `OutboundRateLimiter` enforce outbound destination policies and per-user rate limits; `TelephonyCapacity` enforces `maxConcurrentCalls` across carriers.
- **Observation & intervention transition auditing** — `InteractionLifecycleService` exposes `RecordEvent`, `RecordObservationTransition`, `RecordRoomObservationTransition`, and `ROOM_OBSERVATION_AUDIT_CATEGORY`.
  - **Schema `EventType` Mapping:** `MJ: Interaction Events.EventType` is constrained by `CK_InteractionEvent_EventType`. Observation/intervention transitions record `'Escalated'` (`*Started`), `'Declined'` (`*Denied`), and `'Resumed'` (`ObservationEnded`, `WhisperEnded`, `BargeEnded`). Consumers querying observation audit trails MUST filter on `Details.AuditCategory === 'RoomObservation'` (`ROOM_OBSERVATION_AUDIT_CATEGORY`) and `Details.Transition` rather than `EventType` alone.
  - **Unresolved Room / Audit Failure Handling:** `RecordObservationTransition` and `RecordRoomObservationTransition` log via `LogError` and return `null` when an active/queued interaction cannot be resolved or persistence fails; callers MUST treat a `null` return as an audit failure.
- **Multi-instance LiveKit SIP coordination & shared webhook ingress** — `LiveKitSipExtension` subscribes to verified LiveKit events through `@memberjunction/livekit-room-server`'s `LiveKitWebhookDispatcher` (fed by MJServer's canonical `ApiRoute('/livekit/webhook')` endpoint) and exposes `CreateLiveKitSipRouter` (delegating to `HandleLiveKitWebhookHttp`) for backwards compatibility. Both `LiveKitSipTelephonyService.ClaimRoom` and `LiveKitSipExtension`'s room watcher lease use optimistic CAS leases backed by `LiveKitRoomRegistryService` (`LiveKitRoomRegistry` table across SQL Server and PostgreSQL) so multi-instance MJAPI deployments never double-admit SIP calls.

## Configuration

Settings map to `TelephonyConfig` (`src/types.ts`), with shared policy fields in `TelephonySharedSettings` (`inboundRunAsUserEmail`, `maxCallSeconds`, `maxConcurrentCalls`, `outbound`, `transferTargets`, `costPerMinute`) merged into each carrier block (`TwilioTelephonyConfig`, `VonageTelephonyConfig`, `RingCentralTelephonyConfig`, `LiveKitSipSettings`, `TeamsMeetingsConfig`).

## Testing

```bash
cd packages/TelephonyAdapters && pnpm test
```

All carrier services, routers, capacity leases, outbound authorization policies, and configuration builders inject collaborators so unit tests run deterministically with no live carrier credentials or network calls.

## License

Business Source License 1.1 — see [LICENSE](../../LICENSE) for details.
