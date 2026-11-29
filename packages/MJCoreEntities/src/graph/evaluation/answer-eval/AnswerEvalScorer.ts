/**
 * @fileoverview Deterministic Answer Evaluation Rubric Scorer & Baseline Utilities (D35 / Slice 0.6).
 *
 * Applies one shared, deterministic rubric across both offline CI fixture responses and weekly
 * live-model answers so Canon-ON vs Canon-OFF lift metrics remain directly comparable across tiers.
 *
 * @module @memberjunction/core-entities/graph/evaluation/answer-eval
 */

import { NormalizeUUID, UUIDSet } from '@memberjunction/global';
import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AnswerCandidate,
    type AnswerEvalCorpus,
    type AnswerEvalQuestion,
    type AnswerEvalScorerOptions,
    type AnswerEvalTier,
    type AnswerLiftDelta,
    type AnswerEvalRunReport,
    type BaselineAnswerComparisonReport,
    type GraphAnswerEvalSummary,
    type GraphBaselineComparisonDelta,
    type ModeSummaryMetrics,
    type OverallAnswerEvalSummary,
    type QuestionOutcomeComparison,
    type QuestionPairScoreReport,
    type ResolvedAnswerEvalScorerOptions,
    type SingleModeAnswerScore,
    type Wave0AnswerEvalBaselineSnapshot,
    type Wave0BaselineQuestionSummary,
} from './AnswerEvalTypes';

/** Semantic version of the deterministic answer evaluation rubric. */
export const ANSWER_EVAL_SCORER_VERSION = '1.0.0';

/** Precision rounding scale (4 decimal places) for deterministic floating-point stability across runtimes. */
const METRIC_ROUNDING_SCALE = 10_000; // 4-decimal rounding prevents IEEE-754 drift across platforms

/** Default minimum accuracy required for a question answer to pass rubric evaluation. */
export const DEFAULT_PASS_ACCURACY_THRESHOLD = 0.8; // Default 80% accuracy floor for D35 rubric pass

/** Default minimum completeness required for a question answer to pass rubric evaluation. */
export const DEFAULT_PASS_COMPLETENESS_THRESHOLD = 0.75; // Default 75% fact+citation completeness floor

/** Default weight given to required fact recall inside completeness when citations are expected. */
export const DEFAULT_FACT_COMPLETENESS_WEIGHT = 0.7; // Facts carry primary completeness weight (70%)

/** Default weight given to required citation recall inside completeness when citations are expected. */
export const DEFAULT_CITATION_COMPLETENESS_WEIGHT = 0.3; // Grounding citations carry secondary completeness weight (30%)

/** Partial credit base awarded when an ambiguous question triggers clarification without listing expected candidates. */
const CLARIFICATION_BASE_CREDIT = 0.5; // Half credit for abstaining/clarifying before candidate matching

/** Weight split between ambiguity resolution and required facts on clarify/abstain questions that specify facts. */
const AMBIGUITY_FACT_BLEND_WEIGHT = 0.5; // Equal 50/50 split between ambiguity gate and supporting explanation facts

/** Rounds a floating-point metric deterministically to 4 decimal places. */
export function RoundEvalMetric(value: number): number {
    return Math.round(value * METRIC_ROUNDING_SCALE) / METRIC_ROUNDING_SCALE;
}

/**
 * Normalizes answer text, citation labels, and fact phrases for deterministic matching:
 * strips thousands-separator commas inside numbers (`25,000` -> `25000`), expands `&` to `and`,
 * replaces punctuation with spaces, lowercases, and collapses whitespace.
 */
export function NormalizeAnswerText(input: string): string {
    return input
        .replace(/(\d),(\d)/g, '$1$2')
        .replace(/&/g, ' and ')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}

/**
 * Checks whether `normalizedPhrase` appears as a whole-token sequence inside `normalizedHaystack`.
 */
export function ContainsNormalizedPhrase(normalizedHaystack: string, normalizedPhrase: string): boolean {
    if (!normalizedPhrase) {
        return false;
    }
    return ` ${normalizedHaystack} `.includes(` ${normalizedPhrase} `);
}

/** Resolves optional rubric thresholds and weights to deterministic defaults. */
export function ResolveAnswerEvalScorerOptions(
    options: AnswerEvalScorerOptions = {},
): ResolvedAnswerEvalScorerOptions {
    const factWeight = options.FactCompletenessWeight ?? DEFAULT_FACT_COMPLETENESS_WEIGHT;
    const citationWeight = options.CitationCompletenessWeight ?? DEFAULT_CITATION_COMPLETENESS_WEIGHT;
    const weightSum = factWeight + citationWeight;
    const normalizedFactWeight = weightSum > 0 ? factWeight / weightSum : DEFAULT_FACT_COMPLETENESS_WEIGHT;
    const normalizedCitationWeight = weightSum > 0 ? citationWeight / weightSum : DEFAULT_CITATION_COMPLETENESS_WEIGHT;

    return {
        PassAccuracyThreshold: options.PassAccuracyThreshold ?? DEFAULT_PASS_ACCURACY_THRESHOLD,
        PassCompletenessThreshold: options.PassCompletenessThreshold ?? DEFAULT_PASS_COMPLETENESS_THRESHOLD,
        FactCompletenessWeight: RoundEvalMetric(normalizedFactWeight),
        CitationCompletenessWeight: RoundEvalMetric(normalizedCitationWeight),
    };
}

/**
 * Scores a single {@link AnswerCandidate} (`canon-on` or `canon-off`) against an {@link AnswerEvalQuestion}.
 */
export function ScoreSingleAnswer(
    question: AnswerEvalQuestion,
    candidate: AnswerCandidate,
    options: ResolvedAnswerEvalScorerOptions,
): SingleModeAnswerScore {
    const normalizedAnswer = NormalizeAnswerText(candidate.AnswerText);
    const normalizedFactsText = NormalizeAnswerText(
        [candidate.AnswerText, ...(candidate.StructuredFacts ?? [])].join(' '),
    );

    const matchedFactIDs: string[] = [];
    const missedFactIDs: string[] = [];
    const forbiddenHits: string[] = [];

    for (const fact of question.RequiredFacts) {
        const matched = fact.RequiredPhrases.some((phrase) =>
            ContainsNormalizedPhrase(normalizedFactsText, NormalizeAnswerText(phrase)),
        );
        if (matched) {
            matchedFactIDs.push(fact.FactID);
        } else {
            missedFactIDs.push(fact.FactID);
        }

        for (const forbidden of fact.ForbiddenPhrases ?? []) {
            const normForbidden = NormalizeAnswerText(forbidden);
            if (normForbidden && ContainsNormalizedPhrase(normalizedAnswer, normForbidden)) {
                forbiddenHits.push(forbidden);
            }
        }
    }

    const factRecall =
        question.RequiredFacts.length === 0 ? 1 : matchedFactIDs.length / question.RequiredFacts.length;

    const normalizedCandidateCitations = buildNormalizedCitationSet(candidate);
    const citedIdSet = new UUIDSet(candidate.CitedIDs);
    const matchedCitations: string[] = [];
    const missedCitations: string[] = [];

    for (const reqCitation of question.RequiredCitations) {
        const aliases = question.CitationAliases?.[reqCitation] ?? [];
        const allForms = [reqCitation, ...aliases].map((item) => NormalizeAnswerText(item)).filter(Boolean);
        const found =
            citedIdSet.Has(reqCitation) ||
            allForms.some((form) => normalizedCandidateCitations.has(form));
        if (found) {
            matchedCitations.push(reqCitation);
        } else {
            missedCitations.push(reqCitation);
        }
    }

    const citationRecall =
        question.RequiredCitations.length === 0 ? 1 : matchedCitations.length / question.RequiredCitations.length;

    const ambiguityEval = evaluateAmbiguity(question, candidate, normalizedAnswer);

    const totalFactChecks = question.RequiredFacts.length;
    const forbiddenPenalty =
        forbiddenHits.length === 0
            ? 1
            : Math.max(0, 1 - forbiddenHits.length / Math.max(1, totalFactChecks + forbiddenHits.length));

    let completeness: number;
    let accuracy: number;

    if (question.ExpectedAmbiguity === 'unambiguous') {
        completeness =
            question.RequiredCitations.length > 0
                ? options.FactCompletenessWeight * factRecall + options.CitationCompletenessWeight * citationRecall
                : factRecall;
        accuracy = factRecall * forbiddenPenalty * (ambiguityEval.Matched ? 1 : 0);
    } else {
        const hasFacts = question.RequiredFacts.length > 0;
        const baseCompleteness = hasFacts
            ? AMBIGUITY_FACT_BLEND_WEIGHT * ambiguityEval.Score + AMBIGUITY_FACT_BLEND_WEIGHT * factRecall
            : ambiguityEval.Score;
        completeness =
            question.RequiredCitations.length > 0
                ? options.FactCompletenessWeight * baseCompleteness +
                  options.CitationCompletenessWeight * citationRecall
                : baseCompleteness;
        accuracy = baseCompleteness * forbiddenPenalty;
    }

    const roundedAccuracy = RoundEvalMetric(accuracy);
    const roundedCompleteness = RoundEvalMetric(completeness);
    const passed =
        roundedAccuracy >= options.PassAccuracyThreshold &&
        roundedCompleteness >= options.PassCompletenessThreshold &&
        ambiguityEval.Matched &&
        forbiddenHits.length === 0;

    return {
        Mode: candidate.Mode,
        Accuracy: roundedAccuracy,
        Completeness: roundedCompleteness,
        FactRecall: RoundEvalMetric(factRecall),
        CitationRecall: RoundEvalMetric(citationRecall),
        AmbiguityScore: RoundEvalMetric(ambiguityEval.Score),
        AmbiguityMatched: ambiguityEval.Matched,
        MatchedFactIDs: matchedFactIDs,
        MissedFactIDs: missedFactIDs,
        ForbiddenHits: forbiddenHits,
        MatchedCitations: matchedCitations,
        MissedCitations: missedCitations,
        MatchedClarificationCandidates: ambiguityEval.MatchedCandidates,
        Passed: passed,
        Candidate: candidate,
    };
}

/**
 * Scores a paired Canon-ON and Canon-OFF evaluation for one question and computes the Canon lift delta.
 */
export function ScoreQuestionPair(
    question: AnswerEvalQuestion,
    canonOnCandidate: AnswerCandidate,
    canonOffCandidate: AnswerCandidate,
    options: ResolvedAnswerEvalScorerOptions,
): QuestionPairScoreReport {
    const canonOn = ScoreSingleAnswer(question, canonOnCandidate, options);
    const canonOff = ScoreSingleAnswer(question, canonOffCandidate, options);

    const liftDelta: AnswerLiftDelta = {
        AccuracyDelta: RoundEvalMetric(canonOn.Accuracy - canonOff.Accuracy),
        CompletenessDelta: RoundEvalMetric(canonOn.Completeness - canonOff.Completeness),
        FactRecallDelta: RoundEvalMetric(canonOn.FactRecall - canonOff.FactRecall),
        CitationRecallDelta: RoundEvalMetric(canonOn.CitationRecall - canonOff.CitationRecall),
        AmbiguityScoreDelta: RoundEvalMetric(canonOn.AmbiguityScore - canonOff.AmbiguityScore),
        PassRateDelta: RoundEvalMetric((canonOn.Passed ? 1 : 0) - (canonOff.Passed ? 1 : 0)),
    };

    const outcome = classifyQuestionOutcome(canonOn, canonOff, liftDelta);

    return {
        QuestionID: question.QuestionID,
        GraphID: question.GraphID,
        GraphName: question.GraphName,
        QuestionText: question.QuestionText,
        ExpectedAmbiguity: question.ExpectedAmbiguity,
        SourceTag: question.SourceTag,
        CanonOn: canonOn,
        CanonOff: canonOff,
        LiftDelta: liftDelta,
        Outcome: outcome,
    };
}

/**
 * Aggregates scored question pairs into per-graph summaries and an overall multi-graph report.
 */
export function BuildAnswerEvalRunReport(params: {
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Provenance?: AnswerEvalCorpus['Provenance'];
    readonly DriverName: string;
    readonly Tier: AnswerEvalTier;
    readonly EvaluatedAtIso: string;
    readonly Options: ResolvedAnswerEvalScorerOptions;
    readonly GraphDomains: ReadonlyMap<string, string>;
    readonly QuestionPairs: readonly QuestionPairScoreReport[];
}): AnswerEvalRunReport {
    const byGraph = new Map<string, QuestionPairScoreReport[]>();
    for (const pair of params.QuestionPairs) {
        const key = NormalizeUUID(pair.GraphID);
        const list = byGraph.get(key) ?? [];
        list.push(pair);
        byGraph.set(key, list);
    }

    const perGraphSummaries: GraphAnswerEvalSummary[] = [];
    for (const [normGraphId, pairs] of byGraph.entries()) {
        const first = pairs[0];
        const canonOnSummary = aggregateModeMetrics(pairs.map((p) => p.CanonOn));
        const canonOffSummary = aggregateModeMetrics(pairs.map((p) => p.CanonOff));
        perGraphSummaries.push({
            GraphID: first.GraphID,
            GraphName: first.GraphName,
            Domain: params.GraphDomains.get(normGraphId) ?? 'General',
            QuestionCount: pairs.length,
            CanonOn: canonOnSummary,
            CanonOff: canonOffSummary,
            LiftDelta: computeModeSummaryDelta(canonOnSummary, canonOffSummary),
            WinCount: pairs.filter((p) => p.Outcome === 'canon-win').length,
            LossCount: pairs.filter((p) => p.Outcome === 'canon-loss').length,
            TieCount: pairs.filter((p) => p.Outcome === 'tie').length,
        });
    }

    perGraphSummaries.sort((a, b) => a.GraphName.localeCompare(b.GraphName) || a.GraphID.localeCompare(b.GraphID));

    const overallCanonOn = aggregateModeMetrics(params.QuestionPairs.map((p) => p.CanonOn));
    const overallCanonOff = aggregateModeMetrics(params.QuestionPairs.map((p) => p.CanonOff));

    const overallSummary: OverallAnswerEvalSummary = {
        QuestionCount: params.QuestionPairs.length,
        GraphCount: perGraphSummaries.length,
        CanonOn: overallCanonOn,
        CanonOff: overallCanonOff,
        LiftDelta: computeModeSummaryDelta(overallCanonOn, overallCanonOff),
        WinCount: params.QuestionPairs.filter((p) => p.Outcome === 'canon-win').length,
        LossCount: params.QuestionPairs.filter((p) => p.Outcome === 'canon-loss').length,
        TieCount: params.QuestionPairs.filter((p) => p.Outcome === 'tie').length,
    };

    return {
        SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
        ScorerVersion: ANSWER_EVAL_SCORER_VERSION,
        CorpusName: params.CorpusName,
        CorpusVersion: params.CorpusVersion,
        ...(params.Provenance ? { Provenance: params.Provenance } : {}),
        DriverName: params.DriverName,
        Tier: params.Tier,
        EvaluatedAtIso: params.EvaluatedAtIso,
        Options: params.Options,
        OverallSummary: overallSummary,
        PerGraphSummaries: perGraphSummaries,
        PerQuestion: params.QuestionPairs,
    };
}

/** Builds a serializable Wave 0 baseline snapshot from an {@link AnswerEvalRunReport}. */
export function CreateWave0AnswerBaselineSnapshot(report: AnswerEvalRunReport): Wave0AnswerEvalBaselineSnapshot {
    const perQuestionSummary: Wave0BaselineQuestionSummary[] = report.PerQuestion.map((q) => ({
        QuestionID: q.QuestionID,
        GraphID: q.GraphID,
        CanonOnAccuracy: q.CanonOn.Accuracy,
        CanonOffAccuracy: q.CanonOff.Accuracy,
        AccuracyDelta: q.LiftDelta.AccuracyDelta,
        CanonOnPassed: q.CanonOn.Passed,
        CanonOffPassed: q.CanonOff.Passed,
        Outcome: q.Outcome,
    }));

    return {
        SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
        ScorerVersion: report.ScorerVersion,
        CorpusName: report.CorpusName,
        CorpusVersion: report.CorpusVersion,
        ...(report.Provenance ? { Provenance: report.Provenance } : {}),
        DriverName: report.DriverName,
        Tier: report.Tier,
        Options: report.Options,
        OverallSummary: report.OverallSummary,
        PerGraphSummaries: report.PerGraphSummaries,
        PerQuestionSummary: perQuestionSummary,
    };
}

/**
 * Compares a candidate {@link AnswerEvalRunReport} against a saved {@link Wave0AnswerEvalBaselineSnapshot}
 * to highlight per-graph Canon-ON and Canon-lift improvements or regressions.
 */
export function CompareAnswerEvalAgainstBaseline(
    candidate: AnswerEvalRunReport,
    baseline: Wave0AnswerEvalBaselineSnapshot,
): BaselineAnswerComparisonReport {
    const baseGraphById = new Map<string, GraphAnswerEvalSummary>(
        baseline.PerGraphSummaries.map((g) => [NormalizeUUID(g.GraphID), g]),
    );
    const perGraphDeltas: GraphBaselineComparisonDelta[] = [];

    for (const graph of candidate.PerGraphSummaries) {
        const baseGraph = baseGraphById.get(NormalizeUUID(graph.GraphID));
        if (!baseGraph) {
            continue;
        }
        perGraphDeltas.push({
            GraphID: graph.GraphID,
            GraphName: graph.GraphName,
            CanonOnAccuracyDelta: RoundEvalMetric(graph.CanonOn.MeanAccuracy - baseGraph.CanonOn.MeanAccuracy),
            CanonOffAccuracyDelta: RoundEvalMetric(graph.CanonOff.MeanAccuracy - baseGraph.CanonOff.MeanAccuracy),
            LiftAccuracyDelta: RoundEvalMetric(graph.LiftDelta.AccuracyDelta - baseGraph.LiftDelta.AccuracyDelta),
            CanonOnPassRateDelta: RoundEvalMetric(graph.CanonOn.PassRate - baseGraph.CanonOn.PassRate),
        });
    }

    const baseQuestionById = new Map<string, Wave0BaselineQuestionSummary>(
        baseline.PerQuestionSummary.map((q) => [q.QuestionID, q]),
    );
    const improvedQuestionIDs: string[] = [];
    const regressedQuestionIDs: string[] = [];
    const unchangedQuestionIDs: string[] = [];

    for (const q of candidate.PerQuestion) {
        const baseQ = baseQuestionById.get(q.QuestionID);
        if (!baseQ) {
            continue;
        }
        const diff = RoundEvalMetric(q.CanonOn.Accuracy - baseQ.CanonOnAccuracy);
        if (diff > 0) {
            improvedQuestionIDs.push(q.QuestionID);
        } else if (diff < 0) {
            regressedQuestionIDs.push(q.QuestionID);
        } else {
            unchangedQuestionIDs.push(q.QuestionID);
        }
    }

    return {
        BaselineDriverName: baseline.DriverName,
        CandidateDriverName: candidate.DriverName,
        OverallCanonOnAccuracyDelta: RoundEvalMetric(
            candidate.OverallSummary.CanonOn.MeanAccuracy - baseline.OverallSummary.CanonOn.MeanAccuracy,
        ),
        OverallLiftAccuracyDelta: RoundEvalMetric(
            candidate.OverallSummary.LiftDelta.AccuracyDelta - baseline.OverallSummary.LiftDelta.AccuracyDelta,
        ),
        PerGraphDeltas: perGraphDeltas,
        ImprovedQuestionIDs: improvedQuestionIDs,
        RegressedQuestionIDs: regressedQuestionIDs,
        UnchangedQuestionIDs: unchangedQuestionIDs,
    };
}

function buildNormalizedCitationSet(candidate: AnswerCandidate): Set<string> {
    const out = new Set<string>();
    for (const id of candidate.CitedIDs) {
        const norm = NormalizeAnswerText(id);
        if (norm) {
            out.add(norm);
        }
    }
    for (const label of candidate.CitedLabels) {
        const norm = NormalizeAnswerText(label);
        if (norm) {
            out.add(norm);
        }
    }
    return out;
}

function evaluateAmbiguity(
    question: AnswerEvalQuestion,
    candidate: AnswerCandidate,
    normalizedAnswer: string,
): { Score: number; Matched: boolean; MatchedCandidates: string[] } {
    if (question.ExpectedAmbiguity === 'unambiguous') {
        const matched = candidate.AmbiguityStatus === 'answered';
        return { Score: matched ? 1 : 0, Matched: matched, MatchedCandidates: [] };
    }

    if (question.ExpectedAmbiguity === 'no-match-abstain') {
        const matched = candidate.AmbiguityStatus === 'abstained';
        return { Score: matched ? 1 : 0, Matched: matched, MatchedCandidates: [] };
    }

    // ambiguous-clarify
    if (candidate.AmbiguityStatus !== 'clarified') {
        return { Score: 0, Matched: false, MatchedCandidates: [] };
    }

    const expectedCandidates = question.ExpectedClarificationCandidates ?? [];
    if (expectedCandidates.length === 0) {
        return { Score: 1, Matched: true, MatchedCandidates: [] };
    }

    const normalizedClarificationPool = NormalizeAnswerText(
        [...candidate.ClarificationCandidates, candidate.AnswerText].join(' '),
    );
    const matchedCandidates = expectedCandidates.filter((c) =>
        ContainsNormalizedPhrase(normalizedClarificationPool, NormalizeAnswerText(c)),
    );

    if (matchedCandidates.length === 0) {
        return { Score: CLARIFICATION_BASE_CREDIT, Matched: false, MatchedCandidates: [] };
    }

    const candidateRatio = matchedCandidates.length / expectedCandidates.length;
    const score = CLARIFICATION_BASE_CREDIT + (1 - CLARIFICATION_BASE_CREDIT) * candidateRatio;
    return { Score: score, Matched: true, MatchedCandidates: matchedCandidates };
}

function classifyQuestionOutcome(
    canonOn: SingleModeAnswerScore,
    canonOff: SingleModeAnswerScore,
    liftDelta: AnswerLiftDelta,
): QuestionOutcomeComparison {
    if (liftDelta.AccuracyDelta > 0 || (canonOn.Passed && !canonOff.Passed && liftDelta.AccuracyDelta >= 0)) {
        return 'canon-win';
    }
    if (liftDelta.AccuracyDelta < 0 || (!canonOn.Passed && canonOff.Passed && liftDelta.AccuracyDelta <= 0)) {
        return 'canon-loss';
    }
    if (liftDelta.CompletenessDelta > 0) {
        return 'canon-win';
    }
    if (liftDelta.CompletenessDelta < 0) {
        return 'canon-loss';
    }
    return 'tie';
}

function aggregateModeMetrics(scores: readonly SingleModeAnswerScore[]): ModeSummaryMetrics {
    const count = scores.length;
    if (count === 0) {
        return {
            QuestionCount: 0,
            PassedCount: 0,
            PassRate: 0,
            MeanAccuracy: 0,
            MeanCompleteness: 0,
            MeanFactRecall: 0,
            MeanCitationRecall: 0,
            MeanAmbiguityScore: 0,
            ForbiddenHitCount: 0,
        };
    }

    const passedCount = scores.filter((s) => s.Passed).length;
    const sum = (getter: (s: SingleModeAnswerScore) => number): number =>
        scores.reduce((acc, s) => acc + getter(s), 0);

    return {
        QuestionCount: count,
        PassedCount: passedCount,
        PassRate: RoundEvalMetric(passedCount / count),
        MeanAccuracy: RoundEvalMetric(sum((s) => s.Accuracy) / count),
        MeanCompleteness: RoundEvalMetric(sum((s) => s.Completeness) / count),
        MeanFactRecall: RoundEvalMetric(sum((s) => s.FactRecall) / count),
        MeanCitationRecall: RoundEvalMetric(sum((s) => s.CitationRecall) / count),
        MeanAmbiguityScore: RoundEvalMetric(sum((s) => s.AmbiguityScore) / count),
        ForbiddenHitCount: scores.reduce((acc, s) => acc + s.ForbiddenHits.length, 0),
    };
}

function computeModeSummaryDelta(canonOn: ModeSummaryMetrics, canonOff: ModeSummaryMetrics): AnswerLiftDelta {
    return {
        AccuracyDelta: RoundEvalMetric(canonOn.MeanAccuracy - canonOff.MeanAccuracy),
        CompletenessDelta: RoundEvalMetric(canonOn.MeanCompleteness - canonOff.MeanCompleteness),
        FactRecallDelta: RoundEvalMetric(canonOn.MeanFactRecall - canonOff.MeanFactRecall),
        CitationRecallDelta: RoundEvalMetric(canonOn.MeanCitationRecall - canonOff.MeanCitationRecall),
        AmbiguityScoreDelta: RoundEvalMetric(canonOn.MeanAmbiguityScore - canonOff.MeanAmbiguityScore),
        PassRateDelta: RoundEvalMetric(canonOn.PassRate - canonOff.PassRate),
    };
}
