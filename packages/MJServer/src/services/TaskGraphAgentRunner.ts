/**
 * @fileoverview MJServer's implementation of the task-graph `TaskAgentRunner` seam.
 *
 * The dispatcher knows *when* a task should run and *what* it depends on, but nothing about how an
 * agent executes. That is injected, so the package stays testable without standing up the agent
 * framework and so a host with a different execution strategy (a queue, a remote worker) can
 * substitute its own.
 *
 * This adapter is the thin translation between the two: it turns a task's input payload and its
 * dependencies' outputs into agent messages, runs the agent, and maps the result back into the
 * shape the dispatcher persists.
 *
 * @module @memberjunction/server
 */
import { AgentRunner } from '@memberjunction/ai-agents';
import { ActionEngineServer } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import { ChatMessageRole } from '@memberjunction/ai';
import { LogError, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJTaskEntity } from '@memberjunction/core-entities';
import {
    CreateWorkflowBudget,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    TASK_SECURITY_ENVELOPE_VERSION,
} from '@memberjunction/ai-core-plus';
import type {
    ActionChange,
    AgentExecutionProgressCallback,
    AgentTreeBudget,
    ExecuteAgentParams,
    TaskSecurityEnvelope,
    WorkflowBudgetBreachDiagnostic,
} from '@memberjunction/ai-core-plus';
import type { TaskAgentRunner, TaskAgentRunParams, TaskAgentRunResult } from '@memberjunction/task-graph';
import { PickUsageMetric, SumUsageTokenPair } from './taskGraphUsageMetrics.js';

/**
 * Runs a task-graph agent node. The agent run starts under the node's security envelope exactly as
 * the submitting run was bounded: the same run scope (tenant, secondary dimensions, host-assigned
 * search scopes), audience and bound parameters, starting tainted when the node's input is, and
 * without the actions a tainted run may not call ({@link TaintedActionRemovals}); one that becomes
 * tainted mid-run has those actions refused at each call (`BaseAgent`).
 */
export class TaskGraphAgentRunner implements TaskAgentRunner {
    public readonly EnforcesSecurityEnvelope = true;

    public async RunAgentForTask(params: TaskAgentRunParams): Promise<TaskAgentRunResult> {
        let runAsServerWork: (<T>(fn: () => T) => T) | undefined;
        try {
            const scopeMgr = ServerOperationScopeManager?.Instance;
            if (scopeMgr && typeof scopeMgr.RunAsServerWork === 'function') {
                runAsServerWork = (fn) => scopeMgr.RunAsServerWork(fn);
            }
        } catch {
            // Partial unit-test mocks of @memberjunction/core may omit ServerOperationScopeManager.
        }
        return runAsServerWork
            ? runAsServerWork(() => this.runAgentForTaskRoot(params))
            : this.runAgentForTaskRoot(params);
    }

    private async runAgentForTaskRoot(params: TaskAgentRunParams): Promise<TaskAgentRunResult> {
        try {
            const agent = await params.Provider.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', params.ContextUser);
            if (!(await agent.Load(params.AgentID))) {
                return { Success: false, ErrorMessage: `Agent ${params.AgentID} could not be loaded.` };
            }

            const parentRun = await this.loadSubmittingRun(params);
            const actingUser = this.resolveActingUser(parentRun?.UserID, params.ContextUser, params.SecurityEnvelope);
            const engineLoaded = (AIEngine.Instance?.Agents?.length ?? 0) > 0;
            if (engineLoaded && actingUser && typeof AIEngine.Instance.CanUserRunAgent === 'function') {
                const permitted = await AIEngine.Instance.CanUserRunAgent(agent.ID, actingUser);
                if (!permitted) {
                    return {
                        Success: false,
                        ErrorMessage: `User does not have permission to run agent "${agent.Name}".`,
                    };
                }
            }

            let configurationId: string | undefined;
            const requestedPreset = params.ConfigurationPresetName?.trim();
            if (requestedPreset) {
                const matched = AIEngine.Instance.FindActiveAgentConfigurationPreset(agent.ID, requestedPreset);
                if (!matched) {
                    const presets = AIEngine.Instance.GetAgentConfigurationPresets(agent.ID, true);
                    const available = presets.map((p) => p.Name).join(', ') || 'none';
                    return {
                        Success: false,
                        ErrorMessage: `Agent '${agent.Name || params.AgentID}' has no active preset '${requestedPreset}'. Available: ${available}.`,
                    };
                }
                configurationId = matched.AIConfigurationID ?? undefined;
            } else {
                configurationId = parentRun?.ConfigurationID ?? undefined;
            }

            const parentAgentHierarchy = this.buildParentAgentHierarchy(parentRun, params);
            const taskContext = await this.resolveTaskContext(params);
            const conversationDetailId =
                parentRun?.ConversationDetailID ?? taskContext.conversationDetailId ?? undefined;

            const env = params.SecurityEnvelope;
            // Every node runs under an envelope, a clean one when the graph carries none: it is how the run
            // knows it is a graph step and refuses egress if it becomes tainted mid-run (BaseAgent).
            const envelopeParams = await TaskGraphEnvelopeRunParams(env ?? CLEAN_NODE_ENVELOPE, actingUser);

            const runner = new AgentRunner(params.Provider);
            const workflowBudgetParams = this.buildWorkflowBudgetRunParams(params);
            const result = await runner.RunAgent({
                agent,
                provider: params.Provider,
                conversationMessages: [{
                    role: ChatMessageRole.user,
                    content: this.buildPrompt(params, taskContext.name, taskContext.description),
                }],
                contextUser: actingUser,
                conversationId: parentRun?.ConversationID ?? undefined,
                // A task-graph step receives its explicit InputPayload and DependencyOutputs.
                // Passing an empty inputArtifacts array prevents AgentRunner.hydrateConversationArtifacts
                // from loading unrelated artifacts from earlier turns in the conversation and tempting
                // the step agent to emit `version-source` against a prior turn's artifact.
                inputArtifacts: [],
                // Inherited from the graph, so a graph this run goes on to emit is one hop deeper
                // rather than starting the chain over. Without it MAX_REINVOKE_DEPTH never fires.
                continuationDepth: params.ContinuationDepth ?? 0,
                parentRun,
                parentAgentHierarchy,
                configurationId,
                // The bridge from the agent's own progress stream up to graph-level observers: the
                // dispatcher turns these into rate-limited `NodeProgress` frames, which is how a
                // running Agent step shows "what it is doing right now" on the workflow canvas.
                onProgress: this.bridgeProgress(params),
                ...workflowBudgetParams,
                ...envelopeParams,
            });

            const success = result?.success === true;
            const createdArtifacts: Array<{
                artifactId: string;
                versionId?: string;
                versionNumber?: number;
                name?: string;
                typeName?: string;
            }> = [];
            const seenArtifactIds = new Set<string>();
            const pushArtifact = (entry: {
                artifactId: string;
                versionId?: string;
                versionNumber?: number;
                name?: string;
                typeName?: string;
            }) => {
                if (!entry.artifactId) return;
                const key = entry.artifactId.toLowerCase();
                if (seenArtifactIds.has(key)) return;
                seenArtifactIds.add(key);
                createdArtifacts.push(entry);
            };

            if (
                success &&
                result?.payload != null &&
                conversationDetailId &&
                result.artifactDirective?.behavior !== 'suppress' &&
                typeof runner.ProcessAgentArtifacts === 'function'
            ) {
                try {
                    // Each step in a task graph is an independent workflow node and multiple steps
                    // in the same graph share the originating ConversationDetailID. Enforcing
                    // `behavior: 'create-new'` (while preserving any directive name/description)
                    // prevents a step from accidentally versioning an earlier turn's artifact or
                    // overwriting a sibling DAG step's artifact via FindPreviousArtifactForMessage.
                    const stepArtifactResult = {
                        ...result,
                        artifactDirective: {
                            ...result.artifactDirective,
                            behavior: 'create-new' as const,
                        },
                    };
                    const persisted = await runner.ProcessAgentArtifacts(
                        stepArtifactResult,
                        conversationDetailId,
                        undefined,
                        actingUser,
                        params.Provider,
                    );
                    if (persisted?.artifactId) {
                        const directiveName = result.artifactDirective?.name;
                        const payloadTitle =
                            typeof result.payload === 'object' && result.payload !== null && !Array.isArray(result.payload)
                                ? (result.payload as Record<string, unknown>)['title']
                                : undefined;
                        pushArtifact({
                            artifactId: persisted.artifactId,
                            versionId: persisted.versionId,
                            versionNumber: persisted.versionNumber,
                            name: typeof directiveName === 'string' && directiveName.trim()
                                ? directiveName.trim()
                                : typeof payloadTitle === 'string' && payloadTitle.trim()
                                  ? payloadTitle.trim()
                                  : undefined,
                        });
                    }
                } catch (artifactErr) {
                    LogError(
                        `[TaskGraphAgentRunner] Task ${params.TaskID}: artifact persistence failed (non-fatal): ` +
                        `${artifactErr instanceof Error ? artifactErr.message : String(artifactErr)}`,
                    );
                }
            }

            if (
                success &&
                result?.fileOutputs?.length &&
                conversationDetailId &&
                result.artifactDirective?.behavior !== 'suppress' &&
                typeof runner.ProcessFileArtifacts === 'function'
            ) {
                try {
                    const fileArtifacts = await runner.ProcessFileArtifacts(
                        result.fileOutputs,
                        conversationDetailId,
                        actingUser,
                        result.resolvedStorageAccountId,
                        params.Provider,
                    );
                    for (const fa of fileArtifacts ?? []) {
                        pushArtifact({
                            artifactId: fa.artifactId,
                            versionId: fa.versionId,
                            versionNumber: fa.versionNumber,
                        });
                    }
                } catch (artifactErr) {
                    LogError(
                        `[TaskGraphAgentRunner] Task ${params.TaskID}: file artifact persistence failed (non-fatal): ` +
                        `${artifactErr instanceof Error ? artifactErr.message : String(artifactErr)}`,
                    );
                }
            }

            const touched = result?.touchedArtifacts;
            if (success && Array.isArray(touched)) {
                for (const item of touched) {
                    if (item?.ArtifactID) {
                        pushArtifact({
                            artifactId: item.ArtifactID,
                            versionId: item.ArtifactVersionID,
                            versionNumber: item.VersionNumber,
                            name: item.Name,
                            typeName: item.ArtifactTypeName,
                        });
                    }
                }
            }

            const agentRun = result?.agentRun;
            const costUsd = PickUsageMetric([
                agentRun?.TotalCostRollup,
                agentRun?.TotalCost,
            ]);
            const tokensUsed = PickUsageMetric([
                agentRun?.TotalTokensUsedRollup,
                agentRun?.TotalTokensUsed,
                SumUsageTokenPair(agentRun?.TotalPromptTokensUsedRollup, agentRun?.TotalCompletionTokensUsedRollup),
                SumUsageTokenPair(agentRun?.TotalPromptTokensUsed, agentRun?.TotalCompletionTokensUsed),
            ]);

            const normalizedLimitExceeded = this.normalizeLimitExceededDiagnostic(
                result?.limitExceeded,
                params,
                costUsd
            );

            return {
                Success: success,
                Output: this.extractOutput(result, createdArtifacts),
                ErrorMessage: success ? undefined : (agentRun?.ErrorMessage ?? 'Agent execution failed'),
                AgentRunID: agentRun?.ID,
                // The run reports what it ingested, including the taint it was seeded with.
                IsOutputTainted: (result?.taintedSources?.length ?? 0) > 0 || env?.IsRunTainted === true,
                ...(costUsd !== undefined ? { CostUsd: costUsd } : {}),
                ...(tokensUsed !== undefined ? { TokensUsed: tokensUsed } : {}),
                ...(normalizedLimitExceeded ? { LimitExceeded: normalizedLimitExceeded } : {}),
            };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[TaskGraphAgentRunner] Task ${params.TaskID} failed: ${message}`);
            return { Success: false, ErrorMessage: message };
        }
    }


    private buildWorkflowBudgetRunParams(params: TaskAgentRunParams): {
        treeBudget?: AgentTreeBudget;
        workflowMaxCostUsd?: number;
        workflowMaxDurationMs?: number;
        workflowStartedAtMs?: number;
    } {
        const wf = params.WorkflowBudget;
        if (!wf) {
            return {};
        }
        const wholeWorkflowMaxCostUsd = wf.WorkflowMaxCostUsd ?? wf.RemainingCostUsd;
        const priorCostUsd = Math.max(0, wf.CumulativeCostUsd ?? 0);
        const childTreeBudget = CreateWorkflowBudget({
            WorkflowMaxCostUsd: wholeWorkflowMaxCostUsd,
            WorkflowMaxDurationMs: wf.WorkflowMaxDurationMs,
            WorkflowStartedAtMs: wf.WorkflowStartedAtMs,
            InitialCumulativeCostUsd: priorCostUsd,
        });
        return {
            treeBudget: childTreeBudget,
            ...(wholeWorkflowMaxCostUsd !== undefined ? { workflowMaxCostUsd: wholeWorkflowMaxCostUsd } : {}),
            ...(wf.WorkflowMaxDurationMs !== undefined ? { workflowMaxDurationMs: wf.WorkflowMaxDurationMs } : {}),
            ...(wf.WorkflowStartedAtMs !== undefined ? { workflowStartedAtMs: wf.WorkflowStartedAtMs } : {}),
        };
    }

    private normalizeLimitExceededDiagnostic(
        diagnostic: WorkflowBudgetBreachDiagnostic | undefined,
        params: TaskAgentRunParams,
        childCostUsd: number | undefined
    ): WorkflowBudgetBreachDiagnostic | undefined {
        if (!diagnostic) {
            return undefined;
        }
        const wf = params.WorkflowBudget;
        if (!wf || diagnostic.Dimension !== 'CostUsd' || wf.WorkflowMaxCostUsd === undefined) {
            return diagnostic;
        }
        // If a downstream mock or custom runner ignored the seeded treeBudget and reported RemainingCostUsd as Limit,
        // normalize Limit to the whole-workflow cap and CumulativeCostUsd to PriorCost + ChildCost.
        if (diagnostic.Limit === wf.WorkflowMaxCostUsd) {
            return diagnostic;
        }
        const priorCost = Math.max(0, wf.CumulativeCostUsd ?? 0);
        const childSpend = Math.max(0, childCostUsd ?? diagnostic.CumulativeCostUsd);
        const totalCumulative = priorCost + childSpend;
        return {
            ...diagnostic,
            Limit: wf.WorkflowMaxCostUsd,
            CumulativeCostUsd: totalCumulative,
            CurrentValue: totalCumulative,
            Reason: `Workflow USD cost budget exceeded ($${totalCumulative.toFixed(4)}/$${wf.WorkflowMaxCostUsd.toFixed(4)}; elapsed ${diagnostic.ElapsedWallClockMs}ms)`,
        };
    }

    /**
     * Who the agent runs as. The dispatcher already decided (`ContextUser`), and when the graph carries
     * the caller's tenant context or API-key scope it handed over a per-task clone stamped with them:
     * that clone is never swapped for the shared cached user, which carries neither.
     */
    private resolveActingUser(
        ownerUserId: string | null | undefined,
        contextUser: UserInfo,
        env: TaskSecurityEnvelope | undefined,
    ): UserInfo {
        if (!ownerUserId || UUIDsEqual(ownerUserId, contextUser.ID) || env?.CallerTenantContext || env?.CallerAPIKeyScope) {
            return contextUser;
        }
        try {
            const users = UserCache.Instance?.Users ?? UserCache.Users ?? [];
            const matched = users.find((u) => UUIDsEqual(u.ID, ownerUserId));
            if (matched) {
                return matched;
            }
        } catch {
            // Fall back to params.ContextUser when UserCache is not initialized.
        }
        return contextUser;
    }

    /**
     * Resolves the step task's `Name`, `Description`, and originating `ConversationDetailID`
     * (falling back to the parent workflow task row for `ConversationDetailID`).
     */
    private async resolveTaskContext(params: TaskAgentRunParams): Promise<{
        name: string | null;
        description: string | null;
        conversationDetailId: string | null;
    }> {
        if (!params.TaskID) {
            return { name: null, description: null, conversationDetailId: null };
        }
        try {
            const task = await params.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', params.ContextUser);
            if (!(await task.Load(params.TaskID))) {
                return { name: null, description: null, conversationDetailId: null };
            }
            const rawDesc = (task.Description || '').trim();
            const cleanDesc = rawDesc.split(/\n\n--- (?:Output|Error) ---\n/)[0]?.trim() || null;
            let conversationDetailId = task.ConversationDetailID ?? null;
            if (!conversationDetailId && task.ParentID) {
                const parentTask = await params.Provider.GetEntityObject<MJTaskEntity>('MJ: Tasks', params.ContextUser);
                if (await parentTask.Load(task.ParentID)) {
                    conversationDetailId = parentTask.ConversationDetailID ?? null;
                }
            }
            return {
                name: task.Name?.trim() || null,
                description: cleanDesc,
                conversationDetailId,
            };
        } catch {
            return { name: null, description: null, conversationDetailId: null };
        }
    }

    /**
     * Adapts the agent framework's progress callback onto the dispatcher's plain sink.
     *
     * Undefined when nobody is listening, so the agent run pays nothing for observability it is not
     * providing. Never throws — a progress announcement must not be able to fail the step.
     */
    private bridgeProgress(params: TaskAgentRunParams): AgentExecutionProgressCallback | undefined {
        const sink = params.OnProgress;
        if (!sink) return undefined;
        return (progress) => {
            try {
                sink(progress.message, progress.percentage);
            } catch {
                // The dispatcher's sink already guards itself; this is belt over braces.
            }
        };
    }

    /**
     * The run that submitted this graph, as the entity `RunAgent` wants for `parentRun`.
     *
     * **Why this link is worth a load.** It sets `ParentRunID` on the spawned run, which turns a
     * workflow's total cost into one indexed sum over `RootParentRunID` rather than a walk of the
     * graph, and gives the run a "started by" trail someone can follow back. Without it every
     * dispatched run looks like it began from nowhere.
     *
     * Undefined — never a throw — when there is no submitting run or it cannot be read. A graph
     * submitted by a schedule, by MCP, or by a person genuinely has no parent run, and failing the
     * step because its provenance is unavailable would trade real work for a bookkeeping detail.
     */
    private async loadSubmittingRun(params: TaskAgentRunParams): Promise<MJAIAgentRunEntityExtended | undefined> {
        if (!params.SubmittingAgentRunID) return undefined;
        try {
            const run = await params.Provider.GetEntityObject<MJAIAgentRunEntityExtended>(
                'MJ: AI Agent Runs',
                params.ContextUser,
            );
            if (await run.Load(params.SubmittingAgentRunID)) return run;
            // Not found is logged like a throw (#4623): with no parentRun a Flow agent takes the
            // top-level default and dispatches, so this task would complete before its work runs.
            LogError(
                `[TaskGraphAgentRunner] Task ${params.TaskID}: submitting run ` +
                `${params.SubmittingAgentRunID} was not found; the spawned run will have no parent ` +
                `link, and a Flow agent in it will dispatch rather than run in this task.`,
            );
            return undefined;
        } catch (e) {
            LogError(
                `[TaskGraphAgentRunner] Task ${params.TaskID}: submitting run ` +
                `${params.SubmittingAgentRunID} could not be loaded; the spawned run will have no ` +
                `parent link. ${e instanceof Error ? e.message : String(e)}`,
            );
            return undefined;
        }
    }

    /**
     * Reads the root-first ancestor agent name hierarchy carried on the task from when its graph was
     * submitted (`params.ParentAgentHierarchy`), falling back to the submitting run's own agent name
     * when no hierarchy was persisted on the parent task.
     */
    private buildParentAgentHierarchy(
        parentRun: MJAIAgentRunEntityExtended | undefined,
        params: TaskAgentRunParams,
    ): string[] | undefined {
        if (Array.isArray(params.ParentAgentHierarchy)) {
            const carried = params.ParentAgentHierarchy
                .filter((name): name is string => typeof name === 'string')
                .map((name) => name.trim())
                .filter((name) => name.length > 0);
            if (carried.length > 0) {
                return carried;
            }
        }
        const submittingAgentName = parentRun?.Agent?.trim();
        return submittingAgentName ? [submittingAgentName] : undefined;
    }

    /**
     * Builds the agent's instruction from the task's name/description, its structured input payload,
     * and its dependencies' outputs.
     *
     * Dependency outputs are included inline because a task's whole reason for depending on another
     * is to consume what it produced. They are rendered as labelled JSON rather than prose so the
     * agent can parse them reliably rather than inferring structure from formatting.
     */
    private buildPrompt(
        params: TaskAgentRunParams,
        taskName?: string | null,
        taskDescription?: string | null,
    ): string {
        const sections: string[] = [];

        if (taskName || taskDescription) {
            const header = taskName ? `## Task: ${taskName}` : '## Task Description';
            sections.push(taskDescription ? `${header}\n${taskDescription}` : header);
        }

        if (params.InputPayload != null) {
            sections.push(`## Task input\n\`\`\`json\n${JSON.stringify(params.InputPayload, null, 2)}\n\`\`\``);
        }

        if (params.DependencyOutputs.size > 0) {
            const rendered = [...params.DependencyOutputs.entries()]
                .map(([taskID, output]) => `### Output of task ${taskID}\n\`\`\`json\n${JSON.stringify(output, null, 2)}\n\`\`\``)
                .join('\n\n');
            sections.push(`## Results from prerequisite tasks\n\n${rendered}`);
        }

        return sections.length > 0
            ? sections.join('\n\n')
            : 'Execute this task.';
    }

    /**
     * Prefers a structured payload over prose so downstream tasks get data rather than text,
     * while preserving `agentRun.Message` when the payload object has no `message`/`summary`
     * property (e.g., when a sub-agent returns a clarification question or human-readable summary)
     * and normalizing `results` / `result` / `succeeded` for downstream condition evaluation.
     */
    private extractOutput(
        result: unknown,
        createdArtifacts: ReadonlyArray<{
            artifactId: string;
            versionId?: string;
            versionNumber?: number;
            name?: string;
            typeName?: string;
        }> = [],
    ): unknown {
        const r = result as {
            success?: boolean;
            payload?: unknown;
            agentRun?: { Message?: string; FinalStep?: string };
        } | null;
        const runMessage = typeof r?.agentRun?.Message === 'string' ? r.agentRun.Message.trim() : '';
        const isChatStop = r?.agentRun?.FinalStep === 'Chat';
        const artifactFields = createdArtifacts.length > 0 ? { createdArtifacts: [...createdArtifacts] } : {};
        if (r?.payload != null) {
            if (typeof r.payload === 'object' && !Array.isArray(r.payload)) {
                const payloadObj = r.payload as Record<string, unknown>;
                const enriched: Record<string, unknown> = { ...payloadObj, ...artifactFields };

                if (
                    enriched.results &&
                    typeof enriched.results === 'object' &&
                    !Array.isArray(enriched.results)
                ) {
                    for (const [k, v] of Object.entries(enriched.results as Record<string, unknown>)) {
                        if (enriched[k] === undefined) {
                            enriched[k] = v;
                        }
                    }
                }
                if (enriched.results !== undefined && enriched.result === undefined) {
                    enriched.result = enriched.results;
                } else if (enriched.result !== undefined && enriched.results === undefined) {
                    enriched.results = enriched.result;
                }

                if (runMessage && enriched.message == null && enriched.summary == null) {
                    enriched.message = runMessage;
                }
                if (isChatStop) {
                    enriched.finalStep = 'Chat';
                } else if (typeof r.success === 'boolean' && enriched.succeeded === undefined) {
                    enriched.succeeded = r.success;
                }
                return enriched;
            }
            return r.payload;
        }
        if (runMessage || createdArtifacts.length > 0) {
            return isChatStop
                ? { ...(runMessage ? { message: runMessage } : {}), finalStep: 'Chat', ...artifactFields }
                : { ...(runMessage ? { message: runMessage } : {}), succeeded: r?.success === true, ...artifactFields };
        }
        return null;
    }
}

/** The envelope of a graph step whose graph carries no constraint and no taint. */
const CLEAN_NODE_ENVELOPE: TaskSecurityEnvelope = { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false };

/**
 * The `RunAgent` parameters that start an agent run under a task-graph envelope: the envelope itself
 * (which seeds the run's taint, turns on BaseAgent's egress gate for taint gained mid-run, and bounds any
 * graph the run submits), the run scope, audience and bound parameters exactly as the submitting run had
 * them, and the removals for a run that starts tainted. Used for a graph's agent nodes and for the
 * `reinvoke` continuation turn (`TaskGraphContinuationDeliverer`), so both run under the same constraints.
 * `actingUser` must already carry the caller's tenant context when the envelope names one.
 */
export async function TaskGraphEnvelopeRunParams(
    env: TaskSecurityEnvelope,
    actingUser: UserInfo,
): Promise<Partial<ExecuteAgentParams>> {
    const scope = env.RunScope;
    let audienceParam: ExecuteAgentParams['Audience'] | undefined;
    if (env.Audience) {
        if ('Mode' in env.Audience && env.Audience.Mode === 'ScopeCommonReach') {
            audienceParam = { Mode: 'ScopeCommonReach' };
        } else if ('ReaderUserIDs' in env.Audience && env.Audience.ReaderUserIDs.length > 0) {
            audienceParam = { Mode: 'Intersection', UserIDs: [...env.Audience.ReaderUserIDs] };
        }
    }
    const removals = env.IsRunTainted ? await taintedActionRemovals(actingUser) : [];
    return {
        SecurityEnvelope: env,
        ...(env.UntrustedExternalSender === true ? { UntrustedExternalSender: true } : {}),
        ...(env.BoundActionParams ? { boundActionParams: structuredClone(env.BoundActionParams) } : {}),
        ...(audienceParam ? { Audience: audienceParam } : {}),
        ...(scope?.PrimaryScopeEntityName ? { PrimaryScopeEntityName: scope.PrimaryScopeEntityName } : {}),
        ...(scope?.PrimaryScopeRecordID ? { PrimaryScopeRecordID: scope.PrimaryScopeRecordID } : {}),
        ...(scope?.SecondaryScopes ? { SecondaryScopes: structuredClone(scope.SecondaryScopes) } : {}),
        ...(scope?.SearchScopeIDs ? { SearchScopeIDs: [...scope.SearchScopeIDs] } : {}),
        ...(removals.length > 0 ? { actionChanges: removals } : {}),
    };
}

/** {@link TaintedActionRemovals} over the action engine's catalog. */
async function taintedActionRemovals(actingUser: UserInfo): Promise<ActionChange[]> {
    await ActionEngineServer.Instance.Config(false, actingUser);
    return TaintedActionRemovals(ActionEngineServer.Instance.Actions);
}

/**
 * The action change that takes every `disallowWhenTainted` action away from a tainted run and all of
 * its sub-agents. An action node's runner refuses those actions itself; an agent node would otherwise
 * call them from inside the run, past that gate.
 */
export function TaintedActionRemovals(actions: ReadonlyArray<{ ID: string; Config_Object: { disallowWhenTainted?: boolean } | null }>): ActionChange[] {
    const ids = actions.filter((a) => a.Config_Object?.disallowWhenTainted === true).map((a) => a.ID);
    return ids.length > 0 ? [{ scope: 'global', mode: 'remove', actionIds: ids }] : [];
}
