/**
 * @fileoverview Org-pluggable workflow resolver and executor bridging `Run Agent Learning Cycle`
 * (and scheduled jobs) to the configured MJ Flow workflow
 * (`AgentLearning.CycleWorkflow` -> `'Agent Learning: Canon Cycle Workflow'`).
 *
 * Follows the exact same resolution, fail-closed validation, privacy-safe payload, and unseeded
 * fallback contract established in Pilot 1 (`Inbox.TriageWorkflow`).
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import {
    LogError,
    LogStatus,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AgentRunner } from '../AgentRunner';
import type { FlowAgentExecuteParams } from '../agent-types/flow-agent-type';
import { ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    ResolveConfiguredWorkflow,
    type ResolveConfiguredWorkflowResult,
} from '../ConfiguredWorkflowResolver';
import {
    ExecuteUnseededCanonLearningCycleSteps,
    PushUniqueWorkflowError,
    ResolveWorkflowHardBlockError,
} from './CanonLearningCycleFallbackExecutor';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    RunInCanonLearningCycleWorkflowScope,
    type CanonLearningCycleAuthorizedTargets,
} from './CanonLearningCycleWorkflowScope';
import type {
    CanonLearningCycleTriggerSource,
    CanonLearningCycleWorkflowPayload,
    CanonLearningCycleWorkflowRunInput,
    CanonLearningCycleWorkflowRunResult,
    CanonLearningCycleWorkflowRunner,
    CanonLearningCycleWorkflowRuntimeState,
    NormalizedCanonLearningCycleFlags,
} from './CanonLearningCycleWorkflowTypes';

/** Global `MJ: Application Settings.Name` pointing Agent Learning cycles at a custom or shipped Flow workflow. */
export const AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME = 'AgentLearning.CycleWorkflow';

/** Canonical shipped Flow workflow agent name used when `AgentLearning.CycleWorkflow` is unset or blank. */
export const DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME = 'Agent Learning: Canon Cycle Workflow';

const KNOWLEDGE_HUB_APPLICATION_NAME = 'Knowledge Hub';
const SCHEDULED_CYCLE_SAFETY_DEADLINE_MS = 55 * 60_000; // Bounds daily scheduled runs to 55 minutes so runs do not pile up (Opus R4-L18 / R5-L7)

const activeScheduledCyclesByScopeKey = new Set<string>();
const scheduledProviderIds = new WeakMap<IMetadataProvider, number>();
let nextScheduledProviderId = 1;

function resolveScheduledCycleScopeKey(input: CanonLearningCycleWorkflowRunInput): string {
    const provider = input.Provider;
    const connStr = (provider as { InstanceConnectionString?: string | null }).InstanceConnectionString?.trim();
    let dbKey: string;
    if (connStr && connStr.length > 0) {
        dbKey = `conn:${connStr}`;
    } else {
        let id = scheduledProviderIds.get(provider);
        if (!id) {
            id = nextScheduledProviderId++;
            scheduledProviderIds.set(provider, id);
        }
        dbKey = `prov:${id}`;
    }
    // Opus R5-M9: Scope overlap lock by (DB, Agent, Company, Graph) so independent per-agent
    // or per-graph scheduled jobs never skip each other!
    const agentScope = (input.AgentID?.trim() || input.AgentName?.trim() || '*').toLowerCase();
    const companyScope = (input.CompanyID?.trim() || '*').toLowerCase();
    const graphScope = (input.GraphName?.trim() || '*').toLowerCase();
    return `${dbKey}::agent:${agentScope}::company:${companyScope}::graph:${graphScope}`;
}

/**
 * Checks durable `MJ: AI Agent Runs` for an active `Running` scheduled execution of the same
 * workflow agent within the 55-minute safety window so separate worker processes also skip
 * overlapping unscoped scheduled cycles cleanly (Astra R5-M2).
 */
async function hasActiveExternalScheduledWorkflowRun(
    workflowAgentId: string,
    input: CanonLearningCycleWorkflowRunInput,
): Promise<boolean> {
    if (!input.Provider.EntityByName?.('MJ: AI Agent Runs')) {
        return false;
    }
    // Only apply DB-wide agent run overlap check when unscoped (both AgentID/AgentName and GraphName omitted)
    // so distinct per-agent or per-graph scheduled jobs can execute concurrently across workers.
    if (input.AgentID?.trim() || input.AgentName?.trim() || input.GraphName?.trim()) {
        return false;
    }
    try {
        const cutoffMs = Date.now() - SCHEDULED_CYCLE_SAFETY_DEADLINE_MS;
        const cutoffIso = new Date(cutoffMs).toISOString();
        const targetCompanyId = input.CompanyID?.trim() || null;
        // Opus R12-M8: Partition cross-worker overlap check by CompanyID AND count only Scheduled runs.
        const companyClause = targetCompanyId
            ? ` AND [CompanyID] = '${EscapeSQLString(targetCompanyId)}'`
            : ' AND [CompanyID] IS NULL';
        const res = await RunView.FromMetadataProvider(input.Provider).RunView<{
            ID: string;
            CompanyID?: string | null;
            StartingPayload?: string | null;
            Status?: string | null;
            StartedAt?: Date | string | null;
        }>(
            {
                EntityName: 'MJ: AI Agent Runs',
                Fields: ['ID', 'CompanyID', 'StartingPayload', 'Status', 'StartedAt'],
                ExtraFilter:
                    `[AgentID] = '${EscapeSQLString(workflowAgentId)}' AND [Status] = 'Running'` +
                    ` AND [StartedAt] >= '${EscapeSQLString(cutoffIso)}'${companyClause}`,
                IgnoreMaxRows: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            input.User,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return false;
        }
        return res.Results.some((row) => {
            if (row.Status && row.Status !== 'Running') return false;
            if (row.StartedAt != null) {
                const ms = new Date(row.StartedAt).getTime();
                if (Number.isFinite(ms) && ms < cutoffMs) return false;
            }
            const rowCompany = row.CompanyID?.trim() || null;
            if (targetCompanyId) {
                if (!rowCompany || !UUIDsEqual(rowCompany, targetCompanyId)) return false;
            } else if (rowCompany) {
                return false;
            }
            // Astra R13-L3: Require affirmative TriggerSource === 'Scheduled' evidence so an
            // unmarked or manual run never suppresses scheduled learning work.
            if (typeof row.StartingPayload === 'string' && row.StartingPayload.trim().length > 0) {
                try {
                    const parsed = JSON.parse(row.StartingPayload) as { TriggerSource?: unknown };
                    if (typeof parsed.TriggerSource === 'string' && parsed.TriggerSource.trim().length > 0) {
                        return parsed.TriggerSource.trim().toLowerCase() === 'scheduled';
                    }
                    return false;
                } catch {
                    return /"TriggerSource"\s*:\s*"Scheduled"/i.test(row.StartingPayload);
                }
            }
            return false;
        });
    } catch {
        return false;
    }
}

function resolveKnowledgeHubApplicationId(provider: IMetadataProvider): string | null {
    const apps = (provider as { Applications?: readonly { readonly ID?: string; readonly Name?: string }[] }).Applications;
    if (!Array.isArray(apps)) {
        return null;
    }
    const match = apps.find((a) => (a.Name ?? '').trim().toLowerCase() === KNOWLEDGE_HUB_APPLICATION_NAME.toLowerCase());
    return match?.ID?.trim() || null;
}

/** Optional overrides accepted by {@link ResolveAgentLearningCycleWorkflow}. */
export interface ResolveAgentLearningCycleWorkflowOptions {
    readonly ApplicationID?: string | null;
    readonly ExplicitSettingValue?: string | null;
}

/**
 * Resolve the active Flow workflow agent used for Agent Learning Canon Cycles:
 * 1. Global/app-scoped `MJ: Application Settings` (`AgentLearning.CycleWorkflow` — UUID or Name)
 * 2. Canonical fallback `'Agent Learning: Canon Cycle Workflow'`
 * 3. Validates `Status === 'Active'` and surfaces misconfigured custom settings loudly.
 */
export async function ResolveAgentLearningCycleWorkflow(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    options?: ResolveAgentLearningCycleWorkflowOptions,
): Promise<ResolveConfiguredWorkflowResult> {
    // Opus R4-M10: Auto-resolve the Knowledge Hub ApplicationID when callers omit it so app-scoped
    // AgentLearning.CycleWorkflow settings (including 'disabled') take effect in production.
    const resolvedApplicationId = options?.ApplicationID?.trim() || resolveKnowledgeHubApplicationId(provider);
    return ResolveConfiguredWorkflow({
        Provider: provider,
        ContextUser: contextUser,
        SettingName: AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME,
        ApplicationID: resolvedApplicationId,
        DefaultWorkflowName: DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
        AllowExplicitDisable: true,
        ExplicitSettingValue: options?.ExplicitSettingValue,
        RequiredAgentTypeName: 'Flow',
    });
}

/**
 * Normalizes stage control flags consistently across both the orchestrator action and workflow
 * runner, preserving Decision A64 / Finding 1198 replay-only semantics (a replay request does not
 * implicitly trigger memory sync, dreaming, batch AI review, auto-promotion, or provisional expiry
 * unless explicitly set) and enabling autonomous org-wide dreaming on `'Scheduled'` cycles.
 */
export function NormalizeCanonLearningCycleWorkflowFlags(
    input: Pick<
        CanonLearningCycleWorkflowRunInput,
        | 'TriggerSource'
        | 'AgentID'
        | 'AgentName'
        | 'RunMemoryConsolidation'
        | 'RunDreaming'
        | 'RunAIReview'
        | 'AutoPromote'
        | 'RunCounterfactualReplay'
        | 'RunProvisionalExpiry'
        | 'DryRun'
        | 'NotifyStewards'
    >,
): NormalizedCanonLearningCycleFlags {
    const hasDreamingTarget = Boolean(input.AgentID?.trim() || input.AgentName?.trim());
    const isScheduled = input.TriggerSource === 'Scheduled';
    const runCounterfactualReplay = input.RunCounterfactualReplay === true;
    const dryRun = input.DryRun === true;
    const runMemoryConsolidation =
        dryRun
            ? false
            : runCounterfactualReplay
              ? input.RunMemoryConsolidation === true
              : input.RunMemoryConsolidation ?? true;
    const runDreaming =
        input.RunDreaming !== undefined
            ? input.RunDreaming
            : !runCounterfactualReplay && (hasDreamingTarget || isScheduled);

    const runAIReview = runCounterfactualReplay
        ? input.RunAIReview === true
        : input.RunAIReview ?? true;
    const runProvisionalExpiry = runCounterfactualReplay
        ? input.RunProvisionalExpiry === true
        : input.RunProvisionalExpiry ?? true;
    const autoPromote = runCounterfactualReplay
        ? input.AutoPromote === true
        : input.AutoPromote ?? true;

    return {
        RunMemoryConsolidation: runMemoryConsolidation,
        RunDreaming: runDreaming,
        RunAIReview: runAIReview,
        AutoPromote: autoPromote,
        RunCounterfactualReplay: runCounterfactualReplay,
        RunProvisionalExpiry: runProvisionalExpiry,
        DryRun: dryRun,
        NotifyStewards: input.NotifyStewards ?? true,
    };
}

function normalizeTriggerSource(source?: CanonLearningCycleTriggerSource): CanonLearningCycleTriggerSource {
    return source === 'Scheduled' ? 'Scheduled' : 'OnDemand';
}

function buildInitialWorkflowPayload(
    input: CanonLearningCycleWorkflowRunInput,
    flags: NormalizedCanonLearningCycleFlags,
): CanonLearningCycleWorkflowPayload {
    return {
        TriggerSource: normalizeTriggerSource(input.TriggerSource),
        AgentID: input.AgentID?.trim() || null,
        AgentName: input.AgentName?.trim() || null,
        CompanyID: input.CompanyID?.trim() || null,
        UserID: input.UserID?.trim() || null,
        RequestForUserID: input.RequestForUserID?.trim() || null,
        AIConfigurationName: input.AIConfigurationName?.trim() || null,
        ProposerModelID: input.ProposerModelID?.trim() || null,
        FalsifierModelID: input.FalsifierModelID?.trim() || null,
        MaxCostUSD: input.MaxCostUSD !== undefined && Number.isFinite(input.MaxCostUSD) ? input.MaxCostUSD : null,
        MinGateProbability:
            input.MinGateProbability !== undefined && Number.isFinite(input.MinGateProbability)
                ? input.MinGateProbability
                : null,
        MaxSamples: input.MaxSamples !== undefined && Number.isFinite(input.MaxSamples) ? input.MaxSamples : null,
        MaxSampleScanRows:
            input.MaxSampleScanRows !== undefined && Number.isFinite(input.MaxSampleScanRows)
                ? input.MaxSampleScanRows
                : null,
        GraphName: input.GraphName?.trim() || null,
        ProposalID: input.ProposalID?.trim() || null,
        ResetProposalID: input.ResetProposalID?.trim() || null,
        MaxProposals:
            input.MaxProposals !== undefined && Number.isFinite(input.MaxProposals) ? input.MaxProposals : null,
        ReplayMaxTrials:
            input.ReplayMaxTrials !== undefined && Number.isFinite(input.ReplayMaxTrials)
                ? input.ReplayMaxTrials
                : null,
        RunMemoryConsolidation: flags.RunMemoryConsolidation,
        MemorySyncCooldownMinutes:
            input.MemorySyncCooldownMinutes !== undefined && Number.isFinite(input.MemorySyncCooldownMinutes)
                ? input.MemorySyncCooldownMinutes
                : null,
        MemorySyncWaitMaxMs:
            input.MemorySyncWaitMaxMs !== undefined && Number.isFinite(input.MemorySyncWaitMaxMs)
                ? input.MemorySyncWaitMaxMs
                : null,
        RunDreaming: flags.RunDreaming,
        RunAIReview: flags.RunAIReview,
        AutoPromote: flags.AutoPromote,
        RunCounterfactualReplay: flags.RunCounterfactualReplay,
        RunProvisionalExpiry: flags.RunProvisionalExpiry,
        DryRun: flags.DryRun,
        NotifyStewards: flags.NotifyStewards,
    };
}

function buildAuthorizedTargets(
    input: CanonLearningCycleWorkflowRunInput,
): CanonLearningCycleAuthorizedTargets {
    return Object.freeze({
        AgentID: input.AgentID?.trim() || null,
        AgentName: input.AgentName?.trim() || null,
        CompanyID: input.CompanyID?.trim() || null,
        UserID: input.UserID?.trim() || null,
        RequestForUserID: input.RequestForUserID?.trim() || null,
        GraphName: input.GraphName?.trim() || null,
        ProposalID: input.ProposalID?.trim() || null,
        ResetProposalID: input.ResetProposalID?.trim() || null,
    });
}

async function resolveInitialCallerBudgetCapUSD(
    input: CanonLearningCycleWorkflowRunInput,
    flags: NormalizedCanonLearningCycleFlags,
): Promise<number | undefined> {
    const hasPaidStage = !flags.DryRun && (flags.RunDreaming || flags.RunAIReview);
    const hasCallerCap = typeof input.MaxCostUSD === 'number' && Number.isFinite(input.MaxCostUSD);
    if (!hasCallerCap && !hasPaidStage) {
        return undefined;
    }
    // Astra R3-H4 / Opus R3-L6: Always resolve the host budget ceiling for every unified workflow
    // invocation that can execute a paid stage (Scheduled OR On-Demand), intersecting with any
    // tighter caller cap and preserving explicit 0.
    const hostConfig = await ResolveCanonContextConfig(input.User, input.Provider);
    if (hasCallerCap) {
        return Math.max(0, Math.min(hostConfig.MaxDreamCycleCostUSD, input.MaxCostUSD!));
    }
    return Math.max(0, hostConfig.MaxDreamCycleCostUSD);
}

function sanitizeRunnerFailureMessage(raw: string | null | undefined, fallbackPrefix: string): string {
    const trimmed = raw?.trim() ?? '';
    const refId = crypto.randomBytes(4).toString('hex').toUpperCase();
    if (trimmed.length > 0) {
        LogError(`[ref:${refId}] CanonLearningCycleWorkflowRunner: ${trimmed}`);
    }
    return `${fallbackPrefix} (ref: ${refId}). Check server logs for details.`;
}

/**
 * Default {@link CanonLearningCycleWorkflowRunner} executing the resolved Flow workflow via
 * `AgentRunner` (`executionMode: 'inRun'`) inside a per-run `AsyncLocalStorage` scope frame,
 * with clean 6-step parity fallback when workflow metadata is not yet seeded.
 */
export class DefaultCanonLearningCycleWorkflowRunner implements CanonLearningCycleWorkflowRunner {
    public async Execute(
        input: CanonLearningCycleWorkflowRunInput,
    ): Promise<CanonLearningCycleWorkflowRunResult> {
        if (input.AbortSignal?.aborted) {
            return {
                Success: false,
                ExecutedViaWorkflow: false,
                ErrorCode: 'CANCELLED',
                ErrorMessage: 'Agent Learning Cycle workflow cancelled by AbortSignal before starting.',
                CumulativeSpentUSD: 0,
                StoppedForUnknownCost: false,
                Errors: ['Agent Learning Cycle workflow cancelled by AbortSignal before starting.'],
            };
        }

        // Opus R4-L18, R5-M9, R5-L7 / Astra R5-M2: Prevent daily scheduled cycles from overlapping on
        // the same (DB, Agent, Company, Graph) scope and bound scheduled executions to 55 minutes.
        const isScheduled = input.TriggerSource === 'Scheduled';
        const scheduledScopeKey = isScheduled ? resolveScheduledCycleScopeKey(input) : null;
        if (scheduledScopeKey) {
            if (activeScheduledCyclesByScopeKey.has(scheduledScopeKey)) {
                LogStatus('CanonLearningCycleWorkflowRunner: skipping overlapping Scheduled cycle for matching scope while a prior scheduled cycle is still active ($0 no-op).');
                return {
                    Success: true,
                    ExecutedViaWorkflow: false,
                    SkippedForOverlap: true,
                    CumulativeSpentUSD: 0,
                    StoppedForUnknownCost: false,
                    Errors: [],
                };
            }
            activeScheduledCyclesByScopeKey.add(scheduledScopeKey);
        }

        const deadlineController = isScheduled ? new AbortController() : null;
        let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
        let forwardAbortListener: (() => void) | null = null;
        let effectiveInput = input;
        if (deadlineController) {
            if (input.AbortSignal) {
                forwardAbortListener = () => deadlineController.abort();
                input.AbortSignal.addEventListener('abort', forwardAbortListener, { once: true });
            }
            deadlineTimer = setTimeout(() => {
                LogError(
                    `CanonLearningCycleWorkflowRunner: Scheduled cycle reached ${SCHEDULED_CYCLE_SAFETY_DEADLINE_MS / 60_000}-minute safety deadline; cancelling cooperatively.`,
                );
                deadlineController.abort();
            }, SCHEDULED_CYCLE_SAFETY_DEADLINE_MS);
            if (typeof (deadlineTimer as { unref?: () => void }).unref === 'function') {
                (deadlineTimer as { unref: () => void }).unref();
            }
            effectiveInput = { ...input, AbortSignal: deadlineController.signal };
        }

        try {
            return await this.executeResolvedWorkflow(effectiveInput);
        } finally {
            if (deadlineTimer !== null) {
                clearTimeout(deadlineTimer);
            }
            if (forwardAbortListener && input.AbortSignal) {
                input.AbortSignal.removeEventListener('abort', forwardAbortListener);
            }
            if (scheduledScopeKey) {
                activeScheduledCyclesByScopeKey.delete(scheduledScopeKey);
            }
        }
    }

    private async executeResolvedWorkflow(
        input: CanonLearningCycleWorkflowRunInput,
    ): Promise<CanonLearningCycleWorkflowRunResult> {
        const resolution = await ResolveAgentLearningCycleWorkflow(input.Provider, input.User, {
            ApplicationID: input.ApplicationID,
        });

        if (resolution.IsMisconfigured) {
            const msg = resolution.ErrorMessage ?? 'Configured Agent Learning Cycle workflow is invalid.';
            LogError(`CanonLearningCycleWorkflowRunner: ${msg}`);
            return {
                Success: false,
                ExecutedViaWorkflow: false,
                IsMisconfigured: true,
                ErrorCode: resolution.ErrorCode,
                ErrorMessage: msg,
                CumulativeSpentUSD: 0,
                StoppedForUnknownCost: false,
                Errors: [msg],
            };
        }

        if (resolution.DisabledBySetting) {
            return {
                Success: true,
                ExecutedViaWorkflow: false,
                DisabledBySetting: true,
                ErrorCode: resolution.ErrorCode,
                CumulativeSpentUSD: 0,
                StoppedForUnknownCost: false,
                Errors: [],
            };
        }

        if (resolution.Found && resolution.Agent) {
            if (input.TriggerSource === 'Scheduled' && (await hasActiveExternalScheduledWorkflowRun(resolution.Agent.ID, input))) {
                LogStatus(
                    `CanonLearningCycleWorkflowRunner: skipping overlapping cross-worker Scheduled cycle for workflow '${resolution.Agent.Name}' ($0 no-op).`,
                );
                return {
                    Success: true,
                    ExecutedViaWorkflow: false,
                    SkippedForOverlap: true,
                    WorkflowAgentID: resolution.Agent.ID,
                    WorkflowAgentName: resolution.Agent.Name,
                    ResolutionSource: resolution.Source,
                    CumulativeSpentUSD: 0,
                    StoppedForUnknownCost: false,
                    Errors: [],
                };
            }
            return this.executeViaAgentRunner(input, resolution.Agent, resolution.Source);
        }

        if (resolution.ErrorCode === 'CANONICAL_WORKFLOW_INACTIVE') {
            const msg = resolution.ErrorMessage ?? 'Default Agent Learning Cycle workflow is inactive.';
            LogStatus(`CanonLearningCycleWorkflowRunner: ${msg}`);
            return {
                Success: false,
                ExecutedViaWorkflow: false,
                ErrorCode: resolution.ErrorCode,
                ErrorMessage: msg,
                CumulativeSpentUSD: 0,
                StoppedForUnknownCost: false,
                Errors: [msg],
            };
        }

        if (input.RequireConfiguredWorkflow) {
            const msg = resolution.ErrorMessage ?? 'Agent Learning Cycle workflow metadata is not seeded.';
            LogError(`CanonLearningCycleWorkflowRunner: ${msg}`);
            return {
                Success: false,
                ExecutedViaWorkflow: false,
                ErrorCode: resolution.ErrorCode ?? 'CANONICAL_WORKFLOW_NOT_FOUND',
                ErrorMessage: msg,
                CumulativeSpentUSD: 0,
                StoppedForUnknownCost: false,
                Errors: [msg],
            };
        }

        LogStatus(
            `CanonLearningCycleWorkflowRunner: '${DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME}' not seeded in MJ: AI Agents; ` +
                'executing registered 6-step Agent Learning Cycle actions directly in-process as fallback.',
        );
        const flags = NormalizeCanonLearningCycleWorkflowFlags(input);
        const payload = buildInitialWorkflowPayload(input, flags);
        const callerBudgetCapUSD = await resolveInitialCallerBudgetCapUSD(input, flags);
        const authorizedTargets = buildAuthorizedTargets(input);
        return ExecuteUnseededCanonLearningCycleSteps(input, flags, payload, callerBudgetCapUSD, authorizedTargets);
    }

    private async executeViaAgentRunner(
        input: CanonLearningCycleWorkflowRunInput,
        agent: MJAIAgentEntityExtended,
        source: ResolveConfiguredWorkflowResult['Source'],
    ): Promise<CanonLearningCycleWorkflowRunResult> {
        const flags = NormalizeCanonLearningCycleWorkflowFlags(input);
        const initialPayload = buildInitialWorkflowPayload(input, flags);
        // Astra H3 / Opus M2: Establish authoritative shared USD budget BEFORE entering the Flow
        // so Step 2 still enforces caller/scheduled caps even when Step 1 Dreaming is skipped!
        const callerBudgetCapUSD = await resolveInitialCallerBudgetCapUSD(input, flags);
        const authorizedTargets = buildAuthorizedTargets(input);
        const state: CanonLearningCycleWorkflowRuntimeState = {
            ...(callerBudgetCapUSD !== undefined ? { SharedBudgetCapUSD: callerBudgetCapUSD } : {}),
            CumulativeSpentUSD: 0,
            StoppedForUnknownCost: false,
        };
        const runner = new AgentRunner(input.Provider);

        const agentResult = await RunInCanonLearningCycleWorkflowScope(
            {
                UserID: input.User.ID,
                WorkflowAgentID: agent.ID,
                TriggerSource: initialPayload.TriggerSource,
                Flags: Object.freeze({ ...flags }),
                CallerBudgetCapUSD: callerBudgetCapUSD,
                AuthorizedTargets: authorizedTargets,
                Provider: input.Provider,
                AbortSignal: input.AbortSignal,
                State: state,
            },
            async () => {
                const flowParams: FlowAgentExecuteParams = {
                    executionMode: 'inRun',
                };
                const executeParams: ExecuteAgentParams<Record<string, unknown>> = {
                    agent,
                    contextUser: input.User,
                    provider: input.Provider,
                    ...(input.CompanyID?.trim() ? { companyId: input.CompanyID.trim() } : {}),
                    conversationMessages: [
                        {
                            role: 'user',
                            content: `Execute Agent Learning Canon Cycle workflow (${initialPayload.TriggerSource}).`,
                        },
                    ],
                    payload: initialPayload,
                    disableDataPreloading: true,
                    cancellationToken: input.AbortSignal,
                    // H1: Deterministic Flow workflow — disable LLM FastConvergenceJudge calls so
                    // idle or 6-step Flows never invoke AgentDecisionService.Ask() outside stage guards.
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
                return runner.RunAgent<Record<string, unknown>, CanonLearningCycleWorkflowPayload>(executeParams);
            },
        );

        return this.finalizeWorkflowResult(agent, source, initialPayload, state, agentResult, input.AbortSignal);
    }

    private async markFailedAgentRunIfCompleted(
        agentRun: Awaited<ReturnType<AgentRunner['RunAgent']>>['agentRun'],
        errorMessage: string,
    ): Promise<void> {
        // L5: FlowAgentType finishes with Status='Completed' when no outgoing path matches after a
        // hard block (e.g. ACCESS_DENIED / UNKNOWN_COST_STOP). Reconcile the persisted run row so
        // Explorer and telemetry never show a blocked/cancelled workflow run as green.
        if (!agentRun) {
            return;
        }
        if (agentRun.Status === 'Completed' || agentRun.Success === true) {
            agentRun.Status = 'Failed';
            agentRun.Success = false;
            agentRun.ErrorMessage = errorMessage;
            try {
                const saved = await agentRun.Save();
                if (!saved) {
                    const detail = agentRun.LatestResult?.CompleteMessage ?? 'unknown error';
                    LogError(`CanonLearningCycleWorkflowRunner: Save() returned false updating blocked AgentRun '${agentRun.ID}' to Failed: ${detail}`);
                }
            } catch (saveErr: unknown) {
                const detail = saveErr instanceof Error ? saveErr.message : String(saveErr);
                LogError(`CanonLearningCycleWorkflowRunner: failed updating blocked AgentRun status: ${detail}`);
            }
        }
    }

    private async finalizeWorkflowResult(
        agent: MJAIAgentEntityExtended,
        source: ResolveConfiguredWorkflowResult['Source'],
        initialPayload: CanonLearningCycleWorkflowPayload,
        state: CanonLearningCycleWorkflowRuntimeState,
        agentResult: Awaited<ReturnType<AgentRunner['RunAgent']>>,
        abortSignal?: AbortSignal,
    ): Promise<CanonLearningCycleWorkflowRunResult> {
        const finalPayload = (agentResult.payload ?? initialPayload) as CanonLearningCycleWorkflowPayload;
        const finalOutcome = state.FinalOutcome;
        const stewardNotification = state.StewardNotificationOutcome ?? finalPayload.NotificationSummary;
        const errors: string[] = [...(finalOutcome?.Errors ?? [])];

        const allSteps = agentResult.agentRun?.Steps ?? [];
        const failedSteps = allSteps.filter((s) => s.Success === false);
        PushUniqueWorkflowError(errors, state.Step0ErrorMessage);
        PushUniqueWorkflowError(errors, state.Step1ErrorMessage);
        PushUniqueWorkflowError(errors, state.Step2ErrorMessage);
        PushUniqueWorkflowError(errors, state.Step3ErrorMessage);
        PushUniqueWorkflowError(errors, state.Step4ErrorMessage);
        PushUniqueWorkflowError(errors, state.Step5ErrorMessage);

        // M1: Cooperative cancellation takes precedence over partial/completed Flow states.
        if (
            abortSignal?.aborted ||
            state.Step0ErrorCode === 'CANCELLED' ||
            state.Step1ErrorCode === 'CANCELLED' ||
            state.Step2ErrorCode === 'CANCELLED' ||
            state.Step3ErrorCode === 'CANCELLED'
        ) {
            // Opus R12-L4: If a paid stage was still in flight when cancellation returned (e.g.
            // ActionEngine.RunAction aborted ahead of the stage's catch block), yield briefly to
            // let synchronous/microtask spend recording settle, and if still active, mark unknown cost.
            if ((state.ActivePaidStageCount ?? 0) > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, 25)); // brief grace window for in-flight stage catch handler to record spend before falling back to unknown cost
            }
            const hasUnsettledPaidStage =
                (state.ActivePaidStageCount ?? 0) > 0 ||
                allSteps.some(
                    (s) =>
                        s.StepType === 'Actions' &&
                        (s.Status === 'Running' || !s.CompletedAt) &&
                        /dreaming|verify|review/i.test(s.StepName ?? ''),
                );
            const cancelMsg = 'Agent Learning Cycle workflow cancelled by AbortSignal.';
            PushUniqueWorkflowError(errors, cancelMsg);
            await this.markFailedAgentRunIfCompleted(agentResult.agentRun, cancelMsg);
            return {
                Success: false,
                ExecutedViaWorkflow: true,
                WorkflowAgentID: agent.ID,
                WorkflowAgentName: agent.Name,
                ResolutionSource: source,
                ErrorCode: 'CANCELLED',
                ErrorMessage: cancelMsg,
                Payload: finalPayload,
                FinalOutcome: finalOutcome,
                StewardNotificationOutcome: stewardNotification,
                DreamingResult: state.DreamingResult,
                ReviewBatchResult: state.ReviewBatchResult,
                ReplayVerificationResult: state.ReplayVerificationResult,
                ExpiryBatchResult: state.ExpiryBatchResult,
                CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
                StoppedForUnknownCost: state.StoppedForUnknownCost === true || hasUnsettledPaidStage,
                Errors: errors,
            };
        }

        // M3: Always surface an earlier stage's hard block (ACCESS_DENIED, UNKNOWN_COST_STOP,
        // MODEL_SEPARATION_VIOLATION, GRAPH_NOT_FOUND, etc.) with its exact code even if a custom
        // Flow wired an unconditional path through Step 4 Finalize.
        const hardBlock = ResolveWorkflowHardBlockError(state);
        if (hardBlock) {
            PushUniqueWorkflowError(errors, hardBlock.Message);
            await this.markFailedAgentRunIfCompleted(agentResult.agentRun, hardBlock.Message);
            return {
                Success: false,
                ExecutedViaWorkflow: true,
                WorkflowAgentID: agent.ID,
                WorkflowAgentName: agent.Name,
                ResolutionSource: source,
                ErrorCode: hardBlock.Code,
                ErrorMessage: hardBlock.Message,
                Payload: finalPayload,
                FinalOutcome: finalOutcome,
                StewardNotificationOutcome: stewardNotification,
                DreamingResult: state.DreamingResult,
                ReviewBatchResult: state.ReviewBatchResult,
                ReplayVerificationResult: state.ReplayVerificationResult,
                ExpiryBatchResult: state.ExpiryBatchResult,
                CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
                StoppedForUnknownCost: state.StoppedForUnknownCost === true,
                Errors: errors,
            };
        }

        // Fail closed when a workflow finishes without producing an authoritative FinalOutcome.
        if (!finalOutcome) {
            const rawDetail = failedSteps[0]?.ErrorMessage || agentResult.errorMessage;
            const errMsg = rawDetail
                ? sanitizeRunnerFailureMessage(
                      rawDetail,
                      `Workflow '${agent.Name}' did not produce a FinalOutcome`,
                  )
                : `Workflow '${agent.Name}' completed without producing a FinalOutcome (ensure Step 4 '${AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle}' runs).`;
            PushUniqueWorkflowError(errors, errMsg);
            await this.markFailedAgentRunIfCompleted(agentResult.agentRun, errMsg);
            return {
                Success: false,
                ExecutedViaWorkflow: true,
                WorkflowAgentID: agent.ID,
                WorkflowAgentName: agent.Name,
                ResolutionSource: source,
                ErrorCode: 'WORKFLOW_EXECUTION_FAILED',
                ErrorMessage: errMsg,
                Payload: finalPayload,
                StewardNotificationOutcome: stewardNotification,
                DreamingResult: state.DreamingResult,
                ReviewBatchResult: state.ReviewBatchResult,
                ReplayVerificationResult: state.ReplayVerificationResult,
                ExpiryBatchResult: state.ExpiryBatchResult,
                CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
                StoppedForUnknownCost: state.StoppedForUnknownCost === true,
                Errors: errors,
            };
        }

        // Astra R3-M7 & R4-M14: Inspect ALL failed steps (Actions, Sub-Agent, Prompt, etc.) AND agentResult.success.
        // ONLY the optional Step 5 steward notification hook (`Agent Learning: Notify Steward Queue`)
        // executing STRICTLY AFTER a positively recorded (`Success === true`) Finalize step is permitted
        // to fail non-fatally — and ONLY when at least one such Notify step is the sole recorded failure.
        const finalizeName = AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle.toLowerCase();
        const notifyName = AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue.toLowerCase();
        const finalizeIdx = allSteps.findIndex((s) => {
            if (s.StepType !== 'Actions' || s.Success !== true) return false;
            const n = (s.StepName ?? '').trim().toLowerCase();
            return n === finalizeName || n === `execute action: ${finalizeName}`;
        });
        const isPermittedPostFinalizeNotifyStep = (
            step: (typeof allSteps)[number],
            index: number,
        ): boolean => {
            if (finalizeIdx < 0 || index <= finalizeIdx || step.StepType !== 'Actions') {
                return false;
            }
            const name = (step.StepName ?? '').trim().toLowerCase();
            return name === notifyName || name === `execute action: ${notifyName}`;
        };

        const permittedFailedNotifySteps: Array<(typeof allSteps)[number]> = [];
        const fatalFailedSteps: Array<(typeof allSteps)[number]> = [];
        allSteps.forEach((step, idx) => {
            if (step.Success !== false) {
                return;
            }
            if (isPermittedPostFinalizeNotifyStep(step, idx)) {
                permittedFailedNotifySteps.push(step);
            } else {
                fatalFailedSteps.push(step);
            }
        });

        const soleFailureIsPostFinalizeNotify =
            finalizeIdx >= 0 &&
            fatalFailedSteps.length === 0 &&
            permittedFailedNotifySteps.length > 0 &&
            allSteps.slice(finalizeIdx + 1).every((s, offset) =>
                s.Success !== false || isPermittedPostFinalizeNotifyStep(s, finalizeIdx + 1 + offset),
            );
        const unexplainedAgentFailure = !agentResult.success && !soleFailureIsPostFinalizeNotify;

        const hasStagePartialFailure =
            finalOutcome.PartialFailure ||
            Boolean(state.Step0ErrorMessage) ||
            Boolean(state.Step1ErrorMessage) ||
            Boolean(state.Step2ErrorMessage) ||
            Boolean(state.Step3ErrorMessage) ||
            fatalFailedSteps.length > 0 ||
            unexplainedAgentFailure;

        if (!finalOutcome.Success || hasStagePartialFailure) {
            const safeStepErr =
                fatalFailedSteps.length > 0
                    ? sanitizeRunnerFailureMessage(
                          fatalFailedSteps[0].ErrorMessage,
                          `Workflow '${agent.Name}' step '${fatalFailedSteps[0].StepName ?? fatalFailedSteps[0].StepType}' failed`,
                      )
                    : unexplainedAgentFailure
                      ? sanitizeRunnerFailureMessage(
                            agentResult.errorMessage,
                            `Workflow '${agent.Name}' failed after Finalize`,
                        )
                      : null;
            const errMsg =
                state.Step0ErrorMessage ||
                state.Step1ErrorMessage ||
                state.Step2ErrorMessage ||
                state.Step3ErrorMessage ||
                safeStepErr ||
                errors[0] ||
                `Workflow '${agent.Name}' completed with partial stage failures.`;
            PushUniqueWorkflowError(errors, errMsg);
            await this.markFailedAgentRunIfCompleted(agentResult.agentRun, errMsg);
            return {
                Success: false,
                ExecutedViaWorkflow: true,
                PartialFailure: true,
                WorkflowAgentID: agent.ID,
                WorkflowAgentName: agent.Name,
                ResolutionSource: source,
                ErrorCode: unexplainedAgentFailure ? 'WORKFLOW_EXECUTION_FAILED' : 'PARTIAL_FAILURE',
                ErrorMessage: errMsg,
                Payload: finalPayload,
                FinalOutcome: finalOutcome,
                StewardNotificationOutcome: stewardNotification,
                DreamingResult: state.DreamingResult,
                ReviewBatchResult: state.ReviewBatchResult,
                ReplayVerificationResult: state.ReplayVerificationResult,
                ExpiryBatchResult: state.ExpiryBatchResult,
                CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
                StoppedForUnknownCost: state.StoppedForUnknownCost === true,
                Errors: errors,
            };
        }

        // Core cycle work succeeded durably; surface ONLY sanitized non-fatal Step 5 hook errors in `Errors`.
        if (!agentResult.success && !state.Step5ErrorMessage) {
            PushUniqueWorkflowError(
                errors,
                sanitizeRunnerFailureMessage(
                    permittedFailedNotifySteps[0]?.ErrorMessage || agentResult.errorMessage,
                    'Steward notification hook encountered an error',
                ),
            );
        }

        return {
            Success: true,
            ExecutedViaWorkflow: true,
            PartialFailure: false,
            WorkflowAgentID: agent.ID,
            WorkflowAgentName: agent.Name,
            ResolutionSource: source,
            Payload: finalPayload,
            FinalOutcome: finalOutcome,
            StewardNotificationOutcome: stewardNotification,
            DreamingResult: state.DreamingResult,
            ReviewBatchResult: state.ReviewBatchResult,
            ReplayVerificationResult: state.ReplayVerificationResult,
            ExpiryBatchResult: state.ExpiryBatchResult,
            CumulativeSpentUSD: state.CumulativeSpentUSD ?? 0,
            StoppedForUnknownCost: state.StoppedForUnknownCost === true,
            Errors: errors,
        };
    }
}
