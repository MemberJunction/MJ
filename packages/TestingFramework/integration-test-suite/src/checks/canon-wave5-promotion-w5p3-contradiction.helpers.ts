/**
 * @fileoverview Extracted Slice 5.6 Contradiction Sweep dual-DB integration helpers for `W5P3`
 * (D37, D63, Findings 586, 602, 603, 612, 613, 756).
 *
 * Exercises:
 *  - Top-K vector neighbor selection (`CandidatePairsEvaluated < AllPairsCount`, D63)
 *  - Non-overlapping effective date skip (`EffectiveFrom`/`EffectiveTo`, Finding 612)
 *  - Knowledge Hub `MJ: Application Settings` + persisted `MJ: Audit Logs` run record (Finding 603)
 *  - Rejected `Contradicts` edge skip while concepts are unchanged + atomic replacement after a
 *    concept edit without violating `UQ_GraphEdge` (Finding 602)
 *  - Real `SweepCanonContradictionsAction` authorization (`GRAPH_NOT_FOUND` on unauthorized caller
 *    with zero existence leak) and `INVALID_CONFIGURATION` refusal (Finding 586)
 */

import { CompositeKey, RunView, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { ReviewCanonProposalWithAI } from '@memberjunction/ai-agents';
import '@memberjunction/actions-content-autotag';
import {
    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GraphEngine,
    NeutralGraphNodeLabel,
    PROPOSAL_LEDGER_ENTITY,
    SettleCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJAIPromptRunEntity,
    type MJAuditLogEntity,
    type MJConversationDetailEntity,
    type MJConversationEntity,
    type MJGraphConceptEntity,
    type MJGraphContradictionSweepVerdictEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE } from '@memberjunction/core-entities-server';
import {
    CANON_CONTRADICTION_SWEEP_SETTING_KEYS,
    CONTRADICTION_SWEEP_AUDIT_LOG_TYPE,
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    RunCanonContradictionSweep,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5User,
    GrantWave5GraphPermission,
    type Wave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import { CreateDeterministicReviewerModel } from './canon-wave5-promotion-w5p2.helpers';

const SWEEP_UNRELATED_CONCEPT_COUNT = 4; // 4 unrelated + 2 conflicting + 2 non-overlapping = 8 Approved concepts (28 all-pairs)
const SWEEP_TOP_K = 2; // Top-K neighbor cap proving O(N*K) << O(N^2) in W5P3 Slice 5.6

interface SweepFixtureData {
    readonly Graph: MJGraphEntity;
    readonly ConflictA: MJGraphConceptEntity;
    readonly ConflictB: MJGraphConceptEntity;
    readonly RetiredPolicy: MJGraphConceptEntity;
    readonly SuccessorPolicy: MJGraphConceptEntity;
    readonly Unrelated: readonly MJGraphConceptEntity[];
    readonly Steward: UserInfo;
    readonly UnauthorizedUser: UserInfo;
}

async function createSweepFixture(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<SweepFixtureData> {
    const graph = await CreateWave5Graph(ctx, lookups, `W5P3 Sweep Graph ${suffix}`, tracker);
    const steward = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 Sweep Steward', suffix, tracker);
    const unauthorizedUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'W5P3 Sweep Unauth', suffix, tracker);
    await GrantWave5GraphPermission(ctx, graph.ID, steward.ID, 'Approve', tracker);

    const conflictA = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Refund Window 14d ${suffix}`,
            Description: 'Standard refunds are permitted within 14 calendar days.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const conflictB = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Refund Window 60d ${suffix}`,
            Description: 'Standard refunds are permitted up to 60 calendar days.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    const retiredPolicy = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Retired Fee Cap 2025 ${suffix}`,
            Description: 'Legacy 2025 fee cap policy of 2 percent.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    retiredPolicy.EffectiveFrom = new Date('2025-01-01T00:00:00Z');
    retiredPolicy.EffectiveTo = new Date('2025-12-31T00:00:00Z');
    Assert(await retiredPolicy.Save(), `Finding 612: failed setting effective dates on retiredPolicy: ${retiredPolicy.LatestResult?.CompleteMessage ?? ''}`);

    const successorPolicy = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 Successor Fee Cap 2026 ${suffix}`,
            Description: 'Updated 2026 fee cap policy of 5 percent.',
            Status: 'Approved',
            Origin: 'Declared',
        },
        tracker,
    );
    successorPolicy.EffectiveFrom = new Date('2026-01-01T00:00:00Z');
    Assert(await successorPolicy.Save(), `Finding 612: failed setting effective dates on successorPolicy: ${successorPolicy.LatestResult?.CompleteMessage ?? ''}`);

    const unrelated: MJGraphConceptEntity[] = [];
    for (let i = 0; i < SWEEP_UNRELATED_CONCEPT_COUNT; i++) {
        unrelated.push(
            await CreateWave5Concept(
                ctx,
                lookups,
                {
                    GraphID: graph.ID,
                    ConceptTypeID: lookups.TermConceptTypeID,
                    Name: `W5P3 Unrelated Term ${i + 1} ${suffix}`,
                    Description: `Unrelated operational term ${i + 1}.`,
                    Status: 'Approved',
                    Origin: 'Declared',
                },
                tracker,
            ),
        );
    }
    await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
    return { Graph: graph, ConflictA: conflictA, ConflictB: conflictB, RetiredPolicy: retiredPolicy, SuccessorPolicy: successorPolicy, Unrelated: unrelated, Steward: steward, UnauthorizedUser: unauthorizedUser };
}

function createSweepProviders(
    fixture: SweepFixtureData,
    lookups: Wave5Lookups,
    judgeOptions?: { NextPromptRunID?: string | null },
): {
    readonly NeighborFinder: ICanonContradictionNeighborFinder;
    readonly Judge: ICanonContradictionJudge;
    readonly JudgedPairKeys: string[];
} {
    const conflictIds = new UUIDSet([fixture.ConflictA.ID, fixture.ConflictB.ID]);
    const temporalIds = new UUIDSet([fixture.RetiredPolicy.ID, fixture.SuccessorPolicy.ID]);
    const judgedPairKeys: string[] = [];
    let droppedForLastQuery = 0;

    const neighborFinder: ICanonContradictionNeighborFinder = {
        FindNearestNeighbors: async (query) => {
            droppedForLastQuery = 0;
            if (UUIDsEqual(query.Concept.ID, fixture.ConflictA.ID)) {
                droppedForLastQuery = 1; // Simulate 1 low-similarity hit filtered out (Finding 603)
                return [{ ConceptID: fixture.ConflictB.ID, Similarity: 0.91 }];
            }
            if (UUIDsEqual(query.Concept.ID, fixture.ConflictB.ID)) {
                return [{ ConceptID: fixture.ConflictA.ID, Similarity: 0.91 }];
            }
            if (UUIDsEqual(query.Concept.ID, fixture.RetiredPolicy.ID)) {
                return [{ ConceptID: fixture.SuccessorPolicy.ID, Similarity: 0.95 }];
            }
            if (UUIDsEqual(query.Concept.ID, fixture.SuccessorPolicy.ID)) {
                return [{ ConceptID: fixture.RetiredPolicy.ID, Similarity: 0.95 }];
            }
            if (UUIDsEqual(query.Concept.ID, fixture.Unrelated[0].ID)) {
                return [{ ConceptID: fixture.Unrelated[1].ID, Similarity: 0.55 }];
            }
            if (UUIDsEqual(query.Concept.ID, fixture.Unrelated[2].ID)) {
                return [{ ConceptID: fixture.Unrelated[3].ID, Similarity: 0.52 }];
            }
            return [];
        },
        ConsumeLastDroppedBySimilarityCount: () => {
            const c = droppedForLastQuery;
            droppedForLastQuery = 0;
            return c;
        },
    };

    const judge: ICanonContradictionJudge = {
        JudgePair: async (req) => {
            judgedPairKeys.push(`${req.ConceptA.ID}|${req.ConceptB.ID}`);
            Assert(
                !(temporalIds.Has(req.ConceptA.ID) && temporalIds.Has(req.ConceptB.ID)),
                'Finding 612: non-overlapping EffectiveFrom/EffectiveTo pair MUST NEVER be sent to judge',
            );
            const isConflicting = conflictIds.Has(req.ConceptA.ID) && conflictIds.Has(req.ConceptB.ID);
            return {
                RawPayload: isConflicting
                    ? { verdict: 'contradicts', confidence: 0.94, reason: 'Refund window specifies 14 days in one policy and 60 days in the other.' }
                    : { verdict: 'unrelated', confidence: 0.9, reason: 'Unrelated operational terms.' },
                CostUSD: 0.001,
                PromptRunID: judgeOptions?.NextPromptRunID ?? null,
                ModelID: lookups.ModelAID,
            };
        },
    };

    return { NeighborFinder: neighborFinder, Judge: judge, JudgedPairKeys: judgedPairKeys };
}

async function verifyActionAndSeededMetadata(
    ctx: IntegrationCheckContext,
    fixture: SweepFixtureData,
): Promise<void> {
    // Findings 586 & 603: verify seeded action, scheduled job (Disabled), audit log type, and Knowledge Hub settings
    await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
    const sweepAction = ActionEngineServer.Instance.Actions.find(
        (a) => (a.Name ?? '').trim().toLowerCase() === 'sweep canon contradictions',
    );
    Assert(Boolean(sweepAction && sweepAction.Status === 'Active'), 'Finding 586: Sweep Canon Contradictions action must be seeded and Active');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const jobRes = await rv.RunView<{ ID: string; Status: string }>(
        { EntityName: 'MJ: Scheduled Jobs', Fields: ['ID', 'Status'], ExtraFilter: `Name = 'Canon Contradiction Sweep'`, ResultType: 'simple' },
        ctx.User,
    );
    Assert(jobRes.Success && (jobRes.Results?.length ?? 0) === 1, 'Finding 586: Canon Contradiction Sweep scheduled job must be seeded');
    AssertEqual(jobRes.Results![0].Status, 'Disabled', 'Finding 586: Canon Contradiction Sweep scheduled job must ship Disabled');

    const settingsRes = await rv.RunView<{ Name: string }>(
        { EntityName: 'MJ: Application Settings', Fields: ['Name'], ExtraFilter: `Name LIKE 'canon.contradictionSweep.%'`, ResultType: 'simple' },
        ctx.User,
    );
    const foundKeys = new Set((settingsRes.Results ?? []).map((r) => r.Name));
    for (const key of Object.values(CANON_CONTRADICTION_SWEEP_SETTING_KEYS)) {
        Assert(foundKeys.has(key), `Finding 603: Knowledge Hub Application Setting '${key}' must be seeded`);
    }

    // Finding 586 / A36: unauthorized caller receives GRAPH_NOT_FOUND without existence leak
    const unauthRes = await ActionEngineServer.Instance.RunAction({
        Action: sweepAction!,
        ContextUser: fixture.UnauthorizedUser,
        Provider: ctx.Provider,
        Filters: [],
        Params: [{ Name: 'GraphName', Type: 'Input', Value: fixture.Graph.Name }],
    });
    if (unauthRes.LogEntryPersisted) {
        await unauthRes.LogEntryPersisted;
    }
    AssertEqual(unauthRes.Success, false, 'Finding 586: unauthorized caller must be refused by SweepCanonContradictionsAction');
    AssertEqual(unauthRes.ResultCode, 'GRAPH_NOT_FOUND', 'Finding 586: unauthorized caller must receive GRAPH_NOT_FOUND');

    // Authorized caller with unknown explicit AI config receives INVALID_CONFIGURATION
    const badConfigRes = await ActionEngineServer.Instance.RunAction({
        Action: sweepAction!,
        ContextUser: fixture.Steward,
        Provider: ctx.Provider,
        Filters: [],
        Params: [
            { Name: 'GraphName', Type: 'Input', Value: fixture.Graph.Name },
            { Name: 'AIConfigurationName', Type: 'Input', Value: 'Nonexistent Sweep AI Config' },
        ],
    });
    if (badConfigRes.LogEntryPersisted) {
        await badConfigRes.LogEntryPersisted;
    }
    AssertEqual(badConfigRes.Success, false, 'Finding 586: unknown explicit AIConfigurationName must fail');
    AssertEqual(badConfigRes.ResultCode, 'INVALID_CONFIGURATION', 'Finding 586: unknown explicit AIConfigurationName must return INVALID_CONFIGURATION');
}

/**
 * Verifies Slice 5.6 end-to-end on SQL Server and PostgreSQL:
 * top-K vector selection, effective-date skip (612), audit log run record (603),
 * rejected-edge skip + post-edit replacement (602), and SweepCanonContradictionsAction (586).
 */
export async function VerifyW5P3Slice56ContradictionSweep(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    const fixture = await createSweepFixture(ctx, lookups, suffix, tracker);
    const judgeOptions: { NextPromptRunID: string | null } = { NextPromptRunID: null };
    const { NeighborFinder, Judge, JudgedPairKeys } = createSweepProviders(fixture, lookups, judgeOptions);

    // Run 1: initial sweep surfaces (conflictA, conflictB), skips non-overlapping (612), writes Audit Log (603)
    const run1 = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    AssertEqual(run1.ApprovedConceptCount, 8, 'Slice 5.6: sweep must load all 8 Approved concepts');
    AssertEqual(run1.AllPairsCount, 28, 'Slice 5.6: 8 Approved concepts have 28 total unordered pairs');
    Assert(
        run1.CandidatePairsEvaluated > 0 && run1.CandidatePairsEvaluated < run1.AllPairsCount,
        `D63: CandidatePairsEvaluated (${run1.CandidatePairsEvaluated}) must be strictly less than AllPairsCount (${run1.AllPairsCount})`,
    );
    AssertEqual(run1.SkippedNonOverlappingEffectiveDatePairs, 1, 'Finding 612: non-overlapping effective-date pair must be skipped before judging');
    AssertEqual(run1.HitsDroppedBySimilarityFloor, 1, 'Finding 603: HitsDroppedBySimilarityFloor must be recorded');
    AssertEqual(run1.StopReason, 'Completed', 'Finding 603: clean sweep must report StopReason=Completed');
    AssertEqual(run1.ContradictionsFound, 1, 'D37: sweep must detect exactly 1 contradiction');
    AssertEqual(run1.Matches.length, 1, 'D37: sweep must return 1 persisted contradiction match');
    AssertEqual(run1.TotalOverlappingNeighborPairs, 3, 'Q5: 3 overlapping neighbor pairs (Conflict, U0-U1, U2-U3)');
    AssertEqual(run1.CoveredNeighborPairsCount, 3, 'Q5: Run 1 must cover all 3 overlapping neighbor pairs');
    AssertEqual(run1.UncoveredNeighborPairsCount, 0, 'Q5: Run 1 must leave 0 uncovered pairs');
    AssertEqual(run1.NeighborPairCoverageRatio, 1, 'Q5: Run 1 coverage ratio must be 1');
    AssertEqual(run1.NewVerdictsPersistedCount, 3, 'Q5 (F1215): Run 1 must persist all 3 pair verdicts into MJ: Graph Contradiction Sweep Verdicts');
    Assert(Boolean(run1.RunAuditLogID), 'Finding 603: sweep must persist an MJ: Audit Logs run record');

    // Q5 / Finding 1215: verify persisted verdicts in DB and verify direct client CRUD is blocked even for Steward
    const rvVerdicts = RunView.FromMetadataProvider(ctx.Provider);
    const storedVerdictsRes = await rvVerdicts.RunView<MJGraphContradictionSweepVerdictEntity>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(fixture.Graph.ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(storedVerdictsRes.Success && (storedVerdictsRes.Results?.length ?? 0) === 3, 'Q5 (F1215): must persist 3 rows in MJ: Graph Contradiction Sweep Verdicts');
    for (const vRow of storedVerdictsRes.Results ?? []) {
        Assert(NormalizeUUID(vRow.ConceptAID) < NormalizeUUID(vRow.ConceptBID), 'Q5: persisted verdict must enforce canonical ConceptAID < ConceptBID');
        Assert(vRow.ConceptAFingerprint.length === 64 && vRow.ConceptBFingerprint.length === 64, 'Q5: verdict fingerprints must be 64-char SHA-256 hashes');
    }
    const forgedVerdict = await ctx.Provider.GetEntityObject<MJGraphContradictionSweepVerdictEntity>(
        CONTRADICTION_SWEEP_VERDICTS_ENTITY,
        fixture.Steward,
    );
    forgedVerdict.NewRecord();
    forgedVerdict.GraphID = fixture.Graph.ID;
    forgedVerdict.ConceptAID = NormalizeUUID(fixture.Unrelated[0].ID) < NormalizeUUID(fixture.Unrelated[2].ID) ? fixture.Unrelated[0].ID : fixture.Unrelated[2].ID;
    forgedVerdict.ConceptBID = NormalizeUUID(fixture.Unrelated[0].ID) < NormalizeUUID(fixture.Unrelated[2].ID) ? fixture.Unrelated[2].ID : fixture.Unrelated[0].ID;
    forgedVerdict.ConceptAFingerprint = 'f'.repeat(64);
    forgedVerdict.ConceptBFingerprint = 'e'.repeat(64);
    forgedVerdict.Verdict = 'Consistent';
    forgedVerdict.Confidence = 0.5;
    const clientSaveOk = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => forgedVerdict.Save());
    AssertEqual(clientSaveOk, false, 'Q5: client CRUD write on MJ: Graph Contradiction Sweep Verdicts must be refused');
    Assert(
        (forgedVerdict.LatestResult?.CompleteMessage ?? '').includes(GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE.slice(0, 40)),
        'Q5: client verdict write refusal must return system-only message',
    );

    // Q5 Done-When Proof: a second sweep over the unchanged graph makes ZERO judge calls!
    const judgedAfterRun1 = JudgedPairKeys.length;
    const run1bUnchanged = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run1bUnchanged.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1bUnchanged.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(JudgedPairKeys.length, judgedAfterRun1, 'Q5: second sweep over unchanged graph MUST make ZERO judge calls');
    AssertEqual(run1bUnchanged.CandidatePairsConsidered, 0, 'Q5: unchanged second sweep must have 0 candidate pairs considered');
    AssertEqual(run1bUnchanged.CandidatePairsEvaluated, 0, 'Q5: unchanged second sweep must evaluate 0 pairs');
    AssertEqual(run1bUnchanged.SkippedExistingPairs, 1, 'Q5: unchanged second sweep must skip 1 existing Contradicts pair');
    AssertEqual(run1bUnchanged.SkippedUnchangedVerdictPairs, 2, 'Q5: unchanged second sweep must skip both persisted Unrelated verdict pairs');
    AssertEqual(run1bUnchanged.NeighborPairCoverageRatio, 1, 'Q5: unchanged second sweep coverage must remain 1');

    // Verify fingerprint invalidation on non-contradiction verdict row (U2, U3): editing U3 Description re-judges ONLY (U2, U3)!
    const u3Edit = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await u3Edit.InnerLoad(CompositeKey.FromID(fixture.Unrelated[3].ID)), 'Q5: Unrelated[3] must load for verdict invalidation test'); // first-pk-ok: MJ: Graph Concepts single PK ID
    u3Edit.Description = 'Amended operational term 4 description triggering Q5 fingerprint invalidation.';
    Assert(await u3Edit.Save(), `Q5: saving Unrelated[3] edit failed: ${u3Edit.LatestResult?.CompleteMessage ?? ''}`);
    const run1cInvalidated = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run1cInvalidated.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1cInvalidated.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(JudgedPairKeys.length, judgedAfterRun1 + 1, 'Q5: fingerprint edit on Unrelated[3] must re-judge ONLY (U2, U3)');
    AssertEqual(run1cInvalidated.SkippedUnchangedVerdictPairs, 1, 'Q5: unchanged (U0, U1) verdict must still be skipped');
    AssertEqual(run1cInvalidated.UpdatedVerdictsCount, 1, 'Q5: existing verdict row must be updated in place');
    // Immediately re-sweeping again makes ZERO judge calls!
    const run1dZeroAgain = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run1dZeroAgain.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1dZeroAgain.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(JudgedPairKeys.length, judgedAfterRun1 + 1, 'Q5: sweep after updated verdict must again make ZERO judge calls');

    // Findings 1342 & 1353: AIConfigurationID invalidation across tiers (Draft vs Strong) + real PromptRun deletion nulling PromptRunID
    const cfgRes = await rvVerdicts.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: AI Configurations',
            Fields: ['ID', 'Name'],
            ExtraFilter: `[Name] IN ('Canon Extraction Draft', '${EscapeSQLString(DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME)}')`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    const strongCfgID = cfgRes.Results?.find((c) => c.Name.trim().toLowerCase() === DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME.toLowerCase())?.ID;
    const draftCfgID = cfgRes.Results?.find((c) => c.Name.trim().toLowerCase() === 'canon extraction draft')?.ID;
    Assert(Boolean(strongCfgID && draftCfgID), 'Finding 1342: seeded Canon Extraction Draft and Strong AI Configurations must exist');

    // Sweep under Draft tier -> re-judges both non-contradiction pairs & records draftCfgID
    const run1eDraft = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        AIConfigurationID: draftCfgID!,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run1eDraft.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1eDraft.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(run1eDraft.CandidatePairsEvaluated, 2, 'Finding 1342: Draft sweep must re-judge Strong verdicts');
    AssertEqual(run1eDraft.UpdatedVerdictsCount, 2, 'Finding 1342: Draft sweep must update both verdict rows in place');

    // Create a real MJ: AI Prompt Runs row to prove Finding 1353 cascade-NULL delete behavior
    const [promptLookup, modelVendorLookup] = await rvVerdicts.RunViews<{ ID?: string; ModelID?: string; VendorID?: string }>(
        [
            { EntityName: 'MJ: AI Prompts', Fields: ['ID'], ExtraFilter: "[Name] = 'Graph Contradiction Detection'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: AI Model Vendors', Fields: ['ModelID', 'VendorID'], MaxRows: 1, ResultType: 'simple' },
        ],
        ctx.User,
    );
    const promptID = promptLookup.Results?.[0]?.ID;
    const promptModelID = modelVendorLookup.Results?.[0]?.ModelID;
    const promptVendorID = modelVendorLookup.Results?.[0]?.VendorID;
    Assert(Boolean(promptID && promptModelID && promptVendorID), 'Finding 1353: seeded AI Prompt and AI Model Vendor required');
    const tempPromptRun = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
    tempPromptRun.NewRecord();
    tempPromptRun.PromptID = promptID!;
    tempPromptRun.ModelID = promptModelID!;
    tempPromptRun.VendorID = promptVendorID!;
    tempPromptRun.RunAt = new Date();
    tempPromptRun.Success = true;
    tempPromptRun.RunType = 'Single';
    Assert(await tempPromptRun.Save(), `Finding 1353: failed creating MJ: AI Prompt Runs row: ${tempPromptRun.LatestResult?.CompleteMessage ?? ''}`);
    const tempPromptRunId = tempPromptRun.ID;
    tracker.Cleanups.push(async () => {
        const pr = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
        if (await pr.InnerLoad(CompositeKey.FromID(tempPromptRunId))) await pr.Delete(); // first-pk-ok: MJ: AI Prompt Runs single PK ID
    });

    // Strong sweep (default AIConfigurationID omitted) MUST NOT reuse Draft verdicts, and stores Strong + PromptRunID
    judgeOptions.NextPromptRunID = tempPromptRunId;
    const run1fStrong = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    judgeOptions.NextPromptRunID = null;
    if (run1fStrong.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1fStrong.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(run1fStrong.CandidatePairsEvaluated, 2, 'Finding 1342: Strong sweep must NOT reuse Draft verdicts');
    AssertEqual(run1fStrong.UpdatedVerdictsCount, 2, 'Finding 1342: Strong sweep must update both rows back to Strong config');

    const postStrongVerdicts = await rvVerdicts.RunView<MJGraphContradictionSweepVerdictEntity>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(fixture.Graph.ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    const linkedVerdictIds = (postStrongVerdicts.Results ?? [])
        .filter((v) => UUIDsEqual(v.PromptRunID, tempPromptRunId))
        .map((v) => v.ID);
    AssertEqual(linkedVerdictIds.length, 2, 'Finding 1353: updated Strong verdicts must reference the created PromptRunID');

    // Delete referenced PromptRun -> spDeleteAIPromptRun must succeed cleanly & null PromptRunID via AllowUpdateAPI=1!
    Assert(await tempPromptRun.Delete(), `Finding 1353: deleting referenced MJ: AI Prompt Runs row failed: ${tempPromptRun.LatestResult?.CompleteMessage ?? ''}`);
    const afterPromptDeleteRes = await rvVerdicts.RunView<MJGraphContradictionSweepVerdictEntity>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(fixture.Graph.ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    for (const vRow of afterPromptDeleteRes.Results ?? []) {
        Assert(!UUIDsEqual(vRow.PromptRunID, tempPromptRunId), 'Finding 1353: deleting PromptRun must null PromptRunID on verdict rows');
    }

    // Immediate Strong re-sweep after PromptRunID nulling still makes 0 judge calls!
    const judgedBeforePromptNullResweep = JudgedPairKeys.length;
    const run1gZeroAfterPrDelete = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run1gZeroAfterPrDelete.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run1gZeroAfterPrDelete.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(JudgedPairKeys.length, judgedBeforePromptNullResweep, 'Finding 1353: re-sweep after PromptRun deletion still skips unchanged verdicts with 0 judge calls');

    // Finding 603: reload and verify persisted MJ: Audit Logs run record
    const auditLog = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
    Assert(await auditLog.InnerLoad(CompositeKey.FromID(run1.RunAuditLogID!)), 'Finding 603: persisted audit log row must load'); // first-pk-ok: MJ: Audit Logs single PK ID
    AssertEqual(auditLog.Status, 'Success', 'Finding 603: clean sweep audit log must have Status=Success');
    Assert(UUIDsEqual(auditLog.RecordID, fixture.Graph.ID), 'Finding 603: audit log RecordID must reference swept graph');
    const auditDetails = JSON.parse(auditLog.Details ?? '{}') as Record<string, unknown>;
    AssertEqual(auditDetails['hitsDroppedBySimilarityFloor'], 1, 'Finding 603: audit Details must record hitsDroppedBySimilarityFloor');
    AssertEqual(auditDetails['skippedNonOverlappingEffectiveDatePairs'], 1, 'Finding 603/612: audit Details must record skippedNonOverlappingEffectiveDatePairs');
    AssertEqual(auditDetails['stopReason'], 'Completed', 'Finding 603: audit Details must record stopReason');
    Assert(
        ctx.Provider.AuditLogTypes?.some((t) => t.Name === CONTRADICTION_SWEEP_AUDIT_LOG_TYPE) ?? false,
        'Finding 603: Graph Contradiction Sweep audit log type must be loaded',
    );
    tracker.Cleanups.push(async () => {
        const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
        if (await al.InnerLoad(CompositeKey.FromID(run1.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
    });

    const match1 = run1.Matches[0];
    tracker.EdgeIDs.push(match1.EdgeID);

    const edge1 = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(await edge1.InnerLoad(CompositeKey.FromID(match1.EdgeID)), 'D37: proposed Contradicts edge must exist in DB'); // first-pk-ok: MJ: Graph Edges single PK ID
    AssertEqual(edge1.Status, 'Proposed', 'D37/FT#8: contradiction sweep edge must be Proposed');
    Assert(UUIDsEqual(edge1.EdgeTypeID, lookups.ContradictsEdgeTypeID), 'D37: edge must use Contradicts edge type');

    const prop1 = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, ctx.User);
    Assert(await prop1.InnerLoad(CompositeKey.FromID(match1.ProposalID)), 'D37: Resolve Graph Contradiction proposal must exist'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(prop1.ProposalType, 'Resolve Graph Contradiction', 'D37: ProposalType must be Resolve Graph Contradiction');
    AssertEqual(prop1.SamplerStrategy, 'Contradiction Sweep', 'D37: SamplerStrategy must be Contradiction Sweep');
    AssertEqual(prop1.Status, 'Awaiting Approval', 'D37: contradiction proposal must be Awaiting Approval');
    Assert(UUIDsEqual(prop1.ProposingModelID, lookups.ModelAID), 'Finding 756: contradiction proposal must persist ProposingModelID');

    const reviewReq = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
    Assert(await reviewReq.InnerLoad(CompositeKey.FromID(match1.ApprovalRequestID)), 'D37: human review request must exist'); // first-pk-ok: MJ: AI Agent Requests single PK ID
    AssertEqual(reviewReq.Status, 'Requested', 'D37: human review request must start in Requested status');
    AssertEqual(reviewReq.RequestForUserID, null, 'D37: contradiction review request must be unassigned');

    // Finding 602 / Decision A67 / Finding 1214:
    //  1) Human steward rejects the contradiction -> Run 2 skips unchanged pair.
    //  2) Touching a non-judge-visible field (__mj_UpdatedAt / Confidence) MUST STILL skip!
    //  3) Editing Description (judge-visible) re-opens the EXACT SAME EdgeID to Proposed,
    //     preserving prior rejection history on the edge (never deleting the Rejected edge).
    const rejectResult = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(
            prop1,
            'Rejected',
            fixture.Steward,
            ctx.Provider,
            { HumanOverruleReason: 'Steward marked non-contradicting for F602/A67 test.' },
        ),
    );
    Assert(rejectResult.Settled, `Finding 602: steward rejection must settle cleanly (${rejectResult.ErrorMessage ?? ''})`);
    const rejectedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(await rejectedEdge.InnerLoad(CompositeKey.FromID(match1.EdgeID)), 'Finding 602: rejected edge must reload'); // first-pk-ok: MJ: Graph Edges single PK ID
    AssertEqual(rejectedEdge.Status, 'Rejected', 'Finding 602: settling contradiction proposal Rejected must mark edge Rejected');

    const judgedBeforeRun2 = JudgedPairKeys.length;
    // Touch a non-judge-visible field (ParentID) to bump __mj_UpdatedAt strictly after rejection
    await new Promise((resolve) => setTimeout(resolve, 40));
    const untouchedJudgeFields = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await untouchedJudgeFields.InnerLoad(CompositeKey.FromID(fixture.ConflictA.ID)), 'A67: conflictA must load for non-judge touch'); // first-pk-ok: MJ: Graph Concepts single PK ID
    untouchedJudgeFields.ParentID = fixture.Unrelated[0].ID;
    Assert(await untouchedJudgeFields.Save(), `A67: failed touching ParentID on conflictA: ${untouchedJudgeFields.LatestResult?.CompleteMessage ?? ''}`);

    const run2 = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run2.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run2.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(run2.SkippedRejectedUnchangedPairs, 1, 'A67 (F1214): touching non-judge field (__mj_UpdatedAt) must NOT re-open Rejected edge');
    AssertEqual(run2.SkippedUnchangedVerdictPairs, 2, 'Q5: unchanged non-contradiction verdicts still skipped across A67 run');
    AssertEqual(run2.ContradictionsFound, 0, 'A67 (F1214): unchanged judge-visible fields must not re-propose contradiction');
    AssertEqual(JudgedPairKeys.length, judgedBeforeRun2, 'Q5/F602: unchanged non-judge field run2 must make ZERO judge calls');

    // Edit conflictA.Description (judge-visible!) -> Run 3 re-opens the EXACT SAME EdgeID in place!
    await new Promise((resolve) => setTimeout(resolve, 40));
    const editableA = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await editableA.InnerLoad(CompositeKey.FromID(fixture.ConflictA.ID)), 'Finding 602: conflictA must load for edit'); // first-pk-ok: MJ: Graph Concepts single PK ID
    editableA.Description = 'Updated rule: standard refunds are strictly limited to 14 calendar days with zero exceptions.';
    Assert(await editableA.Save(), `Finding 602: failed updating conflictA: ${editableA.LatestResult?.CompleteMessage ?? ''}`);

    const run3 = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder,
        Judge,
    });
    if (run3.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(run3.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(run3.SkippedRejectedUnchangedPairs, 0, 'A67: post-edit concept must NOT be skipped as unchanged rejected');
    AssertEqual(run3.ContradictionsFound, 1, 'A67: post-edit sweep must re-open Rejected contradiction edge');
    const match3 = run3.Matches[0];
    Assert(UUIDsEqual(match3.EdgeID, match1.EdgeID), 'A67 (F1214): re-opened Proposed edge MUST keep the exact same EdgeID (never delete Rejected edge)');
    const reopenedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(await reopenedEdge.InnerLoad(CompositeKey.FromID(match3.EdgeID)), 'A67: re-opened Proposed edge must load'); // first-pk-ok: MJ: Graph Edges single PK ID
    AssertEqual(reopenedEdge.Status, 'Proposed', 'A67: re-opened edge must be Proposed');
    const reopenedAttrs = JSON.parse(reopenedEdge.Attributes ?? '{}') as Record<string, unknown>;
    Assert(Array.isArray(reopenedAttrs['priorRejections']) && (reopenedAttrs['priorRejections'] as unknown[]).length >= 1, 'A67 (F1214): re-opened edge must preserve priorRejections history in Attributes');

    // Finding 1230 (A67) & Decision A69 (Finding 1231)
    await verifyExtractionEdgeFingerprintRejection(ctx, lookups, fixture, NeighborFinder, tracker);
    await verifyA69RestrictedContradictionBlanking(ctx, lookups, fixture, suffix, tracker);

    // Finding 1349: transitioning an Approved concept with stored verdicts to Proposed cleans up its verdicts automatically
    const u3Demote = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await u3Demote.InnerLoad(CompositeKey.FromID(fixture.Unrelated[3].ID)), 'Finding 1349: Unrelated[3] must load for demotion test'); // first-pk-ok: MJ: Graph Concepts single PK ID
    u3Demote.Status = 'Proposed';
    Assert(await u3Demote.Save(), `Finding 1349: failed demoting Unrelated[3] to Proposed: ${u3Demote.LatestResult?.CompleteMessage ?? ''}`);
    const staleVerdictsAfterDemote = await rvVerdicts.RunView<{ ID: string }>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            Fields: ['ID'],
            ExtraFilter: `[ConceptAID] = '${EscapeSQLString(fixture.Unrelated[3].ID)}' OR [ConceptBID] = '${EscapeSQLString(fixture.Unrelated[3].ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(staleVerdictsAfterDemote.Success, `Finding 1349: verdict check after demotion failed: ${staleVerdictsAfterDemote.ErrorMessage ?? ''}`);
    AssertEqual(staleVerdictsAfterDemote.Results?.length ?? -1, 0, 'Finding 1349: demoting Approved concept to Proposed must delete its stored verdicts');

    // Finding 1217: direct RunCanonContradictionSweep call by unauthorized user MUST fail closed
    let unauthDirectThrew = false;
    try {
        await RunCanonContradictionSweep({
            GraphID: fixture.Graph.ID,
            ContextUser: fixture.UnauthorizedUser,
            Provider: ctx.Provider,
            TopK: SWEEP_TOP_K,
            NeighborFinder,
            Judge,
        });
    } catch (err: unknown) {
        unauthDirectThrew = /lacks Use permission/i.test(err instanceof Error ? err.message : String(err));
    }
    Assert(unauthDirectThrew, 'Finding 1217: direct RunCanonContradictionSweep must refuse callers lacking Use permission');

    await verifyActionAndSeededMetadata(ctx, fixture);
}

async function verifyExtractionEdgeFingerprintRejection(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    fixture: SweepFixtureData,
    neighborFinder: ICanonContradictionNeighborFinder,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Finding 1230 (A67): extraction-proposed Contradicts edge (created WITHOUT conceptContentFingerprints)
    // gets fingerprints stamped on rejection, skips on unrelated __mj_UpdatedAt touch, and re-opens in place on edit.
    const extractionEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    extractionEdge.NewRecord();
    extractionEdge.GraphID = fixture.Graph.ID;
    extractionEdge.EdgeTypeID = lookups.ContradictsEdgeTypeID;
    extractionEdge.SourceEntityID = lookups.ConceptsEntityID;
    extractionEdge.SourceRecordID = fixture.Unrelated[0].ID;
    extractionEdge.TargetEntityID = lookups.ConceptsEntityID;
    extractionEdge.TargetRecordID = fixture.Unrelated[1].ID;
    extractionEdge.Status = 'Proposed';
    extractionEdge.Origin = 'Inferred';
    extractionEdge.Description = 'Extraction-proposed contradiction without initial fingerprints (F1230).';
    Assert(await extractionEdge.Save(), `Finding 1230: failed creating extraction-proposed Contradicts edge: ${extractionEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(extractionEdge.ID);

    const extEdgeSteward = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', fixture.Steward);
    Assert(await extEdgeSteward.InnerLoad(CompositeKey.FromID(extractionEdge.ID)), 'Finding 1230: extraction edge must load as steward'); // first-pk-ok: MJ: Graph Edges single PK ID
    extEdgeSteward.Status = 'Rejected';
    Assert(
        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => extEdgeSteward.Save()),
        `Finding 1230: steward must be able to reject extraction-proposed edge: ${extEdgeSteward.LatestResult?.CompleteMessage ?? ''}`,
    );
    const extAttrsAfterReject = JSON.parse(extEdgeSteward.Attributes ?? '{}') as Record<string, unknown>;
    const extFps = extAttrsAfterReject['conceptContentFingerprints'] as Record<string, string> | undefined;
    Assert(
        Boolean(extFps && typeof extFps[NormalizeUUID(fixture.Unrelated[0].ID)] === 'string' && typeof extFps[NormalizeUUID(fixture.Unrelated[1].ID)] === 'string'),
        'Finding 1230 (A67): rejecting an extraction-proposed Contradicts edge MUST stamp conceptContentFingerprints on Attributes',
    );

    // Touch non-judge ParentID on Unrelated[0] -> sweep MUST skip (not re-open!)
    const extPairIds = new UUIDSet([fixture.Unrelated[0].ID, fixture.Unrelated[1].ID]);
    const extJudge: ICanonContradictionJudge = {
        JudgePair: async (req) => ({
            RawPayload:
                extPairIds.Has(req.ConceptA.ID) && extPairIds.Has(req.ConceptB.ID)
                    ? { verdict: 'contradicts', confidence: 0.91, reason: 'Updated unrelated concept now conflicts.' }
                    : { verdict: 'unrelated', confidence: 0.9, reason: 'Unrelated.' },
            CostUSD: 0.001,
            PromptRunID: null,
            ModelID: lookups.ModelAID,
        }),
    };
    await new Promise((resolve) => setTimeout(resolve, 40));
    const u0Touch = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await u0Touch.InnerLoad(CompositeKey.FromID(fixture.Unrelated[0].ID)), 'Finding 1230: Unrelated[0] must load for non-judge touch'); // first-pk-ok: MJ: Graph Concepts single PK ID
    u0Touch.ParentID = fixture.Unrelated[2].ID;
    Assert(await u0Touch.Save(), `Finding 1230: failed touching ParentID on Unrelated[0]: ${u0Touch.LatestResult?.CompleteMessage ?? ''}`);

    const extRunSkipped = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder: neighborFinder,
        Judge: extJudge,
    });
    if (extRunSkipped.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(extRunSkipped.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(extRunSkipped.SkippedRejectedUnchangedPairs, 1, 'Finding 1230: non-judge touch on extraction-proposed Rejected edge must STILL skip');
    AssertEqual(extRunSkipped.ContradictionsFound, 0, 'Finding 1230: extraction-proposed Rejected edge must not re-open on __mj_UpdatedAt touch');

    // Edit judge-visible Description on Unrelated[0] -> sweep re-opens exact same extractionEdge.ID!
    const u0Edit = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await u0Edit.InnerLoad(CompositeKey.FromID(fixture.Unrelated[0].ID)), 'Finding 1230: Unrelated[0] must load for judge-visible edit'); // first-pk-ok: MJ: Graph Concepts single PK ID
    u0Edit.Description = 'Edited operational term now contradicting Unrelated Term 2.';
    Assert(await u0Edit.Save(), `Finding 1230: failed editing Description on Unrelated[0]: ${u0Edit.LatestResult?.CompleteMessage ?? ''}`);

    const extRunReopened = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder: neighborFinder,
        Judge: extJudge,
    });
    if (extRunReopened.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(extRunReopened.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(extRunReopened.ContradictionsFound, 1, 'Finding 1230: judge-visible edit must re-open extraction-proposed Rejected edge');
    Assert(UUIDsEqual(extRunReopened.Matches[0].EdgeID, extractionEdge.ID), 'Finding 1230: re-opened extraction edge must keep exact same EdgeID');
}

async function verifyA69RestrictedContradictionBlanking(
    ctx: IntegrationCheckContext,
    lookups: Wave5Lookups,
    fixture: SweepFixtureData,
    suffix: string,
    tracker: Wave5TeardownTracker,
): Promise<void> {
    // Decision A69 (Finding 1231): rejected contradiction proposal referencing a concept the Approve-holder
    // cannot see (private Conversation provenance) STILL counts on read, with Title and Claim blanked.
    const privateConv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
    privateConv.NewRecord();
    privateConv.Name = `W5P3 A69 Private Conv ${suffix}`;
    privateConv.UserID = ctx.User.ID;
    Assert(await privateConv.Save(), `A69: failed creating private conversation: ${privateConv.LatestResult?.CompleteMessage ?? ''}`);
    const privateDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ctx.User);
    privateDetail.NewRecord();
    privateDetail.ConversationID = privateConv.ID;
    privateDetail.UserID = ctx.User.ID;
    privateDetail.Role = 'User';
    privateDetail.Message = 'Confidential executive policy detail hidden from Steward.';
    Assert(await privateDetail.Save(), `A69: failed creating private conversation detail: ${privateDetail.LatestResult?.CompleteMessage ?? ''}`);
    tracker.Cleanups.push(async () => {
        const d = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ctx.User);
        if (await d.InnerLoad(CompositeKey.FromID(privateDetail.ID))) await d.Delete(); // first-pk-ok: MJ: Conversation Details single PK ID
        const c = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
        if (await c.InnerLoad(CompositeKey.FromID(privateConv.ID))) await c.Delete(); // first-pk-ok: MJ: Conversations single PK ID
    });

    const restrictedConcept = await CreateWave5Concept(
        ctx,
        lookups,
        {
            GraphID: fixture.Graph.ID,
            ConceptTypeID: lookups.PolicyConceptTypeID,
            Name: `W5P3 A69 Restricted Policy ${suffix}`,
            Description: 'Confidential restricted policy text that Steward must never read.',
            Status: 'Approved',
            Origin: 'Inferred',
        },
        tracker,
    );
    const provenanceEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    provenanceEdge.NewRecord();
    provenanceEdge.GraphID = fixture.Graph.ID;
    provenanceEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
    provenanceEdge.SourceEntityID = lookups.ConceptsEntityID;
    provenanceEdge.SourceRecordID = restrictedConcept.ID;
    provenanceEdge.TargetEntityID = lookups.ConversationDetailsEntityID;
    provenanceEdge.TargetRecordID = privateDetail.ID;
    provenanceEdge.Status = 'Approved';
    provenanceEdge.Origin = 'Inferred';
    Assert(await provenanceEdge.Save(), `A69: failed linking restricted concept to private detail: ${provenanceEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(provenanceEdge.ID);

    const a69NeighborFinder: ICanonContradictionNeighborFinder = {
        FindNearestNeighbors: async (q) =>
            UUIDsEqual(q.Concept.ID, restrictedConcept.ID)
                ? [{ ConceptID: fixture.Unrelated[2].ID, Similarity: 0.92 }]
                : [],
    };
    const a69PairIds = new UUIDSet([restrictedConcept.ID, fixture.Unrelated[2].ID]);
    const secretReason = 'Confidential restricted policy text conflicts with Unrelated Term 3.';
    const secretAuthorityNote = 'Confidential board override note referencing hidden executive policy.';
    const a69Judge: ICanonContradictionJudge = {
        JudgePair: async (req) => ({
            RawPayload:
                a69PairIds.Has(req.ConceptA.ID) && a69PairIds.Has(req.ConceptB.ID)
                    ? { verdict: 'contradicts', confidence: 0.96, reason: secretReason, higherAuthorityNote: secretAuthorityNote }
                    : { verdict: 'unrelated', confidence: 0.9, reason: 'Unrelated.' },
            CostUSD: 0.001,
            PromptRunID: null,
            ModelID: lookups.ModelAID,
        }),
    };
    const a69Run = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder: a69NeighborFinder,
        Judge: a69Judge,
    });
    if (a69Run.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(a69Run.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }
    AssertEqual(a69Run.ContradictionsFound, 1, 'A69: sweep as System must detect contradiction involving restricted concept');
    const a69Match = a69Run.Matches[0];
    tracker.EdgeIDs.push(a69Match.EdgeID);

    // Slice 6 (Finding 1256 / A50 + D41): add a deterministic blind AI Review recommendation BEFORE demotion & settlement
    // so live dual-DB verification proves BOTH blind reveal + HumanOverruleReason preserve DB truth while
    // keeping Steward's A69 redacted in-memory proposal copy sanitized.
    const secretBlindRationale = `A69-BLIND-SECRET-RATIONALE-${suffix}`;
    const blindReviewerProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(await blindReviewerProp.InnerLoad(CompositeKey.FromID(a69Match.ProposalID)), 'F1256: Owner must load A69 proposal for blind AI review'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    await ReviewCanonProposalWithAI({
        Proposal: blindReviewerProp,
        GraphID: fixture.Graph.ID,
        ReviewerModelID: lookups.ModelBID,
        TargetSummary: `Graph ${fixture.Graph.Name} Contradiction`,
        ReviewerModel: CreateDeterministicReviewerModel(lookups.ModelBID, secretBlindRationale),
        ForceHideRecommendation: true,
        BlindSampleRate: 1.0,
        AutoPromoteAfterReview: false,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });

    const rvSteward = RunView.FromMetadataProvider(ctx.Provider);

    // 1. Positive case (both endpoints visible while Approved): full proposal row AND edge row return intact text.
    const visibleProposalRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[ID] = '${a69Match.ProposalID}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(visibleProposalRes.Success, `A69: steward visible proposal query failed: ${visibleProposalRes.ErrorMessage ?? ''}`);
    AssertEqual(visibleProposalRes.Results?.length ?? 0, 1, 'A69 (F1237): Proposed contradiction proposal with two visible endpoints must return 1 row');
    const visProp = visibleProposalRes.Results![0];
    Assert(typeof visProp['Title'] === 'string' && String(visProp['Title']).includes(restrictedConcept.Name), 'A69: Title must be populated when both endpoints are visible');
    Assert(visProp['Claim'] === secretReason, 'A69: Claim must be populated when both endpoints are visible');
    Assert(typeof visProp['Rationale'] === 'string' && String(visProp['Rationale']).includes(secretAuthorityNote), 'A69: Rationale must be populated when both endpoints are visible');

    // 2. Demote restrictedConcept to Provisional so its private ConversationDetail provenance hides it from Steward.
    const demoteRestricted = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
    Assert(await demoteRestricted.InnerLoad(CompositeKey.FromID(restrictedConcept.ID)), 'A69: restricted concept must load for demotion'); // first-pk-ok: MJ: Graph Concepts single PK ID
    demoteRestricted.Status = 'Provisional';
    Assert(await demoteRestricted.Save(), `A69: demoting restricted concept to Provisional failed: ${demoteRestricted.LatestResult?.CompleteMessage ?? ''}`);

    const restrictedReadRes = await rvSteward.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Graph Concepts',
            Fields: ['ID'],
            ExtraFilter: `[ID] = '${restrictedConcept.ID}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(restrictedReadRes.Success, `A69: steward restricted concept check failed: ${restrictedReadRes.ErrorMessage ?? ''}`);
    AssertEqual(restrictedReadRes.Results?.length ?? 0, 0, 'A69: Steward must NOT be able to read provenance-restricted Provisional concept');

    const assertFullRowLeakFree = async (stageLabel: string): Promise<void> => {
        // Full proposal row read (no narrow Fields)
        const propRes = await rvSteward.RunView<Record<string, unknown>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[ID] = '${a69Match.ProposalID}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            fixture.Steward,
        );
        Assert(propRes.Success, `A69 (${stageLabel}): steward proposal query failed: ${propRes.ErrorMessage ?? ''}`);
        AssertEqual(propRes.Results?.length ?? 0, 1, `A69 (${stageLabel}): contradiction proposal MUST be kept (not dropped) with blanked fields`);
        const propRow = propRes.Results![0];
        AssertEqual(propRow['Title'], null, `A69 (${stageLabel}): Title must be null`);
        AssertEqual(propRow['Claim'], null, `A69 (${stageLabel}): Claim must be null`);
        AssertEqual(propRow['Rationale'], null, `A69 (${stageLabel}): Rationale must be null`);
        AssertEqual(propRow['HumanOverruleReason'], null, `A69 (${stageLabel}): HumanOverruleReason must be null`);
        AssertEqual(propRow['AIReviewerRationale'], null, `A69 (${stageLabel}): AIReviewerRationale must be null`);
        AssertEqual(propRow['ReviewBrief'], null, `A69 (${stageLabel}): ReviewBrief must be null`);
        const serializedProp = JSON.stringify(propRow);
        Assert(!serializedProp.includes(restrictedConcept.Name), `A69 (${stageLabel}): full proposal row leaked restricted concept name`);
        Assert(!serializedProp.includes(secretReason), `A69 (${stageLabel}): full proposal row leaked judge reason`);
        Assert(!serializedProp.includes(secretAuthorityNote), `A69 (${stageLabel}): full proposal row leaked higherAuthorityNote`);
        Assert(!serializedProp.includes(secretBlindRationale), `A69 (${stageLabel}): full proposal row leaked blind AI rationale`);

        // Full Contradicts edge row read (no narrow Fields)
        const edgeRes = await rvSteward.RunView<Record<string, unknown>>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `[ID] = '${a69Match.EdgeID}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            fixture.Steward,
        );
        Assert(edgeRes.Success, `A69 (${stageLabel}): steward Contradicts edge query failed: ${edgeRes.ErrorMessage ?? ''}`);
        AssertEqual(edgeRes.Results?.length ?? 0, 1, `A69 (${stageLabel}): Contradicts edge row must still be returned`);
        const edgeRow = edgeRes.Results![0];
        AssertEqual(edgeRow['Description'], null, `A69 (${stageLabel}): Contradicts edge Description must be null`);
        const serializedEdge = JSON.stringify(edgeRow);
        Assert(!serializedEdge.includes(secretReason), `A69 (${stageLabel}): Contradicts edge leaked judge reason`);
        Assert(!serializedEdge.includes(secretAuthorityNote), `A69 (${stageLabel}): Contradicts edge leaked higherAuthorityNote`);
    };

    // 2a. While Contradicts edge is still Proposed (active, NOT dropped! — Finding 1237)
    await assertFullRowLeakFree('Proposed');

    // 2b. Finding 1248: redacted Steward (holding Graph Approve) loads the Contradicts edge via InnerLoad
    // (receiving redacted Description=null & stripped Attributes), rejects it, and saves:
    // - Steward's in-memory edge MUST remain redacted after Save()
    // - Stored DB row MUST preserve FULL unredacted Description, higherAuthorityNote, ReviewedByUserID, and A67 fingerprints!
    const rejectEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', fixture.Steward);
    Assert(await rejectEdge.InnerLoad(CompositeKey.FromID(a69Match.EdgeID)), 'A69 (F1248): redacted Steward must load contradiction edge'); // first-pk-ok: MJ: Graph Edges single PK ID
    AssertEqual(rejectEdge.Description, null, 'A69 (F1248): Steward InnerLoad must redact Description');
    Assert(!String(rejectEdge.Attributes ?? '').includes(secretAuthorityNote), 'A69 (F1248): Steward InnerLoad must strip higherAuthorityNote');
    rejectEdge.Status = 'Rejected';
    Assert(await rejectEdge.Save(), `A69 (F1248): redacted Steward rejecting contradiction edge failed: ${rejectEdge.LatestResult?.CompleteMessage ?? ''}`);
    AssertEqual(rejectEdge.Description, null, 'A69 (F1248): Steward in-memory Description must remain redacted after Save');
    Assert(!String(rejectEdge.Attributes ?? '').includes(secretAuthorityNote), 'A69 (F1248): Steward in-memory Attributes must remain redacted after Save');

    // Verify stored DB row as Owner retained full unredacted Description + higherAuthorityNote + server stamps
    const verifyStored = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    Assert(await verifyStored.InnerLoad(CompositeKey.FromID(a69Match.EdgeID)), 'A69 (F1248): Owner must load rejected edge'); // first-pk-ok: MJ: Graph Edges single PK ID
    AssertEqual(verifyStored.Description, secretReason, 'A69 (F1248): stored DB Description must NOT be overwritten by redacted Steward Save');
    const storedAttrs = JSON.parse(verifyStored.Attributes ?? '{}') as Record<string, unknown>;
    AssertEqual(storedAttrs['higherAuthorityNote'], secretAuthorityNote, 'A69 (F1248): stored DB higherAuthorityNote must NOT be wiped by redacted Steward Save');
    Assert(typeof storedAttrs['ReviewedByUserID'] === 'string', 'A69 (F1248): ReviewedByUserID must be stamped on stored DB row');
    Assert(storedAttrs['conceptContentFingerprints'] != null, 'A69 (F1248): conceptContentFingerprints must be stamped on stored DB row');

    // Reset edge back to Proposed as Owner so step 2c can exercise proposal-level SettleCanonProposal('Rejected')
    verifyStored.Status = 'Proposed';
    Assert(await verifyStored.Save(), `A69 (ADV-2): Owner resetting edge to Proposed failed: ${verifyStored.LatestResult?.CompleteMessage ?? ''}`);

    // 2c. Findings 1248(c), ADV-2 & 1256 (A69 + A50): proposal-side live proof with revealed blind review + HumanOverruleReason —
    // redacted Steward loads the contradiction proposal via InnerLoad (receiving redacted text/payload = null), settles it Rejected
    // via SettleCanonProposal (overruling hidden AI 'Approve' verdict with HumanOverruleReason), and verifies:
    // - Caller's redacted in-memory copy retains null HumanOverruleReason, AIReviewerRationale, ReviewBrief, Title, Claim, Rationale
    // - Stored DB row retains FULL unredacted text + HumanOverruleReason + revealed AIReviewerDecision/Rationale/CaseFor/CaseAgainst!
    const secretOverruleText = `Redacted steward overruling blind Approve verdict for F1256 proof ${suffix}.`;
    const redactedProposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        fixture.Steward,
    );
    Assert(await redactedProposal.Load(a69Match.ProposalID), 'B1/A69: redacted Steward must load contradiction proposal via Load(ID)');
    AssertEqual(redactedProposal.Title, null, 'A69 (ADV-2): Steward proposal Load must redact Title');
    AssertEqual(redactedProposal.Claim, null, 'A69 (ADV-2): Steward proposal InnerLoad must redact Claim');
    AssertEqual(redactedProposal.Rationale, null, 'A69 (ADV-2): Steward proposal InnerLoad must redact Rationale');
    AssertEqual(redactedProposal.AIReviewerRationale, null, 'A69 (F1256): Steward proposal InnerLoad must redact AIReviewerRationale');
    AssertEqual(redactedProposal.ReviewBrief, null, 'A69 (F1256): Steward proposal InnerLoad must redact ReviewBrief');
    Assert(!String(redactedProposal.ProposedPayload ?? '').includes(secretAuthorityNote), 'A69 (ADV-2): Steward proposal InnerLoad must strip higherAuthorityNote from ProposedPayload');
    const propSettleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
        SettleCanonProposal(
            redactedProposal,
            'Rejected',
            fixture.Steward,
            ctx.Provider,
            { HumanOverruleReason: secretOverruleText },
        ),
    );
    Assert(propSettleRes.Settled, `A69 (ADV-2): redacted Steward settling contradiction proposal failed: ${propSettleRes.ErrorMessage ?? ''}`);
    AssertEqual(redactedProposal.Title, null, 'A69 (ADV-2): Steward in-memory proposal Title must remain redacted after settlement');
    AssertEqual(redactedProposal.HumanOverruleReason, null, 'A69 (F1256): Steward in-memory HumanOverruleReason must remain redacted after settlement');
    AssertEqual(redactedProposal.AIReviewerRationale, null, 'A69 (F1256): Steward in-memory AIReviewerRationale must remain redacted after settlement');
    AssertEqual(redactedProposal.ReviewBrief, null, 'A69 (F1256): Steward in-memory ReviewBrief must remain redacted after settlement');
    AssertEqual(redactedProposal.AIReviewerDecision, 'Approve', 'A69 (F1256): revealed non-text AIReviewerDecision must populate on caller copy');
    Assert(!String(redactedProposal.ProposedPayload ?? '').includes(secretAuthorityNote), 'A69 (ADV-2): Steward in-memory proposal ProposedPayload must remain redacted after settlement');

    const verifyStoredProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        ctx.User,
    );
    Assert(await verifyStoredProp.InnerLoad(CompositeKey.FromID(a69Match.ProposalID)), 'A69 (ADV-2): Owner must reload settled proposal'); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
    AssertEqual(verifyStoredProp.Status, 'Rejected', 'A69 (ADV-2): stored proposal Status must be Rejected');
    Assert(typeof verifyStoredProp.Title === 'string' && verifyStoredProp.Title.includes(restrictedConcept.Name), 'A69 (ADV-2): stored proposal Title must NOT be overwritten by redacted Steward settlement');
    AssertEqual(verifyStoredProp.Claim, secretReason, 'A69 (ADV-2): stored proposal Claim must NOT be overwritten by redacted Steward settlement');
    Assert(typeof verifyStoredProp.Rationale === 'string' && verifyStoredProp.Rationale.includes(secretAuthorityNote), 'A69 (ADV-2): stored proposal Rationale must NOT be overwritten by redacted Steward settlement');
    AssertEqual(verifyStoredProp.HumanOverruleReason, secretOverruleText, 'A69 (F1256): stored proposal HumanOverruleReason must be persisted in DB');
    AssertEqual(verifyStoredProp.AIReviewerDecision, 'Approve', 'A69 (F1256): revealed AIReviewerDecision must be persisted on stored proposal');
    AssertEqual(verifyStoredProp.AIReviewerRationale, secretBlindRationale, 'A69 (F1256): revealed AIReviewerRationale must be persisted on stored proposal');
    Assert(
        typeof verifyStoredProp.ReviewBrief === 'string' &&
            verifyStoredProp.ReviewBrief.includes('CaseFor') &&
            verifyStoredProp.ReviewBrief.includes('Backed by authoritative canonical source'),
        'A69 (F1256): revealed ReviewBrief (CaseFor/CaseAgainst) must be persisted in DB',
    );
    Assert(typeof verifyStoredProp.ProposedPayload === 'string' && verifyStoredProp.ProposedPayload.includes(secretAuthorityNote), 'A69 (ADV-2): stored proposal ProposedPayload must retain higherAuthorityNote after redacted Steward settlement');

    await assertFullRowLeakFree('Rejected');

    // 2d. Decision C15 / Finding 1258: live MJ: Record Changes query for settled A69 proposal must be strictly redacted for Steward (holding Approve) while Owner sees full history!
    const propEntityID = ctx.Provider.EntityByName(PROPOSAL_LEDGER_ENTITY)?.ID;
    Assert(Boolean(propEntityID), 'C15: MJ: AI Agent Learning Cycle Proposals entity metadata must be present');
    const rcFilter = `[EntityID] = '${EscapeSQLString(propEntityID!)}' AND LOWER([RecordID]) IN ('${EscapeSQLString(a69Match.ProposalID.toLowerCase())}', 'id|${EscapeSQLString(a69Match.ProposalID.toLowerCase())}')`;
    const ownerRcRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<Record<string, unknown>>(
        { EntityName: 'MJ: Record Changes', ExtraFilter: rcFilter, ResultType: 'simple', BypassCache: true },
        ctx.User,
    );
    Assert(ownerRcRes.Success && (ownerRcRes.Results?.length ?? 0) >= 1, `C15: Owner Record Changes query must find proposal history (${ownerRcRes.ErrorMessage ?? ''})`);
    const stewardRcRes = await rvSteward.RunView<Record<string, unknown>>(
        { EntityName: 'MJ: Record Changes', ExtraFilter: rcFilter, ResultType: 'simple', BypassCache: true },
        fixture.Steward,
    );
    Assert(stewardRcRes.Success, `C15: Steward Record Changes query failed: ${stewardRcRes.ErrorMessage ?? ''}`);
    AssertEqual(
        stewardRcRes.Results?.length ?? 0,
        ownerRcRes.Results!.length,
        'C15: A69 contradiction proposal change rows for Steward holding Approve must be kept with allow-list redaction',
    );
    for (const rcRow of stewardRcRes.Results ?? []) {
        AssertEqual(rcRow['FullRecordJSON'], null, 'C15 (F1258): Steward FullRecordJSON on A69 proposal change row must be null');
        AssertEqual(rcRow['ChangesJSON'], null, 'C15 (F1258): Steward ChangesJSON on A69 proposal change row must be null');
        AssertEqual(rcRow['ChangesDescription'], null, 'C15 (F1258): Steward ChangesDescription on A69 proposal change row must be null');
        const serializedRc = JSON.stringify(rcRow);
        Assert(!serializedRc.includes(restrictedConcept.Name), 'C15 (F1258): Record Changes leaked restricted concept name');
        Assert(!serializedRc.includes(secretReason), 'C15 (F1258): Record Changes leaked judge reason');
        Assert(!serializedRc.includes(secretAuthorityNote), 'C15 (F1258): Record Changes leaked higherAuthorityNote');
        Assert(!serializedRc.includes(secretBlindRationale), 'C15 (F1258): Record Changes leaked blind AI rationale');
        Assert(!serializedRc.includes(secretOverruleText), 'C15 (F1258): Record Changes leaked HumanOverruleReason');
    }

    // 2e. Proposal Sources & Record Changes existence-oracle hardening (pro review Findings 1 & 3):
    // - Public-endpoint Proposal Source row MUST blank `Proposal` (contradiction title containing restricted concept name)
    // - Proposal Source Record Changes rows MUST also redact FullRecordJSON/ChangesJSON/ChangesDescription
    // - Querying MJ: Record Changes with `FullRecordJSON LIKE '%secret%'` MUST return 0 Redacted rows (no oracle)
    const stewardSourceRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(a69Match.ProposalID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(stewardSourceRes.Success && (stewardSourceRes.Results?.length ?? 0) >= 1, 'A69: Steward should see public Proposal Source row');
    for (const psRow of stewardSourceRes.Results ?? []) {
        AssertEqual(psRow['Proposal'], null, 'A69: Proposal Sources virtual Proposal title must be blanked');
        Assert(!JSON.stringify(psRow).includes(restrictedConcept.Name), 'A69: Proposal Sources leaked restricted concept name');
    }

    const oracleRcRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: `${rcFilter} AND [FullRecordJSON] LIKE '%${EscapeSQLString(secretOverruleText)}%'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleRcRes.Success, `C15: Steward LIKE oracle probe failed: ${oracleRcRes.ErrorMessage ?? ''}`);
    AssertEqual(oracleRcRes.Results?.length ?? 0, 0, 'C15: FullRecordJSON LIKE probe over Redacted Record Changes must return 0 rows (no oracle)');

    const oracleRcCount = await rvSteward.RunView(
        {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: `${rcFilter} AND [FullRecordJSON] LIKE '%${EscapeSQLString(secretOverruleText)}%'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleRcCount.Success, `C15: Steward count_only LIKE oracle probe failed: ${oracleRcCount.ErrorMessage ?? ''}`);
    AssertEqual(oracleRcCount.TotalRowCount ?? 0, 0, 'C15: count_only FullRecordJSON LIKE probe over Redacted Record Changes must return 0');

    // Finding 1338: Filter (CompositeFilter) & PlatformSQL probes on MJ: Record Changes restricted columns drop Redacted rows
    const compositeRcProbe = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: rcFilter,
            Filter: { logic: 'and', filters: [{ field: 'FullRecordJSON', operator: 'contains', value: secretOverruleText }] },
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(compositeRcProbe.Success, `Finding 1338: Record Changes CompositeFilter probe failed: ${compositeRcProbe.ErrorMessage ?? ''}`);
    AssertEqual(compositeRcProbe.Results?.length ?? 0, 0, 'Finding 1338: CompositeFilter probe over Redacted Record Changes must return 0 rows');

    const platformSqlRcProbe = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: {
                default: `${rcFilter} AND [ChangesJSON] LIKE '%${EscapeSQLString(secretOverruleText)}%'`,
                postgresql: `"EntityID" = '${EscapeSQLString(propEntityID!)}' AND LOWER("RecordID") IN ('${EscapeSQLString(a69Match.ProposalID.toLowerCase())}', 'id|${EscapeSQLString(a69Match.ProposalID.toLowerCase())}') AND "ChangesJSON" LIKE '%${EscapeSQLString(secretOverruleText)}%'`,
            },
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(platformSqlRcProbe.Success, `Finding 1338: Record Changes PlatformSQL probe failed: ${platformSqlRcProbe.ErrorMessage ?? ''}`);
    AssertEqual(platformSqlRcProbe.Results?.length ?? 0, 0, 'Finding 1338: PlatformSQL probe over Redacted Record Changes must return 0 rows');

    // Finding 1337: Approved non-human Policy concept with mixed public + private sources resolves to 'Redacted' for a Read-only user:
    // verdicts keep the row with NeutralGraphNodeLabel, blank ConceptAFingerprint & ConceptBFingerprint + PromptRunID, and drop ExtraFilter/Filter/PlatformSQL fingerprint probes.
    const readOnlyUser = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'W5P3 Verdict Reader', suffix, tracker);
    await GrantWave5GraphPermission(ctx, fixture.Graph.ID, readOnlyUser.ID, 'Read', tracker);
    const mixedApprovedConcept = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts'],
            userId: ctx.User.ID,
        },
        () =>
            CreateWave5Concept(
                ctx,
                lookups,
                {
                    GraphID: fixture.Graph.ID,
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                    Name: `W5P3 1337 Mixed Source Policy ${suffix}`,
                    Description: 'Confidential policy with mixed public+private provenance for 1337 verdict blanking.',
                    Status: 'Approved',
                    Origin: 'Inferred',
                },
                tracker,
            ),
    );
    AssertEqual(mixedApprovedConcept.ApprovalMode, 'Policy', 'Finding 1337: pipeline-scoped Approved concept must be stamped ApprovalMode=Policy by server');

    const publicProvEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    publicProvEdge.NewRecord();
    publicProvEdge.GraphID = fixture.Graph.ID;
    publicProvEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
    publicProvEdge.SourceEntityID = lookups.ConceptsEntityID;
    publicProvEdge.SourceRecordID = mixedApprovedConcept.ID;
    publicProvEdge.TargetEntityID = lookups.ConceptsEntityID;
    publicProvEdge.TargetRecordID = fixture.ConflictA.ID;
    publicProvEdge.Status = 'Approved';
    publicProvEdge.Origin = 'Inferred';
    Assert(await publicProvEdge.Save(), `Finding 1337: failed saving public SourcedFrom edge: ${publicProvEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(publicProvEdge.ID);

    const hiddenProvEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    hiddenProvEdge.NewRecord();
    hiddenProvEdge.GraphID = fixture.Graph.ID;
    hiddenProvEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
    hiddenProvEdge.SourceEntityID = lookups.ConceptsEntityID;
    hiddenProvEdge.SourceRecordID = mixedApprovedConcept.ID;
    hiddenProvEdge.TargetEntityID = lookups.ConversationDetailsEntityID;
    hiddenProvEdge.TargetRecordID = privateDetail.ID;
    hiddenProvEdge.Status = 'Approved';
    hiddenProvEdge.Origin = 'Inferred';
    Assert(await hiddenProvEdge.Save(), `Finding 1337: failed saving private SourcedFrom edge: ${hiddenProvEdge.LatestResult?.CompleteMessage ?? ''}`);
    tracker.EdgeIDs.push(hiddenProvEdge.ID);

    const [f1337PromptLookup, f1337VendorLookup] = await rvSteward.RunViews<{ ID?: string; ModelID?: string; VendorID?: string }>(
        [
            { EntityName: 'MJ: AI Prompts', Fields: ['ID'], ExtraFilter: "[Name] = 'Graph Contradiction Detection'", MaxRows: 1, ResultType: 'simple' },
            { EntityName: 'MJ: AI Model Vendors', Fields: ['ModelID', 'VendorID'], MaxRows: 1, ResultType: 'simple' },
        ],
        ctx.User,
    );
    const f1337PromptRun = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
    f1337PromptRun.NewRecord();
    f1337PromptRun.PromptID = f1337PromptLookup.Results![0].ID!;
    f1337PromptRun.ModelID = f1337VendorLookup.Results![0].ModelID!;
    f1337PromptRun.VendorID = f1337VendorLookup.Results![0].VendorID!;
    f1337PromptRun.RunAt = new Date();
    f1337PromptRun.Success = true;
    f1337PromptRun.RunType = 'Single';
    Assert(await f1337PromptRun.Save(), `Finding 1337: failed saving real PromptRun: ${f1337PromptRun.LatestResult?.CompleteMessage ?? ''}`);
    const f1337PromptRunId = f1337PromptRun.ID;
    tracker.Cleanups.push(async () => {
        const pr = await ctx.Provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', ctx.User);
        if (await pr.InnerLoad(CompositeKey.FromID(f1337PromptRunId))) await pr.Delete(); // first-pk-ok: MJ: AI Prompt Runs single PK ID
    });

    const f1337Run = await RunCanonContradictionSweep({
        GraphID: fixture.Graph.ID,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        TopK: SWEEP_TOP_K,
        NeighborFinder: {
            FindNearestNeighbors: async (q) =>
                UUIDsEqual(q.Concept.ID, mixedApprovedConcept.ID) ? [{ ConceptID: fixture.Unrelated[0].ID, Similarity: 0.88 }] : [],
        },
        Judge: {
            JudgePair: async () => ({
                RawPayload: { verdict: 'unrelated', confidence: 0.87, reason: 'Unrelated operational rule.' },
                CostUSD: 0.001,
                PromptRunID: f1337PromptRunId,
                ModelID: lookups.ModelAID,
            }),
        },
    });
    if (f1337Run.RunAuditLogID) {
        tracker.Cleanups.push(async () => {
            const al = await ctx.Provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', ctx.User);
            if (await al.InnerLoad(CompositeKey.FromID(f1337Run.RunAuditLogID!))) await al.Delete(); // first-pk-ok: MJ: Audit Logs single PK ID
        });
    }

    const ownerVerdictRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphContradictionSweepVerdictEntity>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(fixture.Graph.ID)}' AND ([ConceptAID] = '${EscapeSQLString(mixedApprovedConcept.ID)}' OR [ConceptBID] = '${EscapeSQLString(mixedApprovedConcept.ID)}')`,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(ownerVerdictRes.Success && (ownerVerdictRes.Results?.length ?? 0) === 1, 'Finding 1337: Owner must see the persisted mixed-source verdict row');
    const f1337Verdict = ownerVerdictRes.Results![0];
    Assert(UUIDsEqual(f1337Verdict.PromptRunID, f1337PromptRunId), 'Finding 1337: Owner must see PromptRunID on persisted verdict row');
    const redactedSideIsA = UUIDsEqual(f1337Verdict.ConceptAID, mixedApprovedConcept.ID);
    const readerVerdictRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(f1337Verdict.ID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        readOnlyUser,
    );
    Assert(readerVerdictRes.Success && (readerVerdictRes.Results?.length ?? 0) === 1, 'Finding 1337: Read-only user must receive Redacted verdict row');
    const readerVerdictRow = readerVerdictRes.Results![0];
    AssertEqual(
        readerVerdictRow[redactedSideIsA ? 'ConceptA' : 'ConceptB'],
        NeutralGraphNodeLabel('MJ: Graph Concepts', mixedApprovedConcept.ID),
        'Finding 1337: Read-only user must receive neutral label for Redacted endpoint concept',
    );
    AssertEqual(readerVerdictRow['ConceptAFingerprint'], null, 'Finding 1337: Redacted verdict row must blank ConceptAFingerprint');
    AssertEqual(readerVerdictRow['ConceptBFingerprint'], null, 'Finding 1337: Redacted verdict row must blank ConceptBFingerprint');
    AssertEqual(readerVerdictRow['PromptRunID'], null, 'Finding 1337: Redacted verdict row must blank PromptRunID');

    const verdictCompositeProbe = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(f1337Verdict.ID)}'`,
            Filter: { logic: 'and', filters: [{ field: 'ConceptAFingerprint', operator: 'eq', value: f1337Verdict.ConceptAFingerprint }] },
            ResultType: 'simple',
            BypassCache: true,
        },
        readOnlyUser,
    );
    Assert(verdictCompositeProbe.Success, `Finding 1337: verdict CompositeFilter probe failed: ${verdictCompositeProbe.ErrorMessage ?? ''}`);
    AssertEqual(verdictCompositeProbe.Results?.length ?? 0, 0, 'Finding 1337: CompositeFilter probe over Redacted verdict must return 0 rows');

    const verdictPlatformSqlProbe = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: {
                default: `[ID] = '${EscapeSQLString(f1337Verdict.ID)}' AND [ConceptAFingerprint] = '${EscapeSQLString(f1337Verdict.ConceptAFingerprint)}'`,
                postgresql: `"ID" = '${EscapeSQLString(f1337Verdict.ID)}' AND "ConceptAFingerprint" = '${EscapeSQLString(f1337Verdict.ConceptAFingerprint)}'`,
            },
            ResultType: 'simple',
            BypassCache: true,
        },
        readOnlyUser,
    );
    Assert(verdictPlatformSqlProbe.Success, `Finding 1337: verdict PlatformSQL probe failed: ${verdictPlatformSqlProbe.ErrorMessage ?? ''}`);
    AssertEqual(verdictPlatformSqlProbe.Results?.length ?? 0, 0, 'Finding 1337: PlatformSQL probe over Redacted verdict must return 0 rows');

    // B2: Proposal & Proposal Source existence-oracle probes on restricted text columns return 0 rows and 0 count_only
    const oracleProposalRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(a69Match.ProposalID)}' AND [Title] LIKE '%${EscapeSQLString(restrictedConcept.Name)}%'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleProposalRes.Success, `B2: Steward Proposal LIKE oracle probe failed: ${oracleProposalRes.ErrorMessage ?? ''}`);
    AssertEqual(oracleProposalRes.Results?.length ?? 0, 0, 'B2: Title LIKE probe over A69-redacted Proposal must return 0 rows');

    const oracleProposalCount = await rvSteward.RunView(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[ID] = '${EscapeSQLString(a69Match.ProposalID)}' AND [Title] LIKE '%${EscapeSQLString(restrictedConcept.Name)}%'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleProposalCount.Success, `B2: Steward Proposal count_only LIKE probe failed: ${oracleProposalCount.ErrorMessage ?? ''}`);
    AssertEqual(oracleProposalCount.TotalRowCount ?? 0, 0, 'B2: count_only Title LIKE probe over A69-redacted Proposal must return 0');

    const oracleSourceRes = await rvSteward.RunView<Record<string, unknown>>(
        {
            EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(a69Match.ProposalID)}' AND [Proposal] LIKE '%${EscapeSQLString(restrictedConcept.Name)}%'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleSourceRes.Success, `B2: Steward Proposal Source LIKE oracle probe failed: ${oracleSourceRes.ErrorMessage ?? ''}`);
    AssertEqual(oracleSourceRes.Results?.length ?? 0, 0, 'B2: Proposal LIKE probe over A69-redacted Proposal Sources must return 0 rows');

    const oracleSourceCount = await rvSteward.RunView(
        {
            EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources',
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(a69Match.ProposalID)}' AND [Proposal] LIKE '%${EscapeSQLString(restrictedConcept.Name)}%'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        fixture.Steward,
    );
    Assert(oracleSourceCount.Success, `B2: Steward Proposal Source count_only LIKE probe failed: ${oracleSourceCount.ErrorMessage ?? ''}`);
    AssertEqual(oracleSourceCount.TotalRowCount ?? 0, 0, 'B2: count_only Proposal LIKE probe over A69-redacted Proposal Sources must return 0');
}
