import '@memberjunction/ai-agents';
import { RunView } from '@memberjunction/core';
import type { AIPromptExecutionScope } from '@memberjunction/ai-core-plus';
import { EscapeSQLString, SafeJSONParse } from '@memberjunction/global';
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
        rubricName?: string;
        score: number | null;
        outcome: string | null;
        displayScore?: number | null;
        costUSD?: number | null;
        metadata?: Record<string, unknown>;
        aiPromptRunId?: string | null;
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
            rubricName?: string;
            rubricVersionId?: string;
            passThreshold?: number;
            versionLabel?: string;
            evaluator?: { SubjectBudget?: number; [key: string]: unknown };
            contentShaper?: string;
        };
        const provider = input.provider;
        const scope: AIPromptExecutionScope | undefined = input.judgeConfigurationId
            ? { contextUser: input.contextUser, configurationId: input.judgeConfigurationId }
            : undefined;
        const engine = this.engine ?? (provider ? ProviderRubricEngine(provider, input.contextUser, scope) : undefined);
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
        const resultRecord = result as {
            rubricName?: string;
            costUSD?: number | null;
            aiPromptRunId?: string | null;
            metadata?: Record<string, unknown>;
        };
        const rubricLabel = await resolveRubricLabel(settings, resultRecord, provider, input.contextUser);
        const judgeCostUSD = typeof resultRecord.costUSD === 'number'
            ? resultRecord.costUSD
            : typeof resultRecord.metadata?.CostUSD === 'number'
                ? resultRecord.metadata.CostUSD
                : undefined;
        const telemetry = await resolveRubricJudgeTelemetry(
            result.evaluationId,
            settings.evaluator,
            resultRecord,
            provider,
            input.contextUser,
        );
        const isExecutionFailure = result.outcome === 'Failed' || result.outcome === 'Error';
        const diagnostics: BenchmarkDiagnosticInfo | undefined = isExecutionFailure
            ? {
                JudgeError: `${rubricLabel} v${label}: ${result.outcome}`,
                IsExecutionError: true,
            }
            : undefined;
        return {
            oracleType: this.type,
            passed,
            score: result.score ?? 0,
            message: `${rubricLabel} v${label}: ${result.outcome} (${shown})`,
            ...(diagnostics ? { diagnostics } : {}),
            details: {
                RubricEvaluationID: result.evaluationId,
                RubricVersionLabel: label,
                Outcome: result.outcome,
                ...(judgeCostUSD !== undefined ? { CostUSD: judgeCostUSD } : {}),
                ...(telemetry.llmPromptRunId ? { llmPromptRunId: telemetry.llmPromptRunId } : {}),
                ...(telemetry.llmPromptRunIds.length > 0 ? { llmPromptRunIds: telemetry.llmPromptRunIds } : {}),
                ...(telemetry.decisionModel ? { decisionModel: telemetry.decisionModel } : {}),
                ...(telemetry.pinnedModelOverride ? { pinnedModelOverride: true } : {}),
                ...(telemetry.pinnedModelId ? { pinnedModelId: telemetry.pinnedModelId } : {}),
                ...(telemetry.pinnedDecisionModelId ? { pinnedDecisionModelId: telemetry.pinnedDecisionModelId } : {}),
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

/**
 * Resolves a human-readable rubric name for the oracle message without failing evaluation
 * if the name lookup is unavailable.
 */
async function resolveRubricLabel(
    settings: { rubricId?: string; rubricName?: string },
    result: { rubricName?: string },
    provider: OracleInput['provider'],
    contextUser: OracleInput['contextUser'],
): Promise<string> {
    const explicit = settings.rubricName?.trim();
    if (explicit) return explicit;
    const fromResult = result.rubricName?.trim();
    if (fromResult) return fromResult;
    const rubricId = settings.rubricId?.trim();
    if (rubricId && provider && typeof (provider as { RunView?: unknown }).RunView === 'function') {
        try {
            const view = RunView.FromMetadataProvider(provider);
            const found = await view.RunView<{ Name?: string }>({
                EntityName: 'MJ: Rubrics',
                Fields: ['Name'],
                ExtraFilter: `ID='${EscapeSQLString(rubricId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            }, contextUser);
            const name = found.Success ? found.Results?.[0]?.Name?.trim() : undefined;
            if (name) return name;
        } catch {
            // Best-effort display label; fall back to rubricId below.
        }
    }
    return rubricId || 'rubric';
}

interface RubricJudgeTelemetry {
    llmPromptRunId?: string;
    llmPromptRunIds: string[];
    decisionModel?: string;
    pinnedModelOverride: boolean;
    pinnedModelId?: string;
    pinnedDecisionModelId?: string;
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function collectPromptRunIdsFromMetadata(metadata: Record<string, unknown> | undefined, target: Set<string>): void {
    if (!metadata) return;
    const singleCandidates = [metadata['llmPromptRunId'], metadata['promptRunId'], metadata['PromptRunID']];
    for (const candidate of singleCandidates) {
        const id = nonEmptyString(candidate);
        if (id) target.add(id);
    }
    const list = metadata['PromptRunIDs'];
    if (Array.isArray(list)) {
        for (const item of list) {
            const id = nonEmptyString(item);
            if (id) target.add(id);
        }
    }
}

/**
 * Extracts rubric judge prompt run IDs, decision model name, and pinned model override flags
 * from evaluator config, `EvaluateRecord` output, and (when absent) a single-row lookup of
 * `MJ: Rubric Evaluations`.
 */
async function resolveRubricJudgeTelemetry(
    evaluationId: string | undefined,
    evaluator: { [key: string]: unknown } | undefined,
    result: { aiPromptRunId?: string | null; metadata?: Record<string, unknown> },
    provider: OracleInput['provider'],
    contextUser: OracleInput['contextUser'],
): Promise<RubricJudgeTelemetry> {
    const promptRunIdSet = new Set<string>();
    const directPromptRunId = nonEmptyString(result.aiPromptRunId);
    if (directPromptRunId) promptRunIdSet.add(directPromptRunId);
    collectPromptRunIdsFromMetadata(result.metadata, promptRunIdSet);

    let decisionModel =
        nonEmptyString(result.metadata?.['DecisionModel']) ??
        nonEmptyString(result.metadata?.['decisionModel']) ??
        nonEmptyString(result.metadata?.['ResolvedModel']);
    let pinnedModelId = nonEmptyString(evaluator?.['ModelID']) ?? nonEmptyString(result.metadata?.['ModelID']);
    let pinnedDecisionModelId =
        nonEmptyString(evaluator?.['DecisionModelID']) ?? nonEmptyString(result.metadata?.['DecisionModelID']);

    if (
        promptRunIdSet.size === 0 &&
        evaluationId &&
        provider &&
        typeof (provider as { RunView?: unknown }).RunView === 'function'
    ) {
        try {
            const view = RunView.FromMetadataProvider(provider);
            const found = await view.RunView<{ AIPromptRunID?: string | null; Metadata?: string | null }>({
                EntityName: 'MJ: Rubric Evaluations',
                Fields: ['AIPromptRunID', 'Metadata'],
                ExtraFilter: `ID='${EscapeSQLString(evaluationId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            }, contextUser);
            const row = found.Success ? found.Results?.[0] : undefined;
            const rowPromptRunId = nonEmptyString(row?.AIPromptRunID);
            if (rowPromptRunId) promptRunIdSet.add(rowPromptRunId);
            const parsedMeta = row?.Metadata ? SafeJSONParse<{ Evaluator?: Record<string, unknown> }>(row.Metadata) : undefined;
            const evaluatorMeta = parsedMeta?.Evaluator;
            collectPromptRunIdsFromMetadata(evaluatorMeta, promptRunIdSet);
            decisionModel =
                decisionModel ??
                nonEmptyString(evaluatorMeta?.['DecisionModel']) ??
                nonEmptyString(evaluatorMeta?.['ResolvedModel']);
            pinnedModelId = pinnedModelId ?? nonEmptyString(evaluatorMeta?.['ModelID']);
            pinnedDecisionModelId = pinnedDecisionModelId ?? nonEmptyString(evaluatorMeta?.['DecisionModelID']);
        } catch {
            // Best-effort telemetry lookup; never fail oracle scoring if unavailable.
        }
    }

    const llmPromptRunIds = [...promptRunIdSet];
    const llmPromptRunId = directPromptRunId ?? (llmPromptRunIds.length === 1 ? llmPromptRunIds[0] : undefined);
    const pinnedModelOverride = Boolean(pinnedModelId || pinnedDecisionModelId);
    return {
        llmPromptRunId,
        llmPromptRunIds,
        decisionModel,
        pinnedModelOverride,
        pinnedModelId,
        pinnedDecisionModelId,
    };
}
