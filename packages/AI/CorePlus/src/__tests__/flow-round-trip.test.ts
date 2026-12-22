/**
 * The round-trip property: Flow → TaskGraphSpec → Flow (Track C1.1, plan §7).
 *
 * **Why this property is worth a test file of its own.** With only one direction, a graph could be
 * *saved* as a workflow but never *reopened* on the same canvas — and MJ would need a second,
 * flow-shaped renderer, which is precisely the two-graph-models split this whole track exists to
 * end. The two converters are inverses or the convergence was never real.
 *
 * Legacy flows derive exclusive groups from the fan-out shape. New flows may also specify path overrides.
 */
import { describe, it, expect } from 'vitest';
import { CompileFlowToTaskGraph, type FlowCompilerPath, type FlowCompilerStep } from '../task-graph/flow-graph-compiler';
import { ConvertTaskGraphToAgentSpec } from '../task-graph/task-graph-to-agent-spec';
import { TaskNode, NormalizeDependency } from '../task-graph/task-graph-spec';
import { ComputeEligibleTasks, ComputeTasksToBlock, type TaskGraphNode } from '../task-graph/graph-algorithms';
import type { AgentSpec } from '../agent-spec';

const options = {
    WorkflowName: 'Round trip',
    ResolveAgentName: (id: string) => `Agent ${id}`,
    ResolveActionName: (id: string) => `Action ${id}`,
    ResolvePromptName: (id: string) => `Prompt ${id}`,
};

/** A spec field as its column stores it: JSON text, whichever shape the spec carried. */
const asText = (value: string | Record<string, unknown> | undefined): string | undefined =>
    typeof value === 'object' ? JSON.stringify(value) : value;

/** Re-reads a saved AgentSpec as compiler input, which is what reopening a workflow does. */
const asCompilerInput = (spec: AgentSpec): { steps: FlowCompilerStep[]; paths: FlowCompilerPath[] } => ({
    steps: (spec.Steps ?? []).map((s) => ({
        ID: s.ID,
        Name: s.Name,
        Description: s.Description,
        StepType: s.StepType,
        StartingStep: s.StartingStep,
        Status: 'Active',
        SubAgentID: s.SubAgentID,
        ActionID: s.ActionID,
        PromptID: s.PromptID,
        LoopBodyType: s.LoopBodyType,
        Configuration: asText(s.Configuration),
        ActionInputMapping: asText(s.ActionInputMapping),
        ActionOutputMapping: asText(s.ActionOutputMapping),
        TimeoutSeconds: s.TimeoutSeconds,
        RetryCount: s.RetryCount,
        OnErrorBehavior: s.OnErrorBehavior,
        PositionX: s.PositionX,
        PositionY: s.PositionY,
        Width: s.Width,
        Height: s.Height,
    })),
    paths: (spec.Paths ?? []).map((p) => ({
        ID: p.ID,
        OriginStepID: p.OriginStepID,
        DestinationStepID: p.DestinationStepID,
        Condition: p.Condition,
        Priority: p.Priority,
        PathPoints: p.PathPoints,
    })),
});

let idCounter = 0;
const saveOptions = () => ({
    AgentID: 'agent',
    ResolveAgentID: (name: string) => `id-${name}`,
    ResolveActionID: (name: string) => `id-${name}`,
    ResolvePromptID: (name: string) => `id-${name}`,
    NextID: () => `generated-${++idCounter}`,
});

const flow = (): { steps: FlowCompilerStep[]; paths: FlowCompilerPath[] } => ({
    steps: [
        {
            ID: 'a', Name: 'Analyze', Description: 'look at it', StepType: 'Sub-Agent',
            StartingStep: true, Status: 'Active', SubAgentID: 'sub-1',
            PositionX: 10, PositionY: 20, Width: 200, Height: 80,
        },
        {
            ID: 'b', Name: 'Escalate', Description: 'raise it', StepType: 'Action',
            StartingStep: false, Status: 'Active', ActionID: 'act-1',
            TimeoutSeconds: 30, RetryCount: 2, OnErrorBehavior: 'continue',
        },
        { ID: 'c', Name: 'Close', Description: 'done', StepType: 'Sub-Agent', StartingStep: false, Status: 'Active', SubAgentID: 'sub-2' },
    ],
    paths: [
        { ID: 'p1', OriginStepID: 'a', DestinationStepID: 'b', Condition: 'severity > 3', Priority: 10, PathPoints: '[[1,2]]' },
        { ID: 'p2', OriginStepID: 'a', DestinationStepID: 'c', Priority: 1 },
    ],
});

describe('Flow → TaskGraphSpec → Flow', () => {
    const original = flow();
    const compiled = CompileFlowToTaskGraph(original.steps, original.paths, options);
    const saved = ConvertTaskGraphToAgentSpec(compiled.Spec!, saveOptions());
    const reopenInput = asCompilerInput(saved.Spec!);
    const reopened = CompileFlowToTaskGraph(reopenInput.steps, reopenInput.paths, options);

    it('compiles and saves without loss of steps', () => {
        expect(compiled.Success).toBe(true);
        expect(saved.Success).toBe(true);
        expect(saved.Spec!.Steps).toHaveLength(3);
    });

    it('preserves every step, by name', () => {
        expect(reopened.Spec!.tasks.map((t) => t.name).sort()).toEqual(['Analyze', 'Close', 'Escalate']);
    });

    it('preserves each step’s KIND — the bug that used to flatten everything to Sub-Agent', () => {
        const kinds = Object.fromEntries(reopened.Spec!.tasks.map((t) => [t.name, t.kind]));
        expect(kinds).toEqual({ Analyze: 'Agent', Escalate: 'Action', Close: 'Agent' });
    });

    it('preserves edge conditions', () => {
        const escalate = reopened.Spec!.tasks.find((t) => t.name === 'Escalate')!;
        expect(NormalizeDependency(escalate.dependsOn[0]).condition).toBe('severity > 3');
    });

    it('preserves edge PRIORITY — hardcoding 0 used to flatten every branch', () => {
        // With priorities flattened, a reopened workflow could take a different branch than the
        // graph it came from. That is a silent behaviour change, which is the worst kind.
        const escalate = reopened.Spec!.tasks.find((t) => t.name === 'Escalate')!;
        const close = reopened.Spec!.tasks.find((t) => t.name === 'Close')!;
        expect(NormalizeDependency(escalate.dependsOn[0]).priority).toBe(10);
        expect(NormalizeDependency(close.dependsOn[0]).priority).toBe(1);
    });

    it('preserves policy', () => {
        const escalate = reopened.Spec!.tasks.find((t) => t.name === 'Escalate')!;
        expect(escalate.policy).toEqual({ timeoutSeconds: 30, retryCount: 2, onError: 'continue' });
    });

    it('preserves layout, so reopening does not re-arrange the canvas', () => {
        const analyze = reopened.Spec!.tasks.find((t) => t.name === 'Analyze')!;
        expect(analyze.layout).toEqual({ x: 10, y: 20, width: 200, height: 80 });
    });

    it('preserves edge routing', () => {
        const escalate = reopened.Spec!.tasks.find((t) => t.name === 'Escalate')!;
        expect(NormalizeDependency(escalate.dependsOn[0]).pathPoints).toBe('[[1,2]]');
    });

    it('reconstructs the exclusive group when compiling legacy flows without TypeConfiguration', () => {
        const escalate = reopened.Spec!.tasks.find((t) => t.name === 'Escalate')!;
        const close = reopened.Spec!.tasks.find((t) => t.name === 'Close')!;
        const groups = [NormalizeDependency(escalate.dependsOn[0]).exclusiveGroup, NormalizeDependency(close.dependsOn[0]).exclusiveGroup];
        expect(groups[0]).toBeDefined();
        expect(groups[0]).toBe(groups[1]);   // one group, both branches
        expect(saved.Spec!.Paths!.every((p) => !('exclusiveGroup' in p))).toBe(true);
    });

    it('still marks the reopened graph with edge failure semantics', () => {
        expect(reopened.Spec!.failureSemantics).toBe('edges');
    });
});

describe('losses are reported rather than silent', () => {
    it('round-trips a person’s step instead of dropping it', () => {
        const compiled = CompileFlowToTaskGraph(
            [{ ID: 'a', Name: 'A', StepType: 'Sub-Agent', StartingStep: true, Status: 'Active', SubAgentID: 's' }],
            [],
            options,
        );
        const withHuman = {
            ...compiled.Spec!,
            tasks: [...compiled.Spec!.tasks, { tempId: 'h', name: 'Approve', description: '', kind: 'Human' as const, configuration: {}, dependsOn: ['a'] }],
        };
        const saved = ConvertTaskGraphToAgentSpec(withHuman, saveOptions());
        expect(saved.Losses.some((l) => l.Kind === 'HumanTask')).toBe(false);
        expect(saved.Spec!.Steps!.some((s) => s.StepType === 'Human' && s.Name === 'Approve')).toBe(true);
    });

    it('compiles drawn External and Wait steps, and saves them back unchanged', () => {
        const compiled = CompileFlowToTaskGraph(
            [
                { ID: 'e', Name: 'Await payment', StepType: 'External', StartingStep: true, Status: 'Active', Configuration: JSON.stringify({ domain: 'stripe', correlationKey: 'payload.invoiceId', expiresInHours: 72 }) },
                { ID: 'w', Name: 'Cool off', StepType: 'Wait', StartingStep: false, Status: 'Active', Configuration: JSON.stringify({ durationSeconds: 86400 }) },
            ],
            [{ ID: 'p', OriginStepID: 'e', DestinationStepID: 'w', Priority: 0 }],
            options,
        );
        expect(compiled.Errors).toEqual([]);
        const kinds = compiled.Spec!.tasks.map((t) => [t.kind, t.configuration]);
        expect(kinds).toContainEqual(['External', { domain: 'stripe', correlationKey: 'payload.invoiceId', expiresInHours: 72 }]);
        expect(kinds).toContainEqual(['Wait', { durationSeconds: 86400 }]);

        const saved = ConvertTaskGraphToAgentSpec(compiled.Spec!, saveOptions());
        expect(saved.Losses).toEqual([]);
        expect(saved.Spec!.Steps!.map((s) => s.StepType).sort()).toEqual(['External', 'Wait']);
    });

    it('does NOT report an action step as a human-task loss', () => {
        // The old converter read only `agentName`, so every action, prompt and loop node was
        // mislabelled "human task" and dropped.
        const compiled = CompileFlowToTaskGraph(
            [{ ID: 'a', Name: 'Act', StepType: 'Action', StartingStep: true, Status: 'Active', ActionID: 'x' }],
            [],
            options,
        );
        const saved = ConvertTaskGraphToAgentSpec(compiled.Spec!, saveOptions());
        expect(saved.Losses).toEqual([]);
        expect(saved.Spec!.Steps![0].StepType).toBe('Action');
    });

    it('round-trips a multi-root task graph with two starting steps feeding a join', () => {
        const multiRoot = CompileFlowToTaskGraph(
            [
                { ID: 'r1', Name: 'Top 5 Customer Organizations', StepType: 'Sub-Agent', StartingStep: true, Status: 'Active', SubAgentID: 'sub-1' },
                { ID: 'r2', Name: 'Top 5 Products by Revenue', StepType: 'Sub-Agent', StartingStep: true, Status: 'Active', SubAgentID: 'sub-2' },
                { ID: 'join', Name: 'Revenue Concentration Analysis', StepType: 'Sub-Agent', StartingStep: false, Status: 'Active', SubAgentID: 'sub-3' },
            ],
            [
                { ID: 'p1', OriginStepID: 'r1', DestinationStepID: 'join', Priority: 0 },
                { ID: 'p2', OriginStepID: 'r2', DestinationStepID: 'join', Priority: 0 },
            ],
            options,
        );
        expect(multiRoot.Success).toBe(true);

        const saved = ConvertTaskGraphToAgentSpec(multiRoot.Spec!, saveOptions());
        expect(saved.Success).toBe(true);
        expect(saved.Spec!.Steps!.filter((s) => s.StartingStep)).toHaveLength(2);

        const reopenInput = asCompilerInput(saved.Spec!);
        const reopened = CompileFlowToTaskGraph(reopenInput.steps, reopenInput.paths, options);
        expect(reopened.Success).toBe(true);
        expect(reopened.Errors).toHaveLength(0);
        expect(reopened.Spec!.tasks.map((t) => t.name).sort()).toEqual([
            'Revenue Concentration Analysis',
            'Top 5 Customer Organizations',
            'Top 5 Products by Revenue',
        ]);
        const joinTask = reopened.Spec!.tasks.find((t) => t.name === 'Revenue Concentration Analysis')!;
        expect(joinTask.dependsOn).toHaveLength(2);
    });
});

describe('Durable flow settings', () => {
    it('reopens compensation, cleanup, mixed paths, sub-flow pins and graph limits', () => {
        const { steps, paths } = flow();
        const compensation = { compensationActionName: 'Release', compensateOnFailedStart: true };
        const policy = { maxCostUsd: 4, retryTransientOnly: true, concurrencyGroup: { key: 'builder', maxActive: 2 } };
        steps[1].Configuration = JSON.stringify({ compensation, policy, joinMode: 'Any' });
        steps[2].Configuration = JSON.stringify({ subGraph: { definitionSha256: 'a'.repeat(64) } });
        steps.push({ ...steps[1], Name: 'Teardown', ID: 'd', Configuration: '{"isFinallyStep":true}' });
        const settings = {
            traversalMode: 'parallel', failurePolicy: 'CompensateCompleted', failureSemantics: 'block',
            workflowBudget: { MaxCostUsd: 20 }, dispatch: 'Queue', queueTopic: 'work',
        } as const;
        const first = CompileFlowToTaskGraph(steps, paths, {
            ...options, TypeConfiguration: { ...settings, paths: { p1: { exclusiveGroup: 'gate', sequence: 4 } } },
        });
        expect(first.Success).toBe(true);
        const saved = ConvertTaskGraphToAgentSpec(first.Spec!, saveOptions());
        expect(saved.Losses).toEqual([]);
        const reopened = asCompilerInput(saved.Spec!);
        const second = CompileFlowToTaskGraph(reopened.steps, reopened.paths, {
            ...options, TypeConfiguration: JSON.parse(saved.Spec!.TypeConfiguration!),
        });
        expect(second.Spec).toMatchObject(settings);
        expect(second.Spec!.finallyTasks).toMatchObject([{ name: 'Teardown' }]);
        expect(second.Spec!.tasks[1]).toMatchObject({
            joinMode: 'Any', configuration: { compensation }, policy, dependsOn: [{ exclusiveGroup: 'gate', sequence: 4 }],
        });
        expect(second.Spec!.tasks[2].configuration).toMatchObject({ subGraph: { definitionSha256: 'a'.repeat(64) } });
        expect(NormalizeDependency(second.Spec!.tasks[2].dependsOn[0]).exclusiveGroup).toBeUndefined();
    });

    it('keeps runtime arguments distinct from description and reopens inline items and loop bindings', () => {
        const templateParameters = { note: 'payload.title' };
        const base = { name: 'Run', description: 'description', dependsOn: [] };
        const saved = ConvertTaskGraphToAgentSpec({ workflowName: 'Calls', tasks: [
            TaskNode.Agent({ ...base, tempId: 'agent' }, { agentName: 'worker', message: 'message', presetName: 'cheap', templateParameters }),
            TaskNode.Prompt({ ...base, tempId: 'prompt' }, { promptName: 'classify', templateParameters }),
            TaskNode.ForEach({ ...base, tempId: 'each' }, { collectionPath: '', items: [1, 2], prompt: { name: 'classify', templateParameters } }),
        ] }, saveOptions());
        const reopened = asCompilerInput(saved.Spec!);
        const result = CompileFlowToTaskGraph(reopened.steps, reopened.paths, options);
        expect(result.Spec?.tasks.map(t => t.configuration)).toMatchObject([
            { message: 'message', presetName: 'cheap', templateParameters },
            { templateParameters },
            { items: [1, 2], prompt: { templateParameters } },
        ]);
    });

    it('preserves a pinned child flow in a bounded While body', () => {
        const subGraph = { flowAgentId: 'id-child', definitionSha256: 'b'.repeat(64) };
        const saved = ConvertTaskGraphToAgentSpec({
            workflowName: 'parent',
            tasks: [TaskNode.While({ tempId: 'loop', name: 'Loop', description: '', dependsOn: [] }, {
                subAgent: { name: 'child', message: 'invoke', subGraph }, onExhausted: 'fail', maxIterations: 2, condition: 'true',
            })],
        }, saveOptions());
        const reopened = asCompilerInput(saved.Spec!);
        const result = CompileFlowToTaskGraph(reopened.steps, reopened.paths, options);
        expect(result.Spec?.tasks[0].configuration).toMatchObject({ onExhausted: 'fail', subAgent: { subGraph, message: 'invoke' } });
    });

    it('waits for a real winner and blocks only after the last possible route fails', () => {
        const nodes: TaskGraphNode[] = [
            { id: 'a', status: 'Skipped' }, { id: 'b', status: 'Pending' }, { id: 'c', status: 'Pending', joinMode: 'Any' },
        ];
        const edges = ['a', 'b'].map((dependsOnTaskId) => ({ taskId: 'c', dependsOnTaskId }));
        expect(ComputeEligibleTasks(nodes, edges)).toEqual([nodes[1]]);
        nodes[0].status = 'Failed';
        expect(ComputeTasksToBlock(nodes, edges)).toEqual([]);
        nodes[1].status = 'Complete';
        expect(ComputeEligibleTasks(nodes, edges)).toEqual([nodes[2]]);
        nodes[1].status = 'Failed';
        expect(ComputeTasksToBlock(nodes, edges)).toEqual(['c']);
    });
});
