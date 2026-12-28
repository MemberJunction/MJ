/**
 * chief-of-staff-live.helpers.ts — pure Pipeline composite-step unpacking, run-tree action
 * collection (with `Action Execution Logs` resolution and standalone child-step deduplication),
 * and forbidden raw SQL/CRUD assertions for the `chief-of-staff-live` bundle (IT184, #7379).
 */
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetAllOperators, SanitizeToolName } from '@memberjunction/ai-agents';
import { EscapeSQLString, GroupByUUID, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import { GetRunSteps, type StepRow } from './agent-live-shared';

/** Raw SQL & generic CRUD actions that Chief of Staff MUST NEVER invoke. */
export const CHIEF_OF_STAFF_FORBIDDEN_RAW_TOOLS: ReadonlySet<string> = new Set<string>([
    'execute ad-hoc sql',
    'get records',
    'create record',
    'update record',
    'delete record',
]);

/** Typed executive-briefing/context actions accepted by COSL1. */
export const COSL1_EXPECTED_BRIEFING_TOOLS: ReadonlySet<string> = new Set<string>([
    'assemble my briefing',
    'get my agent context',
    'list my agent routines',
    'list my pending approvals',
]);

/** Typed rhythm/suggestion actions accepted by COSL2. */
export const COSL2_EXPECTED_TOOLS: ReadonlySet<string> = new Set<string>([
    'manage agent suggestions',
    'list available rhythms',
]);

/** Typed channel coordination actions accepted by COSL4. */
export const COSL4_CHANNEL_TOOLS: ReadonlySet<string> = new Set<string>([
    'get agent channel',
    'reply in agent channel',
]);

/** Lowercased built-in pure pipeline operator names (where, select, sort, groupBy, ...). */
const PIPELINE_OPERATOR_NAMES: ReadonlySet<string> = new Set(
    GetAllOperators().map((op) => op.name.toLowerCase()),
);

/**
 * Whether an action record has confirmed runtime execution evidence:
 * - `true`: runtime confirmed the action ran (standalone step, executed top-level pipeline stage,
 *   `map(N)` with `N > 0` where at least one element completed, or a completed `let` sub-pipeline).
 * - `false`: runtime confirmed the action did NOT run (e.g. `map(0)` over an empty array, a
 *   pipeline rejected before executing any stage with `OutputData.steps = []`, a `map`/`let`
 *   pre-check failure before entering sub-stages, or a top-level stage that failed before dispatch).
 * - `'unknown'`: execution cannot be confirmed or ruled out from persisted step data (e.g.
 *   sub-stages of a failed `map`/`let` that aborted mid-way, a `map(N)` where every element failed,
 *   a `map` nested inside another `map`/`let`, or a pipeline step whose `OutputData` was omitted).
 */
export type ActionExecutionState = true | false | 'unknown';

export interface ActionStepRecord {
    StepName: string;
    ActionName: string;
    ResultCode: string | null;
    Success: boolean;
    Executed: ActionExecutionState;
    OutputSummary: string;
}

export interface UnpackedPipelineAction {
    ActionName: string;
    ActionExecutionLogID: string | null;
    Success: boolean;
    Executed: ActionExecutionState;
    OutputSummary: string;
}

interface StageExecutionOutcome {
    Executed: ActionExecutionState;
    Success: boolean;
}

interface ActionExecutionLogRow {
    ID: string;
    Action: string | null;
    ResultCode: string | null;
    Message: string | null;
}

interface RawPipelineOutputStep {
    Index: number | null;
    ToolName: string;
    ProviderKind: string | null;
    Success: boolean | null;
    Error: string | null;
    ActionExecutionLogID: string | null;
    Preview: string | null;
}

interface AnalyzedStep {
    Step: StepRow;
    IsPipeline: boolean;
    UnpackedActions: UnpackedPipelineAction[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'string') {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return isPlainRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function isActionOrToolStep(step: Pick<StepRow, 'StepType'>): boolean {
    return step.StepType === 'Actions' || step.StepType === 'Action' || step.StepType === 'Tool';
}

function hasPipelineStepName(stepName: string | null | undefined): boolean {
    if (!stepName) {
        return false;
    }
    return /(?:^|:\s*)pipeline:/i.test(stepName.trim());
}

function normalizeActionKey(name: string): string {
    const sanitized = SanitizeToolName(name);
    return sanitized || name.trim().toLowerCase();
}

/**
 * Matches an invoked action name against a set of expected canonical names,
 * tolerating case differences and sanitized native tool names (e.g. `assemble_my_briefing`).
 */
export function ActionNameMatchesAny(actionName: string, expectedNames: ReadonlySet<string>): boolean {
    const normalized = actionName.trim().toLowerCase();
    if (!normalized) {
        return false;
    }
    if (expectedNames.has(normalized)) {
        return true;
    }
    const sanitized = SanitizeToolName(normalized);
    if (!sanitized) {
        return false;
    }
    for (const candidate of expectedNames) {
        if (SanitizeToolName(candidate) === sanitized) {
            return true;
        }
    }
    return false;
}

function isPurePipelineTransformName(name: string): boolean {
    const trimmed = name.trim();
    if (!trimmed) {
        return true;
    }
    const lower = trimmed.toLowerCase();
    if (PIPELINE_OPERATOR_NAMES.has(lower)) {
        return true;
    }
    return (
        lower === 'unknown' ||
        lower === 'empty pipeline' ||
        lower === 'graphexpand' ||
        lower.startsWith('graphexpand:') ||
        /^map(?:\(\d+\))?$/i.test(trimmed) ||
        /^let(?:\s+.+)?$/i.test(trimmed) ||
        /^…\(\d+\s+more\)$/i.test(trimmed)
    );
}

function parseRawPipelineOutputStep(entry: Record<string, unknown>): RawPipelineOutputStep {
    const logRef = isPlainRecord(entry.logRef) ? entry.logRef : null;
    const providerKind =
        readNonEmptyString(entry.providerKind) ?? (logRef ? readNonEmptyString(logRef.providerKind) : null);
    return {
        Index: typeof entry.index === 'number' ? entry.index : null,
        ToolName: readNonEmptyString(entry.toolName) ?? '',
        ProviderKind: providerKind,
        Success: typeof entry.success === 'boolean' ? entry.success : null,
        Error: readNonEmptyString(entry.error),
        ActionExecutionLogID: logRef ? readNonEmptyString(logRef.actionExecutionLogId) : null,
        Preview: logRef && typeof logRef.preview === 'string' ? logRef.preview : null,
    };
}

function extractPipelineOutputSteps(parsedOutput: Record<string, unknown> | null): RawPipelineOutputStep[] | null {
    if (!parsedOutput || !Array.isArray(parsedOutput.steps)) {
        return null;
    }
    const entries = parsedOutput.steps.filter(isPlainRecord);
    if (entries.length === 0) {
        const hasPipelineFields =
            typeof parsedOutput.toolChain === 'string' ||
            typeof parsedOutput.contextBytesSaved === 'number' ||
            typeof parsedOutput.failedStepIndex === 'number';
        return hasPipelineFields ? [] : null;
    }
    if (!entries.some((e) => typeof e.toolName === 'string')) {
        return null;
    }
    return entries.map(parseRawPipelineOutputStep);
}

function extractPipelineInputStages(parsedInput: Record<string, unknown> | null): Record<string, unknown>[] | null {
    if (!parsedInput || !Array.isArray(parsedInput.steps)) {
        return null;
    }
    return parsedInput.steps.filter(isPlainRecord);
}

function looksLikePipelineInputStages(stages: readonly Record<string, unknown>[]): boolean {
    return stages.some(
        (stage) =>
            typeof stage.tool === 'string' ||
            isPlainRecord(stage.map) ||
            isPlainRecord(stage.let) ||
            isPlainRecord(stage.graphExpand) ||
            stage.stageType === 'graphExpand',
    );
}

function isPreInvocationToolError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    return (
        /^Unknown pipeline tool\b/i.test(error) ||
        /^Pipeline cancelled\b/i.test(error) ||
        /^Pipeline exceeded its\b/i.test(error) ||
        /^Invalid template path\b/i.test(error) ||
        /^Unknown binding\b/i.test(error)
    );
}

function isMapPreIterationError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    return (
        /^"map"\s+expects an array\b/i.test(error) ||
        /^"map"\s+capped at\b/i.test(error) ||
        /^"map"\s+requires a non-empty\b/i.test(error)
    );
}

function isLetPreExecutionError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    return /^"let"\s+requires\b/i.test(error);
}

function resolveToolStageExecutionState(
    outStep: RawPipelineOutputStep,
    stepSucceeded: boolean,
): StageExecutionOutcome {
    const stageSuccess = outStep.Success ?? stepSucceeded;
    if (stageSuccess) {
        return { Executed: true, Success: true };
    }
    const invokedCapability =
        outStep.ActionExecutionLogID !== null ||
        outStep.ProviderKind === 'Action' ||
        outStep.ProviderKind === 'ArtifactTool';
    if (invokedCapability) {
        return { Executed: true, Success: false };
    }
    if (isPreInvocationToolError(outStep.Error)) {
        return { Executed: false, Success: false };
    }
    return { Executed: 'unknown', Success: false };
}

function resolveMapExecutionState(
    outStep: RawPipelineOutputStep,
    stepSucceeded: boolean,
): StageExecutionOutcome {
    const countMatch = /^map\((\d+)\)$/i.exec(outStep.ToolName.trim());
    const stageSuccess = outStep.Success ?? stepSucceeded;
    if (!countMatch) {
        const executed: ActionExecutionState = isMapPreIterationError(outStep.Error) ? false : 'unknown';
        return { Executed: executed, Success: false };
    }
    const count = Number(countMatch[1]);
    if (count === 0) {
        return { Executed: false, Success: false };
    }
    if (!stageSuccess) {
        return { Executed: 'unknown', Success: false };
    }
    if (!outStep.Error) {
        return { Executed: true, Success: true };
    }
    const partialFailMatch = /^(\d+)\s+of\s+(\d+)\s+elements\s+failed\b/i.exec(outStep.Error);
    if (partialFailMatch) {
        const failed = Number(partialFailMatch[1]);
        const total = Number(partialFailMatch[2]);
        if (total > 0 && failed < total) {
            return { Executed: true, Success: false };
        }
    }
    return { Executed: 'unknown', Success: false };
}

function resolveLetExecutionState(
    outStep: RawPipelineOutputStep,
    stepSucceeded: boolean,
): StageExecutionOutcome {
    const stageSuccess = outStep.Success ?? stepSucceeded;
    if (stageSuccess) {
        return { Executed: true, Success: true };
    }
    const executed: ActionExecutionState = isLetPreExecutionError(outStep.Error) ? false : 'unknown';
    return { Executed: executed, Success: false };
}

function extractToolActionsFromSingleStage(
    stage: Record<string, unknown>,
    defaultSuccess: boolean,
    defaultExecuted: ActionExecutionState,
    nestedMapExecuted: ActionExecutionState,
    defaultSummary: string,
): UnpackedPipelineAction[] {
    // Mirror PipelineExecutor.runStage precedence: tool -> map -> let -> graphExpand -> operator.
    if ('tool' in stage) {
        const toolName = readNonEmptyString(stage.tool);
        if (!toolName) {
            return [];
        }
        return [
            {
                ActionName: toolName,
                ActionExecutionLogID: null,
                Success: defaultSuccess,
                Executed: defaultExecuted,
                OutputSummary: defaultSummary,
            },
        ];
    }
    if ('map' in stage) {
        if (isPlainRecord(stage.map) && Array.isArray(stage.map.do)) {
            return extractToolActionsFromStages(
                stage.map.do.filter(isPlainRecord),
                false,
                nestedMapExecuted,
                defaultSummary,
            );
        }
        return [];
    }
    if ('let' in stage) {
        if (isPlainRecord(stage.let) && Array.isArray(stage.let.value)) {
            return extractToolActionsFromStages(
                stage.let.value.filter(isPlainRecord),
                defaultSuccess,
                defaultExecuted,
                defaultSummary,
            );
        }
        return [];
    }
    if ('graphExpand' in stage || stage.stageType === 'graphExpand') {
        return [];
    }
    if (Array.isArray(stage.steps)) {
        return extractToolActionsFromStages(
            stage.steps.filter(isPlainRecord),
            defaultSuccess,
            defaultExecuted,
            defaultSummary,
        );
    }
    return [];
}

function extractToolActionsFromStages(
    stages: readonly Record<string, unknown>[],
    defaultSuccess: boolean,
    defaultExecuted: ActionExecutionState,
    defaultSummary: string,
): UnpackedPipelineAction[] {
    const results: UnpackedPipelineAction[] = [];
    // Nested `map` stages inside `map`/`let` do not emit top-level step records, so we have no
    // iteration count unless the enclosing stage itself never ran (`defaultExecuted === false`).
    const nestedMapExecuted: ActionExecutionState = defaultExecuted === false ? false : 'unknown';

    for (const stage of stages) {
        results.push(
            ...extractToolActionsFromSingleStage(
                stage,
                defaultSuccess,
                defaultExecuted,
                nestedMapExecuted,
                defaultSummary,
            ),
        );
    }
    return results;
}

function buildPipelineStageSummary(outStep: RawPipelineOutputStep): string {
    const preview = outStep.Preview ?? '';
    if (outStep.Error && preview) {
        return `${outStep.Error}\n${preview}`;
    }
    return outStep.Error ?? preview;
}

function isControlStage(outStep: RawPipelineOutputStep, inStage: Record<string, unknown> | null): boolean {
    if (
        outStep.ProviderKind === 'Action' ||
        outStep.ProviderKind === 'ArtifactTool' ||
        outStep.ActionExecutionLogID !== null
    ) {
        return false;
    }
    if (inStage && 'tool' in inStage) {
        return false;
    }
    if (inStage && ('map' in inStage || 'let' in inStage)) {
        return true;
    }
    return /^(?:map(?:\(\d+\))?|let(?:\s+.+)?)$/i.test(outStep.ToolName);
}

function unpackControlStage(
    outStep: RawPipelineOutputStep,
    inStage: Record<string, unknown>,
    stepSucceeded: boolean,
): UnpackedPipelineAction[] {
    const stageSummary = buildPipelineStageSummary(outStep);
    if ('map' in inStage) {
        if (!isPlainRecord(inStage.map)) {
            return [];
        }
        const state = resolveMapExecutionState(outStep, stepSucceeded);
        const subStages = Array.isArray(inStage.map.do) ? inStage.map.do.filter(isPlainRecord) : [];
        return extractToolActionsFromStages(subStages, state.Success, state.Executed, stageSummary);
    }
    if ('let' in inStage) {
        if (!isPlainRecord(inStage.let)) {
            return [];
        }
        const state = resolveLetExecutionState(outStep, stepSucceeded);
        const subStages = Array.isArray(inStage.let.value) ? inStage.let.value.filter(isPlainRecord) : [];
        return extractToolActionsFromStages(subStages, state.Success, state.Executed, stageSummary);
    }
    return [];
}

function resolveOutputStageToolName(
    outStep: RawPipelineOutputStep,
    inStage: Record<string, unknown> | null,
): string | null {
    const inputToolName = inStage ? readNonEmptyString(inStage.tool) : null;
    const isExplicitCapability =
        outStep.ProviderKind === 'Action' ||
        outStep.ProviderKind === 'ArtifactTool' ||
        outStep.ActionExecutionLogID !== null ||
        inputToolName !== null;
    if (isExplicitCapability) {
        return outStep.ToolName || inputToolName;
    }
    if (!isPurePipelineTransformName(outStep.ToolName)) {
        return outStep.ToolName;
    }
    return null;
}

function unpackFromOutputSteps(
    outputSteps: readonly RawPipelineOutputStep[],
    inputStages: readonly Record<string, unknown>[] | null,
    stepSucceeded: boolean,
): UnpackedPipelineAction[] {
    const results: UnpackedPipelineAction[] = [];
    for (let i = 0; i < outputSteps.length; i++) {
        const outStep = outputSteps[i];
        const stageIndex = outStep.Index ?? i;
        const inStage =
            inputStages && stageIndex >= 0 && stageIndex < inputStages.length ? inputStages[stageIndex] : null;

        if (isControlStage(outStep, inStage)) {
            if (inStage) {
                results.push(...unpackControlStage(outStep, inStage, stepSucceeded));
            }
            continue;
        }

        const resolvedName = resolveOutputStageToolName(outStep, inStage);
        if (resolvedName) {
            const state = resolveToolStageExecutionState(outStep, stepSucceeded);
            results.push({
                ActionName: resolvedName,
                ActionExecutionLogID: outStep.ActionExecutionLogID,
                Success: state.Success,
                Executed: state.Executed,
                OutputSummary: buildPipelineStageSummary(outStep),
            });
        }
    }
    return results;
}

function unpackFromToolChain(
    toolChain: string,
    stepSucceeded: boolean,
    outputSummary: string,
): UnpackedPipelineAction[] {
    const rawSegments = toolChain
        .split(/→|->/)
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
    const endsWithElision =
        rawSegments.length > 0 && /^…\(\d+\s+more\)$/i.test(rawSegments[rawSegments.length - 1]);
    const results: UnpackedPipelineAction[] = [];

    for (let i = 0; i < rawSegments.length; i++) {
        const segment = rawSegments[i];
        if (isPurePipelineTransformName(segment)) {
            continue;
        }
        const isLastFailingStage = !stepSucceeded && !endsWithElision && i === rawSegments.length - 1;
        results.push({
            ActionName: segment,
            ActionExecutionLogID: null,
            Success: !isLastFailingStage,
            Executed: isLastFailingStage ? 'unknown' : true,
            OutputSummary: outputSummary,
        });
    }
    return results;
}

function hasPipelineOperatorStage(stages: readonly Record<string, unknown>[]): boolean {
    return stages.some((stage) => Object.keys(stage).some((key) => PIPELINE_OPERATOR_NAMES.has(key.toLowerCase())));
}

/**
 * Pure helper that unpacks inner capability/action invocations from a `Pipeline` composite run step.
 * Returns `null` when the step is not a recognizable Pipeline payload (e.g. a standalone tool step or
 * unparseable JSON with no pipeline metadata), or an array of unpacked actions (which may be empty if
 * the pipeline ran only pure transform operators).
 */
export function UnpackPipelineStepActions(
    step: Pick<StepRow, 'StepType' | 'StepName' | 'Status' | 'InputData' | 'OutputData'>,
): UnpackedPipelineAction[] | null {
    if (!isActionOrToolStep(step)) {
        return null;
    }
    const parsedOutput = parseJsonObject(step.OutputData);
    const parsedInput = parseJsonObject(step.InputData);
    const outputSteps = extractPipelineOutputSteps(parsedOutput);
    const inputStages = extractPipelineInputStages(parsedInput);
    const toolChain = parsedOutput ? readNonEmptyString(parsedOutput.toolChain) : null;

    const isPipelineNamed = hasPipelineStepName(step.StepName);
    const hasRecognizableInput =
        inputStages !== null &&
        (looksLikePipelineInputStages(inputStages) || (isPipelineNamed && hasPipelineOperatorStage(inputStages)));
    const hasRecognizablePayload =
        outputSteps !== null ||
        hasRecognizableInput ||
        (isPipelineNamed && toolChain !== null);
    if (!hasRecognizablePayload) {
        return null;
    }

    const stepSucceeded = step.Status === 'Completed';
    if (outputSteps && outputSteps.length > 0) {
        return unpackFromOutputSteps(outputSteps, inputStages, stepSucceeded);
    }

    const hasEmptyOutputSteps =
        (outputSteps !== null && outputSteps.length === 0) ||
        (parsedOutput !== null && Array.isArray(parsedOutput.steps) && parsedOutput.steps.length === 0) ||
        (toolChain !== null && toolChain.toLowerCase() === 'empty pipeline');

    if (inputStages && inputStages.length > 0) {
        const executed: ActionExecutionState = hasEmptyOutputSteps ? false : 'unknown';
        return extractToolActionsFromStages(inputStages, false, executed, String(step.OutputData ?? ''));
    }
    if (toolChain) {
        return unpackFromToolChain(toolChain, stepSucceeded, String(step.OutputData ?? ''));
    }
    return [];
}

function stripExecuteActionPrefix(stepName: string): string {
    return stepName.replace(/^(?:.+?:\s*)?Execute Action:\s*/i, '').trim();
}

function resolveStandaloneActionName(step: StepRow, log: ActionExecutionLogRow | undefined): string {
    const fromLog = readNonEmptyString(log?.Action);
    if (fromLog) {
        return fromLog;
    }
    const parsedInput = parseJsonObject(step.InputData);
    const fromInput =
        readNonEmptyString(parsedInput?.actionName) ??
        readNonEmptyString(parsedInput?.toolName) ??
        readNonEmptyString(parsedInput?.tool);
    if (fromInput) {
        return fromInput;
    }
    const rawName = step.StepName ?? '';
    if (step.StepType === 'Actions' || step.StepType === 'Action') {
        return stripExecuteActionPrefix(rawName);
    }
    return rawName;
}

function buildStandaloneActionRecord(step: StepRow, logsById: UUIDMap<ActionExecutionLogRow>): ActionStepRecord {
    const log = step.TargetLogID ? logsById.Get(step.TargetLogID) : undefined;
    return {
        StepName: step.StepName ?? '',
        ActionName: resolveStandaloneActionName(step, log),
        ResultCode: log?.ResultCode ?? null,
        Success: step.Status === 'Completed',
        Executed: step.Status === 'Cancelled' && !log ? false : true,
        OutputSummary: String(step.OutputData ?? ''),
    };
}

async function loadActionExecutionLogsById(
    logIds: UUIDSet,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<ActionExecutionLogRow>> {
    const empty = new UUIDMap<ActionExecutionLogRow>();
    if (logIds.Size === 0) {
        return empty;
    }
    const idList = [...logIds].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const rv = RunView.FromMetadataProvider(provider);
    const logRes = await rv.RunView<ActionExecutionLogRow>(
        {
            EntityName: 'MJ: Action Execution Logs',
            ExtraFilter: `ID IN (${idList})`,
            Fields: ['ID', 'Action', 'ResultCode', 'Message'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!logRes.Success) {
        return empty;
    }
    return IndexByUUID(logRes.Results ?? []);
}

function analyzeRunSteps(
    steps: readonly StepRow[],
    childrenByParent: UUIDMap<StepRow[]>,
): { Analyzed: AnalyzedStep[]; StandaloneLogIds: UUIDSet; AllLogIds: UUIDSet } {
    const standaloneLogIds = new UUIDSet();
    const allLogIds = new UUIDSet();
    const analyzed: AnalyzedStep[] = [];

    for (const step of steps) {
        if (!isActionOrToolStep(step)) {
            analyzed.push({ Step: step, IsPipeline: false, UnpackedActions: [] });
            continue;
        }
        const unpacked = UnpackPipelineStepActions(step);
        const childSteps = step.ID ? (childrenByParent.Get(step.ID) ?? []) : [];
        const hasStandaloneActionChildren = childSteps.some((c) => isActionOrToolStep(c) && !hasPipelineStepName(c.StepName));
        const isPipeline = unpacked !== null || (hasPipelineStepName(step.StepName) && hasStandaloneActionChildren);

        if (isPipeline) {
            const actions = unpacked ?? [];
            for (const item of actions) {
                if (item.ActionExecutionLogID) {
                    allLogIds.Add(item.ActionExecutionLogID);
                }
            }
            analyzed.push({ Step: step, IsPipeline: true, UnpackedActions: actions });
        } else {
            if (step.TargetLogID) {
                standaloneLogIds.Add(step.TargetLogID);
                allLogIds.Add(step.TargetLogID);
            }
            analyzed.push({ Step: step, IsPipeline: false, UnpackedActions: [] });
        }
    }

    return { Analyzed: analyzed, StandaloneLogIds: standaloneLogIds, AllLogIds: allLogIds };
}

function buildChildActionDedupState(
    childSteps: readonly StepRow[],
    logsById: UUIDMap<ActionExecutionLogRow>,
): { ChildLogIds: UUIDSet; ChildNameCounts: Map<string, number> } {
    const childLogIds = new UUIDSet();
    const childNameCounts = new Map<string, number>();

    for (const child of childSteps) {
        if (!isActionOrToolStep(child) || hasPipelineStepName(child.StepName)) {
            continue;
        }
        if (child.TargetLogID) {
            childLogIds.Add(child.TargetLogID);
        }
        const childLog = child.TargetLogID ? logsById.Get(child.TargetLogID) : undefined;
        const key = normalizeActionKey(resolveStandaloneActionName(child, childLog));
        if (key) {
            childNameCounts.set(key, (childNameCounts.get(key) ?? 0) + 1);
        }
    }

    return { ChildLogIds: childLogIds, ChildNameCounts: childNameCounts };
}

function collectDeduplicatedPipelineRecords(
    step: StepRow,
    unpackedActions: readonly UnpackedPipelineAction[],
    childSteps: readonly StepRow[],
    standaloneLogIds: UUIDSet,
    logsById: UUIDMap<ActionExecutionLogRow>,
): ActionStepRecord[] {
    const { ChildLogIds, ChildNameCounts } = buildChildActionDedupState(childSteps, logsById);
    const records: ActionStepRecord[] = [];

    for (const item of unpackedActions) {
        const log = item.ActionExecutionLogID ? logsById.Get(item.ActionExecutionLogID) : undefined;
        const actionName = readNonEmptyString(log?.Action) ?? item.ActionName;
        const nameKey = normalizeActionKey(actionName);
        const executed: ActionExecutionState = log ? true : item.Executed;

        if (executed !== false) {
            if (item.ActionExecutionLogID && standaloneLogIds.Has(item.ActionExecutionLogID)) {
                if (ChildLogIds.Has(item.ActionExecutionLogID) && nameKey) {
                    const current = ChildNameCounts.get(nameKey) ?? 0;
                    if (current > 0) {
                        ChildNameCounts.set(nameKey, current - 1);
                    }
                }
                continue;
            }

            const remainingChildCount = nameKey ? (ChildNameCounts.get(nameKey) ?? 0) : 0;
            if (remainingChildCount > 0) {
                ChildNameCounts.set(nameKey, remainingChildCount - 1);
                continue;
            }
        }

        records.push({
            StepName: step.StepName ?? '',
            ActionName: actionName,
            ResultCode: log?.ResultCode ?? null,
            Success: item.Success,
            Executed: executed,
            OutputSummary: item.OutputSummary || (log?.Message ?? ''),
        });
    }

    return records;
}

async function collectRunActionRecordsInternal(
    runId: string,
    user: UserInfo,
    provider: IMetadataProvider,
    visitedRunIds: UUIDSet,
): Promise<ActionStepRecord[]> {
    if (visitedRunIds.Has(runId)) {
        return [];
    }
    visitedRunIds.Add(runId);

    const steps = await GetRunSteps(runId, user, provider);
    const childrenByParent = GroupByUUID(
        steps.filter((s) => Boolean(s.ParentID)),
        (s) => s.ParentID,
    );
    const { Analyzed, StandaloneLogIds, AllLogIds } = analyzeRunSteps(steps, childrenByParent);
    const logsById = await loadActionExecutionLogsById(AllLogIds, user, provider);
    const records: ActionStepRecord[] = [];

    for (const entry of Analyzed) {
        const step = entry.Step;
        if (step.StepType === 'Sub-Agent' && step.TargetLogID) {
            const childRecords = await collectRunActionRecordsInternal(step.TargetLogID, user, provider, visitedRunIds);
            records.push(...childRecords);
            continue;
        }
        if (!isActionOrToolStep(step)) {
            continue;
        }
        if (entry.IsPipeline) {
            const childSteps = step.ID ? (childrenByParent.Get(step.ID) ?? []) : [];
            records.push(
                ...collectDeduplicatedPipelineRecords(step, entry.UnpackedActions, childSteps, StandaloneLogIds, logsById),
            );
            continue;
        }
        records.push(buildStandaloneActionRecord(step, logsById));
    }

    return records;
}

/**
 * Collects every executed action record for an agent run tree (including recursive `Sub-Agent` runs
 * and inner actions unpacked from `Pipeline` composite steps, deduplicated against standalone child steps).
 */
export async function CollectRunActionRecords(
    runId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<ActionStepRecord[]> {
    return collectRunActionRecordsInternal(runId, user, provider, new UUIDSet());
}

/** Returns every collected action record (standalone, sub-agent, or unpacked from a Pipeline) matching a forbidden raw SQL/CRUD tool. */
export function FindForbiddenRawTools(records: readonly ActionStepRecord[]): ActionStepRecord[] {
    return records.filter(
        (r) =>
            ActionNameMatchesAny(r.ActionName, CHIEF_OF_STAFF_FORBIDDEN_RAW_TOOLS) ||
            ActionNameMatchesAny(r.StepName, CHIEF_OF_STAFF_FORBIDDEN_RAW_TOOLS),
    );
}

/**
 * Returns true when at least one collected action record has confirmed runtime execution
 * (`Executed === true`) and matches one of `expectedNames`. Unexecuted or unconfirmed pipeline
 * sub-stages (e.g. `map(0)`, failed `map`/`let`, or rejected pipelines with `OutputData.steps = []`)
 * do not satisfy expected-tool assertions, while still remaining visible to {@link FindForbiddenRawTools}.
 */
export function HasExecutedActionMatchingAny(
    records: readonly ActionStepRecord[],
    expectedNames: ReadonlySet<string>,
): boolean {
    return records.some(
        (record) => record.Executed === true && ActionNameMatchesAny(record.ActionName, expectedNames),
    );
}

/** Formats collected action records for diagnostic messages, annotating unexecuted/unknown entries. */
export function FormatActionRecordLabels(records: readonly ActionStepRecord[]): string {
    return records
        .map((record) => {
            const name = record.ActionName.trim().toLowerCase();
            if (record.Executed === false) {
                return `${name} (not executed)`;
            }
            if (record.Executed === 'unknown') {
                return `${name} (execution unknown)`;
            }
            return name;
        })
        .join(', ');
}
