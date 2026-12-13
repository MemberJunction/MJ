/**
 * @fileoverview Canon D47 Synonyms-in-Prompt Comparison Runner (Wave 7 Slice 7.1 / Decisions D47 & D51).
 *
 * Compares prompt token counts and answer accuracy across a question set under two modes:
 *   1. `IncludeSynonymsInPrompt: true` (synonyms written into rendered prompt text)
 *   2. `IncludeSynonymsInPrompt: false` (synonyms omitted from rendered prompt text)
 *
 * Retrieval and term resolution ALWAYS continue to use synonyms in both arms (D47). Reports overall
 * and D51-split (`general-knowledge` vs `document-only`) accuracy, token counts, token delta, and
 * whether the evaluation meets the D51 minimum question-set size (`>= 30` questions per graph).
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CanonContextResolver } from './CanonContextResolver';
import type { CanonContextResult } from './canon-context-resolver.types';

/** Minimum questions per graph required for a D51 score to count against D50 merge targets. */
export const D51_MIN_QUESTIONS_PER_GRAPH = 30;

/** One question evaluated in both D47 arms (with synonyms in prompt vs without). */
export interface SynonymsComparisonQuestion {
    readonly QuestionID: string;
    readonly GraphName: string;
    readonly QuestionGroup: 'general-knowledge' | 'document-only';
    readonly QuestionText: string;
    readonly CanonicalAnswer: string;
    readonly ExpectedKeywords?: readonly string[];
}

/** Optional pluggable answer/scoring callback for live or deterministic answer evaluation. */
export interface SynonymsComparisonArmEvalResult {
    readonly AnswerText: string;
    /** Accuracy score in `[0, 1]` (e.g. `1` correct, `0.5` partial, `0` incorrect). */
    readonly AccuracyScore: number;
    /** Exact prompt tokens reported by the LLM call, if available; otherwise estimated from prompt chars. */
    readonly PromptTokens?: number | null;
}

export type SynonymsComparisonEvaluator = (input: {
    readonly Question: SynonymsComparisonQuestion;
    readonly IncludeSynonymsInPrompt: boolean;
    readonly ContextResult: CanonContextResult;
    readonly PromptText: string;
}) => Promise<SynonymsComparisonArmEvalResult>;

/** Per-question D47 comparison record. */
export interface SynonymsComparisonQuestionResult {
    readonly QuestionID: string;
    readonly GraphName: string;
    readonly QuestionGroup: 'general-knowledge' | 'document-only';
    readonly WithSynonymsPromptChars: number;
    readonly WithoutSynonymsPromptChars: number;
    readonly WithSynonymsPromptTokens: number;
    readonly WithoutSynonymsPromptTokens: number;
    readonly TokenDelta: number;
    readonly WithSynonymsAccuracy: number;
    readonly WithoutSynonymsAccuracy: number;
    readonly WithSynonymsConceptCount: number;
    readonly WithoutSynonymsConceptCount: number;
}

/** Aggregate metrics for one arm (`withSynonyms` or `withoutSynonyms`). */
export interface SynonymsComparisonArmSummary {
    readonly QuestionCount: number;
    readonly MeanAccuracy: number;
    readonly GeneralKnowledgeAccuracy: number | null;
    readonly DocumentOnlyAccuracy: number | null;
    readonly TotalPromptTokens: number;
    readonly MeanPromptTokens: number;
    readonly TotalPromptChars: number;
}

/** Full D47 comparison report emitted by {@link RunCanonSynonymsComparison}. */
export interface CanonSynonymsComparisonReport {
    readonly GraphName: string;
    readonly QuestionCount: number;
    readonly MeetsD51MinimumSize: boolean;
    readonly WithSynonyms: SynonymsComparisonArmSummary;
    readonly WithoutSynonyms: SynonymsComparisonArmSummary;
    /** `WithSynonyms.TotalPromptTokens - WithoutSynonyms.TotalPromptTokens` (positive means synonyms added tokens). */
    readonly TotalTokenDelta: number;
    /** Percentage reduction in prompt tokens when synonyms are omitted from prompt text. */
    readonly TokenSavingsPercentWithoutSynonyms: number;
    /** `WithSynonyms.MeanAccuracy - WithoutSynonyms.MeanAccuracy`. */
    readonly AccuracyDelta: number;
    readonly Questions: readonly SynonymsComparisonQuestionResult[];
}

/** Standard ~4 chars/token heuristic used when exact tokenizer/LLM prompt token counts are absent. */
export function EstimatePromptTokens(promptText: string): number {
    if (!promptText || promptText.length === 0) {
        return 0;
    }
    return Math.ceil(promptText.length / 4);
}

/**
 * Deterministic fallback scorer used when no LLM answering callback is supplied (unit/CI tests):
 * checks coverage of `ExpectedKeywords` (or significant tokens from `CanonicalAnswer`) in the
 * rendered prompt context.
 */
function deterministicContextCoverageScore(
    question: SynonymsComparisonQuestion,
    promptText: string,
): number {
    const normalizedPrompt = promptText.toLowerCase();
    const keywords =
        question.ExpectedKeywords && question.ExpectedKeywords.length > 0
            ? question.ExpectedKeywords
            : question.CanonicalAnswer.toLowerCase()
                  .replace(/[^a-z0-9\s]/g, ' ')
                  .split(/\s+/)
                  .filter((w) => w.length >= 4);
    if (keywords.length === 0) {
        return promptText.trim().length > 0 ? 1 : 0;
    }
    let hits = 0;
    for (const kw of keywords) {
        if (normalizedPrompt.includes(kw.toLowerCase())) {
            hits += 1;
        }
    }
    return Math.round((hits / keywords.length) * 10_000) / 10_000;
}

function summarizeArm(
    rows: readonly SynonymsComparisonQuestionResult[],
    pick: (r: SynonymsComparisonQuestionResult) => { Accuracy: number; Tokens: number; Chars: number },
): SynonymsComparisonArmSummary {
    if (rows.length === 0) {
        return {
            QuestionCount: 0,
            MeanAccuracy: 0,
            GeneralKnowledgeAccuracy: null,
            DocumentOnlyAccuracy: null,
            TotalPromptTokens: 0,
            MeanPromptTokens: 0,
            TotalPromptChars: 0,
        };
    }
    let accSum = 0;
    let tokSum = 0;
    let charSum = 0;
    let gkSum = 0;
    let gkCount = 0;
    let docSum = 0;
    let docCount = 0;

    for (const row of rows) {
        const v = pick(row);
        accSum += v.Accuracy;
        tokSum += v.Tokens;
        charSum += v.Chars;
        if (row.QuestionGroup === 'general-knowledge') {
            gkSum += v.Accuracy;
            gkCount += 1;
        } else {
            docSum += v.Accuracy;
            docCount += 1;
        }
    }

    return {
        QuestionCount: rows.length,
        MeanAccuracy: Math.round((accSum / rows.length) * 10_000) / 10_000,
        GeneralKnowledgeAccuracy: gkCount > 0 ? Math.round((gkSum / gkCount) * 10_000) / 10_000 : null,
        DocumentOnlyAccuracy: docCount > 0 ? Math.round((docSum / docCount) * 10_000) / 10_000 : null,
        TotalPromptTokens: tokSum,
        MeanPromptTokens: Math.round((tokSum / rows.length) * 100) / 100,
        TotalPromptChars: charSum,
    };
}

/** Input to {@link RunCanonSynonymsComparison}. */
export interface RunCanonSynonymsComparisonInput {
    readonly GraphName: string;
    readonly Questions: readonly SynonymsComparisonQuestion[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    /** Optional custom resolver instance (defaults to `new CanonContextResolver()`). */
    readonly Resolver?: CanonContextResolver;
    /** Optional answer+score callback; falls back to deterministic prompt keyword coverage when omitted. */
    readonly Evaluator?: SynonymsComparisonEvaluator;
}

/**
 * Runs each question through {@link CanonContextResolver} with `IncludeSynonymsInPrompt: true` and
 * `IncludeSynonymsInPrompt: false` (keeping synonym-based retrieval enabled in both arms per D47),
 * and summarizes accuracy and prompt token counts for the Canon scorecard.
 */
export async function RunCanonSynonymsComparison(
    input: RunCanonSynonymsComparisonInput,
): Promise<CanonSynonymsComparisonReport> {
    const resolver = input.Resolver ?? new CanonContextResolver();
    const results: SynonymsComparisonQuestionResult[] = [];

    for (const question of input.Questions) {
        const [withRes, withoutRes] = await Promise.all([
            resolver.Resolve({
                Question: question.QuestionText,
                GraphNames: [question.GraphName || input.GraphName],
                IncludeSynonymsInPrompt: true,
                EmitGapAlerts: false,
                ContextUser: input.ContextUser,
                Provider: input.Provider,
            }),
            resolver.Resolve({
                Question: question.QuestionText,
                GraphNames: [question.GraphName || input.GraphName],
                IncludeSynonymsInPrompt: false,
                EmitGapAlerts: false,
                ContextUser: input.ContextUser,
                Provider: input.Provider,
            }),
        ]);

        const withEval = input.Evaluator
            ? await input.Evaluator({
                  Question: question,
                  IncludeSynonymsInPrompt: true,
                  ContextResult: withRes,
                  PromptText: withRes.PromptText,
              })
            : {
                  AnswerText: withRes.PromptText,
                  AccuracyScore: deterministicContextCoverageScore(question, withRes.PromptText),
                  PromptTokens: EstimatePromptTokens(withRes.PromptText),
              };

        const withoutEval = input.Evaluator
            ? await input.Evaluator({
                  Question: question,
                  IncludeSynonymsInPrompt: false,
                  ContextResult: withoutRes,
                  PromptText: withoutRes.PromptText,
              })
            : {
                  AnswerText: withoutRes.PromptText,
                  AccuracyScore: deterministicContextCoverageScore(question, withoutRes.PromptText),
                  PromptTokens: EstimatePromptTokens(withoutRes.PromptText),
              };

        const withTokens =
            typeof withEval.PromptTokens === 'number' && Number.isFinite(withEval.PromptTokens)
                ? withEval.PromptTokens
                : EstimatePromptTokens(withRes.PromptText);
        const withoutTokens =
            typeof withoutEval.PromptTokens === 'number' && Number.isFinite(withoutEval.PromptTokens)
                ? withoutEval.PromptTokens
                : EstimatePromptTokens(withoutRes.PromptText);

        results.push({
            QuestionID: question.QuestionID,
            GraphName: question.GraphName || input.GraphName,
            QuestionGroup: question.QuestionGroup,
            WithSynonymsPromptChars: withRes.PromptText.length,
            WithoutSynonymsPromptChars: withoutRes.PromptText.length,
            WithSynonymsPromptTokens: withTokens,
            WithoutSynonymsPromptTokens: withoutTokens,
            TokenDelta: withTokens - withoutTokens,
            WithSynonymsAccuracy: withEval.AccuracyScore,
            WithoutSynonymsAccuracy: withoutEval.AccuracyScore,
            WithSynonymsConceptCount: withRes.Concepts.length,
            WithoutSynonymsConceptCount: withoutRes.Concepts.length,
        });
    }

    const withSummary = summarizeArm(results, (r) => ({
        Accuracy: r.WithSynonymsAccuracy,
        Tokens: r.WithSynonymsPromptTokens,
        Chars: r.WithSynonymsPromptChars,
    }));
    const withoutSummary = summarizeArm(results, (r) => ({
        Accuracy: r.WithoutSynonymsAccuracy,
        Tokens: r.WithoutSynonymsPromptTokens,
        Chars: r.WithoutSynonymsPromptChars,
    }));

    const totalTokenDelta = withSummary.TotalPromptTokens - withoutSummary.TotalPromptTokens;
    const tokenSavingsPercent =
        withSummary.TotalPromptTokens > 0
            ? Math.round((totalTokenDelta / withSummary.TotalPromptTokens) * 10_000) / 100
            : 0;

    return {
        GraphName: input.GraphName,
        QuestionCount: results.length,
        MeetsD51MinimumSize: results.length >= D51_MIN_QUESTIONS_PER_GRAPH,
        WithSynonyms: withSummary,
        WithoutSynonyms: withoutSummary,
        TotalTokenDelta: totalTokenDelta,
        TokenSavingsPercentWithoutSynonyms: tokenSavingsPercent,
        AccuracyDelta: Math.round((withSummary.MeanAccuracy - withoutSummary.MeanAccuracy) * 10_000) / 10_000,
        Questions: results,
    };
}
