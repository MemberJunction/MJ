/**
 * @fileoverview Execution drivers for the Canon Answer Evaluation Harness (D35 / Slice 0.6).
 *
 * Provides two cleanly separated drivers sharing the identical {@link AnswerCandidate} output
 * contract:
 * 1. {@link DeterministicFixtureAnswerDriver} — zero-flake offline CI driver backed by per-question
 *    Canon-ON / Canon-OFF fixture responses and optional live `CanonContextProvider` rendering.
 * 2. {@link LiveModelWeeklyAnswerDriver} — fail-closed weekly live-model tier driver wrapping a
 *    pluggable {@link LiveModelAnswerAdapter} with concurrency limits, retry/backoff, and token caps.
 *
 * @module @memberjunction/core-entities/graph/evaluation/answer-eval
 */

import { NormalizeUUID } from '@memberjunction/global';
import type {
    AnswerCandidate,
    AnswerEvalMode,
    AnswerEvalQuestion,
    AnswerEvalTier,
    CanonContextProvider,
    DeterministicModeResponse,
    IAnswerEvaluationDriver,
    LiveModelAnswerAdapter,
    LiveModelWeeklyDriverConfig,
    PerGraphAnswerEvalSet,
} from './AnswerEvalTypes';

/** Explicit confirmation string required to unlock {@link LiveModelWeeklyAnswerDriver}. */
export const WEEKLY_LIVE_MODEL_OPT_IN_TOKEN = 'WEEKLY_LIVE_MODEL_CONFIRMED' as const;

/** Default maximum concurrent question-pair evaluations in weekly live-model mode. */
const DEFAULT_MAX_CONCURRENCY = 2; // Bounds parallel LLM API calls to avoid provider rate-limit bursts

/** Default maximum questions evaluated in a single weekly live-model run. */
const DEFAULT_MAX_QUESTIONS_PER_RUN = 50; // Cost-guard cap per scheduled weekly run unless overridden

/** Default retry attempts per transient live-model adapter failure. */
const DEFAULT_MAX_RETRIES = 2; // Absorbs transient 429/5xx network errors without masking persistent failures

/** Default initial exponential backoff delay in milliseconds between live-model retries. */
const DEFAULT_RETRY_BASE_DELAY_MS = 250; // Quarter-second base backoff for transient rate-limit retries

/** Error thrown when a deterministic fixture evaluation encounters a question with no fixture outputs. */
export class MissingFixtureResponseError extends Error {
    public readonly QuestionID: string;
    public readonly GraphID: string;

    public constructor(questionId: string, graphId: string) {
        super(
            `DeterministicFixtureAnswerDriver requires Canon-ON and Canon-OFF fixture responses for question '${questionId}' in graph '${graphId}'.`,
        );
        this.name = 'MissingFixtureResponseError';
        this.QuestionID = questionId;
        this.GraphID = graphId;
    }
}

/** Error thrown when {@link LiveModelWeeklyAnswerDriver} is invoked without explicit weekly-tier opt-in. */
export class LiveModelTierDisabledError extends Error {
    public constructor(reason: string) {
        super(`LiveModelWeeklyAnswerDriver failed closed: ${reason}`);
        this.name = 'LiveModelTierDisabledError';
    }
}

/** Error thrown when a live-model run exceeds configured question-count or token budgets. */
export class LiveModelBudgetExceededError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'LiveModelBudgetExceededError';
    }
}

/** Error thrown when either half of a paired Canon-ON/Canon-OFF live-model invocation fails. */
export class LiveModelInvocationError extends Error {
    public readonly QuestionID: string;
    public readonly GraphID: string;
    public readonly Mode: AnswerEvalMode;

    public constructor(questionId: string, graphId: string, mode: AnswerEvalMode, message: string) {
        super(
            `LiveModelWeeklyAnswerDriver failed during ${mode} invocation for question '${questionId}' (graph '${graphId}'): ${message}`,
        );
        this.name = 'LiveModelInvocationError';
        this.QuestionID = questionId;
        this.GraphID = graphId;
        this.Mode = mode;
    }
}

/** Optional configuration for {@link DeterministicFixtureAnswerDriver}. */
export interface DeterministicFixtureDriverOptions {
    readonly DriverName?: string;
    /** Optional per-question fixture response overrides keyed by `normalizedGraphId::questionId`. */
    readonly ResponseOverrides?: ReadonlyMap<
        string,
        { readonly CanonOn: DeterministicModeResponse; readonly CanonOff: DeterministicModeResponse }
    >;
    /** Optional Canon context resolver (e.g. `CanonGraphEngine.RenderCanonDocument`) exercised during `canon-on`. */
    readonly CanonContextProvider?: CanonContextProvider;
}

/** Builds the deterministic lookup key used by {@link DeterministicFixtureDriverOptions.ResponseOverrides}. */
export function BuildQuestionFixtureKey(graphId: string, questionId: string): string {
    return `${NormalizeUUID(graphId)}::${questionId.trim()}`;
}

/**
 * Offline CI driver that evaluates each question in both `canon-on` and `canon-off` modes
 * using deterministic fixture responses and optional live {@link CanonContextProvider} resolution.
 */
export class DeterministicFixtureAnswerDriver implements IAnswerEvaluationDriver {
    public readonly Name: string;
    public readonly Tier: AnswerEvalTier = 'deterministic-fixture';
    private readonly responseOverrides?: ReadonlyMap<
        string,
        { readonly CanonOn: DeterministicModeResponse; readonly CanonOff: DeterministicModeResponse }
    >;
    private readonly canonContextProvider?: CanonContextProvider;

    public constructor(options: DeterministicFixtureDriverOptions = {}) {
        this.Name = options.DriverName?.trim() || 'Wave0-DeterministicFixtureDriver';
        this.responseOverrides = options.ResponseOverrides;
        this.canonContextProvider = options.CanonContextProvider;
    }

    public async EvaluateQuestionPair(
        question: AnswerEvalQuestion,
        evalSet: PerGraphAnswerEvalSet,
    ): Promise<{ readonly CanonOn: AnswerCandidate; readonly CanonOff: AnswerCandidate }> {
        const key = BuildQuestionFixtureKey(question.GraphID, question.QuestionID);
        const responses = this.responseOverrides?.get(key) ?? question.FixtureResponses;
        if (!responses) {
            throw new MissingFixtureResponseError(question.QuestionID, question.GraphID);
        }

        const resolvedContext = this.canonContextProvider
            ? await this.canonContextProvider(question, evalSet)
            : (responses.CanonOn.CanonContextMarkdown ?? null);

        const canonOn = toAnswerCandidate(
            question,
            'canon-on',
            responses.CanonOn,
            true,
            resolvedContext ? resolvedContext.length : undefined,
        );
        const canonOff = toAnswerCandidate(question, 'canon-off', responses.CanonOff, false, 0);

        return { CanonOn: canonOn, CanonOff: canonOff };
    }
}

/**
 * Weekly live-model tier driver wrapping a typed {@link LiveModelAnswerAdapter} with fail-closed
 * gating, concurrency bounds, retry/backoff, and question/token budget enforcement.
 */
export class LiveModelWeeklyAnswerDriver implements IAnswerEvaluationDriver {
    public readonly Name: string;
    public readonly Tier: AnswerEvalTier = 'weekly-live-model';
    public readonly RecommendedConcurrency: number;

    private readonly adapter: LiveModelAnswerAdapter;
    private readonly canonContextProvider: CanonContextProvider;
    private readonly maxQuestionsPerRun: number;
    private readonly maxEstimatedTokensPerRun?: number;
    private readonly maxRetries: number;
    private readonly retryBaseDelayMs: number;
    private readonly delayFn: (ms: number) => Promise<void>;
    private cumulativeTokensUsed = 0;

    public constructor(config: LiveModelWeeklyDriverConfig) {
        if (config.Enabled !== true) {
            throw new LiveModelTierDisabledError('config.Enabled must be explicitly true.');
        }
        if (config.WeeklyTierOptIn !== WEEKLY_LIVE_MODEL_OPT_IN_TOKEN) {
            throw new LiveModelTierDisabledError(
                `config.WeeklyTierOptIn must equal '${WEEKLY_LIVE_MODEL_OPT_IN_TOKEN}'.`,
            );
        }

        const concurrency = config.MaxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
        const maxQuestions = config.MaxQuestionsPerRun ?? DEFAULT_MAX_QUESTIONS_PER_RUN;
        const maxRetries = config.MaxRetries ?? DEFAULT_MAX_RETRIES;
        const baseDelay = config.RetryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;

        if (!Number.isInteger(concurrency) || concurrency < 1) {
            throw new LiveModelTierDisabledError('MaxConcurrency must be an integer >= 1.');
        }
        if (!Number.isInteger(maxQuestions) || maxQuestions < 1) {
            throw new LiveModelTierDisabledError('MaxQuestionsPerRun must be an integer >= 1.');
        }
        if (!Number.isInteger(maxRetries) || maxRetries < 0) {
            throw new LiveModelTierDisabledError('MaxRetries must be an integer >= 0.');
        }

        this.Name = config.DriverName?.trim() || 'WeeklyLiveModelDriver';
        this.RecommendedConcurrency = concurrency;
        this.maxQuestionsPerRun = maxQuestions;
        this.maxEstimatedTokensPerRun = config.MaxEstimatedTokensPerRun;
        this.maxRetries = maxRetries;
        this.retryBaseDelayMs = Math.max(0, baseDelay);
        this.delayFn =
            config.DelayFn ??
            ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
        this.adapter = config.Adapter;
        this.canonContextProvider = config.CanonContextProvider;
    }

    /** Resets the per-run token accumulator before starting a new evaluation run. */
    public ResetRunCounters(): void {
        this.cumulativeTokensUsed = 0;
    }

    /** Returns total tokens observed across completed invocations in the current run. */
    public get CumulativeTokensUsed(): number {
        return this.cumulativeTokensUsed;
    }

    /** Validates that the requested question count fits inside `MaxQuestionsPerRun`. */
    public ValidateRunBudget(totalQuestions: number): void {
        if (totalQuestions > this.maxQuestionsPerRun) {
            throw new LiveModelBudgetExceededError(
                `Requested ${totalQuestions} questions exceeds MaxQuestionsPerRun (${this.maxQuestionsPerRun}).`,
            );
        }
    }

    public async EvaluateQuestionPair(
        question: AnswerEvalQuestion,
        evalSet: PerGraphAnswerEvalSet,
    ): Promise<{ readonly CanonOn: AnswerCandidate; readonly CanonOff: AnswerCandidate }> {
        const canonContextMarkdown = await this.canonContextProvider(question, evalSet);
        const canonOn = await this.invokeWithRetry(question, 'canon-on', canonContextMarkdown);
        const canonOff = await this.invokeWithRetry(question, 'canon-off', null);
        return { CanonOn: canonOn, CanonOff: canonOff };
    }

    private async invokeWithRetry(
        question: AnswerEvalQuestion,
        mode: AnswerEvalMode,
        canonContextMarkdown: string | null,
    ): Promise<AnswerCandidate> {
        let lastErrorMessage = 'Unknown invocation error';
        for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
            this.assertTokenBudgetAvailable();
            try {
                const candidate = await this.adapter.GenerateAnswer({
                    Question: question,
                    GraphID: question.GraphID,
                    GraphName: question.GraphName,
                    Mode: mode,
                    CanonContextMarkdown: canonContextMarkdown,
                    Attempt: attempt,
                });
                const normalized: AnswerCandidate = {
                    ...candidate,
                    QuestionID: question.QuestionID,
                    GraphID: question.GraphID,
                    Mode: mode,
                    CanonContextUsed: mode === 'canon-on' && Boolean(canonContextMarkdown?.trim()),
                    CanonContextChars: mode === 'canon-on' ? (canonContextMarkdown?.length ?? 0) : 0,
                };
                if (typeof normalized.EstimatedTokens === 'number' && normalized.EstimatedTokens > 0) {
                    this.cumulativeTokensUsed += normalized.EstimatedTokens;
                    this.assertTokenBudgetAvailable();
                }
                return normalized;
            } catch (error) {
                if (error instanceof LiveModelBudgetExceededError) {
                    throw error;
                }
                lastErrorMessage = error instanceof Error ? error.message : String(error);
                if (attempt <= this.maxRetries && this.retryBaseDelayMs > 0) {
                    const backoffMs = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
                    await this.delayFn(backoffMs);
                }
            }
        }
        throw new LiveModelInvocationError(question.QuestionID, question.GraphID, mode, lastErrorMessage);
    }

    private assertTokenBudgetAvailable(): void {
        if (
            typeof this.maxEstimatedTokensPerRun === 'number' &&
            this.cumulativeTokensUsed > this.maxEstimatedTokensPerRun
        ) {
            throw new LiveModelBudgetExceededError(
                `Cumulative estimated tokens (${this.cumulativeTokensUsed}) exceeded MaxEstimatedTokensPerRun (${this.maxEstimatedTokensPerRun}).`,
            );
        }
    }
}

function toAnswerCandidate(
    question: AnswerEvalQuestion,
    mode: AnswerEvalMode,
    response: DeterministicModeResponse,
    canonContextUsed: boolean,
    canonContextChars: number | undefined,
): AnswerCandidate {
    return {
        QuestionID: question.QuestionID,
        GraphID: question.GraphID,
        Mode: mode,
        AnswerText: response.AnswerText,
        CitedIDs: [...(response.CitedIDs ?? [])],
        CitedLabels: [...(response.CitedLabels ?? [])],
        AmbiguityStatus: response.AmbiguityStatus,
        ClarificationCandidates: [...(response.ClarificationCandidates ?? [])],
        StructuredFacts: response.StructuredFacts ? [...response.StructuredFacts] : undefined,
        CanonContextUsed: canonContextUsed,
        CanonContextChars: canonContextChars,
    };
}
