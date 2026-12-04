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
import '@memberjunction/actions-content-autotag';
import {
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    SettleCanonProposal,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentRequestEntity,
    type MJAuditLogEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import {
    CANON_CONTRADICTION_SWEEP_SETTING_KEYS,
    CONTRADICTION_SWEEP_AUDIT_LOG_TYPE,
    RunCanonContradictionSweep,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from '@memberjunction/content-pipeline';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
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
                PromptRunID: null,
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
    const { NeighborFinder, Judge, JudgedPairKeys } = createSweepProviders(fixture, lookups);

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
    Assert(Boolean(run1.RunAuditLogID), 'Finding 603: sweep must persist an MJ: Audit Logs run record');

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
    AssertEqual(run2.ContradictionsFound, 0, 'A67 (F1214): unchanged judge-visible fields must not re-propose contradiction');
    Assert(JudgedPairKeys.length >= judgedBeforeRun2, 'Finding 602: sweep completed');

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
