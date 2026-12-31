/**
 * Tests for Save as Workflow (D17).
 *
 * The conversion is the empirical test of whether Phase 4's convergence was real: if the two graph
 * models genuinely became one model, this is a projection and not a translation. So the tests care
 * most about two things — that graph *structure* survives intact, and that anything which cannot
 * survive is **reported** rather than dropped.
 *
 * The second half matters more than it sounds. A conversion that silently omitted a human approval
 * step would hand someone a workflow that skips the approval they believed they had saved, and they
 * would only find out by running it.
 */
import { describe, it, expect } from 'vitest';
import type { AgentStep } from '../agent-spec';
import { ConfigOf } from '../task-graph/task-graph-spec';
import {
    ConvertTaskGraphToAgentSpec,
    FormatSaveAsWorkflowLosses,
    type SaveAsWorkflowOptions,
} from '../task-graph/task-graph-to-agent-spec';
import type { TaskGraphSpec } from '../task-graph/task-graph-spec';

function configurationOf(step: AgentStep) {
    const configuration = step.Configuration;
    return typeof configuration === 'string' ? JSON.parse(configuration) : configuration;
}

function optionsOf(over: Partial<SaveAsWorkflowOptions> = {}): SaveAsWorkflowOptions {
    let n = 0;
    return {
        AgentID: 'agent-1',
        ResolveAgentID: (name) => (name === 'Missing Agent' ? null : `id-of-${name}`),
        NextID: () => `gen-${++n}`,
        FlowAgentTypeID: 'flow-type',
        ...over,
    };
}

const graph = (over: Partial<TaskGraphSpec> = {}): TaskGraphSpec => ({
    workflowName: 'Quarterly review',
    reasoning: 'research then summarize',
    tasks: [
        { tempId: 'a', name: 'Gather', description: 'gather data', kind: 'Agent' as const, configuration: { agentName: 'Query Builder' }, dependsOn: [] },
        { tempId: 'b', name: 'Summarize', description: 'summarize it', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: ['a'] },
    ],
    ...over,
});

describe('ConvertTaskGraphToAgentSpec', () => {
    it('projects nodes onto Sub-Agent steps', () => {
        const result = ConvertTaskGraphToAgentSpec(graph(), optionsOf());
        expect(result.Success).toBe(true);
        expect(result.Spec!.Steps).toHaveLength(2);
        expect(result.Spec!.Steps![0]).toMatchObject({ Name: 'Gather', StepType: 'Sub-Agent', SubAgentID: 'id-of-Query Builder' });
    });

    it('marks dependency-free nodes as starting steps', () => {
        const result = ConvertTaskGraphToAgentSpec(graph(), optionsOf());
        const byName = new Map(result.Spec!.Steps!.map((s) => [s.Name, s]));
        expect(byName.get('Gather')!.StartingStep).toBe(true);
        expect(byName.get('Summarize')!.StartingStep).toBe(false);
    });

    it('REVERSES edge direction — dependsOn points back, a flow path points forward', () => {
        // The single most consequential detail. Getting it wrong produces a workflow that runs in
        // reverse and looks structurally valid while doing so.
        const result = ConvertTaskGraphToAgentSpec(graph(), optionsOf());
        const steps = new Map(result.Spec!.Steps!.map((s) => [s.ID, s.Name]));
        const path = result.Spec!.Paths![0];
        expect(steps.get(path.OriginStepID)).toBe('Gather');
        expect(steps.get(path.DestinationStepID)).toBe('Summarize');
    });

    it('breaks priority ties in author order and keeps explicit routing sequences', () => {
        const g = graph();
        const next = g.tasks[1];
        g.tasks.push({ ...next, name: 'ICF review', tempId: 'c' },
            { ...next, name: 'ICF publish', tempId: 'd', dependsOn: [{ tempId: 'a', sequence: 9 }] });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        const spec = result.Spec!;
        const config = JSON.parse(spec.TypeConfiguration!);
        expect(spec.Paths!.map(path => config.paths[path.ID].sequence)).toEqual([0, 1, 9]);
    });

    it('carries an edge condition across unchanged', () => {
        // The point of the shared condition grammar: no rewriting at the boundary.
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Check', description: 'check', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [] },
                { tempId: 'b', name: 'Escalate', description: 'escalate', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [{ tempId: 'a', condition: 'output.severity > 3' }] },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        expect(result.Spec!.Paths![0].Condition).toBe('output.severity > 3');
    });

    it('preserves a diamond exactly', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'A', description: 'a', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [] },
                { tempId: 'b', name: 'B', description: 'b', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: ['a'] },
                { tempId: 'c', name: 'C', description: 'c', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: ['a'] },
                { tempId: 'd', name: 'D', description: 'd', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: ['b', 'c'] },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        expect(result.Spec!.Steps).toHaveLength(4);
        expect(result.Spec!.Paths).toHaveLength(4);
        expect(result.Spec!.Steps!.filter((s) => s.StartingStep)).toHaveLength(1);
    });

    it('names the workflow after the graph, and honors an override', () => {
        expect(ConvertTaskGraphToAgentSpec(graph(), optionsOf()).Spec!.Name).toBe('Quarterly review');
        expect(ConvertTaskGraphToAgentSpec(graph(), optionsOf({ Name: 'Custom' })).Spec!.Name).toBe('Custom');
    });

    it('persists as a Flow, not a Loop', () => {
        expect(ConvertTaskGraphToAgentSpec(graph(), optionsOf()).Spec!.TypeID).toBe('flow-type');
    });

    it('converts a clean graph losslessly', () => {
        expect(ConvertTaskGraphToAgentSpec(graph(), optionsOf()).Losses).toEqual([]);
    });
});

describe('ConvertTaskGraphToAgentSpec — losses are reported, never silent', () => {
    it('saves a Human step as a Human step, keeping its instructions, deadline and provider', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Draft', description: 'draft', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [] },
                {
                    tempId: 'b', name: 'Approve', description: 'approve', kind: 'Human' as const,
                    configuration: { instructions: 'Approve the draft', expiresInHours: 24, provider: 'BizAppsTasks', providerConfiguration: { taskTypeCode: 'APPROVAL' } },
                    dependsOn: ['a'],
                },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        expect(result.Losses).toEqual([]);
        const human = result.Spec!.Steps!.find((s) => s.Name === 'Approve')!;
        expect(human.StepType).toBe('Human');
        expect(human.Description).toBe('Approve the draft');
        expect(configurationOf(human)).toEqual({ expiresInHours: 24, provider: 'BizAppsTasks', providerConfiguration: { taskTypeCode: 'APPROVAL' } });
    });

    it('saves External and Wait steps with their configuration', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Await payment', description: 'p', kind: 'External' as const, configuration: { domain: 'stripe', correlationKey: 'payload.invoiceId' }, dependsOn: [] },
                { tempId: 'b', name: 'Cool off', description: 'c', kind: 'Wait' as const, configuration: { durationSeconds: 86400 }, dependsOn: ['a'] },
            ],
        });
        const steps = ConvertTaskGraphToAgentSpec(g, optionsOf()).Spec!.Steps!;
        expect(steps.map((s) => s.StepType)).toEqual(['External', 'Wait']);
        expect(configurationOf(steps[0])).toEqual({ domain: 'stripe', correlationKey: 'payload.invoiceId' });
        expect(configurationOf(steps[1])).toEqual({ durationSeconds: 86400 });
    });

    it('drops edges that pointed at a dropped node, rather than dangling them', () => {
        // A path to a step that does not exist would make the saved workflow unopenable.
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Draft', description: 'draft', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [] },
                { tempId: 'b', name: 'Approve', description: 'approve', kind: 'Agent' as const, configuration: { agentName: 'Missing Agent' }, dependsOn: ['a'] },
                { tempId: 'c', name: 'Publish', description: 'publish', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: ['b'] },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        const stepIds = new Set(result.Spec!.Steps!.map((s) => s.ID));
        for (const p of result.Spec!.Paths!) {
            expect(stepIds.has(p.OriginStepID)).toBe(true);
            expect(stepIds.has(p.DestinationStepID)).toBe(true);
        }
    });

    it('reports an unresolvable agent', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Fine', description: 'fine', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [] },
                { tempId: 'b', name: 'Broken', description: 'broken', kind: 'Agent' as const, configuration: { agentName: 'Missing Agent' }, dependsOn: ['a'] },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        expect(result.Losses.find((l) => l.Kind === 'UnknownAgent')).toMatchObject({ TempId: 'b' });
    });

    it('reports an unresolvable action rather than saving a step that runs nothing', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Send', description: 'send it', kind: 'Action' as const, configuration: { actionName: 'Send Email' }, dependsOn: [] },
                { tempId: 'b', name: 'Gone', description: 'gone', kind: 'Action' as const, configuration: { actionName: 'Deleted Action' }, dependsOn: ['a'] },
            ],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf({ ResolveActionID: (name) => (name === 'Send Email' ? 'id-send' : null) }));
        expect(result.Losses).toEqual([
            { Kind: 'UnknownAction', TempId: 'b', Detail: expect.stringContaining('Action "Deleted Action" could not be resolved') },
        ]);
        // Still saved: its mappings and place in the flow are the author's work.
        expect(result.Spec!.Steps!.map((s) => [s.Name, s.ActionID])).toEqual([['Send', 'id-send'], ['Gone', undefined]]);
    });

    it('flags run-specific input rather than baking it into a reusable workflow', () => {
        // A saved workflow that replays last week's literal inputs answers last week's question
        // forever — the exact opposite of what "make this reusable" means.
        const g = graph({
            tasks: [{ tempId: 'a', name: 'Query', description: 'q', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [], inputPayload: { quarter: 'Q3' } }],
        });
        expect(ConvertTaskGraphToAgentSpec(g, optionsOf()).Losses.find((l) => l.Kind === 'InputPayload')).toBeTruthy();
    });

    it('reports a non-default continuation as inapplicable', () => {
        const result = ConvertTaskGraphToAgentSpec(graph({ continuation: 'reinvoke' }), optionsOf());
        expect(result.Losses.find((l) => l.Kind === 'Continuation')).toBeTruthy();
    });

    it('does not flag the default continuation', () => {
        expect(ConvertTaskGraphToAgentSpec(graph({ continuation: 'message' }), optionsOf()).Losses).toEqual([]);
    });

    it('creates a disabled blank ICF workflow only when explicitly drafting', () => {
        const result = ConvertTaskGraphToAgentSpec(graph({ tasks: [] }), { ...optionsOf(), AllowEmptyDraft: true });
        expect(result).toMatchObject({ Success: true, Losses: [], Spec: { Status: 'Disabled', Steps: [], Paths: [] } });
    });

    it('refuses an empty graph', () => {
        const result = ConvertTaskGraphToAgentSpec(graph({ tasks: [] }), optionsOf());
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/empty/i);
    });

    it('refuses rather than saving an empty workflow when every node is unrepresentable', () => {
        // Returning a stepless "success" would hand the user a workflow that does nothing.
        const g = graph({
            tasks: [{ tempId: 'a', name: 'Approve', description: 'approve', kind: 'Agent' as const, configuration: { agentName: 'Missing Agent' }, dependsOn: [] }],
        });
        const result = ConvertTaskGraphToAgentSpec(g, optionsOf());
        expect(result.Success).toBe(false);
        expect(result.Losses).toHaveLength(1);
    });
});

describe('FormatSaveAsWorkflowLosses', () => {
    it('renders one labeled line per loss', () => {
        const g = graph({
            tasks: [
                { tempId: 'a', name: 'Draft', description: 'd', kind: 'Agent' as const, configuration: { agentName: 'Sage' }, dependsOn: [], inputPayload: { x: 1 } },
                { tempId: 'b', name: 'Approve', description: 'a', kind: 'Agent' as const, configuration: { agentName: 'Missing Agent' }, dependsOn: ['a'] },
            ],
        });
        const text = FormatSaveAsWorkflowLosses(ConvertTaskGraphToAgentSpec(g, optionsOf()).Losses);
        expect(text).toContain('[UnknownAgent]');
        expect(text).toContain('[InputPayload]');
        expect(text.split('\n')).toHaveLength(2);
    });

    it('is empty when nothing was lost', () => {
        expect(FormatSaveAsWorkflowLosses([])).toBe('');
    });
});
