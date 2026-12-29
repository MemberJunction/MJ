/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C3: Knowledge Hub Ingestion, Autotag & Canon Promotion**
 * (`KnowledgeHub.IngestionWorkflow` -> `'Knowledge Hub: Ingestion & Canon Promotion Workflow'`).
 *
 * Every stage is an overrideable `@RegisterClass(BaseAction, ..., 1)` subclass exposing clean
 * PascalCase `protected` hooks so deployments can customize a single step at priority 2 without
 * replacing the entire Flow graph, while keeping ALL compiled invariants intact:
 * - Content crawling & taxonomy bridging (`AutotagAndVectorizeContentAction`)
 * - Entity & Canon vector embedding math and store writes (`VectorizeEntityAction`, `EnsureCanonConceptsIndexedForGraph`)
 * - Per-graph `Use` (`Execute`) permission gates, verdict freshness guards, and USD spend caps (`SweepCanonContradictionsAction`)
 * - End-to-end `DryRun` write suppression and cooperative `AbortSignal` cancellation
 * - Zero raw content/concept body leakage into action execution logs or agent run steps
 *
 * @module @memberjunction/actions-content-autotag
 */

import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    ExecuteConfiguredFlowWorkflow,
    type ConfiguredFlowAgentRunner,
    type ExecuteConfiguredFlowWorkflowResult,
} from '@memberjunction/ai-agents';
import {
    CanonEmbeddingConfigResolver,
    EnsureCanonConceptsIndexedForGraph,
    IsCanonEmbeddingConfigResolved,
} from '@memberjunction/content-pipeline';
import { IMetadataProvider, LogError, LogStatus, UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { MJGlobal, RegisterClass } from '@memberjunction/global';

/** Global `MJ: Application Settings.Name` pointing Knowledge Hub ingestion at a custom or shipped Flow workflow. */
export const KNOWLEDGE_HUB_INGESTION_WORKFLOW_SETTING_NAME = 'KnowledgeHub.IngestionWorkflow';

/** Canonical shipped Flow workflow agent name used when `KnowledgeHub.IngestionWorkflow` is unset or blank. */
export const DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME =
    'Knowledge Hub: Ingestion and Canon Promotion Workflow';

const KNOWLEDGE_HUB_APPLICATION_NAME = 'Knowledge Hub';

/** Canonical action driver names for the Knowledge Hub Ingestion and Canon Promotion Flow steps. */
export const KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES = {
    RunWorkflow: 'Knowledge Hub: Run Ingestion and Canon Workflow',
    IngestSources: 'Knowledge Hub: Ingest and Autotag Sources',
    SyncVectors: 'Knowledge Hub: Sync Vectors',
    SweepContradictions: 'Knowledge Hub: Sweep Canon Contradictions',
    RouteStewardReview: 'Knowledge Hub: Route Canon Steward Review',
    FinalizeCycle: 'Knowledge Hub: Finalize Ingestion Cycle',
} as const;

/** Typed payload flowing through `Knowledge Hub: Ingestion & Canon Promotion Workflow`. */
export interface KnowledgeHubIngestionWorkflowPayload extends Record<string, unknown> {
    RunAutotag?: boolean;
    RunEntityVectorSync?: boolean;
    RunCanonVectorSync?: boolean;
    RunContradictionSweep?: boolean;
    ContentSourceIDs?: string;
    EntityDocumentType?: string;
    EntityNames?: string;
    GraphName?: string;
    AIConfigurationName?: string;
    MaxItems?: number;
    MaxTotalCostUSD?: number;
    ForceReprocess?: boolean;
    DryRun?: boolean;
    TriggerSource?: 'Scheduled' | 'OnDemand';
    // Step 1 outputs
    IngestCompleted?: boolean;
    IngestBlocked?: boolean;
    IngestSkipped?: boolean;
    IngestPartialFailure?: boolean;
    // Step 2 outputs
    VectorSyncCompleted?: boolean;
    VectorSyncBlocked?: boolean;
    VectorSyncSkipped?: boolean;
    VectorSyncPartialFailure?: boolean;
    CanonGraphsSyncedCount?: number;
    CanonConceptsSyncedCount?: number;
    VectorSyncCostUSD?: number;
    // Step 3 outputs
    SweepCompleted?: boolean;
    SweepBlocked?: boolean;
    SweepSkipped?: boolean;
    SweepPartialFailure?: boolean;
    GraphsSweptCount?: number;
    CandidatePairsJudged?: number;
    ContradictionsFound?: number;
    SweepCostUSD?: number;
    NeedsStewardReview?: boolean;
    // Step 4 outputs
    StewardReviewRouted?: boolean;
    StewardReviewQueueCount?: number;
    // Step 5 outputs
    CycleFinalized?: boolean;
    TotalCostUSD?: number;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunKnowledgeHubIngestionWorkflow}. */
export interface RunKnowledgeHubIngestionWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload?: KnowledgeHubIngestionWorkflowPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<KnowledgeHubIngestionWorkflowPayload>;
}

/** Result returned by {@link KnowledgeHubIngestSourcesAction.IngestSources}. */
export interface KnowledgeHubIngestStageOutcome {
    Success: boolean;
    Skipped: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    Message: string;
    ResultCode: string;
}

/** Result returned by {@link KnowledgeHubSyncVectorsAction.SyncVectors}. */
export interface KnowledgeHubVectorSyncStageOutcome {
    Success: boolean;
    Skipped: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    CanonGraphsSyncedCount: number;
    CanonConceptsSyncedCount: number;
    CostUSD: number;
    Message: string;
    ResultCode: string;
}

/** Result returned by {@link KnowledgeHubSweepContradictionsAction.SweepContradictions}. */
export interface KnowledgeHubContradictionSweepStageOutcome {
    Success: boolean;
    Skipped: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    GraphsSweptCount: number;
    CandidatePairsJudged: number;
    ContradictionsFound: number;
    CostUSD: number;
    Message: string;
    ResultCode: string;
}

/** Result returned by {@link KnowledgeHubRouteStewardReviewAction.RouteStewardReview}. */
export interface KnowledgeHubStewardReviewOutcome {
    Success: boolean;
    Routed: boolean;
    QueueCount: number;
    Message: string;
}

// ── Shared Parameter Helpers ────────────────────────────────────────────────────────────────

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

function getOptionalNumberParam(params: RunActionParams, name: string): number | undefined {
    const raw = getParam(params, name)?.Value;
    if (raw == null || String(raw).trim().length === 0) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number | boolean): void {
    const existing = getParam(params, name);
    if (existing) {
        existing.Value = value;
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function resolveContext(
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

async function resolveUsableCanonGraphs(
    graphName: string | undefined,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Graphs: readonly MJGraphEntity[] } | { readonly ErrorMessage: string }> {
    await CanonGraphEngine.Instance.EnsureConfigured(user, provider);
    if (graphName) {
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Execute');
        if (!graph || graph.Status !== 'Active' || graph.GraphType !== 'Canon') {
            return {
                ErrorMessage: `Graph '${graphName}' was not found, is not an active Canon graph, or caller lacks Use permission.`,
            };
        }
        return { Graphs: [graph] };
    }
    const activeCanonGraphs = GraphEngine.Instance.Graphs.filter(
        (g) => g.Status === 'Active' && g.GraphType === 'Canon',
    );
    const usable: MJGraphEntity[] = [];
    for (const g of activeCanonGraphs) {
        if (await GraphEngine.Instance.CanUserUseGraph(user, g.ID, provider)) {
            usable.push(g);
        }
    }
    return { Graphs: usable };
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured Knowledge Hub Ingestion & Canon Promotion Flow workflow
 * (`KnowledgeHub.IngestionWorkflow` -> `'Knowledge Hub: Ingestion & Canon Promotion Workflow'`).
 */
export async function RunKnowledgeHubIngestionWorkflow(
    input: RunKnowledgeHubIngestionWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<KnowledgeHubIngestionWorkflowPayload>> {
    const payload: KnowledgeHubIngestionWorkflowPayload = {
        RunAutotag: true,
        RunEntityVectorSync: true,
        RunCanonVectorSync: true,
        RunContradictionSweep: true,
        EntityDocumentType: 'Search',
        ForceReprocess: false,
        DryRun: false,
        TriggerSource: 'OnDemand',
        ...(input.Payload ?? {}),
    };

    return ExecuteConfiguredFlowWorkflow<KnowledgeHubIngestionWorkflowPayload>({
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        SettingName: KNOWLEDGE_HUB_INGESTION_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME,
        ApplicationID: input.ApplicationID,
        ApplicationName: KNOWLEDGE_HUB_APPLICATION_NAME,
        ExplicitSettingValue: input.ExplicitSettingValue,
        Payload: payload,
        TriggerSummary: `Run Knowledge Hub Ingestion & Canon Promotion Workflow (${payload.TriggerSource ?? 'OnDemand'}${payload.DryRun ? ', DryRun' : ''}).`,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Entrypoint action invoked on demand or by the scheduled job to resolve and run the
 * org-configured Knowledge Hub Ingestion & Canon Promotion Flow workflow.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RunWorkflow, 1)
export class KnowledgeHubRunIngestionWorkflowAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const payload: KnowledgeHubIngestionWorkflowPayload = {
            RunAutotag: getBooleanParam(params, 'RunAutotag', true),
            RunEntityVectorSync: getBooleanParam(params, 'RunEntityVectorSync', true),
            RunCanonVectorSync: getBooleanParam(params, 'RunCanonVectorSync', true),
            RunContradictionSweep: getBooleanParam(params, 'RunContradictionSweep', true),
            ContentSourceIDs: getStringParam(params, 'ContentSourceIDs'),
            EntityDocumentType: getStringParam(params, 'EntityDocumentType') ?? 'Search',
            EntityNames: getStringParam(params, 'EntityNames'),
            GraphName: getStringParam(params, 'GraphName'),
            AIConfigurationName: getStringParam(params, 'AIConfigurationName'),
            MaxItems: getOptionalNumberParam(params, 'MaxItems'),
            MaxTotalCostUSD: getOptionalNumberParam(params, 'MaxTotalCostUSD'),
            ForceReprocess: getBooleanParam(params, 'ForceReprocess', false),
            DryRun: getBooleanParam(params, 'DryRun', false),
            TriggerSource:
                getStringParam(params, 'TriggerSource')?.toLowerCase() === 'scheduled'
                    ? 'Scheduled'
                    : 'OnDemand',
        };

        const result = await this.ExecuteWorkflow({
            Provider: ctx.Provider,
            ContextUser: ctx.User,
            Payload: payload,
            AbortSignal: params.AbortSignal,
        });

        setOutputParam(params, 'Executed', result.Executed);
        setOutputParam(params, 'DisabledBySetting', result.DisabledBySetting);
        setOutputParam(params, 'WorkflowAgentName', result.WorkflowAgentName ?? '');
        setOutputParam(params, 'ContradictionsFound', result.Payload?.ContradictionsFound ?? 0);
        setOutputParam(params, 'TotalCostUSD', result.Payload?.TotalCostUSD ?? 0);

        if (result.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: result.ErrorMessage ?? 'Knowledge Hub ingestion workflow is disabled via application setting.',
            };
        }
        if (result.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: result.ErrorMessage ?? 'Configured Knowledge Hub ingestion workflow is missing or inactive.',
            };
        }
        if (!result.Success) {
            return {
                Success: false,
                ResultCode: result.ErrorCode ?? 'WORKFLOW_EXECUTION_FAILED',
                Message: result.ErrorMessage ?? 'Knowledge Hub ingestion workflow failed.',
            };
        }

        const finalPayload = result.Payload;
        const anyBlocked =
            finalPayload?.IngestBlocked === true ||
            finalPayload?.VectorSyncBlocked === true ||
            finalPayload?.SweepBlocked === true;
        if (anyBlocked) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message:
                    `Knowledge Hub ingestion workflow '${result.WorkflowAgentName ?? DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME}' halted on a blocked stage ` +
                    `(ingestBlocked=${finalPayload?.IngestBlocked === true}, vectorSyncBlocked=${finalPayload?.VectorSyncBlocked === true}, sweepBlocked=${finalPayload?.SweepBlocked === true}).`,
            };
        }
        const isCanonicalWorkflow =
            (result.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && finalPayload?.CycleFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: `Knowledge Hub ingestion workflow '${result.WorkflowAgentName}' ended without completing finalization.`,
            };
        }

        const overallSuccess = finalPayload?.OverallSuccess !== false;
        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message:
                `Knowledge Hub ingestion workflow '${result.WorkflowAgentName ?? DEFAULT_KNOWLEDGE_HUB_INGESTION_WORKFLOW_NAME}' completed ` +
                `(contradictions=${finalPayload?.ContradictionsFound ?? 0}, totalCostUSD=$${(finalPayload?.TotalCostUSD ?? 0).toFixed(6)}).`,
        };
    }

    /** Overrideable hook executing the resolved Flow workflow. */
    protected async ExecuteWorkflow(
        input: RunKnowledgeHubIngestionWorkflowInput,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<KnowledgeHubIngestionWorkflowPayload>> {
        return RunKnowledgeHubIngestionWorkflow(input);
    }
}

// ── Step 1: Ingest & Autotag Sources ────────────────────────────────────────────────────────

/**
 * Step 1 of `Knowledge Hub: Ingestion & Canon Promotion Workflow`.
 * Runs content ingestion & autotagging via compiled `__AutotagAndVectorizeContent` while honoring
 * `DryRun`, `RunAutotag`, `ContentSourceIDs`, `ForceReprocess`, `MaxItems`, and `AbortSignal`.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.IngestSources, 1)
export class KnowledgeHubIngestSourcesAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.IngestSources);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            setOutputParam(params, 'IngestCompleted', false);
            setOutputParam(params, 'IngestBlocked', true);
            setOutputParam(params, 'IngestSkipped', false);
            setOutputParam(params, 'IngestPartialFailure', false);
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Ingest stage cancelled by AbortSignal.' };
        }

        const outcome = await this.IngestSources(params, ctx.User, ctx.Provider);
        setOutputParam(params, 'IngestCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'IngestBlocked', outcome.Blocked);
        setOutputParam(params, 'IngestSkipped', outcome.Skipped);
        setOutputParam(params, 'IngestPartialFailure', outcome.PartialFailure);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook for source ingestion and autotagging. */
    protected async IngestSources(
        params: RunActionParams,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<KnowledgeHubIngestStageOutcome> {
        const runAutotag = getBooleanParam(params, 'RunAutotag', true);
        const dryRun = getBooleanParam(params, 'DryRun', false);
        if (!runAutotag || dryRun) {
            const reason = dryRun
                ? 'Skipped source ingestion writes (DryRun=true).'
                : 'Skipped source ingestion (RunAutotag=false).';
            LogStatus(`[KnowledgeHubIngestSourcesAction] ${reason}`);
            return {
                Success: true,
                Skipped: true,
                Blocked: false,
                PartialFailure: false,
                Message: reason,
                ResultCode: dryRun ? 'DRY_RUN_SKIPPED' : 'SKIPPED',
            };
        }

        const autotagAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            '__AutotagAndVectorizeContent',
        );
        if (!autotagAction) {
            return {
                Success: false,
                Skipped: false,
                Blocked: false,
                PartialFailure: true,
                Message: 'Compiled action __AutotagAndVectorizeContent is not registered in ClassFactory.',
                ResultCode: 'PARTIAL_FAILURE',
            };
        }

        const subParams: ActionParam[] = [
            { Name: 'Autotag', Value: 1, Type: 'Input' },
            { Name: 'Vectorize', Value: 1, Type: 'Input' },
        ];
        const contentSourceIds = getStringParam(params, 'ContentSourceIDs');
        if (contentSourceIds) {
            subParams.push({ Name: 'ContentSourceIDs', Value: contentSourceIds, Type: 'Input' });
        }
        const forceReprocess = getBooleanParam(params, 'ForceReprocess', false);
        if (forceReprocess) {
            subParams.push({ Name: 'ForceReprocess', Value: 1, Type: 'Input' });
        }
        const maxItems = getOptionalNumberParam(params, 'MaxItems');
        if (maxItems !== undefined && maxItems > 0) {
            subParams.push({ Name: 'MaxItems', Value: Math.floor(maxItems), Type: 'Input' });
        }

        try {
            const res = await autotagAction.Run({
                Action: params.Action,
                ContextUser: user,
                Provider: provider,
                Params: subParams,
                Filters: [],
                AbortSignal: params.AbortSignal,
            });
            if (!res.Success) {
                return {
                    Success: true,
                    Skipped: false,
                    Blocked: false,
                    PartialFailure: true,
                    Message: `Source ingestion reported failure (continuing to vector sync): ${res.Message ?? res.ResultCode}`,
                    ResultCode: 'PARTIAL_FAILURE',
                };
            }
            return {
                Success: true,
                Skipped: false,
                Blocked: false,
                PartialFailure: false,
                Message: res.Message ?? 'Ingested and autotagged configured content sources.',
                ResultCode: 'SUCCESS',
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`KnowledgeHubIngestSourcesAction failed: ${msg}`);
            return {
                Success: true,
                Skipped: false,
                Blocked: false,
                PartialFailure: true,
                Message: `Source ingestion encountered an error (continuing downstream stages): ${msg}`,
                ResultCode: 'PARTIAL_FAILURE',
            };
        }
    }
}

// ── Step 2: Sync Knowledge & Canon Vectors ──────────────────────────────────────────────────

/**
 * Step 2 of `Knowledge Hub: Ingestion & Canon Promotion Workflow`.
 * Synchronizes active entity search vectors (`__VectorizeEntity`) and missing/stale Canon concept
 * vectors (`EnsureCanonConceptsIndexedForGraph`) strictly across Canon graphs the caller holds
 * `Use` (`Execute`) permission on.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.SyncVectors, 1)
export class KnowledgeHubSyncVectorsAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.SyncVectors);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            setOutputParam(params, 'VectorSyncCompleted', false);
            setOutputParam(params, 'VectorSyncBlocked', true);
            setOutputParam(params, 'VectorSyncSkipped', false);
            setOutputParam(params, 'VectorSyncPartialFailure', false);
            setOutputParam(params, 'CanonGraphsSyncedCount', 0);
            setOutputParam(params, 'CanonConceptsSyncedCount', 0);
            setOutputParam(params, 'VectorSyncCostUSD', 0);
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Vector sync cancelled by AbortSignal.' };
        }

        const outcome = await this.SyncVectors(params, ctx.User, ctx.Provider);
        setOutputParam(params, 'VectorSyncCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'VectorSyncBlocked', outcome.Blocked);
        setOutputParam(params, 'VectorSyncSkipped', outcome.Skipped);
        setOutputParam(params, 'VectorSyncPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'CanonGraphsSyncedCount', outcome.CanonGraphsSyncedCount);
        setOutputParam(params, 'CanonConceptsSyncedCount', outcome.CanonConceptsSyncedCount);
        setOutputParam(params, 'VectorSyncCostUSD', outcome.CostUSD);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook coordinating entity search vectorization and Canon concept vector sync. */
    protected async SyncVectors(
        params: RunActionParams,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<KnowledgeHubVectorSyncStageOutcome> {
        const runEntitySync = getBooleanParam(params, 'RunEntityVectorSync', true);
        const runCanonSync = getBooleanParam(params, 'RunCanonVectorSync', true);
        const dryRun = getBooleanParam(params, 'DryRun', false);

        if (dryRun || (!runEntitySync && !runCanonSync)) {
            const reason = dryRun
                ? 'Skipped vector sync writes (DryRun=true).'
                : 'Skipped vector sync (both RunEntityVectorSync and RunCanonVectorSync are false).';
            return {
                Success: true,
                Skipped: true,
                Blocked: false,
                PartialFailure: false,
                CanonGraphsSyncedCount: 0,
                CanonConceptsSyncedCount: 0,
                CostUSD: 0,
                Message: reason,
                ResultCode: dryRun ? 'DRY_RUN_SKIPPED' : 'SKIPPED',
            };
        }

        let partialFailure = false;
        const notes: string[] = [];

        if (runEntitySync) {
            const vectorizeAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
                BaseAction,
                '__VectorizeEntity',
            );
            if (!vectorizeAction) {
                partialFailure = true;
                notes.push('__VectorizeEntity action is not registered.');
            } else {
                const subParams: ActionParam[] = [
                    {
                        Name: 'EntityDocumentType',
                        Value: getStringParam(params, 'EntityDocumentType') ?? 'Search',
                        Type: 'Input',
                    },
                ];
                const entityNames = getStringParam(params, 'EntityNames');
                if (entityNames) {
                    subParams.push({ Name: 'EntityNames', Value: entityNames, Type: 'Input' });
                }
                try {
                    const res = await vectorizeAction.Run({
                        Action: params.Action,
                        ContextUser: user,
                        Provider: provider,
                        Params: subParams,
                        Filters: [],
                        AbortSignal: params.AbortSignal,
                    });
                    if (!res.Success) {
                        partialFailure = true;
                        notes.push(`Entity vector sync failed: ${res.Message ?? res.ResultCode}`);
                    } else {
                        notes.push(`Entity vector sync: ${res.ResultCode}`);
                    }
                } catch (err: unknown) {
                    partialFailure = true;
                    const msg = err instanceof Error ? err.message : String(err);
                    LogError(`KnowledgeHubSyncVectorsAction entity sync failed: ${msg}`);
                    notes.push(`Entity vector sync threw: ${msg}`);
                }
            }
        }

        let canonGraphsSynced = 0;
        let canonConceptsSynced = 0;
        let canonCostUSD = 0;

        if (runCanonSync) {
            const graphName = getStringParam(params, 'GraphName');
            let targetGraphs: { readonly Graphs: readonly MJGraphEntity[] } | { readonly ErrorMessage: string };
            try {
                targetGraphs = await resolveUsableCanonGraphs(graphName, user, provider);
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`KnowledgeHubSyncVectorsAction failed resolving Canon graphs: ${msg}`);
                return {
                    Success: false,
                    Skipped: false,
                    Blocked: true,
                    PartialFailure: true,
                    CanonGraphsSyncedCount: 0,
                    CanonConceptsSyncedCount: 0,
                    CostUSD: 0,
                    Message: `Failed resolving Canon graphs for vector sync: ${msg}`,
                    ResultCode: 'GRAPH_RESOLUTION_FAILED',
                };
            }
            if ('ErrorMessage' in targetGraphs) {
                return {
                    Success: false,
                    Skipped: false,
                    Blocked: true,
                    PartialFailure: false,
                    CanonGraphsSyncedCount: 0,
                    CanonConceptsSyncedCount: 0,
                    CostUSD: 0,
                    Message: targetGraphs.ErrorMessage,
                    ResultCode: 'GRAPH_NOT_FOUND',
                };
            }

            if (targetGraphs.Graphs.length > 0) {
                let embedConfig: Awaited<ReturnType<typeof CanonEmbeddingConfigResolver.Resolve>>;
                try {
                    embedConfig = await CanonEmbeddingConfigResolver.Resolve(user, provider);
                } catch (err: unknown) {
                    const msg = err instanceof Error ? err.message : String(err);
                    LogError(`KnowledgeHubSyncVectorsAction failed resolving Canon embedding config: ${msg}`);
                    return {
                        Success: false,
                        Skipped: false,
                        Blocked: true,
                        PartialFailure: true,
                        CanonGraphsSyncedCount: 0,
                        CanonConceptsSyncedCount: 0,
                        CostUSD: 0,
                        Message: `Failed resolving Canon embedding configuration: ${msg}`,
                        ResultCode: 'EMBEDDING_CONFIG_FAILED',
                    };
                }
                if (!IsCanonEmbeddingConfigResolved(embedConfig)) {
                    notes.push('Canon vector sync skipped: Canon embedding configuration is not active.');
                } else {
                    const maxCostUSD = getOptionalNumberParam(params, 'MaxTotalCostUSD');
                    for (const graph of targetGraphs.Graphs) {
                        if (params.AbortSignal?.aborted) {
                            return {
                                Success: false,
                                Skipped: false,
                                Blocked: true,
                                PartialFailure: partialFailure,
                                CanonGraphsSyncedCount: canonGraphsSynced,
                                CanonConceptsSyncedCount: canonConceptsSynced,
                                CostUSD: canonCostUSD,
                                Message: 'Canon vector sync cancelled by AbortSignal.',
                                ResultCode: 'CANCELLED',
                            };
                        }
                        try {
                            const syncRes = await EnsureCanonConceptsIndexedForGraph(
                                graph.ID,
                                embedConfig,
                                user,
                                provider,
                                params.AbortSignal,
                                {
                                    Force: getBooleanParam(params, 'ForceReprocess', false),
                                    MaxCostPerRunUSD: maxCostUSD,
                                },
                            );
                            canonGraphsSynced++;
                            canonConceptsSynced += syncRes.SyncedCount;
                            canonCostUSD = Number((canonCostUSD + syncRes.CostUSD).toFixed(6));
                            if (syncRes.FailedCount > 0 || syncRes.StoppedAtCostCap || syncRes.CostUnknown) {
                                partialFailure = true;
                            }
                        } catch (err: unknown) {
                            partialFailure = true;
                            const msg = err instanceof Error ? err.message : String(err);
                            LogError(`KnowledgeHubSyncVectorsAction Canon sync failed for graph ${graph.ID}: ${msg}`);
                            notes.push(`Canon graph sync failed (${graph.ID}): ${msg}`);
                        }
                    }
                }
            }
        }

        return {
            Success: true,
            Skipped: false,
            Blocked: false,
            PartialFailure: partialFailure,
            CanonGraphsSyncedCount: canonGraphsSynced,
            CanonConceptsSyncedCount: canonConceptsSynced,
            CostUSD: canonCostUSD,
            Message:
                `Vector sync completed (canonGraphs=${canonGraphsSynced}, canonConcepts=${canonConceptsSynced}, ` +
                `costUSD=$${canonCostUSD.toFixed(6)}${notes.length > 0 ? '; ' + notes.join(' | ') : ''}).`,
            ResultCode: partialFailure ? 'PARTIAL_FAILURE' : 'SUCCESS',
        };
    }
}

// ── Step 3: Sweep Canon Contradictions ──────────────────────────────────────────────────────

/**
 * Step 3 of `Knowledge Hub: Ingestion & Canon Promotion Workflow`.
 * Delegates to the compiled `'Sweep Canon Contradictions'` action so all per-graph `Use`
 * permission checks, verdict freshness guards, and USD cost caps stay strictly compiled.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.SweepContradictions, 1)
export class KnowledgeHubSweepContradictionsAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.SweepContradictions);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            this.writeSweepOutputs(params, {
                Success: false,
                Skipped: false,
                Blocked: true,
                PartialFailure: false,
                GraphsSweptCount: 0,
                CandidatePairsJudged: 0,
                ContradictionsFound: 0,
                CostUSD: 0,
                Message: 'Contradiction sweep cancelled by AbortSignal.',
                ResultCode: 'CANCELLED',
            });
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Contradiction sweep cancelled by AbortSignal.' };
        }

        const outcome = await this.SweepContradictions(params, ctx.User, ctx.Provider);
        this.writeSweepOutputs(params, outcome);
        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    private writeSweepOutputs(
        params: RunActionParams,
        outcome: KnowledgeHubContradictionSweepStageOutcome,
    ): void {
        setOutputParam(params, 'SweepCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'SweepBlocked', outcome.Blocked);
        setOutputParam(params, 'SweepSkipped', outcome.Skipped);
        setOutputParam(params, 'SweepPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'GraphsSweptCount', outcome.GraphsSweptCount);
        setOutputParam(params, 'CandidatePairsJudged', outcome.CandidatePairsJudged);
        setOutputParam(params, 'ContradictionsFound', outcome.ContradictionsFound);
        setOutputParam(params, 'SweepCostUSD', outcome.CostUSD);
        setOutputParam(params, 'NeedsStewardReview', outcome.ContradictionsFound > 0);
    }

    /** Overrideable hook running the compiled Canon contradiction sweep. */
    protected async SweepContradictions(
        params: RunActionParams,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<KnowledgeHubContradictionSweepStageOutcome> {
        const runSweep = getBooleanParam(params, 'RunContradictionSweep', true);
        const dryRun = getBooleanParam(params, 'DryRun', false);
        if (!runSweep || dryRun) {
            return {
                Success: true,
                Skipped: true,
                Blocked: false,
                PartialFailure: false,
                GraphsSweptCount: 0,
                CandidatePairsJudged: 0,
                ContradictionsFound: 0,
                CostUSD: 0,
                Message: dryRun
                    ? 'Skipped Canon contradiction sweep writes (DryRun=true).'
                    : 'Skipped Canon contradiction sweep (RunContradictionSweep=false).',
                ResultCode: dryRun ? 'DRY_RUN_SKIPPED' : 'SKIPPED',
            };
        }

        const sweepAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
            BaseAction,
            'Sweep Canon Contradictions',
        );
        if (!sweepAction) {
            return {
                Success: false,
                Skipped: false,
                Blocked: true,
                PartialFailure: false,
                GraphsSweptCount: 0,
                CandidatePairsJudged: 0,
                ContradictionsFound: 0,
                CostUSD: 0,
                Message: "Compiled action 'Sweep Canon Contradictions' is not registered in ClassFactory.",
                ResultCode: 'MISSING_DEPENDENCY',
            };
        }

        const subParams: ActionParam[] = [];
        const graphName = getStringParam(params, 'GraphName');
        if (graphName) subParams.push({ Name: 'GraphName', Value: graphName, Type: 'Input' });
        const aiConfigName = getStringParam(params, 'AIConfigurationName');
        if (aiConfigName) subParams.push({ Name: 'AIConfigurationName', Value: aiConfigName, Type: 'Input' });
        const maxTotalCost = getOptionalNumberParam(params, 'MaxTotalCostUSD');
        if (maxTotalCost !== undefined) subParams.push({ Name: 'MaxTotalCostUSD', Value: maxTotalCost, Type: 'Input' });

        const res = await sweepAction.Run({
            Action: params.Action,
            ContextUser: user,
            Provider: provider,
            Params: subParams,
            Filters: [],
            AbortSignal: params.AbortSignal,
        });

        const graphsSwept = Number(subParams.find((p) => p.Name === 'GraphsSweptCount')?.Value ?? 0) || 0;
        const pairsJudged = Number(subParams.find((p) => p.Name === 'CandidatePairsJudged')?.Value ?? 0) || 0;
        const contradictionsFound = Number(subParams.find((p) => p.Name === 'ContradictionsFound')?.Value ?? 0) || 0;
        const totalCostUSD = Number(subParams.find((p) => p.Name === 'TotalCostUSD')?.Value ?? 0) || 0;

        const isHardBlock =
            !res.Success &&
            (res.ResultCode === 'GRAPH_NOT_FOUND' ||
                res.ResultCode === 'INVALID_CONFIGURATION' ||
                res.ResultCode === 'MISSING_PARAMETER' ||
                res.ResultCode === 'MISSING_PROVIDER');

        return {
            Success: !isHardBlock,
            Skipped: false,
            Blocked: isHardBlock,
            PartialFailure: !isHardBlock && !res.Success,
            GraphsSweptCount: graphsSwept,
            CandidatePairsJudged: pairsJudged,
            ContradictionsFound: contradictionsFound,
            CostUSD: totalCostUSD,
            Message: res.Message ?? `Swept ${graphsSwept} Canon graph(s); found ${contradictionsFound} contradiction(s).`,
            ResultCode: isHardBlock ? res.ResultCode : !res.Success ? 'PARTIAL_FAILURE' : 'SUCCESS',
        };
    }
}

// ── Step 4: Route Canon Steward Review (Conditional) ────────────────────────────────────────

/**
 * Step 4 of `Knowledge Hub: Ingestion & Canon Promotion Workflow` (conditional path when
 * `ContradictionsFound > 0 || NeedsStewardReview === true`).
 *
 * Ships as a clean, privacy-safe notification/queue routing hook so deployments can either
 * visually swap it in Workflow Studio for a `Human` approval / Slack / Teams step or override
 * {@link RouteStewardReview} via `@RegisterClass(BaseAction, ..., 2)`.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RouteStewardReview, 1)
export class KnowledgeHubRouteStewardReviewAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.RouteStewardReview);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const contradictionsFound = getOptionalNumberParam(params, 'ContradictionsFound') ?? 0;
        const graphsSweptCount = getOptionalNumberParam(params, 'GraphsSweptCount') ?? 0;
        const dryRun = getBooleanParam(params, 'DryRun', false);

        const outcome = await this.RouteStewardReview(
            { ContradictionsFound: contradictionsFound, GraphsSweptCount: graphsSweptCount, DryRun: dryRun },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'StewardReviewRouted', outcome.Routed);
        setOutputParam(params, 'StewardReviewQueueCount', outcome.QueueCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.Routed ? 'ROUTED' : 'NO_OP',
            Message: outcome.Message,
        };
    }

    /** Overrideable hook to notify knowledge stewards or dispatch human review tasks. */
    protected async RouteStewardReview(
        context: { readonly ContradictionsFound: number; readonly GraphsSweptCount: number; readonly DryRun: boolean },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<KnowledgeHubStewardReviewOutcome> {
        if (context.DryRun || context.ContradictionsFound <= 0) {
            return {
                Success: true,
                Routed: false,
                QueueCount: 0,
                Message: context.DryRun
                    ? 'Skipped Canon steward review routing (DryRun=true).'
                    : 'No Canon contradictions require steward review.',
            };
        }
        LogStatus(
            `[KnowledgeHubRouteStewardReviewAction] ${context.ContradictionsFound} proposed Canon contradiction(s) across ${context.GraphsSweptCount} graph(s) queued for knowledge steward review.`,
        );
        return {
            Success: true,
            Routed: true,
            QueueCount: context.ContradictionsFound,
            Message: `Queued ${context.ContradictionsFound} Canon contradiction(s) for knowledge steward review.`,
        };
    }
}

// ── Step 5: Finalize Ingestion Cycle ────────────────────────────────────────────────────────

/**
 * Step 5 of `Knowledge Hub: Ingestion & Canon Promotion Workflow`.
 * Aggregates stage health, total USD spend, and steward routing status into a clean final summary.
 */
@RegisterClass(BaseAction, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.FinalizeCycle, 1)
export class KnowledgeHubFinalizeCycleAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveContext(params, KNOWLEDGE_HUB_WORKFLOW_ACTION_NAMES.FinalizeCycle);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const ingestPartial = getBooleanParam(params, 'IngestPartialFailure', false);
        const vectorPartial = getBooleanParam(params, 'VectorSyncPartialFailure', false);
        const sweepPartial = getBooleanParam(params, 'SweepPartialFailure', false);
        const vectorCost = getOptionalNumberParam(params, 'VectorSyncCostUSD') ?? 0;
        const sweepCost = getOptionalNumberParam(params, 'SweepCostUSD') ?? 0;
        const contradictionsFound = getOptionalNumberParam(params, 'ContradictionsFound') ?? 0;
        const stewardRouted = getBooleanParam(params, 'StewardReviewRouted', false);

        const totalCostUSD = Number((vectorCost + sweepCost).toFixed(6));
        const overallSuccess = !ingestPartial && !vectorPartial && !sweepPartial;

        await this.FinalizeCycle(
            {
                OverallSuccess: overallSuccess,
                TotalCostUSD: totalCostUSD,
                ContradictionsFound: contradictionsFound,
                StewardReviewRouted: stewardRouted,
            },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'CycleFinalized', true);
        setOutputParam(params, 'TotalCostUSD', totalCostUSD);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: true,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message:
                `Finalized Knowledge Hub ingestion cycle: overallSuccess=${overallSuccess}, ` +
                `contradictions=${contradictionsFound}, stewardRouted=${stewardRouted}, totalCostUSD=$${totalCostUSD.toFixed(6)}.`,
        };
    }

    /** Overrideable hook invoked when finalizing the Knowledge Hub cycle. */
    protected async FinalizeCycle(
        summary: {
            readonly OverallSuccess: boolean;
            readonly TotalCostUSD: number;
            readonly ContradictionsFound: number;
            readonly StewardReviewRouted: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[KnowledgeHubFinalizeCycleAction] Cycle finalized (success=${summary.OverallSuccess}, ` +
                `contradictions=${summary.ContradictionsFound}, costUSD=$${summary.TotalCostUSD.toFixed(6)}).`,
        );
    }
}
