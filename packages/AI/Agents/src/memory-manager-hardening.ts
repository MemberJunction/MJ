/**
 * @fileoverview Extracted hardening helpers for {@link MemoryManagerAgent} (Slice 0.4):
 * - Process-wide async extraction write lock (`WithExtractionWriteLock`)
 * - Strict `(UserID, CompanyID, AgentID)` boundary matching & bucket grouping for
 *   consolidation clustering and contradiction pairing
 * - Real persisted run taint provenance (`AttachTaintProvenanceToRunData`,
 *   `ReadTaintProvenanceFromRunData`, `IsSourceRunTainted`, `HasTaintedConversationContent`,
 *   `DetermineExtractedNotePersistence`)
 * - Maintenance-performing run timestamp lookup (`GetLastMaintenanceRunTime`)
 * - Direct `ConversationDetail.UserRating` / `UserFeedback` reconciliation
 * - DB-backed `Pending` note expiration loading (`LoadExpiredPendingNotes`)
 */

import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { CleanAndParseJSON, EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { AgentTaintedSource } from '@memberjunction/ai-core-plus';
import {
    IsInjectableNoteStatus,
    MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { RetireAgentNoteAsync } from './canonical-note-protection';
import { ExcludeUntrustedMessagesForMemoryExtraction } from './turn-source-provenance';

/** Number of recent completed runs scanned when falling back from `maintenanceRan` JSON filtering. Bounds lookback query cost while covering >1 day of hourly extraction runs. */
export const RECENT_MAINTENANCE_LOOKBACK_RUNS = 25;

/** Maximum conversation IDs per `IN (...)` batch during `ConversationDetail.UserRating` reconciliation to stay safely under SQL Server/PostgreSQL parameter and IN-list limits. */
export const RATING_RECONCILIATION_BATCH_SIZE = 100;

/** Maximum expired `Pending` notes loaded per maintenance archival pass so one run cannot exhaust memory on a large backlog. */
export const EXPIRED_PENDING_NOTES_BATCH_LIMIT = 200;

/** Default TTL (days) applied to extracted notes held in `Pending` status (matching `MemoryWriteManager`'s 7-day safety net). */
export const EXTRACTED_PENDING_NOTE_TTL_DAYS = 7;

interface ReconcilableMessage {
    id: string;
    role: string;
    message: string;
    rating: number | null;
    ratingComment: string | null;
    externalId?: string | null;
    sourceTypeId?: string | null;
}

interface ReconcilableConversation {
    conversationId: string;
    messages: ReconcilableMessage[];
    hasPositiveRating: boolean;
    hasNegativeRating: boolean;
    isUnrated: boolean;
}

export interface SourceRunTaintSnapshot {
    FinalPayload?: string | null;
    Data?: string | null;
}

export interface PersistedRunTaintProvenance {
    IsRunTainted: boolean;
    TaintedSources: AgentTaintedSource[];
}

export interface ExtractedNotePersistenceDecision {
    Status: MJAIAgentNoteEntity['Status'];
    ExpiresAt: Date | null;
    ReasonComment: string | null;
}

type RunDataJsonValue =
    | string
    | number
    | boolean
    | null
    | undefined
    | AgentTaintedSource[]
    | RunDataJsonValue[]
    | { [key: string]: RunDataJsonValue };

interface RunDataWithSecurityEnvelope {
    SecurityEnvelope?: {
        IsRunTainted?: boolean;
        TaintedSources?: AgentTaintedSource[];
        [key: string]: RunDataJsonValue;
    };
    [key: string]: RunDataJsonValue;
}

/**
 * Merges real runtime taint provenance (`ctx.TaintedSources`) into `AIAgentRun.Data` JSON
 * under `SecurityEnvelope` while preserving all existing run-data keys (e.g. budget attribution
 * and progress diagnostics).
 */
export function AttachTaintProvenanceToRunData(
    existingDataJson: string | null | undefined,
    taintedSources: ReadonlyArray<AgentTaintedSource>
): string {
    const base: RunDataWithSecurityEnvelope = {};
    if (existingDataJson && existingDataJson.trim().length > 0) {
        const parsed = CleanAndParseJSON<RunDataWithSecurityEnvelope>(existingDataJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            Object.assign(base, parsed);
        } else {
            LogError('Memory Manager: Failed to parse existing AIAgentRun.Data JSON while attaching taint provenance; overwriting with SecurityEnvelope.');
        }
    }
    const existingEnvelope =
        base.SecurityEnvelope && typeof base.SecurityEnvelope === 'object' && !Array.isArray(base.SecurityEnvelope)
            ? base.SecurityEnvelope
            : {};
    base.SecurityEnvelope = {
        ...existingEnvelope,
        IsRunTainted: taintedSources.length > 0,
        TaintedSources: taintedSources.map(s => ({
            stepNumber: s.stepNumber,
            sourceName: s.sourceName,
            trustLevel: s.trustLevel,
        })),
    };
    return JSON.stringify(base);
}

/**
 * Reads persisted run taint provenance written by {@link AttachTaintProvenanceToRunData}
 * from `AIAgentRun.Data`.
 */
export function ReadTaintProvenanceFromRunData(dataJson: string | null | undefined): PersistedRunTaintProvenance {
    if (!dataJson || dataJson.trim().length === 0) {
        return { IsRunTainted: false, TaintedSources: [] };
    }
    const parsed = CleanAndParseJSON<RunDataWithSecurityEnvelope>(dataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { IsRunTainted: false, TaintedSources: [] };
    }
    const env = parsed.SecurityEnvelope;
    const sources = Array.isArray(env?.TaintedSources) ? env.TaintedSources : [];
    const isTainted = env?.IsRunTainted === true || sources.length > 0;
    return {
        IsRunTainted: isTainted,
        TaintedSources: sources,
    };
}

/** `RefuseReason` sentinel for a merge target outside the candidate note's scope. */
export const MERGE_SCOPE_MISMATCH = 'scope mismatch with candidate note';

/** Records on a protected merge target that the extraction model asked to merge it and protection prevented the revocation. */
export async function AnnotateProtectedMergeTarget(
    note: MJAIAgentNoteEntity,
    protectionLabel: string,
    sourceConversationId: string | undefined
): Promise<void> {
    note.Comments = `${note.Comments || ''} [Merge-target conflict: extraction LLM flagged this ${protectionLabel} note for merge from conversation ${sourceConversationId || 'unknown'} but protection prevents auto-revocation]`.trim();
    if (!(await note.Save())) {
        LogError(`Memory Manager: Failed to annotate ${protectionLabel} merge target ${note.ID}`);
    }
}

/**
 * Revokes or annotates merge-target notes while strictly enforcing {@link SameNoteScope}
 * and `Immutable`/`Protected` protection tiers.
 */
export async function RevokeSameScopeMergeTargets(params: {
    mergeWithExistingIds: readonly string[];
    candidateScope: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'>;
    sourceConversationId: string | undefined;
    revokedTargetIds: Set<string>;
    md: IMetadataProvider;
    contextUser: UserInfo;
}): Promise<{ Merged: number; Failed: number; RevokedIDs: string[] }> {
    let merged = 0;
    let failed = 0;
    const revokedIDs: string[] = [];
    for (const mergeTargetId of params.mergeWithExistingIds) {
        if (!IsValidUUID(mergeTargetId)) {
            LogError(`Memory Manager: Refused merge target with invalid UUID "${mergeTargetId}"`);
            continue;
        }
        const normalizedTarget = NormalizeUUID(mergeTargetId);
        if (params.revokedTargetIds.has(normalizedTarget)) continue;
        // Finding 72: the retire function loads the row and checks it with the adapter before revoking.
        const retirement = await RetireAgentNoteAsync({
            NoteID: mergeTargetId,
            Status: 'Revoked',
            Actor: 'Memory Manager merge revocation',
            RefuseReason: (loaded) => {
                if (!SameNoteScope(loaded, params.candidateScope, true)) return MERGE_SCOPE_MISMATCH;
                const tier = loaded.ProtectionTier || 'Standard';
                return tier === 'Immutable' || tier === 'Protected' ? tier : null;
            },
            Annotate: (loaded) => {
                loaded.Comments = `Superseded: contradiction detected, replaced by new note from conversation ${params.sourceConversationId || 'unknown'}`;
            },
            MetadataProvider: params.md,
            ContextUser: params.contextUser,
        });
        const loaded = retirement.Note;
        switch (retirement.Outcome) {
            case 'Retired':
                merged++;
                params.revokedTargetIds.add(normalizedTarget);
                revokedIDs.push(loaded ? loaded.ID : mergeTargetId);
                break;
            case 'SaveFailed':
            case 'CheckFailed':
                failed++;
                break;
            case 'Refused':
            case 'ApprovedCanonical':
                if (!loaded) break;
                // A note outside the candidate's scope is neither revoked nor annotated, canonical or not.
                if (retirement.Reason === MERGE_SCOPE_MISMATCH || !SameNoteScope(loaded, params.candidateScope, true)) {
                    LogError(`Memory Manager: Refused cross-scope merge revocation of note ${loaded.ID} (scope mismatch with candidate note)`);
                    break;
                }
                await AnnotateProtectedMergeTarget(loaded, retirement.Outcome === 'ApprovedCanonical' ? 'canonical' : retirement.Reason || 'Protected', params.sourceConversationId);
                break;
            default:
                break;
        }
    }
    return { Merged: merged, Failed: failed, RevokedIDs: revokedIDs };
}

let extractionWriteQueue: Promise<void> = Promise.resolve();

/**
 * Serializes concurrent extraction note writes inside the current Node process and
 * always releases the tail slot inside a `finally` block so failures never deadlock
 * subsequent runs.
 */
export async function WithExtractionWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = extractionWriteQueue;
    let release!: () => void;
    const next = new Promise<void>(resolve => {
        release = resolve;
    });
    extractionWriteQueue = previous.then(
        () => next,
        () => next
    );
    await previous;
    try {
        return await fn();
    } finally {
        release();
    }
}

/** Compares optional scope UUIDs strictly (`null`/`undefined`/empty matches only empty). */
export function SameOptionalUUID(a: string | null | undefined, b: string | null | undefined): boolean {
    const aEmpty = a == null || a === '';
    const bEmpty = b == null || b === '';
    if (aEmpty && bEmpty) return true;
    if (aEmpty !== bEmpty) return false;
    return UUIDsEqual(a, b);
}

function canonicalSecondaryScopes(raw: string | null | undefined): string {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed || trimmed === '{}') return '';
    try {
        const sort = (v: unknown): unknown =>
            Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
        const parsed: unknown = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? JSON.stringify(sort(parsed)) : `raw:${trimmed}`;
    } catch { return `raw:${trimmed}`; }
}

/** Enforces strict full note scope equality (`AgentID`, `UserID`, `CompanyID`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes`, Astra R15-H7). */
export function SameNoteScope(
    a: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'> & Partial<Pick<MJAIAgentNoteEntity, 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>>,
    b: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'> & Partial<Pick<MJAIAgentNoteEntity, 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>>,
    requireSameAgent: boolean
): boolean {
    return (!requireSameAgent || SameOptionalUUID(a.AgentID, b.AgentID)) && SameOptionalUUID(a.UserID, b.UserID) && SameOptionalUUID(a.CompanyID, b.CompanyID) && SameOptionalUUID(a.PrimaryScopeEntityID, b.PrimaryScopeEntityID) && (a.PrimaryScopeRecordID ?? '').trim() === (b.PrimaryScopeRecordID ?? '').trim() && canonicalSecondaryScopes(a.SecondaryScopes) === canonicalSecondaryScopes(b.SecondaryScopes);
}

/** Canonical bucket key for pre-grouping notes by exact scope dimensions before similarity queries. */
export function ScopeBucketKey(
    note: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'>,
    includeAgent: boolean
): string {
    const agentPart = includeAgent ? (note.AgentID ? NormalizeUUID(note.AgentID) : '') : '*';
    const userPart = note.UserID ? NormalizeUUID(note.UserID) : '';
    const companyPart = note.CompanyID ? NormalizeUUID(note.CompanyID) : '';
    return `${agentPart}|${userPart}|${companyPart}`;
}

/**
 * Detects whether a mined source `AIAgentRun` recorded untrusted external data taint in its
 * persisted `Data.SecurityEnvelope` (written by {@link AgentRunFinalizationHelper} via
 * {@link AttachTaintProvenanceToRunData}).
 */
export function IsSourceRunTainted(sourceRun: SourceRunTaintSnapshot | null | undefined): boolean {
    if (!sourceRun) return false;
    return ReadTaintProvenanceFromRunData(sourceRun.Data).IsRunTainted;
}

const TAINTED_CONTENT_MARKERS = [
    '<untrusted_content',
    'tainted run provenance:',
    'outputtrustlevel":"untrusted',
    'outputtrustlevel": "untrusted',
];

/**
 * Detects whether a mined conversation thread (`ConversationDetail.Role` in `'AI' | 'Error' | 'User'`)
 * contains explicit untrusted-content fence/provenance markers so extracted notes from that thread
 * are held in `Pending`.
 */
export function HasTaintedConversationContent(messages: ReadonlyArray<{ role: string; message: string }>): boolean {
    for (const msg of messages) {
        const lowerText = (msg.message || '').toLowerCase();
        if (TAINTED_CONTENT_MARKERS.some(marker => lowerText.includes(marker))) {
            return true;
        }
    }
    return false;
}

/** Canonical lowercase scope levels accepted for Memory Manager extractions. */
export type NormalizedExtractionScopeLevel = 'global' | 'company' | 'user' | 'agent';

/**
 * Normalizes a model-emitted `scopeLevel` string once at the boundary to one of the four known
 * values (`'global' | 'company' | 'user' | 'agent'`). Omitted (`undefined`/`null`) defaults to
 * `'user'`; any unrecognized or empty string returns `null` so the caller skips the extraction (#40).
 */
export function NormalizeExtractionScopeLevel(
    scopeLevel: string | null | undefined
): NormalizedExtractionScopeLevel | null {
    if (scopeLevel === undefined || scopeLevel === null) {
        return 'user';
    }
    if (typeof scopeLevel !== 'string') {
        return null;
    }
    const normalized = scopeLevel.trim().toLowerCase();
    if (
        normalized === 'global' ||
        normalized === 'company' ||
        normalized === 'user' ||
        normalized === 'agent'
    ) {
        return normalized;
    }
    return null;
}

/**
 * Validates that the authoritative resolved `(AgentID, UserID, CompanyID)` actually satisfies
 * the model-requested `scopeLevel` (#37, #40). Prevents a model from widening a note or example to
 * all-null global scope by requesting `company`, `agent`, or `user` when the authoritative origin
 * does not supply that scope dimension.
 */
export function HasRequiredAuthoritativeScope(
    scopeLevel: string | undefined,
    scope: { AgentID: string | null; UserID: string | null; CompanyID: string | null }
): boolean {
    const normalized = NormalizeExtractionScopeLevel(scopeLevel);
    if (normalized === 'user') {
        return scope.UserID != null;
    }
    if (normalized === 'company') {
        return scope.CompanyID != null;
    }
    if (normalized === 'agent') {
        return scope.AgentID != null;
    }
    if (normalized === 'global') {
        return true;
    }
    return false;
}

/**
 * Applies the §2.4 in-flight write rules to Memory Manager note extraction:
 * 1. Any note mined from a tainted run or tainted conversation lands in `Pending` with a 7-day TTL.
 * 2. Any global `Constraint` lands in `Pending` with a 7-day TTL.
 * 3. Any note whose resolved `(agentId, userId, companyId)` are all null lands in `Pending` with
 *    a 7-day TTL regardless of what `scopeLevel` label was emitted (#40) — the rule depends on the
 *    resolved scope, never on the label.
 * 4. Clean, scoped non-global-Constraint extractions proceed to `Active`.
 */
export function DetermineExtractedNotePersistence(args: {
    type: MJAIAgentNoteEntity['Type'];
    scopeLevel: string | undefined;
    agentId?: string | null;
    userId: string | null;
    companyId: string | null;
    isTainted: boolean;
    now?: Date;
}): ExtractedNotePersistenceDecision {
    const nowMs = (args.now ?? new Date()).getTime();
    const pendingExpiresAt = new Date(nowMs + EXTRACTED_PENDING_NOTE_TTL_DAYS * 24 * 60 * 60 * 1000);

    if (args.isTainted) {
        return {
            Status: 'Pending',
            ExpiresAt: pendingExpiresAt,
            ReasonComment: 'Tainted conversation/run provenance: held as Pending for review before injection.',
        };
    }

    const normalizedScopeLevel = NormalizeExtractionScopeLevel(args.scopeLevel);
    const isGlobalConstraint =
        args.type === 'Constraint' &&
        (normalizedScopeLevel === 'global' || (args.userId == null && args.companyId == null));
    if (isGlobalConstraint) {
        return {
            Status: 'Pending',
            ExpiresAt: pendingExpiresAt,
            ReasonComment: 'Global Constraint extracted by Memory Manager: held as Pending for human approval.',
        };
    }

    // Finding #40: hold any all-null resolved scope as Pending regardless of the scopeLevel label.
    const isAllNullScope =
        (args.agentId ?? null) == null &&
        args.userId == null &&
        args.companyId == null;
    if (isAllNullScope) {
        return {
            Status: 'Pending',
            ExpiresAt: pendingExpiresAt,
            ReasonComment: 'Unscoped note (all scope IDs null) extracted by Memory Manager: held as Pending for human approval.',
        };
    }

    // L13: Hold model-proposed non-user-scope global notes (and any note without a user owner)
    // as Pending for human approval rather than immediately activating them for all users.
    if (normalizedScopeLevel === 'global' || args.userId == null) {
        return {
            Status: 'Pending',
            ExpiresAt: pendingExpiresAt,
            ReasonComment: 'Non-user-scope note extracted by Memory Manager: held as Pending for human approval.',
        };
    }

    return {
        Status: 'Active',
        ExpiresAt: null,
        ReasonComment: null,
    };
}

/**
 * Returns the `StartedAt` timestamp of the most recent completed run of `agentId` that
 * actually executed maintenance phases (`maintenanceRan: true` in `FinalPayload` or a
 * completed `'Consolidate Related Notes'` step), preventing frequent extraction runs from
 * resetting the daily consolidation window.
 */
export async function GetLastMaintenanceRunTime(
    agentId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<Date | null> {
    if (!IsValidUUID(agentId)) {
        LogError(`Memory Manager: Refused GetLastMaintenanceRunTime with invalid agentId "${agentId}"`);
        return null;
    }
    try {
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const safeAgentId = EscapeSQLString(agentId);
        const flaggedResult = await rv.RunView<{ StartedAt: Date | string }>({
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: `AgentID='${safeAgentId}' AND Status='Completed' AND FinalPayload LIKE '%"maintenanceRan":true%'`,
            OrderBy: 'StartedAt DESC',
            MaxRows: 1,
            SkipTotalRowCount: true,
            Fields: ['StartedAt'],
            ResultType: 'simple'
        }, contextUser);

        if (flaggedResult.Success && flaggedResult.Results && flaggedResult.Results.length > 0) {
            const raw = flaggedResult.Results[0].StartedAt;
            return raw instanceof Date ? raw : new Date(raw);
        }

        const recentRuns = await rv.RunView<{ ID: string; StartedAt: Date | string; FinalPayload: string | null }>({
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: `AgentID='${safeAgentId}' AND Status='Completed'`,
            OrderBy: 'StartedAt DESC',
            MaxRows: RECENT_MAINTENANCE_LOOKBACK_RUNS,
            SkipTotalRowCount: true,
            Fields: ['ID', 'StartedAt', 'FinalPayload'],
            ResultType: 'simple'
        }, contextUser);

        if (!recentRuns.Success || !recentRuns.Results || recentRuns.Results.length === 0) {
            return null;
        }

        for (const run of recentRuns.Results) {
            if (run.FinalPayload) {
                const parsed = CleanAndParseJSON<{ maintenanceRan?: boolean }>(run.FinalPayload);
                if (parsed?.maintenanceRan === true) {
                    return run.StartedAt instanceof Date ? run.StartedAt : new Date(run.StartedAt);
                }
            }
        }

        const validRunIds = recentRuns.Results.map(r => r.ID).filter(id => IsValidUUID(id));
        if (validRunIds.length === 0) {
            return null;
        }
        const runIds = validRunIds.map(id => `'${EscapeSQLString(id)}'`).join(',');
        const stepsResult = await rv.RunView<{ AgentRunID: string; StartedAt: Date | string }>({
            EntityName: 'MJ: AI Agent Run Steps',
            ExtraFilter: `AgentRunID IN (${runIds}) AND StepName='Consolidate Related Notes' AND Status='Completed'`,
            OrderBy: 'StartedAt DESC',
            MaxRows: 1,
            SkipTotalRowCount: true,
            Fields: ['AgentRunID', 'StartedAt'],
            ResultType: 'simple'
        }, contextUser);

        if (stepsResult.Success && stepsResult.Results && stepsResult.Results.length > 0) {
            const matchingStep = stepsResult.Results[0];
            const matchingRun = recentRuns.Results.find(r => UUIDsEqual(r.ID, matchingStep.AgentRunID));
            const raw = matchingRun ? matchingRun.StartedAt : matchingStep.StartedAt;
            return raw instanceof Date ? raw : new Date(raw);
        }
    } catch (error) {
        LogError('Memory Manager: Failed to determine last maintenance run time:', error);
    }
    return null;
}

/**
 * Reconciles direct `ConversationDetail.UserRating` / `UserFeedback` fields into loaded
 * conversations and recomputes `hasPositiveRating`, `hasNegativeRating`, and `isUnrated`.
 */
export async function ReconcileConversationDetailRatings(
    conversations: ReconcilableConversation[],
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<void> {
    if (conversations.length === 0) return;
    await ExcludeUntrustedMessagesForMemoryExtraction(conversations, contextUser, provider);
    if (conversations.length === 0) return;
    const validConvIds = Array.from(
        new Set(conversations.map(c => c.conversationId).filter(id => IsValidUUID(id)))
    );
    if (validConvIds.length === 0) return;

    try {
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const ratingByDetailId = new Map<string, { UserRating: number; UserFeedback: string | null }>();

        for (let i = 0; i < validConvIds.length; i += RATING_RECONCILIATION_BATCH_SIZE) {
            const chunk = validConvIds.slice(i, i + RATING_RECONCILIATION_BATCH_SIZE);
            const inList = chunk.map(id => `'${EscapeSQLString(id)}'`).join(',');
            const res = await rv.RunView<{
                ID: string;
                ConversationID: string;
                UserRating: number | null;
                UserFeedback: string | null;
            }>({
                EntityName: 'MJ: Conversation Details',
                ExtraFilter: `ConversationID IN (${inList}) AND UserRating IS NOT NULL`,
                Fields: ['ID', 'ConversationID', 'UserRating', 'UserFeedback'],
                ResultType: 'simple',
                IgnoreMaxRows: true
            }, contextUser);

            if (res.Success && res.Results) {
                for (const row of res.Results) {
                    if (row.ID && row.UserRating != null) {
                        ratingByDetailId.set(NormalizeUUID(row.ID), {
                            UserRating: row.UserRating,
                            UserFeedback: row.UserFeedback ?? null
                        });
                    }
                }
            }
        }

        if (ratingByDetailId.size === 0) return;

        for (const conv of conversations) {
            let touched = false;
            for (const msg of conv.messages) {
                const fallback = msg.id ? ratingByDetailId.get(NormalizeUUID(msg.id)) : undefined;
                if (!fallback) continue;
                if (msg.rating == null) {
                    msg.rating = fallback.UserRating;
                    touched = true;
                }
                if (msg.ratingComment == null && fallback.UserFeedback != null) {
                    msg.ratingComment = fallback.UserFeedback;
                }
            }
            if (touched) {
                conv.hasPositiveRating = conv.hasPositiveRating || conv.messages.some(m => m.rating != null && m.rating >= 8);
                conv.hasNegativeRating = conv.hasNegativeRating || conv.messages.some(m => m.rating != null && m.rating <= 3);
                if (conv.messages.some(m => m.rating != null)) {
                    conv.isUnrated = false;
                }
            }
        }
    } catch (error) {
        LogError('Memory Manager: Failed to reconcile ConversationDetail.UserRating values:', error);
    }
}

/**
 * Finds semantically similar note clusters strictly isolated within `(AgentID, UserID, CompanyID)`
 * buckets and short-circuits singleton buckets before issuing similarity lookups.
 */
export async function FindScopedConsolidationClusters(
    activeNotes: MJAIAgentNoteEntity[],
    similarityThreshold: number,
    minClusterSize: number,
    maxClusterSize: number,
    splitOversizedCluster: (cluster: MJAIAgentNoteEntity[]) => MJAIAgentNoteEntity[][]
): Promise<MJAIAgentNoteEntity[][]> {
    const clusters: MJAIAgentNoteEntity[][] = [];
    const processedIds = new Set<string>();

    const eligibleNotes = activeNotes.filter(n => {
        const tier = n.ProtectionTier || 'Standard';
        return tier !== 'Immutable' && tier !== 'Protected';
    });

    const scopeBuckets = new Map<string, MJAIAgentNoteEntity[]>();
    for (const note of eligibleNotes) {
        const key = ScopeBucketKey(note, true);
        const bucket = scopeBuckets.get(key);
        if (bucket) {
            bucket.push(note);
        } else {
            scopeBuckets.set(key, [note]);
        }
    }

    for (const bucketNotes of scopeBuckets.values()) {
        if (bucketNotes.length < 2) continue;

        for (const note of bucketNotes) {
            if (processedIds.has(note.ID)) continue;

            const similarNotes = await AIEngine.Instance.FindSimilarAgentNotes(
                note.Note || '',
                note.AgentID || undefined,
                note.UserID || undefined,
                note.CompanyID || undefined,
                10,
                similarityThreshold
            );

            const cluster: MJAIAgentNoteEntity[] = [note];
            processedIds.add(note.ID);

            for (const similar of similarNotes) {
                if (!processedIds.has(similar.note.ID) && SameNoteScope(note, similar.note, true)) {
                    const similarTier = similar.note.ProtectionTier || 'Standard';
                    if (similarTier !== 'Immutable' && similarTier !== 'Protected') {
                        cluster.push(similar.note);
                        processedIds.add(similar.note.ID);
                    }
                }
            }

            const noteTier = note.ProtectionTier || 'Standard';
            const effectiveMinSize = noteTier === 'Ephemeral' ? 2 : minClusterSize;
            if (cluster.length >= effectiveMinSize) {
                if (cluster.length > maxClusterSize) {
                    clusters.push(...splitOversizedCluster(cluster));
                } else {
                    clusters.push(cluster);
                }
            }
        }
    }

    return clusters;
}

/**
 * Builds unique candidate pairs for contradiction analysis within strict `(UserID, CompanyID)`
 * buckets, short-circuiting singleton buckets before vector calls and honoring `maxPairsPerRun`.
 */
export async function BuildScopedContradictionCandidatePairs(
    consolidatedNoteIds: Set<string>,
    similarityThreshold: number,
    maxPairsPerRun: number
): Promise<[MJAIAgentNoteEntity, MJAIAgentNoteEntity][]> {
    const allNotes = AIEngine.Instance.AgentNotes.filter(n =>
        n.Status === 'Active' && n.IsAutoGenerated && (n.ProtectionTier || 'Standard') !== 'Immutable'
    );

    const scopeBuckets = new Map<string, MJAIAgentNoteEntity[]>();
    for (const note of allNotes) {
        const key = ScopeBucketKey(note, false);
        const bucket = scopeBuckets.get(key);
        if (bucket) {
            bucket.push(note);
        } else {
            scopeBuckets.set(key, [note]);
        }
    }

    const processedPairs = new Set<string>();
    const pairs: [MJAIAgentNoteEntity, MJAIAgentNoteEntity][] = [];

    for (const bucketNotes of scopeBuckets.values()) {
        if (pairs.length >= maxPairsPerRun) break;
        if (bucketNotes.length < 2) continue;

        for (const note of bucketNotes) {
            if (!note.Note || pairs.length >= maxPairsPerRun) break;

            const similarNotes = await AIEngine.Instance.FindSimilarAgentNotes(
                note.Note,
                note.AgentID || undefined,
                note.UserID || undefined,
                note.CompanyID || undefined,
                5,
                similarityThreshold
            );

            for (const similar of similarNotes) {
                if (UUIDsEqual(similar.note.ID, note.ID)) continue;
                if (!SameNoteScope(note, similar.note, false)) continue;
                const pairKey = [note.ID, similar.note.ID].sort().join('|');
                if (processedPairs.has(pairKey)) continue;
                processedPairs.add(pairKey);
                if (consolidatedNoteIds.has(note.ID) && consolidatedNoteIds.has(similar.note.ID)) continue;

                pairs.push([note, similar.note]);
                if (pairs.length >= maxPairsPerRun) break;
            }
        }
    }

    return pairs;
}

/**
 * Loads expired `Pending` notes directly from persistent storage (since `AIEngine.AgentNotes`
 * only caches `Active` and `Provisional` statuses).
 */
export async function LoadExpiredPendingNotes(
    nowISO: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<Array<{ ID: string; ExpiresAt: Date; ProtectionTier: string }>> {
    try {
        const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
        const safeNow = EscapeSQLString(nowISO);
        const nowMs = Date.parse(nowISO);
        const fallbackCutoffISO = EscapeSQLString(
            new Date((Number.isFinite(nowMs) ? nowMs : Date.now()) - EXTRACTED_PENDING_NOTE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
        );
        const result = await rv.RunView<{
            ID: string;
            ExpiresAt: Date | string | null;
            __mj_CreatedAt?: Date | string | null;
            ProtectionTier: string | null;
        }>({
            EntityName: 'MJ: AI Agent Notes',
            // Opus R5-M6: Exempt proposal-owned Pending notes (OriginProposalID IS NOT NULL) from the
            // 7-day Memory Manager stale cleanup so human steward approvals after a week never fail.
            ExtraFilter: `Status='Pending' AND OriginProposalID IS NULL AND ((ExpiresAt IS NOT NULL AND ExpiresAt < '${safeNow}') OR (ExpiresAt IS NULL AND __mj_CreatedAt < '${fallbackCutoffISO}'))`,
            OrderBy: 'ExpiresAt ASC',
            MaxRows: EXPIRED_PENDING_NOTES_BATCH_LIMIT,
            Fields: ['ID', 'ExpiresAt', '__mj_CreatedAt', 'ProtectionTier'],
            ResultType: 'simple'
        }, contextUser);

        if (!result.Success || !result.Results) {
            return [];
        }

        return result.Results.map(row => {
            const resolvedExpiry = row.ExpiresAt
                ? (row.ExpiresAt instanceof Date ? row.ExpiresAt : new Date(row.ExpiresAt))
                : new Date(
                      (row.__mj_CreatedAt ? new Date(row.__mj_CreatedAt).getTime() : Date.now()) +
                          EXTRACTED_PENDING_NOTE_TTL_DAYS * 24 * 60 * 60 * 1000
                  );
            return {
                ID: row.ID,
                ExpiresAt: resolvedExpiry,
                ProtectionTier: row.ProtectionTier || 'Standard'
            };
        });
    } catch (error) {
        LogError('Memory Manager: Failed to query expired Pending notes:', error);
        return [];
    }
}

export interface LoadedConversationOrigin {
    conversationId: string;
    userId: string | null;
    agentRunId: string | null;
    detailIds?: ReadonlySet<string>;
}

export interface AuthoritativeExtractionOrigin {
    ConversationId: string | null;
    ConversationDetailId: string | null;
    OwnerUserId: string | null;
    AgentRunId: string | null;
}

export interface AuthoritativeExtractionOptions {
    loadedConversations?: ReadonlyMap<string, LoadedConversationOrigin>;
    allowedRunIds?: ReadonlySet<string>;
    conversationOwners?: ReadonlyMap<string, string | null>;
    taintedConversationIds?: ReadonlySet<string>;
}

/**
 * Builds the authoritative server-loaded conversation, run, detail, and taint sets from the
 * extraction pass's loaded conversations, high-value runs, and instructive failed runs (#30/#31/#32).
 */
export function BuildAuthoritativeExtractionOptions(args: {
    conversations: ReadonlyArray<{
        conversationId: string;
        userId?: string | null;
        agentRunId?: string | null;
        messages: ReadonlyArray<{ id?: string; role: string; message: string }>;
    }>;
    agentRuns: ReadonlyArray<{ ID?: string | null }>;
    failedRuns: ReadonlyArray<{ ID: string; ConversationID?: string | null }>;
}): Required<Pick<AuthoritativeExtractionOptions, 'loadedConversations' | 'allowedRunIds' | 'taintedConversationIds'>> {
    const loadedConversations = new Map<string, LoadedConversationOrigin>();
    const allowedRunIds = new Set<string>();
    const taintedConversationIds = new Set<string>();

    for (const conv of args.conversations) {
        if (!IsValidUUID(conv.conversationId)) continue;
        const normalizedConvId = NormalizeUUID(conv.conversationId);
        const validRunId = conv.agentRunId && IsValidUUID(conv.agentRunId) ? conv.agentRunId : null;
        const detailIds = new Set<string>();
        for (const msg of conv.messages) {
            if (msg.id && IsValidUUID(msg.id)) {
                detailIds.add(NormalizeUUID(msg.id));
            }
        }
        loadedConversations.set(normalizedConvId, {
            conversationId: conv.conversationId,
            userId: conv.userId || null,
            agentRunId: validRunId,
            detailIds,
        });
        if (validRunId) {
            allowedRunIds.add(NormalizeUUID(validRunId));
        }
        if (HasTaintedConversationContent(conv.messages)) {
            taintedConversationIds.add(normalizedConvId);
        }
    }

    for (const run of args.agentRuns) {
        if (run.ID && IsValidUUID(run.ID)) {
            allowedRunIds.add(NormalizeUUID(run.ID));
        }
    }

    // Finding #31: include instructive failed runs so corrective notes keep their authoritative origin/scope.
    for (const failedRun of args.failedRuns) {
        if (failedRun.ID && IsValidUUID(failedRun.ID)) {
            allowedRunIds.add(NormalizeUUID(failedRun.ID));
        }
        if (failedRun.ConversationID && IsValidUUID(failedRun.ConversationID)) {
            const normConv = NormalizeUUID(failedRun.ConversationID);
            if (!loadedConversations.has(normConv)) {
                loadedConversations.set(normConv, {
                    conversationId: failedRun.ConversationID,
                    userId: null,
                    agentRunId: IsValidUUID(failedRun.ID) ? failedRun.ID : null,
                });
            }
        }
    }

    return { loadedConversations, allowedRunIds, taintedConversationIds };
}

/**
 * Resolves authoritative `(ConversationId, ConversationDetailId, OwnerUserId, AgentRunId)` strictly
 * from the conversations and agent runs loaded by the extraction pass, rejecting any model-emitted
 * ID outside the loaded sets or failing `IsValidUUID`. Fails closed when `options` is omitted (#30).
 */
export function ResolveAuthoritativeExtractionOrigin(
    extracted: { sourceConversationId?: string; sourceConversationDetailId?: string; sourceAgentRunId?: string },
    options?: AuthoritativeExtractionOptions
): AuthoritativeExtractionOrigin {
    if (!options) {
        return { ConversationId: null, ConversationDetailId: null, OwnerUserId: null, AgentRunId: null };
    }

    const rawConvId = extracted.sourceConversationId;
    const validConvId = rawConvId && IsValidUUID(rawConvId) ? rawConvId : null;
    const normalizedConvId = validConvId ? NormalizeUUID(validConvId) : null;
    const loadedConv = normalizedConvId ? options.loadedConversations?.get(normalizedConvId) : undefined;
    // Fail closed: never accept a model-emitted conversation ID unless it was loaded by this pass.
    const conversationId = loadedConv ? loadedConv.conversationId : null;
    const ownerUserId = loadedConv
        ? loadedConv.userId
        : (normalizedConvId && options.conversationOwners?.has(normalizedConvId)
            ? (options.conversationOwners.get(normalizedConvId) ?? null)
            : null);

    // Validate SourceConversationDetailID against the loaded conversation's message IDs when available.
    let conversationDetailId: string | null = null;
    const rawDetailId = extracted.sourceConversationDetailId;
    if (loadedConv && rawDetailId && IsValidUUID(rawDetailId)) {
        if (loadedConv.detailIds) {
            if (loadedConv.detailIds.has(NormalizeUUID(rawDetailId))) {
                conversationDetailId = rawDetailId;
            }
        } else {
            conversationDetailId = rawDetailId;
        }
    }

    let agentRunId: string | null = null;
    if (loadedConv?.agentRunId && IsValidUUID(loadedConv.agentRunId)) {
        agentRunId = loadedConv.agentRunId;
    } else if (extracted.sourceAgentRunId && IsValidUUID(extracted.sourceAgentRunId) && options.allowedRunIds) {
        const normRun = NormalizeUUID(extracted.sourceAgentRunId);
        const matchedAllowed =
            options.allowedRunIds.has(normRun) ||
            Array.from(options.allowedRunIds).some(id => UUIDsEqual(id, extracted.sourceAgentRunId));
        if (matchedAllowed) {
            agentRunId = extracted.sourceAgentRunId;
        }
    }

    return {
        ConversationId: conversationId,
        ConversationDetailId: conversationDetailId,
        OwnerUserId: ownerUserId,
        AgentRunId: agentRunId,
    };
}

/**
 * Checks whether an unmerged candidate note is an exact scope+content duplicate of a note
 * already cached in `AIEngine.Instance.AgentNotes`.
 */
export function HasCachedScopeContentDuplicate(
    normalizedContent: string,
    agentId: string | null,
    userId: string | null,
    companyId: string | null
): boolean {
    if (!normalizedContent) return false;
    return AIEngine.Instance.AgentNotes.some(existing =>
        (IsInjectableNoteStatus(existing.Status) || existing.Status === 'Pending') &&
        existing.Note != null &&
        existing.Note.trim().toLowerCase() === normalizedContent &&
        SameOptionalUUID(existing.AgentID, agentId) &&
        SameOptionalUUID(existing.UserID, userId) &&
        SameOptionalUUID(existing.CompanyID, companyId)
    );
}

/** Overwrites provenance fields strictly from loaded conversations and clears model-emitted scope IDs (Finding #13). */
export function EnrichNotesWithConversationContext<
    TNote extends { agentId?: string; companyId?: string; userId?: string; sourceConversationId?: string; sourceAgentRunId?: string },
    TThread extends { conversationId: string; userId?: string | null; agentRunId?: string | null }
>(notes: TNote[], conversationThreads: ReadonlyArray<TThread>): void {
    const conversationContext = new Map<string, { conversationId: string; userId: string | null; agentRunId: string | null }>();
    for (const thread of conversationThreads) {
        if (!IsValidUUID(thread.conversationId)) continue;
        conversationContext.set(NormalizeUUID(thread.conversationId), {
            conversationId: thread.conversationId,
            userId: thread.userId || null,
            agentRunId: thread.agentRunId || null,
        });
    }
    for (const note of notes) {
        note.agentId = undefined;
        note.companyId = undefined;
        const rawConvId = note.sourceConversationId;
        const ctx = rawConvId && IsValidUUID(rawConvId) ? conversationContext.get(NormalizeUUID(rawConvId)) : undefined;
        if (!ctx) {
            note.sourceConversationId = undefined;
            note.userId = undefined;
            note.sourceAgentRunId = undefined;
            continue;
        }
        note.sourceConversationId = ctx.conversationId;
        note.userId = ctx.userId ?? undefined;
        note.sourceAgentRunId = ctx.agentRunId ?? undefined;
    }
}
