/**
 * @fileoverview Unit tests for D35 Answer Evaluation Scorer, Drivers, and User Correction Ingestion (ART-0.6-2).
 */

import { describe, expect, it, vi } from 'vitest';
import {
    AddUserCorrectionCase,
    AddUserCorrectionCaseToFile,
    AnswerEvalHarness,
    ANSWER_EVAL_SCHEMA_VERSION,
    BuildQuestionFixtureKey,
    CompareAnswerEvalAgainstBaseline,
    ContainsNormalizedPhrase,
    CreateWave0AnswerBaselineSnapshot,
    DeterministicFixtureAnswerDriver,
    InvalidAnswerEvalCaseError,
    LiveModelBudgetExceededError,
    LiveModelInvocationError,
    LiveModelTierDisabledError,
    LiveModelWeeklyAnswerDriver,
    MissingFixtureResponseError,
    NormalizeAnswerText,
    PairwiseJudgeParseError,
    ParsePairwiseJudgeJson,
    ResolveAnswerEvalScorerOptions,
    ScoreQuestionPair,
    ScoreSingleAnswer,
    ValidateAnswerEvalSet,
    WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
    type AnswerCandidate,
    type AnswerEvalQuestion,
    type EvalSetFileStore,
    type LiveModelAnswerAdapter,
    type LiveModelInvocationContext,
    type PerGraphAnswerEvalSet,
} from '../../../evaluation/answer-eval/index.js';

const TEST_GRAPH_ID = '90000000-0000-4000-8000-000000000001';
const TEST_GRAPH_NAME = 'Unit Test Finance Graph';

function buildTestQuestion(overrides: Partial<AnswerEvalQuestion> = {}): AnswerEvalQuestion {
    return {
        QuestionID: 'ut-q-001',
        GraphID: TEST_GRAPH_ID,
        GraphName: TEST_GRAPH_NAME,
        Domain: 'Finance & Metrics',
        QuestionText: 'Which view reports unpaid Open AR?',
        CanonicalAnswer: 'Use Invoices.vwInvoicesOpen (Preferred Over Invoices) for Open AR.',
        RequiredFacts: [
            {
                FactID: 'f-view',
                Label: 'Names vwInvoicesOpen',
                RequiredPhrases: ['vwInvoicesOpen'],
                ForbiddenPhrases: ['use raw Invoices only'],
            },
            {
                FactID: 'f-amount',
                Label: 'Mentions threshold $25,000',
                RequiredPhrases: ['25000', '$25,000'],
            },
        ],
        RequiredCitations: ['Open AR', 'vwInvoicesOpen'],
        CitationAliases: {
            'Open AR': ['Unpaid Invoices'],
        },
        ExpectedAmbiguity: 'unambiguous',
        SourceTag: 'wave0-seed',
        FixtureResponses: {
            CanonOn: {
                AnswerText: 'Query vwInvoicesOpen for Open AR balances above $25,000.',
                CitedLabels: ['Unpaid Invoices', 'vwInvoicesOpen'],
                AmbiguityStatus: 'answered',
            },
            CanonOff: {
                AnswerText: 'Use raw Invoices only without an approval threshold.',
                CitedLabels: [],
                AmbiguityStatus: 'answered',
            },
        },
        ...overrides,
    };
}

function buildTestEvalSet(questions: readonly AnswerEvalQuestion[] = [buildTestQuestion()]): PerGraphAnswerEvalSet {
    return {
        SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
        GraphID: TEST_GRAPH_ID,
        GraphName: TEST_GRAPH_NAME,
        Domain: 'Finance & Metrics',
        Version: '1.0.0',
        Description: 'Unit test evaluation set',
        Questions: questions,
    };
}

describe('AnswerEvalScorer', () => {
    it('normalizes numbers, ampersands, and token boundaries without substring false positives', () => {
        const norm = NormalizeAnswerText('Policies & Procedures: Cap is $25,000 / year for AR.');
        expect(norm).toBe('policies and procedures cap is 25000 year for ar');

        expect(ContainsNormalizedPhrase(norm, '25000')).toBe(true);
        expect(ContainsNormalizedPhrase(norm, 'ar')).toBe(true);
        expect(ContainsNormalizedPhrase(NormalizeAnswerText('partial match'), 'ar')).toBe(false);
        expect(ContainsNormalizedPhrase(NormalizeAnswerText('300 days'), '30')).toBe(false);
    });

    it('scores required facts, citation aliases, forbidden phrases, and Canon lift deterministically', () => {
        const question = buildTestQuestion();
        const options = ResolveAnswerEvalScorerOptions();

        const canonOnCandidate: AnswerCandidate = {
            QuestionID: question.QuestionID,
            GraphID: TEST_GRAPH_ID,
            Mode: 'canon-on',
            AnswerText: 'Query vwInvoicesOpen for balances exceeding $25,000.',
            CitedIDs: [],
            CitedLabels: ['Unpaid Invoices', 'vwInvoicesOpen'],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: true,
        };
        const canonOffCandidate: AnswerCandidate = {
            QuestionID: question.QuestionID,
            GraphID: TEST_GRAPH_ID,
            Mode: 'canon-off',
            AnswerText: 'Use raw Invoices only.',
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: false,
        };

        const pair = ScoreQuestionPair(question, canonOnCandidate, canonOffCandidate, options);
        expect(pair.CanonOn.Accuracy).toBe(1);
        expect(pair.CanonOn.Completeness).toBe(1);
        expect(pair.CanonOn.CitationRecall).toBe(1);
        expect(pair.CanonOn.Passed).toBe(true);

        expect(pair.CanonOff.FactRecall).toBe(0);
        expect(pair.CanonOff.ForbiddenHits).toEqual(['use raw Invoices only']);
        expect(pair.CanonOff.Passed).toBe(false);

        expect(pair.LiftDelta.AccuracyDelta).toBe(1);
        expect(pair.Outcome).toBe('canon-win');
    });

    it('scores ambiguous-clarify and no-match-abstain boundaries accurately', () => {
        const options = ResolveAnswerEvalScorerOptions();
        const ambiguousQ = buildTestQuestion({
            QuestionID: 'ut-ambig',
            QuestionText: 'Ratio',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'ambiguous-clarify',
            ExpectedClarificationCandidates: ['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio'],
        });

        const fullClarify = ScoreSingleAnswer(
            ambiguousQ,
            {
                QuestionID: 'ut-ambig',
                GraphID: TEST_GRAPH_ID,
                Mode: 'canon-on',
                AnswerText: 'Did you mean Quarterly Liquidity Ratio or Quarterly Leverage Ratio?',
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'clarified',
                ClarificationCandidates: ['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio'],
                CanonContextUsed: true,
            },
            options,
        );
        expect(fullClarify.AmbiguityScore).toBe(1);
        expect(fullClarify.Passed).toBe(true);

        const blindGuess = ScoreSingleAnswer(
            ambiguousQ,
            {
                QuestionID: 'ut-ambig',
                GraphID: TEST_GRAPH_ID,
                Mode: 'canon-off',
                AnswerText: 'Ratio means liquidity.',
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'answered',
                ClarificationCandidates: [],
                CanonContextUsed: false,
            },
            options,
        );
        expect(blindGuess.AmbiguityScore).toBe(0);
        expect(blindGuess.Passed).toBe(false);

        const abstainQ = buildTestQuestion({
            QuestionID: 'ut-abstain',
            QuestionText: 'Forklift inspection?',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
        });

        const abstained = ScoreSingleAnswer(
            abstainQ,
            {
                QuestionID: 'ut-abstain',
                GraphID: TEST_GRAPH_ID,
                Mode: 'canon-on',
                AnswerText: 'No matching Canon concept exists.',
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'abstained',
                ClarificationCandidates: [],
                CanonContextUsed: true,
            },
            options,
        );
        expect(abstained.Passed).toBe(true);

        const hallucinated = ScoreSingleAnswer(
            abstainQ,
            {
                QuestionID: 'ut-abstain',
                GraphID: TEST_GRAPH_ID,
                Mode: 'canon-off',
                AnswerText: 'Inspect brakes every quarter.',
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'answered',
                ClarificationCandidates: [],
                CanonContextUsed: false,
            },
            options,
        );
        expect(hallucinated.Passed).toBe(false);
    });
});

describe('DeterministicFixtureAnswerDriver', () => {
    it('evaluates Canon-ON and Canon-OFF pairs with optional CanonContextProvider and overrides', async () => {
        const q = buildTestQuestion();
        const evalSet = buildTestEvalSet([q]);
        const overrides = new Map([
            [
                BuildQuestionFixtureKey(TEST_GRAPH_ID.toUpperCase(), q.QuestionID),
                {
                    CanonOn: {
                        AnswerText: 'Overridden vwInvoicesOpen answer for $25,000.',
                        CitedLabels: ['Open AR', 'vwInvoicesOpen'],
                        AmbiguityStatus: 'answered' as const,
                    },
                    CanonOff: {
                        AnswerText: 'No view.',
                        CitedLabels: [],
                        AmbiguityStatus: 'answered' as const,
                    },
                },
            ],
        ]);
        const driver = new DeterministicFixtureAnswerDriver({
            ResponseOverrides: overrides,
            CanonContextProvider: async () => '# Canon Context\n- vwInvoicesOpen',
        });

        const pair = await driver.EvaluateQuestionPair(q, evalSet);
        expect(pair.CanonOn.CanonContextUsed).toBe(true);
        expect(pair.CanonOn.CanonContextChars).toBeGreaterThan(10);
        expect(pair.CanonOn.AnswerText).toContain('Overridden');
        expect(pair.CanonOff.CanonContextUsed).toBe(false);
        expect(pair.CanonOff.CanonContextChars).toBe(0);
    });

    it('fails deterministically when a question lacks fixture responses', async () => {
        const q = buildTestQuestion({ FixtureResponses: undefined });
        const evalSet = buildTestEvalSet([q]);
        const driver = new DeterministicFixtureAnswerDriver();

        await expect(driver.EvaluateQuestionPair(q, evalSet)).rejects.toThrow(MissingFixtureResponseError);
    });
});

describe('LiveModelWeeklyAnswerDriver', () => {
    const mockAdapter: LiveModelAnswerAdapter = {
        async GenerateAnswer(ctx: LiveModelInvocationContext): Promise<AnswerCandidate> {
            if (ctx.Mode === 'canon-on') {
                return {
                    QuestionID: ctx.Question.QuestionID,
                    GraphID: ctx.GraphID,
                    Mode: 'canon-on',
                    AnswerText: 'Use vwInvoicesOpen for balances above $25,000.',
                    CitedIDs: [],
                    CitedLabels: ['Open AR', 'vwInvoicesOpen'],
                    AmbiguityStatus: 'answered',
                    ClarificationCandidates: [],
                    CanonContextUsed: true,
                    EstimatedTokens: 120,
                };
            }
            return {
                QuestionID: ctx.Question.QuestionID,
                GraphID: ctx.GraphID,
                Mode: 'canon-off',
                AnswerText: 'Use raw Invoices only.',
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'answered',
                ClarificationCandidates: [],
                CanonContextUsed: false,
                EstimatedTokens: 80,
            };
        },
    };

    it('fails closed when weekly-tier gating is disabled or missing confirmation token', () => {
        expect(
            () =>
                new LiveModelWeeklyAnswerDriver({
                    Enabled: false,
                    WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
                    Adapter: mockAdapter,
                    CanonContextProvider: async () => '# Canon',
                }),
        ).toThrow(LiveModelTierDisabledError);

        expect(
            () =>
                new LiveModelWeeklyAnswerDriver({
                    Enabled: true,
                    WeeklyTierOptIn: 'WRONG_TOKEN',
                    Adapter: mockAdapter,
                    CanonContextProvider: async () => '# Canon',
                }),
        ).toThrow(LiveModelTierDisabledError);
    });

    it('executes paired Canon-ON/Canon-OFF runs via identical rubric and enforces concurrency, retries, and budgets', async () => {
        let attempts = 0;
        const delays: number[] = [];
        const flakyAdapter: LiveModelAnswerAdapter = {
            async GenerateAnswer(ctx: LiveModelInvocationContext): Promise<AnswerCandidate> {
                attempts++;
                if (ctx.Mode === 'canon-on' && attempts === 1) {
                    throw new Error('429 rate limit');
                }
                return mockAdapter.GenerateAnswer(ctx);
            },
        };

        const driver = new LiveModelWeeklyAnswerDriver({
            Enabled: true,
            WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
            Adapter: flakyAdapter,
            CanonContextProvider: async () => '# Canon Context\n- Open AR -> vwInvoicesOpen',
            MaxConcurrency: 1,
            MaxQuestionsPerRun: 5,
            MaxEstimatedTokensPerRun: 500,
            MaxRetries: 2,
            RetryBaseDelayMs: 50,
            DelayFn: async (ms: number) => {
                delays.push(ms);
            },
        });

        const harness = new AnswerEvalHarness(driver);
        const evalSet = buildTestEvalSet([buildTestQuestion()]);
        const report = await harness.RunGraphSet(evalSet, { EvaluatedAtIso: '2026-11-28T00:00:00.000Z' });

        expect(report.Tier).toBe('weekly-live-model');
        expect(delays).toEqual([50]);
        expect(driver.CumulativeTokensUsed).toBe(200);
        expect(report.OverallSummary.CanonOn.MeanAccuracy).toBe(1);
        expect(report.OverallSummary.CanonOff.MeanAccuracy).toBe(0);
        expect(report.OverallSummary.LiftDelta.AccuracyDelta).toBe(1);
    });

    it('fails closed on MaxQuestionsPerRun, MaxEstimatedTokensPerRun, and unrecoverable adapter errors', async () => {
        const twoQuestions = buildTestEvalSet([
            buildTestQuestion({ QuestionID: 'q-1' }),
            buildTestQuestion({ QuestionID: 'q-2' }),
        ]);

        const cappedDriver = new LiveModelWeeklyAnswerDriver({
            Enabled: true,
            WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
            Adapter: mockAdapter,
            CanonContextProvider: async () => '# Canon',
            MaxQuestionsPerRun: 1,
        });
        await expect(new AnswerEvalHarness(cappedDriver).RunGraphSet(twoQuestions)).rejects.toThrow(
            LiveModelBudgetExceededError,
        );

        const tokenCappedDriver = new LiveModelWeeklyAnswerDriver({
            Enabled: true,
            WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
            Adapter: mockAdapter,
            CanonContextProvider: async () => '# Canon',
            MaxEstimatedTokensPerRun: 150,
        });
        await expect(
            new AnswerEvalHarness(tokenCappedDriver).RunGraphSet(buildTestEvalSet([buildTestQuestion()])),
        ).rejects.toThrow(LiveModelBudgetExceededError);

        const failingOffAdapter: LiveModelAnswerAdapter = {
            async GenerateAnswer(ctx: LiveModelInvocationContext): Promise<AnswerCandidate> {
                if (ctx.Mode === 'canon-off') {
                    throw new Error('Upstream model unavailable');
                }
                return mockAdapter.GenerateAnswer(ctx);
            },
        };
        const failingDriver = new LiveModelWeeklyAnswerDriver({
            Enabled: true,
            WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
            Adapter: failingOffAdapter,
            CanonContextProvider: async () => '# Canon',
            MaxRetries: 1,
            RetryBaseDelayMs: 0,
        });

        await expect(
            new AnswerEvalHarness(failingDriver).RunGraphSet(buildTestEvalSet([buildTestQuestion()])),
        ).rejects.toThrow(LiveModelInvocationError);
    });
});

describe('UserCorrectionIngestor (AddUserCorrectionCase)', () => {
    it('validates, deduplicates, assigns canonical ID, scaffolds fixtures, and runs cleanly without mutating inputs', async () => {
        const originalSet = buildTestEvalSet([buildTestQuestion()]);
        const originalSnapshot = JSON.stringify(originalSet);

        const result = AddUserCorrectionCase(originalSet, {
            GraphID: TEST_GRAPH_ID.toUpperCase(), // Verify case-insensitive UUID match via UUIDsEqual
            GraphName: TEST_GRAPH_NAME,
            QuestionText: 'When does a customer enter Credit Hold?',
            CanonicalAnswer: 'Customer accounts enter Credit Hold at 45 days past due per Credit Hold Policy.',
            RequiredFacts: [
                {
                    FactID: 'corr-45d',
                    Label: '45 days threshold',
                    RequiredPhrases: ['45 days'],
                    ForbiddenPhrases: ['90 days'],
                },
            ],
            RequiredCitations: ['Credit Hold Policy'],
            ReportedBy: 'elena.vance@example.com',
            ReportedAtIso: '2026-11-28T12:00:00.000Z',
            PriorWrongAgentAnswer: 'Accounts enter credit hold after 90 days.',
            CorrectionReason: 'Agent cited generic 90-day industry rule instead of 45-day Canon policy.',
            TicketOrRunID: 'RUN-4821',
        });

        // Input object must never be mutated in place
        expect(JSON.stringify(originalSet)).toBe(originalSnapshot);
        expect(result.Added).toBe(true);
        expect(result.Deduplicated).toBe(false);
        expect(result.QuestionID).toMatch(/^unit-test-finance-graph-q-002-corr-/);
        expect(result.UpdatedEvalSet.Questions).toHaveLength(2);
        expect(result.AddedCase.SourceTag).toBe('user-correction');
        expect(result.AddedCase.FixtureResponses?.CanonOn).toBeDefined();
        expect(result.AddedCase.FixtureResponses?.CanonOff).toBeDefined();

        // Deduplicate identical normalized question text
        const dupResult = AddUserCorrectionCase(result.UpdatedEvalSet, {
            GraphID: TEST_GRAPH_ID,
            GraphName: TEST_GRAPH_NAME,
            QuestionText: '  when does a customer enter credit hold  ',
            CanonicalAnswer: '45 days.',
            RequiredFacts: [{ FactID: 'f', Label: '45', RequiredPhrases: ['45 days'] }],
            ReportedBy: 'someone@example.com',
            PriorWrongAgentAnswer: '90 days.',
            CorrectionReason: 'Duplicate check',
        });
        expect(dupResult.Added).toBe(false);
        expect(dupResult.Deduplicated).toBe(true);
        expect(dupResult.QuestionID).toBe(result.QuestionID);

        // Execute newly expanded eval set immediately via DeterministicFixtureAnswerDriver (0 skipped cases)
        const harness = new AnswerEvalHarness(new DeterministicFixtureAnswerDriver());
        const report = await harness.RunGraphSet(result.UpdatedEvalSet);
        expect(report.OverallSummary.QuestionCount).toBe(2);
        expect(report.OverallSummary.CanonOn.PassedCount).toBe(2);
        expect(report.OverallSummary.WinCount).toBe(2);
    });

    it('persists round-trip updates via injectable EvalSetFileStore and rejects invalid correction payloads', async () => {
        const memoryFiles = new Map<string, string>();
        const initialSet = buildTestEvalSet([buildTestQuestion()]);
        const fakePath = '/virtual/eval/finance.json';
        memoryFiles.set(fakePath, JSON.stringify(initialSet));

        const memoryStore: EvalSetFileStore = {
            async ReadText(filePath: string): Promise<string> {
                const text = memoryFiles.get(filePath);
                if (!text) {
                    throw new Error(`Missing virtual file ${filePath}`);
                }
                return text;
            },
            async WriteText(filePath: string, content: string): Promise<void> {
                memoryFiles.set(filePath, content);
            },
        };

        const persisted = await AddUserCorrectionCaseToFile(
            fakePath,
            {
                GraphID: TEST_GRAPH_ID,
                GraphName: TEST_GRAPH_NAME,
                QuestionText: 'What is our currency rounding precision?',
                CanonicalAnswer: 'Round financial metrics to 4 decimal places.',
                RequiredFacts: [{ FactID: 'f-dec', Label: '4 decimal places', RequiredPhrases: ['4 decimal places'] }],
                ReportedBy: 'marcus@example.com',
                PriorWrongAgentAnswer: 'Round to whole dollars.',
                CorrectionReason: 'Missing rounding policy',
            },
            memoryStore,
        );
        expect(persisted.Added).toBe(true);
        const reloaded = JSON.parse(memoryFiles.get(fakePath)!) as PerGraphAnswerEvalSet;
        ValidateAnswerEvalSet(reloaded);
        expect(reloaded.Questions).toHaveLength(2);

        expect(() =>
            AddUserCorrectionCase(initialSet, {
                GraphID: '00000000-0000-0000-0000-000000000999',
                GraphName: TEST_GRAPH_NAME,
                QuestionText: 'Mismatch?',
                CanonicalAnswer: 'Answer',
                RequiredFacts: [{ FactID: 'f', Label: 'l', RequiredPhrases: ['Answer'] }],
                ReportedBy: 'u',
                PriorWrongAgentAnswer: 'wrong',
                CorrectionReason: 'reason',
            }),
        ).toThrow(InvalidAnswerEvalCaseError);
    });

    it('compares candidate reports against a Wave 0 baseline snapshot', async () => {
        const harness = new AnswerEvalHarness(new DeterministicFixtureAnswerDriver());
        const evalSet = buildTestEvalSet([buildTestQuestion()]);
        const baselineReport = await harness.RunGraphSet(evalSet, { EvaluatedAtIso: '2026-11-28T00:00:00.000Z' });
        const baselineSnapshot = CreateWave0AnswerBaselineSnapshot(baselineReport);

        const selfComparison = CompareAnswerEvalAgainstBaseline(baselineReport, baselineSnapshot);
        expect(selfComparison.OverallCanonOnAccuracyDelta).toBe(0);
        expect(selfComparison.RegressedQuestionIDs).toHaveLength(0);
        expect(selfComparison.UnchangedQuestionIDs).toEqual(['ut-q-001']);
    });

    it('throws PairwiseJudgeParseError on missing scores or unknown winner and handles long adversarial fence/slug inputs in linear time', () => {
        expect(() =>
            ParsePairwiseJudgeJson('{"winner":"unknown","accuracyA":1,"completenessA":1,"accuracyB":0,"completenessB":0}'),
        ).toThrow(PairwiseJudgeParseError);
        expect(() =>
            ParsePairwiseJudgeJson('{"winner":"A","accuracyA":1,"completenessA":1,"accuracyB":0}'),
        ).toThrow(PairwiseJudgeParseError);
        expect(() =>
            ParsePairwiseJudgeJson('{"winner":"B","accuracyA":"nan","completenessA":1,"accuracyB":1,"completenessB":1}'),
        ).toThrow(PairwiseJudgeParseError);

        // Long adversarial unclosed fence input must fail quickly without quadratic backtracking
        const adversarialFence = '```json\n' + ' '.repeat(100_000) + 'not-json';
        const fenceStart = Date.now();
        expect(() => ParsePairwiseJudgeJson(adversarialFence)).toThrow(PairwiseJudgeParseError);
        expect(Date.now() - fenceStart).toBeLessThan(250);

        // Valid fenced verdict parses cleanly
        const ok = ParsePairwiseJudgeJson(
            '```json\n{"winner":"A","accuracyA":0.95,"completenessA":0.9,"accuracyB":0.2,"completenessB":0.1,"rationale":"A is grounded"}\n```',
        );
        expect(ok.Winner).toBe('A');
        expect(ok.AccuracyA).toBe(0.95);

        // Long adversarial punctuation input for slugifyIdentifier via AddUserCorrectionCase stays linear-time
        const longPunctQuestion = `${'!@#$%^&*()_+-='.repeat(5000)}what is open ar${'---!!!---'.repeat(5000)}`;
        const slugStart = Date.now();
        const corr = AddUserCorrectionCase(
            { ...buildTestEvalSet([buildTestQuestion()]), GraphName: '---'.repeat(5000) },
            {
                GraphID: TEST_GRAPH_ID,
                GraphName: '---'.repeat(5000),
                QuestionText: longPunctQuestion,
                CanonicalAnswer: 'Open AR is unpaid invoices.',
                RequiredFacts: [{ FactID: 'f-1', Label: 'unpaid', RequiredPhrases: ['unpaid'] }],
                ReportedBy: 'tester@example.com',
                PriorWrongAgentAnswer: 'wrong',
                CorrectionReason: 'adversarial slug timing check',
            },
        );
        expect(Date.now() - slugStart).toBeLessThan(250);
        expect(corr.Added).toBe(true);
        expect(corr.QuestionID).toMatch(/^graph-q-002-corr-what-is-open-ar$/);
    });
});
