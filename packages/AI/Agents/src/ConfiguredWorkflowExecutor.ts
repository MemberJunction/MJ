/**
 * @fileoverview Reusable org-pluggable Flow workflow execution helper shared across MJ Core
 * dogfood workflows (`C3`–`C8` and downstream OpenApps).
 *
 * Bridges {@link ResolveConfiguredWorkflow} (app-scoped `MJ: Application Settings` -> global
 * setting -> canonical name fallback) to real {@link AgentRunner.RunAgent} execution with
 * uniform fail-closed misconfiguration handling, explicit disable opt-out, cooperative
 * `AbortSignal` checking, and explicit unseeded fallback only when the canonical shipped
 * workflow has not been seeded yet.
 *
 * @module @memberjunction/ai-agents
 */

import { LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { ExecuteAgentParams, ExecuteAgentResult } from '@memberjunction/ai-core-plus';
import { AgentRunner } from './AgentRunner';
import type { FlowAgentExecuteParams } from './agent-types/flow-agent-type';
import {
    ResolveConfiguredWorkflow,
    type ConfiguredWorkflowResolutionErrorCode,
    type ConfiguredWorkflowResolutionSource,
    type ResolveConfiguredWorkflowResult,
} from './ConfiguredWorkflowResolver';

/** Optional custom runner signature used for dependency injection or deterministic testing. */
export type ConfiguredFlowAgentRunner<TPayload extends Record<string, unknown>> = (
    params: ExecuteAgentParams<Record<string, unknown>, TPayload>,
) => Promise<ExecuteAgentResult<TPayload>>;

/** Options accepted by {@link ExecuteConfiguredFlowWorkflow}. */
export interface ExecuteConfiguredFlowWorkflowOptions<
    TPayload extends Record<string, unknown>,
    TFallbackResult = TPayload,
> {
    /** Request- or execution-scoped metadata/data provider. */
    Provider: IMetadataProvider;
    /** Authenticated acting user context. */
    ContextUser: UserInfo;
    /** `MJ: Application Settings.Name` key (e.g. `'KnowledgeHub.IngestionWorkflow'`). */
    SettingName: string;
    /** Canonical shipped Flow agent name used when the application setting is unset/blank. */
    DefaultWorkflowName: string;
    /** Optional `MJ: Applications.ID` checked before global (`ApplicationID IS NULL`) setting. */
    ApplicationID?: string | null;
    /** Optional `MJ: Applications.Name` resolved to `ApplicationID` when `ApplicationID` is omitted. */
    ApplicationName?: string | null;
    /** Optional pre-resolved setting override (bypasses `MJ: Application Settings` lookup when non-undefined). */
    ExplicitSettingValue?: string | null;
    /** Typed initial payload passed to the Flow workflow as `data`. */
    Payload: TPayload;
    /** Concise non-sensitive trigger message recorded in the Flow run's initial conversation turn. */
    TriggerSummary?: string;
    /** Optional cooperative cancellation signal checked before resolution and passed to `AgentRunner`. */
    AbortSignal?: AbortSignal;
    /** Optional custom runner override; defaults to `new AgentRunner().RunAgent(...)`. */
    RunAgent?: ConfiguredFlowAgentRunner<TPayload>;
    /**
     * Optional fallback invoked ONLY when `ErrorCode === 'CANONICAL_WORKFLOW_NOT_FOUND'` (e.g.
     * an unseeded test database). NEVER invoked when `IsMisconfigured === true` or
     * `DisabledBySetting === true`.
     */
    OnUnseededFallback?: () => Promise<TFallbackResult>;
}

/** Machine-readable failure/skip code returned by {@link ExecuteConfiguredFlowWorkflow}. */
export type ExecuteConfiguredFlowWorkflowErrorCode =
    | ConfiguredWorkflowResolutionErrorCode
    | 'WORKFLOW_EXECUTION_FAILED'
    | 'CANCELLED';

/** Structured execution outcome returned by {@link ExecuteConfiguredFlowWorkflow}. */
export interface ExecuteConfiguredFlowWorkflowResult<
    TPayload extends Record<string, unknown>,
    TFallbackResult = TPayload,
> {
    /** `true` when the workflow (or explicit opt-out / unseeded fallback) succeeded. */
    Success: boolean;
    /** `true` when either the resolved Flow workflow or the unseeded fallback actually ran. */
    Executed: boolean;
    /** `true` when the org explicitly opted out via `'disabled'`, `'none'`, or `'off'`. */
    DisabledBySetting: boolean;
    /** `true` when an org setting pointed to a missing, inactive, or non-Flow agent (fail-closed). */
    IsMisconfigured: boolean;
    /** `true` when the canonical workflow was unseeded and `OnUnseededFallback` ran. */
    FallbackUsed: boolean;
    /** Resolved workflow agent ID when a Flow workflow ran. */
    WorkflowAgentID?: string;
    /** Resolved workflow agent name when a Flow workflow ran. */
    WorkflowAgentName?: string;
    /** Lookup tier that resolved the workflow agent. */
    ResolutionSource?: ConfiguredWorkflowResolutionSource;
    /** `MJ: AI Agent Runs.ID` produced by `AgentRunner`, when available. */
    AgentRunID?: string;
    /** Final typed payload returned by the Flow workflow. */
    Payload?: TPayload;
    /** Result produced by `OnUnseededFallback` when `FallbackUsed === true`. */
    FallbackResult?: TFallbackResult;
    /** Diagnostic code on skip, cancellation, misconfiguration, or failure. */
    ErrorCode?: ExecuteConfiguredFlowWorkflowErrorCode;
    /** Diagnostic message on skip, cancellation, misconfiguration, or failure. */
    ErrorMessage?: string;
    /** Underlying workflow resolution details. */
    Resolution?: ResolveConfiguredWorkflowResult;
}

/**
 * Resolves an `MJ: Applications.ID` by case-insensitive name using the provider's cached
 * `Applications` metadata first and falling back to a single-row `RunView` when absent.
 */
export async function ResolveApplicationIdByName(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    applicationName: string,
): Promise<string | null> {
    const trimmed = applicationName.trim();
    if (!trimmed) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    const cached = provider.Applications?.find(
        (app) => (app.Name ?? '').trim().toLowerCase() === lower,
    );
    if (cached?.ID) {
        return cached.ID;
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Applications',
                Fields: ['ID'],
                ExtraFilter: `LOWER([Name]) = '${EscapeSQLString(lower)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (res.Success && res.Results.length > 0 && res.Results[0].ID) {
            return res.Results[0].ID;
        }
    } catch {
        // Non-fatal: app-scoped lookup degrades cleanly to global setting.
    }
    return null;
}

/**
 * Resolves and executes an org-pluggable MJ `Flow` workflow configured via
 * `MJ: Application Settings` (falling back to `DefaultWorkflowName`).
 */
export async function ExecuteConfiguredFlowWorkflow<
    TPayload extends Record<string, unknown>,
    TFallbackResult = TPayload,
>(
    options: ExecuteConfiguredFlowWorkflowOptions<TPayload, TFallbackResult>,
): Promise<ExecuteConfiguredFlowWorkflowResult<TPayload, TFallbackResult>> {
    if (options.AbortSignal?.aborted) {
        return {
            Success: false,
            Executed: false,
            DisabledBySetting: false,
            IsMisconfigured: false,
            FallbackUsed: false,
            ErrorCode: 'CANCELLED',
            ErrorMessage: `Workflow '${options.DefaultWorkflowName}' cancelled before execution.`,
        };
    }

    const applicationId =
        options.ApplicationID !== undefined
            ? options.ApplicationID
            : options.ApplicationName
                ? await ResolveApplicationIdByName(options.Provider, options.ContextUser, options.ApplicationName)
                : null;

    const resolution = await ResolveConfiguredWorkflow({
        Provider: options.Provider,
        ContextUser: options.ContextUser,
        SettingName: options.SettingName,
        ApplicationID: applicationId,
        DefaultWorkflowName: options.DefaultWorkflowName,
        AllowExplicitDisable: true,
        ExplicitSettingValue: options.ExplicitSettingValue,
        RequiredAgentTypeName: 'Flow',
    });

    if (resolution.DisabledBySetting) {
        LogStatus(
            `Configured workflow '${options.SettingName}' explicitly disabled via setting ('${resolution.ConfiguredSettingValue ?? ''}').`,
        );
        return {
            Success: true,
            Executed: false,
            DisabledBySetting: true,
            IsMisconfigured: false,
            FallbackUsed: false,
            ErrorCode: 'WORKFLOW_DISABLED_BY_SETTING',
            ErrorMessage: resolution.ErrorMessage,
            Resolution: resolution,
        };
    }

    if (resolution.IsMisconfigured) {
        const msg =
            resolution.ErrorMessage ??
            `Configured workflow setting '${options.SettingName}' is misconfigured.`;
        LogError(msg);
        return {
            Success: false,
            Executed: false,
            DisabledBySetting: false,
            IsMisconfigured: true,
            FallbackUsed: false,
            ErrorCode: resolution.ErrorCode ?? 'SETTING_WORKFLOW_NOT_FOUND',
            ErrorMessage: msg,
            Resolution: resolution,
        };
    }

    if (!resolution.Found || !resolution.Agent) {
        if (resolution.ErrorCode === 'CANONICAL_WORKFLOW_NOT_FOUND' && options.OnUnseededFallback) {
            try {
                const fallbackResult = await options.OnUnseededFallback();
                return {
                    Success: true,
                    Executed: true,
                    DisabledBySetting: false,
                    IsMisconfigured: false,
                    FallbackUsed: true,
                    FallbackResult: fallbackResult,
                    Resolution: resolution,
                };
            } catch (fallbackErr: unknown) {
                const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
                LogError(`Unseeded fallback for '${options.DefaultWorkflowName}' failed: ${msg}`);
                return {
                    Success: false,
                    Executed: true,
                    DisabledBySetting: false,
                    IsMisconfigured: false,
                    FallbackUsed: true,
                    ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
                    ErrorMessage: msg,
                    Resolution: resolution,
                };
            }
        }

        const msg =
            resolution.ErrorMessage ??
            `Unable to resolve workflow '${options.DefaultWorkflowName}' (${resolution.ErrorCode ?? 'UNKNOWN'}).`;
        LogError(msg);
        return {
            Success: false,
            Executed: false,
            DisabledBySetting: false,
            IsMisconfigured: false,
            FallbackUsed: false,
            ErrorCode: resolution.ErrorCode ?? 'WORKFLOW_LOOKUP_FAILED',
            ErrorMessage: msg,
            Resolution: resolution,
        };
    }

    if (options.AbortSignal?.aborted) {
        return {
            Success: false,
            Executed: false,
            DisabledBySetting: false,
            IsMisconfigured: false,
            FallbackUsed: false,
            WorkflowAgentID: resolution.Agent.ID,
            WorkflowAgentName: resolution.Agent.Name,
            ResolutionSource: resolution.Source,
            ErrorCode: 'CANCELLED',
            ErrorMessage: `Workflow '${resolution.Agent.Name}' cancelled before AgentRunner start.`,
            Resolution: resolution,
        };
    }

    const flowParams: FlowAgentExecuteParams = {
        executionMode: 'inRun',
    };
    const executeParams: ExecuteAgentParams<Record<string, unknown>, TPayload> = {
        agent: resolution.Agent,
        conversationMessages: [
            {
                role: 'user',
                content:
                    options.TriggerSummary ??
                    `Execute configured workflow '${resolution.Agent.Name}'.`,
            },
        ],
        contextUser: options.ContextUser,
        provider: options.Provider,
        payload: options.Payload,
        disableDataPreloading: true,
        cancellationToken: options.AbortSignal,
        fastConvergenceJudgeEvaluator: async () => ({
            Converging: true,
            Reason: 'Deterministic Flow workflow (LLM convergence judge disabled).',
            LatencyMs: 0,
            TimedOut: false,
            UsedFallback: false,
            Source: 'Fallback',
            TokensUsed: 0,
            CostUsd: 0,
        }),
        agentTypeParams: flowParams,
    };

    try {
        const agentResult = options.RunAgent
            ? await options.RunAgent(executeParams)
            : await new AgentRunner(options.Provider).RunAgent<Record<string, unknown>, TPayload>(executeParams);

        const finalPayload = (agentResult.payload ?? options.Payload) as TPayload;
        const agentRunId = agentResult.agentRun?.ID;

        if (!agentResult.success) {
            return {
                Success: false,
                Executed: true,
                DisabledBySetting: false,
                IsMisconfigured: false,
                FallbackUsed: false,
                WorkflowAgentID: resolution.Agent.ID,
                WorkflowAgentName: resolution.Agent.Name,
                ResolutionSource: resolution.Source,
                AgentRunID: agentRunId,
                Payload: finalPayload,
                ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
                ErrorMessage:
                    agentResult.agentRun?.ErrorMessage ??
                    `Workflow '${resolution.Agent.Name}' did not succeed.`,
                Resolution: resolution,
            };
        }

        return {
            Success: true,
            Executed: true,
            DisabledBySetting: false,
            IsMisconfigured: false,
            FallbackUsed: false,
            WorkflowAgentID: resolution.Agent.ID,
            WorkflowAgentName: resolution.Agent.Name,
            ResolutionSource: resolution.Source,
            AgentRunID: agentRunId,
            Payload: finalPayload,
            Resolution: resolution,
        };
    } catch (runErr: unknown) {
        const msg = runErr instanceof Error ? runErr.message : String(runErr);
        LogError(`Configured workflow '${resolution.Agent.Name}' threw during execution: ${msg}`);
        return {
            Success: false,
            Executed: true,
            DisabledBySetting: false,
            IsMisconfigured: false,
            FallbackUsed: false,
            WorkflowAgentID: resolution.Agent.ID,
            WorkflowAgentName: resolution.Agent.Name,
            ResolutionSource: resolution.Source,
            ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
            ErrorMessage: msg,
            Resolution: resolution,
        };
    }
}
