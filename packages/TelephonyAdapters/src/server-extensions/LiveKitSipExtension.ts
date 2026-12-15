/**
 * @module @memberjunction/telephony-adapters
 * @description LiveKit SIP Telephony Server Extension: phone calls carried by a SIP trunk, landed in LiveKit rooms.
 */

import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import { LogStatus } from '@memberjunction/core';
import cors from 'cors';
import {
    BaseServerExtension,
    ServerExtensionPhase,
    ServerExtensionInitContext,
    ExtensionInitResult,
    ExtensionHealthResult,
} from '@memberjunction/server-extensions-core';
import {
    DEFAULT_EXTENSION_LEASE_TTL_MS,
    LiveKitAgentRoomCoordinator,
    LiveKitRoomRegistryService,
    LiveKitSipService,
    LiveKitWebhookDispatcher,
    LiveKitWebhookParser,
    RoomAudioPlayer,
    RoomAuthorizationService,
} from '@memberjunction/livekit-room-server';
import { CreateBridgeRealtimeSession } from '@memberjunction/ai-agents';
import type { LiveKitSipSettings } from '../types.js';
import {
    CreateLiveKitSipRouter,
    DEFAULT_LIVEKIT_SIP_ROOM_PREFIX,
    DispatchLiveKitSipWebhookEvent,
    LIVEKIT_SIP_MOUNT_PATH,
    LiveKitSipTelephonyService,
    ReadSharedTelephonySettings,
    ResolveInboundContext,
    SetLiveKitSipTelephonyService,
} from '../telephony/index.js';

/** Watcher polling cadence in milliseconds for fallback SIP room discovery while holding the CAS watcher lease. */
const WATCHER_POLL_INTERVAL_MS = 1500;

/**
 * Server extension integrating LiveKit SIP telephony into MJAPI.
 *
 * Registers its SIP call event handler on the shared {@link LiveKitWebhookDispatcher} (fed by
 * `@memberjunction/server`'s `ApiRoute('/livekit/webhook')` endpoint) and coordinates multi-instance
 * room watching and SIP call claim leases via {@link LiveKitRoomRegistryService} CAS.
 */
@RegisterClass(BaseServerExtension, 'LiveKitSipExtension')
export class LiveKitSipExtension extends BaseServerExtension {
    public override get DefaultPhase(): ServerExtensionPhase {
        return 'pre-auth';
    }

    private service: LiveKitSipTelephonyService | null = null;
    private config: LiveKitSipSettings | null = null;
    private roomWatchTimer: ReturnType<typeof setInterval> | null = null;
    private instanceId = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
    private seenSipRooms = new Set<string>();
    private isPollingRooms = false;

    /** Unique host instance identifier stamped onto shared CAS leases in `LiveKitRoomRegistry`. */
    public get InstanceID(): string {
        return this.instanceId;
    }

    /** Overrides the host instance identifier (primarily for multi-instance unit/integration tests). */
    public SetInstanceIdForTesting(instanceId: string): void {
        this.instanceId = instanceId;
    }

    public async Initialize(context: ServerExtensionInitContext): Promise<ExtensionInitResult> {
        const rawSettings = context.config.Settings as unknown as Partial<LiveKitSipSettings>;
        const sip = new LiveKitSipService({ ServerUrl: rawSettings?.serverUrl, ApiKey: rawSettings?.apiKey, ApiSecret: rawSettings?.apiSecret });
        if (!sip.IsConfigured) {
            return {
                Success: false,
                Skipped: true,
                Message: 'LiveKit SIP is not configured (set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET, or telephony.livekitSip.serverUrl / apiKey / apiSecret)',
            };
        }

        const rootPath = context.config.RootPath || LIVEKIT_SIP_MOUNT_PATH;
        const config: LiveKitSipSettings = {
            serverUrl: rawSettings.serverUrl,
            apiKey: rawSettings.apiKey,
            apiSecret: rawSettings.apiSecret,
            roomPrefix: rawSettings.roomPrefix,
            numbers: rawSettings.numbers,
            inboundTrunkId: rawSettings.inboundTrunkId,
            outboundTrunkId: rawSettings.outboundTrunkId,
            outboundFromNumber: rawSettings.outboundFromNumber,
            autoProvision: rawSettings.autoProvision,
            allowedAddresses: rawSettings.allowedAddresses,
            carrier: rawSettings.carrier,
            ...ReadSharedTelephonySettings(rawSettings),
        };
        this.config = config;

        // The room coordinator opens the agent's model session through this factory. MJServer binds the same function;
        // binding it here too means a host that loads this extension does not depend on that import order.
        LiveKitAgentRoomCoordinator.Instance.SetSessionFactory(CreateBridgeRealtimeSession);
        RoomAuthorizationService.Instance.SetSipRoomPrefix(config.roomPrefix);

        const service = new LiveKitSipTelephonyService(config, { sip, instanceId: this.instanceId });
        this.service = service;
        const parser = new LiveKitWebhookParser({ ServerUrl: config.serverUrl, ApiKey: config.apiKey, ApiSecret: config.apiSecret });
        LiveKitWebhookDispatcher.Instance.SetSipHandler((event) => DispatchLiveKitSipWebhookEvent(service, config, event));
        context.app.use(rootPath, cors<cors.CorsRequest>(), CreateLiveKitSipRouter(service, parser, config));
        SetLiveKitSipTelephonyService(service);
        LiveKitAgentRoomCoordinator.Instance.SetRoomTeardownHook(async (roomName, contextUser, provider) => {
            void RoomAudioPlayer.Instance.StopAllInRoom(roomName);
            await service.HangUpRoom(roomName);
            const wasSeen = this.seenSipRooms.delete(roomName);
            if (!wasSeen) return;
            const ctx =
                contextUser && provider
                    ? { Ok: true as const, User: contextUser, Provider: provider }
                    : ResolveInboundContext(config.inboundRunAsUserEmail);
            if (ctx.Ok) {
                await service.HandleWebhookEvent(
                    {
                        Event: 'room_finished',
                        RoomName: roomName,
                        ParticipantIdentity: '',
                        IsSipParticipant: false,
                    },
                    ctx.User,
                    ctx.Provider
                );
            }
        });
        void service.Initialize();
        this.startRoomWatcher(service, sip, config);

        LogStatus(`[Telephony] LiveKit SIP webhook registered at ${rootPath}/webhook`);
        return {
            Success: true,
            Message: `LiveKit SIP webhook registered at ${rootPath}/webhook`,
            RegisteredRoutes: [`POST ${rootPath}/webhook`],
            Service: { key: 'LiveKitSipTelephonyService', instance: service },
        };
    }

    private startRoomWatcher(service: LiveKitSipTelephonyService, sip: LiveKitSipService, config: LiveKitSipSettings): void {
        const prefix = (config.roomPrefix ?? DEFAULT_LIVEKIT_SIP_ROOM_PREFIX).trim() || DEFAULT_LIVEKIT_SIP_ROOM_PREFIX;
        this.roomWatchTimer = setInterval(async () => {
            if (this.isPollingRooms || !this.service) return;
            this.isPollingRooms = true;
            try {
                const ctx = ResolveInboundContext(config.inboundRunAsUserEmail);
                const hasLease = await LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease(
                    this.instanceId,
                    ctx.Ok ? ctx.User : undefined,
                    { leaseTtlMs: DEFAULT_EXTENSION_LEASE_TTL_MS, provider: ctx.Ok ? ctx.Provider : undefined },
                );
                if (!hasLease) {
                    return;
                }

                const roomNames = await sip.ListRooms(prefix);
                const currentCallRooms = new Set<string>();
                for (const roomName of roomNames) {
                    const participants = await sip.ListParticipants(roomName);
                    const sipParticipant = participants.find((p) => p.IsSip);
                    if (!sipParticipant) {
                        if (participants.some((p) => p.Identity.startsWith('hold-'))) {
                            void RoomAudioPlayer.Instance.StopAllInRoom(roomName);
                            for (const p of participants.filter((pt) => pt.Identity.startsWith('hold-'))) {
                                void sip.RemoveParticipant(roomName, p.Identity).catch(() => undefined);
                            }
                        }
                        continue;
                    }

                    currentCallRooms.add(roomName);
                    if (this.seenSipRooms.has(roomName)) {
                        if (ctx.Ok) {
                            await service.RenewRoomClaim(roomName, ctx.User, ctx.Provider);
                        }
                        continue;
                    }

                    this.seenSipRooms.add(roomName);
                    if (!ctx.Ok) continue;

                    const attrs = sipParticipant.Attributes ?? {};
                    await service.HandleWebhookEvent(
                        {
                            Event: 'participant_joined',
                            RoomName: roomName,
                            ParticipantIdentity: sipParticipant.Identity,
                            IsSipParticipant: true,
                            CallerNumber: attrs['sip.phoneNumber'] ?? attrs['sipPhoneNumber'],
                            DialedNumber: attrs['sip.trunkPhoneNumber'] ?? attrs['sipTrunkPhoneNumber'],
                            SipCallID: attrs['sip.callID'] ?? attrs['sipCallId'],
                        },
                        ctx.User,
                        ctx.Provider
                    );
                }

                for (const prevRoom of [...this.seenSipRooms]) {
                    if (!currentCallRooms.has(prevRoom)) {
                        if (!this.seenSipRooms.delete(prevRoom)) continue;
                        void RoomAudioPlayer.Instance.StopAllInRoom(prevRoom);
                        if (ctx.Ok) {
                            await service.HandleWebhookEvent(
                                {
                                    Event: 'room_finished',
                                    RoomName: prevRoom,
                                    ParticipantIdentity: '',
                                    IsSipParticipant: false,
                                },
                                ctx.User,
                                ctx.Provider
                            );
                        }
                    }
                }

                await LiveKitRoomRegistryService.Instance.RenewWatcherLease(
                    this.instanceId,
                    ctx.Ok ? ctx.User : undefined,
                    { leaseTtlMs: DEFAULT_EXTENSION_LEASE_TTL_MS, provider: ctx.Ok ? ctx.Provider : undefined },
                );
            } catch {
                // Ignore transient room polling errors
            } finally {
                this.isPollingRooms = false;
            }
        }, WATCHER_POLL_INTERVAL_MS);
        this.roomWatchTimer.unref?.();
    }

    public async Shutdown(): Promise<void> {
        if (this.roomWatchTimer) {
            clearInterval(this.roomWatchTimer);
            this.roomWatchTimer = null;
        }
        this.seenSipRooms.clear();
        const ctx = this.config ? ResolveInboundContext(this.config.inboundRunAsUserEmail) : null;
        try {
            await LiveKitRoomRegistryService.Instance.ReleaseWatcherLease(
                this.instanceId,
                ctx?.Ok ? ctx.User : undefined,
                { provider: ctx?.Ok ? ctx.Provider : undefined },
            );
        } catch {
            // Best-effort lease release on shutdown
        }
        LiveKitWebhookDispatcher.Instance.SetSipHandler(null);
        this.service?.Dispose();
        LiveKitAgentRoomCoordinator.Instance.SetRoomTeardownHook(undefined);
        SetLiveKitSipTelephonyService(undefined);
        this.service = null;
    }

    public async HealthCheck(): Promise<ExtensionHealthResult> {
        return {
            Name: 'LiveKitSipExtension',
            Healthy: !!this.service,
            Details: {
                configured: !!this.config,
                numbers: this.config?.numbers?.length ?? 0,
                outboundTrunk: Boolean(this.config?.outboundTrunkId),
            },
        };
    }
}
