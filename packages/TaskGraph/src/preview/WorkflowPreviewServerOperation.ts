import { BaseRemotableOperation, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RegisterClass, UUIDSet, UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import { AgentSpecSync } from '@memberjunction/ai-agent-manager';
import { AgentDecisionService, RegisterWorkflowToolRuntimeHost } from '@memberjunction/ai-agents';
import { AIDecisionParams, AIDecisionRunner, AIPromptRunner } from '@memberjunction/ai-prompts';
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
import { WorkflowDraftStore } from '../operations/workflow-draft-store';
import type { WorkflowCatalog } from '../operations/workflow-live-state';
import { WorkflowPreviewInterpreter } from './WorkflowPreviewInterpreter';

// Bind built-in prompts by their seeded IDs. An identically named prompt cannot replace either.
const INLINE_PREVIEW_PROMPT_ID = 'B2219A43-3DD7-4977-9A44-7351B54EFA94';
const DEFAULT_DECISION_PROMPT_ID = '8D3B91E7-D840-4B1B-B7F0-EDB0C77BE6CB';

/** This adapter gets no task, queue, agent, action, or human-request runner. */
class PreviewAI {
    public constructor(private readonly store: WorkflowDraftStore) {}

    public async Run(node: TaskGraphSpecNode, payload: WorkflowObject, step: AgentStep) {
        if (node.kind !== 'Prompt' && node.kind !== 'Decision') throw new Error('Unsupported preview AI kind.');
        const config = node.configuration as TaskGraphNodeConfigMap['Prompt' | 'Decision'];
        const inline = node.kind === 'Prompt' && !step.PromptID;
        if (inline && !step.PromptText?.trim()) throw new Error('Missing inline prompt instructions.');
        if (!inline && step.PromptText) throw new Error('Ambiguous prompt definition.');
        const id = step.PromptID || (inline ? INLINE_PREVIEW_PROMPT_ID : DEFAULT_DECISION_PROMPT_ID);
        const prompts = await this.store.Rows<MJAIPromptEntityExtended>({
            EntityName: 'MJ: AI Prompts',
            ResultType: 'entity_object',
            ExtraFilter: "ID=@id AND Status='Active'",
            Parameters: { id },
        });
        if (prompts.length !== 1) throw new Error('An accessible active preview prompt is required.');
        const params = node.kind === 'Decision' ? new AIDecisionParams() : new AIPromptParams();
        params.prompt = prompts[0];
        params.provider = this.store.Provider;
        params.contextUser = this.store.User;
        params.tools = [];
        params.OmitResultAndMessagesInRunLog = true;
        const parameters = 'templateParameters' in config ? (config.templateParameters ?? {}) : {};
        params.data = {
            ...(inline ? { PreviewInstructions: step.PromptText, PreviewParameters: JSON.stringify(parameters) } : parameters),
            _CURRENT_PAYLOAD: JSON.stringify(payload),
            WorkflowPreview: true,
        };
        if (params instanceof AIDecisionParams) return this.decide(params, config as TaskGraphNodeConfigMap['Decision'], payload);
        const result = await new AIPromptRunner().ExecutePrompt(params);
        if (!result.success) throw new Error('Preview prompt failed.');
        const raw = typeof result.result === 'string' ? JSON.parse(result.result) : result.result;
        const Result: WorkflowObject = raw?.payload ?? raw;
        if (!Result || typeof Result !== 'object' || Array.isArray(Result)) throw new Error('Expected a structured preview response.');
        return { Result, CostUSD: result.promptRun?.TotalCost ?? result.combinedCost ?? result.cost ?? NaN };
    }

    private async decide(params: AIDecisionParams, config: TaskGraphNodeConfigMap['Decision'], payload: WorkflowObject) {
        const state = ResolveDecisionState(config.state, payload);
        if ('ErrorMessage' in state) throw new Error(state.ErrorMessage);
        const mapping = AgentDecisionService.ToDecisionQuestions(config.questions);
        if (mapping.Invalid.length) throw new Error('Invalid decision questions.');
        params.State = state.State;
        params.Questions = mapping.Questions;
        const result = await new AIDecisionRunner().ExecuteDecision(params);
        if (!result.success) throw new Error('Preview decision failed.');
        const Result: WorkflowObject = JSON.parse(JSON.stringify(SummarizeDecisionAnswers(result.Answers)));
        return { Result, CostUSD: result.promptRun?.TotalCost ?? result.cost ?? NaN };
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
    artifactID: string,
    draft: WorkflowDraftDocument,
    options: WorkflowPreviewOptions
): Promise<WorkflowPreviewOutput> {
    const { Spec } = WorkflowDraftToAgentSpec(draft);
    const catalog = await store.Catalog();
    const link = await store.Link('ArtifactID', artifactID);
    if (link) catalog.Agent(link.RecordID, 'Preview');
    for (const key of Object.keys(draft.FixtureRefsByStepID)) {
        if (options.TestStepID && !UUIDsEqual(options.TestStepID, key)) continue;
        if (!options.Fixtures?.[key]) throw new Error('Supply the pinned sample for step ' + key + ' to preview.');
    }
    const children = await loadChildren(store, catalog, Spec);
    const ai = new PreviewAI(store);
    const preview = new WorkflowPreviewInterpreter({
        Names: catalog.Names(Spec),
        ActionMetadata: (name) => catalog.Actions.find((a) => a.Name === name),
        ChildFlow: (_name, id) => children.get(NormalizeUUID(id)),
        RunAI: (node, payload, _remaining, step) => ai.Run(node, payload, step),
    });
    return preview.Preview(Spec, options);
}

@RegisterClass(BaseRemotableOperation, 'Workflow.Preview')
export class WorkflowPreviewServerOperation extends BaseRemotableOperation<WorkflowPreviewInput, WorkflowPreviewOutput> {
    public readonly OperationKey = 'Workflow.Preview';
    public override get GrantsServerWriteAuthority(): boolean {
        return false;
    }
    public readonly RequiredScope = 'workflow:read';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
    protected override async InternalExecute(
        input: WorkflowPreviewInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkflowPreviewOutput> {
        const store = new WorkflowDraftStore(provider, user);
        const version = await store.Read(input.ArtifactID, 'Preview');
        if (input.ArtifactVersionID && !UUIDsEqual(input.ArtifactVersionID, version.ArtifactVersionID))
            throw new Error('Preview version changed.');
        return simulate(store, input.ArtifactID, version.Draft, input);
    }
}

RegisterWorkflowToolRuntimeHost({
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
