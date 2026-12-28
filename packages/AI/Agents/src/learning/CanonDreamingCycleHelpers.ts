/**
 * @fileoverview Database sampling, Pending note creation, and scope-bounded helper routines
 * for {@link CanonDreamingCycleService}.
 *
 * @module @memberjunction/ai-agents
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    EvaluateD61ProposalPolicy,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    RecordCanonProposal,
    ResolveCanonProposalScoringInput,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { AssertCanonOperationNotAborted } from '../canon/CanonGovernanceError';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';
import {
    BuildDistantNotePairs,
    BuildFailedRunClusters,
    ComputeDreamingSampleFingerprint,
    ComputeDreamingUserScopeTag,
    ExtractPriorDreamingProgress,
    HashDreamingSampleKey,
    HashDreamingSampleSignature,
    NormalizeDreamingNoteType,
    SelectBalancedDreamingSamples,
    type DreamSynthesizedCandidate,
    type DreamingSamplePair,
    type DreamingScanKeysetCursor,
    type FailedRunRow,
    type NoteSampleRow,
    type RunDreamingCycleInput,
} from './CanonDreamingCycleTypes';

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const PRIOR_DREAMING_PROGRESS_SCAN_ROWS = 25; // Bounds prior automatic dreaming rows scanned to locate latest matching-scope V3 checkpoint
const MAX_COMPLETED_WINDOW_ADVANCE_PAGES = 10; // Bounds keyset hops past fully-completed scan pages in one cycle so >MaxScanRows notes are never starved

/**
 * Pre-checks D61 approval-offering eligibility BEFORE paying for a falsifier call or creating a
 * `Pending` target note (Opus R3-H3). Fails closed when backing sources cannot satisfy D61.
 */
export async function CheckDreamingCandidateD61Eligibility(params: {
    readonly Candidate: DreamSynthesizedCandidate;
    readonly Sources: readonly CanonProposalSourceInput[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly Eligible: boolean; readonly Reason: string }> {
    if (!HasProposalLedgerEntity(params.Provider)) {
        return { Eligible: true, Reason: 'Ledger entity metadata unavailable in unit-test mode.' };
    }
    const { Facts } = await ResolveCanonProposalScoringInput(
        {
            ProposalType: params.Candidate.ProposalType,
            GraphID: null,
            SamplerStrategy: 'Distant Note Pair',
            SourceTrustCeiling: params.Candidate.SourceTrustCeiling ?? null,
            ProposedPayload: params.Candidate.ProposedPayload,
            PendingSources: params.Sources,
            ProposerUser: params.ContextUser,
            ProposerUserID: params.ContextUser.ID,
        },
        params.ContextUser,
        params.Provider,
    );
    const policy = EvaluateD61ProposalPolicy({
        SourceKind: Facts.SourceKind,
        HasDocumentSource: Facts.HasDocumentSource,
        DistinctUserCount: Facts.DerivedDistinctUserCount,
        SamplerStrategy: 'Distant Note Pair',
    });
    return {
        Eligible: policy.EligibleForApprovalOffering,
        Reason: policy.OfferingReason,
    };
}

/**
 * Creates a `Pending` non-canonical `MJ: AI Agent Notes` record inside an active proposal
 * transaction (Opus HIGH-4 / Astra R3-M4,M10). Fails closed if `MJ: AI Agent Notes` metadata
 * is missing or `AbortSignal` fired before save.
 */
export async function CreateDreamingPendingTargetNote(params: {
    readonly Input: RunDreamingCycleInput;
    readonly Candidate: DreamSynthesizedCandidate;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
}): Promise<string> {
    AssertCanonOperationNotAborted(params.AbortSignal, 'CreateDreamingPendingTargetNote');
    if (params.Candidate.AppliedNoteID?.trim()) {
        return params.Candidate.AppliedNoteID.trim();
    }
    if (typeof params.Provider.EntityByName === 'function' && !params.Provider.EntityByName(AGENT_NOTES_ENTITY)) {
        throw new Error(
            `CreateDreamingPendingTargetNote: '${AGENT_NOTES_ENTITY}' entity metadata is unavailable; refusing un-settleable '${params.Candidate.ProposalType}' proposal.`,
        );
    }
    const rawNote = params.Candidate.ProposedPayload['note'];
    const noteText = typeof rawNote === 'string' && rawNote.trim().length > 0 ? rawNote.trim() : params.Candidate.Claim;
    const note = await params.Provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, params.ContextUser);
    AssertCanonOperationNotAborted(params.AbortSignal, 'CreateDreamingPendingTargetNote');
    note.NewRecord();
    note.AgentID = params.Input.AgentID;
    note.CompanyID = params.Input.CompanyID ?? null;
    note.UserID = params.Input.UserID ?? null;
    note.Type = NormalizeDreamingNoteType(params.Candidate.ProposedPayload['type']);
    note.Note = noteText;
    note.IsAutoGenerated = true;
    note.IsCanonical = false;
    note.Status = 'Pending';
    if (!(await note.Save())) {
        throw new Error(
            `Failed saving Pending target note for dreaming proposal '${params.Candidate.ProblemKey}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return note.ID;
}

/** Result returned by {@link SampleDreamingCandidatesFromDatabase}. */
export interface DreamingDatabaseSampleResult {
    readonly Samples: DreamingSamplePair[];
    readonly RemainingUnprocessedCount: number;
    readonly ContentFingerprint: string;
    readonly ScopedUserTag: string;
    readonly PriorCompletedSignatures: readonly string[];
    readonly LiveSampleSignatures: ReadonlySet<string>;
    readonly NextNoteScanCursor: DreamingScanKeysetCursor | null;
    readonly NextRunScanCursor: DreamingScanKeysetCursor | null;
    readonly NotesLimitHit: boolean;
    readonly FailedRunsLimitHit: boolean;
    readonly NoNewActivitySinceLastCycle: boolean;
}

function buildKeysetAfterClause(cursor: DreamingScanKeysetCursor | null): string {
    if (!cursor) {
        return '';
    }
    const iso = EscapeSQLString(cursor.CreatedAtIso);
    const id = EscapeSQLString(cursor.ID);
    return ` AND ([__mj_CreatedAt] > '${iso}' OR ([__mj_CreatedAt] = '${iso}' AND [ID] > '${id}'))`;
}

function extractLastRowCursor(
    rows: ReadonlyArray<{ ID?: string; __mj_CreatedAt?: Date | string | null }>,
): DreamingScanKeysetCursor | null {
    if (rows.length === 0) {
        return null;
    }
    const last = rows[rows.length - 1];
    const rawDate = last.__mj_CreatedAt;
    const id = last.ID?.trim() ?? '';
    if (!rawDate || !id) {
        return null;
    }
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) {
        return null;
    }
    return { CreatedAtIso: parsed.toISOString(), ID: id };
}

/**
 * Loads strictly tenant/user/company-scoped agent notes and failed agent runs in deterministic
 * `[__mj_CreatedAt] ASC, [ID] ASC` order using durable keyset cursors (preventing >40-row
 * starvation — Opus R3-H2 / Astra R3-M1) and cumulative content-bound sample signatures
 * (converging across >25 cycles and surviving newly added notes — Opus R3-H1 / Astra R3-H7).
 */
export async function SampleDreamingCandidatesFromDatabase(params: {
    readonly AgentID: string;
    readonly MaxSamples: number;
    readonly MaxScanRows: number;
    readonly ScopedUserID: string | null;
    readonly ScopedCompanyID: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<DreamingDatabaseSampleResult> {
    const rv = RunView.FromMetadataProvider(params.Provider);
    const normalizedScopedUserId = params.ScopedUserID?.trim() || null;
    const normalizedScopedCompanyId = params.ScopedCompanyID?.trim() || null;
    const scopedUserTag = ComputeDreamingUserScopeTag(normalizedScopedUserId);

    const priorRows = await loadPriorDreamingCycleRows(
        params.AgentID,
        normalizedScopedCompanyId,
        params.ContextUser,
        rv,
    );
    const initialProgress = ExtractPriorDreamingProgress(priorRows, '', [], [], scopedUserTag);
    const activeNoteCursor = initialProgress.NoteScanCursor;
    const activeRunCursor = initialProgress.RunScanCursor;

    const userScopeClause = normalizedScopedUserId
        ? ` AND ([UserID] = '${EscapeSQLString(normalizedScopedUserId)}' OR [UserID] IS NULL)`
        : ` AND [UserID] IS NULL`;
    const companyScopeClause = normalizedScopedCompanyId
        ? ` AND [CompanyID] = '${EscapeSQLString(normalizedScopedCompanyId)}' AND [PrimaryScopeEntityID] IS NULL`
        : ` AND [CompanyID] IS NULL AND [PrimaryScopeEntityID] IS NULL`;

    const queryWindow = async (
        noteCursor: DreamingScanKeysetCursor | null,
        runCursor: DreamingScanKeysetCursor | null,
    ) => {
        const [notesRes, runsRes] = await Promise.all([
            rv.RunView<NoteSampleRow & { __mj_CreatedAt?: Date | string | null; __mj_UpdatedAt?: Date | string | null }>(
                {
                    EntityName: AGENT_NOTES_ENTITY,
                    Fields: ['ID', 'Type', 'Note', 'Status', 'SourceConversationID', '__mj_CreatedAt', '__mj_UpdatedAt'],
                    ExtraFilter:
                        `[AgentID] = '${EscapeSQLString(params.AgentID)}' AND [Status] IN ('Active', 'Provisional')` +
                        `${userScopeClause}${companyScopeClause}${buildKeysetAfterClause(noteCursor)}`,
                    OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                    MaxRows: params.MaxScanRows + 1,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
            rv.RunView<FailedRunRow & { __mj_CreatedAt?: Date | string | null; __mj_UpdatedAt?: Date | string | null }>(
                {
                    EntityName: AGENT_RUNS_ENTITY,
                    Fields: ['ID', 'ErrorMessage', 'Status', '__mj_CreatedAt', '__mj_UpdatedAt'],
                    ExtraFilter:
                        `[AgentID] = '${EscapeSQLString(params.AgentID)}' AND [Status] = 'Failed'` +
                        `${userScopeClause}${companyScopeClause}${buildKeysetAfterClause(runCursor)}`,
                    OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                    MaxRows: params.MaxScanRows + 1,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
        ]);
        if (!notesRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading ${AGENT_NOTES_ENTITY}: ${notesRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        if (!runsRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading ${AGENT_RUNS_ENTITY}: ${runsRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const rawNotes = notesRes.Results ?? [];
        const notesLimitHit =
            rawNotes.length > params.MaxScanRows ||
            (typeof notesRes.TotalRowCount === 'number' && notesRes.TotalRowCount > params.MaxScanRows);
        const boundedNotes = rawNotes.slice(0, params.MaxScanRows);

        const rawRuns = runsRes.Results ?? [];
        const failedRunsLimitHit =
            rawRuns.length > params.MaxScanRows ||
            (typeof runsRes.TotalRowCount === 'number' && runsRes.TotalRowCount > params.MaxScanRows);
        const boundedRuns = rawRuns.slice(0, params.MaxScanRows);
        return { boundedNotes, notesLimitHit, boundedRuns, failedRunsLimitHit };
    };

    let currentNoteCursor = activeNoteCursor;
    let currentRunCursor = activeRunCursor;
    let windowData = await queryWindow(currentNoteCursor, currentRunCursor);

    // If a persisted cursor landed past the end of the dataset (e.g., rows archived), wrap to page 0.
    if (
        (currentNoteCursor !== null || currentRunCursor !== null) &&
        windowData.boundedNotes.length === 0 &&
        windowData.boundedRuns.length === 0
    ) {
        currentNoteCursor = null;
        currentRunCursor = null;
        windowData = await queryWindow(null, null);
    }

    const evaluateCurrentWindow = (wd: typeof windowData) => {
        const maxPairScan = Math.max(params.MaxSamples * 4, wd.boundedNotes.length * wd.boundedNotes.length);
        const notePairs = BuildDistantNotePairs(wd.boundedNotes, maxPairScan);
        const failedClusters = BuildFailedRunClusters(wd.boundedRuns, Math.max(params.MaxSamples * 4, wd.boundedRuns.length));
        const fp = ComputeDreamingSampleFingerprint(wd.boundedNotes, wd.boundedRuns);
        const liveSigs = new Set<string>();
        for (const s of [...notePairs, ...failedClusters]) {
            liveSigs.add(HashDreamingSampleSignature(s));
        }
        const progress = ExtractPriorDreamingProgress(priorRows, fp, wd.boundedNotes, wd.boundedRuns, scopedUserTag);
        const isDone = (s: DreamingSamplePair): boolean =>
            progress.CompletedSampleHashes.has(HashDreamingSampleSignature(s)) ||
            progress.CompletedSampleHashes.has(HashDreamingSampleKey(s.Key));
        const pendingNotes = notePairs.filter((p) => !isDone(p));
        const pendingRuns = failedClusters.filter((c) => !isDone(c));
        return {
            notePairs,
            failedClusters,
            fp,
            liveSigs,
            progress,
            pendingNotes,
            pendingRuns,
            remainingCount: pendingNotes.length + pendingRuns.length,
        };
    };

    let evaluated = evaluateCurrentWindow(windowData);
    // Opus R3-H2 / Astra R3-M1: If the current window is 100% already completed AND more rows
    // exist beyond MaxScanRows, advance keyset cursor into the next page rather than stalling.
    let advanceHops = 0;
    while (
        evaluated.remainingCount === 0 &&
        (windowData.notesLimitHit || windowData.failedRunsLimitHit) &&
        advanceHops < MAX_COMPLETED_WINDOW_ADVANCE_PAGES
    ) {
        const hopNoteCursor = windowData.notesLimitHit ? extractLastRowCursor(windowData.boundedNotes) : currentNoteCursor;
        const hopRunCursor = windowData.failedRunsLimitHit ? extractLastRowCursor(windowData.boundedRuns) : currentRunCursor;
        if (hopNoteCursor === currentNoteCursor && hopRunCursor === currentRunCursor) {
            break;
        }
        currentNoteCursor = hopNoteCursor;
        currentRunCursor = hopRunCursor;
        windowData = await queryWindow(currentNoteCursor, currentRunCursor);
        evaluated = evaluateCurrentWindow(windowData);
        advanceHops++;
    }

    const { boundedNotes, notesLimitHit, boundedRuns, failedRunsLimitHit } = windowData;
    const {
        notePairs: allNotePairs,
        failedClusters: allFailedClusters,
        fp: contentFingerprint,
        liveSigs: liveSampleSignatures,
        progress: priorProgress,
        pendingNotes: pendingNotePairs,
        pendingRuns: pendingFailedClusters,
        remainingCount: remainingUnprocessedCount,
    } = evaluated;

    const nextNoteCursor = notesLimitHit ? extractLastRowCursor(boundedNotes) : null;
    const nextRunCursor = failedRunsLimitHit ? extractLastRowCursor(boundedRuns) : null;

    if (allNotePairs.length === 0 && allFailedClusters.length === 0) {
        return {
            Samples: [],
            RemainingUnprocessedCount: 0,
            ContentFingerprint: contentFingerprint,
            ScopedUserTag: scopedUserTag,
            PriorCompletedSignatures: Array.from(initialProgress.CompletedSampleHashes),
            LiveSampleSignatures: liveSampleSignatures,
            NextNoteScanCursor: nextNoteCursor,
            NextRunScanCursor: nextRunCursor,
            NotesLimitHit: notesLimitHit,
            FailedRunsLimitHit: failedRunsLimitHit,
            NoNewActivitySinceLastCycle: false,
        };
    }

    if (priorProgress.AllCompleted && !notesLimitHit && !failedRunsLimitHit) {
        return {
            Samples: [],
            RemainingUnprocessedCount: 0,
            ContentFingerprint: contentFingerprint,
            ScopedUserTag: scopedUserTag,
            PriorCompletedSignatures: Array.from(priorProgress.CompletedSampleHashes),
            LiveSampleSignatures: liveSampleSignatures,
            NextNoteScanCursor: null,
            NextRunScanCursor: null,
            NotesLimitHit: false,
            FailedRunsLimitHit: false,
            NoNewActivitySinceLastCycle: true,
        };
    }

    if (remainingUnprocessedCount === 0) {
        return {
            Samples: [],
            RemainingUnprocessedCount: 0,
            ContentFingerprint: contentFingerprint,
            ScopedUserTag: scopedUserTag,
            PriorCompletedSignatures: Array.from(priorProgress.CompletedSampleHashes),
            LiveSampleSignatures: liveSampleSignatures,
            NextNoteScanCursor: nextNoteCursor,
            NextRunScanCursor: nextRunCursor,
            NotesLimitHit: notesLimitHit,
            FailedRunsLimitHit: failedRunsLimitHit,
            NoNewActivitySinceLastCycle: !notesLimitHit && !failedRunsLimitHit,
        };
    }

    const selected = SelectBalancedDreamingSamples(pendingNotePairs, pendingFailedClusters, params.MaxSamples);
    return {
        Samples: selected,
        RemainingUnprocessedCount: remainingUnprocessedCount,
        ContentFingerprint: contentFingerprint,
        ScopedUserTag: scopedUserTag,
        PriorCompletedSignatures: Array.from(priorProgress.CompletedSampleHashes),
        LiveSampleSignatures: liveSampleSignatures,
        NextNoteScanCursor: nextNoteCursor,
        NextRunScanCursor: nextRunCursor,
        NotesLimitHit: notesLimitHit,
        FailedRunsLimitHit: failedRunsLimitHit,
        NoNewActivitySinceLastCycle: false,
    };
}

async function loadPriorDreamingCycleRows(
    agentId: string,
    scopedCompanyId: string | null,
    contextUser: UserInfo,
    rv: RunView,
): Promise<Array<Pick<MJAIAgentLearningCycleEntity, 'ID' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>>> {
    const companyClause = scopedCompanyId
        ? ` AND [CompanyID] = '${EscapeSQLString(scopedCompanyId)}'`
        : ' AND [CompanyID] IS NULL';
    const lastCycleRes = await rv.RunView<
        Pick<MJAIAgentLearningCycleEntity, 'ID' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>
    >(
        {
            EntityName: LEARNING_CYCLES_ENTITY,
            Fields: ['ID', 'EndedAt', 'StartedAt', 'AgentSummary'],
            ExtraFilter: `[AgentID] = '${EscapeSQLString(agentId)}' AND [CycleType] = 'Dreaming' AND [Status] = 'Complete'${companyClause}`,
            OrderBy: '[StartedAt] DESC',
            MaxRows: PRIOR_DREAMING_PROGRESS_SCAN_ROWS,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!lastCycleRes.Success) {
        throw new Error(
            `CanonDreamingCycleService: failed checking prior dreaming cycles for agent '${agentId}': ${lastCycleRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return lastCycleRes.Results ?? [];
}

/** Creates an `'In-Progress'` Dreaming row in `MJ: AI Agent Learning Cycles` with cancellation recheck (Astra R3-M4). */
export async function CreateDreamingCycleRow(params: {
    readonly Input: RunDreamingCycleInput;
    readonly StartedAt: Date;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<MJAIAgentLearningCycleEntity> {
    AssertCanonOperationNotAborted(params.Input.AbortSignal, 'CanonDreamingCycleService');
    const cycleEntity = await params.Provider.GetEntityObject<MJAIAgentLearningCycleEntity>(
        LEARNING_CYCLES_ENTITY,
        params.ContextUser,
    );
    AssertCanonOperationNotAborted(params.Input.AbortSignal, 'CanonDreamingCycleService');
    cycleEntity.NewRecord();
    cycleEntity.AgentID = params.Input.AgentID;
    cycleEntity.CompanyID = params.Input.CompanyID ?? null;
    cycleEntity.ExecutedByAgentRunID = params.Input.ExecutedByAgentRunID ?? null;
    cycleEntity.CycleType = 'Dreaming';
    cycleEntity.Status = 'In-Progress';
    cycleEntity.StartedAt = params.StartedAt;
    cycleEntity.ProposalsGenerated = 0;
    cycleEntity.ProposalsVerified = 0;
    cycleEntity.ProposalsApplied = 0;
    cycleEntity.TotalCostUSD = 0;
    if (!(await cycleEntity.Save())) {
        throw new Error(
            `Failed creating Dreaming learning cycle row: ${cycleEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return cycleEntity;
}

/**
 * Atomically persists a dreaming candidate proposal, optional `'Create Note'` Pending target note
 * (ONLY when D61 approves offering — Opus R3-H3), and `InitialFalsifierVerification` inside one
 * ledger transaction with ClaimHash serialization (Astra R3-C1,H8,H9,M4,M10).
 */
export async function PersistDreamingProposalToLedger(params: {
    readonly Input: RunDreamingCycleInput;
    readonly Sample: DreamingSamplePair;
    readonly Candidate: DreamSynthesizedCandidate;
    readonly MergedSources: readonly CanonProposalSourceInput[];
    readonly TrustVerdict: MonotonicTrustCeilingVerdict;
    readonly ClaimHash: string;
    readonly CycleID: string | null;
    readonly ProposingModelID: string | null;
    readonly SynthesizerPromptRunID: string | null;
    readonly FalsifierResult: {
        readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
        readonly Critique: string;
        readonly GateProbability: number;
        readonly FalsifierPromptRunID: string | null;
        readonly FalsifierModelID: string;
    } | null;
    readonly CandidatePromptRunIDs: readonly string[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<
    | {
          readonly SkippedDuplicate: true;
          readonly SkipReason?: string;
          readonly ProposalID: null;
          readonly AuthoritativeTrustVerdict: null;
          readonly IsAwaitingApproval: false;
      }
    | {
          readonly SkippedDuplicate: false;
          readonly ProposalID: string;
          readonly AuthoritativeTrustVerdict: MonotonicTrustCeilingVerdict;
          readonly IsAwaitingApproval: boolean;
      }
> {
    const generatorMetadata: ProposalJsonObject = {
        service: 'CanonDreamingCycleService',
        promptRunIds: [...params.CandidatePromptRunIDs],
        synthesizerPromptRunId: params.SynthesizerPromptRunID,
        falsifierPromptRunId: params.FalsifierResult?.FalsifierPromptRunID ?? null,
        falsifierModelId: params.FalsifierResult?.FalsifierModelID ?? null,
    };

    const backedNoteIds = Array.from(
        new UUIDSet(
            params.MergedSources.filter(
                (s): s is Extract<CanonProposalSourceInput, { Kind: 'Note' }> => s.Kind === 'Note',
            ).map((s) => s.NoteID),
        ),
    );
    if (params.Candidate.ProposalType === 'Supersede Notes' && backedNoteIds.length === 0) {
        return {
            SkippedDuplicate: true,
            SkipReason: 'Skipped: Supersede Notes candidate has zero backed source notes.',
            ProposalID: null,
            AuthoritativeTrustVerdict: null,
            IsAwaitingApproval: false,
        };
    }

    let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
    try {
        const effectivePayload: ProposalJsonObject = {
            ...params.Candidate.ProposedPayload,
            ...(params.Candidate.ProposalType === 'Supersede Notes' ? { supersededNoteIds: backedNoteIds } : {}),
            promptRunIds: [...params.CandidatePromptRunIDs],
        };
        recorded = await RecordCanonProposal(
            {
                ProposalType: params.Candidate.ProposalType,
                SamplerStrategy: params.Sample.SamplerStrategy,
                Title: params.Candidate.Title,
                Claim: params.Candidate.Claim,
                Rationale: params.Candidate.Rationale,
                ProblemKey: params.Candidate.ProblemKey,
                TestablePrediction: params.Candidate.TestablePrediction ?? null,
                ClaimHash: params.ClaimHash,
                LearningCycleID: params.CycleID,
                TargetAgentID: params.Input.AgentID,
                UserID: params.Input.UserID?.trim() || params.ContextUser.ID,
                CompanyID: params.Input.CompanyID ?? null,
                GraphID: null,
                AppliedNoteID: params.Candidate.AppliedNoteID ?? null,
                AppliedGraphConceptID: params.Candidate.AppliedGraphConceptID ?? null,
                AppliedGraphEdgeID: params.Candidate.AppliedGraphEdgeID ?? null,
                ProposingModelID: params.ProposingModelID,
                GeneratorMetadata: generatorMetadata,
                SourceTrustCeiling: params.TrustVerdict.EffectiveCeiling,
                ProposedPayload: effectivePayload,
                Sources: params.MergedSources,
                RejectOpenDuplicate: true,
                BeforeCreateProposalInTx:
                    params.Candidate.ProposalType === 'Create Note'
                        ? async ({ EffectiveStatus }) => {
                              AssertCanonOperationNotAborted(params.Input.AbortSignal, 'CanonDreamingCycleService');
                              if (EffectiveStatus !== 'Awaiting Approval') {
                                  return;
                              }
                              const noteId = await CreateDreamingPendingTargetNote({
                                  Input: params.Input,
                                  Candidate: params.Candidate,
                                  ContextUser: params.ContextUser,
                                  Provider: params.Provider,
                                  AbortSignal: params.Input.AbortSignal,
                              });
                              return { AppliedNoteID: noteId };
                          }
                        : undefined,
                InitialFalsifierVerification: params.FalsifierResult
                    ? {
                          Verdict: params.FalsifierResult.Verdict,
                          Critique: params.FalsifierResult.Critique,
                          GateProbability: params.FalsifierResult.GateProbability,
                      }
                    : null,
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: 'Review Canon dreaming learning-cycle proposal.',
                    RequestForUserID: params.Input.RequestForUserID ?? null,
                },
            },
            params.ContextUser,
            params.Provider,
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('D68 duplicate rejection') || msg.includes('Duplicate ClaimHash suppression')) {
            return {
                SkippedDuplicate: true,
                SkipReason: msg.includes('D68')
                    ? 'Skipped: D68 previously rejected claim hash.'
                    : 'Skipped: duplicate open proposal already exists for claim hash.',
                ProposalID: null,
                AuthoritativeTrustVerdict: null,
                IsAwaitingApproval: false,
            };
        }
        throw err;
    }

    const authoritativeTrust = EnforceMonotonicSourceTrustCeiling(
        recorded.Proposal.SourceTrustCeiling,
        [{ TrustTier: recorded.Proposal.SourceTrustCeiling }],
    );
    return {
        SkippedDuplicate: false,
        ProposalID: recorded.ProposalID,
        AuthoritativeTrustVerdict: authoritativeTrust,
        IsAwaitingApproval: recorded.Proposal.Status === 'Awaiting Approval',
    };
}
