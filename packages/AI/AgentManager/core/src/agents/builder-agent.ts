import { BaseAgent } from '@memberjunction/ai-agents';
import { ExecuteAgentParams, AgentConfiguration, BaseAgentNextStep, AgentSpec } from '@memberjunction/ai-core-plus';
import { IsValidUUID, RegisterClass, UUIDSet } from '@memberjunction/global';
import { IMetadataProvider, Metadata, LogError, RunView, WellKnownUserSource } from '@memberjunction/core';
import { MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import { CollectAgentActionRefs, ValidateAgentActions } from '../agent-spec-actions';
import { ComputeAgentSpecDiff, DiagnoseAgentSpec, FormatAgentSpecDiffMarkdown } from '../agent-spec-diagnostics';
import { AgentSpecSync, type AgentSpecSyncMutation } from '../agent-spec-sync';
import { TemplateEngineServer } from '@memberjunction/templates';
import { AIEngineBase } from '@memberjunction/ai-engine-base';

/**
 * Builder Agent - Persists validated AgentSpec to database via AgentSpecSync
 *
 * This is a code-based agent that overrides executeAgentInternal to bypass
 * the normal chat loop and directly execute persistence logic. It receives
 * a validated AgentSpec from the Architect Agent and saves it to the database
 * using AgentSpecSync.
 *
 * Key responsibilities:
 * - Receive validated AgentSpec from payload
 * - Create AgentSpecSync instance
 * - Persist to database
 * - Track mutations in AI Agent Run Steps table
 * - Return success with created agent ID, or failure with error details
 *
 * This agent does NOT iterate - it runs once and returns Success or Failed.
 */
@RegisterClass(BaseAgent, 'AgentBuilderAgent')
export class AgentBuilderAgent extends BaseAgent {

    /**
     * Override executeAgentInternal to run code instead of chat loop.
     *
     * Directly creates the AI Agent Run Step with mutations from AgentSpecSync.
     */
    protected override async executeAgentInternal<P>(
        params: ExecuteAgentParams<P>,
        _config: AgentConfiguration
    ): Promise<{ finalStep: BaseAgentNextStep<P>; stepCount: number }> {
        const provider = params.provider ?? Metadata.Provider;
        try {
            if (!params.contextUser) throw new Error('Building an agent requires a context user.');
            const spec = params.payload as AgentSpec;
            if (!spec?.Name) throw new Error('AgentSpec is missing required Name field');
            await this.requireDirectBuild(spec, params, provider);
            const notes = await this.review(spec, params);
            const sync = new AgentSpecSync(spec, params.contextUser, provider);
            if (IsValidUUID(spec.ID)) sync.MarkLoaded();
            const result = await sync.SaveToDatabase(true, { RequireTransaction: true });
            if (!result.success) throw new Error(result.errorMessage || 'Failed to save the agent.');

            // A refresh/audit problem after commit must not invite a duplicate creation retry.
            try {
                await provider.Refresh();
                await TemplateEngineServer.Instance.Config(true, params.contextUser);
                await AIEngineBase.Instance.Config(true, params.contextUser);
            } catch (error) {
                LogError(`Builder refresh failed: ${String(error)}`);
                notes.push('The agent was saved but caches could not be refreshed.');
            }
            await this.recordResult(params, provider, result.mutations);
            return {
                finalStep: {
                    terminate: true, step: 'Success',
                    reasoning: [`Saved "${spec.Name}" with ID ${result.agentId}.`, ...notes].join('\n'),
                    newPayload: sync.Spec as P,
                },
                stepCount: 2,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (params.contextUser) await this.recordResult(params, provider, [], message);
            return { finalStep: { terminate: true, step: 'Failed', reasoning: `Failed to save agent: ${message}` }, stepCount: 2 };
        }
    }

    /** Check root and recursively persisted child agents. A caller-hidden draft is still protected. */
    private async requireDirectBuild<P>(spec: AgentSpec, params: ExecuteAgentParams<P>, provider: IMetadataProvider): Promise<void> {
        const reason = 'Use WorkflowToolLibrary to co-author the draft and Workflow.Publish to apply reviewed changes.';
        if (params.inputArtifacts?.some(artifact => artifact.typeName.trim().toLowerCase() === 'workflow' ||
            artifact.toolLibraryClass === 'WorkflowToolLibrary')) throw new Error(reason);
        const ids = new UUIDSet();
        const collect = (agent: AgentSpec) => {
            if (IsValidUUID(agent.ID)) ids.Add(agent.ID);
            for (const child of agent.SubAgents ?? []) if (child.Type === 'child') collect(child.SubAgent);
        };
        collect(spec);
        if (!ids.Size) return;
        // fls-guard: only check existence of a protected link. No link data is returned to the model or caller.
        const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
        const entity = provider.EntityByName('MJ: AI Agents');
        if (!system || !entity) throw new Error('Cannot verify draft protection. ' + reason);
        const parameters = Object.fromEntries([...ids].map((id, i) => ['agent' + i, id.toLowerCase()]));
        const placeholders = Object.keys(parameters).map(name => '@' + name).join(',');
        const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>({
            EntityName: 'MJ: Record Artifacts', Fields: ['ID'], ResultType: 'simple', MaxRows: 1,
            ExtraFilter: "Role='Workflow Draft' AND EntityID=@entity AND LOWER(RecordID) IN (" + placeholders + ')',
            Parameters: { entity: entity.ID, ...parameters }, BypassCache: true, SkipTotalRowCount: true,
        }, system);
        if (!result.Success || result.Results.length) throw new Error(reason);
    }

    /** Repeat validation against caller-visible actions and compare edits with the stored agent. */
    private async review<P>(spec: AgentSpec, params: ExecuteAgentParams<P>): Promise<string[]> {
        const { Actions, Errors } = await ValidateAgentActions(CollectAgentActionRefs(spec), params);
        const report = DiagnoseAgentSpec(spec, { Actions });
        const notes: string[] = [];
        for (const finding of report.Findings) {
            if (finding.Severity === 'info') continue;
            const line = `[${finding.Code}] ${finding.Path}: ${finding.Message} ${finding.Recommendation}`;
            (finding.Severity === 'error' ? Errors : notes).push(line);
        }
        if (Errors.length) throw new Error([...Errors, ...notes].join('\n'));
        if (IsValidUUID(spec.ID)) {
            const current = await AgentSpecSync.LoadFromDatabase(spec.ID, params.contextUser, false, params.provider);
            notes.push(FormatAgentSpecDiffMarkdown(ComputeAgentSpecDiff(current.Spec, spec)));
        }
        return notes;
    }

    private async recordResult<P>(
        params: ExecuteAgentParams<P>, provider: IMetadataProvider, mutations: AgentSpecSyncMutation[], failure?: string,
    ): Promise<void> {
        if (!params.parentRun?.ID) return;
        try {
            const step = await provider.GetEntityObject<MJAIAgentRunStepEntityExtended>('MJ: AI Agent Run Steps', params.contextUser);
            step.AgentRunID = params.parentRun.ID;
            step.StepNumber = 2; // The Architect validated the first step.
            step.StepType = 'Decision';
            step.StepName = 'Sync Agent Spec';
            step.Status = failure ? 'Failed' : 'Completed';
            step.Success = !failure;
            step.StartedAt = new Date();
            step.CompletedAt = new Date();
            if (failure) step.ErrorMessage = failure;
            step.InputData = JSON.stringify(params.payload);
            step.PayloadAtStart = step.InputData;
            step.OutputData = JSON.stringify(failure ? { error: failure } : mutations);
            step.PayloadAtEnd = step.PayloadAtStart;
            if (!(await step.Save())) throw new Error(step.LatestResult?.CompleteMessage || 'Run step save failed');
        } catch (error) {
            LogError(`Could not record Builder outcome: ${String(error)}`);
        }
    }
}
