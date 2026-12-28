/**
 * @fileoverview Note evidence visibility-scope validation (Astra R11-H6) and automatic
 * dreaming-cycle scope lease coordination (Astra R11-M8).
 *
 * @module @memberjunction/ai-agents
 */

import { CompositeKey, LogError, RunInEntityTransaction, RunView, type EntityTransactionScope, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    AcquireCanonResourceLockInTx,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { HasNonEmptySecondaryScopes } from './CanonDreamingD61Screener';

const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
/** Active running-cycle window for cross-process durable dreaming overlap detection (matches 55m scheduled deadline). */
const DURABLE_DREAMING_LEASE_WINDOW_MS = 55 * 60 * 1000; // matches SCHEDULED_CYCLE_SAFETY_DEADLINE_MS (55 minutes)

interface ScopedNoteRow {
    readonly ID: string;
    readonly AgentID?: string | null;
    readonly CompanyID?: string | null;
    readonly UserID?: string | null;
    readonly PrimaryScopeEntityID?: string | null;
    readonly PrimaryScopeRecordID?: string | null;
    readonly SecondaryScopes?: string | null;
}

const activeDreamingScopeLeases = new Set<string>();

function buildProviderDbKey(provider: IMetadataProvider): string {
    const conn = provider.InstanceConnectionString?.trim();
    if (conn) {
        return conn;
    }
    const existing = providerKeyMap.get(provider);
    if (existing) {
        return existing;
    }
    const nextKey = `mem-provider-${++providerKeySeq}`;
    providerKeyMap.set(provider, nextKey);
    return nextKey;
}

const providerKeyMap = new WeakMap<IMetadataProvider, string>();
let providerKeySeq = 0;

/**
 * Validates that every `Kind === 'Note'` source in `Sources` is allowed to feed a dreaming
 * destination note at `(TargetAgentID, TargetCompanyID, TargetUserID)` without widening visibility
 * scope (Astra R11-H6).
 *
 * Non-widening rules:
 * - Shared sources (`CompanyID == null`, `UserID == null`, no primary/secondary entity scope) may
 *   feed shared OR narrower destinations.
 * - Agent-scoped sources must match `TargetAgentID`.
 * - Company-scoped sources require matching `TargetCompanyID`.
 * - User-private sources (`UserID != null`) require matching `TargetUserID` — NEVER widened into
 *   shared (`TargetUserID == null`) or another user's pending note!
 * - Entity/record-scoped sources (`PrimaryScopeEntityID`, `PrimaryScopeRecordID`, or non-empty
 *   `SecondaryScopes`) cannot widen into unscoped dreaming pending notes.
 */
export async function ValidateDreamingNoteEvidenceScope(params: {
    readonly Sources: readonly CanonProposalSourceInput[];
    readonly TargetAgentID: string;
    readonly TargetCompanyID?: string | null;
    readonly TargetUserID?: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly Eligible: boolean; readonly Reason: string; readonly TransientReadFailure?: boolean }> {
    const noteIds = Array.from(
        new UUIDSet(
            params.Sources.filter(
                (s): s is Extract<CanonProposalSourceInput, { Kind: 'Note' }> => s.Kind === 'Note',
            ).map((s) => s.NoteID),
        ),
    );
    if (noteIds.length === 0) {
        return { Eligible: true, Reason: 'No note sources to scope-validate.' };
    }
    if (!params.Provider.EntityByName?.(AGENT_NOTES_ENTITY)) {
        return {
            Eligible: false,
            Reason: `Refusing dreaming evidence validation: '${AGENT_NOTES_ENTITY}' metadata unavailable.`,
        };
    }

    const rv = RunView.FromMetadataProvider(params.Provider);
    const idList = noteIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await rv.RunView<ScopedNoteRow>(
        {
            EntityName: AGENT_NOTES_ENTITY,
            Fields: ['ID', 'AgentID', 'CompanyID', 'UserID', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'SecondaryScopes'],
            ExtraFilter: `[ID] IN (${idList})`,
            IgnoreMaxRows: true,
            BypassCache: true,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    if (!res.Success) {
        return {
            Eligible: false,
            TransientReadFailure: true,
            Reason: `Failed reloading authoritative source notes for scope validation: ${res.ErrorMessage ?? 'unknown error'}.`,
        };
    }
    const rowsById = IndexByUUID(Array.isArray(res.Results) ? res.Results : []);

    // Fallback to GetEntityObject.InnerLoad only for any ID omitted by simple-mode test mocks.
    for (const noteId of noteIds) {
        if (!rowsById.Has(noteId) && typeof params.Provider.GetEntityObject === 'function') {
            try {
                const loaded = await params.Provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, params.ContextUser);
                if (await loaded.InnerLoad(CompositeKey.FromID(noteId))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                    rowsById.Set(noteId, loaded);
                }
            } catch {
                // Handled fail-closed below when row remains missing.
            }
        }
    }

    const targetAgentId = params.TargetAgentID.trim();
    const targetCompanyId = params.TargetCompanyID?.trim() || null;
    const targetUserId = params.TargetUserID?.trim() || null;

    for (const noteId of noteIds) {
        const row = rowsById.Get(noteId);
        if (!row) {
            return {
                Eligible: false,
                Reason: `Source note '${noteId}' could not be loaded for visibility-scope validation (fail-closed).`,
            };
        }
        const srcAgentId = row.AgentID?.trim() || null;
        if (srcAgentId && !UUIDsEqual(srcAgentId, targetAgentId)) {
            return {
                Eligible: false,
                Reason: `Source note '${noteId}' belongs to a different agent ('${srcAgentId}') than target agent '${targetAgentId}'.`,
            };
        }
        const srcCompanyId = row.CompanyID?.trim() || null;
        if (srcCompanyId && (!targetCompanyId || !UUIDsEqual(srcCompanyId, targetCompanyId))) {
            return {
                Eligible: false,
                Reason: `Source note '${noteId}' is company-scoped ('${srcCompanyId}') and cannot widen into target company '${targetCompanyId ?? 'shared'}'.`,
            };
        }
        const srcUserId = row.UserID?.trim() || null;
        if (srcUserId && (!targetUserId || !UUIDsEqual(srcUserId, targetUserId))) {
            return {
                Eligible: false,
                Reason: `Source note '${noteId}' is user-private ('${srcUserId}') and cannot widen into target user '${targetUserId ?? 'shared'}'.`,
            };
        }
        if (
            Boolean(row.PrimaryScopeEntityID?.trim()) ||
            Boolean(row.PrimaryScopeRecordID?.trim()) ||
            HasNonEmptySecondaryScopes(row.SecondaryScopes)
        ) {
            return {
                Eligible: false,
                Reason: `Source note '${noteId}' carries primary or secondary entity scope constraints and cannot widen into an unscoped pending note.`,
            };
        }
    }

    return { Eligible: true, Reason: 'All note evidence sources are within target visibility scope.' };
}

export interface DreamingScopeLeaseHandle {
    readonly Acquired: boolean;
    /** Optional pre-created durable claim row in `MJ: AI Agent Learning Cycles` reusable by the cycle. */
    readonly ClaimCycleEntity?: MJAIAgentLearningCycleEntity | null;
    /** Marks the pre-created durable claim row as promoted into a persisted cycle so Release() does not delete it. */
    readonly MarkPromoted?: () => void;
    /** True when lease acquisition failed due to a provider/DB infrastructure error rather than an active overlap (Astra R14-M5 / R14-L2). */
    readonly InfrastructureError?: boolean;
    /** Diagnostic reason when `Acquired` is `false` due to an infrastructure error. */
    readonly FailureReason?: string | null;
    readonly Release: () => Promise<void>;
}

interface DreamingTransactionalProvider {
    readonly SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
}

function getDreamingTransactionalProvider(
    provider: IMetadataProvider,
): (DreamingTransactionalProvider & { BeginEntityTransaction: () => Promise<EntityTransactionScope> }) | null {
    const candidate = provider as IMetadataProvider & DreamingTransactionalProvider;
    if (candidate.SupportsEntityTransactions && typeof candidate.BeginEntityTransaction === 'function') {
        return candidate as DreamingTransactionalProvider & { BeginEntityTransaction: () => Promise<EntityTransactionScope> };
    }
    return null;
}

function doesCycleRowOverlapDreamingScope(
    r: Pick<MJAIAgentLearningCycleEntity, 'ID' | 'CycleType' | 'Status' | 'StartedAt' | 'AgentSummary'>,
    scopeMarker: string,
    cutoffMs: number,
): boolean {
    if (r.CycleType && r.CycleType !== 'Dreaming') return false;
    if (r.Status && r.Status !== 'In-Progress') return false;
    if (r.StartedAt != null) {
        const startedMs = new Date(r.StartedAt).getTime();
        if (Number.isFinite(startedMs) && startedMs < cutoffMs) return false;
    }
    const summary = r.AgentSummary ?? '';
    if (summary.includes('[custom:1]')) return false;
    return !summary.includes('[u:') || summary.includes(scopeMarker);
}

/**
 * Acquires a database-coordinated overlap lease for automatic Dreaming keyed strictly by
 * `(Database, AgentID, CompanyID, UserID)` — NOT partitioned by `GraphName` (Astra R11-M8 /
 * R12-M4; Opus R12-L3). Fails closed on claim-query errors, filters `CycleType = 'Dreaming'`
 * without truncating before user-scope filtering, and uses an atomic claim-row + deterministic
 * earliest-winner verification protocol across separate worker processes.
 */
export async function AcquireDreamingScopeLease(params: {
    readonly AgentID: string;
    readonly CompanyID?: string | null;
    readonly UserID?: string | null;
    readonly ExecutedByAgentRunID?: string | null;
    readonly ScopedUserTag: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<DreamingScopeLeaseHandle> {
    const dbKey = buildProviderDbKey(params.Provider);
    const agentKey = NormalizeUUID(params.AgentID);
    const companyKey = params.CompanyID?.trim() ? NormalizeUUID(params.CompanyID.trim()) : 'all';
    const userKey = params.UserID?.trim() ? NormalizeUUID(params.UserID.trim()) : 'shared';
    const leaseKey = `${dbKey}::${agentKey}::${companyKey}::${userKey}`;
    const lockResourceKey = `mj:canon-dreaming-lease:${agentKey}:${companyKey}:${userKey}`;

    if (activeDreamingScopeLeases.has(leaseKey)) {
        return { Acquired: false, Release: async () => undefined };
    }
    activeDreamingScopeLeases.add(leaseKey);
    let claimRow: MJAIAgentLearningCycleEntity | null = null;
    let promoted = false;
    const markPromoted = (): void => {
        promoted = true;
    };
    const deleteOrAbortClaimRow = async (row: MJAIAgentLearningCycleEntity, fallbackSummary: string): Promise<void> => {
        try {
            if (typeof row.Delete === 'function') {
                const deleted = await row.Delete();
                if (deleted) {
                    return;
                }
            }
            row.Status = 'Failed';
            row.EndedAt = new Date();
            row.TotalCostUSD = row.TotalCostUSD ?? 0;
            row.ProposalsGenerated = row.ProposalsGenerated ?? 0;
            row.AgentSummary = fallbackSummary;
            const saved = await row.Save();
            if (!saved) {
                LogError(
                    `AcquireDreamingScopeLease: fallback abort save failed for claim row '${row.ID}': ${row.LatestResult?.CompleteMessage ?? 'Save returned false'}`,
                );
            }
        } catch (cleanupErr: unknown) {
            // Astra R14-L2: Log cleanup failures explicitly rather than silently suppressing them.
            LogError(
                `AcquireDreamingScopeLease: failed cleaning up claim row '${row.ID}': ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
            );
        }
    };
    const release = async (): Promise<void> => {
        activeDreamingScopeLeases.delete(leaseKey);
        if (claimRow && !promoted) {
            // Opus R13-M3 + R16-L1: Always clean up unpromoted claim rows (even if a failed save
            // mutated Status in memory before returning false) so $0 no-ops leave zero stray rows
            // and failed watermark saves never leave the DB lease stuck In-Progress for 55 minutes.
            const toClean = claimRow;
            claimRow = null;
            await deleteOrAbortClaimRow(
                toClean,
                `Released automatic dreaming scope lease without cycle execution.[u:${params.ScopedUserTag}]`,
            );
        }
    };

    const hasExecuteSql = typeof (params.Provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function';
    const txProvider = getDreamingTransactionalProvider(params.Provider);
    if (hasExecuteSql && params.Provider.EntityByName?.(LEARNING_CYCLES_ENTITY)) {
        // Astra R14-M5: Nontransactional SQL providers cannot serialize check-and-insert atomically
        // across workers; refuse automatic dreaming fail-closed instead of racing on client timestamps.
        if (!txProvider) {
            const reason =
                'AcquireDreamingScopeLease: automatic dreaming requires a transactional SQL entity provider (SupportsEntityTransactions + BeginEntityTransaction) for atomic cross-worker lease claims.';
            LogError(reason);
            activeDreamingScopeLeases.delete(leaseKey);
            return {
                Acquired: false,
                InfrastructureError: true,
                FailureReason: reason,
                Release: async () => undefined,
            };
        }
        try {
            const cutoffMs = Date.now() - DURABLE_DREAMING_LEASE_WINDOW_MS;
            const cutoffIso = new Date(cutoffMs).toISOString();
            const companyFilter = params.CompanyID?.trim()
                ? `CompanyID = '${EscapeSQLString(params.CompanyID.trim())}'`
                : 'CompanyID IS NULL';
            const scopeMarker = `[u:${params.ScopedUserTag}]`;
            const rv = RunView.FromMetadataProvider(params.Provider);
            const queryActiveDreamingRows = async () =>
                rv.RunView<Pick<MJAIAgentLearningCycleEntity, 'ID' | 'CycleType' | 'Status' | 'StartedAt' | 'AgentSummary'>>(
                    {
                        EntityName: LEARNING_CYCLES_ENTITY,
                        Fields: ['ID', 'CycleType', 'Status', 'StartedAt', 'AgentSummary'],
                        ExtraFilter: `AgentID = '${EscapeSQLString(params.AgentID.trim())}' AND ${companyFilter} AND CycleType = 'Dreaming' AND Status = 'In-Progress' AND StartedAt >= '${EscapeSQLString(cutoffIso)}'`,
                        OrderBy: 'StartedAt ASC, ID ASC',
                        IgnoreMaxRows: true,
                        BypassCache: true,
                        ResultType: 'simple',
                    },
                    params.ContextUser,
                );

            const createClaimRow = async (): Promise<MJAIAgentLearningCycleEntity | null> => {
                if (typeof (params.Provider as { GetEntityObject?: unknown }).GetEntityObject !== 'function') {
                    return null;
                }
                const candidate = await params.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
                    LEARNING_CYCLES_ENTITY,
                    params.ContextUser,
                );
                candidate.AgentID = params.AgentID;
                candidate.CompanyID = params.CompanyID ?? null;
                // Opus R13-L3 / Astra R13-L2: Preserve ExecutedByAgentRunID lineage on leased cycle rows.
                candidate.ExecutedByAgentRunID = params.ExecutedByAgentRunID ?? null;
                candidate.CycleType = 'Dreaming';
                candidate.Status = 'In-Progress';
                candidate.StartedAt = new Date();
                candidate.ProposalsGenerated = 0;
                candidate.ProposalsVerified = 0;
                candidate.ProposalsApplied = 0;
                candidate.TotalCostUSD = 0;
                candidate.AgentSummary = `[dreaming-lease]${scopeMarker}`;
                if (!(await candidate.Save())) {
                    return null;
                }
                return candidate;
            };

            // Opus R13-M2 / Astra R13-M5 / R14-M5: Serialize overlap check + claim insert atomically
            // inside ONE database transaction under a scope-specific exclusive advisory/applock.
            const acquiredInTx = await RunInEntityTransaction(
                txProvider,
                async (): Promise<{
                    readonly Acquired: boolean;
                    readonly Row: MJAIAgentLearningCycleEntity | null;
                    readonly InfrastructureError?: boolean;
                    readonly FailureReason?: string;
                }> => {
                    await AcquireCanonResourceLockInTx(
                        lockResourceKey,
                        params.ContextUser,
                        params.Provider,
                        'AcquireDreamingScopeLease',
                    );
                    const activeRes = await queryActiveDreamingRows();
                    if (!activeRes.Success || !Array.isArray(activeRes.Results)) {
                        return {
                            Acquired: false,
                            Row: null,
                            InfrastructureError: true,
                            FailureReason: `AcquireDreamingScopeLease: active cycle query failed (${activeRes.ErrorMessage ?? 'Success=false'}).`,
                        };
                    }
                    if (activeRes.Results.some((r) => doesCycleRowOverlapDreamingScope(r, scopeMarker, cutoffMs))) {
                        return { Acquired: false, Row: null };
                    }
                    if (typeof (params.Provider as { GetEntityObject?: unknown }).GetEntityObject === 'function') {
                        const row = await createClaimRow();
                        if (!row) {
                            return {
                                Acquired: false,
                                Row: null,
                                InfrastructureError: true,
                                FailureReason: 'AcquireDreamingScopeLease: failed persisting dreaming scope lease claim row.',
                            };
                        }
                        return { Acquired: true, Row: row };
                    }
                    return { Acquired: true, Row: null };
                },
            );
            if (!acquiredInTx.Acquired) {
                activeDreamingScopeLeases.delete(leaseKey);
                if (acquiredInTx.InfrastructureError && acquiredInTx.FailureReason) {
                    LogError(acquiredInTx.FailureReason);
                }
                return {
                    Acquired: false,
                    ...(acquiredInTx.InfrastructureError ? { InfrastructureError: true } : {}),
                    ...(acquiredInTx.FailureReason ? { FailureReason: acquiredInTx.FailureReason } : {}),
                    Release: async () => undefined,
                };
            }
            claimRow = acquiredInTx.Row;
        } catch (err: unknown) {
            // Astra R12-M4 / R13-M5 / R14-L2: Fail closed and log diagnostic details explicitly.
            const reason = `AcquireDreamingScopeLease: failed acquiring durable dreaming lease: ${err instanceof Error ? err.message : String(err)}`;
            LogError(reason);
            await release();
            return {
                Acquired: false,
                InfrastructureError: true,
                FailureReason: reason,
                Release: async () => undefined,
            };
        }
    }

    return { Acquired: true, ClaimCycleEntity: claimRow, MarkPromoted: markPromoted, Release: release };
}
