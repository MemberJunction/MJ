/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C6: Stored Query and Generated Action Code Approval**
 * (`Governance.ArtifactApprovalWorkflow` ->
 * `'Governance: Query and Action Code Approval Workflow'`).
 *
 * Orchestrates pending stored-query (`MJ: Queries`) and generated/runtime action (`MJ: Actions`)
 * security & performance pre-review, non-author approval routing, and requester notifications as an
 * inspectable, Studio-customizable MJ Flow while keeping ALL state-machine approval guards,
 * anti-self-approval checks (`MJActionEntityServer.applyCodeApprovalRules`), and query definition
 * fingerprinting (`MJQueryEntityServer` / `ApplyApprovalRulesAsync`) strictly compiled in TypeScript.
 *
 * Zero SQL text, action source code, or user PII travels through Flow payloads or action logs;
 * every step reloads authorized records by `RecordID` through the caller's provider and `ContextUser`.
 *
 * @module @memberjunction/core-actions
 */

import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    ExecuteConfiguredFlowWorkflow,
    type ConfiguredFlowAgentRunner,
    type ExecuteConfiguredFlowWorkflowResult,
} from '@memberjunction/ai-agents';
import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { IsGeneratedOrRuntimeAction, MJActionEntity, MJQueryEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

/** Global `MJ: Application Settings.Name` pointing query/action approval orchestration at a custom or shipped Flow workflow. */
export const GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_SETTING_NAME = 'Governance.ArtifactApprovalWorkflow';

/** Canonical shipped Flow workflow agent name used when `Governance.ArtifactApprovalWorkflow` is unset or blank. */
export const DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME = 'Governance: Query and Action Code Approval Workflow';

/** Canonical action driver names for the Query and Action Code Approval Flow steps. */
export const GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES = {
    RunWorkflow: 'Governance: Run Artifact Approval Workflow',
    LoadPendingArtifact: 'Governance: Load Pending Artifact for Review',
    RunPreReview: 'Governance: Run Artifact Pre-Review',
    RouteApprovalGate: 'Governance: Route Non-Author Approval Gate',
    FinalizeWorkflow: 'Governance: Finalize Artifact Approval Workflow',
} as const;

/** Artifact kinds governed by `Governance: Query and Action Code Approval Workflow`. */
export type GovernanceArtifactType = 'Query' | 'Action';

/** Pre-review risk classification emitted as a non-sensitive scalar in the Flow payload. */
export type GovernancePreReviewRiskLevel = 'Low' | 'Medium' | 'High';

/** Non-sensitive typed payload flowing through `Governance: Query and Action Code Approval Workflow`. */
export interface GovernanceArtifactApprovalPayload extends Record<string, unknown> {
    ArtifactType: GovernanceArtifactType;
    RecordID: string;
    ApproverUserID?: string;
    DryRun?: boolean;
    // Step 1 outputs
    ArtifactLoaded?: boolean;
    LoadBlocked?: boolean;
    AuthorUserID?: string;
    IsCodeBearing?: boolean;
    // Step 2 outputs
    PreReviewCompleted?: boolean;
    PreReviewBlocked?: boolean;
    RiskLevel?: GovernancePreReviewRiskLevel;
    FindingCount?: number;
    RequiresElevatedReview?: boolean;
    // Step 3 outputs
    ApprovalRouted?: boolean;
    ApprovalRoutingBlocked?: boolean;
    ApprovalRoutingPartialFailure?: boolean;
    // Step 4 outputs
    ApprovalWorkflowFinalized?: boolean;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunGovernanceArtifactApprovalWorkflow}. */
export interface RunGovernanceArtifactApprovalWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload: GovernanceArtifactApprovalPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<GovernanceArtifactApprovalPayload>;
    OnUnseededFallback?: () => Promise<GovernanceArtifactApprovalPayload>;
}

/** Static/AI security & performance pre-review finding (kept in memory; only count & risk level enter Flow payload). */
export interface GovernancePreReviewFinding {
    readonly Severity: GovernancePreReviewRiskLevel;
    readonly Code: string;
    readonly Summary: string;
}

/** Outcome returned by {@link GovernanceLoadPendingArtifactAction.LoadPendingArtifact}. */
export interface LoadPendingArtifactOutcome {
    Success: boolean;
    Blocked: boolean;
    ArtifactLoaded: boolean;
    AuthorUserID: string;
    IsCodeBearing: boolean;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link GovernanceRunArtifactPreReviewAction.PreReviewArtifact}. */
export interface ArtifactPreReviewOutcome {
    Success: boolean;
    Blocked: boolean;
    RiskLevel: GovernancePreReviewRiskLevel;
    FindingCount: number;
    RequiresElevatedReview: boolean;
    Findings: ReadonlyArray<GovernancePreReviewFinding>;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link GovernanceRouteNonAuthorApprovalGateAction.RouteApprovalGate}. */
export interface RouteApprovalGateOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    ApprovalRouted: boolean;
    Message: string;
    ResultCode: string;
}

// ── Shared Helpers ──────────────────────────────────────────────────────────────────────────

const AUTHORSHIP_HISTORY_PAGE_SIZE = 50; // Matches MJActionEntityServer.AUTHORSHIP_HISTORY_PAGE_SIZE
const MAX_AUTHORSHIP_HISTORY_PAGES = 10; // Matches MJActionEntityServer.MAX_AUTHORSHIP_HISTORY_PAGES (500 rows max)
const ACTION_CODE_RELEVANT_FIELDS = new Set(['code', 'userprompt', 'type', 'runtimeactionconfiguration']);
const QUERY_DEFINITION_RELEVANT_FIELDS = new Set(['sql', 'usestemplate', 'externaldatasourceid']);

function getParam(params: RunActionParams, name: string): ActionParam | undefined {
    const lower = name.toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower);
}

function getStringParam(params: RunActionParams, name: string): string | undefined {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return undefined;
    const trimmed = String(raw).trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return defaultValue;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const lower = String(raw).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    return defaultValue;
}

function getNumberParam(params: RunActionParams, name: string, defaultValue: number): number {
    const raw = getParam(params, name)?.Value;
    if (raw == null || raw === '') return defaultValue;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number | boolean): void {
    const existing = getParam(params, name);
    if (existing) {
        existing.Value = value;
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function resolveActionContext(
    params: RunActionParams,
    label: string,
): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ActionResultSimple } {
    const user = params.ContextUser;
    const provider = params.Provider ?? user?.OwningProvider;
    if (!user || !provider) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${label} requires an authenticated ContextUser with a metadata provider.`,
            },
        };
    }
    return { User: user, Provider: provider };
}

function normalizeArtifactType(raw: string | undefined): GovernanceArtifactType | null {
    const lower = raw?.trim().toLowerCase();
    if (lower === 'query') return 'Query';
    if (lower === 'action') return 'Action';
    return null;
}

function changeRowTouchesRelevantFields(
    type: string | null | undefined,
    changesJson: string | null | undefined,
    relevantFields: ReadonlySet<string>,
): boolean {
    if ((type ?? '').trim().toLowerCase() === 'create') {
        return true;
    }
    if (!changesJson || changesJson.trim().length === 0) {
        // Conservative fail-closed (mirrors MJActionEntityServer): empty diff cannot prove edit was metadata-only.
        return true;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(changesJson);
    if (!parsed || typeof parsed !== 'object') {
        return true;
    }
    for (const key of Object.keys(parsed)) {
        if (relevantFields.has(key.trim().toLowerCase())) {
            return true;
        }
    }
    return false;
}

/**
 * Resolves the UserID of the most recent definition/code author from `MJ: Record Changes`, matching
 * the `ID|<guid>` + bare `<guid>` conventions used by `MJActionEntityServer.readLastCodeAuthorUserId`
 * and skipping metadata-only edits (e.g., `Description`) so a second user's typo fix never masks
 * the real SQL or code author.
 */
async function resolveLastAuthorUserIdFromRecordChanges(
    entityName: 'MJ: Queries' | 'MJ: Actions',
    recordId: string,
    relevantFields: ReadonlySet<string>,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const entity = provider.EntityByName(entityName);
    const safeRawId = EscapeSQLString(recordId);
    const safeConcatId = EscapeSQLString(`ID|${recordId}`);
    const recordFilter = `RecordID IN ('${safeConcatId}','${safeRawId}')`;
    const entityFilter = entity?.ID
        ? `EntityID = '${EscapeSQLString(entity.ID)}' AND ${recordFilter}`
        : recordFilter;

    const rv = RunView.FromMetadataProvider(provider);
    for (let page = 0; page < MAX_AUTHORSHIP_HISTORY_PAGES; page++) {
        const res = await rv.RunView<{
            UserID?: string | null;
            Type?: string | null;
            ChangesJSON?: string | null;
        }>(
            {
                EntityName: 'MJ: Record Changes',
                Fields: ['UserID', 'Type', 'ChangesJSON'],
                ExtraFilter: entityFilter,
                OrderBy: 'ChangedAt DESC',
                StartRow: page * AUTHORSHIP_HISTORY_PAGE_SIZE,
                MaxRows: AUTHORSHIP_HISTORY_PAGE_SIZE,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            return null;
        }
        const rows = res.Results;
        if (rows.length === 0) {
            return null;
        }
        for (const row of rows) {
            if (!changeRowTouchesRelevantFields(row.Type, row.ChangesJSON, relevantFields)) {
                continue;
            }
            const uid = row.UserID?.trim();
            if (uid && IsValidUUID(uid)) {
                return uid;
            }
            return null;
        }
        if (rows.length < AUTHORSHIP_HISTORY_PAGE_SIZE) {
            break;
        }
    }
    return null;
}

/**
 * Deterministic security & performance static pre-review over stored query SQL or action code/config.
 * Pure helper (never mutates DB or logs raw SQL/Code).
 */
export function EvaluateStaticArtifactPreReview(input: {
    ArtifactType: GovernanceArtifactType;
    SQL?: string | null;
    UsesTemplate?: boolean | null;
    Code?: string | null;
    RuntimeActionConfiguration?: string | null;
}): { readonly RiskLevel: GovernancePreReviewRiskLevel; readonly Findings: ReadonlyArray<GovernancePreReviewFinding> } {
    const findings: GovernancePreReviewFinding[] = [];

    if (input.ArtifactType === 'Query') {
        const sql = input.SQL ?? '';
        // Strip single-line and block comments before scanning for dangerous SQL statements.
        const strippedSql = sql
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/--[^\r\n]*/g, ' ');
        if (/\b(DROP|TRUNCATE|ALTER|DELETE|UPDATE|INSERT|MERGE|GRANT|REVOKE|EXEC|EXECUTE|XP_CMDSHELL)\b/i.test(strippedSql)) {
            findings.push({
                Severity: 'High',
                Code: 'SQL_MUTATION_OR_DDL',
                Summary: 'Query SQL contains write, DDL, or dynamic EXEC keywords.',
            });
        }
        if (/;\s*\S/.test(strippedSql)) {
            findings.push({
                Severity: 'High',
                Code: 'SQL_MULTI_STATEMENT',
                Summary: 'Query SQL contains multiple semicolon-separated statements.',
            });
        }
        if (/\bSELECT\s+\*\b/i.test(strippedSql)) {
            findings.push({
                Severity: 'Medium',
                Code: 'SQL_SELECT_STAR',
                Summary: 'Query uses SELECT *; prefer explicit column lists for FLS & performance.',
            });
        }
        if (input.UsesTemplate && /\{\{\s*[^|}]+\s*\}\}/.test(sql) && !/\|\s*sql(String|Number|Boolean|Date|In|Identifier)/i.test(sql)) {
            findings.push({
                Severity: 'Medium',
                Code: 'SQL_TEMPLATE_FILTER_CHECK',
                Summary: 'Templated SQL variable lacks an explicit MJ SQL filter; verify parameterization.',
            });
        }
    } else {
        const code = input.Code ?? '';
        const runtimeCfg = input.RuntimeActionConfiguration ?? '';
        if (/\b(child_process|execSync|spawnSync|eval\s*\(|new\s+Function\s*\()/i.test(code)) {
            findings.push({
                Severity: 'High',
                Code: 'ACTION_DYNAMIC_EXECUTION',
                Summary: 'Action code references dynamic evaluation or process execution primitives.',
            });
        }
        if (/\bprocess\.env\b/.test(code)) {
            findings.push({
                Severity: 'High',
                Code: 'ACTION_ENV_ACCESS',
                Summary: 'Action code directly accesses process.env secrets.',
            });
        }
        if (/\b(fs\.writeFile|fs\.rm|fs\.unlink|createWriteStream)\b/.test(code)) {
            findings.push({
                Severity: 'Medium',
                Code: 'ACTION_FILESYSTEM_WRITE',
                Summary: 'Action code performs filesystem write or delete calls.',
            });
        }
        const parsedCfg = runtimeCfg ? SafeJSONParse<Record<string, unknown>>(runtimeCfg) : null;
        const limits = parsedCfg && typeof parsedCfg === 'object' ? Reflect.get(parsedCfg, 'limits') : null;
        if (limits && typeof limits === 'object' && Reflect.get(limits, 'networkAccess') === true) {
            findings.push({
                Severity: 'High',
                Code: 'ACTION_NETWORK_ACCESS_ENABLED',
                Summary: 'RuntimeActionConfiguration requests outbound networkAccess.',
            });
        }
    }

    const riskLevel: GovernancePreReviewRiskLevel = findings.some((f) => f.Severity === 'High')
        ? 'High'
        : findings.some((f) => f.Severity === 'Medium')
          ? 'Medium'
          : 'Low';

    return { RiskLevel: riskLevel, Findings: findings };
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured query & action approval Flow workflow
 * (`Governance.ArtifactApprovalWorkflow` ->
 * `'Governance: Query and Action Code Approval Workflow'`).
 */
export async function RunGovernanceArtifactApprovalWorkflow(
    input: RunGovernanceArtifactApprovalWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<GovernanceArtifactApprovalPayload>> {
    const payload: GovernanceArtifactApprovalPayload = {
        DryRun: false,
        ...input.Payload,
    };

    return ExecuteConfiguredFlowWorkflow<GovernanceArtifactApprovalPayload>({
        SettingName: GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME,
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        Payload: payload,
        ApplicationID: input.ApplicationID,
        ExplicitSettingValue: input.ExplicitSettingValue,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
        OnUnseededFallback: input.OnUnseededFallback,
        TriggerSummary: `Run governance approval workflow for ${payload.ArtifactType} record ${payload.RecordID}.`,
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Top-level action entrypoint resolving `Governance.ArtifactApprovalWorkflow` and executing the
 * configured Query and Action Code Approval Flow workflow.
 */
@RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RunWorkflow, 1)
export class GovernanceRunArtifactApprovalWorkflowAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const artifactType = normalizeArtifactType(getStringParam(params, 'ArtifactType'));
        const recordId = getStringParam(params, 'RecordID');
        if (!artifactType || !recordId || !IsValidUUID(recordId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: "ArtifactType ('Query' or 'Action') and valid RecordID UUID are required.",
            };
        }

        const approverUserId = getStringParam(params, 'ApproverUserID');
        if (approverUserId && !IsValidUUID(approverUserId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'ApproverUserID, when provided, must be a valid UUID.',
            };
        }

        const execResult = await this.ExecuteWorkflow(
            ctx.Provider,
            ctx.User,
            {
                ArtifactType: artifactType,
                RecordID: recordId,
                ApproverUserID: approverUserId,
                DryRun: getBooleanParam(params, 'DryRun', false),
            },
            params.AbortSignal,
        );

        const outPayload = execResult.Payload;
        setOutputParam(params, 'RiskLevel', String(outPayload?.RiskLevel ?? 'Low'));
        setOutputParam(params, 'FindingCount', typeof outPayload?.FindingCount === 'number' ? outPayload.FindingCount : 0);
        setOutputParam(params, 'ApprovalRouted', outPayload?.ApprovalRouted === true);

        if (execResult.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: execResult.ErrorMessage ?? 'Governance artifact approval workflow is disabled via application setting.',
            };
        }
        if (execResult.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: execResult.ErrorMessage ?? 'Configured governance artifact approval workflow is missing or inactive.',
            };
        }
        if (!execResult.Success) {
            return {
                Success: false,
                ResultCode: execResult.ErrorCode ?? 'WORKFLOW_FAILED',
                Message: execResult.ErrorMessage ?? 'Governance artifact approval workflow failed.',
            };
        }

        const blockedStage =
            outPayload?.LoadBlocked === true
                ? 'Load Pending Artifact for Review'
                : outPayload?.PreReviewBlocked === true
                  ? 'Run Security and Performance Pre-Review'
                  : outPayload?.ApprovalRoutingBlocked === true
                    ? 'Route Non-Author Approval Gate'
                    : null;
        if (blockedStage) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message: `Governance artifact approval workflow halted at blocked stage '${blockedStage}'.`,
            };
        }

        const isCanonicalWorkflow =
            (execResult.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_GOVERNANCE_ARTIFACT_APPROVAL_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && outPayload?.ApprovalWorkflowFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: 'Canonical governance artifact approval workflow ended without finalizing.',
            };
        }

        const overallOk = outPayload?.OverallSuccess !== false;
        return {
            Success: overallOk,
            ResultCode: overallOk ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Governance approval workflow completed for ${artifactType} ${recordId} (risk=${String(outPayload?.RiskLevel ?? 'Low')}, routed=${outPayload?.ApprovalRouted === true}).`,
        };
    }

    /** Overrideable hook allowing tests or host deployments to customize workflow dispatch. */
    protected async ExecuteWorkflow(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        payload: GovernanceArtifactApprovalPayload,
        abortSignal?: AbortSignal,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<GovernanceArtifactApprovalPayload>> {
        return RunGovernanceArtifactApprovalWorkflow({
            Provider: provider,
            ContextUser: contextUser,
            Payload: payload,
            AbortSignal: abortSignal,
        });
    }
}

// ── Step 1: Load Pending Artifact for Review ────────────────────────────────────────────────

/**
 * Step 1 of `Governance: Query and Action Code Approval Workflow`.
 * Verifies the target `MJ: Queries` or `MJ: Actions` record is in `'Pending'` state and resolves
 * the authoritative `AuthorUserID` (failing closed for code-bearing actions when authorship cannot
 * be determined so anti-self-approval can never be bypassed).
 */
@RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.LoadPendingArtifact, 1)
export class GovernanceLoadPendingArtifactAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.LoadPendingArtifact);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const artifactType = normalizeArtifactType(getStringParam(params, 'ArtifactType'));
        const recordId = getStringParam(params, 'RecordID') ?? '';

        let outcome: LoadPendingArtifactOutcome;
        try {
            if (!artifactType || !IsValidUUID(recordId)) {
                outcome = {
                    Success: false,
                    Blocked: true,
                    ArtifactLoaded: false,
                    AuthorUserID: '',
                    IsCodeBearing: false,
                    Message: "Valid ArtifactType ('Query' or 'Action') and RecordID UUID are required.",
                    ResultCode: 'INVALID_PARAMS',
                };
            } else {
                outcome = await this.LoadPendingArtifact(artifactType, recordId, ctx.User, ctx.Provider);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C6 GovernanceApproval] LoadPendingArtifact threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                ArtifactLoaded: false,
                AuthorUserID: '',
                IsCodeBearing: false,
                Message: msg,
                ResultCode: 'LOAD_ERROR',
            };
        }

        setOutputParam(params, 'ArtifactLoaded', outcome.ArtifactLoaded);
        setOutputParam(params, 'LoadBlocked', outcome.Blocked);
        setOutputParam(params, 'AuthorUserID', outcome.AuthorUserID);
        setOutputParam(params, 'IsCodeBearing', outcome.IsCodeBearing);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook loading target artifact status and authoritative author UserID. */
    protected async LoadPendingArtifact(
        artifactType: GovernanceArtifactType,
        recordId: string,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<LoadPendingArtifactOutcome> {
        const rv = RunView.FromMetadataProvider(provider);
        if (artifactType === 'Query') {
            const res = await rv.RunView<Pick<MJQueryEntity, 'ID' | 'Status' | 'UsesTemplate' | 'ExternalDataSourceID'>>(
                {
                    EntityName: 'MJ: Queries',
                    Fields: ['ID', 'Status', 'UsesTemplate', 'ExternalDataSourceID'],
                    ExtraFilter: `ID = '${EscapeSQLString(recordId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!res.Success || res.Results.length === 0) {
                return {
                    Success: false,
                    Blocked: true,
                    ArtifactLoaded: false,
                    AuthorUserID: '',
                    IsCodeBearing: false,
                    Message: `Query '${recordId}' was not found or is not accessible.`,
                    ResultCode: 'ARTIFACT_NOT_FOUND',
                };
            }
            const query = res.Results[0];
            if (query.Status !== 'Pending') {
                return {
                    Success: false,
                    Blocked: true,
                    ArtifactLoaded: false,
                    AuthorUserID: '',
                    IsCodeBearing: false,
                    Message: `Query '${recordId}' has Status='${query.Status}' (expected 'Pending').`,
                    ResultCode: 'ARTIFACT_NOT_PENDING',
                };
            }
            const authorId = await resolveLastAuthorUserIdFromRecordChanges(
                'MJ: Queries',
                recordId,
                QUERY_DEFINITION_RELEVANT_FIELDS,
                user,
                provider,
            );
            if (!authorId) {
                return {
                    Success: false,
                    Blocked: true,
                    ArtifactLoaded: false,
                    AuthorUserID: '',
                    IsCodeBearing: true,
                    Message: `Unable to determine last author for pending Query '${recordId}' from MJ: Record Changes; refusing approval routing (fail closed).`,
                    ResultCode: 'AUTHOR_UNRESOLVABLE',
                };
            }
            return {
                Success: true,
                Blocked: false,
                ArtifactLoaded: true,
                AuthorUserID: authorId,
                IsCodeBearing: true,
                Message: `Loaded pending Query '${recordId}' for governance approval review.`,
                ResultCode: 'SUCCESS',
            };
        }

        const res = await rv.RunView<
            Pick<MJActionEntity, 'ID' | 'Type' | 'Code' | 'RuntimeActionConfiguration' | 'CodeApprovalStatus'>
        >(
            {
                EntityName: 'MJ: Actions',
                Fields: ['ID', 'Type', 'Code', 'RuntimeActionConfiguration', 'CodeApprovalStatus'],
                ExtraFilter: `ID = '${EscapeSQLString(recordId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success || res.Results.length === 0) {
            return {
                Success: false,
                Blocked: true,
                ArtifactLoaded: false,
                AuthorUserID: '',
                IsCodeBearing: false,
                Message: `Action '${recordId}' was not found or is not accessible.`,
                ResultCode: 'ARTIFACT_NOT_FOUND',
            };
        }
        const action = res.Results[0];
        const isCodeBearing = IsGeneratedOrRuntimeAction({
            Type: action.Type,
            Code: action.Code,
            RuntimeActionConfiguration: action.RuntimeActionConfiguration,
        });
        if (!isCodeBearing) {
            return {
                Success: false,
                Blocked: true,
                ArtifactLoaded: false,
                AuthorUserID: '',
                IsCodeBearing: false,
                Message: `Action '${recordId}' (Type='${action.Type}') is not a generated or runtime code-bearing action.`,
                ResultCode: 'NOT_CODE_BEARING',
            };
        }
        if (action.CodeApprovalStatus !== 'Pending') {
            return {
                Success: false,
                Blocked: true,
                ArtifactLoaded: false,
                AuthorUserID: '',
                IsCodeBearing: true,
                Message: `Action '${recordId}' has CodeApprovalStatus='${action.CodeApprovalStatus ?? 'null'}' (expected 'Pending').`,
                ResultCode: 'ARTIFACT_NOT_PENDING',
            };
        }
        const authorId = await resolveLastAuthorUserIdFromRecordChanges(
            'MJ: Actions',
            recordId,
            ACTION_CODE_RELEVANT_FIELDS,
            user,
            provider,
        );
        if (!authorId) {
            return {
                Success: false,
                Blocked: true,
                ArtifactLoaded: false,
                AuthorUserID: '',
                IsCodeBearing: true,
                Message: `Unable to determine last code author for Action '${recordId}' from MJ: Record Changes; failing closed to preserve anti-self-approval.`,
                ResultCode: 'AUTHOR_UNRESOLVABLE',
            };
        }
        return {
            Success: true,
            Blocked: false,
            ArtifactLoaded: true,
            AuthorUserID: authorId,
            IsCodeBearing: true,
            Message: `Loaded pending code-bearing Action '${recordId}' for governance approval review.`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 2: Run Security and Performance Pre-Review ─────────────────────────────────────────

/**
 * Step 2 of `Governance: Query and Action Code Approval Workflow`.
 * Reloads SQL or Action code strictly in memory under `ContextUser`, runs static (or subclass-extended
 * AI) security and performance checks, and outputs ONLY non-sensitive risk scalars into the Flow payload.
 */
@RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RunPreReview, 1)
export class GovernanceRunArtifactPreReviewAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RunPreReview);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const artifactType = normalizeArtifactType(getStringParam(params, 'ArtifactType'));
        const recordId = getStringParam(params, 'RecordID') ?? '';

        let outcome: ArtifactPreReviewOutcome;
        try {
            if (!artifactType || !IsValidUUID(recordId)) {
                outcome = {
                    Success: false,
                    Blocked: true,
                    RiskLevel: 'High',
                    FindingCount: 0,
                    RequiresElevatedReview: true,
                    Findings: [],
                    Message: "Valid ArtifactType ('Query' or 'Action') and RecordID UUID are required.",
                    ResultCode: 'INVALID_PARAMS',
                };
            } else {
                outcome = await this.PreReviewArtifact(artifactType, recordId, ctx.User, ctx.Provider);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C6 GovernanceApproval] PreReviewArtifact threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                RiskLevel: 'High',
                FindingCount: 0,
                RequiresElevatedReview: true,
                Findings: [],
                Message: msg,
                ResultCode: 'PRE_REVIEW_ERROR',
            };
        }

        setOutputParam(params, 'PreReviewCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'PreReviewBlocked', outcome.Blocked);
        setOutputParam(params, 'RiskLevel', outcome.RiskLevel);
        setOutputParam(params, 'FindingCount', outcome.FindingCount);
        setOutputParam(params, 'RequiresElevatedReview', outcome.RequiresElevatedReview);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook performing security & performance pre-review (default: deterministic static analyzer). */
    protected async PreReviewArtifact(
        artifactType: GovernanceArtifactType,
        recordId: string,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ArtifactPreReviewOutcome> {
        const rv = RunView.FromMetadataProvider(provider);
        if (artifactType === 'Query') {
            const res = await rv.RunView<Pick<MJQueryEntity, 'ID' | 'SQL' | 'UsesTemplate'>>(
                {
                    EntityName: 'MJ: Queries',
                    Fields: ['ID', 'SQL', 'UsesTemplate'],
                    ExtraFilter: `ID = '${EscapeSQLString(recordId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            if (!res.Success || res.Results.length === 0) {
                return blockedPreReview(`Query '${recordId}' could not be loaded for pre-review.`, 'ARTIFACT_NOT_FOUND');
            }
            const row = res.Results[0];
            if (!hasReviewedColumns(row, ['SQL'])) {
                return blockedPreReview(`Query '${recordId}' SQL could not be read for pre-review.`, 'ARTIFACT_CODE_UNAVAILABLE');
            }
            const evaluated = EvaluateStaticArtifactPreReview({
                ArtifactType: 'Query',
                SQL: row.SQL,
                UsesTemplate: row.UsesTemplate,
            });
            return {
                Success: true,
                Blocked: false,
                RiskLevel: evaluated.RiskLevel,
                FindingCount: evaluated.Findings.length,
                RequiresElevatedReview: evaluated.RiskLevel === 'High',
                Findings: evaluated.Findings,
                Message: `Completed pre-review for Query '${recordId}': risk=${evaluated.RiskLevel}, findings=${evaluated.Findings.length}.`,
                ResultCode: 'SUCCESS',
            };
        }

        return this.preReviewAction(rv, recordId, user, provider);
    }

    /**
     * Pre-reviews an Action's code. The caller must be able to read the Action; the code itself is
     * then read as the system user, because field security may hide `Code` from the caller while
     * still letting them run the review. The code is only analysed here and never returned to the
     * caller: findings carry codes and summaries, not source. A review that cannot see the code
     * fails rather than reporting the Action as low risk.
     */
    private async preReviewAction(
        rv: RunView,
        recordId: string,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ArtifactPreReviewOutcome> {
        const filter = `ID = '${EscapeSQLString(recordId)}'`;
        const visible = await rv.RunView<Pick<MJActionEntity, 'ID'>>(
            { EntityName: 'MJ: Actions', Fields: ['ID'], ExtraFilter: filter, MaxRows: 1, ResultType: 'simple' },
            user,
        );
        if (!visible.Success || visible.Results.length === 0) {
            return blockedPreReview(`Action '${recordId}' could not be loaded for pre-review.`, 'ARTIFACT_NOT_FOUND');
        }
        // Where this process has no system user the caller reads the code instead; if field
        // security hides it from them, the column check below fails the review.
        const codeReader = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
        const res = await rv.RunView<Pick<MJActionEntity, 'ID' | 'Code' | 'RuntimeActionConfiguration'>>(
            { EntityName: 'MJ: Actions', Fields: ['ID', 'Code', 'RuntimeActionConfiguration'], ExtraFilter: filter, MaxRows: 1, ResultType: 'simple' },
            codeReader,
        );
        const row = res.Success ? res.Results[0] : undefined;
        if (!row || !hasReviewedColumns(row, ['Code', 'RuntimeActionConfiguration'])) {
            return blockedPreReview(`Action '${recordId}' code could not be read for pre-review.`, 'ARTIFACT_CODE_UNAVAILABLE');
        }
        const evaluated = EvaluateStaticArtifactPreReview({
            ArtifactType: 'Action',
            Code: row.Code,
            RuntimeActionConfiguration: row.RuntimeActionConfiguration,
        });
        return {
            Success: true,
            Blocked: false,
            RiskLevel: evaluated.RiskLevel,
            FindingCount: evaluated.Findings.length,
            RequiresElevatedReview: evaluated.RiskLevel === 'High',
            Findings: evaluated.Findings,
            Message: `Completed pre-review for Action '${recordId}': risk=${evaluated.RiskLevel}, findings=${evaluated.Findings.length}.`,
            ResultCode: 'SUCCESS',
        };
    }
}

/** A pre-review that could not run: blocked and treated as high risk. */
function blockedPreReview(message: string, resultCode: string): ArtifactPreReviewOutcome {
    return {
        Success: false,
        Blocked: true,
        RiskLevel: 'High',
        FindingCount: 0,
        RequiresElevatedReview: true,
        Findings: [],
        Message: message,
        ResultCode: resultCode,
    };
}

/**
 * True when every reviewed column came back in the row. A `simple` result leaves out a column the
 * reader may not see, and reviewing the empty value in its place would report nothing to find.
 */
function hasReviewedColumns(row: object, columns: readonly string[]): boolean {
    return columns.every((column) => Object.prototype.hasOwnProperty.call(row, column));
}

// ── Step 3: Route Non-Author Approval Gate ──────────────────────────────────────────────────

/**
 * Step 3 of `Governance: Query and Action Code Approval Workflow`.
 * Enforces the anti-self-approval exclusion (`ExcludedApproverUserID = AuthorUserID`) and routes
 * the approval decision to a DB/Platform Admin via an extensible hook (override at priority 2 or
 * swap in Workflow Studio for a `Human` approval step + 48h escalation `Wait`).
 */
@RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RouteApprovalGate, 1)
export class GovernanceRouteNonAuthorApprovalGateAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.RouteApprovalGate);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const artifactType = normalizeArtifactType(getStringParam(params, 'ArtifactType'));
        const recordId = getStringParam(params, 'RecordID') ?? '';
        const authorUserId = getStringParam(params, 'AuthorUserID') ?? '';
        const approverUserId = getStringParam(params, 'ApproverUserID');
        const riskLevelRaw = getStringParam(params, 'RiskLevel');
        const riskLevel: GovernancePreReviewRiskLevel =
            riskLevelRaw === 'High' || riskLevelRaw === 'Medium' ? riskLevelRaw : 'Low';
        const findingCount = Math.max(0, Math.floor(getNumberParam(params, 'FindingCount', 0)));
        const requiresElevatedReview = getBooleanParam(params, 'RequiresElevatedReview', riskLevel === 'High');
        const dryRun = getBooleanParam(params, 'DryRun', false);

        let outcome: RouteApprovalGateOutcome;
        try {
            if (!artifactType || !IsValidUUID(recordId) || !IsValidUUID(authorUserId)) {
                outcome = {
                    Success: false,
                    Blocked: true,
                    PartialFailure: false,
                    ApprovalRouted: false,
                    Message: 'Valid ArtifactType, RecordID, and authoritative AuthorUserID UUID are required for non-author approval routing.',
                    ResultCode: 'INVALID_PARAMS',
                };
            } else if (approverUserId && UUIDsEqual(approverUserId, authorUserId)) {
                // Hard anti-self-approval check at the workflow routing layer (mirrors compiled MJActionEntityServer guard).
                outcome = {
                    Success: false,
                    Blocked: true,
                    PartialFailure: false,
                    ApprovalRouted: false,
                    Message: 'Self-approval is forbidden: ApproverUserID cannot match the artifact AuthorUserID.',
                    ResultCode: 'SELF_APPROVAL_FORBIDDEN',
                };
            } else {
                outcome = await this.RouteApprovalGate(
                    {
                        ArtifactType: artifactType,
                        RecordID: recordId,
                        ExcludedAuthorUserID: authorUserId,
                        ApproverUserID: approverUserId,
                        RiskLevel: riskLevel,
                        FindingCount: findingCount,
                        RequiresElevatedReview: requiresElevatedReview,
                        DryRun: dryRun,
                    },
                    ctx.User,
                    ctx.Provider,
                );
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C6 GovernanceApproval] RouteApprovalGate threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                ApprovalRouted: false,
                Message: msg,
                ResultCode: 'ROUTING_ERROR',
            };
        }

        setOutputParam(params, 'ApprovalRouted', outcome.ApprovalRouted);
        setOutputParam(params, 'ApprovalRoutingBlocked', outcome.Blocked);
        setOutputParam(params, 'ApprovalRoutingPartialFailure', outcome.PartialFailure);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook dispatching non-author approval tasks to DB/Platform Admins. */
    protected async RouteApprovalGate(
        request: {
            readonly ArtifactType: GovernanceArtifactType;
            readonly RecordID: string;
            readonly ExcludedAuthorUserID: string;
            readonly ApproverUserID?: string;
            readonly RiskLevel: GovernancePreReviewRiskLevel;
            readonly FindingCount: number;
            readonly RequiresElevatedReview: boolean;
            readonly DryRun: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<RouteApprovalGateOutcome> {
        if (request.DryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                ApprovalRouted: false,
                Message: `DryRun=true: suppressed approval task routing for ${request.ArtifactType} ${request.RecordID}.`,
                ResultCode: 'DRY_RUN',
            };
        }
        LogStatus(
            `[C6 GovernanceApproval] Queued ${request.ArtifactType} ${request.RecordID} for non-author admin review (excludedAuthor=${request.ExcludedAuthorUserID}, risk=${request.RiskLevel}, elevated=${request.RequiresElevatedReview}).`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            ApprovalRouted: true,
            Message: `Queued ${request.ArtifactType} ${request.RecordID} for non-author approval (override via priority-2 subclass or Studio Human step).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 4: Finalize Artifact Approval Workflow ─────────────────────────────────────────────

/**
 * Step 4 of `Governance: Query and Action Code Approval Workflow`.
 * Invokes requester notification hook and seals the workflow run outcome.
 */
@RegisterClass(BaseAction, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.FinalizeWorkflow, 1)
export class GovernanceFinalizeArtifactApprovalWorkflowAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, GOVERNANCE_ARTIFACT_APPROVAL_ACTION_NAMES.FinalizeWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const artifactType = normalizeArtifactType(getStringParam(params, 'ArtifactType')) ?? 'Query';
        const recordId = getStringParam(params, 'RecordID') ?? '';
        const authorUserId = getStringParam(params, 'AuthorUserID') ?? '';
        const riskLevelRaw = getStringParam(params, 'RiskLevel');
        const riskLevel: GovernancePreReviewRiskLevel =
            riskLevelRaw === 'High' || riskLevelRaw === 'Medium' ? riskLevelRaw : 'Low';
        const approvalRouted = getBooleanParam(params, 'ApprovalRouted', false);
        const partialFailure = getBooleanParam(params, 'ApprovalRoutingPartialFailure', false);
        const overallSuccess = !partialFailure;

        await this.OnFinalize(
            {
                ArtifactType: artifactType,
                RecordID: recordId,
                AuthorUserID: authorUserId,
                RiskLevel: riskLevel,
                ApprovalRouted: approvalRouted,
                OverallSuccess: overallSuccess,
            },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'ApprovalWorkflowFinalized', true);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Finalized governance approval workflow for ${artifactType} ${recordId} (routed=${approvalRouted}, risk=${riskLevel}).`,
        };
    }

    /** Overrideable hook invoked when governance approval routing completes (e.g., notify requester). */
    protected async OnFinalize(
        summary: {
            readonly ArtifactType: GovernanceArtifactType;
            readonly RecordID: string;
            readonly AuthorUserID: string;
            readonly RiskLevel: GovernancePreReviewRiskLevel;
            readonly ApprovalRouted: boolean;
            readonly OverallSuccess: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[C6 GovernanceApproval] Finalized ${summary.ArtifactType} ${summary.RecordID}: routed=${summary.ApprovalRouted}, risk=${summary.RiskLevel}, ok=${summary.OverallSuccess}`,
        );
    }
}
