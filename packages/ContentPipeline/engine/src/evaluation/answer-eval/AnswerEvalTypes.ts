/**
 * @fileoverview Strongly-typed contracts for the Canon Per-Graph Answer Evaluation Harness (D35 / Slice 0.6).
 *
 * Defines the unified `canon-answer-eval/v1` schema shared across fixed per-graph evaluation sets,
 * deterministic harness unit-test fixtures, live-model runs with both-order pairwise judging (D34),
 * user-correction case ingestion, rubric scoring, Canon-ON vs Canon-OFF lift metrics, and Wave 0
 * live-model baseline snapshots.
 *
 * @module @memberjunction/content-pipeline
 */

import type { MJGraphConceptEntity } from '@memberjunction/core-entities';

/** Canonical schema version shared across evaluation sets, drivers, corrections, and baselines. */
export const ANSWER_EVAL_SCHEMA_VERSION = 'canon-answer-eval/v1' as const;

/** Execution mode indicating whether Canon context was supplied to the answering system. */
export type AnswerEvalMode = 'canon-on' | 'canon-off';

/** Evaluation tier separating deterministic offline CI fixtures from scheduled live-model runs. */
export type AnswerEvalTier = 'deterministic-fixture' | 'weekly-live-model';

/** Expected ambiguity handling behavior for an evaluation question. */
export type ExpectedAmbiguityBehavior = 'unambiguous' | 'ambiguous-clarify' | 'no-match-abstain';

/** Ambiguity behavior reported by an answering system candidate. */
export type CandidateAmbiguityStatus = 'answered' | 'clarified' | 'abstained';

/** Outcome comparison between Canon-ON and Canon-OFF for a single question. */
export type QuestionOutcomeComparison = 'canon-win' | 'canon-loss' | 'tie';

/** Single required atomic fact (with synonym aliases and optional forbidden phrases) for an answer. */
export interface AnswerFactExpectation {
    readonly FactID: string;
    readonly Label: string;
    /** Any one phrase (normalized) found in the answer text or structured facts satisfies this requirement. */
    readonly RequiredPhrases: readonly string[];
    /** Optional contradictory or stale phrases that must not appear in a correct answer. */
    readonly ForbiddenPhrases?: readonly string[];
}

/** Deterministic canned response used by {@link DeterministicFixtureAnswerDriver} for offline CI runs. */
export interface DeterministicModeResponse {
    readonly AnswerText: string;
    readonly CitedIDs?: readonly string[];
    readonly CitedLabels?: readonly string[];
    readonly AmbiguityStatus: CandidateAmbiguityStatus;
    readonly ClarificationCandidates?: readonly string[];
    readonly StructuredFacts?: readonly string[];
    readonly CanonContextMarkdown?: string | null;
}

/** Provenance metadata captured when a user answer correction is promoted into a regression case. */
export interface UserCorrectionAuditMetadata {
    readonly ReportedBy: string;
    readonly ReportedAtIso: string;
    readonly PriorWrongAgentAnswer: string;
    readonly CorrectionReason: string;
    readonly TicketOrRunID?: string;
}

/** Single fixed evaluation question belonging to a specific semantic graph. */
export interface AnswerEvalQuestion {
    readonly QuestionID: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain: string;
    readonly QuestionText: string;
    readonly CanonicalAnswer: string;
    readonly RequiredFacts: readonly AnswerFactExpectation[];
    readonly RequiredCitations: readonly string[];
    readonly CitationAliases?: Readonly<Record<string, readonly string[]>>;
    readonly ExpectedAmbiguity: ExpectedAmbiguityBehavior;
    readonly ExpectedClarificationCandidates?: readonly string[];
    readonly ConceptStatus?: MJGraphConceptEntity['Status'];
    readonly SourceTag: 'wave0-seed' | 'user-correction';
    readonly CorrectionMetadata?: UserCorrectionAuditMetadata;
    readonly FixtureResponses?: {
        readonly CanonOn: DeterministicModeResponse;
        readonly CanonOff: DeterministicModeResponse;
    };
    readonly Notes?: string;
}

/** Fixed answer evaluation set scoped to a single semantic graph. */
export interface PerGraphAnswerEvalSet {
    readonly SchemaVersion: typeof ANSWER_EVAL_SCHEMA_VERSION;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain: string;
    readonly Version: string;
    readonly Description: string;
    readonly Questions: readonly AnswerEvalQuestion[];
}

/** Provenance metadata distinguishing offline synthetic fixtures from live-model / sponsor-checked corpora. */
export interface AnswerEvalProvenance {
    /** Model or human labeler that drafted the questions and deterministic fixture responses. */
    readonly DraftedByModel: string;
    /** Sponsor spot-check sign-off status per Precondition 5. */
    readonly SponsorSpotCheckStatus: 'Pending' | 'Completed';
    /** Whether the corpus uses hand-authored synthetic deterministic fixtures or live-model evaluations. */
    readonly CorpusKind: 'synthetic-fixture-unit-test' | 'live-model-evaluation';
    /** Optional provenance notes. */
    readonly Notes?: string;
}

/** Multi-graph corpus combining per-graph evaluation sets. */
export interface AnswerEvalCorpus {
    readonly SchemaVersion: typeof ANSWER_EVAL_SCHEMA_VERSION;
    readonly CorpusName: string;
    readonly Version: string;
    readonly Provenance?: AnswerEvalProvenance;
    readonly Graphs: readonly PerGraphAnswerEvalSet[];
}

/** Structured answer envelope emitted by both deterministic and weekly live-model drivers. */
export interface AnswerCandidate {
    readonly QuestionID: string;
    readonly GraphID: string;
    readonly Mode: AnswerEvalMode;
    readonly AnswerText: string;
    readonly CitedIDs: readonly string[];
    readonly CitedLabels: readonly string[];
    readonly AmbiguityStatus: CandidateAmbiguityStatus;
    readonly ClarificationCandidates: readonly string[];
    readonly StructuredFacts?: readonly string[];
    readonly CanonContextUsed: boolean;
    readonly CanonContextChars?: number;
    readonly EstimatedTokens?: number;
    readonly LatencyMs?: number;
}

/** Configurable rubric options for scoring Canon-ON and Canon-OFF answers. */
export interface AnswerEvalScorerOptions {
    /** Minimum accuracy score (0..1) required to count a question as passed (default 0.8). */
    readonly PassAccuracyThreshold?: number;
    /** Minimum completeness score (0..1) required to count a question as passed (default 0.75). */
    readonly PassCompletenessThreshold?: number;
    /** Weight applied to fact recall in completeness when citations exist (default 0.7). */
    readonly FactCompletenessWeight?: number;
    /** Weight applied to citation recall in completeness when citations exist (default 0.3). */
    readonly CitationCompletenessWeight?: number;
}

/** Fully resolved rubric configuration with defaults applied. */
export interface ResolvedAnswerEvalScorerOptions {
    readonly PassAccuracyThreshold: number;
    readonly PassCompletenessThreshold: number;
    readonly FactCompletenessWeight: number;
    readonly CitationCompletenessWeight: number;
}

/** Detailed rubric score for a single `(Question, Mode)` evaluation. */
export interface SingleModeAnswerScore {
    readonly Mode: AnswerEvalMode;
    readonly Accuracy: number;
    readonly Completeness: number;
    readonly FactRecall: number;
    readonly CitationRecall: number;
    readonly AmbiguityScore: number;
    readonly AmbiguityMatched: boolean;
    readonly MatchedFactIDs: readonly string[];
    readonly MissedFactIDs: readonly string[];
    readonly ForbiddenHits: readonly string[];
    readonly MatchedCitations: readonly string[];
    readonly MissedCitations: readonly string[];
    readonly MatchedClarificationCandidates: readonly string[];
    readonly Passed: boolean;
    readonly Candidate: AnswerCandidate;
}

/** Delta between Canon-ON and Canon-OFF metrics (`CanonOn - CanonOff`). */
export interface AnswerLiftDelta {
    readonly AccuracyDelta: number;
    readonly CompletenessDelta: number;
    readonly FactRecallDelta: number;
    readonly CitationRecallDelta: number;
    readonly AmbiguityScoreDelta: number;
    readonly PassRateDelta: number;
}

/** Paired Canon-ON vs Canon-OFF evaluation result for one question. */
export interface QuestionPairScoreReport {
    readonly QuestionID: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly QuestionText: string;
    readonly ExpectedAmbiguity: ExpectedAmbiguityBehavior;
    readonly SourceTag: AnswerEvalQuestion['SourceTag'];
    readonly CanonOn: SingleModeAnswerScore;
    readonly CanonOff: SingleModeAnswerScore;
    readonly LiftDelta: AnswerLiftDelta;
    readonly Outcome: QuestionOutcomeComparison;
}

/** Aggregate evaluation metrics for one execution mode (`canon-on` or `canon-off`). */
export interface ModeSummaryMetrics {
    readonly QuestionCount: number;
    readonly PassedCount: number;
    readonly PassRate: number;
    readonly MeanAccuracy: number;
    readonly MeanCompleteness: number;
    readonly MeanFactRecall: number;
    readonly MeanCitationRecall: number;
    readonly MeanAmbiguityScore: number;
    readonly ForbiddenHitCount: number;
}

/** Per-graph evaluation summary comparing Canon-ON against Canon-OFF. */
export interface GraphAnswerEvalSummary {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain: string;
    readonly QuestionCount: number;
    readonly CanonOn: ModeSummaryMetrics;
    readonly CanonOff: ModeSummaryMetrics;
    readonly LiftDelta: AnswerLiftDelta;
    readonly WinCount: number;
    readonly LossCount: number;
    readonly TieCount: number;
}

/** Aggregate cross-graph summary across all evaluated graphs. */
export interface OverallAnswerEvalSummary {
    readonly QuestionCount: number;
    readonly GraphCount: number;
    readonly CanonOn: ModeSummaryMetrics;
    readonly CanonOff: ModeSummaryMetrics;
    readonly LiftDelta: AnswerLiftDelta;
    readonly WinCount: number;
    readonly LossCount: number;
    readonly TieCount: number;
}

/** Full multi-graph evaluation report produced by {@link AnswerEvalHarness}. */
export interface AnswerEvalRunReport {
    readonly SchemaVersion: typeof ANSWER_EVAL_SCHEMA_VERSION;
    readonly ScorerVersion: string;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Provenance?: AnswerEvalProvenance;
    readonly DriverName: string;
    readonly Tier: AnswerEvalTier;
    readonly EvaluatedAtIso: string;
    readonly Options: ResolvedAnswerEvalScorerOptions;
    readonly OverallSummary: OverallAnswerEvalSummary;
    readonly PerGraphSummaries: readonly GraphAnswerEvalSummary[];
    readonly PerQuestion: readonly QuestionPairScoreReport[];
}

/** Compact per-question entry persisted inside the Wave 0 baseline JSON snapshot. */
export interface Wave0BaselineQuestionSummary {
    readonly QuestionID: string;
    readonly GraphID: string;
    readonly CanonOnAccuracy: number;
    readonly CanonOffAccuracy: number;
    readonly AccuracyDelta: number;
    readonly CanonOnPassed: boolean;
    readonly CanonOffPassed: boolean;
    readonly Outcome: QuestionOutcomeComparison;
}

/** Machine-readable Wave 0 answer evaluation baseline snapshot (`plans/complete/canon/canon-wave0-answer-eval-baseline.json`). */
export interface Wave0AnswerEvalBaselineSnapshot {
    readonly SchemaVersion: typeof ANSWER_EVAL_SCHEMA_VERSION;
    readonly ScorerVersion: string;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Provenance?: AnswerEvalProvenance;
    readonly DriverName: string;
    readonly Tier: AnswerEvalTier;
    readonly Options: ResolvedAnswerEvalScorerOptions;
    readonly OverallSummary: OverallAnswerEvalSummary;
    readonly PerGraphSummaries: readonly GraphAnswerEvalSummary[];
    readonly PerQuestionSummary: readonly Wave0BaselineQuestionSummary[];
}

/** Per-graph comparison delta between a candidate run and a saved Wave 0 baseline. */
export interface GraphBaselineComparisonDelta {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly CanonOnAccuracyDelta: number;
    readonly CanonOffAccuracyDelta: number;
    readonly LiftAccuracyDelta: number;
    readonly CanonOnPassRateDelta: number;
}

/** Programmatic comparison report between a candidate run and a saved Wave 0 baseline. */
export interface BaselineAnswerComparisonReport {
    readonly BaselineDriverName: string;
    readonly CandidateDriverName: string;
    readonly OverallCanonOnAccuracyDelta: number;
    readonly OverallLiftAccuracyDelta: number;
    readonly PerGraphDeltas: readonly GraphBaselineComparisonDelta[];
    readonly ImprovedQuestionIDs: readonly string[];
    readonly RegressedQuestionIDs: readonly string[];
    readonly UnchangedQuestionIDs: readonly string[];
}

/** Callback resolving live or pre-rendered Canon Markdown context for a question when `Mode === 'canon-on'`. */
export type CanonContextProvider = (question: AnswerEvalQuestion, evalSet: PerGraphAnswerEvalSet) => Promise<string | null>;

/** Driver contract executed by {@link AnswerEvalHarness} for paired Canon-ON and Canon-OFF scoring. */
export interface IAnswerEvaluationDriver {
    readonly Name: string;
    readonly Tier: AnswerEvalTier;
    EvaluateQuestionPair(
        question: AnswerEvalQuestion,
        evalSet: PerGraphAnswerEvalSet,
    ): Promise<{ readonly CanonOn: AnswerCandidate; readonly CanonOff: AnswerCandidate }>;
}

/** Context passed to {@link LiveModelAnswerAdapter.GenerateAnswer} in the weekly live-model tier. */
export interface LiveModelInvocationContext {
    readonly Question: AnswerEvalQuestion;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Mode: AnswerEvalMode;
    readonly CanonContextMarkdown: string | null;
    readonly Attempt: number;
}

/** Pluggable typed adapter contract implemented by live LLM answer providers in the weekly evaluation tier. */
export interface LiveModelAnswerAdapter {
    GenerateAnswer(context: LiveModelInvocationContext): Promise<AnswerCandidate>;
}

/** Configuration for {@link LiveModelWeeklyAnswerDriver} with explicit fail-closed gating and cost caps. */
export interface LiveModelWeeklyDriverConfig {
    /** Must be explicitly `true` to permit live-model invocations. */
    readonly Enabled: boolean;
    /** Explicit confirmation token (`WEEKLY_LIVE_MODEL_CONFIRMED`) preventing accidental CI execution. */
    readonly WeeklyTierOptIn: string;
    readonly DriverName?: string;
    readonly Adapter: LiveModelAnswerAdapter;
    readonly CanonContextProvider: CanonContextProvider;
    /** Maximum concurrent paired question evaluations (defaults to 2). */
    readonly MaxConcurrency?: number;
    /** Maximum questions permitted per run before failing closed (defaults to 50). */
    readonly MaxQuestionsPerRun?: number;
    /** Optional cumulative token ceiling across Canon-ON + Canon-OFF invocations. */
    readonly MaxEstimatedTokensPerRun?: number;
    /** Maximum transient adapter retry attempts per invocation (defaults to 2). */
    readonly MaxRetries?: number;
    /** Initial backoff delay in milliseconds before retrying a failed adapter invocation (defaults to 250). */
    readonly RetryBaseDelayMs?: number;
    /** Optional delay implementation injected by tests to avoid real wall-clock waits. */
    readonly DelayFn?: (ms: number) => Promise<void>;
}

/** Input payload for appending a user's answer correction as a regression evaluation case. */
export interface UserCorrectionInput {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain?: string;
    readonly QuestionText: string;
    readonly CanonicalAnswer: string;
    readonly RequiredFacts: readonly AnswerFactExpectation[];
    readonly RequiredCitations?: readonly string[];
    readonly CitationAliases?: Readonly<Record<string, readonly string[]>>;
    readonly ExpectedAmbiguity?: ExpectedAmbiguityBehavior;
    readonly ExpectedClarificationCandidates?: readonly string[];
    readonly ConceptStatus?: MJGraphConceptEntity['Status'];
    readonly ReportedBy: string;
    readonly ReportedAtIso?: string;
    readonly PriorWrongAgentAnswer: string;
    readonly CorrectionReason: string;
    readonly TicketOrRunID?: string;
    readonly CanonOnFixtureResponse?: DeterministicModeResponse;
    readonly CanonOffFixtureResponse?: DeterministicModeResponse;
    readonly Notes?: string;
}

/** Result returned by {@link AddUserCorrectionCase} and {@link AddUserCorrectionCaseToFile}. */
export interface AddUserCorrectionResult {
    readonly Added: boolean;
    readonly Deduplicated: boolean;
    readonly QuestionID: string;
    readonly UpdatedEvalSet: PerGraphAnswerEvalSet;
    readonly AddedCase: AnswerEvalQuestion;
    readonly SerializedJson: string;
}

/** Injectable text persistence interface so user-correction file updates are testable without mutating repo fixtures. */
export interface EvalSetFileStore {
    ReadText(filePath: string): Promise<string>;
    WriteText(filePath: string, content: string): Promise<void>;
}
