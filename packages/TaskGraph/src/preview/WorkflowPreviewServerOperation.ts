import { BaseRemotableOperation, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RegisterClass, UUIDSet, UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import { AgentSpecSync } from '@memberjunction/ai-agent-manager';
import { AgentDecisionService, RegisterWorkflowToolRuntimeHost } from '@memberjunction/ai-agents';
import { AIDecisionParams } from '@memberjunction/ai-prompts';
import {
    AIPromptParams,
    ResolveDecisionState,
    SummarizeDecisionAnswers,
    WorkflowDraftToAgentSpec,
    type AgentSpec,
    type AgentStep,
    type MJAIPromptEntityExtended,
    type TaskGraphNodeConfigMap,
    type TaskGraphSpecNode,
    type WorkflowPreviewInput,
    type WorkflowPreviewOptions,
    type WorkflowPreviewOutput,
} from '@memberjunction/ai-core-plus';
import {
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    type WorkflowDraftDocument,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';
import { WorkflowOpenDraftServerOperation } from '../operations/WorkflowDraftOperations';
import { WorkflowDraftStore } from '../operations/workflow-draft-store';
import type { WorkflowCatalog } from '../operations/workflow-live-state';
import { WorkflowPreviewInterpreter } from './WorkflowPreviewInterpreter';
import {
    ConfigurePreviewPrompt,
    CheckPreviewBudget,
    PreviewDecisionRunner,
    PreviewPromptRunner,
    PricePreviewRequest,
    PreviewPriceUnavailableError,
    type PreviewAIRequest,
} from './WorkflowPreviewPricing';

// Bind built-in prompts by their seeded IDs. An identically named prompt cannot replace either.
const INLINE_PREVIEW_PROMPT_ID = 'B2219A43-3DD7-4977-9A44-7351B54EFA94';
const DEFAULT_DECISION_PROMPT_ID = '8D3B91E7-D840-4B1B-B7F0-EDB0C77BE6CB';

/** This adapter gets no task, queue, agent, action, or human-request runner. */
class PreviewAI {
    public constructor(private readonly store: WorkflowDraftStore) {}

    private readonly prompts = new WeakMap<AgentStep, MJAIPromptEntityExtended>();

    public async EstimateUSD(node: TaskGraphSpecNode, payload: WorkflowObject, step: AgentStep): Promise<number | null> {
        return PricePreviewRequest(await this.prepare(node, payload, step));
    }

    public async Run(node: TaskGraphSpecNode, payload: WorkflowObject, remaining: number, step: AgentStep) {
        const request = await this.prepare(node, payload, step);
        if (await PricePreviewRequest(request, remaining) == null) throw new PreviewPriceUnavailableError();
        if (request.Kind === 'Decision') {
            const result = await request.Runner.ExecuteDecision(request.Params);
            await request.Runner.FlushPendingSaves();
            if (!result.success) throw new Error('Preview decision failed.');
            const Result: WorkflowObject = JSON.parse(JSON.stringify(SummarizeDecisionAnswers(result.Answers)));
            return { Result, CostUSD: result.promptRun?.Cost };
        }
        const result = await request.Runner.ExecutePrompt(request.Params);
        // The server entity computes Cost in Save(), which the runner normally queues asynchronously.
        await request.Runner.FlushPendingSaves();
        if (!result.success) throw new Error('Preview prompt failed.');
        const raw = typeof result.result === 'string' ? JSON.parse(result.result) : result.result;
        const Result: WorkflowObject = raw?.payload ?? raw;
        if (!Result || typeof Result !== 'object' || Array.isArray(Result)) throw new Error('Expected a structured preview response.');
        return { Result, CostUSD: result.promptRun?.Cost };
    }

    private async prepare(node: TaskGraphSpecNode, payload: WorkflowObject, step: AgentStep): Promise<PreviewAIRequest> {
        if (node.kind !== 'Prompt' && node.kind !== 'Decision') throw new Error('Unsupported preview AI kind.');
        const config = node.configuration as TaskGraphNodeConfigMap['Prompt' | 'Decision'];
        const inline = node.kind === 'Prompt' && !step.PromptID;
        if (inline && !step.PromptText?.trim()) throw new Error('Missing inline prompt instructions.');
        if (!inline && step.PromptText) throw new Error('Ambiguous prompt definition.');
        const id = step.PromptID || (inline ? INLINE_PREVIEW_PROMPT_ID : DEFAULT_DECISION_PROMPT_ID);
        const params = node.kind === 'Decision' ? new AIDecisionParams() : new AIPromptParams();
        params.prompt = await this.prompt(step, id);
        params.provider = this.store.Provider;
        params.contextUser = this.store.User;
        params.tools = [];
        params.attemptJSONRepair = false;
        params.OmitResultAndMessagesInRunLog = true;
        const parameters = 'templateParameters' in config ? (config.templateParameters ?? {}) : {};
        params.data = inline
            ? {
                  PreviewInstructions: step.PromptText,
                  PreviewParameters: JSON.stringify(parameters),
                  PreviewPayload: JSON.stringify(payload),
                  WorkflowPreview: true,
              }
            : { ...parameters, _CURRENT_PAYLOAD: JSON.stringify(payload), WorkflowPreview: true };
        if (params instanceof AIDecisionParams) return this.decision(params, config as TaskGraphNodeConfigMap['Decision'], payload);
        return { Kind: 'Prompt', Runner: new PreviewPromptRunner(), Params: params };
    }

    private async prompt(step: AgentStep, id: string): Promise<MJAIPromptEntityExtended> {
        const cached = this.prompts.get(step);
        if (cached) return cached;
        const prompts = await this.store.Rows<MJAIPromptEntityExtended>({
            EntityName: 'MJ: AI Prompts',
            ResultType: 'entity_object',
            ExtraFilter: "ID=@id AND Status='Active'",
            Parameters: { id },
        });
        if (prompts.length !== 1) throw new Error('An accessible active preview prompt is required.');
        ConfigurePreviewPrompt(prompts[0]);
        this.prompts.set(step, prompts[0]);
        return prompts[0];
    }

    private decision(params: AIDecisionParams, config: TaskGraphNodeConfigMap['Decision'], payload: WorkflowObject): PreviewAIRequest {
        const state = ResolveDecisionState(config.state, payload);
        if ('ErrorMessage' in state) throw new Error(state.ErrorMessage);
        const mapping = AgentDecisionService.ToDecisionQuestions(config.questions);
        if (mapping.Invalid.length) throw new Error('Invalid decision questions.');
        params.State = state.State;
        params.Questions = mapping.Questions;
        return { Kind: 'Decision', Runner: new PreviewDecisionRunner(), Params: params };
    }
}

async function loadChildren(store: WorkflowDraftStore, catalog: WorkflowCatalog, root: AgentSpec): Promise<Map<string, AgentSpec>> {
    const loaded = new Map<string, AgentSpec>();
    const seen = new UUIDSet([root.ID]);
    const pending = [root];
    while (pending.length) {
        const current = pending.pop();
        for (const step of current.Steps ?? []) {
            if (!step.SubAgentID || seen.Has(step.SubAgentID)) continue;
            seen.Add(step.SubAgentID);
            try {
                const child = catalog.Agent(step.SubAgentID, 'Preview');
                const { Spec } = await AgentSpecSync.LoadFromDatabase(child.ID, store.User, false, store.Provider);
                loaded.set(NormalizeUUID(child.ID), Spec);
                pending.push(Spec);
            } catch {
                // Inaccessible or non-Flow children are deliberately absent and interpreted as Unsupported.
            }
        }
    }
    return loaded;
}

async function simulate(
    store: WorkflowDraftStore,
    artifactID: string | null,
    draft: WorkflowDraftDocument,
    options: WorkflowPreviewOptions,
    preloadedCatalog?: WorkflowCatalog
): Promise<WorkflowPreviewOutput> {
    const { Spec } = WorkflowDraftToAgentSpec(draft);
    const catalog = preloadedCatalog ?? (await store.Catalog());
    if (artifactID) {
        const link = await store.Link('ArtifactID', artifactID);
        if (link) catalog.Agent(link.RecordID, 'Preview');
    }
    for (const key of Object.keys(draft.FixtureRefsByStepID)) {
        if (options.TestStepID && !UUIDsEqual(options.TestStepID, key)) continue;
        const stepLabel = draft.StepsByID[key]?.Name?.trim() || key;
        if (!options.Fixtures?.[key]) throw new Error(`Supply the pinned sample for step "${stepLabel}" to preview.`);
    }
    const children = await loadChildren(store, catalog, Spec);
    const ai = new PreviewAI(store);
    const preview = new WorkflowPreviewInterpreter({
        Names: catalog.Names(Spec),
        ActionMetadata: (name) => catalog.Actions.find((a) => a.Name === name),
        ChildFlow: (_name, id) => children.get(NormalizeUUID(id)),
        EstimateUSD: (node, payload, step) => ai.EstimateUSD(node, payload, step),
        CanLimitOutput: true,
        RunAI: (node, payload, remaining, step) => ai.Run(node, payload, remaining, step),
    });
    return preview.Preview(Spec, options);
}

@RegisterClass(BaseRemotableOperation, 'Workflow.Preview')
export class WorkflowPreviewServerOperation extends BaseRemotableOperation<WorkflowPreviewInput, WorkflowPreviewOutput> {
    public readonly OperationKey = 'Workflow.Preview';
    public override get GrantsServerWriteAuthority(): boolean {
        return false;
    }
    // The resolver gates the operation before dispatch. All requests share this paid-capable endpoint.
    public readonly RequiredScope = 'workflow:write';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
    protected override async InternalExecute(
        input: WorkflowPreviewInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkflowPreviewOutput> {
        CheckPreviewBudget(input.MaxBudgetUSD);
        const store = new WorkflowDraftStore(provider, user);
        if (!input.ArtifactID && input.AgentID) {
            const catalog = await store.Catalog();
            const agent = catalog.Agent(input.AgentID, input.AllowAIExecution === true ? 'Edit' : 'Preview');
            const live = await store.Live(agent.ID);
            return simulate(store, null, live.Draft, input, catalog);
        }
        if (!input.ArtifactID) throw new Error('A workflow ArtifactID or AgentID is required for preview.');
        const version = await store.Read(input.ArtifactID, input.AllowAIExecution === true ? 'Edit' : 'Preview');
        if (input.ArtifactVersionID && !UUIDsEqual(input.ArtifactVersionID, version.ArtifactVersionID))
            throw new Error('Preview version changed.');
        return simulate(store, input.ArtifactID, version.Draft, input);
    }
}

RegisterWorkflowToolRuntimeHost({
    async OpenDraft(input, user, provider) {
        const result = await new WorkflowOpenDraftServerOperation().Execute(input, { user, provider });
        if (!result.Success || !result.Output) throw new Error(result.ErrorMessage || 'Cannot open workflow draft.');
        if (result.Output.ReadOnly || !result.Output.ArtifactID) {
            throw new Error('Insufficient workflow permissions for Edit.');
        }
        return result.Output;
    },
    async Preview(request) {
        const store = new WorkflowDraftStore(request.Provider, request.ContextUser);
        await store.Read(request.ArtifactID, 'Preview');
        return simulate(store, request.ArtifactID, request.Draft, {});
    },
    async Diff(request) {
        const store = new WorkflowDraftStore(request.Provider, request.ContextUser);
        await store.Read(request.ArtifactID, 'Edit');
        const link = await store.Link('ArtifactID', request.ArtifactID);
        if (!link) return ComputeWorkflowDraftDiff(CreateWorkflowDraft(), request.Draft);
        (await store.Catalog()).Agent(link.RecordID, 'Edit');
        return ComputeWorkflowDraftDiff((await store.Live(link.RecordID)).Draft, request.Draft);
    },
});
