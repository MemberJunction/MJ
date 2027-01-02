/**
 * @fileoverview Database sampling, Pending note creation, and scope-bounded helper routines
 * for {@link CanonDreamingCycleService}.
 *
 * @module @memberjunction/ai-agents
 */

import { CompositeKey, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AssertCanonOperationNotAborted } from '../canon/CanonGovernanceError';
import { ValidateDreamingNoteEvidenceScope } from './CanonDreamingScopeAndLease';
import {
    EnforceMonotonicSourceTrustCeiling,
    type MonotonicTrustCeilingVerdict,
} from './CanonVerificationRouter';
import {
    BuildEmptyNoNewActivitySampleResult,
    BuildKeysetAfterClause,
    BuildKeysetAtOrBeforeClause,
    CheckDreamingCandidateD61Eligibility,
    CompareScanCursors,
    DidScanCursorAdvance,
    ExtractBoundaryCursorFromRows,
    ExtractMaxCursorFromRows,
    FilterD61EligibleNotePairs,
    FilterSemanticallyMutatedNotesWithRecordChanges,
    HasNonEmptySecondaryScopes,
    IsLegacyCycleNoNewActivity,
    MAX_DREAMING_SAMPLE_ATTEMPTS,
    MaxScanCursor,
    MergeNoteContentHashes,
    RetainUnseenOrChangedSameMsRows,
} from './CanonDreamingD61Screener';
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

export { CheckDreamingCandidateD61Eligibility };

const LEARNING_CYCLES_ENTITY = 'MJ: AI Agent Learning Cycles';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const PRIOR_DREAMING_PROGRESS_SCAN_ROWS = 25; // Bounds prior matching-scope automatic dreaming rows scanned
const MAX_COMPLETED_WINDOW_ADVANCE_PAGES = 10; // Bounds keyset hops past fully-completed/D61-ineligible scan pages in one cycle
const OVERLAP_ANCHOR_NOTE_CAP = 12; // Preceding anchor notes paired across page boundaries so singleton/new tail notes never stall (Astra R4-M1 / Opus R4-M6)
export const MAX_DREAMING_PAGE_SCAN_ROWS = 200; // Caps per-page note window so C(200+12,2)=22,366 stays strictly below V4's 25,000 signature budget (Astra R6-M4 / R7-L3)
const NOTE_SAMPLE_FIELDS = ['ID', 'Type', 'Note', 'Status', 'SourceConversationID', 'AgentID', 'CompanyID', 'UserID', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'SecondaryScopes', '__mj_CreatedAt', '__mj_UpdatedAt'];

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
    // MJ: AI Agent Notes restricts write DML to System (Developer/Integration/UI have CanCreate=false);
    // caller-scoped evidence validation (ValidateDreamingNoteEvidenceScope) has already run before
    // this hook, so persist the Pending non-canonical target note as System.
    const noteWriteUser = await WellKnownUserSource.Instance.GetSystemUserOr(params.Provider, params.ContextUser);
    const note = await params.Provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, noteWriteUser);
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
    readonly CurrentNoteWindowCursor: DreamingScanKeysetCursor | null;
    readonly CurrentRunWindowCursor: DreamingScanKeysetCursor | null;
    readonly CurrentMutationWindowCursor: DreamingScanKeysetCursor | null;
    readonly NextNoteScanCursor: DreamingScanKeysetCursor | null;
    readonly NextRunScanCursor: DreamingScanKeysetCursor | null;
    readonly NextMutationScanCursor: DreamingScanKeysetCursor | null;
    readonly PriorCompletedNoteWatermark: DreamingScanKeysetCursor | null;
    readonly PriorCompletedRunWatermark: DreamingScanKeysetCursor | null;
    readonly PriorCompletedMutationWatermark: DreamingScanKeysetCursor | null;
    readonly MutationPassStartIso?: string | null;
    readonly WindowEndNoteCursor: DreamingScanKeysetCursor | null;
    readonly WindowEndRunCursor: DreamingScanKeysetCursor | null;
    readonly WindowEndMutationCursor: DreamingScanKeysetCursor | null;
    readonly IsMutationPass: boolean;
    readonly WatermarkAdvanced: boolean;
    readonly ResetWindowSignaturesOnPersist: boolean;
    readonly NotesLimitHit: boolean;
    readonly FailedRunsLimitHit: boolean;
    readonly MutationsLimitHit: boolean;
    readonly NoNewActivitySinceLastCycle: boolean;
    readonly NoteContentHashes?: ReadonlyMap<string, string>;
    readonly PriorNoteContentHashes?: ReadonlyMap<string, string>;
    readonly PriorFailedSampleAttempts?: ReadonlyMap<string, number>;
    readonly LedgerMetadataMissing?: boolean;
}

type TimedNoteRow = NoteSampleRow & {
    readonly __mj_CreatedAt?: Date | string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
};
type TimedRunRow = FailedRunRow & {
    readonly __mj_CreatedAt?: Date | string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
};

/**
 * Loads strictly tenant/user/company-scoped agent notes and failed agent runs in deterministic
 * `[__mj_CreatedAt] ASC, [ID] ASC` order using:
 * - Full-precision `DATETIMEOFFSET(7)` / `SameMsIDs` keyset watermarks (`wm`/`rwm`, Opus R5-H2)
 * - Independent durable `__mj_UpdatedAt` mutation watermark (`mwm`/`mc`, Astra R5-H8 / Opus R5-M1)
 * - Batched O(1)-query D61 pre-screening INSIDE the page-traversal loop so ineligible pages
 *   advance cleanly instead of starving later pages (Astra R5-H6,H7 / Opus R5-H1,M2)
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

    // Astra R5-H6: Refuse DB synthesis sampling cleanly at $0 if proposal-ledger metadata is absent.
    if (!HasProposalLedgerEntity(params.Provider)) {
        return {
            ...BuildEmptyNoNewActivitySampleResult(ComputeDreamingSampleFingerprint([], []), scopedUserTag),
            NoNewActivitySinceLastCycle: false,
            LedgerMetadataMissing: true,
        };
    }

    const priorRows = await loadPriorDreamingCycleRows(
        params.AgentID,
        normalizedScopedCompanyId,
        scopedUserTag,
        params.ContextUser,
        rv,
    );
    const initialProgress = ExtractPriorDreamingProgress(priorRows, '', [], [], scopedUserTag);
    const priorNoteWatermark = initialProgress.CompletedNoteWatermark;
    const priorRunWatermark = initialProgress.CompletedRunWatermark;
    const priorMutationWatermark = initialProgress.CompletedMutationWatermark;

    const userScopeClause = normalizedScopedUserId
        ? ` AND ([UserID] = '${EscapeSQLString(normalizedScopedUserId)}' OR [UserID] IS NULL)`
        : ` AND [UserID] IS NULL`;
    const companyScopeClause = normalizedScopedCompanyId
        ? ` AND [CompanyID] = '${EscapeSQLString(normalizedScopedCompanyId)}' AND [PrimaryScopeEntityID] IS NULL`
        : ` AND [CompanyID] IS NULL AND [PrimaryScopeEntityID] IS NULL`;

    const pageScanRows = Math.max(1, Math.min(params.MaxScanRows, MAX_DREAMING_PAGE_SCAN_ROWS));
    const overlapCap = Math.max(1, Math.min(OVERLAP_ANCHOR_NOTE_CAP, Math.max(1, pageScanRows - 1)));
    const isUnscopedNoteRow = (r: TimedNoteRow): boolean =>
        !(r.PrimaryScopeEntityID?.trim()) && !(r.PrimaryScopeRecordID?.trim()) && !HasNonEmptySecondaryScopes(r.SecondaryScopes);
    const agentScopeBase =
        `[AgentID] = '${EscapeSQLString(params.AgentID)}' AND [Status] IN ('Active', 'Provisional')` +
        `${userScopeClause}${companyScopeClause} AND [PrimaryScopeRecordID] IS NULL AND ([SecondaryScopes] IS NULL OR [SecondaryScopes] IN ('', '{}'))`;

    const queryCreationWindow = async (
        noteCursor: DreamingScanKeysetCursor | null,
        runCursor: DreamingScanKeysetCursor | null,
    ) => {
        const anchorQueryPromise = noteCursor
            ? rv.RunView<TimedNoteRow>(
                  {
                      EntityName: AGENT_NOTES_ENTITY,
                      Fields: NOTE_SAMPLE_FIELDS,
                      ExtraFilter: `${agentScopeBase}${BuildKeysetAtOrBeforeClause(noteCursor, '__mj_CreatedAt')}`,
                      OrderBy: '[__mj_CreatedAt] DESC, [ID] DESC',
                      MaxRows: overlapCap,
                      ResultType: 'simple',
                  },
                  params.ContextUser,
              )
            : Promise.resolve({ Success: true, Results: [] as TimedNoteRow[] });

        const [notesRes, runsRes, anchorsRes] = await Promise.all([
            rv.RunView<TimedNoteRow>(
                {
                    EntityName: AGENT_NOTES_ENTITY,
                    Fields: NOTE_SAMPLE_FIELDS,
                    ExtraFilter: `${agentScopeBase}${BuildKeysetAfterClause(noteCursor, '__mj_CreatedAt')}`,
                    OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                    MaxRows: pageScanRows + 1,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
            rv.RunView<TimedRunRow>(
                {
                    EntityName: AGENT_RUNS_ENTITY,
                    Fields: ['ID', 'ErrorMessage', 'Status', '__mj_CreatedAt', '__mj_UpdatedAt'],
                    ExtraFilter:
                        `[AgentID] = '${EscapeSQLString(params.AgentID)}' AND [Status] = 'Failed'` +
                        `${userScopeClause}${companyScopeClause}${BuildKeysetAfterClause(runCursor, '__mj_CreatedAt')}`,
                    OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                    MaxRows: pageScanRows + 1,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
            anchorQueryPromise,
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
        if (!anchorsRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading overlap anchor ${AGENT_NOTES_ENTITY}: ${'ErrorMessage' in anchorsRes ? anchorsRes.ErrorMessage ?? 'unknown error' : 'unknown error'}`,
            );
        }
        const rawNotes = (notesRes.Results ?? []).filter(isUnscopedNoteRow);
        const notesLimitHit =
            rawNotes.length > pageScanRows ||
            (typeof notesRes.TotalRowCount === 'number' && notesRes.TotalRowCount > pageScanRows);
        const boundedNotes = rawNotes.slice(0, pageScanRows);

        const rawRuns = runsRes.Results ?? [];
        const failedRunsLimitHit =
            rawRuns.length > pageScanRows ||
            (typeof runsRes.TotalRowCount === 'number' && runsRes.TotalRowCount > pageScanRows);
        const boundedRuns = rawRuns.slice(0, pageScanRows);
        const anchorNotes = (anchorsRes.Results ?? []).filter(isUnscopedNoteRow).slice(0, overlapCap);
        return { boundedNotes, anchorNotes, notesLimitHit, boundedRuns, failedRunsLimitHit };
    };

    const queryMutationWindow = async (
        mutationCursor: DreamingScanKeysetCursor | null,
        coveredCreationWatermark: DreamingScanKeysetCursor,
    ) => {
        // Opus R8-M1 / Astra R8-M3: Reserve slots for covered same-ms boundary IDs so bulk updates never starve later edits.
        const coveredBoundaryCount = mutationCursor
            ? new UUIDSet([mutationCursor.ID, ...(mutationCursor.SameMsIDs ?? [])]).Size
            : 0;
        const [modRes, anchorRes] = await Promise.all([
            rv.RunView<TimedNoteRow>(
                {
                    EntityName: AGENT_NOTES_ENTITY,
                    Fields: NOTE_SAMPLE_FIELDS,
                    ExtraFilter:
                        `${agentScopeBase} AND [__mj_UpdatedAt] > [__mj_CreatedAt]` +
                        `${BuildKeysetAtOrBeforeClause(coveredCreationWatermark, '__mj_CreatedAt')}` +
                        `${BuildKeysetAfterClause(mutationCursor, '__mj_UpdatedAt')}`,
                    OrderBy: '[__mj_UpdatedAt] ASC, [ID] ASC',
                    MaxRows: pageScanRows + 1 + coveredBoundaryCount,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
            rv.RunView<TimedNoteRow>(
                {
                    EntityName: AGENT_NOTES_ENTITY,
                    Fields: NOTE_SAMPLE_FIELDS,
                    ExtraFilter: `${agentScopeBase}${BuildKeysetAtOrBeforeClause(coveredCreationWatermark, '__mj_CreatedAt')}`,
                    OrderBy: '[__mj_CreatedAt] DESC, [ID] DESC',
                    MaxRows: overlapCap + pageScanRows,
                    ResultType: 'simple',
                },
                params.ContextUser,
            ),
        ]);
        if (!modRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed querying mutated ${AGENT_NOTES_ENTITY}: ${modRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        if (!anchorRes.Success) {
            throw new Error(
                `CanonDreamingCycleService: failed loading mutation anchors from ${AGENT_NOTES_ENTITY}: ${anchorRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const rawMod = RetainUnseenOrChangedSameMsRows(
            (modRes.Results ?? []).filter(isUnscopedNoteRow),
            mutationCursor,
            trackedNoteContentHashes,
        );
        const mutationsLimitHit = rawMod.length > pageScanRows;
        const boundedMod = rawMod.slice(0, pageScanRows);
        const anchorNotes = (anchorRes.Results ?? []).filter(isUnscopedNoteRow);
        return { boundedNotes: boundedMod, anchorNotes, mutationsLimitHit };
    };

    const evaluateWindowWithD61 = async (
        boundedNotes: readonly TimedNoteRow[],
        anchorNotes: readonly TimedNoteRow[],
        boundedRuns: readonly TimedRunRow[],
        usePriorSignatures: boolean,
        mutationContentDedup = false,
    ) => {
        const allWindowNotes = [...anchorNotes, ...boundedNotes];
        const maxPairScan = Math.max(
            params.MaxSamples * 4,
            allWindowNotes.length * allWindowNotes.length,
        );
        const notePairs = BuildDistantNotePairs(boundedNotes, maxPairScan, anchorNotes);
        const failedClusters: DreamingSamplePair[] = [];
        const fp = ComputeDreamingSampleFingerprint(allWindowNotes, boundedRuns);
        const liveSigs = new Set<string>();
        for (const s of [...notePairs, ...failedClusters]) {
            liveSigs.add(HashDreamingSampleSignature(s));
        }
        const progress = ExtractPriorDreamingProgress(priorRows, fp, boundedNotes, boundedRuns, scopedUserTag);
        const failedAttempts = progress.FailedSampleAttempts;
        // Opus R6-H1 / Astra R6-M2 / Opus R7-M4: Filter completed signatures AND pairs that hit the
        // 3-attempt failure cap so one bad note never permanently starves healthy pairs!
        const doneSet = mutationContentDedup
            ? new Set<string>([
                  ...(usePriorSignatures ? progress.CompletedSampleHashes : []),
                  ...progress.HistoricalCompletedSignatures,
              ])
            : usePriorSignatures
              ? progress.CompletedSampleHashes
              : new Set<string>();
        const isDone = (s: DreamingSamplePair): boolean => {
            const sig = HashDreamingSampleSignature(s);
            if ((failedAttempts.get(sig) ?? 0) >= MAX_DREAMING_SAMPLE_ATTEMPTS) return true;
            return doneSet.has(sig) || (!mutationContentDedup && doneSet.has(HashDreamingSampleKey(s.Key)));
        };
        const shortCircuitAll = !mutationContentDedup && usePriorSignatures && progress.AllCompleted;
        // Sort 0-attempt healthy pairs BEFORE previously-failed retries so flaky notes don't starve fresh pairs.
        const pendingNotes = shortCircuitAll
            ? []
            : notePairs
                  .filter((p) => !isDone(p))
                  .sort(
                      (a, b) =>
                          (failedAttempts.get(HashDreamingSampleSignature(a)) ?? 0) -
                          (failedAttempts.get(HashDreamingSampleSignature(b)) ?? 0),
                  );
        const pendingRuns = shortCircuitAll ? [] : failedClusters.filter((c) => !isDone(c));

        const d61Filtered = await FilterD61EligibleNotePairs({
            PendingPairs: pendingNotes,
            AllWindowNotes: allWindowNotes,
            MaxSamples: params.MaxSamples,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
        });
        return {
            allWindowNotes,
            notePairs,
            failedClusters,
            fp,
            liveSigs,
            progress,
            pendingNotes,
            pendingRuns,
            d61Selected: d61Filtered.Selected,
            remainingEligibleCount: d61Filtered.EligibleCount + pendingRuns.length,
        };
    };

    // 1. If an in-progress mutation pass was suspended across cycles, finish it first (Opus R5-M1)!
    let effectiveCompletedNoteWatermark = priorNoteWatermark;
    let effectiveCompletedRunWatermark = priorRunWatermark;
    let effectiveCompletedMutationWatermark = priorMutationWatermark;
    let trackedNoteContentHashes: Map<string, string> = new Map(initialProgress.NoteContentHashes);

    const runMutationPass = async (
        startMutationCursor: DreamingScanKeysetCursor | null,
        coveredCreationWatermark: DreamingScanKeysetCursor,
        resumePriorSignatures: boolean,
    ): Promise<DreamingDatabaseSampleResult | null> => {
        // Astra R11-M7: Preserve original mutation-pass lower bound across pages & separate invocations until pass completes!
        const passStartIso = initialProgress.MutationPassStartIso ?? priorMutationWatermark?.CreatedAtIso ?? startMutationCursor?.CreatedAtIso ?? null;
        const capMutationAnchors = (pool: readonly TimedNoteRow[], changed: readonly TimedNoteRow[]): TimedNoteRow[] => {
            const changedIds = new UUIDSet(changed.map((n) => n.ID));
            return pool.filter((a) => !changedIds.Has(a.ID)).slice(0, overlapCap);
        };
        let curMutCursor = startMutationCursor;
        let resetSigs = !resumePriorSignatures;
        let modWindow = await queryMutationWindow(curMutCursor, coveredCreationWatermark);
        let changedModNotes = await FilterSemanticallyMutatedNotesWithRecordChanges({
            Notes: modWindow.boundedNotes, PriorHashes: trackedNoteContentHashes, SinceIso: passStartIso,
            ContextUser: params.ContextUser, Provider: params.Provider,
        });
        let evaluated = await evaluateWindowWithD61(changedModNotes, capMutationAnchors(modWindow.anchorNotes, changedModNotes), [], !resetSigs, true);
        let hops = 0;
        while (evaluated.remainingEligibleCount === 0 && modWindow.boundedNotes.length > 0 && hops < MAX_COMPLETED_WINDOW_ADVANCE_PAGES) {
            const hopMutCursor = MaxScanCursor(curMutCursor, ExtractBoundaryCursorFromRows(modWindow.boundedNotes, '__mj_UpdatedAt'));
            if (!DidScanCursorAdvance(hopMutCursor, curMutCursor)) break;
            trackedNoteContentHashes = MergeNoteContentHashes(trackedNoteContentHashes, modWindow.boundedNotes);
            if (!modWindow.mutationsLimitHit) {
                effectiveCompletedMutationWatermark = MaxScanCursor(effectiveCompletedMutationWatermark, hopMutCursor);
                return null;
            }
            curMutCursor = hopMutCursor;
            resetSigs = true;
            modWindow = await queryMutationWindow(curMutCursor, coveredCreationWatermark);
            changedModNotes = await FilterSemanticallyMutatedNotesWithRecordChanges({
                Notes: modWindow.boundedNotes, PriorHashes: trackedNoteContentHashes, SinceIso: passStartIso,
                ContextUser: params.ContextUser, Provider: params.Provider,
            });
            evaluated = await evaluateWindowWithD61(changedModNotes, capMutationAnchors(modWindow.anchorNotes, changedModNotes), [], false, true);
            hops++;
        }

        if (evaluated.remainingEligibleCount === 0) {
            const endMut = MaxScanCursor(curMutCursor, ExtractBoundaryCursorFromRows(modWindow.boundedNotes, '__mj_UpdatedAt'));
            if (endMut) {
                if (!modWindow.mutationsLimitHit) {
                    effectiveCompletedMutationWatermark = MaxScanCursor(effectiveCompletedMutationWatermark, endMut);
                }
                trackedNoteContentHashes = MergeNoteContentHashes(trackedNoteContentHashes, modWindow.boundedNotes);
            }
            // Astra R12-M5 / Opus R12-M1: Return empty-sample partial checkpoint when bounded hops exhaust on ineligible mutations.
            if (modWindow.mutationsLimitHit && endMut && DidScanCursorAdvance(endMut, startMutationCursor)) {
                return {
                    Samples: [], RemainingUnprocessedCount: 0, ContentFingerprint: evaluated.fp, ScopedUserTag: scopedUserTag,
                    PriorCompletedSignatures: [], LiveSampleSignatures: new Set<string>(),
                    CurrentNoteWindowCursor: null, CurrentRunWindowCursor: null, CurrentMutationWindowCursor: curMutCursor,
                    NextNoteScanCursor: null, NextRunScanCursor: null, NextMutationScanCursor: endMut,
                    PriorCompletedNoteWatermark: effectiveCompletedNoteWatermark, PriorCompletedRunWatermark: effectiveCompletedRunWatermark,
                    PriorCompletedMutationWatermark: effectiveCompletedMutationWatermark, MutationPassStartIso: passStartIso,
                    WindowEndNoteCursor: effectiveCompletedNoteWatermark, WindowEndRunCursor: effectiveCompletedRunWatermark,
                    WindowEndMutationCursor: endMut, IsMutationPass: true, WatermarkAdvanced: true, ResetWindowSignaturesOnPersist: true,
                    NotesLimitHit: false, FailedRunsLimitHit: false, MutationsLimitHit: true, NoNewActivitySinceLastCycle: false,
                    NoteContentHashes: new Map(trackedNoteContentHashes), PriorNoteContentHashes: new Map(trackedNoteContentHashes),
                    PriorFailedSampleAttempts: evaluated.progress.FailedSampleAttempts,
                };
            }
            return null;
        }

        const mergedMutBoundary = MaxScanCursor(curMutCursor, ExtractBoundaryCursorFromRows(modWindow.boundedNotes, '__mj_UpdatedAt'));
        const windowEndMut = MaxScanCursor(effectiveCompletedMutationWatermark, mergedMutBoundary);
        const nextMutCursor = modWindow.mutationsLimitHit ? mergedMutBoundary : null;
        const watermarkAdvanced = DidScanCursorAdvance(effectiveCompletedMutationWatermark, priorMutationWatermark) || DidScanCursorAdvance(curMutCursor, startMutationCursor);
        const selected = SelectBalancedDreamingSamples(evaluated.d61Selected, [], params.MaxSamples);
        const priorHashesForWindow = new Map(trackedNoteContentHashes);
        const nextNoteHashes = MergeNoteContentHashes(trackedNoteContentHashes, modWindow.boundedNotes);
        return {
            Samples: selected, RemainingUnprocessedCount: evaluated.remainingEligibleCount, ContentFingerprint: evaluated.fp, ScopedUserTag: scopedUserTag,
            PriorCompletedSignatures: resetSigs ? [] : Array.from(evaluated.progress.CompletedSampleHashes), LiveSampleSignatures: evaluated.liveSigs,
            CurrentNoteWindowCursor: null, CurrentRunWindowCursor: null, CurrentMutationWindowCursor: curMutCursor,
            NextNoteScanCursor: null, NextRunScanCursor: null, NextMutationScanCursor: nextMutCursor,
            PriorCompletedNoteWatermark: effectiveCompletedNoteWatermark, PriorCompletedRunWatermark: effectiveCompletedRunWatermark,
            PriorCompletedMutationWatermark: effectiveCompletedMutationWatermark, MutationPassStartIso: passStartIso,
            WindowEndNoteCursor: effectiveCompletedNoteWatermark, WindowEndRunCursor: effectiveCompletedRunWatermark, WindowEndMutationCursor: windowEndMut,
            IsMutationPass: true, WatermarkAdvanced: watermarkAdvanced, ResetWindowSignaturesOnPersist: resetSigs,
            NotesLimitHit: false, FailedRunsLimitHit: false, MutationsLimitHit: modWindow.mutationsLimitHit, NoNewActivitySinceLastCycle: false,
            NoteContentHashes: nextNoteHashes, PriorNoteContentHashes: priorHashesForWindow,
            PriorFailedSampleAttempts: evaluated.progress.FailedSampleAttempts,
        };
    };

    if (initialProgress.MutationScanCursor && priorNoteWatermark) {
        const resumedMut = await runMutationPass(initialProgress.MutationScanCursor, priorNoteWatermark, true);
        if (resumedMut) {
            return resumedMut;
        }
    }

    // 2. Normal creation-order progression starting from active window cursor or completed watermark.
    let currentNoteCursor = initialProgress.NoteScanCursor ?? priorNoteWatermark;
    let currentRunCursor = initialProgress.RunScanCursor ?? priorRunWatermark;
    const movedPastCompletedWatermark =
        initialProgress.NoteScanCursor === null && priorNoteWatermark !== null;
    let resetWindowSignatures = movedPastCompletedWatermark;

    let windowData = await queryCreationWindow(currentNoteCursor, currentRunCursor);
    if (
        IsLegacyCycleNoNewActivity({
            PriorNoteWatermark: priorNoteWatermark,
            NoteScanCursor: initialProgress.NoteScanCursor,
            PriorContentFingerprint: initialProgress.PriorContentFingerprint,
            LastCycleEndedAtIso: initialProgress.LastCycleEndedAtIso,
            BoundedNotes: windowData.boundedNotes,
            BoundedRunsCount: windowData.boundedRuns.length,
            NotesLimitHit: windowData.notesLimitHit,
        })
    ) {
        return BuildEmptyNoNewActivitySampleResult(
            ComputeDreamingSampleFingerprint(windowData.boundedNotes, []),
            scopedUserTag,
        );
    }
    let evaluated = await evaluateWindowWithD61(
        windowData.boundedNotes,
        windowData.anchorNotes,
        windowData.boundedRuns,
        !resetWindowSignatures,
    );

    // Track max __mj_UpdatedAt seen across scanned notes so mwm starts cleanly after initial history.
    let maxObservedUpdatedCursor = MaxScanCursor(
        effectiveCompletedMutationWatermark,
        ExtractMaxCursorFromRows(windowData.boundedNotes, '__mj_UpdatedAt'),
    );

    // Astra R5-H7 / Opus R5-H1: Advance cleanly past pages with ZERO D61-eligible pending pairs
    // (skip when evaluated.progress.AllCompleted is already true on a legacy/V4 completed window).
    let advanceHops = 0;
    while (
        !evaluated.progress.AllCompleted &&
        evaluated.remainingEligibleCount === 0 &&
        (windowData.boundedNotes.length > 0 || windowData.boundedRuns.length > 0) &&
        advanceHops < MAX_COMPLETED_WINDOW_ADVANCE_PAGES
    ) {
        const pageEndNote = MaxScanCursor(
            currentNoteCursor,
            ExtractBoundaryCursorFromRows(windowData.boundedNotes, '__mj_CreatedAt'),
        );
        const pageEndRun = MaxScanCursor(
            currentRunCursor,
            ExtractBoundaryCursorFromRows(windowData.boundedRuns, '__mj_CreatedAt'),
        );
        const nextWmNote = MaxScanCursor(effectiveCompletedNoteWatermark, pageEndNote);
        const nextWmRun = MaxScanCursor(effectiveCompletedRunWatermark, pageEndRun);
        const noteMoved = DidScanCursorAdvance(nextWmNote, effectiveCompletedNoteWatermark);
        const runMoved = DidScanCursorAdvance(nextWmRun, effectiveCompletedRunWatermark);
        effectiveCompletedNoteWatermark = nextWmNote;
        effectiveCompletedRunWatermark = nextWmRun;
        trackedNoteContentHashes = MergeNoteContentHashes(trackedNoteContentHashes, windowData.boundedNotes);
        maxObservedUpdatedCursor = MaxScanCursor(
            maxObservedUpdatedCursor,
            ExtractMaxCursorFromRows(windowData.boundedNotes, '__mj_UpdatedAt'),
        );
        // Opus R8-H1 / R9-#2 / Astra R8-M2: Preserve prior mwm during creation-page hops so older unscanned edits are never skipped.
        effectiveCompletedMutationWatermark =
            effectiveCompletedMutationWatermark ?? (priorNoteWatermark ? null : maxObservedUpdatedCursor);

        if (!windowData.notesLimitHit && !windowData.failedRunsLimitHit) {
            break;
        }
        // Opus R7-L8: Also advance note cursor when failedRunsLimitHit triggers a page hop so covered notes aren't re-billed.
        const hopNoteCursor = (windowData.notesLimitHit || windowData.failedRunsLimitHit) && pageEndNote ? pageEndNote : currentNoteCursor;
        const hopRunCursor = windowData.failedRunsLimitHit && pageEndRun ? pageEndRun : currentRunCursor;
        if (
            !DidScanCursorAdvance(hopNoteCursor, currentNoteCursor) &&
            !DidScanCursorAdvance(hopRunCursor, currentRunCursor) &&
            !noteMoved &&
            !runMoved
        ) {
            break;
        }
        currentNoteCursor = hopNoteCursor;
        currentRunCursor = hopRunCursor;
        resetWindowSignatures = true;
        windowData = await queryCreationWindow(currentNoteCursor, currentRunCursor);
        evaluated = await evaluateWindowWithD61(
            windowData.boundedNotes,
            windowData.anchorNotes,
            windowData.boundedRuns,
            false,
        );
        advanceHops++;
    }

    // 3. Always check independent durable mutation cursor (mwm) whenever creation scan has no eligible work
    //    AND a prior covered watermark exists (or even if mutations occurred while backlog was quiet)!
    //    Notice: if a previous cycle didn't record mwm yet (legacy V4 tag), anchor mwm at LastCycleEndedAtIso
    //    so edits since then are captured, or initialize mwm from maxObservedUpdatedCursor once first scan finishes.
    if (evaluated.remainingEligibleCount === 0 && effectiveCompletedNoteWatermark) {
        const effectiveMutStart: DreamingScanKeysetCursor | null =
            effectiveCompletedMutationWatermark ??
            (initialProgress.LastCycleEndedAtIso
                ? { CreatedAtIso: initialProgress.LastCycleEndedAtIso, ID: '00000000-0000-0000-0000-000000000000' }
                : null);
        if (effectiveMutStart) {
            const mutPass = await runMutationPass(effectiveMutStart, effectiveCompletedNoteWatermark, false);
            if (mutPass) {
                return mutPass;
            }
        }
    }

    const { boundedNotes, notesLimitHit, boundedRuns, failedRunsLimitHit } = windowData;
    const mergedEndNote = MaxScanCursor(currentNoteCursor, ExtractBoundaryCursorFromRows(boundedNotes, '__mj_CreatedAt'));
    const mergedEndRun = MaxScanCursor(currentRunCursor, ExtractBoundaryCursorFromRows(boundedRuns, '__mj_CreatedAt'));
    const windowEndNoteCursor = MaxScanCursor(effectiveCompletedNoteWatermark, mergedEndNote);
    const windowEndRunCursor = MaxScanCursor(effectiveCompletedRunWatermark, mergedEndRun);
    const windowEndMutationCursor = effectiveCompletedMutationWatermark ?? maxObservedUpdatedCursor;
    const priorHashesForWindow = new Map(trackedNoteContentHashes);
    const nextNoteHashes = MergeNoteContentHashes(trackedNoteContentHashes, boundedNotes);

    const watermarkAdvanced =
        DidScanCursorAdvance(effectiveCompletedNoteWatermark, priorNoteWatermark) ||
        DidScanCursorAdvance(effectiveCompletedRunWatermark, priorRunWatermark) ||
        DidScanCursorAdvance(effectiveCompletedMutationWatermark, priorMutationWatermark);

    // Astra R6-H7 / Opus R7-L8: Always merge SameMsIDs across pages sharing a millisecond, and advance
    // note cursor when failedRunsLimitHit advances the window so completed note pairs aren't re-billed.
    const nextNoteCursor = notesLimitHit || failedRunsLimitHit ? mergedEndNote : null;
    const nextRunCursor = failedRunsLimitHit ? mergedEndRun : null;
    const carriedSignatures = resetWindowSignatures ? [] : Array.from(evaluated.progress.CompletedSampleHashes);

    const buildBaseResult = (overrides: Partial<DreamingDatabaseSampleResult>): DreamingDatabaseSampleResult => ({
        Samples: [],
        RemainingUnprocessedCount: 0,
        ContentFingerprint: evaluated.fp,
        ScopedUserTag: scopedUserTag,
        PriorCompletedSignatures: carriedSignatures,
        LiveSampleSignatures: evaluated.liveSigs,
        CurrentNoteWindowCursor: null,
        CurrentRunWindowCursor: null,
        CurrentMutationWindowCursor: null,
        NextNoteScanCursor: nextNoteCursor,
        NextRunScanCursor: nextRunCursor,
        NextMutationScanCursor: null,
        PriorCompletedNoteWatermark: effectiveCompletedNoteWatermark,
        PriorCompletedRunWatermark: effectiveCompletedRunWatermark,
        PriorCompletedMutationWatermark: effectiveCompletedMutationWatermark,
        WindowEndNoteCursor: windowEndNoteCursor,
        WindowEndRunCursor: windowEndRunCursor,
        WindowEndMutationCursor: windowEndMutationCursor,
        IsMutationPass: false,
        WatermarkAdvanced: watermarkAdvanced,
        ResetWindowSignaturesOnPersist: resetWindowSignatures,
        NotesLimitHit: notesLimitHit,
        FailedRunsLimitHit: failedRunsLimitHit,
        MutationsLimitHit: false,
        NoNewActivitySinceLastCycle: false,
        NoteContentHashes: nextNoteHashes,
        PriorNoteContentHashes: priorHashesForWindow,
        PriorFailedSampleAttempts: evaluated.progress.FailedSampleAttempts,
        ...overrides,
    });
    if (evaluated.remainingEligibleCount === 0) {
        const trulyNoNewActivity =
            !watermarkAdvanced &&
            (evaluated.progress.AllCompleted ||
                (boundedNotes.length === 0 && boundedRuns.length === 0 && movedPastCompletedWatermark));
        return buildBaseResult({
            PriorCompletedMutationWatermark: windowEndMutationCursor,
            NoNewActivitySinceLastCycle: trulyNoNewActivity,
        });
    }
    return buildBaseResult({
        Samples: SelectBalancedDreamingSamples(evaluated.d61Selected, evaluated.pendingRuns, params.MaxSamples),
        RemainingUnprocessedCount: evaluated.remainingEligibleCount,
        CurrentNoteWindowCursor: currentNoteCursor,
        CurrentRunWindowCursor: currentRunCursor,
    });
}

async function loadPriorDreamingCycleRows(
    agentId: string,
    scopedCompanyId: string | null,
    scopedUserTag: string,
    contextUser: UserInfo,
    rv: RunView,
): Promise<Array<Pick<MJAIAgentLearningCycleEntity, 'ID' | 'Status' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>>> {
    const companyClause = scopedCompanyId
        ? ` AND [CompanyID] = '${EscapeSQLString(scopedCompanyId)}'`
        : ' AND [CompanyID] IS NULL';
    const baseFilter =
        `[AgentID] = '${EscapeSQLString(agentId)}' AND [CycleType] = 'Dreaming' ` +
        `AND [Status] IN ('Complete', 'Failed')${companyClause}`;
    // Astra R4-H5 / Opus R4-L4: Filter by scope tag BEFORE MaxRows so other users' cycles cannot
    // displace this scope's progress, and include 'Failed' cycles so completed samples aren't re-billed!
    const scopedRes = await rv.RunView<
        Pick<MJAIAgentLearningCycleEntity, 'ID' | 'Status' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>
    >(
        {
            EntityName: LEARNING_CYCLES_ENTITY,
            Fields: ['ID', 'Status', 'EndedAt', 'StartedAt', 'AgentSummary'],
            ExtraFilter: `${baseFilter} AND [AgentSummary] LIKE '%|u:${EscapeSQLString(scopedUserTag)}|%'`,
            OrderBy: '[StartedAt] DESC',
            MaxRows: PRIOR_DREAMING_PROGRESS_SCAN_ROWS,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!scopedRes.Success) {
        throw new Error(
            `CanonDreamingCycleService: failed checking prior dreaming cycles for agent '${agentId}': ${scopedRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const scopedRows = scopedRes.Results ?? [];
    if (scopedRows.length > 0 || scopedUserTag !== 'shared') {
        return scopedRows;
    }
    // Backward-compatibility fallback for pre-V3 legacy cycles lacking `|u:shared|` tag.
    const legacyRes = await rv.RunView<
        Pick<MJAIAgentLearningCycleEntity, 'ID' | 'Status' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>
    >(
        {
            EntityName: LEARNING_CYCLES_ENTITY,
            Fields: ['ID', 'Status', 'EndedAt', 'StartedAt', 'AgentSummary'],
            ExtraFilter: baseFilter,
            OrderBy: '[StartedAt] DESC',
            MaxRows: PRIOR_DREAMING_PROGRESS_SCAN_ROWS,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!legacyRes.Success) {
        throw new Error(
            `CanonDreamingCycleService: failed checking legacy prior dreaming cycles for agent '${agentId}': ${legacyRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return legacyRes.Results ?? [];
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
    cycleEntity.AgentSummary = params.Input.Samples
        ? '[custom:1]'
        : `[u:${ComputeDreamingUserScopeTag(params.Input.UserID?.trim() || null)}]`;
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
    // Astra R5-C2: Separate supporting evidence (MergedSources) from retirement targets
    // (supersededNoteIds). Only retire source notes whose visibility scope (AgentID, CompanyID,
    // UserID, PrimaryScopeEntityID, PrimaryScopeRecordID) EXACTLY matches the replacement note
    // (including explicit null equality) so user-scoped dreaming NEVER retires shared notes!
    let retirableNoteIds: string[] = [];
    if (params.Candidate.ProposalType === 'Supersede Notes') {
        const targetAgentId = params.Input.AgentID.trim();
        const targetCompanyId = params.Input.CompanyID?.trim() || null;
        const targetUserId = params.Input.UserID?.trim() || null;
        const sameNullableUuid = (a: string | null | undefined, b: string | null | undefined): boolean => {
            const na = a?.trim() || null;
            const nb = b?.trim() || null;
            if (na === null && nb === null) return true;
            if (na === null || nb === null) return false;
            return UUIDsEqual(na, nb);
        };
        for (const noteId of backedNoteIds) {
            if (typeof params.Provider.GetEntityObject !== 'function' || !params.Provider.EntityByName?.(AGENT_NOTES_ENTITY)) {
                continue;
            }
            const loaded = await params.Provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, params.ContextUser);
            if (!(await loaded.InnerLoad(CompositeKey.FromID(noteId)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                continue;
            }
            const scopeCompatible =
                loaded.IsCanonical !== true &&
                sameNullableUuid(loaded.AgentID, targetAgentId) &&
                sameNullableUuid(loaded.CompanyID, targetCompanyId) &&
                sameNullableUuid(loaded.UserID, targetUserId) &&
                !(loaded.PrimaryScopeEntityID?.trim()) &&
                !(loaded.PrimaryScopeRecordID?.trim()) &&
                !HasNonEmptySecondaryScopes(loaded.SecondaryScopes);
            if (scopeCompatible) {
                retirableNoteIds.push(noteId);
            }
        }
        if (retirableNoteIds.length === 0) {
            return {
                SkippedDuplicate: true,
                SkipReason:
                    'Skipped: Supersede Notes candidate has zero scope-compatible source notes to retire (shared or cross-scope notes remain supporting evidence only).',
                ProposalID: null,
                AuthoritativeTrustVerdict: null,
                IsAwaitingApproval: false,
            };
        }
    }

    let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
    try {
        const effectivePayload: ProposalJsonObject = {
            ...params.Candidate.ProposedPayload,
            ...(params.Candidate.ProposalType === 'Supersede Notes' ? { supersededNoteIds: retirableNoteIds } : {}),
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
                UserID: params.Input.UserID?.trim() || null,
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
                // Astra R4-H3: Create the Pending target/replacement note inside the ledger tx for BOTH
                // 'Create Note' AND 'Supersede Notes' so approval always activates a real replacement!
                BeforeCreateProposalInTx:
                    params.Candidate.ProposalType === 'Create Note' ||
                    params.Candidate.ProposalType === 'Supersede Notes'
                        ? async ({ EffectiveStatus }) => {
                              AssertCanonOperationNotAborted(params.Input.AbortSignal, 'CanonDreamingCycleService');
                              if (EffectiveStatus !== 'Awaiting Approval') return;
                              const scopeCheck = await ValidateDreamingNoteEvidenceScope({
                                  Sources: params.MergedSources, TargetAgentID: params.Input.AgentID,
                                  TargetCompanyID: params.Input.CompanyID ?? null, TargetUserID: params.Input.UserID?.trim() || null,
                                  ContextUser: params.ContextUser, Provider: params.Provider,
                              });
                              if (!scopeCheck.Eligible) {
                                  throw new Error(`Dreaming scope validation failed in transaction: ${scopeCheck.Reason}`);
                              }
                              const noteId = await CreateDreamingPendingTargetNote({ Input: params.Input, Candidate: params.Candidate, ContextUser: params.ContextUser, Provider: params.Provider, AbortSignal: params.Input.AbortSignal });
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
