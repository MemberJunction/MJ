/**
 * @fileoverview Phone calls carried by a SIP trunk and landed in a LiveKit room (inbound and outbound), for MJAPI.
 *
 * Every conversation lives in a LiveKit room. For a phone call the carrier's SIP trunk hands the call to LiveKit SIP, which
 * puts the caller into a room as a participant; MJ's job is everything after that: notice the call (a signed LiveKit webhook
 * says a SIP participant joined a room and which number was dialed), route it (the dialed number resolves to an agent identity
 * row), admit it (run-as principal, call-capacity slot), and put the agent into the room with the call's framing and tools.
 *
 * Because the call is a room, the things that are carrier-specific on Twilio/Vonage/RingCentral are not here: the carrier
 * does not move the call and does not run the agent. A transfer brings someone into the room (see `RoomHandoffEngine`); a
 * hang-up removes the phone leg from the room.
 *
 * Guarantees kept from the carrier path: inbound calls run as the configured least-privilege user and are refused without
 * one; the capacity cap applies and a refused call is hung up; outbound calls pass the same destination policy, rate limit
 * and agent-permission gate as every `Place*Call`; a call is capped at `maxCallSeconds`; the caller-identity hook and the
 * phone framing are the same.
 *
 * Collaborators are injected so the routing and admission logic is unit-tested with fakes. The call itself (a real trunk, a
 * real room) is live-only.
 *
 * @module @memberjunction/telephony-adapters
 */

import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { IMetadataProvider, LogError, LogStatus, UserInfo } from '@memberjunction/core';
import type { MJAIBridgeProviderEntity } from '@memberjunction/core-entities';
import { AIBridgeEngine } from '@memberjunction/ai-bridge-server';
import { ResolveRealtimeCoAgentID } from '@memberjunction/ai-agents';
import type { BridgeDisconnectReason } from '@memberjunction/ai-bridge-base';
import {
    DEFAULT_SIP_CLAIM_TTL_MS,
    LiveKitAgentRoomCoordinator,
    LiveKitRoomRegistryService,
    LiveKitSipService,
    RoomAudioPlayer,
    RoomAuthorizationService,
    RoomHandoffEngine,
    type DialIntoRoomRequest,
    type LiveKitRoomWebhookEvent,
    type StartRoomAgentRequest,
} from '@memberjunction/livekit-room-server';
import type { LiveKitSipSettings } from '../types.js';
import { DefaultAgentSessionManager, type IAgentSessionManager } from '../sessionManager.js';
import { CallLifecycleTracker, type TrackedSession } from './callLifecycleTracker.js';
import { CreateCallerIdentityResolver, type ICallerIdentityResolver } from './callerIdentity.js';
import { TelephonyCapacity, type CallCapacityLease, type ICallCapacity } from './telephonyCapacity.js';
import { AuthorizeOutboundCallOrRelease } from './telephonyCallSession.js';
import { OutboundCallRefusedError, OutboundRateLimiter, ResolveOutboundPolicy, ResolveTransferDirectory, MaskNumber, IsValidE164, type OutboundGuardDeps } from './outboundCallPolicy.js';
import { CreateSipTrunkCarrier } from './sipTrunkCarrier.js';
import { FindInboundRoute, FindPhoneAgentIdentity, LoadActiveAgentIdentity } from './agentIdentityLookup.js';
import { RoomCallSessionStarter } from './roomCallSession.js';
import { InteractionLifecycleService } from './interactionLifecycle.js';
import { GetLiveKitSipInboundHandler, type ILiveKitSipInboundHandler } from './livekit-sip-runtime.js';

/** The part of the bridge engine this service drives (a `Pick` so tests inject a fake). */
type SipBridgeEngine = Pick<AIBridgeEngine, 'Config' | 'ProviderByDriverClass'>;

/** The LiveKit bridge's driver class: the provider row phone identities for this path are registered under. */
const LIVEKIT_PROVIDER_DRIVER = 'LiveKitBridge';

/** The default room-name prefix inbound calls land in. */
export const DEFAULT_LIVEKIT_SIP_ROOM_PREFIX = 'call-';

/** How long an outbound call's number may ring before the call is given up. */
const OUTBOUND_RING_SECONDS = 40;

/** The most calls remembered as already handled; past it the oldest are forgotten (a webhook retry is seconds later, not days). */
const MAX_TRACKED_ROOMS = 5000;

/** The outcome of an inbound call webhook. */
export interface LiveKitSipInboundResult {
    /** Whether the event was a new call that was admitted. */
    accepted: boolean;
    /** Why it was not (no agent for the number, at capacity, not a phone call, a repeat). */
    reason?: string;
    /** Set when the call was refused only because the server is at its concurrent-call cap. */
    Busy?: boolean;
    /** Resolves when the agent's session has started (or failed and been cleaned up). Never rejects. Callers ignore it; tests await it. */
    Started?: Promise<void>;
}

/** Injectable collaborators (production defaults are wired in the constructor; fakes in tests). */
export interface LiveKitSipTelephonyServiceDeps {
    sip?: LiveKitSipService;
    engine?: SipBridgeEngine;
    coordinator?: LiveKitAgentRoomCoordinator;
    handoff?: RoomHandoffEngine;
    sessionManager?: IAgentSessionManager;
    coAgentResolver?: typeof ResolveRealtimeCoAgentID;
    callerResolver?: ICallerIdentityResolver;
    capacity?: ICallCapacity;
    canRunAgent?: OutboundGuardDeps['CanRunAgent'];
    /** Overrides the room-call starter (tests). */
    starter?: RoomCallSessionStarter;
    /** Optional custom inbound handler (e.g. for Contact Center entry point routing). */
    inboundHandler?: ILiveKitSipInboundHandler;
    /** Shared room registry used for multi-instance optimistic CAS SIP room claims (defaults to singleton). */
    registry?: LiveKitRoomRegistryService;
    /** Explicit MJAPI host instance ID stamped on SIP room claim leases (defaults to hostname:pid). */
    instanceId?: string;
    /** SIP room lease TTL in ms (defaults to {@link DEFAULT_SIP_CLAIM_TTL_MS}). */
    claimLeaseTtlMs?: number;
}

/** Admits and places phone calls over LiveKit SIP. One instance per server. */
export class LiveKitSipTelephonyService {
    private readonly sip: LiveKitSipService;
    private readonly engine: SipBridgeEngine;
    private readonly coordinator: LiveKitAgentRoomCoordinator;
    private readonly handoff: RoomHandoffEngine;
    private readonly capacity: ICallCapacity;
    private readonly outboundGuard: OutboundGuardDeps;
    private readonly starter: RoomCallSessionStarter;
    private readonly tracker: CallLifecycleTracker;
    private readonly registry: LiveKitRoomRegistryService;
    private readonly instanceId: string;
    private readonly claimLeaseTtlMs: number;
    private readonly roomPrefix: string;
    private inboundHandler?: ILiveKitSipInboundHandler;
    /** In-flight and locally claimed rooms on this process to dedupe same-instance webhooks alongside DB CAS. */
    private readonly handledRooms = new Set<string>();
    /** Monotonic per-room claim generation. It fences concurrent claim and release transitions in this process only. */
    private readonly roomEpochs = new Map<string, number>();
    /** Active claim generation for each room key admitted by this process. */
    private readonly activeClaims = new Map<string, number>();
    private nextClaimEpoch = 0;
    private disposed = false;
    /** The room each live agent session's bridge is in (the lifecycle tracker only knows bridge ids). */
    private readonly roomByBridge = new Map<string, string>();

    constructor(
        private readonly config: LiveKitSipSettings,
        deps: LiveKitSipTelephonyServiceDeps = {},
    ) {
        this.inboundHandler = deps.inboundHandler;
        this.sip = deps.sip ?? new LiveKitSipService({ ServerUrl: config.serverUrl, ApiKey: config.apiKey, ApiSecret: config.apiSecret });
        this.engine = deps.engine ?? AIBridgeEngine.Instance;
        this.coordinator = deps.coordinator ?? LiveKitAgentRoomCoordinator.Instance;
        this.handoff = deps.handoff ?? RoomHandoffEngine.Instance;
        this.registry = deps.registry ?? LiveKitRoomRegistryService.Instance;
        this.instanceId = deps.instanceId ?? `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
        this.claimLeaseTtlMs = deps.claimLeaseTtlMs ?? DEFAULT_SIP_CLAIM_TTL_MS;
        this.roomPrefix = (config.roomPrefix ?? DEFAULT_LIVEKIT_SIP_ROOM_PREFIX).trim() || DEFAULT_LIVEKIT_SIP_ROOM_PREFIX;
        RoomAuthorizationService.Instance.SetSipRoomPrefix(this.roomPrefix);
        const policy = ResolveOutboundPolicy(config.outbound);
        this.outboundGuard = { Policy: policy, Limiter: new OutboundRateLimiter(policy.MaxCallsPerUserPerHour), CanRunAgent: deps.canRunAgent };
        if (!deps.capacity) {
            TelephonyCapacity.Instance.Configure(config.maxConcurrentCalls);
        }
        this.capacity = deps.capacity ?? TelephonyCapacity.Instance;
        this.starter =
            deps.starter ??
            new RoomCallSessionStarter({
                Coordinator: this.coordinator,
                SessionManager: deps.sessionManager ?? new DefaultAgentSessionManager(),
                CoAgentResolver: deps.coAgentResolver ?? ResolveRealtimeCoAgentID,
                CallerResolver: deps.callerResolver ?? CreateCallerIdentityResolver(),
                Engine: this.handoff,
                Targets: ResolveTransferDirectory(config.transferTargets, policy),
                Destinations: { Policy: policy, CanRunAgent: deps.canRunAgent },
                Capacity: this.capacity,
                InteractionLifecycle: InteractionLifecycleService.Instance,
                CostPerMinute: config.costPerMinute,
            });
        this.tracker = new CallLifecycleTracker((session, reason) => this.stopCall(session, reason), config.maxCallSeconds);
        this.wireHandoffEngine();
    }

    /** Sets or unsets the custom inbound call handler. */
    public SetInboundHandler(handler: ILiveKitSipInboundHandler | undefined): void {
        this.inboundHandler = handler;
    }

    /** Removes one participant (the caller of a refused or completed call). Best-effort. */
    public async HangUpParticipant(roomName: string, identity: string): Promise<void> {
        return this.hangUpLeg(roomName, identity);
    }

    /** Removes every phone (SIP) participant from the room. Best-effort. */
    public async HangUpRoom(roomName: string): Promise<void> {
        return this.hangUpPhoneLegs(roomName);
    }

    /**
     * Startup work that talks to LiveKit: checks the carrier settings, verifies the outbound trunk, and (when
     * `autoProvision` is set) creates the inbound trunk and dispatch rule. Never throws: a LiveKit that is down at boot must
     * not stop the server, and every problem is logged where an operator will read it.
     */
    public async Initialize(): Promise<void> {
        this.checkCarrier();
        try {
            await this.checkOutboundTrunk();
            await this.provisionInbound();
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] startup checks could not reach LiveKit: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Handles one LiveKit webhook event. A new SIP participant in a room under the call prefix is an inbound call: it is
     * routed to an agent by the dialed number and admitted, or hung up. Anything else is ignored. Never throws.
     */
    public async HandleWebhookEvent(event: LiveKitRoomWebhookEvent, contextUser: UserInfo, provider: IMetadataProvider): Promise<LiveKitSipInboundResult> {
        if (event.Event === 'room_finished') {
            void RoomAudioPlayer.Instance.StopAllInRoom(event.RoomName);
            await this.endActiveClaim(event.RoomName, contextUser, provider);
            const handler = this.inboundHandler ?? GetLiveKitSipInboundHandler();
            if (handler?.HandleRoomFinished) {
                try {
                    await handler.HandleRoomFinished(event.RoomName, contextUser, provider);
                } catch (finishErr) {
                    LogError(
                        `[Telephony][LiveKitSip] custom inbound handler HandleRoomFinished threw error for room ${event.RoomName}: ${finishErr instanceof Error ? finishErr.message : String(finishErr)}`
                    );
                }
            }
            return { accepted: false, reason: 'room finished' };
        }
        if (event.Event === 'participant_left' && event.IsSipParticipant && event.RoomName.startsWith(this.roomPrefix)) {
            try {
                const remaining = await this.sip.ListParticipants(event.RoomName);
                if (!remaining.some((p) => p.IsSip)) {
                    void RoomAudioPlayer.Instance.StopAllInRoom(event.RoomName);
                    await this.endActiveClaim(event.RoomName, contextUser, provider);
                    const handler = this.inboundHandler ?? GetLiveKitSipInboundHandler();
                    if (handler?.HandleRoomFinished) {
                        await handler.HandleRoomFinished(event.RoomName, contextUser, provider);
                    }
                }
            } catch (leftErr) {
                LogError(
                    `[Telephony][LiveKitSip] participant_left cleanup failed for room ${event.RoomName}: ${leftErr instanceof Error ? leftErr.message : String(leftErr)}`
                );
            }
            return { accepted: false, reason: 'sip participant left' };
        }
        if (event.Event !== 'participant_joined' || !event.IsSipParticipant || !event.RoomName.startsWith(this.roomPrefix)) {
            return { accepted: false, reason: 'not an inbound call' };
        }
        const claimEpoch = await this.claimRoom(event.RoomName, contextUser, provider);
        if (claimEpoch === null) {
            return { accepted: false, reason: 'already handled' };
        }
        try {
            return await this.admitInbound(event, claimEpoch, contextUser, provider);
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] inbound call in ${event.RoomName} failed: ${e instanceof Error ? e.message : String(e)}`);
            await this.hangUpLeg(event.RoomName, event.ParticipantIdentity);
            return { accepted: false, reason: 'Internal error starting the agent.' };
        }
    }

    /** Hangs up a new inbound phone call that cannot be admitted at all (no run-as user). A repeat event for the same room is ignored. */
    public async RefuseInboundCall(event: LiveKitRoomWebhookEvent): Promise<void> {
        if (event.RoomName.startsWith(this.roomPrefix) && (await this.claimRoom(event.RoomName)) !== null) {
            await this.hangUpLeg(event.RoomName, event.ParticipantIdentity);
        }
    }

    /**
     * Places an OUTBOUND call from an agent identity to a number, after the shared outbound gate (agent permission,
     * destination policy, rate limit, capacity) has authorized it. The agent joins a new room, then the room dials the number.
     *
     * @returns The room the call is in.
     * @throws {OutboundCallRefusedError} when the gate refuses the call (the message is caller-safe).
     */
    public async PlaceOutboundCall(agentIdentityId: string, toNumber: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
        const trunkID = this.config.outboundTrunkId;
        if (!trunkID) {
            throw new Error('Outbound calls over LiveKit SIP need telephony.livekitSip.outboundTrunkId.');
        }
        const identity = await LoadActiveAgentIdentity(agentIdentityId, contextUser, provider);
        if (!identity) {
            throw new Error(`Agent identity '${agentIdentityId}' not found or inactive.`);
        }
        await this.engine.Config(false, contextUser, provider);
        const carrier = this.resolveProvider();
        const to = (toNumber ?? '').trim();
        const lease = this.capacity.TryAcquire();
        if (!lease) {
            LogError('[Telephony][LiveKitSip] outbound call refused: at the concurrent-call cap.');
            throw new OutboundCallRefusedError('All agent lines are busy right now; try again shortly.', 'at-capacity');
        }
        const verdict = await AuthorizeOutboundCallOrRelease({ User: contextUser, AgentIdentity: identity, CarrierProviderID: carrier.ID, ToNumber: to }, this.outboundGuard, lease);
        if (!verdict.Allowed) {
            throw new OutboundCallRefusedError(verdict.Reason, verdict.Code);
        }
        const roomName = `${this.roomPrefix}out-${randomUUID()}`;
        const claimEpoch = await this.claimRoom(roomName, contextUser, provider);
        if (claimEpoch === null) {
            lease.Release();
            throw new Error(`Could not claim outbound call room '${roomName}'.`);
        }
        return this.startAndDial(roomName, claimEpoch, identity.AgentID, to, trunkID, lease, contextUser, provider);
    }

    /** Cancels every timer and drops tracked state (server shutdown). */
    public Dispose(): void {
        this.disposed = true;
        this.tracker.Dispose();
        this.handledRooms.clear();
        this.activeClaims.clear();
        this.roomEpochs.clear();
        this.roomByBridge.clear();
    }

    // ── inbound ──────────────────────────────────────────────────────────────────

    private async admitInbound(
        event: LiveKitRoomWebhookEvent,
        claimEpoch: number,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<LiveKitSipInboundResult> {
        const key = roomKey(event.RoomName);
        const handler = this.inboundHandler ?? GetLiveKitSipInboundHandler();
        const dialed = event.DialedNumber ?? '';
        if (handler) {
            try {
                const handledResult = await handler.HandleInboundCall({
                    Event: event,
                    DialedNumber: dialed,
                    CallerNumber: event.CallerNumber,
                    RoomName: event.RoomName,
                    ParticipantIdentity: event.ParticipantIdentity,
                    ContextUser: contextUser,
                    MetadataProvider: provider,
                    HangUp: () => this.hangUpLeg(event.RoomName, event.ParticipantIdentity),
                });
                if (handledResult.Handled) {
                    return handledResult.Outcome ?? { accepted: true };
                }
            } catch (handlerErr) {
                const message = handlerErr instanceof Error ? handlerErr.message : String(handlerErr);
                LogError(
                    `[Telephony][LiveKitSip] custom inbound handler threw error for room ${event.RoomName}: ${message}`
                );
                await this.hangUpLeg(event.RoomName, event.ParticipantIdentity);
                void this.recordRefusedInteraction(event, undefined, 'HandlerError', contextUser, provider);
                return { accepted: false, reason: `Custom inbound handler threw: ${message}` };
            }
        }

        await this.engine.Config(false, contextUser, provider);
        const carrier = this.resolveProvider();
        const identity = await FindPhoneAgentIdentity(dialed, carrier.ID, contextUser);
        if (!this.isClaimCurrent(key, claimEpoch)) {
            return { accepted: false, reason: 'room finished' };
        }
        if (!identity) {
            await this.hangUpLeg(event.RoomName, event.ParticipantIdentity);
            void this.recordRefusedInteraction(event, undefined, 'NoAgent', contextUser, provider);
            return { accepted: false, reason: `No active agent identity for dialed number '${dialed}'.` };
        }
        const lease = this.capacity.TryAcquire();
        if (!lease) {
            LogError(`[Telephony][LiveKitSip] inbound call in ${event.RoomName} refused: at the concurrent-call cap.`);
            await this.hangUpLeg(event.RoomName, event.ParticipantIdentity);
            void this.recordRefusedInteraction(event, undefined, 'Capacity', contextUser, provider);
            return { accepted: false, Busy: true, reason: 'All agent lines are busy.' };
        }
        this.tracker.Begin(claimTrackerKey(key, claimEpoch));
        const Started = this.startInboundInBackground(event, claimEpoch, identity.AgentID, lease, contextUser, provider);
        return { accepted: true, Started };
    }

    private async recordRefusedInteraction(
        event: LiveKitRoomWebhookEvent,
        phoneNumberId: string | undefined,
        reason: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        try {
            const lifecycle = InteractionLifecycleService.Instance;
            const interaction = await lifecycle.CreateInteraction({
                Channel: 'Phone',
                Direction: 'Inbound',
                PhoneNumberID: phoneNumberId ?? null,
                RemoteAddress: event.CallerNumber ?? null,
                ExternalID: event.ParticipantIdentity ?? null,
                RoomName: event.RoomName,
                Status: 'Abandoned',
                StartedAt: new Date(),
                ContextUser: contextUser,
                MetadataProvider: provider,
            });
            if (interaction) {
                await lifecycle.CloseInteraction({
                    InteractionID: interaction.ID,
                    EndReason: reason,
                    Abandoned: true,
                    ContextUser: contextUser,
                    MetadataProvider: provider,
                });
            }
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] recording refused interaction failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Starts the inbound agent session; on failure logs, hangs the phone leg up and frees the call's state. Never rejects. */
    private async startInboundInBackground(
        event: LiveKitRoomWebhookEvent,
        claimEpoch: number,
        agentID: string,
        lease: CallCapacityLease,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<void> {
        const roomName = event.RoomName;
        const key = roomKey(roomName);
        const trackerKey = claimTrackerKey(key, claimEpoch);
        let sessionBridgeID: string | undefined;
        let ended = false;
        try {
            const started = await this.starter.Start({
                RoomName: roomName,
                Agent: { AgentID: agentID },
                Channel: 'phone',
                Direction: 'Inbound',
                RemoteNumber: event.CallerNumber,
                DialedNumber: event.DialedNumber,
                Lease: lease,
                ContextUser: contextUser,
                MetadataProvider: provider,
                HangUp: () => this.hangUpPhoneLegs(roomName),
                OnEnded: () => {
                    ended = true;
                    if (sessionBridgeID) {
                        this.roomByBridge.delete(sessionBridgeID);
                    }
                    this.tracker.Release(trackerKey);
                },
            });
            sessionBridgeID = started.SessionBridgeID;
            if (!this.isClaimCurrent(key, claimEpoch)) {
                this.roomByBridge.delete(started.SessionBridgeID);
                this.tracker.Release(trackerKey);
                if (!ended) {
                    await this.coordinator.StopAgentRoomSession(started.SessionBridgeID, 'HostEnded', contextUser, provider);
                }
                return;
            }
            if (!ended) {
                this.roomByBridge.set(started.SessionBridgeID, roomName);
            }
            await this.tracker.Attach(trackerKey, { SessionBridgeID: started.SessionBridgeID, ContextUser: contextUser, Provider: provider });
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] inbound call in ${roomName} could not start its agent session: ${e instanceof Error ? e.message : String(e)}`);
            if (sessionBridgeID) {
                this.roomByBridge.delete(sessionBridgeID);
            }
            this.tracker.Fail(trackerKey);
            if (this.isClaimCurrent(key, claimEpoch)) {
                await this.hangUpPhoneLegs(roomName);
            }
        }
    }

    // ── outbound ─────────────────────────────────────────────────────────────────

    private async startAndDial(
        roomName: string,
        claimEpoch: number,
        agentID: string,
        to: string,
        trunkID: string,
        lease: CallCapacityLease,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<string> {
        const key = roomKey(roomName);
        const trackerKey = claimTrackerKey(key, claimEpoch);
        this.tracker.Begin(trackerKey);
        let sessionBridgeID: string | undefined;
        let ended = false;
        let started: { SessionBridgeID: string };
        try {
            started = await this.starter.Start({
                RoomName: roomName,
                Agent: { AgentID: agentID },
                Channel: 'phone',
                Direction: 'Outbound',
                RemoteNumber: to,
                Lease: lease,
                ContextUser: contextUser,
                MetadataProvider: provider,
                HangUp: () => this.hangUpPhoneLegs(roomName),
                OnEnded: () => {
                    ended = true;
                    if (sessionBridgeID) {
                        this.roomByBridge.delete(sessionBridgeID);
                    }
                    this.tracker.Release(trackerKey);
                },
            });
        } catch (e) {
            this.tracker.Fail(trackerKey);
            await this.releaseClaimIfCurrent(roomName, claimEpoch, contextUser, provider);
            throw e;
        }
        sessionBridgeID = started.SessionBridgeID;
        if (!ended) {
            this.roomByBridge.set(started.SessionBridgeID, roomName);
        }
        if (!this.isClaimCurrent(key, claimEpoch) || ended) {
            this.roomByBridge.delete(started.SessionBridgeID);
            this.tracker.Release(trackerKey);
            if (!ended) {
                await this.coordinator.StopAgentRoomSession(started.SessionBridgeID, 'HostEnded', contextUser, provider);
            }
            await this.releaseClaimIfCurrent(roomName, claimEpoch, contextUser, provider);
            throw new Error('The call ended before dialing could begin.');
        }
        try {
            await this.sip.DialIntoRoom({
                RoomName: roomName,
                TrunkID: trunkID,
                Number: to,
                ParticipantIdentity: `sip-out-${randomUUID()}`,
                FromNumber: this.config.outboundFromNumber,
                RingTimeoutSeconds: OUTBOUND_RING_SECONDS,
                WaitUntilAnswered: true,
            });
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] outbound call to ${MaskNumber(to)} was not connected: ${e instanceof Error ? e.message : String(e)}`);
            this.roomByBridge.delete(started.SessionBridgeID);
            this.tracker.Fail(trackerKey);
            await this.coordinator.StopAgentRoomSession(started.SessionBridgeID, 'Error', contextUser, provider);
            await this.releaseClaimIfCurrent(roomName, claimEpoch, contextUser, provider);
            throw new Error('The call was not answered or could not be connected.');
        }
        if (!this.isClaimCurrent(key, claimEpoch) || ended) {
            this.roomByBridge.delete(started.SessionBridgeID);
            this.tracker.Release(trackerKey);
            if (!ended) {
                await this.coordinator.StopAgentRoomSession(started.SessionBridgeID, 'HostEnded', contextUser, provider);
            }
            await this.hangUpPhoneLegs(roomName);
            await this.releaseClaimIfCurrent(roomName, claimEpoch, contextUser, provider);
            throw new Error('The call ended while connecting.');
        }
        await this.tracker.Attach(trackerKey, { SessionBridgeID: started.SessionBridgeID, ContextUser: contextUser, Provider: provider });
        return roomName;
    }

    // ── ending calls ─────────────────────────────────────────────────────────────

    /** The call hit its cap (or was ended from outside): stop the agent and hang up the phone leg(s). */
    private async stopCall(session: TrackedSession, reason: BridgeDisconnectReason): Promise<boolean> {
        const room = this.roomByBridge.get(session.SessionBridgeID);
        const stopped = await this.coordinator.StopAgentRoomSession(session.SessionBridgeID, reason, session.ContextUser, session.Provider);
        this.roomByBridge.delete(session.SessionBridgeID);
        if (room) {
            await this.hangUpPhoneLegs(room);
        }
        return stopped;
    }

    /** Removes every phone (SIP) participant from the room. Best-effort: a leg that is already gone is not an error. */
    private async hangUpPhoneLegs(roomName: string): Promise<void> {
        try {
            const legs = (await this.sip.ListParticipants(roomName)).filter((p) => p.IsSip);
            await Promise.all(legs.map((p) => this.sip.RemoveParticipant(roomName, p.Identity)));
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] could not hang up the phone legs in ${roomName}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Removes one participant (the caller of a refused call). Best-effort. */
    private async hangUpLeg(roomName: string, identity: string): Promise<void> {
        try {
            await this.sip.RemoveParticipant(roomName, identity);
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] could not hang up ${identity} in ${roomName}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    // ── wiring and startup checks ────────────────────────────────────────────────

    private cachedTrunkNumbers?: Set<string>;
    private lastMissRefresh = 0;
    private static readonly TRUNK_CACHE_REFRESH_MIN_INTERVAL_MS = 60_000;

    private async loadTrunkNumbers(trunkID?: string): Promise<Set<string>> {
        if (this.cachedTrunkNumbers) {
            return this.cachedTrunkNumbers;
        }
        try {
            const trunks = await this.sip.ListOutboundTrunks();
            const trunk = trunkID ? trunks.find((t) => t.TrunkID === trunkID) : undefined;
            const numbers = trunk?.Numbers ?? [];
            this.cachedTrunkNumbers = new Set(numbers);
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] could not load outbound trunk numbers: ${e instanceof Error ? e.message : String(e)}`);
            this.cachedTrunkNumbers = new Set();
        }
        return this.cachedTrunkNumbers;
    }

    private async refreshTrunkNumbersOnMiss(trunkID?: string): Promise<Set<string>> {
        const now = Date.now();
        if (now - this.lastMissRefresh < LiveKitSipTelephonyService.TRUNK_CACHE_REFRESH_MIN_INTERVAL_MS && this.cachedTrunkNumbers) {
            return this.cachedTrunkNumbers;
        }
        this.lastMissRefresh = now;
        try {
            const trunks = await this.sip.ListOutboundTrunks();
            const trunk = trunkID ? trunks.find((t) => t.TrunkID === trunkID) : undefined;
            const numbers = trunk?.Numbers ?? [];
            this.cachedTrunkNumbers = new Set(numbers);
        } catch (e) {
            LogError(`[Telephony][LiveKitSip] could not refresh outbound trunk numbers: ${e instanceof Error ? e.message : String(e)}`);
        }
        return this.cachedTrunkNumbers ?? new Set();
    }

    private async validateFromNumber(fromNumber: string | undefined, trunkID: string): Promise<string | undefined> {
        const trimmed = typeof fromNumber === 'string' ? fromNumber.trim() : undefined;
        if (!trimmed) {
            return this.config.outboundFromNumber;
        }

        if (!IsValidE164(trimmed)) {
            throw new Error(`FromNumber '${trimmed}' is not a valid E.164 phone number.`);
        }

        let ownedTrunkNumbers = await this.loadTrunkNumbers(trunkID);
        if (ownedTrunkNumbers.has(trimmed)) {
            return trimmed;
        }

        if (this.config.numbers && this.config.numbers.includes(trimmed)) {
            return trimmed;
        }

        // On cache miss, refresh the trunk-numbers cache (throttled to at most once per interval)
        // so a newly added trunk number doesn't require a service restart.
        ownedTrunkNumbers = await this.refreshTrunkNumbersOnMiss(trunkID);
        if (ownedTrunkNumbers.has(trimmed)) {
            return trimmed;
        }

        throw new Error(`FromNumber '${trimmed}' is not owned by this organization.`);
    }

    /** Gives the handoff engine what only the LiveKit SIP path can: dialing a number into a room, and starting another agent in one. */
    private wireHandoffEngine(): void {
        const trunkID = this.config.outboundTrunkId;
        if (trunkID) {
            void this.loadTrunkNumbers(trunkID);
        }
        this.handoff.Configure({
            Presence: this.sip,
            Observer: {
                OnHandoffEvent: (event) => {
                    if (event.ContextUser && event.Provider) {
                        void InteractionLifecycleService.Instance.RecordRoomEvent(
                            event.RoomName,
                            event.EventType,
                            event.ContextUser,
                            event.Provider,
                            event.ActorUserID,
                            event.ActorAgentID,
                            event.Details,
                        );
                    }
                },
            },
            Dialer: trunkID
                ? {
                      DialIntoRoom: async (request: DialIntoRoomRequest): Promise<void> => {
                          const validatedFrom = await this.validateFromNumber(request.FromNumber, trunkID);
                          return this.sip.DialIntoRoom({
                              ...request,
                              TrunkID: trunkID,
                              FromNumber: validatedFrom,
                              WaitUntilAnswered: true,
                          });
                      },
                  }
                : undefined,
            AgentStarter: (request: StartRoomAgentRequest) => this.starter.StartRoomAgent(request),
        });
    }

    private checkCarrier(): void {
        const carrier = CreateSipTrunkCarrier(this.config.carrier);
        if (!carrier) {
            return;
        }
        const check = carrier.ValidateConfig({ Numbers: this.config.numbers ?? [], DialOut: Boolean(this.config.outboundTrunkId) });
        for (const problem of check.Problems) {
            LogError(`[Telephony][LiveKitSip] ${carrier.Name}: ${problem}`);
        }
        for (const warning of check.Warnings) {
            LogStatus(`[Telephony][LiveKitSip] ${carrier.Name}: ${warning}`);
        }
    }

    private async checkOutboundTrunk(): Promise<void> {
        const trunkID = this.config.outboundTrunkId;
        if (trunkID && !(await this.sip.OutboundTrunkExists(trunkID))) {
            LogError(`[Telephony][LiveKitSip] outboundTrunkId '${trunkID}' was not found on LiveKit; dialing out will fail.`);
        }
    }

    private async provisionInbound(): Promise<void> {
        const numbers = this.config.numbers ?? [];
        if (!this.config.autoProvision || numbers.length === 0) {
            return;
        }
        const result = await this.sip.EnsureInboundRouting({
            Numbers: numbers,
            RoomPrefix: this.roomPrefix,
            AllowedAddresses: this.config.allowedAddresses,
        });
        LogStatus(`[Telephony][LiveKitSip] inbound routing ready (trunk ${result.TrunkID}, dispatch rule ${result.DispatchRuleID}).`);
    }

    /** Resolves the seeded LiveKit provider row. */
    private resolveProvider(): MJAIBridgeProviderEntity {
        const provider = this.engine.ProviderByDriverClass(LIVEKIT_PROVIDER_DRIVER);
        if (!provider) {
            throw new Error(`No active 'MJ: AI Bridge Providers' row for the LiveKit bridge (DriverClass '${LIVEKIT_PROVIDER_DRIVER}').`);
        }
        return provider;
    }

    /**
     * Atomically claims `roomName` via optimistic CAS against `LiveKitRoomRegistry` (with a local
     * in-process guard to coalesce concurrent duplicate webhooks on the same MJAPI instance).
     */
    public async ClaimRoom(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        return (await this.claimRoom(roomName, contextUser, provider)) !== null;
    }

    /** Renews an active SIP room claim lease owned by this service instance in `LiveKitRoomRegistry`. */
    public async RenewRoomClaim(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        return this.registry.RenewSipLease(roomKey(roomName), this.instanceId, contextUser, {
            leaseTtlMs: this.claimLeaseTtlMs,
            provider,
        });
    }

    /** Returns the unique instance identifier used by this service when acquiring CAS leases. */
    public get InstanceID(): string {
        return this.instanceId;
    }

    /** Optimistically claims a room via `LiveKitRoomRegistry` CAS + local single-instance dedupe, returning its claim epoch. */
    private async claimRoom(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<number | null> {
        if (this.disposed) {
            return null;
        }
        const key = roomKey(roomName);
        if (this.handledRooms.has(key)) {
            return null;
        }
        if (this.handledRooms.size >= MAX_TRACKED_ROOMS) {
            const oldest = this.handledRooms.values().next().value;
            if (oldest !== undefined) {
                this.handledRooms.delete(oldest);
            }
        }
        const claimEpoch = this.bumpRoomEpoch(key);
        this.handledRooms.add(key);

        try {
            const result = await this.registry.TryClaimSipRoom(key, this.instanceId, contextUser, {
                leaseTtlMs: this.claimLeaseTtlMs,
                ownerUserID: contextUser?.ID ?? null,
                provider,
            });
            if (!result.Acquired) {
                if (this.roomEpochs.get(key) === claimEpoch) {
                    this.handledRooms.delete(key);
                }
                return null;
            }
            if (this.disposed || this.roomEpochs.get(key) !== claimEpoch || !this.handledRooms.has(key)) {
                try {
                    await this.registry.ReleaseSipClaim(key, this.instanceId, contextUser, provider);
                } catch (releaseErr) {
                    LogError(`[Telephony][LiveKitSip] Failed to release fenced SIP claim for ${roomName}: ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`);
                }
                return null;
            }
            this.activeClaims.set(key, claimEpoch);
            return claimEpoch;
        } catch (err) {
            if (this.roomEpochs.get(key) === claimEpoch) {
                this.handledRooms.delete(key);
            }
            LogError(`[Telephony][LiveKitSip] CAS room claim failed for ${roomName}: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
    }

    /** Fences any in-flight start in this process, requests teardown of the active call, and releases the room claim. */
    private async endActiveClaim(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const key = roomKey(roomName);
        const activeEpoch = this.activeClaims.get(key);
        this.bumpRoomEpoch(key);
        this.activeClaims.delete(key);
        if (activeEpoch !== undefined) {
            await this.tracker.RequestEnd(claimTrackerKey(key, activeEpoch), 'carrier-status');
        }
        await this.releaseRoomClaim(roomName, contextUser, provider);
    }

    /** Releases a room claim only if it is still the active generation for `roomName`. */
    private async releaseClaimIfCurrent(roomName: string, claimEpoch: number, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const key = roomKey(roomName);
        if (!this.isClaimCurrent(key, claimEpoch)) {
            return;
        }
        this.bumpRoomEpoch(key);
        this.activeClaims.delete(key);
        await this.releaseRoomClaim(roomName, contextUser, provider);
    }

    private async releaseRoomClaim(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const key = roomKey(roomName);
        this.handledRooms.delete(key);
        try {
            await this.registry.ReleaseSipClaim(key, this.instanceId, contextUser, provider);
        } catch (err) {
            LogError(`[Telephony][LiveKitSip] Failed to release SIP claim for ${roomName}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private bumpRoomEpoch(key: string): number {
        const next = ++this.nextClaimEpoch;
        this.roomEpochs.delete(key);
        if (this.roomEpochs.size >= MAX_TRACKED_ROOMS) {
            const oldest = this.roomEpochs.keys().next().value;
            if (oldest !== undefined) {
                this.roomEpochs.delete(oldest);
            }
        }
        this.roomEpochs.set(key, next);
        return next;
    }

    private isClaimCurrent(key: string, claimEpoch: number): boolean {
        return !this.disposed && this.activeClaims.get(key) === claimEpoch;
    }
}

function roomKey(roomName: string): string {
    return roomName.trim().toLowerCase();
}

function claimTrackerKey(key: string, claimEpoch: number): string {
    return `${key}#${claimEpoch}`;
}
