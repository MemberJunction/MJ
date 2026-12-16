# LiveKit SIP Whisper Technical Spike Specification

- **Status:** Spike & Fail-Closed Policy Active
- **Package Scope:** `@memberjunction/livekit-room-server` (`packages/LiveKitRoomServer`) and `@memberjunction/telephony-adapters` (`packages/TelephonyAdapters`)
- **SDK Baseline Verified:** `livekit-server-sdk@^2.9.7`, `@livekit/protocol@^1.47.0`

## 1. Purpose & Problem Statement

Room observation allows an authorized participant to join a live LiveKit room silently (`Hidden: true`, `canPublish: false`) and optionally intervene via:

1. **Barge (Publish Promotion):** Promoting the observer's `ParticipantPermission` (`canPublish: true`) so all room participants — including PSTN callers bridged via LiveKit SIP — hear the observer.
2. **Whisper (Selective Audio Isolation):** Allowing an observer to speak privately to a specific room participant (such as an AI agent or human handler) while **preventing** a bridged SIP/PSTN participant from receiving or mixing that whisper audio track.

This specification documents what `livekit-server-sdk` and `@livekit/protocol` support for selective track subscription and permission control, identifies the gaps and race risks specific to LiveKit SIP participants (`ParticipantInfo.Kind.SIP`), defines the live verification checklist required before enabling SIP whisper in production, and mandates a **fail-closed feature gate** until live verification completes.

---

## 2. `livekit-server-sdk` & `@livekit/protocol` Semantics

Inspection of the installed `livekit-server-sdk` (`RoomServiceClient.ts`, `grants.d.ts`, `AccessToken.ts`) and `@livekit/protocol` (`index.d.mts`) establishes three distinct mechanisms:

### 2.1 `VideoGrant` & `ParticipantPermission` (Token + RoomService `updateParticipant`)

- **Token minting (`AccessToken.addGrant`):** `VideoGrant` includes `hidden?: boolean`, `canPublish?: boolean`, `canSubscribe?: boolean`, `canPublishData?: boolean`, and `canPublishSources?: TrackSource[]`. Setting `hidden: true` hides the participant from other room participants' rosters and events (`ParticipantInfo.permission.hidden = true`).
- **Server-side mutation (`RoomServiceClient.updateParticipant`):** Sends `UpdateParticipantRequest` with `permission?: Partial<ParticipantPermission>`. LiveKit replaces the entire `ParticipantPermission` set atomically (any omitted field resets to `false`), so `LiveKitParticipantService.UpdateParticipantPermissions` reads the participant's current permissions (`getParticipant` / `listParticipants`), merges requested overrides, and sends the complete permission set (`canSubscribe`, `canPublish`, `canPublishData`, `canPublishSources`, `hidden`, `canUpdateMetadata`, `canSubscribeMetrics`, `canManageAgentSession`).
- **Use for Barge:** Promoting a hidden observer to speak to the room uses `UpdateParticipantPermissions` with `CanPublish: true` (and `Hidden: false` when the observer should become visible upon speaking), while preserving `canSubscribe: true`.
- **CRITICAL Whisper Publish Warning:** The `LIVEKIT_ENABLE_SIP_WHISPER` feature gate ONLY blocks `UpdateTrackSubscriptions` (which would attempt to unsubscribe a SIP caller from a whisper track). Granting `CanPublish: true` via `UpdateParticipantPermissions` immediately exposes the observer's published audio to **all** participants in the room (including SIP/PSTN callers). When `LIVEKIT_ENABLE_SIP_WHISPER` is off, applications **MUST NOT** grant publish permission for a whisper while a SIP caller is present in the room.

### 2.2 `RoomServiceClient.updateSubscriptions` (`UpdateSubscriptionsRequest`)

- **Signature:** `updateSubscriptions(room: string, identity: string, trackSids: string[], subscribe: boolean): Promise<void>`.
- **Wire Protocol:** Sends `UpdateSubscriptionsRequest` (`room`, `identity`, `trackSids`, `subscribe`, `participantTracks`).
- **Semantics:** Server-side Twirp RPC directing LiveKit SFU to subscribe (`true`) or unsubscribe (`false`) a *receiving* participant (`identity`) to/from explicit already-published `trackSids`.
- **Constraint:** `updateSubscriptions` operates strictly on known `trackSids` *after* a track has been published and its `trackSid` is discovered. It does not pre-emptively block a receiver from subscribing to future tracks.

### 2.3 `TrackPermission` & `SubscriptionPermission` (Publisher-Side RTC Signal Only)

- **Protocol Definition (`@livekit/protocol`):**
  - `TrackPermission`: `{ participantSid: string; participantIdentity: string; allTracks: boolean; trackSids: string[] }`
  - `SubscriptionPermission`: `{ allParticipants: boolean; trackPermissions: TrackPermission[] }`
- **CRITICAL FINDING:** `livekit-server-sdk@2.9.7` `RoomServiceClient` does **NOT** expose an RPC for `SubscriptionPermission` / `TrackPermission`. Instead, `SubscriptionPermission` is a **client-side RTC `SignalRequest`** (`localParticipant.setTrackSubscriptionPermissions(allParticipantsAllowed, trackPermissions)` in `livekit-client`), sent over the publisher's own WebRTC signaling connection.
- **Implication:** Server code in `@memberjunction/livekit-room-server` alone cannot enforce publisher-side `TrackPermission` restrictions without coordinating with the observer's client SDK session (or controlling the room's `autoSubscribe` policy).

---

## 3. Known Gaps & Risks for SIP Participants

LiveKit SIP (`livekit/sip`) bridges PSTN calls into a LiveKit room as participants with `ParticipantInfo.Kind.SIP` (`LIVEKIT_PARTICIPANT_KIND_SIP = 3`). Unlike browser WebRTC clients, a SIP participant has no application-controlled `livekit-client` instance and relies on the SIP bridge's server-managed room subscription and outbound RTP audio mixer.

1. **Auto-Subscribe Race Leak (`updateSubscriptions` Timing Window):**
   - By default, `livekit/sip` joins rooms with `autoSubscribe` enabled so it mixes room audio into the PSTN caller's RTP stream.
   - If an observer is promoted to `canPublish: true` and publishes an audio track before `RoomServiceClient.updateSubscriptions(room, sipIdentity, [whisperTrackSid], false)` executes on the SFU, `livekit/sip` can auto-subscribe to the whisper track and transmit audible whisper speech (or initial speech frames) onto the PSTN call leg before unsubscribe takes effect.
2. **Unverified `SubscriptionPermission` (`TrackPermission`) Enforcement on SIP Mixer:**
   - Even when the observer's browser client calls `localParticipant.setTrackSubscriptionPermissions(false, [{ participantIdentity: targetIdentity, allTracks: true }])` prior to publishing, behavior of `livekit/sip` under SFU subscription permission revocation, SIP bridge reconnects, or carrier re-INVITE flows has **not** been verified against a live `livekit/sip` deployment.
3. **Hidden Observer + Publish Visibility Interactions:**
   - LiveKit SFU semantics when a `hidden: true` participant publishes a track (`canPublish: true`) vary by client/SIP implementation: publishing a track may surface track events or cause unexpected participant visibility state unless `hidden` is explicitly transitioned or isolated.
4. **Target Track Isolation During Whisper → Barge Transitions:**
   - Transitioning an active whisper session to barge (or reverting from barge back to silent observation) requires coordinated ordering of `TrackPermission`, `updateSubscriptions`, and `ParticipantPermission.canPublish` to avoid stale RTP mixer state or partial audio bleed.
5. **Dual-Leg / Multi-SIP Rooms:**
   - Rooms containing multiple SIP legs (e.g., inbound caller + outbound consult leg) require per-SIP-participant `updateSubscriptions` targeting every excluded SIP identity; missing one identity leaks audio.

---

## 4. Explicit Fail-Closed Feature-Gate Requirement

Because zero-leak whisper isolation for SIP participants is unverified against a live `livekit/sip` server:

1. **`LiveKitParticipantService.UpdateTrackSubscriptions` MUST be feature-gated and fail closed by default.**
   - Default gate state: `EnableSipWhisper = false` (reads `LIVEKIT_ENABLE_SIP_WHISPER === 'true'` only as an explicit deployment opt-in; never enabled implicitly).
2. **SIP & Unverified Target Enforcement:**
   - Whenever the target participant is identified as a SIP participant (`TargetParticipantKind === 'sip'` or `listParticipants` reports `kind === LIVEKIT_PARTICIPANT_KIND_SIP`), OR whenever participant kind cannot be verified as `'standard'`, `UpdateTrackSubscriptions` MUST refuse the request with `{ Success: false, ErrorMessage: ... }` without invoking `RoomServiceClient.updateSubscriptions` when the feature gate is disabled.
   - Participant identity lookup via `listParticipants` MUST match `p.identity === identity` strictly (case-sensitive) and deny whenever any case-colliding participant in the room is a SIP participant, preventing a standard participant whose identity differs only by case from shadowing a SIP participant.
3. **Standard Non-SIP Participants:**
   - Selective subscription updates targeting a verified non-SIP (`'standard'`) participant may execute cleanly when `TargetParticipantKind === 'standard'` (and `listParticipants`, if available, confirms the participant is not `LIVEKIT_PARTICIPANT_KIND_SIP`).
4. **No Contact-Center Role Coupling:**
   - Neither `LiveKitTokenService`, `LiveKitParticipantService`, nor `RoomAuthorizationService` may hardcode downstream role names. Observation and intervention eligibility is delegated to the fail-closed `RoomAuthorizationService.RegisterObserverAuthorizer` hook, and every transition is recorded via `InteractionLifecycleService.RecordEvent`.

---

## 5. Live Verification Checklist (Gate Removal Criteria)

Before `LIVEKIT_ENABLE_SIP_WHISPER` may be enabled in any environment, execute and sign off every item below against a live LiveKit Server + `livekit/sip` instance + PSTN test trunk with packet/RTP audio capture on the PSTN leg:

- [ ] **V1 — Hidden Observer Join:** Mint a token via `LiveKitTokenService` with `Role: 'observer'`, `Hidden: true`, `CanPublish: false`. Confirm the SIP participant and standard participants receive no participant-joined presence notification and the observer receives all room audio tracks.
- [ ] **V2 — Pre-Publish `TrackPermission` Isolation:** Observer client sets `setTrackSubscriptionPermissions(false, [{ participantIdentity: targetIdentity, allTracks: true }])` *before* calling `UpdateParticipantPermissions({ CanPublish: true })` and publishing an audio track. Capture RTP on the SIP PSTN leg for 30 seconds of active observer speech; assert **0 frames / -∞ dBFS** of observer audio reach the PSTN caller.
- [ ] **V3 — Server `UpdateTrackSubscriptions(..., false)` Enforcement:** Invoke `UpdateTrackSubscriptions({ RoomName, Identity: sipIdentity, TrackSids: [whisperTrackSid], Subscribe: false })`. Confirm `livekit/sip` immediately drops subscription with zero buffered audio tail and remains unsubscribed across a SIP re-INVITE / media refresh.
- [ ] **V4 — Multi-SIP Leg Coverage:** Repeat V2–V3 with two concurrent SIP participants in the room (caller + external consult party) and verify neither SIP leg receives whisper audio.
- [ ] **V5 — Whisper ↔ Barge ↔ Silent Demotion Transitions:** Promote whisper to barge (`Subscribe: true` + open `TrackPermission`), verify PSTN caller hears observer clearly, then demote (`CanPublish: false`) and verify clean mute without tearing down the call.
- [ ] **V6 — Lifecycle Audit Completeness:** Query `MJ: Interaction Events` after V1–V5 and confirm every denied and permitted observation, whisper, and barge transition was recorded with domain-neutral metadata via `InteractionLifecycleService.RecordEvent`.
