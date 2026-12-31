/**
 * @fileoverview Atomic transactional note-merge & cooperative cancellation helpers for
 * {@link MemoryManagerAgent} (Astra R12-H12; Opus R12-H4).
 *
 * Ensures that:
 * 1. Cooperative cancellation (`AbortSignal`) is checked BEFORE any retirement or save and
 *    propagated cleanly out of the per-note `catch` block so the loop stops immediately.
 * 2. When the metadata provider supports SQL entity transactions (`SupportsEntityTransactions` +
 *    `BeginEntityTransaction`), merge-target revocations, replacement note creation, and
 *    `Supersedes` lineage persistence execute atomically in a single transaction (rolling back
 *    every revocation on failure or mid-flight cancellation).
 * 3. On non-transactional providers (e.g., in-memory test harnesses), if cancellation arrives or
 *    the replacement fails to save after retiring originals, any retired originals are compensated
 *    back to their pre-merge `Status`/`Comments` and zero partial merges are counted.
 *
 * @module @memberjunction/ai-agents
 */

import {
    CompositeKey,
    LogError,
    RunInEntityTransaction,
    RunView,
    type EntityTransactionScope,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    IsInjectableNoteStatus,
    type MJAIAgentExampleEntity,
    type MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { RetireAgentNoteAsync } from './canonical-note-protection';
import {
    AnnotateProtectedMergeTarget,
    MERGE_SCOPE_MISMATCH,
    SameNoteScope,
    SameOptionalUUID,
} from './memory-manager-hardening';
import { PersistNoteSources } from './memory-note-sources';

/** Canonical allowed values for `MJAIAgentNoteEntity['Type']` & `MJAIAgentExampleEntity['Type']` (Opus R16-M3). */
export const VALID_EXTRACTED_MEMORY_TYPES: ReadonlyArray<MJAIAgentNoteEntity['Type']> = [
    'Constraint',
    'Context',
    'Example',
    'Issue',
    'Preference',
];

/** Canonical allowed values for `MJAIAgentNoteEntity['ProtectionTier']` (Opus R16-M3). */
export const VALID_EXTRACTED_PROTECTION_TIERS: ReadonlyArray<MJAIAgentNoteEntity['ProtectionTier']> = [
    'Ephemeral',
    'Immutable',
    'Protected',
    'Standard',
];

/** Maximum consecutive failed extraction cycles before advancing the Memory Manager checkpoint (Opus R16-M3). */
export const MAX_CONSECUTIVE_EXTRACTION_CHECKPOINT_RETRIES = 3;

/** Validates LLM-emitted note/example `Type` before entity assignment (Opus R16-M3). */
export function IsValidExtractedMemoryType(value: unknown): value is MJAIAgentNoteEntity['Type'] {
    return typeof value === 'string' && (VALID_EXTRACTED_MEMORY_TYPES as readonly string[]).includes(value);
}

/** Normalizes LLM-emitted `protectionTierHint` to a valid `ProtectionTier` value, falling back to `'Standard'` (Opus R16-M3). */
export function NormalizeExtractedProtectionTier(value: unknown): MJAIAgentNoteEntity['ProtectionTier'] {
    if (typeof value === 'string' && (VALID_EXTRACTED_PROTECTION_TIERS as readonly string[]).includes(value)) {
        return value as MJAIAgentNoteEntity['ProtectionTier'];
    }
    return 'Standard';
}

export interface PendingNoteDuplicateCache {
    Loaded: boolean;
    Keys: Set<string>;
}

/**
 * Checks exact `(AgentID, UserID, CompanyID, normalizedContent)` duplicates across BOTH cached
 * `AIEngine.Instance.AgentNotes` (Active, Provisional, Pending) AND persisted `Status = 'Pending'`
 * rows in `MJ: AI Agent Notes` so checkpoint retries never duplicate Pending notes (Opus R16-M3).
 */
export async function HasPersistedScopeContentDuplicate(params: {
    readonly NormalizedContent: string;
    readonly AgentID: string | null;
    readonly UserID: string | null;
    readonly CompanyID: string | null;
    readonly MetadataProvider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly PendingCache: PendingNoteDuplicateCache;
}): Promise<boolean> {
    if (!params.NormalizedContent) {
        return false;
    }
    const inEngine = (AIEngine.Instance.AgentNotes ?? []).some(
        (existing) =>
            (IsInjectableNoteStatus(existing.Status) || existing.Status === 'Pending') &&
            existing.Note != null &&
            existing.Note.trim().toLowerCase() === params.NormalizedContent &&
            SameOptionalUUID(existing.AgentID, params.AgentID) &&
            SameOptionalUUID(existing.UserID, params.UserID) &&
            SameOptionalUUID(existing.CompanyID, params.CompanyID),
    );
    if (inEngine) {
        return true;
    }
    if (!params.PendingCache.Loaded) {
        params.PendingCache.Loaded = true;
        try {
            const rv = RunView.FromMetadataProvider(params.MetadataProvider);
            const res = await rv.RunView<Pick<MJAIAgentNoteEntity, 'Note' | 'AgentID' | 'UserID' | 'CompanyID'>>(
                {
                    EntityName: 'MJ: AI Agent Notes',
                    Fields: ['Note', 'AgentID', 'UserID', 'CompanyID'],
                    ExtraFilter: `[Status] = 'Pending'`,
                    MaxRows: 2000,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                params.ContextUser,
            );
            if (res.Success && Array.isArray(res.Results)) {
                for (const row of res.Results) {
                    const normNote = (row.Note ?? '').trim().toLowerCase();
                    if (!normNote) continue;
                    const key = `${row.AgentID ? NormalizeUUID(row.AgentID) : ''}|${row.UserID ? NormalizeUUID(row.UserID) : ''}|${row.CompanyID ? NormalizeUUID(row.CompanyID) : ''}|${normNote}`;
                    params.PendingCache.Keys.add(key);
                }
            }
        } catch {
            // Best-effort pending duplicate lookup; AIEngine cache + batch set still protect normal runs.
        }
    }
    const candidateKey = `${params.AgentID ? NormalizeUUID(params.AgentID) : ''}|${params.UserID ? NormalizeUUID(params.UserID) : ''}|${params.CompanyID ? NormalizeUUID(params.CompanyID) : ''}|${params.NormalizedContent}`;
    return params.PendingCache.Keys.has(candidateKey);
}

/**
 * Counts consecutive failed `MJ: AI Agent Runs` for the Memory Manager since `lastCompletedRunTime`
 * so transient persistence failures hold the checkpoint up to {@link MAX_CONSECUTIVE_EXTRACTION_CHECKPOINT_RETRIES}
 * attempts without permanently wedging the 15-minute schedule (Opus R16-M3).
 */
export async function CountConsecutiveFailedMemoryManagerRunsSince(
    agentId: string,
    lastCompletedRunTime: Date | null,
    metadataProvider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<number> {
    try {
        const rv = RunView.FromMetadataProvider(metadataProvider);
        const sinceClause = lastCompletedRunTime
            ? ` AND [StartedAt] > '${EscapeSQLString(lastCompletedRunTime.toISOString())}'`
            : '';
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Agent Runs',
                Fields: ['ID'],
                ExtraFilter: `[AgentID] = '${EscapeSQLString(agentId)}' AND [Status] = 'Failed'${sinceClause}`,
                OrderBy: '[StartedAt] DESC',
                MaxRows: MAX_CONSECUTIVE_EXTRACTION_CHECKPOINT_RETRIES,
                SkipTotalRowCount: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        return res.Success && Array.isArray(res.Results) ? res.Results.length : 0;
    } catch {
        return 0;
    }
}

/** Typed cancellation error re-thrown out of per-note / per-example loops so abort halts immediately. */
export class MemoryManagerCancelledError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'MemoryManagerCancelledError';
    }
}

/** Thrown when compensating rollback on a non-transactional provider fails to restore persisted records (Astra R13-H7). */
export class MemoryManagerCompensationError extends Error {
    public readonly FailedRecordIDs: ReadonlyArray<string>;
    public constructor(message: string, failedRecordIDs: ReadonlyArray<string>) {
        super(message);
        this.name = 'MemoryManagerCompensationError';
        this.FailedRecordIDs = failedRecordIDs;
    }
}

/** Throws {@link MemoryManagerCancelledError} if `signal` is already aborted. */
export function AssertMemoryManagerNotCancelled(signal: AbortSignal | undefined, context: string): void {
    if (signal?.aborted) {
        throw new MemoryManagerCancelledError(`Memory Manager execution cancelled by AbortSignal (${context}).`);
    }
}

interface RetiredOriginalSnapshot {
    readonly Note: MJAIAgentNoteEntity;
    readonly NormalizedID: string;
    readonly PreviousStatus: MJAIAgentNoteEntity['Status'];
    readonly PreviousComments: string | null;
}

const PROPOSAL_OWNED_UNSETTLED = 'proposal-owned-unsettled';

interface TransactionalEntityProvider {
    readonly SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
}

function getTransactionalEntityProvider(
    provider: IMetadataProvider,
): (TransactionalEntityProvider & { BeginEntityTransaction: () => Promise<EntityTransactionScope> }) | null {
    const candidate = provider as IMetadataProvider & TransactionalEntityProvider;
    if (candidate.SupportsEntityTransactions && typeof candidate.BeginEntityTransaction === 'function') {
        return candidate as TransactionalEntityProvider & { BeginEntityTransaction: () => Promise<EntityTransactionScope> };
    }
    return null;
}

async function compensateSavedExampleOnNonTxProvider(
    example: MJAIAgentExampleEntity,
): Promise<boolean> {
    try {
        if (typeof example.Delete === 'function') {
            const deleted = await example.Delete();
            if (deleted) {
                return true;
            }
        }
        example.Status = 'Archived';
        const archived = await example.Save();
        if (!archived) {
            LogError(`Memory Manager: compensation delete/archive failed for example '${example.ID}': ${example.LatestResult?.CompleteMessage ?? 'Save returned false'}`);
            return false;
        }
        return true;
    } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        LogError(`Memory Manager: compensation exception for example '${example.ID}': ${detail}`);
        return false;
    }
}

async function compensateSavedNoteOnNonTxProvider(
    note: MJAIAgentNoteEntity,
    md: IMetadataProvider,
    contextUser: UserInfo,
): Promise<boolean> {
    try {
        if (typeof note.Delete === 'function') {
            const deleted = await note.Delete();
            if (deleted) {
                return true;
            }
        }
        // Route fallback note retirement strictly through RetireAgentNoteAsync (finding 72).
        const retired = await RetireAgentNoteAsync({
            NoteID: note.ID,
            Status: 'Archived',
            Actor: 'MemoryManagerAgent:compensation',
            MetadataProvider: md,
            ContextUser: contextUser,
        });
        if (retired.Outcome !== 'Retired') {
            LogError(`Memory Manager: compensation delete/retire failed for replacement note '${note.ID}': outcome=${retired.Outcome}`);
            return false;
        }
        return true;
    } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        LogError(`Memory Manager: compensation exception for replacement note '${note.ID}': ${detail}`);
        return false;
    }
}

/**
 * Persists a single extracted `MJAIAgentExampleEntity` with post-save cooperative cancellation
 * enforcement: inside an entity transaction when supported (abort before commit rolls back cleanly),
 * or with verified delete/archive compensation on non-transactional providers (Astra R13-H7).
 */
export async function PersistExtractedExampleWithCancellation(params: {
    readonly Example: MJAIAgentExampleEntity;
    readonly MetadataProvider: IMetadataProvider;
    readonly CancellationToken?: AbortSignal;
}): Promise<boolean> {
    AssertMemoryManagerNotCancelled(params.CancellationToken, 'before saving example');
    const txProvider = getTransactionalEntityProvider(params.MetadataProvider);
    if (txProvider) {
        return RunInEntityTransaction(txProvider, async () => {
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'before saving example in tx');
            const saved = await params.Example.Save();
            if (!saved) {
                return false;
            }
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'after saving example before commit');
            return true;
        });
    }
    const saved = await params.Example.Save();
    if (!saved) {
        return false;
    }
    if (params.CancellationToken?.aborted) {
        const compensated = await compensateSavedExampleOnNonTxProvider(params.Example);
        if (!compensated) {
            throw new MemoryManagerCompensationError(
                `Memory Manager: cancelled after saving example '${params.Example.ID}', and compensating rollback failed.`,
                [params.Example.ID],
            );
        }
        AssertMemoryManagerNotCancelled(params.CancellationToken, 'after saving example');
    }
    return true;
}

/** Resolves the effective primary/secondary record scope for an extracted note or example (Astra R15-H7). */
export function ResolveExtractedRecordScope(
    scopeLevel: 'global' | 'company' | 'user' | 'agent',
    sourceRun?: {
        readonly PrimaryScopeEntityID?: string | null;
        readonly PrimaryScopeRecordID?: string | null;
        readonly SecondaryScopes?: string | null;
    } | null,
): {
    readonly PrimaryScopeEntityID: string | null;
    readonly PrimaryScopeRecordID: string | null;
    readonly SecondaryScopes: string | null;
} {
    if (scopeLevel === 'global') {
        return { PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
    }
    if (scopeLevel === 'company' && sourceRun?.PrimaryScopeEntityID) {
        return {
            PrimaryScopeEntityID: sourceRun.PrimaryScopeEntityID,
            PrimaryScopeRecordID: sourceRun.PrimaryScopeRecordID ?? null,
            SecondaryScopes: null,
        };
    }
    if (sourceRun) {
        return {
            PrimaryScopeEntityID: sourceRun.PrimaryScopeEntityID ?? null,
            PrimaryScopeRecordID: sourceRun.PrimaryScopeRecordID ?? null,
            SecondaryScopes: sourceRun.SecondaryScopes ?? null,
        };
    }
    return { PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null };
}

/** Sentinel error signaling that retiring a merge target failed before the new note was saved (Opus R15-M9). */
class MergeTargetRetirementFailedError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'MergeTargetRetirementFailedError';
    }
}

/**
 * Atomically retires same-scope Active merge targets (ONLY when `!IsTainted` AND the replacement's
 * resolved status is `'Active'`), saves the replacement `Note`, and persists `Supersedes` lineage
 * rows inside a single entity transaction when supported (or compensates on non-transactional
 * providers, Astra R12-H12 / R13-H7 / R15-H7 / R15-H8 / R15-M11; Opus R12-H4 / R15-M9).
 */
export async function PersistExtractedNoteWithAtomicMerge(params: {
    readonly CreateNoteEntity: () => Promise<MJAIAgentNoteEntity>;
    readonly IsTainted: boolean;
    /** Resolved persistence status of the replacement note; only `'Active'` replacements may immediately revoke originals (Astra R15-H8). */
    readonly ResolvedStatus?: MJAIAgentNoteEntity['Status'];
    readonly MergeWithExistingIds?: ReadonlyArray<string>;
    readonly CandidateScope: Pick<MJAIAgentNoteEntity, 'AgentID' | 'UserID' | 'CompanyID'> &
        Partial<Pick<MJAIAgentNoteEntity, 'PrimaryScopeEntityID' | 'PrimaryScopeRecordID' | 'SecondaryScopes'>>;
    readonly SourceConversationId?: string;
    readonly RevokedTargetIds: Set<string>;
    readonly MetadataProvider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly CancellationToken?: AbortSignal;
}): Promise<{ readonly Created: boolean; readonly Merged: number; readonly Failed: number }> {
    AssertMemoryManagerNotCancelled(params.CancellationToken, 'before note merge/save');

    const md = params.MetadataProvider;
    const txProvider = getTransactionalEntityProvider(md);
    const supportsTx = txProvider !== null;

    // Astra R15-H8: Never revoke existing Active originals immediately when the replacement is Pending
    // (e.g. clean global Constraint or unscoped extraction); defer supersession until approval.
    const canRetireImmediately = !params.IsTainted && (params.ResolvedStatus ?? 'Active') === 'Active';
    const mergeIds = canRetireImmediately && params.MergeWithExistingIds?.length ? params.MergeWithExistingIds : [];

    const executeMergeAndSave = async (): Promise<{
        readonly Created: boolean;
        readonly Merged: number;
        readonly Failed: number;
        readonly CommittedRevokedNormalizedIds: string[];
    }> => {
        const retiredSnapshots: RetiredOriginalSnapshot[] = [];
        const localRevokedIds = new Set<string>(params.RevokedTargetIds);
        let savedReplacementNote: MJAIAgentNoteEntity | null = null;
        let mergeFailed = 0;

        const rollbackNonTransactionalWrites = async (triggerReason: string): Promise<void> => {
            if (supportsTx) {
                return;
            }
            const failedCompIds: string[] = [];
            if (savedReplacementNote) {
                const ok = await compensateSavedNoteOnNonTxProvider(savedReplacementNote, md, params.ContextUser);
                if (!ok) {
                    failedCompIds.push(savedReplacementNote.ID);
                }
                savedReplacementNote = null;
            }
            for (const snap of retiredSnapshots) {
                try {
                    snap.Note.Status = snap.PreviousStatus;
                    snap.Note.Comments = snap.PreviousComments;
                    const restored = await snap.Note.Save();
                    if (!restored) {
                        failedCompIds.push(snap.Note.ID);
                        LogError(
                            `Memory Manager: compensation restore returned false for note '${snap.Note.ID}': ${snap.Note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                } catch (restoreErr: unknown) {
                    failedCompIds.push(snap.Note.ID);
                    const detail = restoreErr instanceof Error ? restoreErr.message : String(restoreErr);
                    LogError(`Memory Manager: compensation restore failed for note '${snap.Note.ID}': ${detail}`);
                }
            }
            if (failedCompIds.length > 0) {
                throw new MemoryManagerCompensationError(
                    `Memory Manager: compensation rollback failed after ${triggerReason}; record(s) [${failedCompIds.join(', ')}] may remain partially mutated.`,
                    failedCompIds,
                );
            }
        };

        try {
            for (const mergeTargetId of mergeIds) {
                AssertMemoryManagerNotCancelled(params.CancellationToken, 'before retiring merge target');
                if (!IsValidUUID(mergeTargetId)) {
                    LogError(`Memory Manager: Refused merge target with invalid UUID "${mergeTargetId}"`);
                    continue;
                }
                const normalizedTarget = NormalizeUUID(mergeTargetId);
                if (localRevokedIds.has(normalizedTarget)) {
                    continue;
                }
                let prevStatus: MJAIAgentNoteEntity['Status'] = 'Active';
                let prevComments: string | null = null;
                const retirement = await RetireAgentNoteAsync({
                    NoteID: mergeTargetId,
                    Status: 'Revoked',
                    Actor: 'Memory Manager merge revocation',
                    RefuseReason: (loaded) => {
                        prevStatus = loaded.Status;
                        prevComments = loaded.Comments ?? null;
                        // Astra R14-H7: Never retire or mutate an unsettled proposal-owned note
                        // (Pending or Provisional with OriginProposalID) outside steward settlement.
                        if (
                            (loaded.Status === 'Pending' || loaded.Status === 'Provisional') &&
                            Boolean(loaded.OriginProposalID?.trim())
                        ) {
                            return PROPOSAL_OWNED_UNSETTLED;
                        }
                        // Astra R15-M11: Require an authoritative Active target on reload so two concurrent
                        // merges never retire the same already-Revoked/Archived target twice.
                        if (loaded.Status !== 'Active') {
                            return `TARGET_NOT_ACTIVE:${loaded.Status ?? 'unknown'}`;
                        }
                        if (!SameNoteScope(loaded, params.CandidateScope, true)) return MERGE_SCOPE_MISMATCH;
                        const tier = loaded.ProtectionTier || 'Standard';
                        return tier === 'Immutable' || tier === 'Protected' ? tier : null;
                    },
                    Annotate: (loaded) => {
                        loaded.Comments = `Superseded: contradiction detected, replaced by new note from conversation ${params.SourceConversationId || 'unknown'}`;
                    },
                    MetadataProvider: md,
                    ContextUser: params.ContextUser,
                });
                const loaded = retirement.Note;
                switch (retirement.Outcome) {
                    case 'Retired':
                        localRevokedIds.add(normalizedTarget);
                        if (loaded) {
                            retiredSnapshots.push({
                                Note: loaded,
                                NormalizedID: normalizedTarget,
                                PreviousStatus: prevStatus,
                                PreviousComments: prevComments,
                            });
                        }
                        break;
                    case 'SaveFailed':
                    case 'CheckFailed':
                        mergeFailed++;
                        // Astra R13-H7 / Opus R15-M9: Abort partial merge transaction/compensation, then
                        // allow outer fallback to persist the newly extracted note without merging.
                        throw new MergeTargetRetirementFailedError(
                            `Memory Manager: merge target retirement '${mergeTargetId}' failed (${retirement.Outcome}); aborting partial merge.`,
                        );
                    case 'Refused':
                    case 'ApprovedCanonical':
                        if (!loaded) break;
                        if (retirement.Reason?.startsWith('TARGET_NOT_ACTIVE:')) {
                            break;
                        }
                        if (retirement.Reason === PROPOSAL_OWNED_UNSETTLED) {
                            LogError(
                                `Memory Manager: Refused merge revocation of proposal-owned unsettled note ${loaded.ID} (Status='${loaded.Status}', OriginProposalID='${loaded.OriginProposalID ?? ''}')`,
                            );
                            break;
                        }
                        if (retirement.Reason === MERGE_SCOPE_MISMATCH || !SameNoteScope(loaded, params.CandidateScope, true)) {
                            LogError(`Memory Manager: Refused cross-scope merge revocation of note ${loaded.ID} (scope mismatch with candidate note)`);
                            break;
                        }
                        await AnnotateProtectedMergeTarget(
                            loaded,
                            retirement.Outcome === 'ApprovedCanonical' ? 'canonical' : retirement.Reason || 'Protected',
                            params.SourceConversationId,
                        );
                        break;
                    default:
                        break;
                }
            }

            AssertMemoryManagerNotCancelled(params.CancellationToken, 'before creating replacement note');
            const note = await params.CreateNoteEntity();
            // Opus R17-M1: NEVER stamp deferred supersession targets onto DerivedFromNoteIDs
            // (ResolveOriginalSources treats DerivedFromNoteIDs as Consolidated From lineage and
            // would resurrect superseded notes during consolidation). Record ONLY same-scope
            // verified Active non-canonical target IDs in advisory Comments text.
            if (!canRetireImmediately && params.MergeWithExistingIds?.length) {
                const candidateIds = Array.from(
                    new Set(params.MergeWithExistingIds.filter((id) => IsValidUUID(id))),
                );
                const sameScopeTargetIds: string[] = [];
                for (const targetId of candidateIds) {
                    try {
                        const probe = await md.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', params.ContextUser);
                        const loaded =
                            typeof probe.InnerLoad === 'function'
                                ? await probe.InnerLoad(CompositeKey.FromID(targetId)) // first-pk-ok: MJ: AI Agent Notes single PK ID
                                : typeof probe.Load === 'function'
                                  ? await probe.Load(targetId)
                                  : false;
                        if (
                            loaded &&
                            probe.Status === 'Active' &&
                            probe.IsCanonical !== true &&
                            SameNoteScope(probe, params.CandidateScope, true)
                        ) {
                            sameScopeTargetIds.push(targetId);
                        }
                    } catch {
                        // Fail closed: omit any target whose scope could not be verified.
                    }
                }
                if (sameScopeTargetIds.length > 0) {
                    const suffix = `[Pending supersession targets: ${sameScopeTargetIds.join(', ')}]`;
                    note.Comments = note.Comments ? `${note.Comments} ${suffix}` : suffix;
                }
            }
            // Astra R13-H7: Recheck cancellation AFTER async CreateNoteEntity() before executing Save()!
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'after creating replacement note');
            const saved = await note.Save();
            if (!saved) {
                const validationMsg = `Memory Manager: Failed to save note - Validation errors: ${JSON.stringify(note.LatestResult)}`;
                if (retiredSnapshots.length > 0 && supportsTx) {
                    // Throw inside SQL transaction so every merge revocation rolls back atomically.
                    throw new Error(validationMsg);
                }
                await rollbackNonTransactionalWrites('replacement note save failure');
                LogError(validationMsg);
                return {
                    Created: false,
                    Merged: 0,
                    Failed: mergeFailed + 1,
                    CommittedRevokedNormalizedIds: [],
                };
            }
            savedReplacementNote = note;
            // Astra R13-H7: Recheck cancellation AFTER note.Save() before persisting lineage or committing!
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'after saving replacement note');

            if (retiredSnapshots.length > 0) {
                const srcRes = await PersistNoteSources({
                    NoteID: note.ID,
                    SourceNoteIDs: retiredSnapshots.map((s) => s.Note.ID),
                    RelationshipType: 'Supersedes',
                    MetadataProvider: md,
                    ContextUser: params.ContextUser,
                });
                if (srcRes.Failed > 0) {
                    const lineageMsg = `Memory Manager: ${srcRes.Failed} Supersedes note-source row(s) failed to persist for note ${note.ID}; aborting incomplete merge.`;
                    LogError(lineageMsg);
                    // Astra R13-H7: Treat lineage failure as transactional failure (rollback/compensate).
                    throw new Error(lineageMsg);
                }
            }

            // Astra R13-H7: Final cancellation gate immediately before transaction commit / returning success.
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'before committing note merge');

            return {
                Created: true,
                Merged: retiredSnapshots.length,
                Failed: mergeFailed,
                CommittedRevokedNormalizedIds: retiredSnapshots.map((s) => s.NormalizedID),
            };
        } catch (err: unknown) {
            await rollbackNonTransactionalWrites(err instanceof Error ? err.message : String(err));
            throw err;
        }
    };

    try {
        const outcome = txProvider
            ? await RunInEntityTransaction(txProvider, executeMergeAndSave)
            : await executeMergeAndSave();

        // Update shared batch revokedTargetIds ONLY after the transaction / save committed cleanly.
        for (const normId of outcome.CommittedRevokedNormalizedIds) {
            params.RevokedTargetIds.add(normId);
        }
        return { Created: outcome.Created, Merged: outcome.Merged, Failed: outcome.Failed };
    } catch (err: unknown) {
        if (!(err instanceof MergeTargetRetirementFailedError)) {
            throw err;
        }
        // Opus R15-M9: Merge retirement failed and rolled back cleanly — save the newly extracted note
        // standalone without merging so valid extracted knowledge is never silently dropped!
        LogError(`${err.message} Falling back to saving the new note without merging.`);
        AssertMemoryManagerNotCancelled(params.CancellationToken, 'before standalone note fallback save');
        const saveStandalone = async (): Promise<boolean> => {
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'before standalone note create');
            const standaloneNote = await params.CreateNoteEntity();
            AssertMemoryManagerNotCancelled(params.CancellationToken, 'after standalone note create');
            const ok = await standaloneNote.Save();
            if (!ok) {
                LogError(`Memory Manager: Standalone fallback note save failed: ${JSON.stringify(standaloneNote.LatestResult)}`);
                return false;
            }
            if (params.CancellationToken?.aborted) {
                if (!txProvider) {
                    const compOk = await compensateSavedNoteOnNonTxProvider(standaloneNote, md, params.ContextUser);
                    if (!compOk) {
                        throw new MemoryManagerCompensationError(
                            `Memory Manager: cancelled after standalone fallback note '${standaloneNote.ID}' save, and compensation failed.`,
                            [standaloneNote.ID],
                        );
                    }
                }
                AssertMemoryManagerNotCancelled(params.CancellationToken, 'after standalone note save');
            }
            return true;
        };
        const savedStandalone = txProvider ? await RunInEntityTransaction(txProvider, saveStandalone) : await saveStandalone();
        return { Created: savedStandalone, Merged: 0, Failed: savedStandalone ? 0 : 1 };
    }
}
