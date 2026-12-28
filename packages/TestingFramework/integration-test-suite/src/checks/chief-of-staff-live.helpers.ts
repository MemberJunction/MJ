/**
 * chief-of-staff-live.helpers.ts — pure Pipeline composite-step unpacking, run-tree action
 * collection (with `Action Execution Logs` resolution and standalone child-step deduplication),
 * and forbidden raw SQL/CRUD assertions for the `chief-of-staff-live` bundle (IT184, #7379).
 */
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetAllOperators, SanitizeToolName } from '@memberjunction/ai-agents';
import { EscapeSQLString, GroupByUUID, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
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

/** Lowercased built-in pure pipeline operator names (where, select, sort, groupBy, ...). */
const PIPELINE_OPERATOR_NAMES: ReadonlySet<string> = new Set(
    GetAllOperators().map((op) => op.name.toLowerCase()),
);

export interface ActionStepRecord {
    StepName: string;
    ActionName: string;
    ResultCode: string | null;
    Success: boolean;
    OutputSummary: string;
}

export interface UnpackedPipelineAction {
    ActionName: string;
    ActionExecutionLogID: string | null;
    Success: boolean;
    OutputSummary: string;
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

function extractToolActionsFromStages(
    stages: readonly Record<string, unknown>[],
    defaultSuccess: boolean,
    defaultSummary: string,
): UnpackedPipelineAction[] {
    const results: UnpackedPipelineAction[] = [];
    for (const stage of stages) {
        const toolName = readNonEmptyString(stage.tool);
        if (toolName) {
            results.push({
                ActionName: toolName,
                ActionExecutionLogID: null,
                Success: defaultSuccess,
                OutputSummary: defaultSummary,
            });
        }
        if (isPlainRecord(stage.map) && Array.isArray(stage.map.do)) {
            results.push(...extractToolActionsFromStages(stage.map.do.filter(isPlainRecord), defaultSuccess, defaultSummary));
        }
        if (isPlainRecord(stage.let) && Array.isArray(stage.let.value)) {
            results.push(...extractToolActionsFromStages(stage.let.value.filter(isPlainRecord), defaultSuccess, defaultSummary));
        }
        if (Array.isArray(stage.steps)) {
            results.push(...extractToolActionsFromStages(stage.steps.filter(isPlainRecord), defaultSuccess, defaultSummary));
        }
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
    if (inStage && (isPlainRecord(inStage.map) || isPlainRecord(inStage.let))) {
        return true;
    }
    return /^(?:map(?:\(\d+\))?|let(?:\s+.+)?)$/i.test(outStep.ToolName);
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
        const stageSuccess = outStep.Success ?? stepSucceeded;
        const stageSummary = buildPipelineStageSummary(outStep);

        if (isControlStage(outStep, inStage)) {
            if (inStage) {
                results.push(...extractToolActionsFromStages([inStage], stageSuccess, stageSummary));
            }
            continue;
        }

        const resolvedName = resolveOutputStageToolName(outStep, inStage);
        if (resolvedName) {
            results.push({
                ActionName: resolvedName,
                ActionExecutionLogID: outStep.ActionExecutionLogID,
                Success: stageSuccess,
                OutputSummary: stageSummary,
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
    return toolChain
        .split(/→|->/)
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0 && !isPurePipelineTransformName(segment))
        .map((actionName) => ({
            ActionName: actionName,
            ActionExecutionLogID: null,
            Success: stepSucceeded,
            OutputSummary: outputSummary,
        }));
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

    const hasRecognizablePayload =
        outputSteps !== null ||
        (inputStages !== null && looksLikePipelineInputStages(inputStages)) ||
        toolChain !== null;
    if (!hasRecognizablePayload) {
        return null;
    }
    if (!hasPipelineStepName(step.StepName) && outputSteps === null && !(inputStages && looksLikePipelineInputStages(inputStages))) {
        return null;
    }

    const stepSucceeded = step.Status === 'Completed';
    if (outputSteps && outputSteps.length > 0) {
        return unpackFromOutputSteps(outputSteps, inputStages, stepSucceeded);
    }
    if (inputStages && inputStages.length > 0) {
        return extractToolActionsFromStages(inputStages, stepSucceeded, String(step.OutputData ?? ''));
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

        records.push({
            StepName: step.StepName ?? '',
            ActionName: actionName,
            ResultCode: log?.ResultCode ?? null,
            Success: item.Success,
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

/** Asserts that no collected action (standalone, sub-agent, or unpacked from a Pipeline) is a forbidden raw SQL/CRUD tool. */
export function AssertNoForbiddenRawTools(records: readonly ActionStepRecord[], label: string): void {
    const violations = records.filter(
        (r) =>
            ActionNameMatchesAny(r.ActionName, CHIEF_OF_STAFF_FORBIDDEN_RAW_TOOLS) ||
            ActionNameMatchesAny(r.StepName, CHIEF_OF_STAFF_FORBIDDEN_RAW_TOOLS),
    );
    Assert(
        violations.length === 0,
        `${label}: Chief of Staff MUST NOT invoke raw SQL or generic CRUD tools, found: ${violations.map((v) => v.ActionName || v.StepName).join(', ')}`,
    );
}
