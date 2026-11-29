/**
 * @fileoverview Multi-Graph Answer Evaluation Corpus, Wave 0 Baseline & World CanonGraphEngine Integration Tests (ART-0.6-3).
 *
 * Exercises:
 * 1. All 24 Wave 0 evaluation questions spanning 3 distinct semantic graphs through
 *    {@link AnswerEvalHarness} and verifies parity with `wave0-baseline.json`.
 * 2. Real-world multi-entity domain world seed (`WORLD_ORGANIZATIONS`, `WORLD_PEOPLE`,
 *    `WORLD_GRAPH_PERMISSIONS`, RLS/FLS restrictions, `Approved`/`Proposed`/`Draft` concepts)
 *    wired through {@link GraphEngine} and {@link CanonGraphEngine} (`RenderCanonDocument`,
 *    `ResolveConcepts`, `ExplainEntity`, `AudienceReaders`) acting as `CanonContextProvider` for
 *    `Canon ON` vs `Canon OFF` evaluation.
 * 3. Adversarial boundary checks ensuring confidential concepts, denied FLS synonyms,
 *    shared-room `AudienceReaders` intersections, and disabled graphs never leak into Canon context.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { CanonGraphEngine } from '../../../../engines/CanonGraphEngine';
import { QueryEngine } from '../../../../engines/QueryEngine';
import { GraphEngine } from '../../../../graph/GraphEngine';
import { LoadGraphEdgeProviders } from '../../../../graph';
import {
    AddUserCorrectionCase,
    AnswerEvalHarness,
    CompareAnswerEvalAgainstBaseline,
    CreateWave0AnswerBaselineSnapshot,
    DeterministicFixtureAnswerDriver,
    type AnswerEvalQuestion,
    type PerGraphAnswerEvalSet,
    type Wave0AnswerEvalBaselineSnapshot,
} from '../../../../graph/evaluation/answer-eval/index';
import { FakeGraphProvider, IDS } from '../../graphTestFixtures';
import {
    BuildWorldQueryRecords,
    CANON_WAVE0_ANSWER_EVAL_CORPUS,
    GRAPH_FINANCE_CANON_ID,
    GRAPH_FINANCE_CANON_NAME,
    GRAPH_GOVERNANCE_ID,
    GRAPH_GOVERNANCE_NAME,
    GRAPH_PLATFORM_OPS_ID,
    GRAPH_PLATFORM_OPS_NAME,
    PopulateWorldGraphProvider,
    WORLD_DISABLED_GRAPH_NAME,
    WORLD_GRAPH_PERMISSIONS,
    WORLD_ORGANIZATIONS,
    WORLD_PEOPLE,
    WORLD_USERS,
} from './fixtures/index';

const provider = new FakeGraphProvider();

function stubWorldQueries(): void {
    const queries = BuildWorldQueryRecords();
    vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
    vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) =>
        queries.find((q) => q.ID === id),
    );
    vi.spyOn(QueryEngine.Instance, 'QueryEntities', 'get').mockReturnValue([
        {
            QueryID: queries[0].ID,
            EntityID: IDS.Invoices,
            Entity: 'Invoices',
            AlternateBaseView: 'Open Invoices',
        },
        {
            QueryID: queries[1].ID,
            EntityID: IDS.Invoices,
            Entity: 'Invoices',
            AlternateBaseView: null,
        },
        {
            QueryID: queries[2].ID,
            EntityID: IDS.Accounts,
            Entity: 'Accounts',
            AlternateBaseView: null,
        },
    ] as unknown as typeof QueryEngine.Instance.QueryEntities);
    vi.spyOn(QueryEngine.Instance, 'QueryDependencies', 'get').mockReturnValue([] as unknown as typeof QueryEngine.Instance.QueryDependencies);
}

describe('Multi-Graph Answer Evaluation & World Canon Integration (D35 / Slice 0.6)', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        PopulateWorldGraphProvider(provider);
        stubWorldQueries();
        await GraphEngine.Instance.Config(
            true,
            WORLD_USERS.Steward,
            provider as unknown as IMetadataProvider,
        );
    });

    it('validates the multi-graph Wave 0 corpus (>=20 questions across >=3 graphs)', () => {
        expect(CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs.length).toBeGreaterThanOrEqual(3);
        const totalQuestions = CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs.reduce(
            (sum, g) => sum + g.Questions.length,
            0,
        );
        expect(totalQuestions).toBeGreaterThanOrEqual(20);
        expect(totalQuestions).toBe(24);

        const graphIds = new Set(CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs.map((g) => g.GraphID));
        expect(graphIds.size).toBe(3);

        for (const graphSet of CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs) {
            expect(graphSet.Questions.some((q) => q.ExpectedAmbiguity === 'ambiguous-clarify')).toBe(true);
            expect(graphSet.Questions.some((q) => q.ExpectedAmbiguity === 'no-match-abstain')).toBe(true);
            expect(graphSet.Questions.some((q) => q.ExpectedAmbiguity === 'unambiguous')).toBe(true);
        }
    });

    it('computes Wave 0 per-graph Canon-ON vs Canon-OFF scores matching wave0-baseline.json', async () => {
        const harness = new AnswerEvalHarness(
            new DeterministicFixtureAnswerDriver({
                DriverName: 'Wave0-DeterministicFixtureDriver',
            }),
        );

        const report = await harness.RunCorpus(CANON_WAVE0_ANSWER_EVAL_CORPUS, {
            EvaluatedAtIso: '2026-11-28T00:00:00.000Z',
        });
        const snapshot = CreateWave0AnswerBaselineSnapshot(report);

        const baselinePath = join(
            __dirname,
            '..',
            '..',
            '..',
            '..',
            'graph',
            'evaluation',
            'answer-eval',
            'wave0-baseline.json',
        );
        const savedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Wave0AnswerEvalBaselineSnapshot;
        expect(snapshot).toEqual(savedBaseline);

        // Verify per-graph Canon lift across all 3 graphs
        expect(report.PerGraphSummaries).toHaveLength(3);
        for (const graphSummary of report.PerGraphSummaries) {
            expect(graphSummary.QuestionCount).toBe(8);
            expect(graphSummary.CanonOn.MeanAccuracy).toBeGreaterThan(graphSummary.CanonOff.MeanAccuracy);
            expect(graphSummary.LiftDelta.AccuracyDelta).toBeGreaterThan(0.5);
            expect(graphSummary.LiftDelta.CitationRecallDelta).toBeGreaterThan(0.5);
            expect(graphSummary.WinCount).toBeGreaterThanOrEqual(6);
            expect(graphSummary.LossCount).toBe(0);
        }

        // Verify deterministic zero-diff self-comparison against Wave 0 baseline
        const diff = CompareAnswerEvalAgainstBaseline(report, savedBaseline);
        expect(diff.OverallCanonOnAccuracyDelta).toBe(0);
        expect(diff.OverallLiftAccuracyDelta).toBe(0);
        expect(diff.RegressedQuestionIDs).toHaveLength(0);
    });

    it('executes live CanonGraphEngine context resolution across all 3 world graphs and enforces RLS/FLS/audience boundaries', async () => {
        // 1. Verify world seed organizations, people, roles, and graph permissions
        expect(WORLD_ORGANIZATIONS).toHaveLength(2);
        expect(WORLD_PEOPLE).toHaveLength(3);
        const stewardPerm = WORLD_GRAPH_PERMISSIONS.find(
            (p) => p.GraphID === GRAPH_FINANCE_CANON_ID && p.Role === 'Steward',
        );
        const contractorPerm = WORLD_GRAPH_PERMISSIONS.find(
            (p) => p.GraphID === GRAPH_FINANCE_CANON_ID && p.Role === 'Contractor',
        );
        expect(stewardPerm).toMatchObject({ CanRead: true, CanUse: true, CanApprove: true });
        expect(contractorPerm).toMatchObject({ CanRead: false, CanUse: false, CanApprove: false });

        // 2. Verify CanonGraphEngine resolves all 3 active Canon graphs and ignores disabled legacy graph
        const activeIds = CanonGraphEngine.Instance.ResolveGraphIDs(undefined);
        expect(activeIds.Size).toBe(3);
        expect(activeIds.Has(GRAPH_FINANCE_CANON_ID)).toBe(true);
        expect(activeIds.Has(GRAPH_GOVERNANCE_ID)).toBe(true);
        expect(activeIds.Has(GRAPH_PLATFORM_OPS_ID)).toBe(true);
        expect(CanonGraphEngine.Instance.ResolveGraphIDs([WORLD_DISABLED_GRAPH_NAME]).Size).toBe(0);

        // 3. Wire CanonContextProvider directly to CanonGraphEngine.RenderCanonDocument as Elena Vance (Analyst)
        const renderedByQuestion = new Map<string, string>();
        const driver = new DeterministicFixtureAnswerDriver({
            DriverName: 'World-CanonGraphEngine-ContextDriver',
            CanonContextProvider: async (question: AnswerEvalQuestion, evalSet: PerGraphAnswerEvalSet) => {
                const md = await CanonGraphEngine.Instance.RenderCanonDocument(WORLD_USERS.Analyst, {
                    GraphName: evalSet.GraphName,
                    Question: question.QuestionText,
                    Provider: provider as unknown as IMetadataProvider,
                });
                renderedByQuestion.set(question.QuestionID, md);
                return md;
            },
        });

        const harness = new AnswerEvalHarness(driver);
        const worldReport = await harness.RunCorpus(CANON_WAVE0_ANSWER_EVAL_CORPUS, {
            EvaluatedAtIso: '2026-11-28T00:00:00.000Z',
        });
        expect(worldReport.OverallSummary.QuestionCount).toBe(24);
        expect(renderedByQuestion.get('fin-q-001')).toContain('Open AR');
        expect(renderedByQuestion.get('fin-q-001')).toContain('vwInvoicesOpen');
        expect(renderedByQuestion.get('gov-q-001')).toContain('Membership Grace Period');
        expect(renderedByQuestion.get('ops-q-001')).toContain('vwActiveCustomerAccounts');

        // 4. Adversarial boundary check: RLS hidden concept never appears in Analyst Canon document or ResolveConcepts
        const analystHiddenCheck = await CanonGraphEngine.Instance.ResolveConcepts(
            'Executive Compensation Pool',
            WORLD_USERS.Analyst,
            { GraphNames: [GRAPH_FINANCE_CANON_NAME], provider: provider as unknown as IMetadataProvider },
        );
        expect(analystHiddenCheck.Status).toBe('NoMatch');

        const stewardVisibleCheck = await CanonGraphEngine.Instance.ResolveConcepts(
            'Executive Compensation Pool',
            WORLD_USERS.Steward,
            { GraphNames: [GRAPH_FINANCE_CANON_NAME], provider: provider as unknown as IMetadataProvider },
        );
        expect(stewardVisibleCheck.Status).toBe('Matched');

        // 5. Adversarial boundary check: FLS + shared-room AudienceReaders intersection prevents leakage to Contractor
        const sharedRoomDoc = await CanonGraphEngine.Instance.RenderCanonDocument(WORLD_USERS.Steward, {
            GraphName: GRAPH_FINANCE_CANON_NAME,
            AudienceReaders: [WORLD_USERS.Contractor],
            Provider: provider as unknown as IMetadataProvider,
        });
        expect(sharedRoomDoc).not.toContain('Executive Compensation Pool');
        expect(sharedRoomDoc).not.toContain('Draft Sandbox Ratio');

        // 6. Verify ambiguity resolution and NO_MATCH on world seed matches question expectations
        const ambigFinance = await CanonGraphEngine.Instance.ResolveConcepts(
            'Quarterly Ratio',
            WORLD_USERS.Analyst,
            { GraphNames: [GRAPH_FINANCE_CANON_NAME], provider: provider as unknown as IMetadataProvider },
        );
        expect(ambigFinance.Status).toBe('Ambiguous');
        expect(ambigFinance.Candidates.map((c) => c.Node.Label)).toEqual(
            expect.arrayContaining(['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio']),
        );

        const noMatchOps = await CanonGraphEngine.Instance.ResolveConcepts(
            'warehouse electric forklifts',
            WORLD_USERS.Analyst,
            { GraphNames: [GRAPH_PLATFORM_OPS_NAME], provider: provider as unknown as IMetadataProvider },
        );
        expect(noMatchOps.Status).toBe('NoMatch');

        // 7. Verify user-correction expansion increases per-graph question count & remains runnable end-to-end
        const financeSet = CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs.find(
            (g) => g.GraphID === GRAPH_FINANCE_CANON_ID,
        )!;
        const expanded = AddUserCorrectionCase(financeSet, {
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            QuestionText: 'Which view should ExplainEntity return for Invoices Open AR?',
            CanonicalAnswer: 'Invoices describes Open AR and vwInvoicesOpen subsets Invoices.',
            RequiredFacts: [{ FactID: 'exp-1', Label: 'Names Open AR', RequiredPhrases: ['Open AR'] }],
            RequiredCitations: ['Open AR'],
            ReportedBy: 'elena.vance@example.com',
            ReportedAtIso: '2026-11-28T13:00:00.000Z',
            PriorWrongAgentAnswer: 'Invoices has no canonical views.',
            CorrectionReason: 'Agent missed ExplainEntity ABV and concept relationships.',
        });
        expect(expanded.Added).toBe(true);
        const expandedReport = await harness.RunGraphSet(expanded.UpdatedEvalSet);
        expect(expandedReport.OverallSummary.QuestionCount).toBe(9);
        expect(expandedReport.PerGraphSummaries[0].GraphName).toBe(GRAPH_FINANCE_CANON_NAME);
        expect(GRAPH_GOVERNANCE_NAME).toBeTruthy();
        expect(GRAPH_PLATFORM_OPS_NAME).toBeTruthy();
    });
});
