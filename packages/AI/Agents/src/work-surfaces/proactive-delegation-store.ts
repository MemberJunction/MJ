/**
 * @fileoverview Per-user proactive delegation spend, run-count, and deduplication state stores
 * (`InMemoryProactiveDelegationStateStore` and fail-closed `DefaultWorkActivityDelegationStore`).
 *
 * Security & budget accounting invariants:
 * - Reads execute under `ownerUser` when provided (honoring `MJ: Work Activities` owner-only native DB RLS).
 * - Writes execute under `System` (honoring `MJWorkActivityEntityServer` client mutation restrictions).
 * - Fail-closed on missing `workSurfaceTypeId`, missing system user, failed `RunView`, failed upsert
 *   lookup, or row-cap truncation so daily spend/run caps and deduplication can never be bypassed silently.
 * - Pre-dispatch reservation + post-run reconciliation (`RecordDelegation` -> `ReconcileDelegation`)
 *   ensures mid-run exceptions never lose spend, while zero-cost pre-flight refusals release their slot.
 * - Same-day upserts never downgrade `AutoDispatch` to `ProposeToUser` and preserve exact `runCount`.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJWorkActivityEntity,
    WORK_ACTIVITY_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type {
    ProactiveDelegationUsageState,
    ProactiveOpportunityAction,
    ProactiveOpportunitySourceKind,
} from './proactive-delegation-policy';
import {
    FormatUtcDateKey,
    SanitizeObservedTextForHomeThread,
} from './work-surface-types';

/** Matches SQL column `WorkActivity.Summary nvarchar(2000)`. */
const MAX_STORED_SUMMARY_LEN = 2000;
/** Matches SQL column `WorkActivity.SubjectOrTitle nvarchar(500)`. */
const MAX_STORED_SUBJECT_LEN = 500;
/** Matches SQL column `WorkActivity.ExternalItemKey nvarchar(500)`. */
const MAX_STORED_EXTERNAL_KEY_LEN = 500;
/** Caps stored source title inside `WorkActivity.Summary` so JSON spend metadata is never truncated. */
const MAX_PROVENANCE_SOURCE_TITLE_LEN = 200;
/** Bounded query row cap for per-user delegation history; hitting this cap fails closed so spend is never under-counted. */
const PROACTIVE_USAGE_QUERY_LIMIT = 500;

const PROACTIVE_EXTERNAL_KEY_PREFIX = 'proactive-delegation:';

/** Provenance record persisted (summary/reference only — zero raw message bodies) after a delegation decision. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveDelegationRecord {
    ownerUserId: string;
    fingerprint: string;
    action: Exclude<ProactiveOpportunityAction, 'Skip'>;
    subAgentName: string;
    sourceTitle: string;
    sourceKind: ProactiveOpportunitySourceKind;
    sourceRecordId: string;
    sourceEntityId: string | null;
    agentRunId: string | null;
    conversationDetailId: string | null;
    actualCostUSD: number;
    occurredAt: Date;
    workSurfaceTypeId?: string | null;
    activityKind?: MJWorkActivityEntity['ActivityKind'];
}

/** Update applied to a pre-dispatch reservation once the delegated sub-agent finishes or is refused pre-flight. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ProactiveDelegationReconcileUpdate {
    /** The reserved amount originally written by the pre-dispatch reservation. */
    reservedCostUSD: number;
    /** The final reconciled cost in USD (ignored when `releaseReservation` is `true`). */
    actualCostUSD: number;
    agentRunId: string | null;
    conversationDetailId?: string | null;
    /** When `true` (zero-cost pre-flight refusal before `RunAgent` started), releases the reserved run slot and cost. */
    releaseReservation?: boolean;
}

/** Injectable store tracking per-user daily delegation spend, run counts, and deduplication fingerprints. */
export interface IProactiveDelegationStateStore {
    LoadUsageState(
        ownerUserId: string,
        now: Date,
        dedupWindowHours: number,
        ownerUser?: UserInfo
    ): Promise<ProactiveDelegationUsageState>;
    RecordDelegation(record: ProactiveDelegationRecord): Promise<string | null>;
    /** Reconciles a pre-dispatch reservation to actual run cost or releases it on zero-cost pre-flight refusal. */
    ReconcileDelegation?(
        recordId: string,
        update: ProactiveDelegationReconcileUpdate
    ): Promise<void>;
    /** Attaches the posted Home Thread `ConversationDetailID` after spend is already persisted. */
    UpdateConversationDetailId?(recordId: string, conversationDetailId: string): Promise<void>;
}

interface StoredProvenanceSummaryMetadata {
    action: 'AutoDispatch' | 'ProposeToUser';
    subAgentName: string;
    costUSD: number;
    runCount: number;
    agentRunId: string | null;
    /** Set when a zero-cost pre-flight refusal released a reservation with no remaining active proposals/runs. */
    released?: boolean;
}

/**
 * In-memory implementation of {@link IProactiveDelegationStateStore} suitable for deterministic
 * unit tests and single-process orchestration.
 */
export class InMemoryProactiveDelegationStateStore implements IProactiveDelegationStateStore {
    private readonly records: Array<
        ProactiveDelegationRecord & {
            recordId: string;
            runCount: number;
            released: boolean;
        }
    > = [];

    public GetRecords(): readonly ProactiveDelegationRecord[] {
        return this.records.filter((r) => !r.released);
    }

    public async LoadUsageState(
        ownerUserId: string,
        now: Date,
        dedupWindowHours: number,
        _ownerUser?: UserInfo
    ): Promise<ProactiveDelegationUsageState> {
        const todayKey = FormatUtcDateKey(now);
        const cutoffMs = now.getTime() - dedupWindowHours * 60 * 60 * 1000;
        let dailySpendUSD = 0;
        let dailyAutoRuns = 0;
        const seenFingerprints = new Set<string>();

        for (const rec of this.records) {
            if (rec.released || !UUIDsEqual(rec.ownerUserId, ownerUserId)) {
                continue;
            }
            if (rec.occurredAt.getTime() >= cutoffMs) {
                seenFingerprints.add(rec.fingerprint);
            }
            if (rec.action === 'AutoDispatch' && FormatUtcDateKey(rec.occurredAt) === todayKey) {
                dailySpendUSD += Math.max(0, rec.actualCostUSD);
                dailyAutoRuns += Math.max(0, rec.runCount);
            }
        }

        return {
            utcDateKey: todayKey,
            dailySpendUSD: Number(dailySpendUSD.toFixed(4)),
            dailyAutoRuns,
            seenFingerprints,
        };
    }

    public async RecordDelegation(record: ProactiveDelegationRecord): Promise<string | null> {
        const recordId = `proactive-rec-${this.records.length + 1}`;
        this.records.push({
            ...record,
            recordId,
            runCount: record.action === 'AutoDispatch' ? 1 : 0,
            released: false,
        });
        return recordId;
    }

    public async ReconcileDelegation(
        recordId: string,
        update: ProactiveDelegationReconcileUpdate
    ): Promise<void> {
        const match = this.records.find((r) => r.recordId === recordId);
        if (!match) {
            return;
        }
        if (update.releaseReservation) {
            match.actualCostUSD = 0;
            match.runCount = 0;
            match.released = true;
            return;
        }
        match.actualCostUSD = Number(Math.max(0, update.actualCostUSD).toFixed(4));
        match.agentRunId = update.agentRunId;
        if (update.conversationDetailId) {
            match.conversationDetailId = update.conversationDetailId;
        }
    }

    public async UpdateConversationDetailId(
        recordId: string,
        conversationDetailId: string
    ): Promise<void> {
        const match = this.records.find((r) => r.recordId === recordId);
        if (match) {
            match.conversationDetailId = conversationDetailId;
        }
    }
}

/**
 * Encodes spend & provenance metadata FIRST with a bounded source title suffix so
 * `MAX_STORED_SUMMARY_LEN` truncation can never corrupt the JSON spend payload.
 */
function encodeProvenanceSummary(
    meta: StoredProvenanceSummaryMetadata,
    sourceTitle: string
): string {
    const safeSource = SanitizeObservedTextForHomeThread(sourceTitle).slice(
        0,
        MAX_PROVENANCE_SOURCE_TITLE_LEN
    );
    const cleanMeta: StoredProvenanceSummaryMetadata = {
        action: meta.action,
        subAgentName: SanitizeObservedTextForHomeThread(meta.subAgentName).slice(0, 100),
        costUSD: Number(Math.max(0, meta.costUSD).toFixed(4)),
        runCount: Math.max(0, Math.floor(meta.runCount)),
        agentRunId: meta.agentRunId,
        ...(meta.released ? { released: true } : {}),
    };
    return `meta=${JSON.stringify(cleanMeta)} | [Proactive Delegation] ${cleanMeta.action} -> ${cleanMeta.subAgentName} (source: ${safeSource})`.slice(
        0,
        MAX_STORED_SUMMARY_LEN
    );
}

function parseProvenanceSummaryMetadata(
    summary: string | null | undefined
): StoredProvenanceSummaryMetadata | null {
    if (!summary || !summary.startsWith('meta=')) {
        return null;
    }
    const sepIdx = summary.indexOf(' | ');
    const jsonPart = (sepIdx === -1 ? summary.slice(5) : summary.slice(5, sepIdx)).trim();
    const parsed = SafeJSONParse<StoredProvenanceSummaryMetadata>(jsonPart);
    if (!parsed || typeof parsed !== 'object') {
        return null;
    }
    return parsed;
}

/** Builds a date-scoped external key so recurring questions after the dedup window never collide on unique key. */
function buildDateScopedExternalKey(utcDateKey: string, fingerprint: string): string {
    return `${PROACTIVE_EXTERNAL_KEY_PREFIX}${utcDateKey}:${fingerprint}`.slice(
        0,
        MAX_STORED_EXTERNAL_KEY_LEN
    );
}

/** Extracts the raw SHA-256 fingerprint from date-scoped `ExternalItemKey` values. */
function parseFingerprintFromExternalKey(externalKey: string): string | null {
    if (!externalKey.startsWith(PROACTIVE_EXTERNAL_KEY_PREFIX)) {
        return null;
    }
    const rest = externalKey.slice(PROACTIVE_EXTERNAL_KEY_PREFIX.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx === 10 && /^\d{4}-\d{2}-\d{2}$/.test(rest.slice(0, 10))) {
        return rest.slice(colonIdx + 1) || null;
    }
    return rest || null;
}

/**
 * Database-backed {@link IProactiveDelegationStateStore} persisting summary-only provenance and
 * spend references into `MJ: Work Activities` (never storing raw observed private message bodies).
 * Fails CLOSED if `workSurfaceTypeId` is missing, the system user is unavailable, the usage query
 * or upsert lookup fails, or query results hit {@link PROACTIVE_USAGE_QUERY_LIMIT}.
 */
export class DefaultWorkActivityDelegationStore implements IProactiveDelegationStateStore {
    private readonly provider?: IMetadataProvider;
    private readonly defaultWorkSurfaceTypeId?: string | null;

    public constructor(provider?: IMetadataProvider, defaultWorkSurfaceTypeId?: string | null) {
        this.provider = provider;
        this.defaultWorkSurfaceTypeId = defaultWorkSurfaceTypeId;
    }

    public async LoadUsageState(
        ownerUserId: string,
        now: Date,
        dedupWindowHours: number,
        ownerUser?: UserInfo
    ): Promise<ProactiveDelegationUsageState> {
        const readUser = ownerUser ?? (await this.resolveSystemUser());
        if (!readUser) {
            throw new Error(
                'DefaultWorkActivityDelegationStore.LoadUsageState: No ownerUser or System user available (fail-closed).'
            );
        }

        const todayKey = FormatUtcDateKey(now);
        const startOfUtcDayMs = Date.parse(`${todayKey}T00:00:00.000Z`);
        const dedupCutoffMs = now.getTime() - dedupWindowHours * 60 * 60 * 1000;
        // Query from the earlier of UTC day start and dedup cutoff so daily caps always see the full UTC day.
        const queryCutoffIso = new Date(Math.min(startOfUtcDayMs, dedupCutoffMs)).toISOString();

        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<Pick<MJWorkActivityEntity, 'ExternalItemKey' | 'Summary' | 'OccurredAt'>>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(ownerUserId)}' AND ExternalItemKey LIKE '${PROACTIVE_EXTERNAL_KEY_PREFIX}%' AND OccurredAt >= '${EscapeSQLString(queryCutoffIso)}'`,
                OrderBy: 'OccurredAt DESC',
                Fields: ['ExternalItemKey', 'Summary', 'OccurredAt'],
                MaxRows: PROACTIVE_USAGE_QUERY_LIMIT,
                ResultType: 'simple',
            },
            readUser
        );
        if (!res.Success) {
            throw new Error(
                `DefaultWorkActivityDelegationStore.LoadUsageState failed for user ${ownerUserId}: ${res.ErrorMessage ?? 'unknown RunView error'}`
            );
        }
        if (res.Results.length >= PROACTIVE_USAGE_QUERY_LIMIT) {
            throw new Error(
                `DefaultWorkActivityDelegationStore.LoadUsageState reached row cap (${PROACTIVE_USAGE_QUERY_LIMIT}) for user ${ownerUserId}; failing closed to protect daily spend caps.`
            );
        }

        const seen = new Set<string>();
        let dailySpend = 0;
        let dailyRuns = 0;

        for (const row of res.Results) {
            const key = row.ExternalItemKey ?? '';
            const fingerprint = parseFingerprintFromExternalKey(key);
            if (!fingerprint) {
                continue;
            }
            const meta = parseProvenanceSummaryMetadata(row.Summary);
            if (meta?.released) {
                continue;
            }
            const occurred =
                row.OccurredAt instanceof Date ? row.OccurredAt : new Date(String(row.OccurredAt));
            if (Number.isFinite(occurred.getTime()) && occurred.getTime() >= dedupCutoffMs) {
                seen.add(fingerprint);
            }
            if (meta?.action === 'AutoDispatch' && FormatUtcDateKey(occurred) === todayKey) {
                dailySpend += Math.max(0, Number(meta.costUSD) || 0);
                const rowRuns =
                    typeof meta.runCount === 'number' && Number.isFinite(meta.runCount)
                        ? Math.max(0, Math.floor(meta.runCount))
                        : 1;
                dailyRuns += rowRuns;
            }
        }

        return {
            utcDateKey: todayKey,
            dailySpendUSD: Number(dailySpend.toFixed(4)),
            dailyAutoRuns: dailyRuns,
            seenFingerprints: seen,
        };
    }

    public async RecordDelegation(record: ProactiveDelegationRecord): Promise<string> {
        const surfaceTypeId = (record.workSurfaceTypeId ?? this.defaultWorkSurfaceTypeId ?? '').trim();
        if (!surfaceTypeId) {
            throw new Error(
                'DefaultWorkActivityDelegationStore.RecordDelegation requires a workSurfaceTypeId to persist spend and deduplication state (fail-closed).'
            );
        }
        const systemUser = await this.resolveSystemUser();
        if (!systemUser) {
            throw new Error(
                'DefaultWorkActivityDelegationStore.RecordDelegation: System user unavailable (fail-closed).'
            );
        }
        const md =
            this.provider ??
            (systemUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
        const utcDateKey = FormatUtcDateKey(record.occurredAt);
        const externalKey = buildDateScopedExternalKey(utcDateKey, record.fingerprint);

        // Upsert on (OwnerUserID, WorkSurfaceTypeID, ExternalItemKey) so same-day updates never hit a unique-key error.
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const existingRes = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(record.ownerUserId)}' AND WorkSurfaceTypeID='${EscapeSQLString(surfaceTypeId)}' AND ExternalItemKey='${EscapeSQLString(externalKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!existingRes.Success) {
            throw new Error(
                `DefaultWorkActivityDelegationStore.RecordDelegation upsert lookup failed: ${existingRes.ErrorMessage ?? 'unknown RunView error'}`
            );
        }

        const incomingRuns = record.action === 'AutoDispatch' ? 1 : 0;
        const incomingCost = Math.max(0, Number(record.actualCostUSD) || 0);

        if (existingRes.Results.length > 0) {
            const existing = existingRes.Results[0];
            const prevMeta = parseProvenanceSummaryMetadata(existing.Summary);
            const prevActiveAuto = prevMeta && !prevMeta.released && prevMeta.action === 'AutoDispatch';
            // Never downgrade AutoDispatch -> ProposeToUser on same-day upsert, and accumulate runCount & spend.
            const mergedAction: 'AutoDispatch' | 'ProposeToUser' =
                prevActiveAuto || record.action === 'AutoDispatch' ? 'AutoDispatch' : 'ProposeToUser';
            const prevCost = prevActiveAuto ? Math.max(0, Number(prevMeta.costUSD) || 0) : 0;
            const prevRuns = prevActiveAuto
                ? typeof prevMeta.runCount === 'number'
                    ? Math.max(0, Math.floor(prevMeta.runCount))
                    : 1
                : 0;

            existing.Summary = encodeProvenanceSummary(
                {
                    action: mergedAction,
                    subAgentName: record.subAgentName,
                    costUSD: prevCost + incomingCost,
                    runCount: prevRuns + incomingRuns,
                    agentRunId: record.agentRunId ?? prevMeta?.agentRunId ?? null,
                    released: false,
                },
                record.sourceTitle
            );
            existing.OccurredAt = record.occurredAt;
            existing.SurfacedAt = record.occurredAt;
            if (record.conversationDetailId) {
                existing.ConversationDetailID = record.conversationDetailId;
            }
            const saved = await existing.Save();
            if (!saved) {
                throw new Error(
                    `Failed to update proactive delegation provenance in MJ: Work Activities: ${
                        existing.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
            return existing.ID;
        }

        const row = await md.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, systemUser);
        row.OwnerUserID = record.ownerUserId;
        row.WorkSurfaceTypeID = surfaceTypeId;
        row.ActivityKind = record.activityKind ?? 'Space Update';
        row.ExternalItemKey = externalKey;
        row.SubjectOrTitle = `Proactive ${record.action}: ${record.subAgentName}`.slice(
            0,
            MAX_STORED_SUBJECT_LEN
        );
        // Summary/reference provenance ONLY — never stores raw observed private message bodies.
        row.Summary = encodeProvenanceSummary(
            {
                action: record.action,
                subAgentName: record.subAgentName,
                costUSD: incomingCost,
                runCount: incomingRuns,
                agentRunId: record.agentRunId,
            },
            record.sourceTitle
        );
        row.OccurredAt = record.occurredAt;
        row.IsObservedContent = true;
        row.AttentionStatus = 'Surfaced';
        row.SurfacedAt = record.occurredAt;
        row.ConversationDetailID = record.conversationDetailId;
        if (record.sourceEntityId && record.sourceRecordId) {
            row.SourceEntityID = record.sourceEntityId;
            row.SourceRecordID = record.sourceRecordId;
        }
        const saved = await row.Save();
        if (!saved) {
            throw new Error(
                `Failed to persist proactive delegation provenance in MJ: Work Activities: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        return row.ID;
    }

    public async ReconcileDelegation(
        recordId: string,
        update: ProactiveDelegationReconcileUpdate
    ): Promise<void> {
        const systemUser = await this.resolveSystemUser();
        if (!systemUser) {
            throw new Error(
                'DefaultWorkActivityDelegationStore.ReconcileDelegation: System user unavailable.'
            );
        }
        const md =
            this.provider ??
            (systemUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
        const row = await md.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, systemUser);
        if (!(await row.Load(recordId))) {
            const msg = `DefaultWorkActivityDelegationStore.ReconcileDelegation: unable to load provenance row ${recordId}.`;
            LogError(msg);
            if (update.releaseReservation) {
                throw new Error(msg);
            }
            return;
        }
        const prevMeta = parseProvenanceSummaryMetadata(row.Summary);
        if (!prevMeta) {
            const msg = `DefaultWorkActivityDelegationStore.ReconcileDelegation: unable to parse meta JSON on provenance row ${recordId}.`;
            LogError(msg);
            if (update.releaseReservation) {
                throw new Error(msg);
            }
            return;
        }
        const reserved = Math.max(0, Number(update.reservedCostUSD) || 0);
        const currentCost = Math.max(0, Number(prevMeta.costUSD) || 0);
        const currentRuns =
            typeof prevMeta.runCount === 'number' ? Math.max(0, Math.floor(prevMeta.runCount)) : 1;

        const nextMeta: StoredProvenanceSummaryMetadata = update.releaseReservation
            ? {
                  ...prevMeta,
                  costUSD: Math.max(0, currentCost - reserved),
                  runCount: Math.max(0, currentRuns - 1),
                  released: Math.max(0, currentRuns - 1) === 0,
              }
            : {
                  ...prevMeta,
                  costUSD: Math.max(0, currentCost - reserved + Math.max(0, Number(update.actualCostUSD) || 0)),
                  agentRunId: update.agentRunId ?? prevMeta.agentRunId,
                  released: false,
              };

        // Preserve original source title extracted from existing summary rather than overwriting with SubjectOrTitle.
        const existingSourceMatch = row.Summary?.match(/\(source:\s*([^)]*)\)\s*$/);
        const preservedSourceTitle = existingSourceMatch?.[1]?.trim() || row.SubjectOrTitle || '';
        row.Summary = encodeProvenanceSummary(nextMeta, preservedSourceTitle);
        if (update.conversationDetailId) {
            row.ConversationDetailID = update.conversationDetailId;
        }
        const saved = await row.Save();
        if (!saved) {
            throw new Error(
                `Failed to reconcile proactive delegation provenance ${recordId}: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
    }

    public async UpdateConversationDetailId(
        recordId: string,
        conversationDetailId: string
    ): Promise<void> {
        const systemUser = await this.resolveSystemUser();
        if (!systemUser) {
            return;
        }
        const md =
            this.provider ??
            (systemUser.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider; // global-provider-ok: fallback when caller does not supply an explicit provider
        const row = await md.GetEntityObject<MJWorkActivityEntity>(WORK_ACTIVITY_ENTITY_NAME, systemUser);
        if (await row.Load(recordId)) {
            row.ConversationDetailID = conversationDetailId;
            await row.Save();
        }
    }

    private async resolveSystemUser(): Promise<UserInfo | null> {
        return (
            (this.provider ? await WellKnownUserSource.Instance.GetSystemUser(this.provider) : null) ??
            UserCache.Instance.GetSystemUser() ??
            null
        );
    }
}
