/**
 * @fileoverview Integration check bundle `'canon-wave7-health-and-scale'` — Real-database
 * (SQL Server + PostgreSQL) verification of Canon Wave 7 Slices 7.1, 7.2, 7.3, and 7.4:
 *
 * - `W7_1` (Slice 7.1 / U6, A55, A56, A57, A62, A68, D67): Verifies A55 system-only write guards,
 *   A62 `ExtractionEvaluationRunID` GraphID consistency guard, A68 extraction eval DB persistence
 *   and run-to-run comparison, U6 `RunCanonScorecardForGraph` persisting scorecard + all D50
 *   measure rows + D67 near-duplicate groups (0 merged), A56 read-time fleet summary, workflow
 *   health check, and per-graph Read + Slice 7.1 prompt-run visibility gating on per-item rows.
 * - `W7_2` (Slices 7.1 & 7.2 / D47 & D36): Verifies D36 retrospective proposals ship OFF by default
 *   (`canon.retrospective.enabled = false`) and write 0 rows; verifies D47 `RunCanonSynonymsComparison`
 *   measures prompt token delta and retrieval parity with vs without synonyms in prompt text.
 * - `W7_3` (Slices 7.3 & 7.4 / D38 & D75): Verifies D38 lazy per-graph loading (Config loads 0
 *   graphs; loading Graph A leaves Graph B unloaded); verifies D75 optional golden demonstration
 *   metadata provenance (`ValidateDemoDocumentProvenance`, negative failure check, and 0 leaks
 *   into default `metadata/`).
 *
 * @module @memberjunction/integration-test-suite
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RunView, ServerOperationScopeManager } from '@memberjunction/core';
import {
    GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
    GRAPH_SCORECARD_WRITE_OPERATION,
    GraphEngine,
    MJGraphScorecardRunEntity,
    type MJGraphExtractionEvaluationItemEntity,
    type MJGraphExtractionEvaluationRunEntity,
    type MJGraphScorecardMeasureEntity,
} from '@memberjunction/core-entities';
import { GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE } from '@memberjunction/core-entities-server';
import {
    ComputeCanonFleetScorecardSummary,
    RunCanonScorecardForGraph,
    RunCanonWorkflowHealthCheck,
} from '@memberjunction/core-actions';
import {
    RunCanonRetrospectiveProposals,
    RunCanonSynonymsComparison,
} from '@memberjunction/ai-agents';
import {
    CompareExtractionEvaluationRuns,
    ComputeExtractionEvalTotalsFromPromptRuns,
    ComputeExtractionPromptHash,
    PersistExtractionEvaluationRun,
    type GoldSetCorpus,
    type GoldSetScoreReport,
} from '@memberjunction/content-pipeline';
import { EscapeSQLString } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    ResolveWave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    FindDemoMetadataLeaksInDefaultMetadata,
    ValidateDemoDocumentProvenance,
    ValidatePublicDemoDocumentText,
} from './canon-demo-provenance.validator';

export const CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE = 'canon-wave7-health-and-scale';

function makeSuffix(): string {
    return `w7_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function locateRepoRoot(): string {
    let dir = process.cwd();
    for (let i = 0; i < 10; i++) {
        if (existsSync(join(dir, 'metadata-optional', 'canon-eval-demo'))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate repository root containing metadata-optional/canon-eval-demo from ${process.cwd()}`);
}

async function checkW7_1_ScorecardEvalAndGuards(ctx: IntegrationCheckContext): Promise<void> {
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const suffix = makeSuffix();
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    let failed = false;

    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graphA = await CreateWave5Graph(ctx, lookups, `W7 Graph A ${suffix}`, tracker);
        const graphB = await CreateWave5Graph(ctx, lookups, `W7 Graph B ${suffix}`, tracker);
        const uiReaderA = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w7_reader_a', suffix, tracker);
        const uiNoAccess = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w7_noaccess', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, uiReaderA.ID, 'Read', tracker);

        // Seed two near-duplicate Approved concepts on Graph A (for D67 detection, 0 merged)
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Annual Recurring Revenue ${suffix}`,
                Description: 'Annualized recurring subscription revenue.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Annual Recurring Revenues ${suffix}`,
                Description: 'Annualized recurring subscription revenues.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );

        // 1. A55 guard: non-system Save on MJ: Graph Scorecard Runs MUST be refused
        const clientScorecard = await ctx.Provider.GetEntityObject<MJGraphScorecardRunEntity>(
            'MJ: Graph Scorecard Runs',
            uiReaderA,
        );
        clientScorecard.NewRecord();
        clientScorecard.GraphID = graphA.ID;
        clientScorecard.Status = 'Completed';
        clientScorecard.WindowDays = 30;
        clientScorecard.StartedAt = new Date();
        const clientSaveAllowed = await clientScorecard.Save();
        Assert(!clientSaveAllowed, 'W7_1: A55 must refuse non-system Save on MJ: Graph Scorecard Runs');

        // 2. A68/A2 pure totals + DB persistence for two extraction eval runs (one on Graph A, one on Graph B)
        const unknownTotals = ComputeExtractionEvalTotalsFromPromptRuns([
            { ID: '00000000-0000-4000-8000-000000000001', TotalCost: 0.25 },
            { ID: '00000000-0000-4000-8000-000000000002', TotalCost: null },
        ]);
        Assert(unknownTotals.CostUnknown, 'W7_1: A2 must set CostUnknown=true when any prompt run cost is null');
        AssertEqual(unknownTotals.TotalCostUSD, null, 'W7_1: A2 must set TotalCostUSD=null when CostUnknown=true');

        const corpus: GoldSetCorpus = {
            CorpusName: `W7 Eval Corpus ${suffix}`,
            Version: '1.0',
            Documents: [
                {
                    DocumentID: 'w7-doc-1',
                    Title: 'W7 Doc 1',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'cs-w7',
                    ContentSourceName: 'W7 Source',
                    AuthorityTier: 'ExecutiveSOP',
                    Chunks: [],
                    Concepts: [
                        { CanonicalName: 'Access Policy', ConceptType: 'Policy', Synonyms: [] },
                        { CanonicalName: 'Retention Rule', ConceptType: 'Policy', Synonyms: [] },
                    ],
                    Edges: [],
                },
            ],
        };
        const makeReport = (recall: number, missedSecond: boolean): GoldSetScoreReport =>
            ({
                ScorerVersion: '1.4.1',
                CorpusName: corpus.CorpusName,
                CorpusVersion: corpus.Version,
                ExtractorName: 'W7TestExtractor',
                DocumentCount: 1,
                MicroConceptMetrics: {
                    TruePositives: missedSecond ? 1 : 2,
                    FalsePositives: 0,
                    FalseNegatives: missedSecond ? 1 : 0,
                    GoldCount: 2,
                    PredictedCount: missedSecond ? 1 : 2,
                    Precision: 1,
                    Recall: recall,
                    F1: recall,
                },
                MacroConceptMetrics: { DocumentCount: 1, Precision: 1, Recall: recall, F1: recall },
                MicroEdgeMetrics: {
                    TruePositives: 0,
                    FalsePositives: 0,
                    FalseNegatives: 0,
                    GoldCount: 0,
                    PredictedCount: 0,
                    Precision: 1,
                    Recall: 1,
                    F1: 1,
                },
                MacroEdgeMetrics: { DocumentCount: 1, Precision: 1, Recall: 1, F1: 1 },
                NameMatchedTypeDiffers: { Count: 0, Items: [] },
                DomainBreakdown: [],
                EquivalenceCollisions: [],
                PerDocument: [
                    {
                        DocumentID: 'w7-doc-1',
                        Title: 'W7 Doc 1',
                        Domain: 'Governance & Policy',
                        ConceptMetrics: {
                            TruePositives: missedSecond ? 1 : 2,
                            FalsePositives: 0,
                            FalseNegatives: missedSecond ? 1 : 0,
                            GoldCount: 2,
                            PredictedCount: missedSecond ? 1 : 2,
                            Precision: 1,
                            Recall: recall,
                            F1: recall,
                        },
                        EdgeMetrics: {
                            TruePositives: 0,
                            FalsePositives: 0,
                            FalseNegatives: 0,
                            GoldCount: 0,
                            PredictedCount: 0,
                            Precision: 1,
                            Recall: 1,
                            F1: 1,
                        },
                        PredictedConcepts: [],
                        PredictedEdges: [],
                        EquivalenceClasses: [],
                        Diagnostics: {
                            MatchedConceptKeys: ['access policy'],
                            UnmatchedPredictedConcepts: [],
                            MissedGoldConcepts: missedSecond
                                ? [{ CanonicalName: 'Retention Rule', ConceptType: 'Policy', Synonyms: [] }]
                                : [],
                            ConceptTypeMismatches: [],
                            MatchedEdgeKeys: [],
                            UnmatchedPredictedEdges: [],
                            MissedGoldEdges: [],
                            CollapsedSelfLoopEdges: [],
                            EquivalenceCollisions: [],
                        },
                    },
                ],
            }) as unknown as GoldSetScoreReport;

        const evalRunA1 = await PersistExtractionEvaluationRun(
            {
                ScoreReport: makeReport(0.5, true),
                Corpus: corpus,
                Tier: 'Strong',
                GraphID: graphA.ID,
                PromptHash: ComputeExtractionPromptHash(`w7-prompt-v1-${suffix}`),
                PromptRuns: [],
            },
            ctx.User,
            ctx.Provider,
        );
        const evalRunA2 = await PersistExtractionEvaluationRun(
            {
                ScoreReport: makeReport(1.0, false),
                Corpus: corpus,
                Tier: 'Strong',
                GraphID: graphA.ID,
                PromptHash: ComputeExtractionPromptHash(`w7-prompt-v2-${suffix}`),
                PromptRuns: [],
            },
            ctx.User,
            ctx.Provider,
        );
        const evalRunB = await PersistExtractionEvaluationRun(
            {
                ScoreReport: makeReport(0.5, true),
                Corpus: corpus,
                Tier: 'Draft',
                GraphID: graphB.ID,
                PromptHash: ComputeExtractionPromptHash(`w7-prompt-b-${suffix}`),
                PromptRuns: [],
            },
            ctx.User,
            ctx.Provider,
        );

        AssertEqual(evalRunA1.ItemCount, 2, 'W7_1: evalRunA1 should persist 2 gold item rows');
        AssertEqual(evalRunA2.ItemCount, 2, 'W7_1: evalRunA2 should persist 2 gold item rows');

        const cmp = CompareExtractionEvaluationRuns(evalRunA2.RunEntity, evalRunA1.RunEntity);
        AssertEqual(cmp.ConceptRecallDelta, 0.5, 'W7_1: run-to-run concept recall delta should be +0.5');
        Assert(cmp.PromptHashChanged, 'W7_1: PromptHashChanged should be true across v1->v2');

        // 3. A62 guard: scorecard on Graph A referencing Graph B's eval run MUST fail with the specific
        // A62 refusal — both in RunCanonScorecardForGraph AND directly at the MJGraphScorecardRunEntityServer guard.
        let serviceA62ErrorMessage = '';
        try {
            await RunCanonScorecardForGraph(
                { GraphID: graphA.ID, ExtractionEvaluationRunID: evalRunB.EvaluationRunID, PersistRun: true },
                ctx.User,
                ctx.Provider,
            );
        } catch (err: unknown) {
            serviceA62ErrorMessage = err instanceof Error ? err.message : String(err);
        }
        Assert(
            serviceA62ErrorMessage.includes('(A62)') && serviceA62ErrorMessage.includes(evalRunB.EvaluationRunID),
            `W7_1: RunCanonScorecardForGraph must fail with the specific A62 refusal, got: '${serviceA62ErrorMessage}'`,
        );

        const directA62Result = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_SCORECARD_WRITE_OPERATION,
                allowedEntities: ['MJ: Graph Scorecard Runs'],
                source: 'ServerEngine',
                userId: ctx.User.ID,
            },
            async () => {
                const badScorecard = await ctx.Provider.GetEntityObject<MJGraphScorecardRunEntity>(
                    'MJ: Graph Scorecard Runs',
                    ctx.User,
                );
                badScorecard.NewRecord();
                badScorecard.GraphID = graphA.ID;
                badScorecard.ExtractionEvaluationRunID = evalRunB.EvaluationRunID;
                badScorecard.Status = 'Completed';
                badScorecard.WindowDays = 30;
                badScorecard.StartedAt = new Date();
                const saved = await badScorecard.Save();
                return {
                    Saved: saved,
                    Message: badScorecard.LatestResult?.CompleteMessage ?? '',
                };
            },
        );
        Assert(!directA62Result.Saved, 'W7_1: MJGraphScorecardRunEntityServer must refuse mismatched ExtractionEvaluationRunID (A62)');
        Assert(
            directA62Result.Message.includes(GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE),
            `W7_1: MJGraphScorecardRunEntityServer must return the specific Decision A62 refusal message, got: '${directA62Result.Message}'`,
        );

        // 4. U6 Scheduled-style Scorecard run on Graph A (no ExternalMeasurements; persists run + 14 D50 measures + D67 near-dupes 0 merged)
        const scorecard = await RunCanonScorecardForGraph(
            { GraphID: graphA.ID, ExtractionEvaluationRunID: evalRunA2.EvaluationRunID, PersistRun: true },
            ctx.User,
            ctx.Provider,
        );
        Assert(Boolean(scorecard.ScorecardRunID), 'W7_1: scorecard run must persist and return ScorecardRunID');
        AssertEqual(scorecard.NearDuplicateReport.MergedCount, 0, 'W7_1: D67 must never auto-merge concepts');
        Assert(scorecard.NearDuplicateGroupCount >= 1, 'W7_1: D67 should flag the near-duplicate ARR pair');
        Assert(scorecard.Measures.length >= 14, 'W7_1: scorecard must record all D50 measures');

        // Slice 3: Every merge-holding or formerly merge-holding D50 measure on a scheduled-style run
        // must either have a real measured value OR an explicit 'Not owned by the scorecard' marker.
        const mergeCheckNames = [
            'Answer Accuracy (Canon On)',
            'Answer Win Rate (Canon On vs Off)',
            'Answer Loss Rate (Canon On vs Off)',
            'Extraction Concept Recall',
            'Extraction Edge Recall',
            'Policy Approval Reversals',
            'Visibility Leaks',
            'D38 Graph First Load Time',
            'D38 Context Request P95 Latency',
        ];
        const byMeasureName = new Map(scorecard.Measures.map((m) => [m.MeasureName, m]));
        for (const name of mergeCheckNames) {
            const m = byMeasureName.get(name);
            Assert(m != null, `W7_1: scheduled scorecard missing expected D50 measure '${name}'`);
            const hasValue = m!.MeasuredValue !== null;
            const explicitlyNotOwned =
                m!.Details['ownership'] === 'not-owned-by-scorecard' &&
                m!.Details['status'] === 'Not owned by the scorecard' &&
                m!.HoldsMerge === false;
            Assert(
                hasValue || explicitlyNotOwned,
                `W7_1: measure '${name}' must have a measured value or explicit 'Not owned by the scorecard' (got MeasuredValue=${String(m!.MeasuredValue)}, HoldsMerge=${String(m!.HoldsMerge)}, Details=${JSON.stringify(m!.Details)})`,
            );
        }

        // Verify persisted child measures exist
        const measuresRes = await rv.RunView<MJGraphScorecardMeasureEntity>(
            {
                EntityName: 'MJ: Graph Scorecard Measures',
                ExtraFilter: `[ScorecardRunID] = '${EscapeSQLString(scorecard.ScorecardRunID!)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(measuresRes.Success && measuresRes.Results.length >= 14, 'W7_1: persisted scorecard measures must be readable by owner');

        // 5. A55 & Slice 7.1 read-security verification:
        const noAccessSc = await rv.RunView<MJGraphScorecardRunEntity>(
            {
                EntityName: 'MJ: Graph Scorecard Runs',
                ExtraFilter: `[ID] = '${EscapeSQLString(scorecard.ScorecardRunID!)}'`,
                ResultType: 'simple',
            },
            uiNoAccess,
        );
        AssertEqual(noAccessSc.Results?.length ?? 0, 0, 'W7_1: user without graph Read must see 0 scorecard runs');

        const noAccessEval = await rv.RunView<MJGraphExtractionEvaluationRunEntity>(
            {
                EntityName: 'MJ: Graph Extraction Evaluation Runs',
                ExtraFilter: `[ID] = '${EscapeSQLString(evalRunA2.EvaluationRunID)}'`,
                ResultType: 'simple',
            },
            uiNoAccess,
        );
        AssertEqual(noAccessEval.Results?.length ?? 0, 0, 'W7_1: user without graph Read must see 0 eval runs');

        // UI user WITH Read on Graph A sees scorecard run summary, but 0 per-item rows (Slice 7.1 prompt-run gate),
        // CANNOT persist a new scorecard run to overwrite fleet health, and sees NO concept names/synonyms in ReportJSON (ADV-2).
        const readerSc = await rv.RunView<MJGraphScorecardRunEntity>(
            {
                EntityName: 'MJ: Graph Scorecard Runs',
                ExtraFilter: `[ID] = '${EscapeSQLString(scorecard.ScorecardRunID!)}'`,
                ResultType: 'simple',
            },
            uiReaderA,
        );
        AssertEqual(readerSc.Results?.length ?? 0, 1, 'W7_1: user with graph Read should see the scorecard run');
        const persistedReportJson = readerSc.Results[0]?.ReportJSON ?? '';
        const persistedSummaryMd = readerSc.Results[0]?.SummaryMarkdown ?? '';
        Assert(
            !persistedReportJson.includes('Annual Recurring Revenue') && !persistedSummaryMd.includes('Annual Recurring Revenue'),
            'W7_1 (ADV-2): persisted scorecard ReportJSON and SummaryMarkdown must NOT leak concept names or synonyms',
        );

        const readerAttempt = await RunCanonScorecardForGraph(
            { GraphID: graphA.ID, PersistRun: true },
            uiReaderA,
            ctx.Provider,
        );
        AssertEqual(
            readerAttempt.ScorecardRunID,
            null,
            'W7_1 (ADV-2): Read-only user must NOT be able to persist a system scorecard run or replace fleet health',
        );

        const readerEvalItems = await rv.RunView<MJGraphExtractionEvaluationItemEntity>(
            {
                EntityName: 'MJ: Graph Extraction Evaluation Items',
                ExtraFilter: `[EvaluationRunID] = '${EscapeSQLString(evalRunA2.EvaluationRunID)}'`,
                ResultType: 'simple',
            },
            uiReaderA,
        );
        AssertEqual(
            readerEvalItems.Results?.length ?? 0,
            0,
            'W7_1: Slice 7.1 gate — UI user without readable prompt runs must see 0 extraction eval item rows',
        );

        // 6. A56 Fleet Summary & Workflow Health
        const fleet = await ComputeCanonFleetScorecardSummary(ctx.User, ctx.Provider);
        Assert(fleet.GraphCount >= 1, 'W7_1: fleet summary should include at least Graph A');
        const health = await RunCanonWorkflowHealthCheck({ GraphID: graphA.ID }, ctx.User, ctx.Provider);
        Assert(health.Checks.length >= 4, 'W7_1: workflow health should return structured checks');

        // 7. S20: deleting an evaluation run referenced by a scorecard run clears
        // GraphScorecardRun.ExtractionEvaluationRunID before deleting the evaluation run.
        const deletedEval = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
                allowedEntities: ['MJ: Graph Extraction Evaluation Runs'],
                source: 'ServerEngine',
                userId: ctx.User.ID,
            },
            async () => evalRunA2.RunEntity.Delete(),
        );
        Assert(deletedEval, `W7_1 (S20): deleting referenced evalRunA2 should succeed cleanly (msg: ${evalRunA2.RunEntity.LatestResult?.CompleteMessage ?? 'none'})`);

        const afterDeleteSc = await rv.RunView<MJGraphScorecardRunEntity>(
            {
                EntityName: 'MJ: Graph Scorecard Runs',
                ExtraFilter: `[ID] = '${EscapeSQLString(scorecard.ScorecardRunID!)}'`,
                Fields: ['ID', 'ExtractionEvaluationRunID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(afterDeleteSc.Success && afterDeleteSc.Results.length === 1, 'W7_1 (S20): scorecard run must remain after deleting referenced eval run');
        AssertEqual(
            afterDeleteSc.Results[0].ExtractionEvaluationRunID ?? null,
            null,
            'W7_1 (S20): GraphScorecardRun.ExtractionEvaluationRunID must be cleared to NULL before eval run deletion',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_1`, ctx, tracker, failed);
    }
}

async function checkW7_2_RetrospectiveOffAndD47Synonyms(ctx: IntegrationCheckContext): Promise<void> {
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const suffix = makeSuffix();
    let failed = false;

    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graph = await CreateWave5Graph(ctx, lookups, `W7 D47 Graph ${suffix}`, tracker);

        // 1. D36 Retrospective proposals ship OFF by default (0 rows written)
        const retro = await RunCanonRetrospectiveProposals({
            GraphID: graph.ID,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        AssertEqual(retro.Enabled, false, 'W7_2: D36 retrospective proposals must ship OFF by default');
        AssertEqual(retro.ProposedCount, 0, 'W7_2: disabled retrospective proposer must write 0 proposals');

        // 2. D47 Synonyms comparison reports token count delta across both arms
        const synReport = await RunCanonSynonymsComparison({
            GraphName: graph.Name,
            Questions: [
                {
                    QuestionID: 'd47-q1',
                    GraphName: graph.Name,
                    QuestionGroup: 'document-only',
                    QuestionText: 'What is our Annual Recurring Revenue policy?',
                    CanonicalAnswer: 'Annual Recurring Revenue',
                    ExpectedKeywords: ['Annual'],
                },
            ],
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        AssertEqual(synReport.QuestionCount, 1, 'W7_2: D47 comparison must evaluate supplied questions');
        AssertEqual(synReport.MeetsD51MinimumSize, false, 'W7_2: 1 question must report MeetsD51MinimumSize=false');
        Assert(synReport.WithSynonyms.TotalPromptTokens >= synReport.WithoutSynonyms.TotalPromptTokens, 'W7_2: with-synonyms prompt tokens >= without-synonyms');
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_2`, ctx, tracker, failed);
    }
}

async function checkW7_3_LazyLoadingAndD75DemoMetadata(ctx: IntegrationCheckContext): Promise<void> {
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const suffix = makeSuffix();
    let failed = false;

    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graphA = await CreateWave5Graph(ctx, lookups, `W7 Lazy A ${suffix}`, tracker);
        const graphB = await CreateWave5Graph(ctx, lookups, `W7 Lazy B ${suffix}`, tracker);
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Lazy Concept A ${suffix}`,
                Description: 'Lazy loading test concept A.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphB.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Lazy Concept B ${suffix}`,
                Description: 'Lazy loading test concept B.',
                Status: 'Approved',
                Origin: 'Declared',
            },
            tracker,
        );

        // 1. D38: Config(true) loads ZERO graphs into memory
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
        AssertEqual(GraphEngine.Instance.IsGraphLoaded(graphA.ID), false, 'W7_3: Graph A must not be eagerly loaded by Config()');
        AssertEqual(GraphEngine.Instance.IsGraphLoaded(graphB.ID), false, 'W7_3: Graph B must not be eagerly loaded by Config()');

        // Request ONLY Graph A -> Graph A loads, Graph B stays completely unloaded!
        const loadedA = await GraphEngine.Instance.EnsureGraphConceptsLoaded(graphA.ID, ctx.User, ctx.Provider);
        Assert(loadedA.length >= 1, 'W7_3: Graph A concepts must load on demand');
        AssertEqual(GraphEngine.Instance.IsGraphLoaded(graphA.ID), true, 'W7_3: Graph A must be marked loaded after demand');
        AssertEqual(GraphEngine.Instance.IsGraphLoaded(graphB.ID), false, 'W7_3: Unrequested Graph B must remain unloaded (D38)');
        GraphEngine.Instance.UnloadGraph(graphA.ID);

        // 2. D75 Optional golden demo metadata provenance & non-seeding check
        const repoRoot = locateRepoRoot();
        const docsDir = join(repoRoot, 'metadata-optional', 'canon-eval-demo', 'documents');
        const provenance = ValidateDemoDocumentProvenance(docsDir);
        Assert(provenance.Valid, `W7_3: D75 provenance validation failed: ${JSON.stringify(provenance.Issues)}`);
        AssertEqual(provenance.PublicFilesChecked, 4, 'W7_3: Expected 4 public CC BY-SA 4.0 reference files');
        AssertEqual(provenance.OrgFilesChecked, 3, 'W7_3: Expected 3 fictional CWRS org files');

        const negative = ValidatePublicDemoDocumentText('public-missing.md', '# No Provenance');
        Assert(negative.length >= 3, 'W7_3: D75 validator must fail loudly when Source/Date/License are missing');

        const leaks = FindDemoMetadataLeaksInDefaultMetadata(join(repoRoot, 'metadata'));
        AssertEqual(leaks.length, 0, `W7_3: Default metadata/ must not seed D75 demo files: ${leaks.join('; ')}`);
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_3`, ctx, tracker, failed);
    }
}

export const CanonWave7HealthAndScaleChecks: NamedCheck[] = [
    {
        Id: `${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_1`,
        Name: 'W7_1: U6 scorecard, A55/A62 guards, A68 extraction eval DB persistence, D67 near-duplicates (0 merged), and Slice 7.1 prompt-run gate',
        Fn: checkW7_1_ScorecardEvalAndGuards,
    },
    {
        Id: `${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_2`,
        Name: 'W7_2: D36 retrospective proposals ship OFF and D47 synonyms comparison measures prompt token delta',
        Fn: checkW7_2_RetrospectiveOffAndD47Synonyms,
    },
    {
        Id: `${CANON_WAVE7_HEALTH_AND_SCALE_BUNDLE}.W7_3`,
        Name: 'W7_3: D38 lazy per-graph loading leaves unrequested graphs unloaded and D75 optional demo metadata provenance passes with 0 default metadata leaks',
        Fn: checkW7_3_LazyLoadingAndD75DemoMetadata,
    },
];

for (const check of CanonWave7HealthAndScaleChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
