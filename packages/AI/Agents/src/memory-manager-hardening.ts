/**
 * @fileoverview Extracted hardening helpers for {@link MemoryManagerAgent} (Slice 0.4):
 * - Process-wide async extraction write lock (`withExtractionWriteLock`)
 * - Strict `(UserID, CompanyID, AgentID)` boundary matching & bucket grouping for
 *   consolidation clustering and contradiction pairing
 * - Maintenance-performing run timestamp lookup (`GetLastMaintenanceRunTime`)
 * - Direct `ConversationDetail.UserRating` / `UserFeedback` reconciliation
 * - DB-backed `Pending` note expiration loading & idempotent `MJ: AI Agent Requests` routing
 */

import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { CleanAndParseJSON, EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    IsInjectableNoteStatus,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';

interface ReconcilableMessage {
    id: string;
    rating: number | null;
    ratingComment: string | null;
}

interface ReconcilableConversation {
    conversationId: string;
    messages: ReconcilableMessage[];
    hasPositiveRating: boolean;
    hasNegativeRating: boolean;
    isUnrated: boolean;
}

const VALID_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(id: string | undefined | null): boolean {
    return typeof id === 'string' && VALID_UUID_REGEX.test(id);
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

/** Enforces strict `(UserID, CompanyID)` equality (and `AgentID` when `requireSameAgent` is true). */
export function SameNoteScope(
    a: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'>,
    b: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'>,
    requireSameAgent: boolean
): boolean {
    if (requireSameAgent && !SameOptionalUUID(a.AgentID, b.AgentID)) {
        return false;
    }
    return SameOptionalUUID(a.UserID, b.UserID) && SameOptionalUUID(a.CompanyID, b.CompanyID);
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
 * Returns the `StartedAt` timestamp of the most recent completed run of `agentId` that
 * actually executed maintenance phases (`maintenanceRan: true` in `FinalPayload` or a
 * completed `'Consolidate Related Notes'` step), preventing frequent extraction runs from
 * resetting the daily consolidation window.
 */
export async function GetLastMaintenanceRunTime(agentId: string, contextUser: UserInfo): Promise<Date | null> {
    try {
        const rv = new RunView();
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
            MaxRows: 25,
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

        const runIds = recentRuns.Results.map(r => `'${EscapeSQLString(r.ID)}'`).join(',');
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
    contextUser: UserInfo
): Promise<void> {
    if (conversations.length === 0) return;
    const validConvIds = Array.from(
        new Set(conversations.map(c => c.conversationId).filter(id => isValidUuid(id)))
    );
    if (validConvIds.length === 0) return;

    try {
        const rv = new RunView();
        const ratingByDetailId = new Map<string, { UserRating: number; UserFeedback: string | null }>();
        const chunkSize = 100;

        for (let i = 0; i < validConvIds.length; i += chunkSize) {
            const chunk = validConvIds.slice(i, i + chunkSize);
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
    contextUser: UserInfo
): Promise<Array<{ ID: string; ExpiresAt: Date; ProtectionTier: string }>> {
    try {
        const rv = new RunView();
        const safeNow = EscapeSQLString(nowISO);
        const result = await rv.RunView<{
            ID: string;
            ExpiresAt: Date | string;
            ProtectionTier: string | null;
        }>({
            EntityName: 'MJ: AI Agent Notes',
            ExtraFilter: `Status='Pending' AND ExpiresAt IS NOT NULL AND ExpiresAt < '${safeNow}'`,
            OrderBy: 'ExpiresAt ASC',
            MaxRows: 200,
            Fields: ['ID', 'ExpiresAt', 'ProtectionTier'],
            ResultType: 'simple'
        }, contextUser);

        if (!result.Success || !result.Results) {
            return [];
        }

        return result.Results.map(row => ({
            ID: row.ID,
            ExpiresAt: row.ExpiresAt instanceof Date ? row.ExpiresAt : new Date(row.ExpiresAt),
            ProtectionTier: row.ProtectionTier || 'Standard'
        }));
    } catch (error) {
        LogError('Memory Manager: Failed to query expired Pending notes:', error);
        return [];
    }
}

/**
 * Expires past-deadline `Pending` notes and idempotently routes unrouted non-expired
 * `Pending` notes into `MJ: AI Agent Requests` without auto-promoting them to `Active`.
 */
export async function RoutePendingNotes(
    md: IMetadataProvider,
    contextUser: UserInfo,
    fallbackAgentId?: string
): Promise<{ routed: number; expired: number; skipped: number; failed: number }> {
    const counters = { routed: 0, expired: 0, skipped: 0, failed: 0 };
    try {
        const rv = new RunView();
        const pendingResult = await rv.RunView<MJAIAgentNoteEntity>({
            EntityName: 'MJ: AI Agent Notes',
            ExtraFilter: `Status='Pending'`,
            OrderBy: '__mj_CreatedAt ASC',
            MaxRows: 200,
            ResultType: 'entity_object'
        }, contextUser);

        if (!pendingResult.Success || !pendingResult.Results || pendingResult.Results.length === 0) {
            return counters;
        }

        const nowMs = Date.now();
        const approvalTypeId = await AIEngine.Instance.ResolveAgentRequestTypeID('Approval', contextUser, md);

        for (const note of pendingResult.Results) {
            const isExpired = note.ExpiresAt != null && new Date(note.ExpiresAt).getTime() < nowMs;
            if (isExpired) {
                if ((note.ProtectionTier || 'Standard') === 'Immutable') {
                    counters.skipped++;
                    continue;
                }
                note.Status = 'Archived';
                note.Comments = `${note.Comments || ''} [Archived by Memory Manager: expired while Pending on ${note.ExpiresAt instanceof Date ? note.ExpiresAt.toISOString() : String(note.ExpiresAt)}]`.trim();
                if (await note.Save()) {
                    counters.expired++;
                } else {
                    counters.failed++;
                }
                continue;
            }

            if (note.Comments?.includes('[Review requested:')) {
                counters.skipped++;
                continue;
            }

            const targetAgentId = note.AgentID || fallbackAgentId || null;
            if (!targetAgentId) {
                counters.skipped++;
                continue;
            }

            const request = await md.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', contextUser);
            request.AgentID = targetAgentId;
            request.RequestedAt = new Date();
            request.RequestForUserID = note.UserID ?? null;
            request.Status = 'Requested';
            request.Priority = 50;
            if (approvalTypeId) {
                request.RequestTypeID = approvalTypeId;
            }
            const excerpt = (note.Note || '').slice(0, 200);
            request.Request = `Review Pending AI Agent Note (${note.Type || 'Note'}, ID ${note.ID}): ${excerpt}`;
            request.Comments = `[PendingNoteReview:${note.ID}]${note.Comments ? ` ${note.Comments}` : ''}`;

            if (await request.Save()) {
                note.Comments = `${note.Comments || ''} [Review requested: ${request.ID}]`.trim();
                if (await note.Save()) {
                    counters.routed++;
                } else {
                    counters.failed++;
                    LogError(`Memory Manager: Failed to annotate Pending note ${note.ID} after routing request ${request.ID}: ${note.LatestResult?.CompleteMessage || 'unknown error'}`);
                }
            } else {
                counters.failed++;
                LogError(`Memory Manager: Failed to save MJ: AI Agent Request for Pending note ${note.ID}: ${request.LatestResult?.CompleteMessage || 'unknown error'}`);
            }
        }
    } catch (error) {
        LogError('Memory Manager: Failed while routing Pending notes:', error);
    }
    return counters;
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
        IsInjectableNoteStatus(existing.Status) &&
        existing.Note != null &&
        existing.Note.trim().toLowerCase() === normalizedContent &&
        SameOptionalUUID(existing.AgentID, agentId) &&
        SameOptionalUUID(existing.UserID, userId) &&
        SameOptionalUUID(existing.CompanyID, companyId)
    );
}
