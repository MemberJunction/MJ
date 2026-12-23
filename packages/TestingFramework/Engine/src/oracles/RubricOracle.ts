import '@memberjunction/ai-agents';
import { ProviderRubricEngine, RubricContentRegistry } from '@memberjunction/rubrics';
import type { BenchmarkDiagnosticInfo, OracleConfig, OracleInput, OracleResult } from '../types';
import type { IOracle } from './IOracle';
import { ExtractJudgeErrorDiagnostics } from './judge-diagnostics';
import { RenderJudgeEvidence, type JudgeOutputEvidence } from '../utils/judge-evidence';

/** Default subject character budget matching `@memberjunction/rubrics` `RUBRIC_SUBJECT_BUDGET`. */
const DEFAULT_RUBRIC_SUBJECT_BUDGET = 24_000;

export interface RubricOracleEngine {
    EvaluateRecord(input: {
        rubricId?: string;
        versionId?: string;
        subjectEntityName: string;
        subjectRecordId: string;
        contextEntityName?: string;
        contextRecordId?: string;
        passThreshold?: number | null;
        evaluatorConfig?: unknown;
        content?: { text?: string; data?: Record<string, unknown> };
    }): Promise<{
        evaluationId: string;
        score: number | null;
        outcome: string | null;
        displayScore?: number | null;
        costUSD?: number | null;
        metadata?: Record<string, unknown>;
        criteria: { key: string; normalizedScore: number | null; rationale?: string }[];
    }>;
}

/**
 * Judges a test run with a rubric. The subject is the test run and the context
 * is the test. A host can inject the engine; otherwise the call uses the input provider.
 * The oracle config's `evaluator` is an evaluator selection (IRubricEvaluatorSelection);
 * LLM SinglePass when it is absent.
 */
export class RubricOracle implements IOracle {
    public readonly type = 'rubric';

    public constructor(private readonly engine?: RubricOracleEngine) {}

    public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
        const settings = config as {
            rubricId?: string;
            rubricVersionId?: string;
            passThreshold?: number;
            versionLabel?: string;
            evaluator?: { SubjectBudget?: number; [key: string]: unknown };
            contentShaper?: string;
        };
        const provider = input.provider;
        const engine = this.engine ?? (provider ? ProviderRubricEngine(provider, input.contextUser) : undefined);
        if (!engine) {
            return { oracleType: this.type, passed: false, score: 0, message: 'No rubric engine is configured.' };
        }
        if (!input.testRunId) {
            return { oracleType: this.type, passed: false, score: 0, message: 'subject not found or not readable' };
        }

        let content: { text?: string; data?: Record<string, unknown> };
        if (settings.contentShaper) {
            if (!RubricContentRegistry.Instance.Has(settings.contentShaper)) {
                return {
                    oracleType: this.type,
                    passed: false,
                    score: 0,
                    message: `Rubric content shaper not registered: ${settings.contentShaper}`,
                };
            }
            content = RubricContentRegistry.Instance.Shape(
                settings.contentShaper,
                input as unknown as Record<string, unknown>,
            );
        } else {
            const subjectBudget = typeof settings.evaluator?.SubjectBudget === 'number' && settings.evaluator.SubjectBudget > 0
                ? settings.evaluator.SubjectBudget
                : DEFAULT_RUBRIC_SUBJECT_BUDGET;
            content = RubricOracleContent(input, subjectBudget);
        }

        let result: Awaited<ReturnType<RubricOracleEngine['EvaluateRecord']>>;
        try {
            result = await engine.EvaluateRecord({
                rubricId: settings.rubricId,
                versionId: settings.rubricVersionId,
                subjectEntityName: 'MJ: Test Runs',
                subjectRecordId: input.testRunId,
                contextEntityName: 'MJ: Tests',
                contextRecordId: input.test?.ID,
                passThreshold: settings.passThreshold ?? null,
                evaluatorConfig: settings.evaluator,
                content,
            });
        } catch (error) {
            const message = `Rubric judge error: ${error instanceof Error ? error.message : String(error)}`;
            return {
                oracleType: this.type,
                passed: false,
                score: 0,
                message,
                diagnostics: ExtractJudgeErrorDiagnostics(error, message),
            };
        }
        const passed = result.outcome === 'Passed' || result.outcome === 'Scored';
        const label = settings.versionLabel ?? settings.rubricVersionId ?? 'published';
        const shown = result.displayScore ?? result.score ?? 0;
        const resultRecord = result as { costUSD?: number | null; metadata?: Record<string, unknown> };
        const judgeCostUSD = typeof resultRecord.costUSD === 'number'
            ? resultRecord.costUSD
            : typeof resultRecord.metadata?.CostUSD === 'number'
                ? resultRecord.metadata.CostUSD
                : undefined;
        const isExecutionFailure = result.outcome === 'Failed' || result.outcome === 'Error';
        const diagnostics: BenchmarkDiagnosticInfo | undefined = isExecutionFailure
            ? {
                JudgeError: `${settings.rubricId ?? 'rubric'} v${label}: ${result.outcome}`,
                IsExecutionError: true,
            }
            : undefined;
        return {
            oracleType: this.type,
            passed,
            score: result.score ?? 0,
            message: `${settings.rubricId ?? 'rubric'} v${label}: ${result.outcome} (${shown})`,
            ...(diagnostics ? { diagnostics } : {}),
            details: {
                RubricEvaluationID: result.evaluationId,
                RubricVersionLabel: label,
                Outcome: result.outcome,
                ...(judgeCostUSD !== undefined ? { CostUSD: judgeCostUSD } : {}),
                Criteria: result.criteria.map(item => ({
                    Key: item.key,
                    Name: item.key,
                    NormalizedScore: item.normalizedScore,
                    Rationale: item.rationale,
                })),
            },
        };
    }
}

/**
 * The output the driver already has. The test-run row is not saved until later.
 *
 * Orders `expectedOutput` before `actualOutput` and caps evidence `text` to the budget left after
 * `expectedOutput` + `input`, so a large payload never pushes the reference answer past the prompt
 * subject budget (G-B).
 */
export function RubricOracleContent(
    input: { test?: { InputDefinition?: unknown }; expectedOutput?: unknown; actualOutput?: unknown; judgeEvidence?: JudgeOutputEvidence },
    subjectBudget: number = DEFAULT_RUBRIC_SUBJECT_BUDGET,
): { text?: string; data: Record<string, unknown> } {
    // Labeled evidence (message + payload + artifacts) is the fuller picture when the driver has it.
    let text: string | undefined = input.judgeEvidence ? RenderJudgeEvidence(input.judgeEvidence) : undefined;
    if (!text && typeof input.actualOutput === 'string') text = input.actualOutput;
    if (!text && input.actualOutput && typeof input.actualOutput === 'object') {
        const obj = input.actualOutput as Record<string, unknown>;
        if (typeof obj.message === 'string') text = obj.message;
        else if (typeof obj.response === 'string') text = obj.response;
        else if (typeof obj.text === 'string') text = obj.text;
    }

    const budget = Number.isFinite(subjectBudget) && subjectBudget > 0 ? Math.floor(subjectBudget) : DEFAULT_RUBRIC_SUBJECT_BUDGET;
    const priorityData = {
        input: input.test?.InputDefinition,
        expectedOutput: input.expectedOutput,
    };
    const reservedForExpected = JSON.stringify(priorityData).length + 600;
    const maxEvidenceChars = Math.max(0, budget - reservedForExpected);
    if (text && text.length > maxEvidenceChars) {
        const truncationNote = '\n[evidence truncated to preserve expectedOutput]';
        text = maxEvidenceChars > truncationNote.length
            ? text.slice(0, maxEvidenceChars - truncationNote.length) + truncationNote
            : text.slice(0, maxEvidenceChars);
    }

    return {
        text,
        data: {
            expectedOutput: input.expectedOutput,
            input: input.test?.InputDefinition,
            actualOutput: input.actualOutput,
        },
    };
}
