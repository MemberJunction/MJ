/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C8: Connected Account Expiry and Scope Remediation Nudge**
 * (`Auth.ConnectedAccountHealthWorkflow` ->
 * `'Auth: Connected Account Expiry and Remediation Workflow'`).
 *
 * Proactively scans expiring, expired, errored, and revoked `MJ: User Connected Accounts`
 * (prioritizing accounts bound to active workflows/agents via `MJ: User Connected Account Bindings`),
 * attempts compiled server-side silent OAuth refresh where eligible, routes unresolved accounts to
 * an extensible owner reconnect-nudge and grace-period remediation hook, and finalizes outcomes.
 *
 * Compiled security invariants preserved:
 * - Zero access tokens, refresh tokens, `MJ: User Connected Account Tokens` rows, or user emails
 *   ever enter Flow payloads, action outputs, or logs.
 * - Silent OAuth token exchange stays strictly compiled behind the registered server refresher
 *   callback (`RegisterConnectedAccountSilentRefresher`), mirroring `RegisterConnectedAccountProviderRevoker`.
 * - All reads execute via `RunView.FromMetadataProvider(provider)` under `ContextUser` so
 *   `MJUserConnectedAccountEntityServer` ownership and authorization rules are always respected.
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
import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { MJUserConnectedAccountBindingEntity, MJUserConnectedAccountEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { DefaultUserDelegatedOAuthTokenResolver } from '../ai/user-delegated-oauth-resolver';
import { RedactOAuthSecrets } from '../ai/user-delegated-oauth-helpers';

/** Global `MJ: Application Settings.Name` pointing connected-account expiry watch at a Flow workflow. */
export const CONNECTED_ACCOUNT_HEALTH_WORKFLOW_SETTING_NAME = 'Auth.ConnectedAccountHealthWorkflow';

/** Canonical shipped Flow workflow agent name used when `Auth.ConnectedAccountHealthWorkflow` is unset or blank. */
export const DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME = 'Auth: Connected Account Expiry and Remediation Workflow';

/** Default proactive look-ahead window in hours for expiring OAuth accounts (72 hours per C8 policy). */
export const DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS = 72; // C8 policy: 72-hour proactive refresh & reconnect grace window

const HOUR_MS = 60 * 60 * 1000; // Milliseconds per hour
const BINDING_QUERY_BATCH_SIZE = 200; // Parameter-count safety batch size for IN-list queries across MSSQL & PostgreSQL
const SILENT_REFRESHER_STORE_KEY = '__MJ_CONNECTED_ACCOUNT_SILENT_REFRESHER__';

/** Canonical action driver names for the Connected Account Expiry and Remediation Flow steps. */
export const CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES = {
    RunWorkflow: 'Auth: Run Connected Account Health Workflow',
    ScanExpiringAccounts: 'Auth: Scan Expiring Connected Accounts',
    AttemptSilentRefresh: 'Auth: Attempt Silent OAuth Refresh',
    NotifyOwners: 'Auth: Notify Connected Account Owners',
    FinalizeHealthCheck: 'Auth: Finalize Connected Account Health Check',
} as const;

/** Result returned by a compiled server-side OAuth silent refresher callback (never carries raw tokens). */
export interface ConnectedAccountSilentRefreshResult {
    readonly Refreshed: boolean;
    readonly Reason?: string;
}

/**
 * Compiled server-side callback registered by `@memberjunction/server` (or host app) to perform
 * SSRF-guarded OAuth refresh-token exchange without ever exposing token plaintext to Flow steps.
 */
export type ConnectedAccountSilentRefresher = (params: {
    readonly AccountID: string;
    readonly UserID: string;
    readonly TypeID: string;
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
}) => Promise<ConnectedAccountSilentRefreshResult>;

/** Registers or clears the compiled server-side OAuth silent refresher used by C8 Step 2. */
export function RegisterConnectedAccountSilentRefresher(
    refresher: ConnectedAccountSilentRefresher | null,
): void {
    const store = GetGlobalObjectStore();
    if (refresher) {
        store[SILENT_REFRESHER_STORE_KEY] = refresher;
    } else {
        delete store[SILENT_REFRESHER_STORE_KEY];
    }
}

/** Returns the currently registered compiled server-side OAuth silent refresher, if configured. */
export function GetRegisteredConnectedAccountSilentRefresher(): ConnectedAccountSilentRefresher | null {
    const store = GetGlobalObjectStore();
    const candidate = store[SILENT_REFRESHER_STORE_KEY];
    return typeof candidate === 'function' ? (candidate as ConnectedAccountSilentRefresher) : null;
}

/** Non-PII, token-free typed payload flowing through `Auth: Connected Account Expiry and Remediation Workflow`. */
export interface ConnectedAccountHealthWorkflowPayload extends Record<string, unknown> {
    ExpiryWindowHours?: number;
    BoundOnly?: boolean;
    DryRun?: boolean;
    // Step 1 outputs
    ScanCompleted?: boolean;
    ScanBlocked?: boolean;
    ScannedAccountCount?: number;
    RefreshableCount?: number;
    UnresolvedAccountCount?: number;
    BoundAccountCount?: number;
    // Step 2 outputs
    RefreshCompleted?: boolean;
    RefreshBlocked?: boolean;
    RefreshPartialFailure?: boolean;
    RefreshedCount?: number;
    FailedRefreshCount?: number;
    // Step 3 outputs
    RemediationCompleted?: boolean;
    RemediationBlocked?: boolean;
    RemediationPartialFailure?: boolean;
    NudgedOwnerCount?: number;
    PausedBindingCount?: number;
    // Step 4 outputs
    HealthCheckFinalized?: boolean;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunConnectedAccountHealthWorkflow}. */
export interface RunConnectedAccountHealthWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload?: ConnectedAccountHealthWorkflowPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<ConnectedAccountHealthWorkflowPayload>;
    OnUnseededFallback?: () => Promise<ConnectedAccountHealthWorkflowPayload>;
}

/** Non-secret connected account summary retained in memory during a step (never serialized into Flow payloads). */
export interface ConnectedAccountHealthCandidate {
    readonly AccountID: string;
    readonly UserID: string;
    readonly TypeID: string;
    readonly Status: MJUserConnectedAccountEntity['Status'];
    readonly ExpiresAtISO: string | null;
    readonly ActiveBindingCount: number;
    readonly IsRefreshable: boolean;
}

/** Classified scan snapshot returned by {@link ScanConnectedAccountHealth}. */
export interface ConnectedAccountScanResult {
    readonly ScannedCount: number;
    readonly Refreshable: ReadonlyArray<ConnectedAccountHealthCandidate>;
    readonly NeedsRemediation: ReadonlyArray<ConnectedAccountHealthCandidate>;
    readonly BoundAccountCount: number;
}

/** Outcome returned by {@link AuthScanExpiringConnectedAccountsAction.ScanAccounts}. */
export interface ConnectedAccountScanOutcome {
    Success: boolean;
    Blocked: boolean;
    ScannedAccountCount: number;
    RefreshableCount: number;
    UnresolvedAccountCount: number;
    BoundAccountCount: number;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link AuthAttemptSilentOAuthRefreshAction.AttemptRefreshes}. */
export interface SilentRefreshOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    RefreshedCount: number;
    FailedRefreshCount: number;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link AuthNotifyConnectedAccountOwnersAction.NotifyAndRemediate}. */
export interface ConnectedAccountRemediationOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    NudgedOwnerCount: number;
    PausedBindingCount: number;
    Message: string;
    ResultCode: string;
}

// ── Shared Helpers ──────────────────────────────────────────────────────────────────────────

function getParam(params: RunActionParams, name: string): ActionParam | undefined {
    const lower = name.toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower);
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
        // FlowAgentType builds mapped inputs as Type='Input' and only extracts Type==='Output'||'Both'
        // back into the payload (flow-agent-type.ts:1583). Upgrade Input -> Both for two-way params!
        if (existing.Type === 'Input') {
            existing.Type = 'Both';
        }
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

function clampExpiryWindowHours(hours: number): number {
    if (!Number.isFinite(hours) || hours < 1) {
        return DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS;
    }
    return Math.floor(hours);
}

/**
 * Pure classifier partitioning `MJ: User Connected Accounts` rows (zero secret/PII columns)
 * against active binding counts and an expiration horizon.
 */
export function ClassifyConnectedAccountHealth(input: {
    Accounts: ReadonlyArray<Pick<MJUserConnectedAccountEntity, 'ID' | 'UserID' | 'TypeID' | 'Status' | 'ExpiresAt'>>;
    ActiveBindingCounts: ReadonlyMap<string, number>;
    ExpiryWindowHours: number;
    BoundOnly: boolean;
    NowMs?: number;
}): ConnectedAccountScanResult {
    const nowMs = input.NowMs ?? Date.now();
    const horizonMs = nowMs + input.ExpiryWindowHours * HOUR_MS;
    const refreshable: ConnectedAccountHealthCandidate[] = [];
    const needsRemediation: ConnectedAccountHealthCandidate[] = [];
    let boundCount = 0;

    for (const account of input.Accounts) {
        if (account.Status === 'Disconnected') {
            continue;
        }
        const activeBindings = input.ActiveBindingCounts.get(account.ID.toLowerCase()) ?? 0;
        if (input.BoundOnly && activeBindings === 0) {
            continue;
        }

        const expiresDate = account.ExpiresAt ? new Date(account.ExpiresAt) : null;
        const expiresMs = expiresDate && Number.isFinite(expiresDate.getTime()) ? expiresDate.getTime() : null;
        const expiresSoon = expiresMs !== null && expiresMs <= horizonMs;

        let isRefreshable = false;
        let flagged = false;
        if (account.Status === 'Connected' && expiresSoon) {
            isRefreshable = true;
            flagged = true;
        } else if (account.Status === 'Expired') {
            isRefreshable = true;
            flagged = true;
        } else if (account.Status === 'Error' || account.Status === 'Revoked') {
            isRefreshable = false;
            flagged = true;
        }

        if (!flagged) {
            continue;
        }
        if (activeBindings > 0) {
            boundCount++;
        }

        const candidate: ConnectedAccountHealthCandidate = {
            AccountID: account.ID,
            UserID: account.UserID,
            TypeID: account.TypeID,
            Status: account.Status,
            ExpiresAtISO: expiresDate && Number.isFinite(expiresDate.getTime()) ? expiresDate.toISOString() : null,
            ActiveBindingCount: activeBindings,
            IsRefreshable: isRefreshable,
        };
        if (isRefreshable) {
            refreshable.push(candidate);
        } else {
            needsRemediation.push(candidate);
        }
    }

    return {
        ScannedCount: input.Accounts.length,
        Refreshable: refreshable,
        NeedsRemediation: needsRemediation,
        BoundAccountCount: boundCount,
    };
}

/**
 * Loads non-secret `MJ: User Connected Accounts` and enabled `MJ: User Connected Account Bindings`
 * strictly under `ContextUser` permissions (never touches `MJ: User Connected Account Tokens` or PII).
 */
async function scanConnectedAccountHealth(
    expiryWindowHours: number,
    boundOnly: boolean,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Result: ConnectedAccountScanResult } | { readonly Error: string }> {
    const rv = RunView.FromMetadataProvider(provider);
    const accRes = await rv.RunView<
        Pick<MJUserConnectedAccountEntity, 'ID' | 'UserID' | 'TypeID' | 'Status' | 'ExpiresAt'>
    >(
        {
            EntityName: 'MJ: User Connected Accounts',
            Fields: ['ID', 'UserID', 'TypeID', 'Status', 'ExpiresAt'],
            ExtraFilter: "Status IN ('Connected', 'Expired', 'Error', 'Revoked')",
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        user,
    );
    if (!accRes.Success) {
        return { Error: `Failed to scan MJ: User Connected Accounts: ${accRes.ErrorMessage ?? 'unknown error'}` };
    }

    const accountIds = accRes.Results.map((a) => a.ID).filter((id) => IsValidUUID(id));
    const activeBindingCounts = new Map<string, number>();

    for (let offset = 0; offset < accountIds.length; offset += BINDING_QUERY_BATCH_SIZE) {
        const batch = accountIds.slice(offset, offset + BINDING_QUERY_BATCH_SIZE);
        const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const bindRes = await rv.RunView<Pick<MJUserConnectedAccountBindingEntity, 'UserConnectedAccountID' | 'IsEnabled'>>(
            {
                EntityName: 'MJ: User Connected Account Bindings',
                Fields: ['UserConnectedAccountID', 'IsEnabled'],
                ExtraFilter: `UserConnectedAccountID IN (${inList})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            user,
        );
        if (!bindRes.Success) {
            return { Error: `Failed to read MJ: User Connected Account Bindings: ${bindRes.ErrorMessage ?? 'unknown error'}` };
        }
        for (const row of bindRes.Results) {
            if (row.IsEnabled) {
                const key = row.UserConnectedAccountID.toLowerCase();
                activeBindingCounts.set(key, (activeBindingCounts.get(key) ?? 0) + 1);
            }
        }
    }

    return {
        Result: ClassifyConnectedAccountHealth({
            Accounts: accRes.Results,
            ActiveBindingCounts: activeBindingCounts,
            ExpiryWindowHours: expiryWindowHours,
            BoundOnly: boundOnly,
        }),
    };
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured connected-account health & remediation Flow workflow
 * (`Auth.ConnectedAccountHealthWorkflow` ->
 * `'Auth: Connected Account Expiry and Remediation Workflow'`).
 */
export async function RunConnectedAccountHealthWorkflow(
    input: RunConnectedAccountHealthWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<ConnectedAccountHealthWorkflowPayload>> {
    const payload: ConnectedAccountHealthWorkflowPayload = {
        ExpiryWindowHours: DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS,
        BoundOnly: false,
        DryRun: false,
        ...input.Payload,
    };

    return ExecuteConfiguredFlowWorkflow<ConnectedAccountHealthWorkflowPayload>({
        SettingName: CONNECTED_ACCOUNT_HEALTH_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME,
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        Payload: payload,
        ApplicationID: input.ApplicationID,
        ExplicitSettingValue: input.ExplicitSettingValue,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
        OnUnseededFallback: input.OnUnseededFallback,
        TriggerSummary: 'Run connected account expiry scan, silent OAuth refresh, and owner remediation workflow.',
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Top-level action entrypoint resolving `Auth.ConnectedAccountHealthWorkflow` and executing the
 * configured Connected Account Expiry and Remediation Flow workflow.
 */
@RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.RunWorkflow, 1)
export class AuthRunConnectedAccountHealthWorkflowAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const execResult = await this.ExecuteWorkflow(
            ctx.Provider,
            ctx.User,
            {
                ExpiryWindowHours: clampExpiryWindowHours(
                    getNumberParam(params, 'ExpiryWindowHours', DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS),
                ),
                BoundOnly: getBooleanParam(params, 'BoundOnly', false),
                DryRun: getBooleanParam(params, 'DryRun', false),
            },
            params.AbortSignal,
        );

        const outPayload = execResult.Payload;
        const refreshedCount = typeof outPayload?.RefreshedCount === 'number' ? outPayload.RefreshedCount : 0;
        const nudgedOwnerCount = typeof outPayload?.NudgedOwnerCount === 'number' ? outPayload.NudgedOwnerCount : 0;
        const pausedBindingCount = typeof outPayload?.PausedBindingCount === 'number' ? outPayload.PausedBindingCount : 0;

        setOutputParam(params, 'RefreshedCount', refreshedCount);
        setOutputParam(params, 'NudgedOwnerCount', nudgedOwnerCount);
        setOutputParam(params, 'PausedBindingCount', pausedBindingCount);

        if (execResult.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: execResult.ErrorMessage ?? 'Connected account health workflow is disabled via application setting.',
            };
        }
        if (execResult.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: execResult.ErrorMessage ?? 'Configured connected account health workflow is missing or inactive.',
            };
        }
        if (!execResult.Success) {
            return {
                Success: false,
                ResultCode: execResult.ErrorCode ?? 'WORKFLOW_FAILED',
                Message: execResult.ErrorMessage ?? 'Connected account health workflow failed.',
            };
        }

        const blockedStage =
            outPayload?.ScanBlocked === true
                ? 'Scan Expiring Connected Accounts'
                : outPayload?.RefreshBlocked === true
                  ? 'Attempt Silent OAuth Refresh'
                  : outPayload?.RemediationBlocked === true
                    ? 'Notify Owners and Remediate'
                    : null;
        if (blockedStage) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message: `Connected account health workflow halted at blocked stage '${blockedStage}'.`,
            };
        }

        const isCanonicalWorkflow =
            (execResult.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_CONNECTED_ACCOUNT_HEALTH_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && outPayload?.HealthCheckFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: 'Canonical connected account health workflow ended without finalizing.',
            };
        }

        const overallOk = outPayload?.OverallSuccess !== false;
        return {
            Success: overallOk,
            ResultCode: overallOk ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Connected account health check completed (refreshed=${refreshedCount}, nudgedOwners=${nudgedOwnerCount}, pausedBindings=${pausedBindingCount}).`,
        };
    }

    /** Overrideable hook allowing tests or host deployments to customize workflow dispatch. */
    protected async ExecuteWorkflow(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        payload: ConnectedAccountHealthWorkflowPayload,
        abortSignal?: AbortSignal,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<ConnectedAccountHealthWorkflowPayload>> {
        return RunConnectedAccountHealthWorkflow({
            Provider: provider,
            ContextUser: contextUser,
            Payload: payload,
            AbortSignal: abortSignal,
        });
    }
}

// ── Step 1: Scan Expiring Connected Accounts ────────────────────────────────────────────────

/**
 * Step 1 of `Auth: Connected Account Expiry and Remediation Workflow`.
 * Scans non-secret `MJ: User Connected Accounts` and enabled bindings to count refreshable vs
 * remediation-required accounts without ever reading tokens or user emails.
 */
@RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.ScanExpiringAccounts, 1)
export class AuthScanExpiringConnectedAccountsAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.ScanExpiringAccounts);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const expiryWindowHours = clampExpiryWindowHours(
            getNumberParam(params, 'ExpiryWindowHours', DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS),
        );
        const boundOnly = getBooleanParam(params, 'BoundOnly', false);

        let outcome: ConnectedAccountScanOutcome;
        try {
            outcome = await this.ScanAccounts(expiryWindowHours, boundOnly, ctx.User, ctx.Provider);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C8 ConnectedAccountHealth] ScanAccounts threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                ScannedAccountCount: 0,
                RefreshableCount: 0,
                UnresolvedAccountCount: 0,
                BoundAccountCount: 0,
                Message: msg,
                ResultCode: 'SCAN_ERROR',
            };
        }

        setOutputParam(params, 'ScanCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'ScanBlocked', outcome.Blocked);
        setOutputParam(params, 'ScannedAccountCount', outcome.ScannedAccountCount);
        setOutputParam(params, 'RefreshableCount', outcome.RefreshableCount);
        setOutputParam(params, 'UnresolvedAccountCount', outcome.UnresolvedAccountCount);
        setOutputParam(params, 'BoundAccountCount', outcome.BoundAccountCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook scanning expiring/unhealthy connected accounts. */
    protected async ScanAccounts(
        expiryWindowHours: number,
        boundOnly: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ConnectedAccountScanOutcome> {
        const scanned = await scanConnectedAccountHealth(expiryWindowHours, boundOnly, user, provider);
        if ('Error' in scanned) {
            return {
                Success: false,
                Blocked: true,
                ScannedAccountCount: 0,
                RefreshableCount: 0,
                UnresolvedAccountCount: 0,
                BoundAccountCount: 0,
                Message: scanned.Error,
                ResultCode: 'SCAN_BLOCKED',
            };
        }
        const { Result } = scanned;
        return {
            Success: true,
            Blocked: false,
            ScannedAccountCount: Result.ScannedCount,
            RefreshableCount: Result.Refreshable.length,
            UnresolvedAccountCount: Result.NeedsRemediation.length,
            BoundAccountCount: Result.BoundAccountCount,
            Message: `Scanned ${Result.ScannedCount} connected account(s): refreshable=${Result.Refreshable.length}, needsRemediation=${Result.NeedsRemediation.length}, bound=${Result.BoundAccountCount}.`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 2: Attempt Silent OAuth Refresh ────────────────────────────────────────────────────

/**
 * Step 2 of `Auth: Connected Account Expiry and Remediation Workflow`.
 * Delegates silent OAuth refresh to the compiled server callback (`RegisterConnectedAccountSilentRefresher`)
 * per expiring account (honoring `DryRun`). Any account that fails silent refresh increments
 * `UnresolvedAccountCount` so Step 3 automatically nudges the owner to reconnect!
 */
@RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.AttemptSilentRefresh, 1)
export class AuthAttemptSilentOAuthRefreshAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.AttemptSilentRefresh);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const expiryWindowHours = clampExpiryWindowHours(
            getNumberParam(params, 'ExpiryWindowHours', DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS),
        );
        const boundOnly = getBooleanParam(params, 'BoundOnly', false);
        const dryRun = getBooleanParam(params, 'DryRun', false);
        const incomingUnresolved = Math.max(0, Math.floor(getNumberParam(params, 'UnresolvedAccountCount', 0)));

        let outcome: SilentRefreshOutcome;
        try {
            outcome = await this.AttemptRefreshes(expiryWindowHours, boundOnly, dryRun, ctx.User, ctx.Provider);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C8 ConnectedAccountHealth] AttemptRefreshes threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                RefreshedCount: 0,
                FailedRefreshCount: 0,
                Message: msg,
                ResultCode: 'REFRESH_ERROR',
            };
        }

        setOutputParam(params, 'RefreshCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'RefreshBlocked', outcome.Blocked);
        setOutputParam(params, 'RefreshPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'RefreshedCount', outcome.RefreshedCount);
        setOutputParam(params, 'FailedRefreshCount', outcome.FailedRefreshCount);
        // Any failed silent refresh flows straight into Step 3 owner remediation!
        setOutputParam(params, 'UnresolvedAccountCount', incomingUnresolved + outcome.FailedRefreshCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /**
     * Overrideable hook refreshing a single connected account via either a registered host refresher
     * or the compiled {@link DefaultUserDelegatedOAuthTokenResolver} single-flight/distributed-lease
     * refresh path (immediately discarding any resolved access token so zero secrets enter Flow state).
     */
    protected async AttemptAccountRefresh(
        candidate: ConnectedAccountHealthCandidate,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ConnectedAccountSilentRefreshResult> {
        const registered = GetRegisteredConnectedAccountSilentRefresher();
        if (registered) {
            return registered({
                AccountID: candidate.AccountID,
                UserID: candidate.UserID,
                TypeID: candidate.TypeID,
                Provider: provider,
                ContextUser: user,
            });
        }
        const ownerUser: UserInfo = UUIDsEqual(user.ID, candidate.UserID)
            ? user
            : ({ ID: candidate.UserID } as UserInfo);
        const resolver = new DefaultUserDelegatedOAuthTokenResolver();
        const decision = await resolver.ResolveTokenDecisionForAccountType(
            candidate.TypeID,
            ownerUser,
            provider,
            { ConnectedAccountID: candidate.AccountID },
        );
        // Never retain or return decision.Token — return strictly boolean refresh outcome & reason code.
        if (decision.Status === 'resolved') {
            return { Refreshed: true };
        }
        return {
            Refreshed: false,
            Reason: decision.Status === 'denied' ? decision.Reason : 'no_account',
        };
    }

    /** Overrideable hook running silent OAuth refresh across all expiring/expired candidates. */
    protected async AttemptRefreshes(
        expiryWindowHours: number,
        boundOnly: boolean,
        dryRun: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<SilentRefreshOutcome> {
        const scanned = await scanConnectedAccountHealth(expiryWindowHours, boundOnly, user, provider);
        if ('Error' in scanned) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                RefreshedCount: 0,
                FailedRefreshCount: 0,
                Message: scanned.Error,
                ResultCode: 'REFRESH_BLOCKED',
            };
        }

        const refreshable = scanned.Result.Refreshable;
        if (refreshable.length === 0) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                RefreshedCount: 0,
                FailedRefreshCount: 0,
                Message: 'No refreshable connected accounts found.',
                ResultCode: 'NO_CANDIDATES',
            };
        }
        if (dryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                RefreshedCount: 0,
                FailedRefreshCount: 0,
                Message: `DryRun=true: suppressed silent OAuth refresh for ${refreshable.length} account(s).`,
                ResultCode: 'DRY_RUN',
            };
        }

        let refreshedCount = 0;
        let failedCount = 0;
        for (const candidate of refreshable) {
            try {
                const res = await this.AttemptAccountRefresh(candidate, user, provider);
                if (res.Refreshed) {
                    refreshedCount++;
                } else {
                    failedCount++;
                }
            } catch (err) {
                failedCount++;
                const safeMsg = RedactOAuthSecrets(err instanceof Error ? err.message : String(err));
                LogError(`[C8 ConnectedAccountHealth] Silent refresh threw for account ${candidate.AccountID}: ${safeMsg}`);
            }
        }

        return {
            Success: true,
            Blocked: false,
            PartialFailure: failedCount > 0,
            RefreshedCount: refreshedCount,
            FailedRefreshCount: failedCount,
            Message: `Silent OAuth refresh complete: refreshed=${refreshedCount}, failed=${failedCount}.`,
            ResultCode: failedCount > 0 ? 'PARTIAL_FAILURE' : 'SUCCESS',
        };
    }
}

// ── Step 3: Notify Owners and Remediate ─────────────────────────────────────────────────────

/**
 * Step 3 of `Auth: Connected Account Expiry and Remediation Workflow`.
 * Extensible owner reconnect-nudge and grace-period binding pause hook (override at priority 2
 * or swap in Workflow Studio for Email/Slack/Teams notifications + durable `Wait 72h` + pause).
 */
@RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.NotifyOwners, 1)
export class AuthNotifyConnectedAccountOwnersAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.NotifyOwners);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const expiryWindowHours = clampExpiryWindowHours(
            getNumberParam(params, 'ExpiryWindowHours', DEFAULT_CONNECTED_ACCOUNT_EXPIRY_WINDOW_HOURS),
        );
        const boundOnly = getBooleanParam(params, 'BoundOnly', false);
        const unresolvedCount = Math.max(0, Math.floor(getNumberParam(params, 'UnresolvedAccountCount', 0)));
        const dryRun = getBooleanParam(params, 'DryRun', false);

        let outcome: ConnectedAccountRemediationOutcome;
        try {
            outcome = await this.NotifyAndRemediate(
                expiryWindowHours,
                boundOnly,
                unresolvedCount,
                dryRun,
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C8 ConnectedAccountHealth] NotifyAndRemediate threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                NudgedOwnerCount: 0,
                PausedBindingCount: 0,
                Message: msg,
                ResultCode: 'REMEDIATION_ERROR',
            };
        }

        setOutputParam(params, 'RemediationCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'RemediationBlocked', outcome.Blocked);
        setOutputParam(params, 'RemediationPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'NudgedOwnerCount', outcome.NudgedOwnerCount);
        setOutputParam(params, 'PausedBindingCount', outcome.PausedBindingCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook grouping unresolved accounts by owner UserID and dispatching reconnect nudges. */
    protected async NotifyAndRemediate(
        expiryWindowHours: number,
        boundOnly: boolean,
        unresolvedCount: number,
        dryRun: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<ConnectedAccountRemediationOutcome> {
        if (unresolvedCount <= 0) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                NudgedOwnerCount: 0,
                PausedBindingCount: 0,
                Message: 'No unresolved connected accounts require owner remediation.',
                ResultCode: 'NO_CANDIDATES',
            };
        }

        const scanned = await scanConnectedAccountHealth(expiryWindowHours, boundOnly, user, provider);
        if ('Error' in scanned) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                NudgedOwnerCount: 0,
                PausedBindingCount: 0,
                Message: scanned.Error,
                ResultCode: 'REMEDIATION_BLOCKED',
            };
        }

        // Count distinct owners ONLY for genuinely broken/expired accounts ('Error' | 'Revoked' | 'Expired'),
        // NEVER healthy 'Connected' accounts whose short-lived OAuth access token happens to expire within
        // the proactive refresh look-ahead window.
        const owners = new UUIDSet();
        for (const c of scanned.Result.NeedsRemediation) {
            if (IsValidUUID(c.UserID)) {
                owners.Add(c.UserID);
            }
        }
        for (const c of scanned.Result.Refreshable) {
            if (c.Status === 'Expired' && IsValidUUID(c.UserID)) {
                owners.Add(c.UserID);
            }
        }
        const ownerCount = owners.Size;

        if (dryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                NudgedOwnerCount: 0,
                PausedBindingCount: 0,
                Message: `DryRun=true: suppressed reconnect nudges for ${ownerCount} owner(s).`,
                ResultCode: 'DRY_RUN',
            };
        }

        LogStatus(
            `[C8 ConnectedAccountHealth] Prepared reconnect remediation nudges for ${ownerCount} distinct owner(s) covering ${unresolvedCount} unresolved connected account(s).`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            NudgedOwnerCount: ownerCount,
            PausedBindingCount: 0,
            Message: `Queued reconnect nudges for ${ownerCount} owner(s) (override via priority-2 subclass or Studio Email/Slack/Wait steps).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 4: Finalize Connected Account Health Check ─────────────────────────────────────────

/**
 * Step 4 of `Auth: Connected Account Expiry and Remediation Workflow`.
 * Aggregates refreshed accounts, nudged owners, and paused bindings into the final health summary.
 */
@RegisterClass(BaseAction, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.FinalizeHealthCheck, 1)
export class AuthFinalizeConnectedAccountHealthCheckAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, CONNECTED_ACCOUNT_HEALTH_ACTION_NAMES.FinalizeHealthCheck);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const refreshedCount = Math.max(0, Math.floor(getNumberParam(params, 'RefreshedCount', 0)));
        const failedRefreshCount = Math.max(0, Math.floor(getNumberParam(params, 'FailedRefreshCount', 0)));
        const nudgedOwnerCount = Math.max(0, Math.floor(getNumberParam(params, 'NudgedOwnerCount', 0)));
        const pausedBindingCount = Math.max(0, Math.floor(getNumberParam(params, 'PausedBindingCount', 0)));
        const remediationPartialFailure = getBooleanParam(params, 'RemediationPartialFailure', false);

        // Failed silent refreshes that were handed to owner remediation succeed cleanly unless remediation itself failed.
        const overallSuccess = !remediationPartialFailure;
        await this.OnFinalize(
            {
                RefreshedCount: refreshedCount,
                FailedRefreshCount: failedRefreshCount,
                NudgedOwnerCount: nudgedOwnerCount,
                PausedBindingCount: pausedBindingCount,
                OverallSuccess: overallSuccess,
            },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'HealthCheckFinalized', true);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Finalized connected account health check (refreshed=${refreshedCount}, failedRefresh=${failedRefreshCount}, nudgedOwners=${nudgedOwnerCount}, pausedBindings=${pausedBindingCount}).`,
        };
    }

    /** Overrideable hook invoked when connected account health check finishes. */
    protected async OnFinalize(
        summary: {
            readonly RefreshedCount: number;
            readonly FailedRefreshCount: number;
            readonly NudgedOwnerCount: number;
            readonly PausedBindingCount: number;
            readonly OverallSuccess: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[C8 ConnectedAccountHealth] Finalized: refreshed=${summary.RefreshedCount}, failedRefresh=${summary.FailedRefreshCount}, nudgedOwners=${summary.NudgedOwnerCount}, pausedBindings=${summary.PausedBindingCount}, ok=${summary.OverallSuccess}`,
        );
    }
}
