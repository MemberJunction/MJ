import { ResolveActionSideEffectLevel, type ActionSideEffectCandidate } from '@memberjunction/actions-base';
import {
    ResolveDecisionStepAnswers,
    ResolveMappedInput,
    BuildMappedInput,
    CompileWorkflowSpec,
    type AgentSpec,
    type AgentStep,
    type FlowCompilerOptions,
    type TaskGraphSpec,
    type TaskGraphSpecNode,
    type TaskGraphDependency,
    type TaskGraphNodeConfigMap,
    type WorkflowPreviewOptions,
    type WorkflowPreviewOutput,
    type WorkflowPreviewTrace,
    type GraphDecisions,
} from '@memberjunction/ai-core-plus';
import { WorkflowKey, type WorkflowObject } from '@memberjunction/workflow-studio-core';
import { ResolveWaitDueAt } from '../waiting-steps';
import {
    DEFAULT_FOREACH_MAX_ITERATIONS,
    DEFAULT_WHILE_MAX_ITERATIONS,
    RunForEachLoop,
    RunWhileLoop,
    type LoopBodyInvoker,
} from '../TaskLoopExecutor';
import { BuildConditionContext, DecideGate, EvaluateCondition } from '../condition-gate';
import { DispatcherConditionEvaluator } from '../DispatcherConditionEvaluator';
import {
    CheckPreviewBudget,
    IsPreviewTemplateSafe,
    PreviewBudgetCeilingUSD,
    PreviewBudgetError,
    PreviewPriceUnavailableError,
    UNKNOWN_PREVIEW_PRICE,
} from './WorkflowPreviewPricing';
import { ApplyStepOutputMapping, DeepMergePayload, MergedPayload } from './preview-dispatcher-helpers';

export const WORKFLOW_PREVIEW_DISCLAIMER =
    'Preview simulates changes and sends nothing outside MJ. Approved data reads and AI calls may access external services and incur costs.';

export interface WorkflowPreviewRuntime {
    Names: Pick<FlowCompilerOptions, 'ResolveAgentName' | 'ResolvePromptName' | 'ResolveActionName'>;
    ActionMetadata?: (name: string) => ActionSideEffectCandidate | undefined;
    /** Individually audited adapters only. There is no general action runner. */
    SafeReads?: ReadonlyMap<string, (input: WorkflowObject) => Promise<WorkflowObject>>;
    ChildFlow?: (name: string, id: string) => AgentSpec | undefined;
    EstimateUSD?: (node: TaskGraphSpecNode, input: WorkflowObject, step: AgentStep) => number | null | Promise<number | null>;
    /** Only adapters that reprice the final input and limit the output before dispatch may opt in. */
    CanLimitOutput?: boolean;
    RunAI?: (
        node: TaskGraphSpecNode,
        input: WorkflowObject,
        remainingUSD: number,
        step: AgentStep
    ) => Promise<{ Result: WorkflowObject; CostUSD: number | null | undefined }>;
}

type Result = Pick<WorkflowPreviewTrace, 'Result' | 'Status' | 'Message' | 'CanPin' | 'CostUSD' | 'ResolvedInputs'>;
type LoopNode = TaskGraphSpecNode<'ForEach'> | TaskGraphSpecNode<'While'>;
type Frame = {
    graph: TaskGraphSpec;
    steps: Map<string, AgentStep>;
    prefix: string;
    nodes: TaskGraphSpecNode[];
    children: Map<string, Frame>;
    outputs: Map<string, WorkflowObject>;
    skipped: Set<string>;
    decisions: GraphDecisions;
    failed: Map<string, string>;
    handled: Set<string>;
};

function asPayload(value: object): WorkflowObject {
    return JSON.parse(JSON.stringify(value));
}
function edges(node: TaskGraphSpecNode): TaskGraphDependency[] {
    return node.dependsOn.map((dep) => (typeof dep === 'string' ? { tempId: dep } : dep));
}
function isLoop(node: TaskGraphSpecNode): node is LoopNode {
    return node.kind === 'ForEach' || node.kind === 'While';
}
function isAI(node: TaskGraphSpecNode): boolean {
    return node.kind === 'Prompt' || node.kind === 'Decision' || (isLoop(node) && !!node.configuration.prompt);
}
function childName(node: TaskGraphSpecNode): string | undefined {
    if (isLoop(node)) return node.configuration.subAgent?.name;
    return node.kind === 'Agent' ? (node.configuration as TaskGraphNodeConfigMap['Agent']).agentName : undefined;
}

function selectStep(spec: AgentSpec, key: string): AgentSpec {
    const step = spec.Steps?.find((s) => WorkflowKey(s.ID) === WorkflowKey(key));
    if (!step) throw new Error('No matching preview step.');
    const selected = { ...step, StartingStep: true };
    const config = typeof step.Configuration === 'string' ? JSON.parse(step.Configuration) : step.Configuration;
    if (config?.isFinallyStep) selected.Configuration = { ...config, isFinallyStep: false };
    return { ...spec, Steps: [selected], Paths: [] };
}

function stepFor(frame: Frame, node: TaskGraphSpecNode): AgentStep {
    const step = frame.steps.get(WorkflowKey(node.tempId));
    if (!step) throw new Error('Unknown workflow step.');
    return step;
}

/** One invocation owns its entire trace, virtual clock, decision state and spend. */
export class WorkflowPreviewInterpreter {
    public constructor(private readonly runtime: WorkflowPreviewRuntime) {}
    public async Preview(spec: AgentSpec, options: WorkflowPreviewOptions = {}): Promise<WorkflowPreviewOutput> {
        return new PreviewRun(this.runtime, options).Execute(spec);
    }
}

class PreviewRun {
    private readonly evaluator = new DispatcherConditionEvaluator();
    private readonly result: WorkflowPreviewOutput = {
        Status: 'Completed',
        Trace: [],
        Payload: {},
        ActualCostUSD: 0,
        BudgetCeilingUSD: PreviewBudgetCeilingUSD(),
        EstimatedCostUSD: 0,
        Disclaimer: WORKFLOW_PREVIEW_DISCLAIMER,
        UnpinnedAIStepIDs: [],
    };
    private clock = 0;
    private completed = 0;

    public constructor(
        private readonly runtime: WorkflowPreviewRuntime,
        private readonly options: WorkflowPreviewOptions
    ) {}

    public async Execute(spec: AgentSpec): Promise<WorkflowPreviewOutput> {
        try {
            const selected = this.options.TestStepID ? selectStep(spec, this.options.TestStepID) : spec;
            CheckPreviewBudget(this.options.MaxBudgetUSD);
            const frame = await this.prepare(selected, '', [], 1);
            if (this.result.EstimatedCostUSD == null) this.result.Message = UNKNOWN_PREVIEW_PRICE;
            if (this.result.UnpinnedAIStepIDs.length && this.options.AllowAIExecution !== true) {
                this.result.Status = 'NeedsAIConsent';
            } else if (this.result.UnpinnedAIStepIDs.length && (
                this.result.EstimatedCostUSD == null || this.remaining() <= 0 ||
                (!this.runtime.CanLimitOutput && this.remaining() < this.result.EstimatedCostUSD)
            )) {
                throw new PreviewBudgetError(this.result.Message ?? 'Preview budget exhausted.');
            } else {
                this.result.Payload = await this.run(frame, this.options.Payload ?? {});
            }
        } catch (error) {
            if (error instanceof PreviewPriceUnavailableError) this.result.EstimatedCostUSD = null;
            if (error instanceof PreviewBudgetError) this.result.Status = 'BudgetExceeded';
            else if (this.result.Status === 'Completed') this.result.Status = 'Failed';
            this.result.Message = error instanceof Error ? error.message : 'Preview failed.';
        }
        return this.result;
    }

    /** Use the authored loop ceiling for preflight when no concrete collection is available.
     * The actual spend gate remains shared by every nested invocation and iteration. */
    private calls(node: TaskGraphSpecNode): number {
        if (node.kind === 'While')
            return Math.min(
                DEFAULT_WHILE_MAX_ITERATIONS,
                (node.configuration as TaskGraphNodeConfigMap['While']).maxIterations ?? DEFAULT_WHILE_MAX_ITERATIONS
            );
        if (node.kind !== 'ForEach') return 1;
        const cfg = node.configuration as TaskGraphNodeConfigMap['ForEach'];
        const limit = Math.min(DEFAULT_FOREACH_MAX_ITERATIONS, cfg.maxIterations ?? DEFAULT_FOREACH_MAX_ITERATIONS);
        const list = cfg.items ?? ResolveMappedInput(cfg.collectionPath, { payload: this.options.Payload });
        return Array.isArray(list) ? Math.min(limit, list.length) : limit;
    }

    private async prepare(spec: AgentSpec, prefix: string, ancestors: string[], passes: number): Promise<Frame> {
        let graph: TaskGraphSpec;
        try {
            graph = CompileWorkflowSpec(spec, this.runtime.Names, true);
        } catch (error) {
            this.result.Status = 'Unsupported';
            throw error;
        }
        const nodes = [...graph.tasks, ...(graph.finallyTasks ?? []).map((n) => ({ ...n, isFinallyStep: true }))];
        if (!nodes.length) throw new Error('No matching preview step.');
        const steps = new Map(spec.Steps.map((s) => [WorkflowKey(s.ID), s]));
        const children = new Map<string, Frame>();
        const chain = [...ancestors, spec.Name];
        for (const node of nodes) {
            const key = prefix + node.tempId;
            if (this.fixture(key) || this.options.SimulatedFailures?.[key]) continue;
            const count = passes * this.calls(node);
            if (isAI(node)) {
                this.result.UnpinnedAIStepIDs.push(key);
                const step = steps.get(WorkflowKey(node.tempId));
                if (!step) throw new Error('Unknown workflow step.');
                const estimate = await this.estimate(this.aiNode(node), this.options.Payload ?? {}, step);
                if (estimate == null) this.result.EstimatedCostUSD = null;
                else if (this.result.EstimatedCostUSD != null) this.result.EstimatedCostUSD += count * estimate;
            }
            const name = childName(node);
            const id = name && steps.get(WorkflowKey(node.tempId))?.SubAgentID;
            const child = id && !chain.includes(name) && this.runtime.ChildFlow?.(name, id);
            if (child) children.set(node.tempId, await this.prepare(child, key + '/', chain, count));
        }
        return {
            steps,
            graph,
            prefix,
            nodes,
            children,
            outputs: new Map(),
            skipped: new Set(),
            failed: new Map(),
            handled: new Set(),
            decisions: { Answers: {}, Unresolved: {} },
        };
    }

    private fixture(key: string): WorkflowObject | undefined {
        const fixtures = this.options.Fixtures ?? {};
        if (!Object.hasOwn(fixtures, key)) return undefined;
        const raw = fixtures[key];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Samples must be runner result objects.');
        return raw;
    }

    private aiNode(node: TaskGraphSpecNode): TaskGraphSpecNode {
        if (!isLoop(node) || !node.configuration.prompt) return node;
        const { name, templateParameters } = node.configuration.prompt;
        return { ...node, kind: 'Prompt', configuration: { promptName: name, templateParameters } };
    }

    private async estimate(node: TaskGraphSpecNode, input: WorkflowObject, step: AgentStep): Promise<number | null> {
        if (step.PromptText && !IsPreviewTemplateSafe(step.PromptText)) return null;
        const estimate = await this.runtime.EstimateUSD?.(node, input, step);
        if (estimate == null) return null;
        if (!Number.isFinite(estimate) || estimate < 0) throw new Error('Invalid preview price estimate.');
        return estimate;
    }

    private remaining(): number {
        const budget = this.options.MaxBudgetUSD;
        return Number.isFinite(budget) && budget > 0 ? budget - this.result.ActualCostUSD : 0;
    }

    private async run(frame: Frame, initial: WorkflowObject): Promise<WorkflowObject> {
        frame.outputs.clear();
        frame.skipped.clear();
        frame.failed.clear();
        frame.handled.clear();
        frame.decisions = { Answers: {}, Unresolved: {} };
        const pending = new Set(frame.nodes);
        let finalized = false;
        let payload = initial;
        while (pending.size && this.result.Status === 'Completed') {
            const next = [...pending].find((node) =>
                node.isFinallyStep
                    ? ![...pending].some((n) => !n.isFinallyStep)
                    : edges(node).every((e) => frame.outputs.has(e.tempId) || frame.skipped.has(e.tempId))
            );
            if (!next) throw new Error('Unresolved dependencies.');
            pending.delete(next);
            if (next.isFinallyStep && !finalized) {
                this.rollback(frame);
                finalized = true;
            }
            const incoming = edges(next);
            const chosen = incoming.filter((e) => this.taken(frame, e));
            if (incoming.length && !chosen.length) {
                frame.skipped.add(next.tempId);
                this.trace(frame, next, { Status: 'Skipped' });
                continue;
            }
            for (const edge of chosen) if (frame.failed.has(edge.tempId)) frame.handled.add(edge.tempId);
            const prior = new Map(chosen.map((e) => [e.tempId, frame.outputs.get(e.tempId)]));
            if (!prior.size) prior.set('initial', next.isFinallyStep ? payload : initial);
            const input = asPayload(MergedPayload(next.inputPayload ?? null, prior));
            const outcome = await this.step(frame, next, input);
            this.trace(frame, next, outcome);
            if (this.result.Status !== 'Completed') return outcome.Result ?? input;
            // An interpreted loop has already applied the body mapping per iteration.
            // A pinned loop still supplies a raw runner result and must pass through the mapper.
            payload =
                isLoop(next) && outcome.Status === 'Simulated'
                    ? (outcome.Result ?? input)
                    : outcome.Result
                      ? this.mapOutput(frame, next, input, outcome.Result)
                      : input;
            frame.outputs.set(next.tempId, payload);
            this.completed++;
            if (
                this.options.StepThrough &&
                this.completed >= (this.options.ThroughStep ?? 1) &&
                pending.size &&
                this.result.Status === 'Completed'
            ) {
                this.result.Status = 'Paused';
            }
        }
        if (this.result.Status === 'Completed' && this.unhandled(frame)) {
            if (!finalized) this.rollback(frame);
            this.result.Status = 'Failed';
        }
        return payload;
    }

    private unhandled(frame: Frame): boolean {
        return [...frame.failed.keys()].some((key) => !frame.handled.has(key));
    }

    private rollback(frame: Frame): void {
        if (frame.graph.failurePolicy !== 'CompensateCompleted' || !this.unhandled(frame)) return;
        for (const id of [...frame.outputs.keys()].reverse()) {
            const node = frame.nodes.find((n) => n.tempId === id);
            if (node?.kind !== 'Action' || frame.failed.has(id) || node.isFinallyStep) continue;
            const cfg = node.configuration as TaskGraphNodeConfigMap['Action'];
            if (cfg.compensation)
                this.result.Trace.push({
                    StepID: frame.prefix + id,
                    Kind: 'Rollback',
                    Status: 'Simulated',
                    VirtualTimeMS: this.clock,
                    Message: 'Would compensate ' + node.name + '.',
                });
        }
    }

    private gate(frame: Frame, edge: TaskGraphDependency): boolean {
        if (frame.skipped.has(edge.tempId)) return false;
        const error = frame.failed.get(edge.tempId);
        if (error && frame.graph.failureSemantics !== 'edges') return false;
        if (!edge.condition?.trim()) return true;
        const source = frame.outputs.get(edge.tempId);
        const status = error ? 'Failed' : 'Complete';
        const context = BuildConditionContext(
            { ID: edge.tempId, Name: edge.tempId, Status: status, ErrorMessage: error ?? null },
            source,
            { Data: this.options.Payload },
            frame.decisions.Answers
        );
        const outcome = DecideGate(status, frame.graph.failureSemantics ?? 'block', () =>
            EvaluateCondition(edge.condition, context, frame.decisions, (expression, ctx) => this.evaluator.Evaluate(expression, ctx))
        );
        if (outcome === 'hold') throw new Error('Unresolved condition on ' + edge.tempId);
        return outcome === 'keep';
    }

    private taken(frame: Frame, edge: TaskGraphDependency): boolean {
        if (!edge.exclusiveGroup) return this.gate(frame, edge);
        const candidates = frame.nodes
            .flatMap(edges)
            .filter((e) => e.tempId === edge.tempId && e.exclusiveGroup === edge.exclusiveGroup);
        candidates.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.sequence ?? 0) - (b.sequence ?? 0));
        return candidates.find((e) => this.gate(frame, e)) === edge;
    }

    private mapOutput(frame: Frame, node: TaskGraphSpecNode, input: WorkflowObject, raw: WorkflowObject): WorkflowObject {
        const step = stepFor(frame, node);
        const mapping = step?.ActionOutputMapping;
        const output = node.kind === 'Prompt' ? DeepMergePayload(input, raw) : raw;
        if (node.kind === 'Decision') {
            const cfg = node.configuration as TaskGraphNodeConfigMap['Decision'];
            const resolved = ResolveDecisionStepAnswers(
                { Name: node.name, Status: 'Complete', ErrorMessage: null },
                cfg.questions,
                raw
            );
            frame.decisions.Answers = { ...frame.decisions.Answers, [node.tempId]: resolved.Answers };
            frame.decisions.Unresolved = { ...frame.decisions.Unresolved, [node.tempId]: resolved.Unresolved };
            return asPayload({ ...input, decisions: frame.decisions.Answers });
        }
        const result = ApplyStepOutputMapping(
            { ID: node.tempId, Name: node.name },
            input,
            output,
            typeof mapping === 'string' ? mapping : JSON.stringify(mapping),
            (message) => {
                throw new Error(message);
            }
        );
        return asPayload(result as object);
    }

    private trace(frame: Frame, node: TaskGraphSpecNode, outcome: Result): void {
        const kind = stepFor(frame, node).StepType === 'Custom' ? 'Custom' : node.kind;
        this.result.Trace.push({
            StepID: frame.prefix + node.tempId,
            Kind: node.isFinallyStep ? 'Finally' : kind,
            VirtualTimeMS: this.clock,
            ...outcome,
        });
        if (
            outcome.Status === 'NeedsInput' ||
            outcome.Status === 'Unsupported' ||
            (outcome.Status === 'Failed' && !frame.failed.has(node.tempId))
        ) {
            this.result.Status = outcome.Status;
        }
    }

    private async step(frame: Frame, node: TaskGraphSpecNode, input: WorkflowObject): Promise<Result> {
        const key = frame.prefix + node.tempId;
        const fixture = this.fixture(key);
        if (fixture) return { Status: 'Pinned', Result: fixture };
        const failure = this.options.SimulatedFailures?.[key];
        if (failure) {
            frame.failed.set(node.tempId, failure);
            const retries = node.policy?.retryCount ?? 0;
            if (retries > 0)
                this.result.Trace.push({
                    StepID: key,
                    Kind: 'Retry',
                    Status: 'Simulated',
                    VirtualTimeMS: this.clock,
                    Message: 'Would retry up to ' + retries + ' times.',
                });
            return { Status: 'Failed', Message: failure };
        }
        if (node.isFinallyStep) return { Status: 'Simulated', Message: 'Would run cleanup.' };
        switch (node.kind) {
            case 'Action': {
                const cfg = node.configuration as TaskGraphNodeConfigMap['Action'];
                return this.action(key, cfg.actionName, input, cfg.inputMapping);
            }
            case 'Decision':
            case 'Prompt':
                return this.ai(frame, node, input);
            case 'Human': {
                const answer = this.options.SimulatedHumanAnswers?.[key];
                return answer ? { Status: 'Simulated', Result: answer } : { Status: 'NeedsInput' };
            }
            case 'Agent':
                return this.child(frame, node, input);
            case 'ForEach':
            case 'While':
                return this.loop(frame, node as LoopNode, input);
            case 'Wait': {
                const cfg = node.configuration as TaskGraphNodeConfigMap['Wait'];
                const due = ResolveWaitDueAt(cfg, input, new Date(this.clock));
                if ('Error' in due) return { Status: 'Failed', Message: due.Error };
                this.clock = Math.max(this.clock, due.Value.getTime());
                return { Status: 'Simulated', Message: 'Advanced virtual time.' };
            }
            case 'External':
            case 'Enqueue':
                return { Status: 'Simulated', Message: 'Simulated completion without dispatch.' };
            default:
                return { Status: 'Unsupported' };
        }
    }

    private async action(key: string, name: string, input: WorkflowObject, mapping?: string): Promise<Result> {
        const { params, errors } = BuildMappedInput(mapping, { payload: input, data: this.options.Payload });
        if (errors.length) throw new Error(errors.join('\n'));
        const resolved = mapping ? asPayload(params) : input;
        const read = ResolveActionSideEffectLevel(this.runtime.ActionMetadata?.(name)) === 'read';
        const adapter = this.runtime.SafeReads?.get(name);
        // Includes queries, MCP and agent calls. No implicit pass-through, even for reads.
        if (read && adapter && this.options.AuthorizedReadStepIDs?.includes(key)) {
            return { Status: 'Completed', Result: await adapter(resolved) };
        }
        return { Status: 'Simulated', ResolvedInputs: resolved, Message: 'Would run ' + name + ' with resolved inputs: ' + Object.keys(resolved).join(', ') };
    }

    private async ai(frame: Frame, node: TaskGraphSpecNode, input: WorkflowObject): Promise<Result> {
        if (this.options.StepThrough && this.completed + 1 < (this.options.ThroughStep ?? 1)) {
            return {
                Status: 'NeedsInput',
                Message: 'Pin the previous AI result before stepping forward to avoid repeating paid calls.',
            };
        }
        if (this.options.AllowAIExecution !== true || !this.runtime.RunAI)
            return { Status: 'Unsupported', Message: 'AI preview unavailable.' };
        const remaining = this.remaining();
        const step = stepFor(frame, node);
        if (remaining <= 0) throw new PreviewBudgetError('Preview budget exhausted.');
        if (!this.runtime.CanLimitOutput) {
            const estimate = await this.estimate(node, input, step);
            if (estimate == null) throw new PreviewPriceUnavailableError();
            if (remaining < estimate) throw new PreviewBudgetError('Preview budget exhausted.');
        }
        if (step.PromptText && !IsPreviewTemplateSafe(step.PromptText)) throw new PreviewPriceUnavailableError();
        const output = await this.runtime.RunAI(node, input, remaining, step);
        if (output.CostUSD == null || !Number.isFinite(output.CostUSD) || output.CostUSD < 0) throw new Error('Missing AI cost.');
        this.result.ActualCostUSD += output.CostUSD;
        if (this.remaining() < 0) this.result.Status = 'BudgetExceeded';
        return { Status: 'Completed', ...output, CanPin: true };
    }

    private async child(frame: Frame, node: TaskGraphSpecNode, input: WorkflowObject): Promise<Result> {
        const child = frame.children.get(node.tempId);
        if (!child) return { Status: 'Unsupported', Message: 'Only accessible, non-recursive Flow children can be simulated.' };
        return { Status: 'Simulated', Result: await this.run(child, input) };
    }

    private async loop(frame: Frame, node: LoopNode, input: WorkflowObject): Promise<Result> {
        let live = input;
        const invoke: LoopBodyInvoker = async ({ Bindings, Index }) => {
            if (this.result.Status !== 'Completed') throw new Error('Iteration stopped.');
            const bound = asPayload({ ...live, ...Bindings });
            const result = await this.body(frame, node, bound, Index);
            if (result.Result) {
                const mapping = node.configuration.prompt?.outputMapping;
                live = mapping
                    ? asPayload(ApplyStepOutputMapping({ ID: node.tempId, Name: node.name }, live, result.Result, mapping) as object)
                    : asPayload(DeepMergePayload(live, result.Result));
            }
            return { Success: this.result.Status === 'Completed', Output: result.Result };
        };
        const outcome =
            node.kind === 'ForEach'
                ? await RunForEachLoop(
                      { ...node.configuration, delayBetweenIterationsMs: 0, executionMode: 'sequential' },
                      { payload: input },
                      invoke
                  )
                : await RunWhileLoop(
                      { ...node.configuration, delayBetweenIterationsMs: 0 },
                      (iteration) => this.evaluator.Evaluate(node.configuration.condition, { payload: live, iteration }),
                      invoke
                  );
        if (!outcome.Success && this.result.Status === 'Completed') return { Status: 'Failed', Message: outcome.ErrorMessage };
        return { Status: 'Simulated', Result: asPayload({ ...live, ...outcome.Output }) };
    }

    private async body(frame: Frame, node: LoopNode, input: WorkflowObject, index: number): Promise<Result> {
        const op = node.configuration;
        const key = frame.prefix + node.tempId + '/' + index;
        const actions = op.steps ?? (op.action ? [op.action] : []);
        let result: Result;
        if (actions.length) {
            let payload = input;
            for (const [i, action] of actions.entries()) {
                const sample = this.fixture(key + '/' + i);
                const raw: Result = sample
                    ? { Status: 'Pinned', Result: sample }
                    : await this.action(key + '/' + i, action.name, payload, JSON.stringify(action.params));
                this.result.Trace.push({ StepID: key + '/' + i, Kind: 'Action', ...raw });
                if (raw.Result)
                    payload = asPayload(
                        ApplyStepOutputMapping({ ID: key, Name: action.name }, payload, raw.Result, action.outputMapping) as object
                    );
            }
            return { Status: 'Simulated', Result: payload };
        } else if (op.prompt) result = await this.ai(frame, this.aiNode(node), input);
        else if (op.subAgent) result = await this.child(frame, node, input);
        else if ('enqueue' in op && op.enqueue) result = { Status: 'Simulated', Message: 'Would enqueue.' };
        else result = { Status: 'Unsupported' };
        this.result.Trace.push({ StepID: key, Kind: op.prompt ? 'Prompt' : op.subAgent ? 'Agent' : 'Enqueue', ...result });
        if (result.Status === 'Unsupported') this.result.Status = 'Unsupported';
        return result;
    }
}
