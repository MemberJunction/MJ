/**
 * @fileoverview Unit tests for the Answer Evaluation Harness, Deterministic Fixture Driver,
 * Seeded-Graph Live Corpus Contracts, and D34 Cross-Model Both-Order Pairwise Judge (Slice 0.6).
 *
 * NOTE: The deterministic fixture tests below test the evaluation harness mechanics (rubric scoring,
 * ambiguity handling, user-correction ingestion, and lift delta math) offline using synthetic
 * fixtures — they are unit tests of the harness, NOT a live-model baseline. Real Wave 0 baselines
 * against MJ's seeded graphs (`MJ Canon`, `Library Knowledge`) are measured by `IT197` in
 * `Integration Tests — Live Model`.
 */

import { describe, expect, it } from 'vitest';
import {
    AddUserCorrectionCase,
    AnswerEvalHarness,
    AssertDistinctJudgeModel,
    BuildLiveModelBaselineSnapshot,
    CompareAnswerEvalAgainstBaseline,
    CreateWave0AnswerBaselineSnapshot,
    DeterministicFixtureAnswerDriver,
    EvaluatePairwiseBothOrders,
    LIBRARY_KNOWLEDGE_LIVE_EVAL_SET,
    ParsePairwiseJudgeJson,
    SameModelJudgeError,
    SEEDED_GRAPHS_LIVE_EVAL_CORPUS,
    SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
    SEEDED_MJ_CANON_GRAPH_ID,
    ValidateAnswerEvalSet,
    type AnswerCandidate,
    type EvalModelDescriptor,
    type IPairwiseJudgeClient,
    type PairwiseJudgeCallInput,
    type SingleOrderJudgment,
} from '../../../evaluation/answer-eval/index.js';
import { CANON_WAVE0_ANSWER_EVAL_CORPUS, FINANCE_CANON_EVAL_SET } from './fixtures/index.js';

const ANSWERING_MODEL: EvalModelDescriptor = {
    ModelName: 'GPT-4o-mini',
    VendorName: 'OpenAI',
    APIName: 'gpt-4o-mini',
};

const JUDGE_MODEL: EvalModelDescriptor = {
    ModelName: 'Claude Haiku 4.5',
    VendorName: 'Anthropic',
    APIName: 'claude-haiku-4-5-20251001',
};

describe('Answer Evaluation Harness Unit Tests & D34 Pairwise Judge (Slice 0.6)', () => {
    it('validates the real MJ-seeded graphs live-eval corpus (MJ Canon scored + Library Knowledge reported unpopulated)', () => {
        expect(SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Provenance?.CorpusKind).toBe('live-model-evaluation');
        expect(SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs).toHaveLength(1);
        expect(SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs[0].GraphID).toBe(SEEDED_MJ_CANON_GRAPH_ID);
        expect(SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs[0].Questions.length).toBe(10);
        expect(() => ValidateAnswerEvalSet(SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs[0])).not.toThrow();

        // Library Knowledge starts unpopulated at Wave 0 (0 questions -> no-content-no-baseline)
        expect(LIBRARY_KNOWLEDGE_LIVE_EVAL_SET.GraphID).toBe(SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID);
        expect(LIBRARY_KNOWLEDGE_LIVE_EVAL_SET.Questions).toHaveLength(0);
    });

    it('exercises deterministic harness mechanics on synthetic unit fixtures (unit test of harness, not a baseline)', async () => {
        expect(CANON_WAVE0_ANSWER_EVAL_CORPUS.Provenance?.CorpusKind).toBe('synthetic-fixture-unit-test');
        expect(CANON_WAVE0_ANSWER_EVAL_CORPUS.Graphs).toHaveLength(3);

        const harness = new AnswerEvalHarness(
            new DeterministicFixtureAnswerDriver({
                DriverName: 'HarnessUnitTest-DeterministicFixtureDriver',
            }),
        );
        const report = await harness.RunCorpus(CANON_WAVE0_ANSWER_EVAL_CORPUS, {
            EvaluatedAtIso: '2026-11-28T00:00:00.000Z',
        });
        expect(report.Tier).toBe('deterministic-fixture');
        expect(report.OverallSummary.QuestionCount).toBe(24);
        expect(report.PerGraphSummaries).toHaveLength(3);
        for (const summary of report.PerGraphSummaries) {
            expect(summary.QuestionCount).toBe(8);
            expect(summary.CanonOn.MeanAccuracy).toBeGreaterThan(summary.CanonOff.MeanAccuracy);
        }

        const snapshot = CreateWave0AnswerBaselineSnapshot(report);
        const selfDiff = CompareAnswerEvalAgainstBaseline(report, snapshot);
        expect(selfDiff.OverallCanonOnAccuracyDelta).toBe(0);
        expect(selfDiff.RegressedQuestionIDs).toHaveLength(0);

        // User-correction ingestion adds a runnable case and deduplicates on repeat
        const added = AddUserCorrectionCase(FINANCE_CANON_EVAL_SET, {
            GraphID: FINANCE_CANON_EVAL_SET.GraphID,
            GraphName: FINANCE_CANON_EVAL_SET.GraphName,
            QuestionText: 'Which view reports overdue enterprise invoices?',
            CanonicalAnswer: 'Use Invoices.vwInvoicesOpen filtered to Enterprise tier.',
            RequiredFacts: [{ FactID: 'f1', Label: 'View name', RequiredPhrases: ['vwInvoicesOpen'] }],
            ReportedBy: 'steward@example.com',
            PriorWrongAgentAnswer: 'Query raw Invoices table.',
            CorrectionReason: 'Missed preferred ABV.',
        });
        expect(added.Added).toBe(true);
        const deduped = AddUserCorrectionCase(added.UpdatedEvalSet, {
            GraphID: FINANCE_CANON_EVAL_SET.GraphID,
            GraphName: FINANCE_CANON_EVAL_SET.GraphName,
            QuestionText: 'Which view reports overdue enterprise invoices?',
            CanonicalAnswer: 'Use Invoices.vwInvoicesOpen filtered to Enterprise tier.',
            RequiredFacts: [{ FactID: 'f1', Label: 'View name', RequiredPhrases: ['vwInvoicesOpen'] }],
            ReportedBy: 'steward@example.com',
            PriorWrongAgentAnswer: 'Query raw Invoices table.',
            CorrectionReason: 'Duplicate check.',
        });
        expect(deduped.Added).toBe(false);
        expect(deduped.Deduplicated).toBe(true);
    });

    it('enforces D34 distinct cross-family judge model rule', () => {
        expect(() => AssertDistinctJudgeModel(ANSWERING_MODEL, JUDGE_MODEL)).not.toThrow();
        expect(() => AssertDistinctJudgeModel(ANSWERING_MODEL, ANSWERING_MODEL)).toThrow(SameModelJudgeError);
        expect(() =>
            AssertDistinctJudgeModel(ANSWERING_MODEL, {
                ModelName: 'GPT-4.1',
                VendorName: 'OpenAI',
                APIName: 'gpt-4.1',
            }),
        ).toThrow(SameModelJudgeError);
    });

    it('judges in both orders (D34): awards order-consistent canon-win and neutralizes position bias to tie', async () => {
        const question = SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs[0].Questions[0];
        const canonOn: AnswerCandidate = {
            QuestionID: question.QuestionID,
            GraphID: question.GraphID,
            Mode: 'canon-on',
            AnswerText: 'MJ: Graph Decision Classes references MJ: Graphs (GraphID) and MJ: Users (LastChangedByUserID), with DecisionClass and Mode.',
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: true,
            CanonContextChars: 420,
        };
        const canonOff: AnswerCandidate = {
            QuestionID: question.QuestionID,
            GraphID: question.GraphID,
            Mode: 'canon-off',
            AnswerText: 'I am not sure which tables MJ: Graph Decision Classes references.',
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: false,
            CanonContextChars: 0,
        };

        // 1. Consistent cross-order judge: picks A in forward, B in reversed -> canon-win
        const seenOrders: string[] = [];
        const consistentJudge: IPairwiseJudgeClient = {
            JudgeModel: JUDGE_MODEL,
            async JudgePair(input: PairwiseJudgeCallInput): Promise<SingleOrderJudgment> {
                seenOrders.push(input.PresentationOrder);
                return input.PresentationOrder === 'canon-on-first'
                    ? { Winner: 'A', AccuracyA: 1, CompletenessA: 0.9, AccuracyB: 0.1, CompletenessB: 0.1, Rationale: 'A is accurate' }
                    : { Winner: 'B', AccuracyA: 0.1, CompletenessA: 0.1, AccuracyB: 0.9, CompletenessB: 0.9, Rationale: 'B is accurate' };
            },
        };
        const winVerdict = await EvaluatePairwiseBothOrders(question, canonOn, canonOff, ANSWERING_MODEL, consistentJudge);
        expect(seenOrders).toEqual(['canon-on-first', 'canon-off-first']);
        expect(winVerdict.Outcome).toBe('canon-win');
        expect(winVerdict.OrderConsistent).toBe(true);
        expect(winVerdict.PositionBiasDetected).toBe(false);
        expect(winVerdict.CanonOnAccuracy).toBe(0.95);
        expect(winVerdict.CanonOffAccuracy).toBe(0.1);
        expect(winVerdict.AccuracyDelta).toBe(0.85);

        // 2. Position-biased judge always picks Answer A regardless of order -> neutralized to tie with PositionBiasDetected=true
        const biasedJudge: IPairwiseJudgeClient = {
            JudgeModel: JUDGE_MODEL,
            async JudgePair(): Promise<SingleOrderJudgment> {
                return { Winner: 'A', AccuracyA: 0.8, CompletenessA: 0.8, AccuracyB: 0.5, CompletenessB: 0.5, Rationale: 'Always picks first' };
            },
        };
        const biasVerdict = await EvaluatePairwiseBothOrders(question, canonOn, canonOff, ANSWERING_MODEL, biasedJudge);
        expect(biasVerdict.ForwardWinner).toBe('canon-win');
        expect(biasVerdict.ReversedWinner).toBe('canon-loss');
        expect(biasVerdict.Outcome).toBe('tie');
        expect(biasVerdict.OrderConsistent).toBe(false);
        expect(biasVerdict.PositionBiasDetected).toBe(true);

        // 3. ParsePairwiseJudgeJson handles fenced JSON and builds snapshot cleanly
        const parsed = ParsePairwiseJudgeJson('```json\n{"winner":"B","accuracyA":0.2,"completenessA":0.3,"accuracyB":0.9,"completenessB":0.85,"rationale":"B cites FKs"}\n```');
        expect(parsed).toEqual({
            Winner: 'B',
            AccuracyA: 0.2,
            CompletenessA: 0.3,
            AccuracyB: 0.9,
            CompletenessB: 0.85,
            Rationale: 'B cites FKs',
        });

        const snapshot = BuildLiveModelBaselineSnapshot({
            CorpusName: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.CorpusName,
            CorpusVersion: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Version,
            EvaluatedAtIso: '2026-11-29T12:00:00.000Z',
            AnsweringModel: ANSWERING_MODEL,
            JudgeModel: JUDGE_MODEL,
            GraphDomains: new Map([[question.GraphID, question.Domain]]),
            Verdicts: [winVerdict],
        });
        expect(snapshot.OverallSummary.WinCount).toBe(1);
        expect(snapshot.PerGraphSummaries).toHaveLength(1);
    });

    it('counts judge parse failures separately from ties and excludes them from accuracy/completeness means', () => {
        const question = SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs[0].Questions[0];
        const snapshot = BuildLiveModelBaselineSnapshot({
            CorpusName: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.CorpusName,
            CorpusVersion: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Version,
            EvaluatedAtIso: '2026-11-29T12:00:00.000Z',
            AnsweringModel: ANSWERING_MODEL,
            JudgeModel: JUDGE_MODEL,
            GraphDomains: new Map([[question.GraphID, question.Domain]]),
            Verdicts: [
                {
                    QuestionID: question.QuestionID,
                    GraphID: question.GraphID,
                    GraphName: question.GraphName,
                    QuestionText: question.QuestionText,
                    CanonContextChars: 400,
                    CanonContextUsed: true,
                    CanonOnAnswerText: 'On answer',
                    CanonOffAnswerText: 'Off answer',
                    CanonOnTokens: 100,
                    CanonOffTokens: 80,
                    ForwardWinner: 'canon-win',
                    ReversedWinner: 'canon-win',
                    Outcome: 'canon-win',
                    OrderConsistent: true,
                    PositionBiasDetected: false,
                    CanonOnAccuracy: 0.9,
                    CanonOffAccuracy: 0.4,
                    CanonOnCompleteness: 0.8,
                    CanonOffCompleteness: 0.3,
                    AccuracyDelta: 0.5,
                    CompletenessDelta: 0.5,
                    ForwardRationale: 'A better',
                    ReversedRationale: 'B better',
                },
                {
                    QuestionID: `${question.QuestionID}-parse-err`,
                    GraphID: question.GraphID,
                    GraphName: question.GraphName,
                    QuestionText: question.QuestionText,
                    CanonContextChars: 400,
                    CanonContextUsed: true,
                    CanonOnAnswerText: 'On answer 2',
                    CanonOffAnswerText: 'Off answer 2',
                    CanonOnTokens: 100,
                    CanonOffTokens: 80,
                    ForwardWinner: 'judge-parse-error',
                    ReversedWinner: 'judge-parse-error',
                    Outcome: 'judge-parse-error',
                    OrderConsistent: false,
                    PositionBiasDetected: false,
                    CanonOnAccuracy: null,
                    CanonOffAccuracy: null,
                    CanonOnCompleteness: null,
                    CanonOffCompleteness: null,
                    AccuracyDelta: null,
                    CompletenessDelta: null,
                    ForwardRationale: '',
                    ReversedRationale: '',
                    JudgeParseError: 'Judge response did not contain a JSON object',
                },
            ],
        });

        expect(snapshot.OverallSummary.QuestionCount).toBe(2);
        expect(snapshot.OverallSummary.WinCount).toBe(1);
        expect(snapshot.OverallSummary.LossCount).toBe(0);
        expect(snapshot.OverallSummary.TieCount).toBe(0);
        expect(snapshot.OverallSummary.JudgeParseErrorCount).toBe(1);
        // Means reflect ONLY the 1 scored question, never diluted by the parse failure
        expect(snapshot.OverallSummary.CanonOnMeanAccuracy).toBe(0.9);
        expect(snapshot.OverallSummary.CanonOffMeanAccuracy).toBe(0.4);
        expect(snapshot.OverallSummary.CanonOnMeanCompleteness).toBe(0.8);
        expect(snapshot.OverallSummary.CanonOffMeanCompleteness).toBe(0.3);
        expect(snapshot.PerGraphSummaries[0].JudgeParseErrorCount).toBe(1);
        expect(snapshot.PerGraphSummaries[0].TieCount).toBe(0);
        expect(snapshot.PerGraphSummaries[0].CanonOnMeanAccuracy).toBe(0.9);
    });
});
