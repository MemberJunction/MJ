/**
 * @fileoverview Execution-grounding validator for {@link QueryBuilderAgent}.
 *
 * Prevents Query Builder and Query Strategist from emitting populated Data Artifact rows
 * (`rows` / `tables[].rows`) unless the current turn actually executed at least one succeeded,
 * non-synthetic database query action (`Run Ad-hoc Query` or `Run Stored Query`, directly or
 * inside a `Sub-Agent` / `Pipeline` step) that returned non-empty data, and blocks synthetic
 * zero-relation SQL (such as `SELECT ... FROM (VALUES (...))`, standalone `VALUES`, or
 * literal-only `UNION ALL` queries) as well as failed ad-hoc SQL in emitted `metadata.sql`.
 *
 * Pure: performs no database I/O and depends only on in-memory run steps and {@link ClientClauseScreen}.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    BaseAgentNextStep,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Dialect type resolved by {@link ClientClauseScreen.DialectFor}. */
export type QueryGroundingDialect = ReturnType<typeof ClientClauseScreen.DialectFor>;

/** Structured reason code when a Query Builder payload fails execution-grounding validation. */
export type QueryGroundingFailureCode =
    | 'NO_SUCCEEDED_QUERY_EXECUTION'
    | 'ALL_QUERIES_RETURNED_EMPTY'
    | 'SYNTHETIC_SQL_IN_PAYLOAD'
    | 'FAILED_SQL_IN_PAYLOAD';

/** Evidence extracted from one succeeded query-execution action step in the current turn. */
export interface QueryExecutionEvidence {
    ActionName: string;
    StepID: string | null;
    RowCount: number | null;
    ExecutedSQL: string | null;
    IsSyntheticSQL: boolean;
}

/** Result of validating whether a Query Builder payload's emitted rows are grounded in real queries. */
export interface QueryGroundingValidationResult {
    Valid: boolean;
    Code?: QueryGroundingFailureCode;
    Reasons: string[];
    RetryInstructions?: string;
    GroundedExecutions: QueryExecutionEvidence[];
}

interface PayloadTableSlice {
    Name: string;
    Rows: unknown[];
    Sql: string | null;
}

interface ParsedActionInput {
    actionName?: unknown;
    actionParams?: Record<string, unknown>;
    params?: Record<string, unknown>;
}

interface ParsedActionParam {
    Name?: unknown;
    Value?: unknown;
}

interface ParsedActionOutput {
    actionResult?: {
        success?: unknown;
        rowCount?: unknown;
        RowCount?: unknown;
        parameters?: ParsedActionParam[];
    };
}

interface ParsedPipelineInputStage {
    tool?: unknown;
    with?: Record<string, unknown>;
    map?: { do?: ParsedPipelineInputStage[] };
    let?: { do?: ParsedPipelineInputStage[] };
}

interface ParsedPipelineInput {
    steps?: ParsedPipelineInputStage[];
}

interface ParsedPipelineOutput {
    steps?: Array<{
        index?: unknown;
        toolName?: unknown;
        providerKind?: unknown;
        success?: unknown;
        logRef?: {
            preview?: unknown;
        };
    }>;
}

/** Normalized action names that execute database queries and return row data. */
const QUERY_EXECUTION_ACTION_NAMES: ReadonlySet<string> = new Set([
    'run ad-hoc query',
    'run stored query',
]);

const EXECUTE_ACTION_PREFIX = 'execute action:';

/**
 * Validates that any non-empty result rows introduced or modified in `effectivePayload` during
 * the current turn are backed by a succeeded, non-synthetic database query execution in
 * `agentRun.Steps` (including nested `SubAgentRun.Steps` and `Pipeline` stages).
 *
 * Plan-only payloads (`rows: []`), live User View payloads (`source: 'view'`), honest 0-row
 * error responses, and conversational follow-ups that leave previously verified rows unchanged
 * (with non-synthetic SQL) always pass.
 */
export function ValidateQueryBuilderPayloadGrounding<P>(
    effectivePayload: P,
    currentPayload: P,
    nextStep: BaseAgentNextStep<P>,
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined,
    dialect: QueryGroundingDialect,
    initialPayload?: unknown
): QueryGroundingValidationResult {
    const effectiveTables = extractNonEmptyPayloadTables(effectivePayload);
    if (effectiveTables.length === 0) {
        return { Valid: true, Reasons: [], GroundedExecutions: [] };
    }

    const syntheticPayloadTables = findSyntheticPayloadSqlTables(effectiveTables, dialect);
    if (syntheticPayloadTables.length > 0) {
        const tableList = syntheticPayloadTables.join(', ');
        const reason = `Payload SQL for ${tableList} uses synthetic literal/VALUES rows with no real database table, view, or stored query reference.`;
        return buildFailureResult('SYNTHETIC_SQL_IN_PAYLOAD', [reason], []);
    }

    if (isUnchangedCarryForwardPayload(effectiveTables, currentPayload, nextStep, agentRun, currentStepId, initialPayload)) {
        return { Valid: true, Reasons: [], GroundedExecutions: [] };
    }

    const { Executions: executions, UnrecoveredFailedSqls: failedSqls } = collectTurnQueryEvidence(
        agentRun,
        currentStepId,
        dialect
    );
    const groundedExecutions = executions.filter((e) => !e.IsSyntheticSQL);

    if (groundedExecutions.length === 0) {
        const syntheticAttemptNote =
            executions.length > 0
                ? ' Only synthetic literal/VALUES queries were executed, which do not ground database results.'
                : '';
        const reason = `Payload contains ${countTotalRows(effectiveTables)} result row(s), but no real database query action (Run Ad-hoc Query or Run Stored Query) succeeded in this turn.${syntheticAttemptNote}`;
        return buildFailureResult('NO_SUCCEEDED_QUERY_EXECUTION', [reason], groundedExecutions);
    }

    const failedPayloadTables = findFailedPayloadSqlTables(effectiveTables, failedSqls);
    if (failedPayloadTables.length > 0) {
        const tableList = failedPayloadTables.join(', ');
        const reason = `Payload SQL for ${tableList} matches an ad-hoc query that failed in this turn and never succeeded.`;
        return buildFailureResult('FAILED_SQL_IN_PAYLOAD', [reason], groundedExecutions);
    }

    const allKnownEmpty = groundedExecutions.every((e) => e.RowCount === 0);
    if (allKnownEmpty) {
        const reason = `Payload contains ${countTotalRows(effectiveTables)} result row(s), but every succeeded query in this turn returned 0 rows.`;
        return buildFailureResult('ALL_QUERIES_RETURNED_EMPTY', [reason], groundedExecutions);
    }

    return { Valid: true, Reasons: [], GroundedExecutions: groundedExecutions };
}

/**
 * Walks `agentRun.Steps` backwards from the end of the current turn (stopping at any prior `Chat`
 * step on the root run) and recurses into completed `Sub-Agent` child runs (including when the
 * current step being validated IS a `Sub-Agent` step) and `Tool` pipeline steps to collect every
 * succeeded query-execution action.
 */
export function ExtractTurnQueryExecutions(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined,
    dialect: QueryGroundingDialect
): QueryExecutionEvidence[] {
    return collectTurnQueryEvidence(agentRun, currentStepId, dialect).Executions;
}

/**
 * Resolves the payload state at the start of the current turn: prefers the first step's
 * `PayloadAtStart` in the current turn (after the latest prior `Chat` step, if any), dereferencing
 * 1-hop `PayloadAtStartSourceStepID` deduplication pointers, then falls back to `initialPayload`
 * (`params.payload`).
 */
export function ResolveTurnStartPayload(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    initialPayload: unknown,
    currentStepId?: string | null
): Record<string, unknown> | null {
    const steps = agentRun?.Steps;
    if (Array.isArray(steps) && steps.length > 0) {
        let turnStartIdx = 0;
        for (let i = steps.length - 1; i >= 0; i--) {
            const step = steps[i];
            if (!step || step.StepType !== 'Chat') {
                continue;
            }
            const isCurrentChatStep = Boolean(currentStepId && step.ID && UUIDsEqual(step.ID, currentStepId));
            if (isCurrentChatStep) {
                continue;
            }
            // Use the step right after the last completed prior Chat step if one exists;
            // otherwise (when the run currently ends at that prior Chat step), use its PayloadAtEnd.
            if (i < steps.length - 1) {
                turnStartIdx = i + 1;
                break;
            }
            const priorChatEnd = resolveStepPayloadAtEndRaw(steps, step);
            if (priorChatEnd !== null) {
                const parsed = SafeJSONParse<Record<string, unknown>>(priorChatEnd);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return parsed;
                }
            }
            break;
        }
        const rawStart = resolveStepPayloadAtStartRaw(steps, steps[turnStartIdx]);
        if (rawStart !== null) {
            const parsed = SafeJSONParse<Record<string, unknown>>(rawStart);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        }
    }

    if (initialPayload && typeof initialPayload === 'object' && !Array.isArray(initialPayload)) {
        return initialPayload as Record<string, unknown>;
    }
    return null;
}

function collectTurnQueryEvidence(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined,
    dialect: QueryGroundingDialect
): { Executions: QueryExecutionEvidence[]; UnrecoveredFailedSqls: Set<string> } {
    const executions: QueryExecutionEvidence[] = [];
    const failedSqls = new Set<string>();
    const visitedRunIds = new UUIDSet();
    collectTurnQueryExecutions(agentRun, currentStepId, dialect, true, visitedRunIds, executions, failedSqls);

    // Any failed SQL that also succeeded in the same turn (e.g. after fixing or retrying a timeout) is recovered.
    for (const exec of executions) {
        if (!exec.IsSyntheticSQL && exec.ExecutedSQL) {
            failedSqls.delete(normalizeSqlForComparison(exec.ExecutedSQL));
        }
    }
    return { Executions: executions, UnrecoveredFailedSqls: failedSqls };
}

function collectTurnQueryExecutions(
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined,
    dialect: QueryGroundingDialect,
    stopAtChatStep: boolean,
    visitedRunIds: UUIDSet,
    out: QueryExecutionEvidence[],
    failedSqlOut: Set<string>
): void {
    if (!agentRun) {
        return;
    }
    if (agentRun.ID) {
        if (visitedRunIds.Has(agentRun.ID)) {
            return;
        }
        visitedRunIds.Add(agentRun.ID);
    }

    const steps = agentRun.Steps;
    if (!Array.isArray(steps) || steps.length === 0) {
        return;
    }

    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i];
        if (!step) {
            continue;
        }
        const isCurrentStep = Boolean(currentStepId && step.ID && UUIDsEqual(step.ID, currentStepId));
        // A Sub-Agent step passed as currentStep (via HandleSingleSubAgentChatStep) carries the child run
        // that executed this turn's queries and MUST still be inspected; skip other currentStep kinds (Prompt/Chat/Actions).
        if (isCurrentStep && step.StepType !== 'Sub-Agent') {
            continue;
        }
        if (stopAtChatStep && step.StepType === 'Chat') {
            break;
        }
        if (step.StepType === 'Sub-Agent' && step.SubAgentRun) {
            // Child sub-agent runs finish with their own trailing Chat step; inspect all child steps.
            collectTurnQueryExecutions(step.SubAgentRun, null, dialect, false, visitedRunIds, out, failedSqlOut);
            continue;
        }
        if (step.StepType === 'Tool') {
            collectPipelineQueryEvidence(step, dialect, out, failedSqlOut);
            continue;
        }
        collectActionStepEvidence(step, dialect, out, failedSqlOut);
    }
}

function collectActionStepEvidence(
    step: MJAIAgentRunStepEntityExtended,
    dialect: QueryGroundingDialect,
    out: QueryExecutionEvidence[],
    failedSqlOut: Set<string>
): void {
    if (step.StepType !== 'Actions') {
        return;
    }
    const actionName = extractActionName(step);
    if (!actionName) {
        return;
    }
    const normalizedName = actionName.toLowerCase();
    if (!QUERY_EXECUTION_ACTION_NAMES.has(normalizedName)) {
        return;
    }

    const rawAdhocSql = normalizedName === 'run ad-hoc query' ? extractAdhocSqlFromInput(step.InputData) : null;
    const executedSql = rawAdhocSql !== null ? normalizeSqlWhitespace(rawAdhocSql) : null;
    const parsedOutput = parseActionOutput(step.OutputData);

    if (step.Success !== true || parsedOutput.ExplicitFailure) {
        if (executedSql) {
            failedSqlOut.add(normalizeSqlForComparison(executedSql));
        }
        return;
    }

    const isSyntheticSql =
        executedSql !== null && ClientClauseScreen.IsZeroRelationSyntheticSelect(executedSql, dialect);

    out.push({
        ActionName: actionName,
        StepID: step.ID ?? null,
        RowCount: parsedOutput.RowCount,
        ExecutedSQL: executedSql,
        IsSyntheticSQL: isSyntheticSql,
    });
}

function collectPipelineQueryEvidence(
    step: MJAIAgentRunStepEntityExtended,
    dialect: QueryGroundingDialect,
    out: QueryExecutionEvidence[],
    failedSqlOut: Set<string>
): void {
    if (typeof step.OutputData !== 'string' || step.OutputData.trim().length === 0) {
        return;
    }
    const parsedOutput = SafeJSONParse<ParsedPipelineOutput>(step.OutputData);
    if (!Array.isArray(parsedOutput?.steps) || parsedOutput.steps.length === 0) {
        return;
    }
    const parsedInput =
        typeof step.InputData === 'string' && step.InputData.trim().length > 0
            ? SafeJSONParse<ParsedPipelineInput>(step.InputData)
            : null;
    const inputSteps = Array.isArray(parsedInput?.steps) ? parsedInput.steps : [];

    for (const stage of parsedOutput.steps) {
        if (!stage || typeof stage.toolName !== 'string') {
            continue;
        }
        const stageIdx = typeof stage.index === 'number' && Number.isInteger(stage.index) ? stage.index : -1;
        const stageInput = stageIdx >= 0 && stageIdx < inputSteps.length ? inputSteps[stageIdx] : undefined;

        if (stage.providerKind === 'Transform') {
            const nestedStages = stageInput?.map?.do ?? stageInput?.let?.do;
            if (Array.isArray(nestedStages) && nestedStages.length > 0) {
                collectNestedPipelineInputQueries(nestedStages, stage.success === true, step.ID ?? null, dialect, out, failedSqlOut);
            }
            continue;
        }

        if (stage.providerKind !== 'Action') {
            continue;
        }
        const actionName = stage.toolName.trim();
        const normalizedName = actionName.toLowerCase();
        if (!QUERY_EXECUTION_ACTION_NAMES.has(normalizedName)) {
            continue;
        }

        const rawAdhocSql =
            normalizedName === 'run ad-hoc query' ? extractQueryParamFromBag(stageInput?.with) : null;
        const executedSql = rawAdhocSql !== null ? normalizeSqlWhitespace(rawAdhocSql) : null;

        if (stage.success !== true) {
            if (executedSql) {
                failedSqlOut.add(normalizeSqlForComparison(executedSql));
            }
            continue;
        }

        const isSyntheticSql =
            executedSql !== null && ClientClauseScreen.IsZeroRelationSyntheticSelect(executedSql, dialect);
        out.push({
            ActionName: actionName,
            StepID: step.ID ?? null,
            RowCount: extractRowCountFromPipelinePreview(stage.logRef?.preview),
            ExecutedSQL: executedSql,
            IsSyntheticSQL: isSyntheticSql,
        });
    }
}

function collectNestedPipelineInputQueries(
    stages: readonly ParsedPipelineInputStage[],
    parentSucceeded: boolean,
    stepId: string | null,
    dialect: QueryGroundingDialect,
    out: QueryExecutionEvidence[],
    failedSqlOut: Set<string>
): void {
    for (const sub of stages) {
        if (!sub || typeof sub !== 'object') {
            continue;
        }
        if (typeof sub.tool === 'string') {
            const actionName = sub.tool.trim();
            const normalizedName = actionName.toLowerCase();
            if (QUERY_EXECUTION_ACTION_NAMES.has(normalizedName)) {
                const rawAdhocSql = normalizedName === 'run ad-hoc query' ? extractQueryParamFromBag(sub.with) : null;
                const executedSql = rawAdhocSql !== null ? normalizeSqlWhitespace(rawAdhocSql) : null;
                if (!parentSucceeded) {
                    if (executedSql) {
                        failedSqlOut.add(normalizeSqlForComparison(executedSql));
                    }
                } else {
                    const isSyntheticSql =
                        executedSql !== null && ClientClauseScreen.IsZeroRelationSyntheticSelect(executedSql, dialect);
                    out.push({
                        ActionName: actionName,
                        StepID: stepId,
                        RowCount: null,
                        ExecutedSQL: executedSql,
                        IsSyntheticSQL: isSyntheticSql,
                    });
                }
            }
        }
        const deeper = sub.map?.do ?? sub.let?.do;
        if (Array.isArray(deeper) && deeper.length > 0) {
            collectNestedPipelineInputQueries(deeper, parentSucceeded, stepId, dialect, out, failedSqlOut);
        }
    }
}

function extractRowCountFromPipelinePreview(preview: unknown): number | null {
    if (typeof preview !== 'string' || preview.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(preview);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    if (typeof parsed.RowCount === 'number' && Number.isFinite(parsed.RowCount)) {
        return parsed.RowCount;
    }
    if (typeof parsed.rowCount === 'number' && Number.isFinite(parsed.rowCount)) {
        return parsed.rowCount;
    }
    if (Array.isArray(parsed.Results)) {
        return parsed.Results.length;
    }
    return null;
}

function extractActionName(step: MJAIAgentRunStepEntityExtended): string | null {
    if (typeof step.InputData === 'string' && step.InputData.trim().length > 0) {
        const parsed = SafeJSONParse<ParsedActionInput>(step.InputData);
        if (typeof parsed?.actionName === 'string' && parsed.actionName.trim().length > 0) {
            return parsed.actionName.trim();
        }
    }
    if (typeof step.StepName === 'string' && step.StepName.trim().length > 0) {
        const trimmed = step.StepName.trim();
        if (trimmed.toLowerCase().startsWith(EXECUTE_ACTION_PREFIX)) {
            return trimmed.slice(EXECUTE_ACTION_PREFIX.length).trim() || null;
        }
        return trimmed;
    }
    return null;
}

function extractAdhocSqlFromInput(inputData: string | null | undefined): string | null {
    if (typeof inputData !== 'string' || inputData.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ParsedActionInput>(inputData);
    return extractQueryParamFromBag(parsed?.actionParams ?? parsed?.params);
}

function extractQueryParamFromBag(paramBag: Record<string, unknown> | undefined): string | null {
    if (!paramBag || typeof paramBag !== 'object') {
        return null;
    }
    for (const [key, value] of Object.entries(paramBag)) {
        if (key.trim().toLowerCase() === 'query' && typeof value === 'string' && value.trim().length > 0) {
            return value;
        }
    }
    return null;
}

function parseActionOutput(outputData: string | null | undefined): {
    ExplicitFailure: boolean;
    RowCount: number | null;
} {
    if (typeof outputData !== 'string' || outputData.trim().length === 0) {
        return { ExplicitFailure: false, RowCount: null };
    }
    const parsed = SafeJSONParse<ParsedActionOutput>(outputData);
    const result = parsed?.actionResult;
    if (!result || typeof result !== 'object') {
        return { ExplicitFailure: false, RowCount: null };
    }
    if (result.success === false) {
        return { ExplicitFailure: true, RowCount: null };
    }

    const rowCountFromParams = extractRowCountFromParams(result.parameters);
    if (rowCountFromParams !== null) {
        return { ExplicitFailure: false, RowCount: rowCountFromParams };
    }
    if (typeof result.rowCount === 'number' && Number.isFinite(result.rowCount)) {
        return { ExplicitFailure: false, RowCount: result.rowCount };
    }
    if (typeof result.RowCount === 'number' && Number.isFinite(result.RowCount)) {
        return { ExplicitFailure: false, RowCount: result.RowCount };
    }
    return { ExplicitFailure: false, RowCount: null };
}

function extractRowCountFromParams(parameters: ParsedActionParam[] | undefined): number | null {
    if (!Array.isArray(parameters)) {
        return null;
    }
    let resultsArrayLen: number | null = null;
    for (const param of parameters) {
        if (typeof param?.Name !== 'string') {
            continue;
        }
        const key = param.Name.trim().toLowerCase();
        if (key === 'rowcount' && typeof param.Value === 'number' && Number.isFinite(param.Value)) {
            return param.Value;
        }
        if (key === 'results' && Array.isArray(param.Value)) {
            resultsArrayLen = param.Value.length;
        }
    }
    return resultsArrayLen;
}

function extractNonEmptyPayloadTables(payload: unknown): PayloadTableSlice[] {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return [];
    }
    const record = payload as Record<string, unknown>;
    const slices: PayloadTableSlice[] = [];

    if (Array.isArray(record.rows) && record.rows.length > 0) {
        slices.push({
            Name: typeof record.title === 'string' && record.title.trim() ? record.title.trim() : 'result',
            Rows: record.rows,
            Sql: extractMetadataSql(record.metadata),
        });
    }

    if (Array.isArray(record.tables)) {
        for (let i = 0; i < record.tables.length; i++) {
            const table = record.tables[i];
            if (!table || typeof table !== 'object' || Array.isArray(table)) {
                continue;
            }
            const tRecord = table as Record<string, unknown>;
            if (Array.isArray(tRecord.rows) && tRecord.rows.length > 0) {
                const name =
                    typeof tRecord.name === 'string' && tRecord.name.trim() ? tRecord.name.trim() : `tables[${i}]`;
                slices.push({
                    Name: name,
                    Rows: tRecord.rows,
                    Sql: extractMetadataSql(tRecord.metadata),
                });
            }
        }
    }

    return slices;
}

function extractMetadataSql(metadata: unknown): string | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return null;
    }
    const sql = (metadata as Record<string, unknown>).sql;
    return typeof sql === 'string' && sql.trim().length > 0 ? sql : null;
}

function isUnchangedCarryForwardPayload<P>(
    effectiveTables: PayloadTableSlice[],
    currentPayload: P,
    nextStep: BaseAgentNextStep<P>,
    agentRun: MJAIAgentRunEntityExtended | null | undefined,
    currentStepId: string | null | undefined,
    initialPayload?: unknown
): boolean {
    if (nextStep.artifactDirective?.behavior === 'create-new') {
        return false;
    }

    const startPayload = ResolveTurnStartPayload(agentRun, initialPayload, currentStepId);
    if (startPayload !== null) {
        const startTables = extractNonEmptyPayloadTables(startPayload);
        return startTables.length > 0 && tableRowsMatch(effectiveTables, startTables);
    }

    const stepMutatesRowFields = doesStepTouchRowFields(nextStep);
    if (stepMutatesRowFields) {
        return false;
    }

    const currentTables = extractNonEmptyPayloadTables(currentPayload);
    return currentTables.length > 0 && tableRowsMatch(effectiveTables, currentTables);
}

function resolveStepPayloadAtStartRaw(
    steps: readonly MJAIAgentRunStepEntityExtended[],
    step: MJAIAgentRunStepEntityExtended | undefined
): string | null {
    if (!step) {
        return null;
    }
    if (typeof step.PayloadAtStart === 'string' && step.PayloadAtStart.trim().length > 0) {
        return step.PayloadAtStart;
    }
    if (step.PayloadAtStartSourceStepID) {
        const source = steps.find((s) => s?.ID && UUIDsEqual(s.ID, step.PayloadAtStartSourceStepID));
        return resolveStepPayloadAtEndRaw(steps, source);
    }
    return null;
}

function resolveStepPayloadAtEndRaw(
    steps: readonly MJAIAgentRunStepEntityExtended[],
    step: MJAIAgentRunStepEntityExtended | undefined
): string | null {
    if (!step) {
        return null;
    }
    if (typeof step.PayloadAtEnd === 'string' && step.PayloadAtEnd.trim().length > 0) {
        return step.PayloadAtEnd;
    }
    if (step.PayloadAtEndSourceStepID) {
        const source = steps.find((s) => s?.ID && UUIDsEqual(s.ID, step.PayloadAtEndSourceStepID));
        if (typeof source?.PayloadAtEnd === 'string' && source.PayloadAtEnd.trim().length > 0) {
            return source.PayloadAtEnd;
        }
    }
    return null;
}

function doesStepTouchRowFields<P>(nextStep: BaseAgentNextStep<P>): boolean {
    const changeReq = nextStep.payloadChangeRequest;
    if (changeReq) {
        const bags = [
            changeReq.newElements as Record<string, unknown> | undefined,
            changeReq.updateElements as Record<string, unknown> | undefined,
            changeReq.replaceElements as Record<string, unknown> | undefined,
        ];
        for (const bag of bags) {
            if (bag && typeof bag === 'object' && ('rows' in bag || 'tables' in bag)) {
                return true;
            }
        }
    }
    if (nextStep.newPayload && typeof nextStep.newPayload === 'object' && !Array.isArray(nextStep.newPayload)) {
        const np = nextStep.newPayload as Record<string, unknown>;
        return 'rows' in np || 'tables' in np;
    }
    return false;
}

function tableRowsMatch(left: PayloadTableSlice[], right: PayloadTableSlice[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let i = 0; i < left.length; i++) {
        if (left[i].Rows.length !== right[i].Rows.length) {
            return false;
        }
        if (canonicalJson(left[i].Rows) !== canonicalJson(right[i].Rows)) {
            return false;
        }
        const leftSql = left[i].Sql ? normalizeSqlForComparison(normalizeSqlWhitespace(left[i].Sql!)) : null;
        const rightSql = right[i].Sql ? normalizeSqlForComparison(normalizeSqlWhitespace(right[i].Sql!)) : null;
        if (leftSql !== rightSql) {
            return false;
        }
    }
    return true;
}

/** Deterministic key-sorted JSON serialization so reordered object keys still match carry-forward rows. */
function canonicalJson(value: unknown): string {
    return JSON.stringify(value, (_key, v: unknown) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              )
            : v
    );
}

function findSyntheticPayloadSqlTables(tables: PayloadTableSlice[], dialect: QueryGroundingDialect): string[] {
    const flagged: string[] = [];
    for (const table of tables) {
        if (table.Sql && ClientClauseScreen.IsZeroRelationSyntheticSelect(table.Sql, dialect)) {
            flagged.push(`'${table.Name}'`);
        }
    }
    return flagged;
}

function findFailedPayloadSqlTables(tables: PayloadTableSlice[], failedSqls: ReadonlySet<string>): string[] {
    if (failedSqls.size === 0) {
        return [];
    }
    const flagged: string[] = [];
    for (const table of tables) {
        if (table.Sql && failedSqls.has(normalizeSqlForComparison(normalizeSqlWhitespace(table.Sql)))) {
            flagged.push(`'${table.Name}'`);
        }
    }
    return flagged;
}

function normalizeSqlWhitespace(sql: string): string {
    return sql
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t');
}

/** Linear O(n) SQL normalizer stripping line/block comments and collapsing whitespace for exact failed-SQL matching. */
function normalizeSqlForComparison(sql: string): string {
    let out = '';
    let i = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inBracket = false;
    const len = sql.length;

    while (i < len) {
        const ch = sql[i];
        const next = i + 1 < len ? sql[i + 1] : '';

        if (!inSingleQuote && !inDoubleQuote && !inBracket && ch === '-' && next === '-') {
            i += 2;
            while (i < len && sql[i] !== '\n') {
                i++;
            }
            out += ' ';
            continue;
        }
        if (!inSingleQuote && !inDoubleQuote && !inBracket && ch === '/' && next === '*') {
            i += 2;
            while (i + 1 < len && !(sql[i] === '*' && sql[i + 1] === '/')) {
                i++;
            }
            i = Math.min(len, i + 2);
            out += ' ';
            continue;
        }
        if (!inSingleQuote && !inDoubleQuote && !inBracket && ch === '[') {
            inBracket = true;
            out += ch;
            i++;
            continue;
        }
        if (inBracket) {
            if (ch === ']') {
                inBracket = false;
            }
            out += ch.toLowerCase();
            i++;
            continue;
        }
        if (ch === "'" && !inDoubleQuote) {
            inSingleQuote = !inSingleQuote;
            out += ch;
            i++;
            continue;
        }
        if (ch === '"' && !inSingleQuote) {
            inDoubleQuote = !inDoubleQuote;
            out += ch;
            i++;
            continue;
        }
        if (!inSingleQuote && !inDoubleQuote && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r')) {
            out += ' ';
            while (i < len && (sql[i] === ' ' || sql[i] === '\t' || sql[i] === '\n' || sql[i] === '\r')) {
                i++;
            }
            continue;
        }
        out += inSingleQuote ? ch : ch.toLowerCase();
        i++;
    }
    const trimmed = out.trim();
    let end = trimmed.length;
    while (end > 0 && (trimmed[end - 1] === ';' || trimmed[end - 1] === ' ' || trimmed[end - 1] === '\t' || trimmed[end - 1] === '\n' || trimmed[end - 1] === '\r')) {
        end--;
    }
    return trimmed.slice(0, end);
}

function countTotalRows(tables: PayloadTableSlice[]): number {
    return tables.reduce((total, table) => total + table.Rows.length, 0);
}

function buildFailureResult(
    code: QueryGroundingFailureCode,
    reasons: string[],
    groundedExecutions: QueryExecutionEvidence[]
): QueryGroundingValidationResult {
    const detail = reasons.join(' ');
    const retryInstructions =
        `Query result grounding check failed (${code}): ${detail} ` +
        `Never invent, estimate, or synthesize result rows, counts, or FROM (VALUES ...) SQL. ` +
        `Either execute a valid read query against registered entity views (Run Ad-hoc Query or Run Stored Query) ` +
        `and return its exact output, OR return an empty result payload (rows: [], metadata.rowCount: 0) ` +
        `and honestly explain the query error or 0-row result to the user.`;
    return {
        Valid: false,
        Code: code,
        Reasons: reasons,
        RetryInstructions: retryInstructions,
        GroundedExecutions: groundedExecutions,
    };
}
