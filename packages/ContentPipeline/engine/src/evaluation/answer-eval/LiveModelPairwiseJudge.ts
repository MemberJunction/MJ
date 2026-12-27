/**
 * @fileoverview Cross-Model Both-Order Pairwise Judge for Live Answer Evaluation (D34 / Slice 0.6).
 *
 * Enforces two core evaluation invariants:
 * 1. **Distinct Judge Model**: The judge model must differ from the answering model (both model ID
 *    and model family/vendor) so no model grades its own prose.
 * 2. **Both-Order Position-Bias Control (D34)**: Every `(Canon-ON, Canon-OFF)` answer pair is judged
 *    twice — once with Canon-ON as Answer A and Canon-OFF as Answer B (forward), and once with
 *    Canon-OFF as Answer A and Canon-ON as Answer B (reversed). Only order-consistent wins count as
 *    `canon-win` or `canon-loss`; conflicting orders are marked as `tie` with `PositionBiasDetected: true`.
 *
 * @module @memberjunction/content-pipeline
 */

import { AIEngine } from '@memberjunction/aiengine';
import { RoundEvalMetric } from './AnswerEvalScorer.js';

/** Seeded `MJ: AI Prompts` name for the cross-model pairwise answer evaluator system prompt. */
export const ANSWER_EVAL_PAIRWISE_JUDGE_PROMPT_NAME = 'Content Pipeline - Answer Eval Pairwise Judge';

const FALLBACK_PAIRWISE_JUDGE_SYSTEM_PROMPT =
    'You are an impartial technical evaluator grading two anonymous answers (Answer A and Answer B) ' +
    'against a reference ground-truth answer and fact checklist. Ignore answer length or verbosity; ' +
    'grade strictly on factual accuracy against the reference truth and completeness of required facts. ' +
    'Penalize hallucinated table/entity names or fabricated relationships. ' +
    'Return ONLY a compact JSON object with keys: ' +
    '{"winner":"A"|"B"|"tie","accuracyA":0..1,"completenessA":0..1,"accuracyB":0..1,"completenessB":0..1,"rationale":"brief explanation"}.';

function resolvePairwiseJudgeSystemPrompt(): string {
    try {
        const wanted = ANSWER_EVAL_PAIRWISE_JUDGE_PROMPT_NAME.toLowerCase();
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => p.Name?.trim().toLowerCase() === wanted && p.Status === 'Active',
        );
        const text = prompt?.TemplateText;
        if (text && text.trim().length > 0) {
            return text;
        }
    } catch {
        // Fall back cleanly when AIEngine metadata is unavailable.
    }
    return FALLBACK_PAIRWISE_JUDGE_SYSTEM_PROMPT;
}
import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AnswerCandidate,
    type AnswerEvalQuestion,
    type QuestionOutcomeComparison,
} from './AnswerEvalTypes.js';

/** Identifies an LLM used either as the answering model or the pairwise judge model. */
export interface EvalModelDescriptor {
    readonly ModelName: string;
    readonly VendorName: string;
    readonly APIName: string;
}

/** Single-order judgment emitted by a pairwise judge model comparing Answer A vs Answer B. */
export interface SingleOrderJudgment {
    readonly Winner: 'A' | 'B' | 'tie';
    readonly AccuracyA: number;
    readonly CompletenessA: number;
    readonly AccuracyB: number;
    readonly CompletenessB: number;
    readonly Rationale: string;
}

/** Input passed to {@link IPairwiseJudgeClient.JudgePair} for one presentation order. */
export interface PairwiseJudgeCallInput {
    readonly Question: AnswerEvalQuestion;
    readonly AnswerA: string;
    readonly AnswerB: string;
    readonly PresentationOrder: 'canon-on-first' | 'canon-off-first';
}

/** Injectable client contract wrapping a real non-answering judge LLM. */
export interface IPairwiseJudgeClient {
    readonly JudgeModel: EvalModelDescriptor;
    JudgePair(input: PairwiseJudgeCallInput): Promise<SingleOrderJudgment>;
}

/** Outcome recorded on a both-order pairwise verdict, including distinct judge parse failures. */
export type PairwiseVerdictOutcome = QuestionOutcomeComparison | 'judge-parse-error';

/** D34 both-order pairwise verdict for one question. */
export interface BothOrderPairwiseVerdict {
    readonly QuestionID: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly QuestionText: string;
    readonly CanonContextChars: number;
    readonly CanonContextUsed: boolean;
    readonly CanonOnAnswerText: string;
    readonly CanonOffAnswerText: string;
    readonly CanonOnTokens: number | null;
    readonly CanonOffTokens: number | null;
    readonly ForwardWinner: PairwiseVerdictOutcome;
    readonly ReversedWinner: PairwiseVerdictOutcome;
    readonly Outcome: PairwiseVerdictOutcome;
    readonly OrderConsistent: boolean;
    readonly PositionBiasDetected: boolean;
    readonly CanonOnAccuracy: number | null;
    readonly CanonOffAccuracy: number | null;
    readonly CanonOnCompleteness: number | null;
    readonly CanonOffCompleteness: number | null;
    readonly AccuracyDelta: number | null;
    readonly CompletenessDelta: number | null;
    readonly ForwardRationale: string;
    readonly ReversedRationale: string;
    readonly JudgeParseError?: string;
}

/** Records a seeded graph that has no indexed content yet (no baseline possible). */
export interface UnpopulatedGraphBaselineNote {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain: string;
    readonly Status: 'no-content-no-baseline';
    readonly Reason: string;
}

/** Per-graph live-model evaluation summary aggregated from both-order pairwise verdicts. */
export interface LiveGraphEvalSummary {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Domain: string;
    readonly QuestionCount: number;
    readonly ContextMatchedCount: number;
    readonly WinCount: number;
    readonly LossCount: number;
    readonly TieCount: number;
    readonly OrderConsistentCount: number;
    readonly PositionBiasCount: number;
    readonly JudgeParseErrorCount?: number;
    readonly CanonOnMeanAccuracy: number;
    readonly CanonOffMeanAccuracy: number;
    readonly CanonOnMeanCompleteness: number;
    readonly CanonOffMeanCompleteness: number;
    readonly AccuracyLiftDelta: number;
    readonly CompletenessLiftDelta: number;
}

/** Machine-readable Wave 0 live-model baseline snapshot (`plans/complete/canon/canon-wave0-answer-eval-baseline.json`). */
export interface LiveModelAnswerEvalBaselineSnapshot {
    readonly SchemaVersion: typeof ANSWER_EVAL_SCHEMA_VERSION;
    readonly JudgeProtocol: 'D34-cross-model-both-orders/v1';
    readonly ExecutionPath: 'direct-llm-with-get-graph-context';
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Tier: 'live-model';
    readonly EvaluatedAtIso: string;
    readonly AnsweringModel: EvalModelDescriptor;
    readonly JudgeModel: EvalModelDescriptor;
    readonly OverallSummary: {
        readonly GraphCount: number;
        readonly QuestionCount: number;
        readonly ContextMatchedCount: number;
        readonly WinCount: number;
        readonly LossCount: number;
        readonly TieCount: number;
        readonly OrderConsistentCount: number;
        readonly PositionBiasCount: number;
        readonly JudgeParseErrorCount?: number;
        readonly CanonOnMeanAccuracy: number;
        readonly CanonOffMeanAccuracy: number;
        readonly CanonOnMeanCompleteness: number;
        readonly CanonOffMeanCompleteness: number;
        readonly AccuracyLiftDelta: number;
        readonly CompletenessLiftDelta: number;
    };
    readonly PerGraphSummaries: readonly LiveGraphEvalSummary[];
    readonly UnpopulatedGraphs?: readonly UnpopulatedGraphBaselineNote[];
    readonly PerQuestionVerdicts: readonly BothOrderPairwiseVerdict[];
}

/** Error thrown when a pairwise judge emits malformed JSON, missing scores, or an unknown winner. */
export class PairwiseJudgeParseError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'PairwiseJudgeParseError';
    }
}

/** Error thrown when answering and judge models are not strictly distinct. */
export class SameModelJudgeError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'SameModelJudgeError';
    }
}

/**
 * Enforces D34's non-self-judging rule: the judge model must have a different `APIName` AND
 * different `VendorName` (model family) than the answering model.
 */
export function AssertDistinctJudgeModel(
    answeringModel: EvalModelDescriptor,
    judgeModel: EvalModelDescriptor,
): void {
    const ansApi = answeringModel.APIName.trim().toLowerCase();
    const judgeApi = judgeModel.APIName.trim().toLowerCase();
    const ansVendor = answeringModel.VendorName.trim().toLowerCase();
    const judgeVendor = judgeModel.VendorName.trim().toLowerCase();

    if (!ansApi || !judgeApi || !ansVendor || !judgeVendor) {
        throw new SameModelJudgeError('Both answeringModel and judgeModel must declare non-empty VendorName and APIName.');
    }
    if (ansApi === judgeApi) {
        throw new SameModelJudgeError(
            `Judge model '${judgeModel.APIName}' cannot be the same as answering model '${answeringModel.APIName}'.`,
        );
    }
    if (ansVendor === judgeVendor) {
        throw new SameModelJudgeError(
            `Judge vendor '${judgeModel.VendorName}' must differ from answering vendor '${answeringModel.VendorName}' (D34 cross-family judging).`,
        );
    }
}

/** Clamps a numeric judge score cleanly to `[0, 1]` rounded to 4 decimals. */
export function ClampJudgeScore(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return RoundEvalMetric(Math.max(0, Math.min(1, value)));
}

/**
 * Parses a JSON verdict emitted by a judge LLM into a validated {@link SingleOrderJudgment}.
 * Accepts raw JSON or fenced ```json blocks.
 * Fails loudly with {@link PairwiseJudgeParseError} on missing/non-numeric scores or unknown
 * winner values rather than silently coercing them to `0` or `'tie'`.
 */
export function ParsePairwiseJudgeJson(rawText: string): SingleOrderJudgment {
    const trimmed = rawText.trim();
    let jsonCandidate = trimmed;
    const fenceOpen = trimmed.indexOf('```');
    if (fenceOpen >= 0) {
        const contentStart = trimmed.indexOf('\n', fenceOpen + 3);
        const fenceClose = contentStart >= 0 ? trimmed.indexOf('```', contentStart + 1) : -1;
        if (contentStart >= 0 && fenceClose > contentStart) {
            jsonCandidate = trimmed.slice(contentStart + 1, fenceClose).trim();
        }
    }
    const firstBrace = jsonCandidate.indexOf('{');
    const lastBrace = jsonCandidate.lastIndexOf('}');
    if (firstBrace < 0 || lastBrace <= firstBrace) {
        throw new PairwiseJudgeParseError(`Judge response did not contain a JSON object: ${trimmed.slice(0, 200)}`);
    }

    let parsed: Record<string, unknown>;
    try {
        const raw = JSON.parse(jsonCandidate.slice(firstBrace, lastBrace + 1)) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new PairwiseJudgeParseError('Judge response JSON root must be an object.');
        }
        parsed = raw as Record<string, unknown>;
    } catch (err) {
        if (err instanceof PairwiseJudgeParseError) {
            throw err;
        }
        throw new PairwiseJudgeParseError(
            `Judge response JSON failed to parse: ${err instanceof Error ? err.message : String(err)}`,
        );
    }

    const rawWinnerVal = parsed['winner'] ?? parsed['Winner'];
    if (typeof rawWinnerVal !== 'string' || !rawWinnerVal.trim()) {
        throw new PairwiseJudgeParseError('Judge response is missing required "winner" field.');
    }
    const normalizedWinner = rawWinnerVal.trim().toUpperCase();
    let winner: 'A' | 'B' | 'tie';
    if (normalizedWinner === 'A') {
        winner = 'A';
    } else if (normalizedWinner === 'B') {
        winner = 'B';
    } else if (normalizedWinner === 'TIE') {
        winner = 'tie';
    } else {
        throw new PairwiseJudgeParseError(
            `Judge response returned unknown winner "${rawWinnerVal}" (expected "A", "B", or "tie").`,
        );
    }

    const readRequiredScore = (camelKey: string, pascalKey: string): number => {
        const rawScore = parsed[camelKey] ?? parsed[pascalKey];
        if (rawScore === undefined || rawScore === null || rawScore === '') {
            throw new PairwiseJudgeParseError(`Judge response is missing required numeric score "${camelKey}".`);
        }
        const numeric = typeof rawScore === 'number' ? rawScore : Number(rawScore);
        if (!Number.isFinite(numeric)) {
            throw new PairwiseJudgeParseError(`Judge response field "${camelKey}" is not a finite number: ${String(rawScore)}`);
        }
        return ClampJudgeScore(numeric);
    };

    return {
        Winner: winner,
        AccuracyA: readRequiredScore('accuracyA', 'AccuracyA'),
        CompletenessA: readRequiredScore('completenessA', 'CompletenessA'),
        AccuracyB: readRequiredScore('accuracyB', 'AccuracyB'),
        CompletenessB: readRequiredScore('completenessB', 'CompletenessB'),
        Rationale: String(parsed['rationale'] ?? parsed['Rationale'] ?? '').trim().slice(0, 500),
    };
}

/** Builds the neutral blinded prompt shown to the cross-family judge model for one presentation order. */
export function BuildPairwiseJudgePrompt(input: PairwiseJudgeCallInput): {
    readonly SystemPrompt: string;
    readonly UserPrompt: string;
} {
    const factList = input.Question.RequiredFacts.map(
        (f, i) => `${i + 1}. ${f.Label} (expected terms: ${f.RequiredPhrases.join(', ')})`,
    ).join('\n');

    const SystemPrompt = resolvePairwiseJudgeSystemPrompt();

    const UserPrompt = [
        `Question: ${input.Question.QuestionText}`,
        '',
        `Reference Ground Truth: ${input.Question.CanonicalAnswer}`,
        '',
        factList ? `Required Facts:\n${factList}` : 'Required Facts: (verify factual accuracy against reference truth)',
        '',
        `--- Answer A ---\n${input.AnswerA}`,
        '',
        `--- Answer B ---\n${input.AnswerB}`,
        '',
        'Return JSON only.',
    ].join('\n');

    return { SystemPrompt, UserPrompt };
}

/**
 * Evaluates a `(Canon-ON, Canon-OFF)` answer pair in BOTH orders using a distinct judge model (D34).
 */
export async function EvaluatePairwiseBothOrders(
    question: AnswerEvalQuestion,
    canonOn: AnswerCandidate,
    canonOff: AnswerCandidate,
    answeringModel: EvalModelDescriptor,
    judgeClient: IPairwiseJudgeClient,
): Promise<BothOrderPairwiseVerdict> {
    AssertDistinctJudgeModel(answeringModel, judgeClient.JudgeModel);

    // Order 1 (Forward): A = Canon-ON, B = Canon-OFF
    const forward = await judgeClient.JudgePair({
        Question: question,
        AnswerA: canonOn.AnswerText,
        AnswerB: canonOff.AnswerText,
        PresentationOrder: 'canon-on-first',
    });

    // Order 2 (Reversed): A = Canon-OFF, B = Canon-ON
    const reversed = await judgeClient.JudgePair({
        Question: question,
        AnswerA: canonOff.AnswerText,
        AnswerB: canonOn.AnswerText,
        PresentationOrder: 'canon-off-first',
    });

    const forwardWinner: QuestionOutcomeComparison =
        forward.Winner === 'A' ? 'canon-win' : forward.Winner === 'B' ? 'canon-loss' : 'tie';
    const reversedWinner: QuestionOutcomeComparison =
        reversed.Winner === 'B' ? 'canon-win' : reversed.Winner === 'A' ? 'canon-loss' : 'tie';

    const orderConsistent = forwardWinner === reversedWinner;
    const positionBiasDetected =
        (forwardWinner === 'canon-win' && reversedWinner === 'canon-loss') ||
        (forwardWinner === 'canon-loss' && reversedWinner === 'canon-win');

    const outcome: QuestionOutcomeComparison = orderConsistent ? forwardWinner : 'tie';

    const canonOnAccuracy = RoundEvalMetric((forward.AccuracyA + reversed.AccuracyB) / 2);
    const canonOffAccuracy = RoundEvalMetric((forward.AccuracyB + reversed.AccuracyA) / 2);
    const canonOnCompleteness = RoundEvalMetric((forward.CompletenessA + reversed.CompletenessB) / 2);
    const canonOffCompleteness = RoundEvalMetric((forward.CompletenessB + reversed.CompletenessA) / 2);

    return {
        QuestionID: question.QuestionID,
        GraphID: question.GraphID,
        GraphName: question.GraphName,
        QuestionText: question.QuestionText,
        CanonContextChars: canonOn.CanonContextChars ?? 0,
        CanonContextUsed: canonOn.CanonContextUsed,
        CanonOnAnswerText: canonOn.AnswerText,
        CanonOffAnswerText: canonOff.AnswerText,
        CanonOnTokens: canonOn.EstimatedTokens ?? null,
        CanonOffTokens: canonOff.EstimatedTokens ?? null,
        ForwardWinner: forwardWinner,
        ReversedWinner: reversedWinner,
        Outcome: outcome,
        OrderConsistent: orderConsistent,
        PositionBiasDetected: positionBiasDetected,
        CanonOnAccuracy: canonOnAccuracy,
        CanonOffAccuracy: canonOffAccuracy,
        CanonOnCompleteness: canonOnCompleteness,
        CanonOffCompleteness: canonOffCompleteness,
        AccuracyDelta: RoundEvalMetric(canonOnAccuracy - canonOffAccuracy),
        CompletenessDelta: RoundEvalMetric(canonOnCompleteness - canonOffCompleteness),
        ForwardRationale: forward.Rationale,
        ReversedRationale: reversed.Rationale,
    };
}

/** Aggregates per-question both-order verdicts into a machine-readable Wave 0 live-model baseline snapshot. */
export function BuildLiveModelBaselineSnapshot(params: {
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly EvaluatedAtIso: string;
    readonly AnsweringModel: EvalModelDescriptor;
    readonly JudgeModel: EvalModelDescriptor;
    readonly GraphDomains: ReadonlyMap<string, string>;
    readonly Verdicts: readonly BothOrderPairwiseVerdict[];
    readonly UnpopulatedGraphs?: readonly UnpopulatedGraphBaselineNote[];
}): LiveModelAnswerEvalBaselineSnapshot {
    const byGraph = new Map<string, BothOrderPairwiseVerdict[]>();
    for (const v of params.Verdicts) {
        const list = byGraph.get(v.GraphID);
        if (list) {
            list.push(v);
        } else {
            byGraph.set(v.GraphID, [v]);
        }
    }

    const perGraph: LiveGraphEvalSummary[] = [];
    for (const [graphId, verdicts] of byGraph) {
        const first = verdicts[0];
        perGraph.push(
            summarizeVerdicts(
                graphId,
                first.GraphName,
                params.GraphDomains.get(graphId) ?? 'MemberJunction Seeded Graph',
                verdicts,
            ),
        );
    }

    const overall = summarizeVerdicts('OVERALL', 'All Seeded Graphs', 'All', params.Verdicts);
    return {
        SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
        JudgeProtocol: 'D34-cross-model-both-orders/v1',
        ExecutionPath: 'direct-llm-with-get-graph-context',
        CorpusName: params.CorpusName,
        CorpusVersion: params.CorpusVersion,
        Tier: 'live-model',
        EvaluatedAtIso: params.EvaluatedAtIso,
        AnsweringModel: params.AnsweringModel,
        JudgeModel: params.JudgeModel,
        OverallSummary: {
            GraphCount: perGraph.length,
            QuestionCount: overall.QuestionCount,
            ContextMatchedCount: overall.ContextMatchedCount,
            WinCount: overall.WinCount,
            LossCount: overall.LossCount,
            TieCount: overall.TieCount,
            OrderConsistentCount: overall.OrderConsistentCount,
            PositionBiasCount: overall.PositionBiasCount,
            ...(overall.JudgeParseErrorCount ? { JudgeParseErrorCount: overall.JudgeParseErrorCount } : {}),
            CanonOnMeanAccuracy: overall.CanonOnMeanAccuracy,
            CanonOffMeanAccuracy: overall.CanonOffMeanAccuracy,
            CanonOnMeanCompleteness: overall.CanonOnMeanCompleteness,
            CanonOffMeanCompleteness: overall.CanonOffMeanCompleteness,
            AccuracyLiftDelta: overall.AccuracyLiftDelta,
            CompletenessLiftDelta: overall.CompletenessLiftDelta,
        },
        PerGraphSummaries: perGraph,
        ...(params.UnpopulatedGraphs && params.UnpopulatedGraphs.length > 0
            ? { UnpopulatedGraphs: params.UnpopulatedGraphs }
            : {}),
        PerQuestionVerdicts: params.Verdicts,
    };
}

function summarizeVerdicts(
    graphId: string,
    graphName: string,
    domain: string,
    verdicts: readonly BothOrderPairwiseVerdict[],
): LiveGraphEvalSummary {
    const count = verdicts.length;
    if (count === 0) {
        return {
            GraphID: graphId,
            GraphName: graphName,
            Domain: domain,
            QuestionCount: 0,
            ContextMatchedCount: 0,
            WinCount: 0,
            LossCount: 0,
            TieCount: 0,
            OrderConsistentCount: 0,
            PositionBiasCount: 0,
            CanonOnMeanAccuracy: 0,
            CanonOffMeanAccuracy: 0,
            CanonOnMeanCompleteness: 0,
            CanonOffMeanCompleteness: 0,
            AccuracyLiftDelta: 0,
            CompletenessLiftDelta: 0,
        };
    }

    let contextMatched = 0;
    let wins = 0;
    let losses = 0;
    let ties = 0;
    let consistent = 0;
    let biasCount = 0;
    let parseErrors = 0;
    let onAcc = 0;
    let offAcc = 0;
    let onComp = 0;
    let offComp = 0;

    for (const v of verdicts) {
        if (v.CanonContextUsed) contextMatched++;
        if (v.JudgeParseError || v.Outcome === 'judge-parse-error') {
            parseErrors++;
            continue;
        }
        if (v.Outcome === 'canon-win') wins++;
        else if (v.Outcome === 'canon-loss') losses++;
        else ties++;
        if (v.OrderConsistent) consistent++;
        if (v.PositionBiasDetected) biasCount++;
        onAcc += v.CanonOnAccuracy ?? 0;
        offAcc += v.CanonOffAccuracy ?? 0;
        onComp += v.CanonOnCompleteness ?? 0;
        offComp += v.CanonOffCompleteness ?? 0;
    }

    const scoredCount = count - parseErrors;
    const canonOnMeanAcc = scoredCount > 0 ? RoundEvalMetric(onAcc / scoredCount) : 0;
    const canonOffMeanAcc = scoredCount > 0 ? RoundEvalMetric(offAcc / scoredCount) : 0;
    const canonOnMeanComp = scoredCount > 0 ? RoundEvalMetric(onComp / scoredCount) : 0;
    const canonOffMeanComp = scoredCount > 0 ? RoundEvalMetric(offComp / scoredCount) : 0;

    return {
        GraphID: graphId,
        GraphName: graphName,
        Domain: domain,
        QuestionCount: count,
        ContextMatchedCount: contextMatched,
        WinCount: wins,
        LossCount: losses,
        TieCount: ties,
        OrderConsistentCount: consistent,
        PositionBiasCount: biasCount,
        ...(parseErrors > 0 ? { JudgeParseErrorCount: parseErrors } : {}),
        CanonOnMeanAccuracy: canonOnMeanAcc,
        CanonOffMeanAccuracy: canonOffMeanAcc,
        CanonOnMeanCompleteness: canonOnMeanComp,
        CanonOffMeanCompleteness: canonOffMeanComp,
        AccuracyLiftDelta: RoundEvalMetric(canonOnMeanAcc - canonOffMeanAcc),
        CompletenessLiftDelta: RoundEvalMetric(canonOnMeanComp - canonOffMeanComp),
    };
}
