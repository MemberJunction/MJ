/** IT250 exercises the real Studio tools, interpreter and publication operations with in-memory ICF data. */
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import { AGENT_MANAGER_METADATA_ID, WorkflowToolLibrary } from '@memberjunction/ai-agents';
import {
    BaseArtifactToolLibrary, ParseWorkflowDraftContent, ValidateSafeTriggerFilter,
    type AgentSpec, type AgentStep, type ArtifactToolArgs, type WorkflowPreviewOutput,
} from '@memberjunction/ai-core-plus';
import { DatabaseProviderBase, UserInfo, type RunViewParams } from '@memberjunction/core';
import '@memberjunction/generic-database-provider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    WorkflowPreparePublishServerOperation, WorkflowPreviewInterpreter, WorkflowPublishServerOperation,
} from '@memberjunction/task-graph';
import { Assert, AssertDeepEqual, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';
import { CreateWorkflowDraft, type WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { RunWorkflowDecorativePaletteAndEquivalenceCheck } from './diagram-collaboration';

function icfEditor(): UserInfo {
    return new UserInfo(undefined, {
        ID: '3feea63a-a62c-41c8-95de-5279f90876ba', Name: 'Claire Dubois', Type: 'User', UserRoles: [],
    });
}

function icfDraft(): WorkflowDraftDocument {
    return CreateWorkflowDraft({
        Name: 'ICF Morning Grant Triage', TypeID: FLOW_AGENT_TYPE_ID, BaseAgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
    });
}

async function checkDraftTools(): Promise<void> {
    const tools = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'WorkflowToolLibrary');
    if (!(tools instanceof WorkflowToolLibrary)) throw new Error('ClassFactory did not resolve WorkflowToolLibrary');
    const context = { contextUser: icfEditor(), agentName: 'Agent Manager', agentId: AGENT_MANAGER_METADATA_ID, isEditor: true };
    let draft = icfDraft();
    const edit = async (name: string, args: ArtifactToolArgs): Promise<void> => {
        const input = { ...args, ExpectedRevision: draft.Revision };
        const { success, data, errorMessage } = await tools.InvokeTool(name, input, JSON.stringify(draft), context);
        if (!success || !data || typeof data !== 'object' || !('updatedContent' in data) || typeof data.updatedContent !== 'string') {
            throw new Error(name + ' failed to return draft content. ' + (errorMessage ?? ''));
        }
        const next = ParseWorkflowDraftContent(data.updatedContent);
        if (!next) throw new Error(name + ' returned an invalid workflow document');
        AssertEqual(next.SchemaVersion, 1, name + ' must preserve the v1 schema');
        AssertEqual(next.Revision, draft.Revision + 1, name + ' must advance the revision once');
        draft = next;
    };
    await edit('add_step', { StepID: 'review', Step: { Name: 'Review ICF grants', StepType: 'Human', StartingStep: true } });
    await edit('add_step', { StepID: 'approve', Step: { Name: 'Approve shortlist', StepType: 'Human', StartingStep: false } });
    const path = { OriginStepID: 'review', DestinationStepID: 'approve', Priority: 0 };
    await edit('connect_steps', { PathID: 'shortlist', Path: path });
    const trigger = { Type: 'Schedule', Cron: '0 8 * * 1-5', Timezone: 'America/New_York' } as const;
    await edit('set_trigger', { TriggerID: 'weekday', Trigger: trigger });
    AssertDeepEqual(Object.keys(draft.StepsByID).sort(), ['approve', 'review'], 'Both step IDs must survive each edit');
    AssertDeepEqual(draft.PathsByID.shortlist, { ...path, Sequence: 0 }, 'The first path must retain its assigned sequence');
    AssertDeepEqual(draft.TriggersByID.weekday, trigger, 'The weekday schedule must round-trip');
    const content = JSON.stringify(draft);
    const validation = await tools.InvokeTool('validate_workflow', {}, content, context);
    Assert(validation.success, validation.errorMessage ?? 'Draft validation failed');
    AssertDeepEqual(validation.data, [], 'Expected a structurally valid workflow');
    const stale = await tools.InvokeTool('set_trigger', { ExpectedRevision: 0, TriggerID: 'weekday', Trigger: trigger }, content, context);
    Assert(!stale.success, 'A stale agent edit must fail');
}

/** Use a linear graph so skipping any step changes the expected trace. */
function flow(...steps: Partial<AgentStep>[]): AgentSpec & { Steps: AgentStep[] } {
    return {
        ID: '', Name: 'ICF Morning Grant Triage', StartingPayloadValidationMode: 'Fail',
        Steps: steps.map((step, i) => ({ ID: 's' + i, Name: 'ICF ' + i, StartingStep: i === 0, StepType: 'Human', ...step })),
        Paths: steps.slice(1).map((_, i) => ({ ID: 'p' + i, OriginStepID: 's' + i, DestinationStepID: 's' + (i + 1), Priority: 0 })),
    };
}

function assertSimulated(result: WorkflowPreviewOutput, kinds: string[]): void {
    AssertEqual(result.Status, 'Completed', result.Message ?? 'Preview should complete');
    AssertDeepEqual(result.Trace.map(t => [t.Kind, t.Status]), kinds.map(kind => [kind, 'Simulated']), 'Unexpected dispatch or missing step');
    AssertEqual(result.ActualCostUSD, 0, 'Simulations must be free');
}

const read = 'Read ICF proposals';
const write = 'Post ICF shortlist';
const actions = [write, read, 'Run Ad-hoc Query', 'Run Stored Query', 'Execute MCP Tool', 'Execute Agent'];

async function checkPreviewActions(runner: WorkflowPreviewInterpreter): Promise<void> {
    // Even a mistakenly installed read adapter cannot turn a write into a read.
    const spec = flow(...actions.map(ActionID => ({ StepType: 'Action' as const, ActionID })));
    const result = await runner.Preview(spec, { AuthorizedReadStepIDs: ['s0'] });
    assertSimulated(result, actions.map(() => 'Action'));
    const pinned = await runner.Preview(spec, {
        TestStepID: 's1', AuthorizedReadStepIDs: ['s1'], Fixtures: { s1: { proposals: 3 } },
    });
    AssertDeepEqual(pinned.Trace.map(t => t.Status), ['Pinned'], 'A fixture must take precedence over an authorized read');
    AssertEqual(pinned.Payload.proposals, 3, 'Pinned data must reach the payload');
}

async function checkPreviewControlFlow(runner: WorkflowPreviewInterpreter): Promise<void> {
    const loops = flow(
        { StepType: 'ForEach', LoopBodyType: 'Action', ActionID: 'Execute Agent',
            Configuration: { collectionPath: 'payload.grants', itemVariable: 'grant', maxIterations: 2 } },
        { StepType: 'While', LoopBodyType: 'Action', ActionID: read,
            Configuration: { condition: 'payload.more', maxIterations: 2, onExhausted: 'complete' } },
    );
    const iterations = await runner.Preview(loops, { Payload: { grants: ['ICF', 'ICF'], more: true }, AuthorizedReadStepIDs: ['s1'] });
    assertSimulated(iterations, ['Action', 'Action', 'ForEach', 'Action', 'Action', 'While']);

    const waiting = flow(
        { StepType: 'Human' },
        { StepType: 'Wait', Configuration: { durationSeconds: 60 } },
        { StepType: 'External', Configuration: { domain: 'ICF' } },
        { StepType: 'External', Configuration: { enqueue: { topic: 'ICF', actionName: write } } },
        { StepType: 'Custom', StepTypeID: 'ICF' },
    );
    AssertEqual((await runner.Preview(waiting)).Status, 'NeedsInput', 'A human step must pause for a simulated answer');
    const answered = await runner.Preview(waiting, { SimulatedHumanAnswers: { s0: { approved: true } } });
    assertSimulated(answered, ['Human', 'Wait', 'External', 'Enqueue', 'Custom']);
    AssertEqual(answered.Trace[1].VirtualTimeMS, 60_000, 'The one-minute delay advances only the virtual clock');
    const future = flow({ StepType: 'Human' });
    // Simulate a newer serialized step kind reaching this version of the interpreter.
    Object.assign(future.Steps[0], { StepType: 'Unknown' });
    AssertEqual((await runner.Preview(future)).Status, 'Unsupported', 'Unknown kinds must fail closed');
}

async function checkPreviewIsolation(): Promise<void> {
    const calls: string[] = [];
    const quotes: string[] = [];
    const runner = new WorkflowPreviewInterpreter({
        Names: { ResolveActionName: id => id, ResolveAgentName: id => id, ResolvePromptName: id => id },
        ActionMetadata: name => ({ ConfigObject: { sideEffectLevel: name === write ? 'irreversible' : 'read' } }),
        SafeReads: new Map(actions.map(name => [name, async () => { calls.push(name); return {}; }])),
        EstimateUSD: node => { quotes.push(node.tempId); return 0.01; },
        RunAI: async node => { calls.push(node.tempId); return { Result: {}, CostUSD: 0.01 }; },
    });
    await checkPreviewActions(runner);
    await checkPreviewControlFlow(runner);
    const prompt = { StepType: 'Prompt', PromptText: 'Score the ICF proposal.' } satisfies Partial<AgentStep>;
    const prompts = flow({ StepType: 'Action', ActionID: read }, prompt, prompt);
    const preflight = await runner.Preview(prompts, { AuthorizedReadStepIDs: ['s0'] });
    AssertEqual(preflight.Status, 'NeedsAIConsent', 'Consent must precede even the first read');
    AssertDeepEqual(preflight.UnpinnedAIStepIDs, ['s1', 's2'], 'One preflight must cover both prompts');
    AssertEqual(preflight.Trace.length, 0, 'No steps may execute before consent');
    const sample = await runner.Preview(flow(prompt), { Fixtures: { s0: { score: 94 } } });
    AssertEqual(sample.Status, 'Completed', 'Pinned prompts need no AI consent');
    AssertEqual(sample.Trace[0]?.Status, 'Pinned', 'The sample must supply the prompt result');
    const blocked = flow({ ...prompt, PromptText: '{% if grants %}{% AIPrompt %}Score ICF{% endAIPrompt %}{% endif %}' });
    const unsafe = await runner.Preview(blocked, { AllowAIExecution: true, MaxBudgetUSD: preflight.BudgetCeilingUSD });
    AssertEqual(unsafe.Status, 'BudgetExceeded', 'An unsafe template must be blocked even with consent');
    AssertEqual(unsafe.EstimatedCostUSD, null, 'An unsafe template cannot be priced');
    AssertDeepEqual(quotes, ['s1', 's2'], 'Pinned and unsafe prompts must never reach pricing');
    AssertDeepEqual(calls, [], 'Preview dispatched an adapter');
}

const transition = "DidFieldChangeToValue('Status', 'Approved')";
const artifactID = '9fcf361c-5205-469c-8822-ea99da9400ef';
const actionID = '9d682605-d0c9-4555-a803-5aabd62e289d';

function checkTriggerGrammar(): void {
    const parsed = ValidateSafeTriggerFilter(transition + ' && (!DidFieldChange("Region") || OldValues.Score < NewValues.Score)');
    if (!parsed.Valid) throw new Error(parsed.Message);
    AssertEqual(parsed.Expression,
        'DidFieldChangeToValue("Status", "Approved") && (!DidFieldChange("Region") || OldValues.Score < NewValues.Score)',
        'Only parsed predicates should be emitted');
    AssertDeepEqual(ValidateSafeTriggerFilter(parsed.Expression), parsed, 'The emitted predicate must parse identically');
    // These are inert strings. Check whole-input rejection even after a valid expression.
    for (const text of ['process.env', 'globalThis', 'constructor', 'NewValues.constructor === null', '(() => true)()', 'ActionFilterContext']) {
        Assert(!ValidateSafeTriggerFilter(text).Valid, 'Accepted a forbidden predicate ' + text);
        Assert(!ValidateSafeTriggerFilter(transition + ' || ' + text).Valid, 'Ignored trailing input ' + text);
    }
}

/** Database boundary only. Real artifact ownership, template access, binding checks and trigger policy run above it. */
function publicationProvider(draft: WorkflowDraftDocument, user: UserInfo, events: string[]): DatabaseProviderBase {
    const artifact = { ID: artifactID, UserID: user.ID, TypeID: '6213b6d5-f18e-4279-be66-47f4f9ab7b93' };
    const rows: Record<string, object[]> = {
        'MJ: Artifacts': [artifact],
        'MJ: Artifact Types': [{ ID: artifact.TypeID }],
        'MJ: Artifact Versions': [{
            ID: 'c2ed29ea-71db-4a39-bcd4-3f4c64b3e488', ArtifactID: artifactID, Content: JSON.stringify(draft), VersionNumber: 1,
        }],
        'MJ: Record Artifacts': [],
        'MJ: AI Agents': [{
            ID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, TypeID: FLOW_AGENT_TYPE_ID,
            Name: 'Flow Workflow Base Template', Status: 'Active', InstantiationMode: 'Required',
        }],
        // The shipped template carries an Everyone grant that lets signed-in users instantiate it.
        'MJ: AI Agent Permissions': [{
            ID: 'D16E8551-4CF2-4681-ACD3-826D23E769C7', AgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, Type: 'Everyone', UserID: null, RoleID: null,
            CanView: true, CanRun: true, CanInstantiate: true, CanEdit: false, CanDelete: false,
        }],
        'MJ: AI Prompts': [],
        'MJ: Actions': [{ ID: actionID, Name: write }],
        'MJ: Action Authorizations': [],
    };
    function view(request: RunViewParams, actor: UserInfo) {
        const name = request.EntityName;
        if (!name || !Object.hasOwn(rows, name)) throw new Error('Unexpected publication read of ' + name);
        if (name === 'MJ: Action Authorizations') {
            Assert(actor === user, 'Publish must authorize actions as the editor');
            events.push('authorize');
        }
        return { Success: true, Results: rows[name], RowCount: rows[name].length };
    }
    return Object.create(DatabaseProviderBase.prototype, {
        ...transactionBoundary(events),
        Authorizations: { value: [] }, AuthorizationRoles: { value: [] },
        EntityByName: { value: (Name: string) => ({ Name, ID: FLOW_AGENT_TYPE_ID, GetUserPermisions: () => ({ CanRead: true }) }) },
        GetEntityObject: { value: async (name: string) => {
            AssertEqual(name, 'MJ: Artifacts', 'Unexpected entity write or lookup');
            return { ...artifact, Load: async (id: string) => UUIDsEqual(id, artifact.ID) };
        } },
        RunView: { value: view },
        RunViews: { value: (requests: RunViewParams[], actor: UserInfo) => requests.map(request => view(request, actor)) },
    });
}

/** Support the system identity lookup on a cold server and the publication lock. No persistence is available. */
function transactionBoundary(events: string[]): PropertyDescriptorMap {
    const identity = (name: string) => name;
    return {
        SupportsEntityTransactions: { value: true }, PlatformKey: { value: 'sqlserver' },
        MJCoreSchemaName: { value: '__mj' }, QuoteIdentifier: { value: identity },
        QuoteSchemaAndView: { value: (_schema: string, view: string) => view },
        BuildParameterPlaceholder: { value: () => '@p0' },
        BeginEntityTransaction: { value: async () => ({
            Commit: async () => events.push('commit'), Rollback: async () => events.push('rollback'),
        }) },
        ExecuteSQL: { value: async (sql: string, params: string[]) => {
            if (sql.includes('vwUsers')) return [{ ID: params[0], Type: 'Owner' }];
            if (sql.includes('vwUserRoles')) return [];
            Assert(sql.includes('sp_getapplock'), 'Unexpected SQL during publication');
            events.push('lock');
            return [{ LockResult: 0 }];
        } },
    };
}

async function checkPublication(): Promise<void> {
    checkTriggerGrammar();
    const draft = icfDraft();
    draft.StepsByID.review = { Name: 'Review ICF grants', StepType: 'Human', StartingStep: true };
    const user = icfEditor();
    const events: string[] = [];
    const context = () => ({ user, provider: publicationProvider(draft, user, events), emitProgress: () => {} });
    const prepare = new WorkflowPreparePublishServerOperation();
    const input = { ArtifactID: artifactID };
    const baseline = await prepare.ExecuteServer(input, context());
    Assert(baseline.Output?.CanPublish === true, baseline.ErrorMessage || JSON.stringify(baseline.Output?.Diagnostics));

    draft.TriggersByID.approved = { Type: 'EntityEvent', EntityName: 'ICF Grants', InvocationType: 'Update', Filter: transition };
    const event = await prepare.ExecuteServer(input, context());
    if (!event.Success || !event.Output) throw new Error(event.ErrorMessage || 'Event review failed');
    AssertEqual(event.Output.CanPublish, false, 'Studio must refuse record-change triggers');
    const errors = event.Output.Diagnostics.filter(issue => issue.Severity === 'error');
    AssertDeepEqual(errors.map(issue => issue.Code), ['EntityEventPreviewOnly'], 'Only the event policy should block this draft');
    const publish = new WorkflowPublishServerOperation();
    const eventApproval = { ...event.Output, CanPublish: true };
    const denied = await publish.ExecuteServer(eventApproval, context());
    Assert(!denied.Success && !!denied.ErrorMessage?.includes('EntityEvent'), 'Publish must repeat event checks under lock');
    AssertDeepEqual(events, ['lock', 'rollback'], 'An event must never reach persistence');

    await checkActionAuthorization();
}

async function checkActionAuthorization(): Promise<void> {
    const draft = icfDraft();
    draft.StepsByID.review = {
        Name: 'Post each ICF shortlist', StepType: 'ForEach', StartingStep: true, LoopBodyType: 'Action', ActionID: actionID,
        Configuration: { collectionPath: 'payload.grants', itemVariable: 'grant' },
    };
    const user = icfEditor();
    const events: string[] = [];
    const ctx = { user, provider: publicationProvider(draft, user, events), emitProgress: () => {} };
    const refusal = await CheckActionRunAuthorization([actionID], user, ctx.provider, user);
    Assert(!!refusal && UUIDsEqual(refusal.ActionID, actionID), 'The editor lacks this action grant');
    const review = await new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID: artifactID }, ctx);
    if (!review.Success || !review.Output) throw new Error(review.ErrorMessage || 'Action review failed');
    AssertEqual(review.Output.CanPublish, false, 'An ungranted loop body must block publication');
    const message = 'Not authorized to run workflow action ' + actionID;
    Assert(review.Output.Diagnostics.some(d => d.Message.includes(message)), 'Expected the action authorization failure');
    const actionApproval = { ...review.Output, CanPublish: true };
    const rejected = await new WorkflowPublishServerOperation().ExecuteServer(actionApproval, ctx);
    Assert(!rejected.Success && !!rejected.ErrorMessage?.includes(message), 'Publish must recheck the action grant');
    AssertDeepEqual(events, ['authorize', 'authorize', 'lock', 'authorize', 'rollback'], 'Authorization must repeat inside the publish lock');
}

async function checkUnboundFlowchartImportAndVisualOverlay(): Promise<void> {
    const tools = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'WorkflowToolLibrary');
    if (!(tools instanceof WorkflowToolLibrary)) throw new Error('ClassFactory did not resolve WorkflowToolLibrary');
    const context = { contextUser: icfEditor(), agentName: 'Agent Manager', agentId: AGENT_MANAGER_METADATA_ID, isEditor: true };

    const draft = icfDraft();
    const mermaid = 'flowchart TD\n  subgraph Intake\n    s1([Receive Dossier]) --> s2{Complete?}\n    s2 -->|Ready| s3[Prepare ICF Briefing]\n  end';
    const imported = await tools.InvokeTool(
        'import_flowchart',
        { ExpectedRevision: draft.Revision, Format: 'mermaid', Source: mermaid },
        JSON.stringify(draft),
        context,
    );
    Assert(imported.success, imported.errorMessage ?? 'import_flowchart failed');
    const data = imported.data as {
        updatedContent: string;
        UnresolvedBindings: Array<{ TempStepID: string }>;
        ImportedGroupIDs: string[];
        PathOperations: Array<{ Path: { Condition?: string } }>;
    };
    AssertEqual(data.UnresolvedBindings.length, 3, 'All three imported flowchart nodes must report explicit unresolved bindings');
    Assert(data.ImportedGroupIDs.length >= 1, 'Subgraph must import as a visual group overlay');
    Assert(data.PathOperations.every(op => op.Path.Condition === undefined), 'Imported connector labels must never synthesize executable conditions');

    const nextDraft = ParseWorkflowDraftContent(data.updatedContent);
    Assert(nextDraft !== null, 'import_flowchart must produce a schema-valid workflow draft');
    AssertDeepEqual(Object.keys(nextDraft!.StepsByID), [], 'import_flowchart must not auto-bind executable steps');

    // Verify no publication or live-execution tool is exposed on WorkflowToolLibrary.
    const names = tools.GetToolList().map(t => t.name);
    Assert(!names.includes('publish_workflow') && !names.includes('run_live'), 'WorkflowToolLibrary must not expose live execution or publication');
}

async function checkDecorativePaletteAndRestrictedReaderGuard(): Promise<void> {
    // 1. Decorative annotation palette & concise edge pills produce zero execution drift
    RunWorkflowDecorativePaletteAndEquivalenceCheck();

    // 2. Restricted reader and non-Agent-Manager callers must be refused Workflow visual mutations
    const tools = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(BaseArtifactToolLibrary, 'WorkflowToolLibrary');
    if (!(tools instanceof WorkflowToolLibrary)) throw new Error('ClassFactory did not resolve WorkflowToolLibrary');
    const draft = icfDraft();
    const content = JSON.stringify(draft);

    const readerCtx = { contextUser: icfEditor(), agentName: 'Agent Manager', agentId: AGENT_MANAGER_METADATA_ID, isEditor: false };
    const nonManagerCtx = { contextUser: icfEditor(), agentName: 'Sage', agentId: '00000000-0000-0000-0000-000000000001', isEditor: true };
    const groupInput = {
        ExpectedRevision: draft.Revision,
        GroupID: 'phase-unauthorized',
        Group: { Kind: 'group', Label: 'Blocked', Position: { X: 40, Y: 40 }, Size: { Width: 320, Height: 200 } },
    };

    const readerBlocked = await tools.InvokeTool('upsert_visual_group', groupInput, content, readerCtx);
    Assert(!readerBlocked.success, 'Restricted reader must be denied Workflow visual group mutation');

    const nonManagerBlocked = await tools.InvokeTool('upsert_visual_group', groupInput, content, nonManagerCtx);
    Assert(!nonManagerBlocked.success, 'Non-Agent-Manager caller must be denied Workflow visual group mutation');
}

export const WorkflowArtifactStudioChecks = [
    { Id: 'workflow-artifact-studio.WAS1', Name: 'Agent Manager edits and validates a v1 Workflow artifact', Fn: checkDraftTools },
    { Id: 'workflow-artifact-studio.WAS2', Name: 'Preview isolates adapters and gates unpinned AI steps', Fn: checkPreviewIsolation },
    { Id: 'workflow-artifact-studio.WAS3', Name: 'Trigger grammar, event policy and caller authorization guard publication', Fn: checkPublication },
    { Id: 'workflow-artifact-studio.WAS4', Name: 'Agent Manager imports flowcharts unbound with visual overlays and no live execution', Fn: checkUnboundFlowchartImportAndVisualOverlay },
    { Id: 'workflow-artifact-studio.WAS5', Name: 'Workflow decorative palette has zero execution drift and refuses restricted/non-Manager edits', Fn: checkDecorativePaletteAndRestrictedReaderGuard },
] satisfies NamedCheck[];

for (const check of WorkflowArtifactStudioChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
