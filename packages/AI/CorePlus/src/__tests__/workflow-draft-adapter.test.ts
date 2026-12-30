import { describe, expect, it } from 'vitest';
import {
    AgentSpecToWorkflowDraft,
    ComputeWorkflowLiveFingerprint,
    WorkflowDraftToAgentSpec,
} from '../workflow-draft/workflow-draft-adapter';
import { CompileWorkflowSpec } from '../workflow-draft/compile-workflow';
import type { AgentSpec } from '../agent-spec';
import type { WorkflowTrigger } from '../task-graph/workflow-spec';

const id = '067F407A-0331-41A9-8253-B96E301EE64E';
const spec: AgentSpec = {
    ID: id,
    OwnerUserID: id,
    Name: 'ICF',
    CategoryID: id,
    BaseAgentID: id,
    InvocationMode: 'Top-Level',
    AgentTypePromptParams: { region: 'ICF' },
    StartingPayloadValidationMode: 'Fail',
    Steps: [
        { ID: id, Name: 'Cup', StepType: 'Human', StartingStep: true },
        {
            ID: 'loop',
            Name: 'Score',
            StepType: 'ForEach',
            StartingStep: false,
            LoopBodyType: 'Action',
            ActionID: id,
            Configuration: { collectionPath: 'payload.beans' },
            Status: 'Active',
        },
        { ID: 'done', Name: 'Finish', StepType: 'Human', StartingStep: false },
    ],
    Paths: [
        { ID: 'z', OriginStepID: id, DestinationStepID: 'loop', Priority: 1 },
        { ID: 'a', OriginStepID: id, DestinationStepID: 'done', Priority: 1 },
    ],
    TypeConfiguration: JSON.stringify({
        paths: { z: { sequence: 0, exclusiveGroup: 'ICF' }, a: { sequence: 1, dependencyType: 'Optional' } },
    }),
    Actions: [{ AgentActionID: id, ActionID: id, Status: 'Active' }],
    SubAgents: [
        { Type: 'related', AgentRelationshipID: id, SubAgent: { ID: id, Name: 'Coffee', StartingPayloadValidationMode: 'Fail' } },
    ],
};
const triggers: WorkflowTrigger[] = [
    { type: 'Schedule', cron: '0 8 * * *', timezone: 'UTC' },
    {
        type: 'EntityEvent',
        entityName: 'ICF',
        invocationType: 'AfterCreate',
        filter: 'true',
        scopeEntityName: 'ICF',
        scopeRecordID: id,
    },
    { type: 'OnDemand' },
];
describe('workflow bridge', () => {
    it.each([false, true])('migrates flat rollback controls on import but refuses them on publish (serialized: %s)', serialized => {
        const legacy = { compensationActionId: id, compensationFailurePolicy: 'HaltSaga', compensation: { retryCount: 2 } };
        const Configuration = serialized ? JSON.stringify(legacy) : legacy;
        const draft = AgentSpecToWorkflowDraft({
            ID: '', Name: 'Workflow', StartingPayloadValidationMode: 'Fail',
            Steps: [{ ID: 'post', StepType: 'Action', Name: 'Post', StartingStep: true, ActionID: id, Configuration }],
        });
        const materialized = WorkflowDraftToAgentSpec(draft, { StrictForPublish: true });
        expect(JSON.parse(materialized.Spec.TypeConfiguration!)).toEqual({ failurePolicy: 'CompensateCompleted' });
        for (const TypeConfiguration of [materialized.Spec.TypeConfiguration, undefined]) {
            const graph = CompileWorkflowSpec({ ...materialized.Spec, TypeConfiguration }, {
                ResolveActionName: () => 'Post', ResolveAgentName: () => null, ResolvePromptName: () => null
            });
            expect(graph.failurePolicy).toBe('CompensateCompleted');
            expect(graph.tasks[0]).toMatchObject({ configuration: { compensation: {
                compensationActionId: id, onCompensationFailure: 'HaltSaga', retryCount: 2
            } } });
        }
        draft.StepsByID.post.Configuration = Configuration;
        expect(() => WorkflowDraftToAgentSpec(draft, { StrictForPublish: true })).toThrow(/compensation.compensationActionId/);
    });
    it('round trips references, step types and path order without exposing root ownership', () => {
        const draft = AgentSpecToWorkflowDraft(spec, triggers);
        expect(draft.Agent.OwnerUserID).toBeUndefined();
        expect(draft.StepsByID[id.toLowerCase()]).toBeDefined();
        const result = WorkflowDraftToAgentSpec(draft, { StrictForPublish: true, ServerBaseline: draft });
        expect(result.Triggers).toEqual(triggers);
        expect(result.Spec).toMatchObject({
            CategoryID: id,
            BaseAgentID: id,
            AgentTypePromptParams: spec.AgentTypePromptParams,
            InvocationMode: 'Top-Level',
        });
        expect(result.Spec.Paths?.map((p) => p.ID)).toEqual(['z', 'a']);
        expect(JSON.parse(result.Spec.TypeConfiguration!)).toMatchObject(JSON.parse(spec.TypeConfiguration!));
        expect(result.Spec.Steps?.find((s) => s.Name === 'Score')).toEqual(spec.Steps![1]);
        expect(result.Spec.SubAgents?.[0].AgentRelationshipID).toBe(id.toLowerCase());
        expect(result.Spec.Actions?.[0].ActionID).toBe(id);
    });
    it('never promotes a client UUID into an update', () => {
        const draft = AgentSpecToWorkflowDraft(spec, triggers);
        expect(() => WorkflowDraftToAgentSpec(draft, { ServerBaseline: null })).toThrow(/persisted/);
        draft.Base.AgentID = 'forged';
        const baseline = AgentSpecToWorkflowDraft(spec, triggers);
        expect(WorkflowDraftToAgentSpec(draft, { ServerBaseline: baseline }).Spec.ID).toBe(id);
    });
    it('retains custom data but blocks lossy publication', () => {
        const draft = AgentSpecToWorkflowDraft(spec, []);
        draft.StepsByID.done!.StepType = 'Custom';
        draft.StepsByID.done!.StepTypeID = id;
        expect(WorkflowDraftToAgentSpec(draft).Spec.Steps?.find((s) => s.Name === 'Finish')?.StepTypeID).toBe(id);
        expect(() => WorkflowDraftToAgentSpec(draft, { StrictForPublish: true })).toThrow(/Unsupported/);
    });
    it.each([{ OwnerUserID: id }, { NewField: 'ICF' }, { Status: 'Unknown' }])(
        'rejects unsupported or protected agent fields',
        (fields) => {
            const draft = AgentSpecToWorkflowDraft(spec);
            Object.assign(draft.Agent, fields);
            expect(() => WorkflowDraftToAgentSpec(draft, { StrictForPublish: true })).toThrow();
        }
    );
    it('refuses malformed loop actions and ambiguous server identities', () => {
        const draft = AgentSpecToWorkflowDraft(spec);
        draft.StepsByID.loop.Configuration = { collectionPath: 'payload.cups', steps: [{ name: 'Score' }, {}] };
        expect(() => WorkflowDraftToAgentSpec(draft, { StrictForPublish: true })).toThrow(/loop action/);
        expect(() => WorkflowDraftToAgentSpec(draft, { ServerKeyMap: { loop: id } })).toThrow(/identity/);
    });
    it('maps temporary IDs consistently across steps and paths', () => {
        const draft = AgentSpecToWorkflowDraft(spec);
        const result = WorkflowDraftToAgentSpec(draft, { ServerKeyMap: { loop: 'icf-loop', z: 'cup' } });
        expect(result.Spec.Paths[0]).toMatchObject({ ID: 'cup', DestinationStepID: 'icf-loop' });
        expect(result.Spec.Steps.some((s) => s.ID === 'icf-loop')).toBe(true);
    });
    it('preserves scheduled notifications', () => {
        const Notifications = { condition: 'OnFailure' as const, recipients: [id] };
        const draft = AgentSpecToWorkflowDraft(spec, [triggers[0]], { Notifications });
        expect(WorkflowDraftToAgentSpec(draft, { StrictForPublish: true }).Notifications).toEqual(Notifications);
    });
    it('fingerprints every substrate independently of result-set ordering', async () => {
        const hash = await ComputeWorkflowLiveFingerprint(spec, triggers);
        expect(hash).toMatch(/^[a-f0-9]{64}$/);
        expect(await ComputeWorkflowLiveFingerprint({ ...spec, Paths: [...spec.Paths!].reverse() }, [...triggers].reverse())).toBe(
            hash
        );
        for (const change of [
            { CategoryID: '' },
            { Actions: [] },
            { Steps: [] },
            { Paths: [] },
            { SubAgents: [] },
            { AgentTypePromptParams: {} },
        ]) {
            expect(await ComputeWorkflowLiveFingerprint({ ...spec, ...change }, triggers)).not.toBe(hash);
        }
        expect(await ComputeWorkflowLiveFingerprint(spec, [])).not.toBe(hash);
        expect(await ComputeWorkflowLiveFingerprint(spec, triggers, { condition: 'Always', recipients: [] })).not.toBe(hash);
    });
});
