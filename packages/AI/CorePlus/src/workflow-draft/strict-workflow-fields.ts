import {
    ValidateWorkflowVisualRoots,
    type WorkflowDraftDocument,
    type WorkflowDraftStep,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';
import type { AgentSpec, AgentStep, AgentActionSpec, AgentStepPath } from '../agent-spec';

// Only fields with a corresponding writer are authorable. In particular an incoming document
// cannot carry another graph, an owner, or row identities inside the values of a keyed map.
const agentFields = [
    'Name',
    'Description',
    'TypeID',
    'CategoryID',
    'BaseAgentID',
    'TypeConfiguration',
    'AgentTypePromptParams',
    'FunctionalRequirements',
    'TechnicalDesign',
    'Status',
    'IconClass',
    'LogoURL',
    'ParentID',
    'DriverClass',
    'ModelSelectionMode',
    'PayloadDownstreamPaths',
    'PayloadUpstreamPaths',
    'PayloadSelfReadPaths',
    'PayloadSelfWritePaths',
    'PayloadScope',
    'FinalPayloadValidation',
    'FinalPayloadValidationMode',
    'FinalPayloadValidationMaxRetries',
    'MaxCostPerRun',
    'MaxTokensPerRun',
    'MaxIterationsPerRun',
    'MaxTimePerRun',
    'MinExecutionsPerRun',
    'MaxExecutionsPerRun',
    'StartingPayloadValidation',
    'StartingPayloadValidationMode',
    'DefaultPromptEffortLevel',
    'ChatHandlingOption',
    'MaxSubAgentConsultRounds',
    'Isolation',
    'DefaultArtifactTypeID',
    'InvocationMode',
] satisfies (keyof AgentSpec)[];
const stepFields = [
    'Name',
    'Description',
    'StepType',
    'StepTypeID',
    'Status',
    'StartingStep',
    'ActionID',
    'SubAgentID',
    'PromptID',
    'OwnedPromptID',
    'PromptText',
    'PromptName',
    'PromptDescription',
    'ActionOutputMapping',
    'ActionInputMapping',
    'LoopBodyType',
    'Configuration',
    'TimeoutSeconds',
    'RetryCount',
    'OnErrorBehavior',
    'PositionX',
    'PositionY',
    'Width',
    'Height',
] satisfies (keyof AgentStep)[];
const actionFields = [
    'ActionID',
    'Status',
    'MaxExecutionsPerRun',
    'ResultExpirationTurns',
    'ResultExpirationMode',
    'CompactMode',
    'CompactLength',
    'CompactPromptID',
] satisfies (keyof AgentActionSpec)[];
const pathFields = [
    'OriginStepID',
    'DestinationStepID',
    'Condition',
    'Description',
    'Priority',
    'PathPoints',
] satisfies (keyof AgentStepPath)[];
const stepKinds: Record<AgentStep['StepType'], boolean> = {
    Action: true,
    Custom: false,
    Decision: true,
    External: true,
    ForEach: true,
    Human: true,
    Prompt: true,
    'Sub-Agent': true,
    Wait: true,
    While: true,
};
const status: Record<NonNullable<AgentStep['Status'] | AgentSpec['Status']>, boolean> = {
    Active: true,
    Disabled: true,
    Pending: true,
};
const triggerFields = {
    Schedule: ['Type', 'Cron', 'Timezone'],
    EntityEvent: ['Type', 'EntityName', 'InvocationType', 'Filter', 'ScopeEntityName', 'ScopeRecordID'],
    OnDemand: ['Type'],
};

function requireFields(row: object, fields: readonly string[], label: string): void {
    const invalid = Object.keys(row).filter((k) => !fields.includes(k));
    if (invalid.length) throw new Error('Unsupported ' + label + ' fields: ' + invalid.join(', '));
}
function readObject(value: WorkflowDraftStep['Configuration']): WorkflowObject {
    const parsed: WorkflowObject = typeof value === 'string' ? JSON.parse(value) : (value ?? {});
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Expected a JSON object for mappings and configuration.');
    return parsed;
}

function validateStep(step: WorkflowDraftStep): void {
    requireFields(step, [...stepFields, 'Sequence'], 'step');
    if (!Object.hasOwn(stepKinds, step.StepType) || !stepKinds[step.StepType as AgentStep['StepType']] || step.StepTypeID) {
        throw new Error('Unsupported step type on ' + step.Name);
    }
    if (step.Status !== undefined && !Object.hasOwn(status, step.Status)) throw new Error('Invalid step status.');
    if (step.PromptID && (step.PromptText || step.OwnedPromptID)) throw new Error('A referenced prompt cannot also have inline text.');
    if (step.OwnedPromptID && !step.PromptText?.trim()) throw new Error('An owned prompt needs inline instructions.');
    const cfg = readObject(step.Configuration);
    if (Object.hasOwn(cfg, 'compensationActionId')) {
        throw new Error('Use Configuration.compensation.compensationActionId and enable CompensateCompleted.');
    }
    if (Object.hasOwn(cfg, 'workflowOwnedPrompt')) throw new Error('Prompt ownership is managed by the server.');
    if (cfg.compensation != null) {
        const rollback = cfg.compensation;
        if (typeof rollback !== 'object' || Array.isArray(rollback) || step.StepType !== 'Action') {
            throw new Error('Compensation requires an Action step with a nested configuration.');
        }
    }
    readObject(step.ActionInputMapping);
    readObject(step.ActionOutputMapping);
    if (step.StepType !== 'ForEach' && step.StepType !== 'While') return;
    if (
        cfg.steps !== undefined &&
        (!Array.isArray(cfg.steps) ||
            !cfg.steps.length ||
            step.LoopBodyType !== 'Action' ||
            cfg.steps.some((a) => !a || typeof a !== 'object' || Array.isArray(a) || typeof a.name !== 'string' || !a.name.trim()))
    ) {
        throw new Error('Every loop action must have a name.');
    }
    if (cfg.enqueue && (step.StepType !== 'ForEach' || step.LoopBodyType || cfg.steps)) throw new Error('Ambiguous loop body.');
}

export function RequirePublishableFields(d: WorkflowDraftDocument): void {
    requireFields(
        d,
        [
            'SchemaVersion',
            'Kind',
            'Revision',
            'Agent',
            'StepsByID',
            'PathsByID',
            'ActionsByID',
            'PromptsByID',
            'SubAgentsByID',
            'TriggersByID',
            'Notifications',
            'FixtureRefsByStepID',
            'Base',
            'Losses',
            'Unsupported',
            'VisualNodesByID',
            'VisualEdgesByID',
            'VisualGroupsByID',
            'VisualAnnotationsByID',
            'VisualSettings',
        ],
        'draft'
    );
    requireFields(d.Agent, agentFields, 'agent');
    if (d.Agent.TypeConfiguration) {
        const cfg = readObject(d.Agent.TypeConfiguration);
        if (Object.hasOwn(cfg, 'paths')) throw new Error('Use PathsByID for workflow path settings.');
        if (Object.hasOwn(cfg, 'diagram')) throw new Error('Use lifted visual roots for workflow diagram overlays.');
    }
    const visualErrors = ValidateWorkflowVisualRoots(d, { StrictReferences: false }).filter((issue) => issue.Severity === 'error');
    if (visualErrors.length) {
        throw new Error(visualErrors.map((issue) => issue.Message).join('\n'));
    }
    if (d.Agent.Status !== undefined && !Object.hasOwn(status, d.Agent.Status)) throw new Error('Invalid workflow status.');
    for (const step of Object.values(d.StepsByID)) validateStep(step);
    for (const p of Object.values(d.PathsByID))
        requireFields(p, [...pathFields, 'Sequence', 'DependencyType', 'ExclusiveGroup'], 'path');
    for (const a of Object.values(d.ActionsByID)) requireFields(a, actionFields, 'action');
    for (const trigger of Object.values(d.TriggersByID)) requireFields(trigger, triggerFields[trigger.Type] ?? [], 'trigger');
    if (d.Notifications) requireFields(d.Notifications, ['Condition', 'Recipients'], 'notifications');
}
