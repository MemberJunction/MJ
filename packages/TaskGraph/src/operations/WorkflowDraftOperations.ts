import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseRemotableOperation, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { AgentSpecSync, ComputeAgentSpecDiff, DiagnoseAgentSpec, FLOW_AGENT_TYPE_ID } from '@memberjunction/ai-agent-manager';
import {
    CompileWorkflowSpec,
    ValidateWorkflowSpec,
    WorkflowDraftToAgentSpec,
    type MaterializedWorkflow,
    type WorkflowOpenDraftInput,
    type WorkflowOpenDraftOutput,
    type WorkflowPreparePublishInput,
    type WorkflowPreparePublishOutput,
    type WorkflowPublishInput,
    type WorkflowPublishOutput,
    type WorkflowSpec,
} from '@memberjunction/ai-core-plus';
import {
    ComputeWorkflowDraftDiff,
    CreateWorkflowDraft,
    ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument,
    type WorkflowValidationIssue,
} from '@memberjunction/workflow-studio-core';
import { WorkflowSpecSync } from '../WorkflowSpecSync';
import { WorkflowDraftStore, type StoredWorkflowDraft } from './workflow-draft-store';
import type { WorkflowState, WorkflowCatalog } from './workflow-live-state';

type Review = {
    approval: WorkflowPreparePublishOutput;
    candidate: StoredWorkflowDraft;
    materialized?: MaterializedWorkflow;
    workflow?: WorkflowSpec;
    catalog: WorkflowCatalog;
    link?: Awaited<ReturnType<WorkflowDraftStore['Link']>>;
};

@RegisterClass(BaseRemotableOperation, 'Workflow.OpenDraft')
export class WorkflowOpenDraftServerOperation extends BaseRemotableOperation<WorkflowOpenDraftInput, WorkflowOpenDraftOutput> {
    public readonly OperationKey = 'Workflow.OpenDraft';
    public readonly RequiredScope = 'workflow:write';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async InternalExecute(
        input: WorkflowOpenDraftInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkflowOpenDraftOutput> {
        const store = new WorkflowDraftStore(provider, user);
        const catalog = await store.Catalog();
        if (!input.AgentID) {
            const BaseAgentID = catalog.Base(input.BaseAgentID);
            const draft = CreateWorkflowDraft({
                Name: input.Name?.trim() || 'New workflow',
                BaseAgentID,
                CategoryID: input.CategoryID,
                TypeID: FLOW_AGENT_TYPE_ID,
                StartingPayloadValidationMode: 'Fail',
                Status: 'Disabled',
            });
            if (BaseAgentID) await store.ValidateInstantiation(draft);
            return store.Atomic(() => store.Create(draft));
        }
        const agent = catalog.Agent(input.AgentID, 'Edit');
        return store.Locked(agent.ID, async () => {
            const link = await store.Link('RecordID', agent.ID);
            if (link) return store.Read(link.ArtifactID, 'Edit');
            const live = await store.Live(agent.ID);
            const version = await store.Create(live.Draft);
            await store.Pin(agent.ID, version);
            return version;
        });
    }
}

function materialize(draft: WorkflowDraftDocument, live: WorkflowState | undefined, catalog: WorkflowCatalog): MaterializedWorkflow {
    const result = WorkflowDraftToAgentSpec(draft, { StrictForPublish: true, ServerBaseline: live?.Draft ?? null });
    const spec = result.Spec;
    if (!UUIDsEqual(spec.TypeID, FLOW_AGENT_TYPE_ID)) throw new Error('Only Flow workflows may be published.');
    // A missing status must not activate a newly created agent or disagree with its triggers.
    spec.Status ??= live?.Spec.Status ?? 'Disabled';
    if (spec.Steps.some((step) => step.PromptText && step.StepType !== 'Prompt' && step.LoopBodyType !== 'Prompt')) {
        throw new Error('Inline text requires a prompt step or prompt loop body.');
    }
    if (!live) spec.BaseAgentID = catalog.Base(spec.BaseAgentID);
    const unchanged = (a?: string | null, b?: string | null) => (!a && !b) || UUIDsEqual(a, b);
    if (live && !unchanged(live.Spec.BaseAgentID, spec.BaseAgentID)) throw new Error('A workflow cannot change its base.');
    if (!unchanged(live?.Spec.ParentID, spec.ParentID) || spec.DriverClass !== live?.Spec.DriverClass) {
        throw new Error('Agent parent and driver cannot be changed by a draft.');
    }
    const diff = ComputeWorkflowDraftDiff(live?.Draft ?? CreateWorkflowDraft(), draft);
    if (diff.some((c) => c.Section === 'SubAgentsByID' || c.Section === 'PromptsByID')) {
        throw new Error('Edit shared agent and prompt definitions separately. Bind their IDs on workflow steps.');
    }
    return result;
}

function compile(result: MaterializedWorkflow, catalog: WorkflowCatalog): WorkflowSpec {
    const spec = result.Spec;
    const graph = CompileWorkflowSpec(spec, catalog.Names(spec));
    const workflow: WorkflowSpec = {
        name: spec.Name,
        description: spec.Description,
        status: spec.Status === 'Active' ? 'Active' : 'Paused',
        graph,
        triggers: result.Triggers,
        notifications: result.Notifications,
        isolation: spec.Isolation,
    };
    const validation = ValidateWorkflowSpec(workflow);
    if (!validation.Valid) throw new Error(validation.Errors.map((e) => e.Message).join('\n'));
    return workflow;
}

async function review(store: WorkflowDraftStore, artifactID: string): Promise<Review> {
    const candidate = await store.Read(artifactID, 'Publish');
    const catalog = await store.Catalog();
    const link = await store.Link('ArtifactID', artifactID);
    let live: WorkflowState | undefined;
    let baseline: WorkflowDraftDocument | undefined;
    if (link) {
        catalog.Agent(link.RecordID, 'Edit');
        if (!link.PinnedArtifactVersionID) throw new Error('Missing workflow publication receipt.');
        baseline = (await store.Version(artifactID, link.PinnedArtifactVersionID)).Draft;
        live = await store.Live(link.RecordID);
    }
    const approval: WorkflowPreparePublishOutput = {
        ArtifactID: artifactID,
        ArtifactVersionID: candidate.ArtifactVersionID,
        ContentHash: candidate.ContentHash,
        LiveFingerprint: live?.Fingerprint ?? null,
        Diff: ComputeWorkflowDraftDiff(live?.Draft ?? CreateWorkflowDraft(), candidate.Draft),
        Drift: [],
        Diagnostics: ValidateWorkflowDraftStructure(candidate.Draft),
        CanPublish: false,
    };
    if (live && baseline?.Base.LiveFingerprint !== live.Fingerprint) {
        approval.Drift = ComputeWorkflowDraftDiff(baseline, live.Draft);
        approval.Diagnostics.push({
            Severity: 'error',
            Code: 'LiveDrift',
            Message: 'The live workflow changed since the pinned version.',
        });
    }
    const result: Review = { approval, candidate, catalog, link };
    if (!approval.Diagnostics.some((i) => i.Severity === 'error')) await validate(result, live);
    return result;
}

async function validate(reviewed: Review, live?: WorkflowState): Promise<void> {
    const { approval, candidate, catalog } = reviewed;
    try {
        const result = materialize(candidate.Draft, live, catalog);
        // Non-recursive reads contain child references, not editable child definitions.
        const diagnostics = DiagnoseAgentSpec(
            {
                ...result.Spec,
                SubAgents: result.Spec.SubAgents?.map((sub) => (sub.Type === 'child' ? { ...sub, Type: 'related' } : sub)),
            },
            { Actions: catalog.Actions }
        );
        for (const d of diagnostics.Findings)
            if (d.Severity !== 'info') {
                approval.Diagnostics.push({ Severity: d.Severity, Code: d.Code, Message: d.Message, Key: d.Path });
            }
        if (live) approval.AgentDiff = ComputeAgentSpecDiff(live.Spec, result.Spec);
        reviewed.materialized = result;
        reviewed.workflow = compile(result, catalog);
        await catalog.AuthorizeActions(result.Spec);
        approval.CanPublish = !approval.Diagnostics.some((i) => i.Severity === 'error');
    } catch (error) {
        const issue: WorkflowValidationIssue = {
            Severity: 'error',
            Code: 'Publication',
            Message: error instanceof Error ? error.message : 'Cannot prepare publication.',
        };
        approval.Diagnostics.push(issue);
    }
}

@RegisterClass(BaseRemotableOperation, 'Workflow.PreparePublish')
export class WorkflowPreparePublishServerOperation extends BaseRemotableOperation<
    WorkflowPreparePublishInput,
    WorkflowPreparePublishOutput
> {
    public readonly OperationKey = 'Workflow.PreparePublish';
    public override get GrantsServerWriteAuthority(): boolean {
        return false;
    }
    public readonly RequiredScope = 'workflow:write';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
    protected override async InternalExecute(
        input: WorkflowPreparePublishInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkflowPreparePublishOutput> {
        return (await review(new WorkflowDraftStore(provider, user), input.ArtifactID)).approval;
    }
}

export function CheckWorkflowApproval(input: WorkflowPublishInput, current: WorkflowPreparePublishOutput): void {
    if (
        !UUIDsEqual(current.ArtifactID, input.ArtifactID) ||
        !UUIDsEqual(current.ArtifactVersionID, input.ArtifactVersionID) ||
        current.ContentHash !== input.ContentHash
    ) {
        throw new Error('The approved workflow version changed. Review the latest version.');
    }
    if (current.LiveFingerprint !== input.LiveFingerprint || current.Diagnostics.some((i) => i.Code === 'LiveDrift')) {
        throw new Error('Live workflow changed. Review drift: ' + JSON.stringify(current.Drift));
    }
    if (!current.CanPublish) throw new Error(current.Diagnostics.map((i) => i.Message).join('\n'));
}

@RegisterClass(BaseRemotableOperation, 'Workflow.Publish')
export class WorkflowPublishServerOperation extends BaseRemotableOperation<WorkflowPublishInput, WorkflowPublishOutput> {
    public readonly OperationKey = 'Workflow.Publish';
    public readonly RequiredScope = 'workflow:write';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
    protected override async InternalExecute(
        input: WorkflowPublishInput,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<WorkflowPublishOutput> {
        const store = new WorkflowDraftStore(provider, user);
        return store.Locked(input.ArtifactID, async () => {
            const reviewed = await review(store, input.ArtifactID);
            CheckWorkflowApproval(input, reviewed.approval);
            if (!reviewed.materialized || !reviewed.workflow) throw new Error('No validated workflow.');
            const sync = new AgentSpecSync(reviewed.materialized.Spec, user, provider);
            if (reviewed.link) sync.MarkLoaded();
            const writer = new WorkflowSpecSync({
                PersistFlowAgent: async () => {
                    const saved = await sync.SaveToDatabaseOrThrow({ RequireTransaction: true, PreserveReferencedDefinitions: true });
                    if (!saved.success || !saved.agentId) throw new Error(saved.errorMessage || 'Could not persist workflow.');
                    return saved.agentId;
                },
            });
            const result = await writer.Persist(
                reviewed.workflow,
                { Provider: provider, ContextUser: user },
                { ThrowOnReconcileError: true }
            );
            if (!result.Success || !result.AgentID) throw new Error(result.ErrorMessage || 'Could not persist workflow triggers.');
            return this.receipt(store, reviewed, result.AgentID, sync);
        });
    }

    private async receipt(
        store: WorkflowDraftStore,
        reviewed: Review,
        agentID: string,
        sync: AgentSpecSync
    ): Promise<WorkflowPublishOutput> {
        const { candidate, approval } = reviewed;
        const current = await store.Version(candidate.ArtifactID);
        CheckWorkflowApproval(currentApproval(current, approval), approval);
        const { Draft } = await store.Live(agentID);
        Draft.Revision = candidate.Draft.Revision + 1;
        for (const [index, step] of (reviewed.materialized.Spec.Steps ?? []).entries()) {
            const fixture = candidate.Draft.FixtureRefsByStepID[step.ID];
            if (fixture) Draft.FixtureRefsByStepID[sync.Spec.Steps[index].ID.toLowerCase()] = fixture;
        }
        const receipt = await store.Append(candidate.ArtifactID, Draft, candidate.VersionNumber + 1);
        await store.Pin(agentID, receipt, reviewed.link);
        return { ...receipt, AgentID: agentID };
    }
}
function currentApproval(version: StoredWorkflowDraft, approval: WorkflowPreparePublishOutput): WorkflowPublishInput {
    return {
        ArtifactID: version.ArtifactID,
        ArtifactVersionID: version.ArtifactVersionID,
        ContentHash: version.ContentHash,
        LiveFingerprint: approval.LiveFingerprint,
    };
}
