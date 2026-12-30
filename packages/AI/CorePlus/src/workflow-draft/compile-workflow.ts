import type { AgentSpec, AgentStep } from '../agent-spec';
import { CompileFlowToTaskGraph, type FlowCompilerOptions, type FlowCompilerStep } from '../task-graph/flow-graph-compiler';
import { ValidateTaskGraphSpec } from '../task-graph/task-graph-validator';
import type { TaskGraphSpec } from '../task-graph/task-graph-spec';

function serialize(value: AgentStep['Configuration']): string | null {
    if (value == null) return null;
    return typeof value === 'string' ? value : JSON.stringify(value);
}

export function WorkflowCompilerStep(step: AgentStep, preview = false): FlowCompilerStep {
    const custom = preview && step.StepType === 'Custom';
    return {
        ...step,
        Status: step.Status ?? 'Active',
        StepType: custom ? 'External' : step.StepType,
        PromptID: step.PromptID || (step.PromptText ? step.ID : null),
        Configuration: custom ? '{"domain":"preview-custom"}' : serialize(step.Configuration),
        ActionInputMapping: serialize(step.ActionInputMapping),
        ActionOutputMapping: serialize(step.ActionOutputMapping),
    };
}

/** Shared compiler boundary for publication and isolated preview. */
export function CompileWorkflowSpec(
    spec: AgentSpec,
    names: Pick<FlowCompilerOptions, 'ResolveActionName' | 'ResolvePromptName' | 'ResolveAgentName'>,
    preview = false
): TaskGraphSpec {
    const result = CompileFlowToTaskGraph(
        (spec.Steps ?? []).map((s) => WorkflowCompilerStep(s, preview)),
        spec.Paths ?? [],
        {
            ...names,
            WorkflowName: spec.Name,
            Isolation: spec.Isolation,
            TypeConfiguration: JSON.parse(spec.TypeConfiguration || '{}'),
        }
    );
    if (!result.Success || !result.Spec) throw new Error(result.Errors.map((e) => e.Message).join('\n'));
    const excluded = result.Excluded.find((e) => e.Reason === 'Unreachable');
    if (excluded && !preview) throw new Error('Unreachable active step: ' + excluded.StepID);
    const validation = ValidateTaskGraphSpec(result.Spec);
    if (validation.Errors.length) throw new Error(validation.Errors.map((e) => e.Message).join('\n'));
    return result.Spec;
}
