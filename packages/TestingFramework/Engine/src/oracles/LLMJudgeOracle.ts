/**
 * @fileoverview LLM Judge oracle implementation
 * @module @memberjunction/testing-engine
 */

import { IOracle } from './IOracle';
import { BuildJudgeTrace, ReadJudgeCriteria, ReadJudgeTimeoutMS } from './judge-trace';
import {
    BuildModelSubstitutionDiagnostics,
    ExtractJudgeErrorDiagnostics,
    MergeDiagnostics,
    type ExpectedModelRef,
} from './judge-diagnostics';
import { InlineOracleResult, InlineVersion, ScoreInline } from './inline-rubric';
import { BenchmarkDiagnosticInfo, OracleInput, OracleConfig, OracleResult } from '../types';
import { Metadata } from '@memberjunction/core';
import type { AIPromptExecutionScope } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BuildSubjectMessage, DEFAULT_RUBRIC_JUDGE_PROMPT, PromptData, ProviderPromptService, RenderCriteriaText,
    RUBRIC_CRITERION_PROMPT, RUBRIC_EVALUATOR_PROMPT,
} from '@memberjunction/rubrics';

/**
 * LLM Judge Oracle.
 *
 * Uses an LLM to evaluate output quality based on custom criteria.
 * Provides semantic evaluation beyond deterministic checks.
 *
 * Criteria come from `expectedOutput.judgeValidationCriteria`, or else from `config.criteria`. Each is
 * a string or `{ "criterion": "...", "weight": 2 }`, as for {@link DecisionJudgeOracle}. The weight
 * is the leaf weight. A criterion the model does not answer stays unanswered. Malformed criteria fail
 * the oracle without a call.
 *
 * Configuration:
 * - criteria: Array of validation criteria (required)
 * - model: Model name or API name. When set, that model is required. Otherwise the Rubric Evaluator prompt selects one.
 * - judgePrompt: The judge prompt composed into the Rubric Evaluator's `judgePrompt` slot
 *   (default: "Rubric Evaluator - Default Judge"). Any active prompt can be named here.
 *
 * The prompts come from `/metadata/prompts`, exactly as for a stored LLM rubric evaluation: the
 * criteria render through "Rubric Criterion", the judge fills the evaluator's slot, and the
 * input/expected/actual trace travels as its own delimited user message.
 * - temperature: Temperature for LLM (default: 0.1 for consistency)
 * - promptTemplate: Custom prompt template (optional, uses default if not provided)
 * - strictMode: Require all criteria to pass (default: false, uses weighted scoring)
 * - timeoutMS: How long to wait for each judge model call, in milliseconds (default: 120000, two
 *   minutes). A call that runs over fails the oracle.
 *
 * @example
 * ```typescript
 * const oracle = new LLMJudgeOracle();
 * const result = await oracle.evaluate({
 *     actualOutput: { response: 'Sales by region report created successfully' },
 *     expectedOutput: {
 *         judgeValidationCriteria: [
 *             'Response accurately answers the user\'s question',
 *             'Response includes actionable information',
 *             'Response is professional and clear'
 *         ]
 *     },
 *     contextUser
 * }, {
 *     model: 'claude-sonnet-4',
 *     temperature: 0.1
 * });
 * ```
 */
interface ParsedJudgeEntry {
    key?: string;
    criterion?: string;
    level?: string;
    met?: boolean;
    rationale?: string;
    score?: number;
    explanation?: string;
}

type JudgeParseOutcome =
    | { Kind: 'ok'; Answers: { index: number; met: boolean; rationale?: string }[] }
    | { Kind: 'malformed'; Reason: string };

function isRecordObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function answersFromModel(raw: unknown, criteria: string[]): JudgeParseOutcome {
    let parsed: unknown;
    try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (error) {
        return {
            Kind: 'malformed',
            Reason: `Malformed judge output: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
        };
    }
    if (!isRecordObject(parsed)) {
        return {
            Kind: 'malformed',
            Reason: 'Malformed judge output: expected a JSON object with decisions or criteriaScores',
        };
    }
    const rawDecisions = parsed.decisions;
    const rawScores = parsed.criteriaScores;
    const decisions: ParsedJudgeEntry[] = Array.isArray(rawDecisions) ? (rawDecisions as ParsedJudgeEntry[]) : [];
    const scores: ParsedJudgeEntry[] = Array.isArray(rawScores) ? (rawScores as ParsedJudgeEntry[]) : [];
    if (criteria.length > 0 && decisions.length === 0 && scores.length === 0) {
        return {
            Kind: 'malformed',
            Reason: 'Malformed judge output: response contained no decisions or criteriaScores entries',
        };
    }
    const answers: { index: number; met: boolean; rationale?: string }[] = [];
    criteria.forEach((text, index) => {
        const decision = decisions.find((item) => item.key === `c${index}` || item.criterion === text);
        const scored = scores.find((item) => item.criterion === text);
        if (!decision && !scored) return;
        const met = decision?.level === 'Met' || decision?.met === true || (typeof scored?.score === 'number' && scored.score >= 1);
        answers.push({ index, met, rationale: decision?.rationale ?? scored?.explanation });
    });
    if (criteria.length > 0 && answers.length === 0) {
        return {
            Kind: 'malformed',
            Reason: 'Malformed judge output: response matched none of the requested criteria',
        };
    }
    return { Kind: 'ok', Answers: answers };
}

/** Input, expected output, and actual output, inside the template's one untrusted fence. */
function judgeSubject(trace: { Input?: string; Expected?: string; Actual?: string }): string {
    return ['Input:', trace.Input ?? '', '', 'Expected:', trace.Expected ?? '', '', 'Actual:', trace.Actual ?? ''].join('\n');
}

export class LLMJudgeOracle implements IOracle {
    readonly type = 'llm-judge';

    /**
     * Evaluate output using LLM judge.
     *
     * @param input - Oracle input with expected criteria and actual output
     * @param config - Oracle configuration
     * @returns Oracle result with LLM judgment
     */
    async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
        let expectedModelRef: ExpectedModelRef | undefined;
        try {
            const criteria = ReadJudgeCriteria(input, config);

            if (!criteria.Success) {
                return this.failed(criteria.ErrorMessage);
            }

            const timeout = ReadJudgeTimeoutMS(config);
            if (!timeout.Success) {
                return this.failed(timeout.ErrorMessage);
            }

            const trace = BuildJudgeTrace(input);
            const leaves = criteria.Value.map(item => ({ text: item.Criterion, weight: item.Weight }));
            const texts = leaves.map(leaf => leaf.text);
            const strict = config.strictMode === true;
            const passThreshold = typeof config.passThreshold === 'number' ? config.passThreshold : 0.7;
            const version = InlineVersion(leaves, strict, passThreshold);

            const requestedModel = typeof config.model === 'string' ? config.model.trim() : '';
            let modelId: string | undefined;
            if (requestedModel) {
                await AIEngine.Instance.Config(false, input.contextUser, input.provider);
                const model = AIEngine.Instance.Models.find(item => item.Name === requestedModel || item.APIName === requestedModel);
                if (!model) {
                    return this.failed(`Judge model "${requestedModel}" was not found.`);
                }
                modelId = model.ID;
                expectedModelRef = {
                    Id: model.ID,
                    Name: model.Name ?? undefined,
                    ApiName: model.APIName ?? undefined,
                };
            }

            const provider = input.provider ?? Metadata.Provider;
            if (!provider) {
                return this.failed('No metadata provider is available to run the judge prompt.');
            }
            const scope: AIPromptExecutionScope | undefined = input.judgeConfigurationId
                ? { contextUser: input.contextUser, configurationId: input.judgeConfigurationId }
                : undefined;
            const prompts = ProviderPromptService(provider, input.contextUser, scope);
            const criteriaData = await RenderCriteriaText(version, prompts, { Name: RUBRIC_CRITERION_PROMPT });
            const judgeName = typeof config.judgePrompt === 'string' && config.judgePrompt.trim() ? config.judgePrompt.trim() : DEFAULT_RUBRIC_JUDGE_PROMPT;
            const result = await prompts.Run({
                Prompt: { Name: RUBRIC_EVALUATOR_PROMPT },
                Judge: { Name: judgeName },
                Data: PromptData(version, 'SinglePass', criteriaData, { entityName: 'MJ: Test Runs', recordId: input.testRunId ?? '' }),
                Subject: BuildSubjectMessage({ text: judgeSubject(trace) }),
                ModelID: modelId,
                TimeoutMS: timeout.Value,
            });

            const modelDiag = BuildModelSubstitutionDiagnostics(expectedModelRef, {
                Id: result.ModelID,
                Name: result.ModelName,
            });
            const parsedOutcome = answersFromModel(result.Text, texts);
            if (parsedOutcome.Kind === 'malformed') {
                return this.failed(
                    parsedOutcome.Reason,
                    MergeDiagnostics(modelDiag, {
                        MalformedJudgeOutput: true,
                        JudgeError: parsedOutcome.Reason,
                        IsExecutionError: true,
                    }),
                );
            }
            const answers = parsedOutcome.Answers;
            const scored = ScoreInline(leaves, answers, { strict, passThreshold });
            const evidence: (string | undefined)[] = [];
            for (const answer of answers) evidence[answer.index] = answer.rationale;
            const report = InlineOracleResult(texts, scored, evidence);
            report.details = {
                ...(report.details as object),
                llmModel: config.model || 'default',
                ...(requestedModel ? { pinnedModelOverride: true } : {}),
                llmCost: result.Cost ?? undefined,
                llmPromptRunId: result.PromptRunID ?? undefined,
                judgePrompt: judgeName,
            };
            if (modelDiag) {
                report.diagnostics = modelDiag;
            }
            return report;

        } catch (error) {
            const message = `LLM judge error: ${(error as Error).message}`;
            return this.failed(message, ExtractJudgeErrorDiagnostics(error, message, expectedModelRef));
        }
    }

    /** A failed result with this message, a score of 0, `evaluationFailed: true`, and optional typed diagnostics. */
    private failed(message: string, diagnostics?: BenchmarkDiagnosticInfo): OracleResult {
        return {
            oracleType: this.type,
            passed: false,
            score: 0,
            message,
            evaluationFailed: true,
            ...(diagnostics ? { diagnostics } : {}),
        };
    }
}
