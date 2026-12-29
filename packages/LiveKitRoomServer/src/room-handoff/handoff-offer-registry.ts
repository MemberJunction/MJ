/**
 * @fileoverview Durable registry of handoff offers backed by `MJ: Interaction Offers`.
 *
 * An offer is a short-lived question put to one person: "a caller is waiting, will you take the conversation?".
 * It lives in `MJ: Interaction Offers` from the moment the AI asks until it is accepted, declined, expired or cancelled,
 * and is kept so a console that was open when it resolved can still show what happened.
 *
 * **Durable and cluster-safe.** Offers are stored in the database (`MJ: Interaction Offers`). Every status change reads
 * the offer again and saves it under the lock on its row, so when several server instances change one offer at the same
 * time, the first wins. Expired offers are updated on read and through a periodic sweep. Live changes are published
 * locally and across instances via cluster pub/sub.
 *
 * An accept or decline is authorised by comparing the offer's target user with the caller, and a mismatch answers
 * exactly as a missing offer does: someone who does not own an offer cannot learn that it exists. The server identity
 * saves the change, because the target user needs no Update permission on the entity.
 *
 * @module @memberjunction/livekit-room-server
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, IMetadataProvider, type IRunViewProvider, LogError, LogStatusEx, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MJInteractionOfferEntity, MJInteractionEntity } from '@memberjunction/core-entities';
import { MetadataProviderCapabilities } from '@memberjunction/record-set-processor-base';
import { ValidateHandoffContext, type HandoffContext, type HandoffMode, type HandoffOfferStatus, type HandoffOfferView } from './handoff-types';

/** How long a person has to accept an offer before it expires. */
export const HANDOFF_OFFER_TIMEOUT_MS = 45_000;

/** How long a resolved offer stays listed (so a console that was open still sees what happened). */
export const HANDOFF_OFFER_RETENTION_MS = 5 * 60_000;

/** The most pending offers one person can have at once; a flood of offers is refused rather than queued. */
export const MAX_PENDING_OFFERS_PER_USER = 10;

/** How often the registry's background sweep expires overdue offers, unless the host changes it ({@link HandoffOfferRegistry.StartPeriodicSweep}). */
export const HANDOFF_OFFER_SWEEP_INTERVAL_MS = 15_000;

/** What the registry stores for one offer. */
export interface HandoffOfferRecord {
    OfferID: string;
    RoomName: string;
    /** The person the offer was made to. Server-side only. */
    TargetUserID: string;
    Mode: HandoffMode;
    Summary: string;
    CallerLabel: string;
    AgentName: string;
    Status: HandoffOfferStatus;
    CreatedAtMs: number;
    ExpiresAtMs: number;
    /** When the offer left `Pending`, for retention. */
    ResolvedAtMs?: number;
    InteractionID?: string;
    OfferedByAgentID?: string | null;
    /** Optional structured handoff context supplied with the request. */
    Context?: HandoffContext;
}

/** What it takes to create an offer. */
export interface CreateOfferInput {
    RoomName: string;
    TargetUserID: string;
    Mode: HandoffMode;
    Summary: string;
    CallerLabel: string;
    AgentName: string;
    InteractionID?: string;
    OfferedByAgentID?: string | null;
    Context?: HandoffContext;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
}

/** The result of trying to resolve an offer on a person's behalf. */
export type ResolveOfferResult = { Ok: true; Offer: HandoffOfferRecord } | { Ok: false; Reason: string };

/** The one answer for "no such offer", "not yours" and "too late", so an offer's existence is not leaked. */
export const OFFER_UNAVAILABLE = 'This conversation offer is no longer available.';

/** Converts a stored offer to what a console may see. */
export function ToOfferView(offer: HandoffOfferRecord): HandoffOfferView {
    const view: HandoffOfferView = {
        OfferID: offer.OfferID,
        RoomName: offer.RoomName,
        Mode: offer.Mode,
        Summary: offer.Summary,
        CallerLabel: offer.CallerLabel,
        AgentName: offer.AgentName,
        Status: offer.Status,
        CreatedAt: new Date(offer.CreatedAtMs).toISOString(),
        ExpiresAt: new Date(offer.ExpiresAtMs).toISOString(),
        InteractionID: offer.InteractionID ?? null,
    };
    if (offer.Context !== undefined) {
        view.Context = ValidateHandoffContext(offer.Context);
    }
    return view;
}

export interface HandoffOfferRegistryDeps {
    Provider?: IMetadataProvider;
    ContextUser?: UserInfo;
    /**
     * Lazily resolves a server identity when no `ContextUser` was given (e.g. the system user, which only exists once the
     * host's user cache has loaded). Consulted on every call, so a late-loading cache is picked up.
     */
    ResolveContextUser?: () => UserInfo | undefined;
    Publisher?: (event: { UserID: string; Kind: 'offered' | 'updated'; Offer: HandoffOfferView }) => void;
}

/** What must hold for a pending offer, besides its status, when it changes. */
interface OfferTransitionGuards {
    TargetUserID?: string;
    Unexpired?: boolean;
    Expired?: boolean;
}

/** Whether a stored offer is still pending and meets the guards. An offer without an expiry counts as expired. */
function canTransition(offer: MJInteractionOfferEntity, now: number, guards: OfferTransitionGuards): boolean {
    const expired = !offer.ExpiresAt || new Date(offer.ExpiresAt).getTime() <= now;
    return (
        offer.Status === 'Pending' &&
        (guards.TargetUserID === undefined || UUIDsEqual(offer.TargetUserID, guards.TargetUserID)) &&
        !(guards.Unexpired && expired) &&
        !(guards.Expired && !expired)
    );
}

/** What it takes to cache validated context alongside an offer for peer-instance DB reloads. */
export interface RememberContextOptions {
    /** Epoch ms when the offer expires (used to align side-map eviction with {@link HANDOFF_OFFER_RETENTION_MS}). */
    ExpiresAtMs?: number;
    /** Epoch ms when the offer reached a terminal state. */
    ResolvedAtMs?: number;
    /** Marks the offer as resolved at the registry's current clock time when `ResolvedAtMs` is omitted. */
    MarkResolved?: boolean;
}

interface RememberedOfferContext {
    Context: HandoffContext;
    RememberedAtMs: number;
    ExpiresAtMs?: number;
    ResolvedAtMs?: number;
}

/** Holds handoff offers in `MJ: Interaction Offers` with in-memory caching; the first of several changes to one offer wins. */
export class HandoffOfferRegistry extends BaseSingleton<HandoffOfferRegistry> {
    private deps: HandoffOfferRegistryDeps = {};
    private readonly offers = new UUIDMap<HandoffOfferRecord>();
    private readonly rememberedContexts = new UUIDMap<RememberedOfferContext>();
    private readonly providerResolveQueues = new WeakMap<object, Promise<void>>();
    private now: () => number = Date.now;
    private sweepTimer?: ReturnType<typeof setInterval>;

    protected constructor() {
        super();
        this.StartPeriodicSweep(HANDOFF_OFFER_SWEEP_INTERVAL_MS);
    }

    /** The process-wide registry. */
    public static get Instance(): HandoffOfferRegistry {
        return super.getInstance<HandoffOfferRegistry>();
    }

    /** Configures collaborator dependencies. */
    public Configure(deps: HandoffOfferRegistryDeps): void {
        this.deps = { ...this.deps, ...deps };
    }

    /**
     * (Re)starts the periodic background sweep on `intervalMs`, replacing any running one. The sweep
     * reads `MJ: Interaction Offers` for pending offers past their expiry, so a host that wants an idle
     * process to send no periodic queries calls {@link StopPeriodicSweep} instead. Offers still read as
     * expired without it: every read checks `ExpiresAt`.
     */
    public StartPeriodicSweep(intervalMs: number): void {
        if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
            throw new Error(`HandoffOfferRegistry.StartPeriodicSweep: intervalMs must be a finite number greater than 0, got ${String(intervalMs)}`);
        }
        this.StopPeriodicSweep();
        this.sweepTimer = setInterval(() => {
            void this.Sweep().catch((e) => {
                LogError(`[HandoffOfferRegistry] periodic sweep failed: ${e instanceof Error ? e.message : String(e)}`);
            });
        }, intervalMs);
        (this.sweepTimer as { unref?: () => void }).unref?.();
    }

    /** Whether the periodic background sweep is scheduled (diagnostics, tests). */
    public get IsPeriodicSweepScheduled(): boolean {
        return this.sweepTimer !== undefined;
    }

    /** Stops the periodic background sweep timer (shutdown, tests, or a host that turned it off). */
    public StopPeriodicSweep(): void {
        if (this.sweepTimer) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = undefined;
        }
    }

    /** Replaces the clock (tests). */
    public SetClock(now: () => number): void {
        this.now = now;
    }

    /** Forgets every cached offer and remembered context (tests, shutdown). */
    public Clear(): void {
        this.offers.Clear();
        this.rememberedContexts.Clear();
    }

    /**
     * Stores validated {@link HandoffContext} in a case-insensitive side map keyed by offer ID so peer
     * instances reading DB-backed offers (`Get`, `PendingForUser`, `ListForUser`, `ForRoom`, `ResolveForUser`)
     * retain `Context` after receiving replicated offer updates.
     */
    public RememberContext(offerID: string, context: HandoffContext | undefined, options?: RememberContextOptions): void {
        if (!offerID || !offerID.trim() || context === undefined) {
            return;
        }
        const validated = ValidateHandoffContext(context);
        if (!validated) {
            return;
        }
        const now = this.now();
        const existing = this.rememberedContexts.Get(offerID);
        const resolvedAtMs = options?.ResolvedAtMs ?? (options?.MarkResolved ? now : existing?.ResolvedAtMs);
        this.rememberedContexts.Set(offerID, {
            Context: validated,
            RememberedAtMs: now,
            ExpiresAtMs: options?.ExpiresAtMs ?? existing?.ExpiresAtMs,
            ResolvedAtMs: resolvedAtMs,
        });
    }

    /** Marks a remembered context entry as resolved so it expires on the standard retention cutoff. */
    public MarkContextResolved(offerID: string, resolvedAtMs?: number): void {
        if (!offerID || !offerID.trim()) {
            return;
        }
        const existing = this.rememberedContexts.Get(offerID);
        if (existing) {
            existing.ResolvedAtMs = resolvedAtMs ?? this.now();
        }
    }

    /**
     * Creates a pending offer. Refuses when the person already has {@link MAX_PENDING_OFFERS_PER_USER} pending.
     *
     * @returns The new offer, or `undefined` when the person's pending-offer cap is reached.
     */
    public async Create(input: CreateOfferInput, timeoutMs: number = HANDOFF_OFFER_TIMEOUT_MS): Promise<HandoffOfferRecord | undefined> {
        const validatedContext = ValidateHandoffContext(input.Context);
        await this.sweep(input.ContextUser, input.Provider);
        const pending = await this.PendingForUser(input.TargetUserID, input.ContextUser, input.Provider);
        if (pending.length >= MAX_PENDING_OFFERS_PER_USER) {
            return undefined;
        }

        const createdAt = this.now();
        const expiresAt = createdAt + timeoutMs;
        const p = this.getProvider(input.Provider);

        if (p && typeof p.GetEntityObject === 'function') {
            const user = this.resolveUser(input.ContextUser);
            try {
                let interactionID = input.InteractionID;
                if (!interactionID) {
                    const rv = this.getRunView(p);
                    const existing = await rv.RunView<MJInteractionEntity>(
                        {
                            EntityName: 'MJ: Interactions',
                            ExtraFilter: `RoomName = '${EscapeSQLString(input.RoomName.trim())}' AND Status = 'Active'`,
                            ResultType: 'entity_object',
                        },
                        user
                    );
                    if (existing.Success && existing.Results && existing.Results.length > 0) {
                        interactionID = existing.Results[0].ID;
                    } else {
                        const interaction = await p.GetEntityObject<MJInteractionEntity>('MJ: Interactions', user);
                        interaction.Channel = 'Web';
                        interaction.Direction = 'Inbound';
                        interaction.RoomName = input.RoomName;
                        interaction.Status = 'Active';
                        interaction.StartedAt = new Date(createdAt);
                        const savedInteraction = await interaction.Save();
                        if (savedInteraction) {
                            interactionID = interaction.ID;
                        }
                    }
                }

                if (interactionID) {
                    const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                    entity.InteractionID = interactionID;
                    entity.TargetUserID = input.TargetUserID;
                    entity.OfferedByAgentID = input.OfferedByAgentID ?? null;
                    entity.Mode = input.Mode.toLowerCase() === 'warm' ? 'Warm' : 'Blind';
                    entity.Status = 'Pending';
                    entity.RoomName = input.RoomName;
                    entity.CallerLabel = input.CallerLabel;
                    entity.Summary = input.Summary;
                    entity.OfferedAt = new Date(createdAt);
                    entity.ExpiresAt = new Date(expiresAt);
                    const saved = await entity.Save();
                    if (saved) {
                        if (validatedContext !== undefined) {
                            this.RememberContext(entity.ID, validatedContext, { ExpiresAtMs: expiresAt });
                        }
                        const record = this.entityToRecord(entity, input.AgentName, validatedContext);
                        this.offers.Set(record.OfferID, record);
                        return record;
                    }
                    LogError(`[HandoffOfferRegistry] Failed to save offer entity: ${entity.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                LogError(`[HandoffOfferRegistry] Failed to create database offer: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // In-memory fallback
        const offer: HandoffOfferRecord = {
            OfferID: randomUUID(),
            RoomName: input.RoomName,
            TargetUserID: input.TargetUserID,
            Mode: input.Mode,
            Summary: input.Summary,
            CallerLabel: input.CallerLabel,
            AgentName: input.AgentName,
            Status: 'Pending',
            CreatedAtMs: createdAt,
            ExpiresAtMs: expiresAt,
            InteractionID: input.InteractionID,
            OfferedByAgentID: input.OfferedByAgentID ?? null,
            ...(validatedContext !== undefined ? { Context: validatedContext } : {}),
        };
        if (validatedContext !== undefined) {
            this.RememberContext(offer.OfferID, validatedContext, { ExpiresAtMs: expiresAt });
        }
        this.offers.Set(offer.OfferID, offer);
        return offer;
    }

    /** The offer with this id, or `undefined`. */
    public async Get(offerID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<HandoffOfferRecord | undefined> {
        const p = this.getProvider(provider);
        const now = this.now();
        if (p && typeof p.GetEntityObject === 'function') {
            try {
                const user = this.resolveUser(contextUser);
                const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                const loaded = await entity.Load(offerID);
                if (loaded) {
                    const expiresAtMs = entity.ExpiresAt ? new Date(entity.ExpiresAt).getTime() : 0;
                    if (entity.Status === 'Pending' && expiresAtMs <= now) {
                        const expired = await this.withProviderResolveLock(p, () =>
                            this.transitionPendingOffer(p, entity, 'Expired', now, user, { Expired: true })
                        );
                        if (expired) {
                            return expired;
                        }
                        await entity.Load(offerID);
                    }
                    const record = this.entityToRecord(entity);
                    this.offers.Set(record.OfferID, record);
                    return record;
                }
            } catch (err) {
                LogError(`[HandoffOfferRegistry] Get(${offerID}) failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        const cached = this.offers.Get(offerID);
        if (cached && cached.Status === 'Pending' && cached.ExpiresAtMs <= now) {
            this.finish(cached, 'Expired');
            this.notifyPublisher(cached);
        }
        return cached;
    }

    /** The person's offers that can still be accepted, soonest to expire first. */
    public async PendingForUser(userID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<HandoffOfferRecord[]> {
        const p = this.getProvider(provider);
        const now = this.now();
        const user = this.resolveUser(contextUser);
        if (!user) {
            this.noteNoUser();
        }
        if (p && user && typeof p.GetEntityObject === 'function') {
            try {
                const rv = this.getRunView(p);
                const result = await rv.RunView<MJInteractionOfferEntity>(
                    {
                        EntityName: 'MJ: Interaction Offers',
                        ExtraFilter: `TargetUserID = '${EscapeSQLString(userID)}' AND Status = 'Pending'`,
                        OrderBy: 'ExpiresAt ASC',
                        ResultType: 'entity_object',
                    },
                    user
                );
                if (result.Success && result.Results) {
                    const records: HandoffOfferRecord[] = [];
                    for (const entity of result.Results) {
                        const expiresAtMs = entity.ExpiresAt ? new Date(entity.ExpiresAt).getTime() : 0;
                        if (expiresAtMs <= now) {
                            await this.withProviderResolveLock(p, () =>
                                this.transitionPendingOffer(p, entity, 'Expired', now, user, { Expired: true })
                            );
                        } else {
                            const rec = this.entityToRecord(entity);
                            this.offers.Set(rec.OfferID, rec);
                            records.push(rec);
                        }
                    }
                    return records.sort((a, b) => a.ExpiresAtMs - b.ExpiresAtMs);
                }
            } catch (err) {
                LogError(`[HandoffOfferRegistry] PendingForUser query failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // In-memory fallback
        return [...this.offers.Values()]
            .filter((o) => o.Status === 'Pending' && o.ExpiresAtMs > now && UUIDsEqual(o.TargetUserID, userID))
            .sort((a, b) => a.ExpiresAtMs - b.ExpiresAtMs);
    }

    /** The person's offers to show: pending ones, plus ones resolved recently enough to still be retained. */
    public async ListForUser(userID: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<HandoffOfferRecord[]> {
        await this.sweep(contextUser, provider);
        const p = this.getProvider(provider);
        const now = this.now();
        const user = this.resolveUser(contextUser);
        if (!user) {
            this.noteNoUser();
        }
        if (p && user && typeof p.GetEntityObject === 'function') {
            try {
                const cutoff = new Date(now - HANDOFF_OFFER_RETENTION_MS).toISOString();
                const rv = this.getRunView(p);
                const result = await rv.RunView<MJInteractionOfferEntity>(
                    {
                        EntityName: 'MJ: Interaction Offers',
                        ExtraFilter: `TargetUserID = '${EscapeSQLString(userID)}' AND (Status = 'Pending' OR RespondedAt >= '${cutoff}')`,
                        OrderBy: 'OfferedAt DESC',
                        ResultType: 'entity_object',
                    },
                    user
                );
                if (result.Success && result.Results) {
                    const records = result.Results.map((e) => {
                        const rec = this.entityToRecord(e);
                        this.offers.Set(rec.OfferID, rec);
                        return rec;
                    });
                    return records.sort((a, b) => b.CreatedAtMs - a.CreatedAtMs);
                }
            } catch (err) {
                LogError(`[HandoffOfferRegistry] ListForUser query failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // In-memory fallback
        return [...this.offers.Values()]
            .filter((o) => UUIDsEqual(o.TargetUserID, userID))
            .sort((a, b) => b.CreatedAtMs - a.CreatedAtMs);
    }

    /** The offers made from one room, any status. */
    public async ForRoom(roomName: string, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<HandoffOfferRecord[]> {
        const key = roomName.trim().toLowerCase();
        const p = this.getProvider(provider);
        const user = this.resolveUser(contextUser);
        if (!user) {
            this.noteNoUser();
        }
        if (p && user && typeof p.GetEntityObject === 'function') {
            try {
                const rv = this.getRunView(p);
                const result = await rv.RunView<MJInteractionOfferEntity>(
                    {
                        EntityName: 'MJ: Interaction Offers',
                        ExtraFilter: `RoomName = '${EscapeSQLString(roomName.trim())}'`,
                        OrderBy: 'OfferedAt DESC',
                        ResultType: 'entity_object',
                    },
                    user
                );
                if (result.Success && result.Results) {
                    return result.Results.map((e) => this.entityToRecord(e));
                }
            } catch (err) {
                LogError(`[HandoffOfferRegistry] ForRoom query failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        // In-memory fallback
        return [...this.offers.Values()].filter((o) => o.RoomName.trim().toLowerCase() === key);
    }

    /**
     * Runs status changes that share one provider instance one after another. A provider that cannot lock a row
     * (a client provider) relies on it: without the queue two changes could both read the offer as pending.
     */
    private async withProviderResolveLock<T>(provider: object, fn: () => Promise<T>): Promise<T> {
        const previous = this.providerResolveQueues.get(provider) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => next);
        this.providerResolveQueues.set(provider, tail);
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (this.providerResolveQueues.get(provider) === tail) {
                this.providerResolveQueues.delete(provider);
            }
        }
    }

    /**
     * Moves a stored offer from `Pending` to `newStatus` when it still meets `guards`, then caches and publishes it.
     *
     * @returns The changed offer, built from `entity`, or `undefined` when nothing changed.
     */
    private async transitionPendingOffer(
        p: IMetadataProvider,
        entity: MJInteractionOfferEntity,
        newStatus: Exclude<HandoffOfferStatus, 'Pending'>,
        now: number,
        user: UserInfo | undefined,
        guards: OfferTransitionGuards = {},
    ): Promise<HandoffOfferRecord | undefined> {
        const respondedAt = new Date(now);
        try {
            const saved = await this.saveStatusIfPending(p, entity.ID, newStatus, respondedAt, this.resolveServerUser(user), guards);
            if (!saved) {
                return undefined;
            }
        } catch (err) {
            LogError(`[HandoffOfferRegistry] Failed to save offer ${entity.ID} as ${newStatus}: ${err instanceof Error ? err.message : String(err)}`);
            return undefined;
        }
        entity.Status = newStatus;
        entity.RespondedAt = respondedAt;
        this.MarkContextResolved(entity.ID, now);
        const record = this.entityToRecord(entity);
        this.offers.Set(record.OfferID, record);
        this.notifyPublisher(record);
        return record;
    }

    /** Reads the offer again and saves its new status, in one transaction that holds the lock on its row. Throws when the save fails. */
    private async saveStatusIfPending(
        p: IMetadataProvider,
        offerID: string,
        newStatus: Exclude<HandoffOfferStatus, 'Pending'>,
        respondedAt: Date,
        serverUser: UserInfo | undefined,
        guards: OfferTransitionGuards,
    ): Promise<boolean> {
        return MetadataProviderCapabilities.RunWithRowLock(p, 'MJ: Interaction Offers', CompositeKey.FromID(offerID), serverUser, async (unit) => {
            const offer = await unit.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', serverUser);
            if (!(await offer.Load(offerID)) || !canTransition(offer, respondedAt.getTime(), guards)) {
                return false;
            }
            offer.Status = newStatus;
            offer.RespondedAt = respondedAt;
            if (!(await offer.Save())) {
                throw new Error(offer.LatestResult?.CompleteMessage ?? 'unknown error');
            }
            return true;
        });
    }

    /**
     * Moves a pending offer to a terminal status on behalf of the person it was made to. The caller must be the
     * offer's target and the offer must still be pending and unexpired; anything else answers the same way.
     */
    public async ResolveForUser(
        offerID: string,
        userID: string,
        status: 'Accepted' | 'Declined',
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<ResolveOfferResult> {
        const p = this.getProvider(provider);
        if (p && typeof p.GetEntityObject === 'function') {
            const user = this.resolveUser(contextUser);
            return await this.withProviderResolveLock(p, async () => {
                try {
                    const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                    const loaded = await entity.Load(offerID);
                    if (!loaded || !UUIDsEqual(entity.TargetUserID, userID) || entity.Status !== 'Pending') {
                        return { Ok: false, Reason: OFFER_UNAVAILABLE };
                    }
                    const now = this.now();
                    if (canTransition(entity, now, { Expired: true })) {
                        await this.transitionPendingOffer(p, entity, 'Expired', now, user, { Expired: true });
                        return { Ok: false, Reason: OFFER_UNAVAILABLE };
                    }
                    const resolved = await this.transitionPendingOffer(p, entity, status, now, user, { TargetUserID: userID, Unexpired: true });
                    return resolved ? { Ok: true, Offer: resolved } : { Ok: false, Reason: OFFER_UNAVAILABLE };
                } catch (err) {
                    LogError(`[HandoffOfferRegistry] ResolveForUser failed: ${err instanceof Error ? err.message : String(err)}`);
                    return { Ok: false, Reason: OFFER_UNAVAILABLE };
                }
            });
        }

        // In-memory fallback
        const offer = this.offers.Get(offerID);
        if (!offer || !UUIDsEqual(offer.TargetUserID, userID)) {
            return { Ok: false, Reason: OFFER_UNAVAILABLE };
        }
        if (offer.Status !== 'Pending' || offer.ExpiresAtMs <= this.now()) {
            return { Ok: false, Reason: OFFER_UNAVAILABLE };
        }
        this.finish(offer, status);
        this.notifyPublisher(offer);
        return { Ok: true, Offer: offer };
    }

    /**
     * Moves a pending offer to `Expired` or `Cancelled` (a system decision, not the person's).
     *
     * @returns The offer when it was pending and has now changed; `undefined` when it was already resolved or unknown.
     */
    public async Close(
        offerID: string,
        status: 'Expired' | 'Cancelled',
        contextUser?: UserInfo,
        provider?: IMetadataProvider
    ): Promise<HandoffOfferRecord | undefined> {
        const p = this.getProvider(provider);
        if (p && typeof p.GetEntityObject === 'function') {
            const user = this.resolveUser(contextUser);
            return await this.withProviderResolveLock(p, async () => {
                try {
                    const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                    const loaded = await entity.Load(offerID);
                    if (!loaded || entity.Status !== 'Pending') {
                        return undefined;
                    }
                    return await this.transitionPendingOffer(p, entity, status, this.now(), user);
                } catch (err) {
                    LogError(`[HandoffOfferRegistry] Close failed: ${err instanceof Error ? err.message : String(err)}`);
                    return undefined;
                }
            });
        }

        // In-memory fallback
        const offer = this.offers.Get(offerID);
        if (!offer || offer.Status !== 'Pending') {
            return undefined;
        }
        this.finish(offer, status);
        this.notifyPublisher(offer);
        return offer;
    }

    /**
     * Sweeps expired pending offers and purges retained resolved offers.
     *
     * @returns How many pending offers were expired by this sweep.
     */
    public async Sweep(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<number> {
        return this.sweep(contextUser, provider);
    }

    private async sweep(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<number> {
        const now = this.now();
        let swept = 0;
        const p = this.getProvider(provider);
        const user = this.resolveUser(contextUser);
        if (!user) {
            this.noteNoUser();
        }
        if (p && user && typeof p.GetEntityObject === 'function') {
            try {
                const rv = this.getRunView(p);
                const result = await rv.RunView<MJInteractionOfferEntity>(
                    {
                        EntityName: 'MJ: Interaction Offers',
                        ExtraFilter: `Status = 'Pending' AND ExpiresAt <= '${new Date(now).toISOString()}'`,
                        ResultType: 'entity_object',
                    },
                    user
                );
                if (result.Success && result.Results) {
                    for (const entity of result.Results) {
                        const expired = await this.withProviderResolveLock(p, () =>
                            this.transitionPendingOffer(p, entity, 'Expired', now, user, { Expired: true })
                        );
                        if (expired) {
                            swept++;
                        }
                    }
                }
            } catch (e) {
                LogError(`[HandoffOfferRegistry] sweep failed: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        const cutoff = now - HANDOFF_OFFER_RETENTION_MS;
        for (const [id, offer] of this.offers) {
            if (offer.Status === 'Pending' && offer.ExpiresAtMs <= now) {
                this.finish(offer, 'Expired');
                this.notifyPublisher(offer);
                swept++;
            }
            if (offer.ResolvedAtMs !== undefined && offer.ResolvedAtMs < cutoff) {
                this.offers.Delete(id);
                this.rememberedContexts.Delete(id);
            }
        }
        for (const [id, entry] of this.rememberedContexts) {
            const effectiveResolvedAt =
                entry.ResolvedAtMs ??
                (entry.ExpiresAtMs !== undefined && entry.ExpiresAtMs <= now ? entry.ExpiresAtMs : undefined);
            if (effectiveResolvedAt !== undefined) {
                if (effectiveResolvedAt < cutoff) {
                    this.rememberedContexts.Delete(id);
                }
            } else if (entry.ExpiresAtMs === undefined && entry.RememberedAtMs < cutoff) {
                this.rememberedContexts.Delete(id);
            }
        }
        return swept;
    }

    private finish(offer: HandoffOfferRecord, status: HandoffOfferStatus): void {
        const now = this.now();
        offer.Status = status;
        offer.ResolvedAtMs = now;
        this.MarkContextResolved(offer.OfferID, now);
    }

    private entityToRecord(
        entity: MJInteractionOfferEntity,
        agentNameFallback?: string,
        contextOverride?: HandoffContext,
    ): HandoffOfferRecord {
        const createdAtMs = entity.OfferedAt
            ? new Date(entity.OfferedAt).getTime()
            : entity.__mj_CreatedAt
            ? new Date(entity.__mj_CreatedAt).getTime()
            : this.now();
        const expiresAtMs = entity.ExpiresAt ? new Date(entity.ExpiresAt).getTime() : createdAtMs + HANDOFF_OFFER_TIMEOUT_MS;
        const resolvedAtMs = entity.RespondedAt ? new Date(entity.RespondedAt).getTime() : undefined;
        const mode = (entity.Mode?.toLowerCase() === 'warm' ? 'warm' : 'blind') as HandoffMode;
        const agentName = entity.OfferedByAgent || agentNameFallback || 'AI Agent';
        const remembered = this.rememberedContexts.Get(entity.ID);
        if (remembered && resolvedAtMs !== undefined && remembered.ResolvedAtMs === undefined) {
            remembered.ResolvedAtMs = resolvedAtMs;
        }
        const context = contextOverride ?? remembered?.Context ?? this.offers.Get(entity.ID)?.Context;
        return {
            OfferID: entity.ID,
            InteractionID: entity.InteractionID,
            OfferedByAgentID: entity.OfferedByAgentID,
            RoomName: entity.RoomName,
            TargetUserID: entity.TargetUserID,
            Mode: mode,
            Summary: entity.Summary ?? '',
            CallerLabel: entity.CallerLabel ?? '',
            AgentName: agentName,
            Status: entity.Status as HandoffOfferStatus,
            CreatedAtMs: createdAtMs,
            ExpiresAtMs: expiresAtMs,
            ResolvedAtMs: resolvedAtMs,
            ...(context !== undefined ? { Context: context } : {}),
        };
    }

    private notifyPublisher(record: HandoffOfferRecord): void {
        try {
            this.deps.Publisher?.({
                UserID: record.TargetUserID,
                Kind: 'updated',
                Offer: ToOfferView(record),
            });
        } catch (e) {
            LogError(`[HandoffOfferRegistry] publish failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private warnedNoUser = false;

    /** The caller's user, else the configured server identity, else the lazily resolved one. */
    private resolveUser(contextUser?: UserInfo): UserInfo | undefined {
        return contextUser ?? this.deps.ContextUser ?? this.deps.ResolveContextUser?.();
    }

    /** The configured server identity, else the lazily resolved one, else the caller's user. Status changes are saved as this user. */
    private resolveServerUser(contextUser?: UserInfo): UserInfo | undefined {
        return this.deps.ContextUser ?? this.deps.ResolveContextUser?.() ?? contextUser;
    }

    /** Logs once (not per tick) that database queries are being skipped because no user identity is available yet. */
    private noteNoUser(): void {
        if (!this.warnedNoUser) {
            this.warnedNoUser = true;
            LogStatusEx({
                message: '[HandoffOfferRegistry] no context user configured yet; skipping database queries (in-memory offers still served and expired).',
                verboseOnly: true,
            });
        }
    }

    private getProvider(callProvider?: IMetadataProvider): IMetadataProvider | undefined {
        return callProvider ?? this.deps.Provider ?? Metadata.Provider;
    }

    private getRunView(provider: IMetadataProvider): RunView {
        if (typeof (provider as Partial<IRunViewProvider>).RunView === 'function') {
            return RunView.FromMetadataProvider(provider);
        }
        return new RunView();
    }
}
