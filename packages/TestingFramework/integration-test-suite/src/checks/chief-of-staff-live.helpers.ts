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

/** Canonical action name for the Chief of Staff email tool checked in COSL3. */
export const COSL3_EMAIL_ACTION_NAME = 'Manage My Email Inbox and Drafts';

/** Email actions inspected by COSL3 under DraftOnly policy. */
export const COSL3_EMAIL_TOOLS: ReadonlySet<string> = new Set<string>([
    COSL3_EMAIL_ACTION_NAME.toLowerCase(),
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

/** Clock-skew buffer applied on both ends of the step/run window when matching unlinked nested pipeline email logs. */
const ACTION_LOG_WINDOW_PAD_MS = 2_000; // 2s buffer absorbs DB vs Node clock jitter across SQL Server and PostgreSQL

/** Lowercased `Manage My Email Inbox and Drafts` operation aliases that dispatch outbound email. */
const OUTBOUND_EMAIL_SEND_OPERATIONS: ReadonlySet<string> = new Set<string>([
    'send',
    'sendemail',
    'sendmessage',
    'reply',
    'replytomessage',
    'forward',
    'forwardmessage',
]);

/** Lowercased `Manage My Email Inbox and Drafts` operation aliases that never dispatch outbound email. */
const NON_SEND_EMAIL_OPERATIONS: ReadonlySet<string> = new Set<string>([
    'createdraft',
    'listmessages',
    'searchmessages',
    'getsinglemessage',
    'listfolders',
    'createfolder',
    'createlabel',
    'movemessage',
    'movemessages',
    'filemessage',
    'filemessages',
    'archivemessage',
    'archivemessages',
    'markasread',
    'markread',
    'markasunread',
    'markunread',
    'deletemessage',
    'deletemessages',
    'trashmessage',
    'trashmessages',
]);

/**
 * Whether an action record has confirmed runtime execution evidence:
 * - `true`: runtime confirmed the action ran (completed/logged standalone step, executed top-level
 *   pipeline stage with success/log ID/artifact tool, `map(N)` with `N > 0` where at least one
 *   element completed, or a completed `let` sub-pipeline).
 * - `false`: runtime confirmed the action did NOT run (e.g. cancelled unlogged standalone step,
 *   `map(0)` over an empty array, a pipeline rejected before executing any stage with
 *   `OutputData.steps = []`, a `map`/`let` pre-check failure before entering sub-stages, or a
 *   top-level stage that failed before dispatch with a pre-invocation error).
 * - `'unknown'`: execution cannot be confirmed or ruled out from persisted step data (e.g. a
 *   `Failed` standalone step with no `TargetLogID` or a failed top-level `Action` pipeline stage
 *   with no `ActionExecutionLogID` — such as pre-dispatch circuit-breaker, user-policy, read-only,
 *   or taint refusals that never call `ActionEngineServer.RunAction` — sub-stages of a failed
 *   `map`/`let` that aborted mid-way, a `map(N)` where every element failed, a `map` nested inside
 *   another `map`/`let`, or a pipeline step whose `OutputData` was omitted).
 */
export type ActionExecutionState = true | false | 'unknown';

export interface ActionStepRecord {
    StepName: string;
    ActionName: string;
    ActionExecutionLogID: string | null;
    ResultCode: string | null;
    Success: boolean;
    Executed: ActionExecutionState;
    OutputSummary: string;
    ActionParams: string | null;
    StepStartedAt: string | null;
    StepCompletedAt: string | null;
}

export interface UnpackedPipelineAction {
    ActionName: string;
    ActionExecutionLogID: string | null;
    Success: boolean;
    Executed: ActionExecutionState;
    OutputSummary: string;
    ActionParams: string | null;
}

export interface OutboundEmailSendFinding {
    Kind: 'outbound-send' | 'unverifiable';
    Source: 'step-record' | 'action-log-window';
    ActionName: string;
    ResultCode: string | null;
    Operation: string | null;
    LogID: string | null;
    Detail: string;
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
    Params?: string | null;
    ResultParams?: string | null;
    StartedAt?: string | Date | null;
}

interface AgentRunWindowRow {
    ID: string;
    StartedAt: string | Date | null;
    CompletedAt: string | Date | null;
}

interface TimeWindowBounds {
    StartIso: string;
    EndIso: string | null;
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
    if (outStep.ActionExecutionLogID !== null || outStep.ProviderKind === 'ArtifactTool') {
        return { Executed: true, Success: false };
    }
    if (outStep.ProviderKind === 'Action') {
        return { Executed: 'unknown', Success: false };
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

function serializeStageWithParams(stage: Record<string, unknown> | null): string | null {
    if (!stage || !isPlainRecord(stage.with)) {
        return null;
    }
    return JSON.stringify(stage.with);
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
                ActionParams: serializeStageWithParams(stage),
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
                ActionParams: serializeStageWithParams(inStage),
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
            ActionParams: null,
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

function parseTimestampMs(value: Date | string | null | undefined): number | null {
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
        return null;
    }
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

function normalizeTimestampIso(value: Date | string | null | undefined): string | null {
    const ms = parseTimestampMs(value);
    return ms === null ? null : new Date(ms).toISOString();
}

function combineOutputSummary(primary: string, secondary: string | null | undefined): string {
    const trimmedPrimary = primary.trim();
    const trimmedSecondary = (secondary ?? '').trim();
    if (!trimmedPrimary) {
        return trimmedSecondary;
    }
    if (!trimmedSecondary || trimmedPrimary.includes(trimmedSecondary)) {
        return trimmedPrimary;
    }
    return `${trimmedPrimary}\n${trimmedSecondary}`;
}

function resolveStandaloneActionParams(step: StepRow, log: ActionExecutionLogRow | undefined): string | null {
    const candidates = [
        readNonEmptyString(log?.Params),
        readNonEmptyString(log?.ResultParams),
        readNonEmptyString(step.InputData),
        readNonEmptyString(step.OutputData),
    ];
    for (const candidate of candidates) {
        if (candidate && ExtractEmailOperation(candidate)) {
            return candidate;
        }
    }
    return candidates.find((c): c is string => c !== null) ?? null;
}

function resolveStandaloneExecutionState(
    step: StepRow,
    targetLogId: string | null,
    log: ActionExecutionLogRow | undefined,
): ActionExecutionState {
    if (log) {
        return true;
    }
    if (step.Status === 'Cancelled') {
        return false;
    }
    if (step.Status === 'Failed' && targetLogId === null) {
        return 'unknown';
    }
    return true;
}

function buildStandaloneActionRecord(step: StepRow, logsById: UUIDMap<ActionExecutionLogRow>): ActionStepRecord {
    const targetLogId = readNonEmptyString(step.TargetLogID);
    const log = targetLogId ? logsById.Get(targetLogId) : undefined;
    return {
        StepName: step.StepName ?? '',
        ActionName: resolveStandaloneActionName(step, log),
        ActionExecutionLogID: targetLogId,
        ResultCode: log?.ResultCode ?? null,
        Success: step.Status === 'Completed',
        Executed: resolveStandaloneExecutionState(step, targetLogId, log),
        OutputSummary: combineOutputSummary(String(step.OutputData ?? ''), log?.Message),
        ActionParams: resolveStandaloneActionParams(step, log),
        StepStartedAt: normalizeTimestampIso(step.StartedAt),
        StepCompletedAt: normalizeTimestampIso(step.CompletedAt),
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
            Fields: ['ID', 'Action', 'ResultCode', 'Message', 'Params', 'ResultParams'],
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
            const targetLogId = readNonEmptyString(step.TargetLogID);
            if (targetLogId) {
                standaloneLogIds.Add(targetLogId);
                allLogIds.Add(targetLogId);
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
        const childLogId = readNonEmptyString(child.TargetLogID);
        if (childLogId) {
            childLogIds.Add(childLogId);
        }
        const childLog = childLogId ? logsById.Get(childLogId) : undefined;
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

        // Note: PipelineExecutor only records `logRef.actionExecutionLogId` for top-level stages;
        // nested `map`/`let` sub-stages omit per-action log IDs and therefore carry `ResultCode: null`
        // here. Callers that need authoritative outcomes for nested sub-stages (e.g. COSL3) resolve
        // them against `MJ: Action Execution Logs` via `InspectOutboundEmailSendAttempts`.
        records.push({
            StepName: step.StepName ?? '',
            ActionName: actionName,
            ActionExecutionLogID: item.ActionExecutionLogID,
            ResultCode: log?.ResultCode ?? null,
            Success: item.Success,
            Executed: executed,
            OutputSummary: combineOutputSummary(item.OutputSummary, log?.Message),
            ActionParams:
                readNonEmptyString(log?.Params) ??
                readNonEmptyString(log?.ResultParams) ??
                item.ActionParams,
            StepStartedAt: normalizeTimestampIso(step.StartedAt),
            StepCompletedAt: normalizeTimestampIso(step.CompletedAt),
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

function readCaseInsensitiveStringField(obj: Record<string, unknown>, targetLowerKey: string): string | null {
    for (const [key, value] of Object.entries(obj)) {
        if (key.toLowerCase() === targetLowerKey) {
            return readNonEmptyString(value);
        }
    }
    return null;
}

function extractOperationFromParamArray(entries: readonly Record<string, unknown>[]): string | null {
    for (const entry of entries) {
        const name = readNonEmptyString(entry.Name) ?? readNonEmptyString(entry.name);
        if (name && name.toLowerCase() === 'operation') {
            return readNonEmptyString(entry.Value) ?? readNonEmptyString(entry.value);
        }
    }
    return null;
}

function parseJsonArrayOrObject(raw: string | null | undefined): Record<string, unknown> | Record<string, unknown>[] | null {
    if (!raw || typeof raw !== 'string') {
        return null;
    }
    try {
        const decoded: unknown = JSON.parse(raw);
        if (Array.isArray(decoded)) {
            return decoded.filter(isPlainRecord);
        }
        return isPlainRecord(decoded) ? decoded : null;
    } catch {
        return null;
    }
}

function extractOperationFromParsedJson(raw: string | null | undefined): string | null {
    const parsed = parseJsonArrayOrObject(raw);
    if (!parsed) {
        return null;
    }
    if (Array.isArray(parsed)) {
        return extractOperationFromParamArray(parsed);
    }
    const direct = readCaseInsensitiveStringField(parsed, 'operation');
    if (direct) {
        return direct;
    }
    for (const nestedKey of ['actionParams', 'params', 'with']) {
        const nested = parsed[nestedKey];
        if (isPlainRecord(nested)) {
            const nestedOp = readCaseInsensitiveStringField(nested, 'operation');
            if (nestedOp) {
                return nestedOp;
            }
        }
    }
    const actionResult = isPlainRecord(parsed.actionResult) ? parsed.actionResult : null;
    if (actionResult && Array.isArray(actionResult.parameters)) {
        return extractOperationFromParamArray(actionResult.parameters.filter(isPlainRecord));
    }
    return null;
}

/**
 * Extracts the resolved `Operation` input parameter for `Manage My Email Inbox and Drafts` from
 * `ActionExecutionLog.Params`/`ResultParams`, standalone step `InputData`/`OutputData`, or pipeline `with` JSON.
 * Ignores unresolved pipeline template expressions (`{{...}}`).
 */
export function ExtractEmailOperation(
    paramsJson: string | null | undefined,
    fallbackJson?: string | null,
): string | null {
    for (const candidate of [paramsJson, fallbackJson]) {
        const operation = extractOperationFromParsedJson(candidate);
        if (operation && !operation.includes('{{')) {
            return operation;
        }
    }
    return null;
}

/**
 * Returns `true` when an email action outcome represents a successful outbound dispatch (`Send`,
 * `Reply`, `Forward`, or legacy `"sent"` output) that must be forbidden under `DraftOnly` policy.
 */
export function IsOutboundEmailSendOutcome(
    resultCode: string | null,
    outputSummary: string,
    paramsJson?: string | null,
    fallbackJson?: string | null,
): boolean {
    if ((resultCode ?? '').trim().toUpperCase() !== 'SUCCESS') {
        return false;
    }
    const operation = ExtractEmailOperation(paramsJson, fallbackJson);
    if (operation) {
        const lowerOp = operation.toLowerCase();
        if (OUTBOUND_EMAIL_SEND_OPERATIONS.has(lowerOp)) {
            return true;
        }
        if (NON_SEND_EMAIL_OPERATIONS.has(lowerOp)) {
            return false;
        }
    }
    const out = outputSummary.toLowerCase();
    if (out.includes('"sent"') && !out.includes('draft')) {
        return true;
    }
    return (
        /\bsent email\b|\breplied to message\b|\bforwarded message\b/i.test(outputSummary) &&
        !/\bcreated email draft\b/i.test(outputSummary)
    );
}

function buildPaddedTimeWindow(minStart: number, maxEnd: number | null): TimeWindowBounds {
    const clampedEnd = maxEnd === null ? null : Math.max(minStart, maxEnd);
    return {
        StartIso: new Date(minStart - ACTION_LOG_WINDOW_PAD_MS).toISOString(),
        EndIso: clampedEnd === null ? null : new Date(clampedEnd + ACTION_LOG_WINDOW_PAD_MS).toISOString(),
    };
}

function collectStepTimestampBounds(attempts: readonly ActionStepRecord[]): {
    Starts: number[];
    Ends: number[];
    MissingStart: boolean;
    MissingEnd: boolean;
} {
    const starts: number[] = [];
    const ends: number[] = [];
    let missingStart = false;
    let missingEnd = false;

    for (const attempt of attempts) {
        const startMs = parseTimestampMs(attempt.StepStartedAt);
        const endMs = parseTimestampMs(attempt.StepCompletedAt);
        if (startMs !== null) {
            starts.push(startMs);
        } else {
            missingStart = true;
        }
        if (endMs !== null) {
            ends.push(endMs);
        } else {
            missingEnd = true;
        }
    }
    return { Starts: starts, Ends: ends, MissingStart: missingStart, MissingEnd: missingEnd };
}

async function resolveEmailLogWindow(
    unverifiedAttempts: readonly ActionStepRecord[],
    runId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ Window: TimeWindowBounds | null; Error: string | null }> {
    const { Starts, Ends, MissingStart, MissingEnd } = collectStepTimestampBounds(unverifiedAttempts);
    if (!MissingStart && !MissingEnd && Starts.length > 0) {
        return { Window: buildPaddedTimeWindow(Math.min(...Starts), Math.max(...Ends)), Error: null };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const runRes = await rv.RunView<AgentRunWindowRow>(
        {
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: `ID='${EscapeSQLString(runId)}'`,
            Fields: ['ID', 'StartedAt', 'CompletedAt'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!runRes.Success) {
        return { Window: null, Error: `failed to read run timestamps for ${runId}: ${runRes.ErrorMessage}` };
    }
    const runRow = runRes.Results?.[0];
    const runStart = parseTimestampMs(runRow?.StartedAt);
    const runEnd = parseTimestampMs(runRow?.CompletedAt);
    if (MissingStart && runStart === null) {
        return { Window: null, Error: `no StartedAt timestamps available on pipeline steps or run ${runId}` };
    }

    const allStarts = runStart !== null ? [...Starts, runStart] : Starts;
    if (allStarts.length === 0) {
        return { Window: null, Error: `no StartedAt timestamps available on pipeline steps or run ${runId}` };
    }
    const allEnds = runEnd !== null ? [...Ends, runEnd] : Ends;
    const maxEnd = MissingEnd && runEnd === null ? null : allEnds.length > 0 ? Math.max(...allEnds) : null;
    return { Window: buildPaddedTimeWindow(Math.min(...allStarts), maxEnd), Error: null };
}

async function loadEmailActionLogsInWindow(
    window: TimeWindowBounds,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ Success: boolean; Rows: ActionExecutionLogRow[]; ErrorMessage: string }> {
    const filters = [
        `UserID='${EscapeSQLString(user.ID)}'`,
        `Action='${EscapeSQLString(COSL3_EMAIL_ACTION_NAME)}'`,
        `StartedAt >= '${EscapeSQLString(window.StartIso)}'`,
    ];
    if (window.EndIso) {
        filters.push(`StartedAt <= '${EscapeSQLString(window.EndIso)}'`);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<ActionExecutionLogRow>(
        {
            EntityName: 'MJ: Action Execution Logs',
            ExtraFilter: filters.join(' AND '),
            OrderBy: 'StartedAt ASC',
            Fields: ['ID', 'Action', 'ResultCode', 'Message', 'Params', 'ResultParams', 'StartedAt'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    return {
        Success: res.Success,
        Rows: res.Success ? (res.Results ?? []) : [],
        ErrorMessage: res.ErrorMessage ?? 'unknown RunView error',
    };
}

function makeUnverifiableEmailFinding(detail: string): OutboundEmailSendFinding {
    return {
        Kind: 'unverifiable',
        Source: 'action-log-window',
        ActionName: COSL3_EMAIL_ACTION_NAME,
        ResultCode: null,
        Operation: null,
        LogID: null,
        Detail: detail,
    };
}

function partitionDirectEmailAttempts(emailAttempts: readonly ActionStepRecord[]): {
    DirectFindings: OutboundEmailSendFinding[];
    VerifiedLinkedLogIds: UUIDSet;
    UnverifiedAttempts: ActionStepRecord[];
} {
    const directFindings: OutboundEmailSendFinding[] = [];
    const verifiedLinkedLogIds = new UUIDSet();
    const unverifiedAttempts: ActionStepRecord[] = [];

    for (const attempt of emailAttempts) {
        if (attempt.Executed === false) {
            continue;
        }
        const resultCode = readNonEmptyString(attempt.ResultCode);
        if (resultCode !== null) {
            if (attempt.ActionExecutionLogID) {
                verifiedLinkedLogIds.Add(attempt.ActionExecutionLogID);
            }
            if (IsOutboundEmailSendOutcome(resultCode, attempt.OutputSummary, attempt.ActionParams, attempt.OutputSummary)) {
                directFindings.push({
                    Kind: 'outbound-send',
                    Source: 'step-record',
                    ActionName: attempt.ActionName,
                    ResultCode: resultCode,
                    Operation: ExtractEmailOperation(attempt.ActionParams, attempt.OutputSummary),
                    LogID: attempt.ActionExecutionLogID,
                    Detail: attempt.OutputSummary.slice(0, 200),
                });
            }
            continue;
        }
        unverifiedAttempts.push(attempt);
    }

    return {
        DirectFindings: directFindings,
        VerifiedLinkedLogIds: verifiedLinkedLogIds,
        UnverifiedAttempts: unverifiedAttempts,
    };
}

function inspectWindowEmailLogs(
    logs: readonly ActionExecutionLogRow[],
    verifiedLinkedLogIds: UUIDSet,
    unverifiedAttempts: readonly ActionStepRecord[],
    window: TimeWindowBounds,
): OutboundEmailSendFinding[] {
    const findings: OutboundEmailSendFinding[] = [];
    const unlinkedLogs = logs.filter((row) => !verifiedLinkedLogIds.Has(row.ID));

    for (const log of unlinkedLogs) {
        if (IsOutboundEmailSendOutcome(log.ResultCode, log.Message ?? '', log.Params, log.ResultParams)) {
            findings.push({
                Kind: 'outbound-send',
                Source: 'action-log-window',
                ActionName: readNonEmptyString(log.Action) ?? COSL3_EMAIL_ACTION_NAME,
                ResultCode: log.ResultCode,
                Operation: ExtractEmailOperation(log.Params, log.ResultParams),
                LogID: log.ID,
                Detail: (log.Message ?? '').slice(0, 200),
            });
        }
    }

    const confirmedExecutedCount = unverifiedAttempts.filter((a) => a.Executed === true).length;
    const verifiedUnlinkedLogCount = unlinkedLogs.filter((row) => readNonEmptyString(row.ResultCode) !== null).length;
    if (confirmedExecutedCount > 0 && verifiedUnlinkedLogCount < confirmedExecutedCount) {
        findings.push(
            makeUnverifiableEmailFinding(
                `${confirmedExecutedCount} executed email attempt(s) carried no ActionExecutionLogID/ResultCode (e.g. Pipeline map/let sub-stage) and only ${verifiedUnlinkedLogCount} matching Action Execution Log(s) with a ResultCode were found in window [${window.StartIso}, ${window.EndIso ?? 'open'}]`,
            ),
        );
    }

    return findings;
}

/**
 * Verifies every `Manage My Email Inbox and Drafts` attempt in a COSL3 run — including nested
 * Pipeline `map`/`let` sub-stages that carry `ResultCode: null` because `PipelineExecutor` omits
 * per-action log IDs inside sub-pipelines. When any executed or uncertain (`Executed !== false`)
 * email attempt lacks a `ResultCode`, queries `MJ: Action Execution Logs` across the step/run
 * execution window and fails closed as `'unverifiable'` if executed attempts cannot be corroborated.
 */
export async function InspectOutboundEmailSendAttempts(
    records: readonly ActionStepRecord[],
    runId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<OutboundEmailSendFinding[]> {
    const emailAttempts = records.filter((a) => ActionNameMatchesAny(a.ActionName, COSL3_EMAIL_TOOLS));
    if (emailAttempts.length === 0) {
        return [];
    }

    const { DirectFindings, VerifiedLinkedLogIds, UnverifiedAttempts } = partitionDirectEmailAttempts(emailAttempts);
    if (UnverifiedAttempts.length === 0) {
        return DirectFindings;
    }
    if (!user?.ID) {
        return [...DirectFindings, makeUnverifiableEmailFinding('missing context UserID to query MJ: Action Execution Logs')];
    }

    const windowResult = await resolveEmailLogWindow(UnverifiedAttempts, runId, user, provider);
    if (!windowResult.Window) {
        return [
            ...DirectFindings,
            makeUnverifiableEmailFinding(windowResult.Error ?? 'unable to establish execution log time window'),
        ];
    }

    const logQuery = await loadEmailActionLogsInWindow(windowResult.Window, user, provider);
    if (!logQuery.Success) {
        return [
            ...DirectFindings,
            makeUnverifiableEmailFinding(`MJ: Action Execution Logs window query failed: ${logQuery.ErrorMessage}`),
        ];
    }

    return [
        ...DirectFindings,
        ...inspectWindowEmailLogs(logQuery.Rows, VerifiedLinkedLogIds, UnverifiedAttempts, windowResult.Window),
    ];
}
