/**
 * @fileoverview Durable registry of handoff offers backed by `MJ: Interaction Offers`.
 *
 * An offer is a short-lived question put to one person: "a caller is waiting, will you take the conversation?".
 * It lives in `MJ: Interaction Offers` from the moment the AI asks until it is accepted, declined, expired or cancelled,
 * and is kept so a console that was open when it resolved can still show what happened.
 *
 * **Durable and cluster-safe.** Offers are stored in the database (`MJ: Interaction Offers`). Accept and decline
 * execute a compare-and-set on `Status = 'Pending'` inside `RunInEntityTransaction` so multiple server instances
 * cannot both accept or race. Expired offers are updated on read and through a periodic sweep. Live changes are
 * published locally and across instances via cluster pub/sub.
 *
 * An accept or decline is authorised by comparing the offer's target user with the caller, and a mismatch answers
 * exactly as a missing offer does: someone who does not own an offer cannot learn that it exists.
 *
 * @module @memberjunction/livekit-room-server
 */

import { randomUUID } from 'node:crypto';
import { type EntityTransactionScope, IMetadataProvider, type IRunViewProvider, LogError, LogStatusEx, Metadata, RunInEntityTransaction, RunView, UserInfo } from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { MJInteractionOfferEntity, MJInteractionEntity } from '@memberjunction/core-entities';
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

type TransactionCapableProvider = {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?(): Promise<EntityTransactionScope>;
};

type SqlCapableOfferProvider = IMetadataProvider & {
    PlatformKey?: string;
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean },
        contextUser?: UserInfo
    ): Promise<T[]>;
};

const SAFE_OFFER_SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function asSqlCapableProvider(provider: IMetadataProvider | null | undefined): SqlCapableOfferProvider | undefined {
    if (!provider) return undefined;
    const candidate = provider as Partial<SqlCapableOfferProvider>;
    return typeof candidate.ExecuteSQL === 'function' ? (candidate as SqlCapableOfferProvider) : undefined;
}

function resolveOfferSchema(provider: SqlCapableOfferProvider): string {
    const configured = provider.ConfigData?.MJCoreSchemaName?.trim();
    return configured && SAFE_OFFER_SCHEMA_RE.test(configured) ? configured : '__mj';
}

function isUniqueConstraintError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return (
        msg.includes('UX_InteractionOffer_OneAccepted') ||
        msg.includes('2601') ||
        msg.includes('2627') ||
        msg.includes('23505') ||
        msg.toLowerCase().includes('unique constraint') ||
        msg.toLowerCase().includes('duplicate key')
    );
}

function asTransactionCapable(provider: IMetadataProvider | null | undefined): TransactionCapableProvider | undefined {
    if (!provider) return undefined;
    const candidate = provider as TransactionCapableProvider;
    return candidate.SupportsEntityTransactions === true && typeof candidate.BeginEntityTransaction === 'function'
        ? candidate
        : undefined;
}

/** Internal sentinel thrown inside `RunInEntityTransaction` when an offer Save() fails (e.g. unique index conflict) so PostgreSQL rolls back its savepoint cleanly instead of leaving an aborted transaction (`25P02`). */
class OfferSaveConflictError extends Error {
    constructor() {
        super('Offer save conflicted with an existing accepted offer or concurrent modification');
        this.name = 'OfferSaveConflictError';
    }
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

/** Holds handoff offers in `MJ: Interaction Offers` with in-memory caching and compare-and-set concurrency guards. */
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
                        const transitioned = await this.withProviderResolveLock(p, () =>
                            this.transitionPendingOffer(p, entity, 'Expired', now, user, { requireExpired: true })
                        );
                        if (transitioned) {
                            this.MarkContextResolved(entity.ID, now);
                            const record = this.entityToRecord(entity);
                            this.offers.Set(record.OfferID, record);
                            this.notifyPublisher(record);
                            return record;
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
                            const transitioned = await this.withProviderResolveLock(p, () =>
                                this.transitionPendingOffer(p, entity, 'Expired', now, user, { requireExpired: true })
                            );
                            if (transitioned) {
                                this.MarkContextResolved(entity.ID, now);
                                const rec = this.entityToRecord(entity);
                                this.offers.Set(rec.OfferID, rec);
                                this.notifyPublisher(rec);
                            }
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
     * Moves a pending offer to a terminal status on behalf of the person it was made to. The caller must be the
     * offer's target and the offer must still be pending and unexpired; anything else answers the same way.
     *
     * Compares and sets atomically in a transaction on `Status = 'Pending'` so concurrent requests across
     * multiple instances cannot both succeed.
     */
    /**
     * Serializes `ResolveForUser` transactions that share the exact same provider instance so two
     * concurrent calls on one single-connection provider do not interleave non-LIFO savepoints (on
     * PostgreSQL, a unique-index violation on the second call would abort the shared transaction and
     * roll back the winner too). Calls on distinct per-request providers run concurrently against
     * the database and rely on `UX_InteractionOffer_OneAccepted`.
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
     * Atomically transitions a `Pending` offer to `newStatus` in the backing database.
     * Uses a conditional SQL `UPDATE ... WHERE Status = 'Pending'` when `ExecuteSQL` is available,
     * otherwise reloads and validates `Status === 'Pending'` inside an entity transaction.
     */
    private async transitionPendingOffer(
        p: IMetadataProvider,
        entity: MJInteractionOfferEntity,
        newStatus: Exclude<HandoffOfferStatus, 'Pending'>,
        now: number,
        user: UserInfo | undefined,
        guards?: { targetUserID?: string; requireUnexpired?: boolean; requireExpired?: boolean },
    ): Promise<boolean> {
        const respondedAt = new Date(now);
        const sqlProvider = asSqlCapableProvider(p);
        if (sqlProvider) {
            const schema = resolveOfferSchema(sqlProvider);
            const isPg = sqlProvider.PlatformKey === 'postgresql';
            try {
                if (isPg) {
                    const clauses = ['"ID" = $3', `"Status" = 'Pending'`];
                    const params: unknown[] = [newStatus, respondedAt, entity.ID];
                    if (guards?.targetUserID) {
                        params.push(guards.targetUserID);
                        clauses.push(`"TargetUserID" = $${params.length}`);
                    }
                    if (guards?.requireUnexpired) {
                        clauses.push('"ExpiresAt" > $2');
                    }
                    if (guards?.requireExpired) {
                        clauses.push('"ExpiresAt" <= $2');
                    }
                    const rows = await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `UPDATE ${schema}."InteractionOffer"
                         SET "Status" = $1, "RespondedAt" = $2
                         WHERE ${clauses.join(' AND ')}
                         RETURNING "ID"`,
                        params,
                        { description: `HandoffOfferRegistry.Transition(${newStatus},pg)`, ignoreLogging: true, isMutation: true },
                        user,
                    );
                    if (!Array.isArray(rows) || rows.length === 0) {
                        return false;
                    }
                } else {
                    const clauses = ['[ID] = ?', `[Status] = 'Pending'`];
                    const params: unknown[] = [newStatus, respondedAt, entity.ID];
                    if (guards?.targetUserID) {
                        params.push(guards.targetUserID);
                        clauses.push('[TargetUserID] = ?');
                    }
                    if (guards?.requireUnexpired) {
                        params.push(respondedAt);
                        clauses.push('[ExpiresAt] > ?');
                    }
                    if (guards?.requireExpired) {
                        params.push(respondedAt);
                        clauses.push('[ExpiresAt] <= ?');
                    }
                    const rows = await sqlProvider.ExecuteSQL<{ ID?: string }>(
                        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
                         UPDATE [${schema}].[InteractionOffer]
                         SET [Status] = ?, [RespondedAt] = ?
                         OUTPUT INSERTED.[ID] INTO @Out
                         WHERE ${clauses.join(' AND ')};
                         SELECT [ID] FROM @Out;`,
                        params,
                        { description: `HandoffOfferRegistry.Transition(${newStatus},mssql)`, ignoreLogging: true, isMutation: true },
                        user,
                    );
                    if (!Array.isArray(rows) || rows.length === 0) {
                        return false;
                    }
                }
                entity.Status = newStatus;
                entity.RespondedAt = respondedAt;
                return true;
            } catch (err) {
                if (isUniqueConstraintError(err)) {
                    return false;
                }
                throw err;
            }
        }

        const fresh = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
        const loaded = await fresh.Load(entity.ID);
        if (!loaded || fresh.Status !== 'Pending') {
            return false;
        }
        if (guards?.targetUserID && !UUIDsEqual(fresh.TargetUserID, guards.targetUserID)) {
            return false;
        }
        const freshExpiresAtMs = fresh.ExpiresAt ? new Date(fresh.ExpiresAt).getTime() : 0;
        if (guards?.requireUnexpired && freshExpiresAtMs <= now) {
            return false;
        }
        if (guards?.requireExpired && freshExpiresAtMs > now) {
            return false;
        }
        fresh.Status = newStatus;
        fresh.RespondedAt = respondedAt;
        const saved = await fresh.Save();
        if (!saved) {
            throw new OfferSaveConflictError();
        }
        entity.Status = newStatus;
        entity.RespondedAt = respondedAt;
        return true;
    }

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
                    return await RunInEntityTransaction(asTransactionCapable(p), async () => {
                        const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                        const loaded = await entity.Load(offerID);
                        if (!loaded) {
                            return { Ok: false, Reason: OFFER_UNAVAILABLE };
                        }
                        if (!UUIDsEqual(entity.TargetUserID, userID)) {
                            return { Ok: false, Reason: OFFER_UNAVAILABLE };
                        }
                        const now = this.now();
                        const expiresAtMs = entity.ExpiresAt ? new Date(entity.ExpiresAt).getTime() : 0;
                        if (entity.Status !== 'Pending' || expiresAtMs <= now) {
                            if (entity.Status === 'Pending' && expiresAtMs <= now) {
                                const expired = await this.transitionPendingOffer(p, entity, 'Expired', now, user, {
                                    requireExpired: true,
                                });
                                if (expired) {
                                    this.MarkContextResolved(entity.ID, now);
                                    const rec = this.entityToRecord(entity);
                                    this.offers.Set(rec.OfferID, rec);
                                    this.notifyPublisher(rec);
                                }
                            }
                            return { Ok: false, Reason: OFFER_UNAVAILABLE };
                        }
                        const transitioned = await this.transitionPendingOffer(p, entity, status, now, user, {
                            targetUserID: userID,
                            requireUnexpired: true,
                        });
                        if (!transitioned) {
                            return { Ok: false, Reason: OFFER_UNAVAILABLE };
                        }
                        this.MarkContextResolved(entity.ID, now);
                        const record = this.entityToRecord(entity);
                        this.offers.Set(record.OfferID, record);
                        this.notifyPublisher(record);
                        return { Ok: true, Offer: record };
                    });
                } catch (err) {
                    if (err instanceof OfferSaveConflictError) {
                        return { Ok: false, Reason: OFFER_UNAVAILABLE };
                    }
                    LogError(`[HandoffOfferRegistry] ResolveForUser transaction failed: ${err instanceof Error ? err.message : String(err)}`);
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
                    return await RunInEntityTransaction(asTransactionCapable(p), async () => {
                        const entity = await p.GetEntityObject<MJInteractionOfferEntity>('MJ: Interaction Offers', user);
                        const loaded = await entity.Load(offerID);
                        if (!loaded || entity.Status !== 'Pending') {
                            return undefined;
                        }
                        const now = this.now();
                        const transitioned = await this.transitionPendingOffer(p, entity, status, now, user);
                        if (!transitioned) {
                            return undefined;
                        }
                        this.MarkContextResolved(entity.ID, now);
                        const record = this.entityToRecord(entity);
                        this.offers.Set(record.OfferID, record);
                        this.notifyPublisher(record);
                        return record;
                    });
                } catch (err) {
                    if (err instanceof OfferSaveConflictError) {
                        return undefined;
                    }
                    LogError(`[HandoffOfferRegistry] Close transaction failed: ${err instanceof Error ? err.message : String(err)}`);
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
                        const transitioned = await this.withProviderResolveLock(p, () =>
                            RunInEntityTransaction(asTransactionCapable(p), () =>
                                this.transitionPendingOffer(p, entity, 'Expired', now, user, { requireExpired: true })
                            )
                        );
                        if (transitioned) {
                            this.MarkContextResolved(entity.ID, now);
                            const record = this.entityToRecord(entity);
                            this.offers.Set(record.OfferID, record);
                            this.notifyPublisher(record);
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
