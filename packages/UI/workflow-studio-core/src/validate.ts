import { WorkflowKey, IsWorkflowFixtureRef } from './operations.js';
import { HasWorkflowVisualSchema, ValidateWorkflowVisualRoots } from './diagram/visual-schema.js';
import type { WorkflowDraftDocument, WorkflowValidationIssue, WorkflowDraftStep, WorkflowObject } from './types.js';

function configuration(step: WorkflowDraftStep): WorkflowObject | undefined {
    try {
        const parsed: WorkflowObject | undefined =
            typeof step.Configuration === 'string' ? JSON.parse(step.Configuration) : step.Configuration;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

function hasText(value: string | undefined): boolean {
    return typeof value === 'string' && !!value.trim();
}

function isChoice(step: WorkflowDraftStep, config?: WorkflowObject): boolean {
    if (step.StepType === 'Choice' || config?.choice === true) return true;
    const questions = config?.questions;
    if (step.StepType !== 'Decision' || !questions || typeof questions !== 'object' || Array.isArray(questions)) return false;
    return Object.values(questions).some((q) => q && typeof q === 'object' && !Array.isArray(q) && q.kind === 'Choice');
}

function validKey(key: string): boolean {
    try {
        return WorkflowKey(key) === key;
    } catch {
        return false;
    }
}

function reachable(d: WorkflowDraftDocument, start: string, issues: WorkflowValidationIssue[]): Set<string> {
    const visited = new Set<string>();
    const edges = new Map<string, string[]>();
    const order = new Set<string>();
    for (const [key, p] of Object.entries(d.PathsByID)) {
        const from = p.OriginStepID;
        const to = p.DestinationStepID;
        if (!Object.hasOwn(d.StepsByID, from) || !Object.hasOwn(d.StepsByID, to)) {
            issues.push({ Key: key, Code: 'DanglingPath', Severity: 'error', Message: 'Path endpoint is missing.' });
        }
        const slot = JSON.stringify([from, p.Sequence]);
        if (order.has(slot) || !Number.isSafeInteger(p.Priority) || !Number.isSafeInteger(p.Sequence) || p.Sequence < 0) {
            issues.push({
                Key: key,
                Code: 'PathOrder',
                Severity: 'error',
                Message: 'Each outgoing path needs a distinct sequence and integer priority.',
            });
        }
        order.add(slot);
        edges.set(from, [...(edges.get(from) ?? []), to]);
    }
    const pending = [start];
    while (pending.length) {
        const key = pending.pop();
        if (!key || visited.has(key)) continue;
        visited.add(key);
        for (const next of edges.get(key) ?? []) pending.push(next);
    }
    return visited;
}

/** Incomplete documents may be edited. Errors prevent publication. */
export function ValidateWorkflowDraftStructure(d: WorkflowDraftDocument): WorkflowValidationIssue[] {
    const issues: WorkflowValidationIssue[] = [];
    const report = (Code: string, Message: string, Key?: string) => issues.push({ Code, Message, Key, Severity: 'error' });
    if (d?.Kind !== 'Flow' || d.SchemaVersion !== 1 || !Number.isSafeInteger(d.Revision) || d.Revision < 0) {
        report('Schema', 'Expected a version 1 Flow draft with a valid revision.');
        return issues;
    }
    for (const map of [
        d.Agent,
        d.Base,
        d.StepsByID,
        d.PathsByID,
        d.TriggersByID,
        d.ActionsByID,
        d.SubAgentsByID,
        d.PromptsByID,
        d.FixtureRefsByStepID,
    ]) {
        if (!map || typeof map !== 'object' || Array.isArray(map)) {
            report('Schema', 'Missing workflow fields.');
            return issues;
        }
        if (map === d.Agent || map === d.Base) continue;
        for (const [key, item] of Object.entries(map)) {
            if (!validKey(key)) report('InvalidKey', 'Use a canonical workflow key.', key);
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                report('Schema', 'Invalid draft item.', key);
                return issues;
            }
        }
    }
    if (!hasText(d.Agent.Name)) report('AgentName', 'Name the workflow.');
    for (const details of [d.Unsupported, d.Losses]) {
        if (details === undefined) continue;
        if (!Array.isArray(details) || !details.every(hasText)) report('Unsupported', 'Invalid conversion markers.');
        else for (const message of details) report('Unsupported', message);
    }
    const steps = Object.entries(d.StepsByID);
    const starts = steps.filter(([, s]) => s.StartingStep);
    if (starts.length !== 1) report(starts.length ? 'DuplicateStart' : 'MissingStart', 'Select exactly one start step.');
    const seen = reachable(d, starts[0]?.[0] ?? '', issues);
    for (const [key, step] of steps) {
        const config = configuration(step);
        if (!hasText(step.Name) || !hasText(step.StepType) || typeof step.StartingStep !== 'boolean')
            report('IncompleteStep', 'Step definition is incomplete.', key);
        if (!seen.has(key) && !config?.isFinallyStep) report('Unreachable', 'Step cannot be reached from the start.', key);
        if (step.Configuration && !config) report('Configuration', 'Invalid step configuration.', key);
        if (step.StepType === 'ForEach' || step.StepType === 'While') {
            const condition = config?.[step.StepType === 'ForEach' ? 'collectionPath' : 'condition'];
            if (typeof condition !== 'string' || !condition.trim() || !(step.LoopBodyType || config?.enqueue))
                report('EmptyLoop', 'Specify the loop bounds and body.', key);
        }
        if (isChoice(step, config)) {
            const paths = Object.values(d.PathsByID).filter((p) => p.OriginStepID === key);
            if (paths.length < 2 || !paths.some((p) => hasText(p.Condition)) || paths.filter((p) => !hasText(p.Condition)).length > 1)
                report('IncompleteChoice', 'A choice needs branches and a condition.', key);
        }
        if (step.Unsupported || step.Losses || step.Lossy) report('Unsupported', 'Resolve conversion losses before publishing.', key);
    }
    for (const [key, t] of Object.entries(d.TriggersByID)) {
        const valid =
            t.Type === 'OnDemand' ||
            (t.Type === 'Schedule' && hasText(t.Cron)) ||
            (t.Type === 'EntityEvent' &&
                hasText(t.EntityName) &&
                hasText(t.InvocationType) &&
                !!t.ScopeEntityName === !!t.ScopeRecordID);
        if (!valid) report('Trigger', 'Incomplete or unsupported trigger.', key);
    }
    if (
        d.Notifications !== null &&
        (!Array.isArray(d.Notifications?.Recipients) ||
            !d.Notifications.Recipients.every(hasText) ||
            !['Always', 'OnFailure', 'OnChange'].includes(d.Notifications.Condition))
    ) {
        report('Notifications', 'Invalid notification settings.');
    }
    for (const [key, ref] of Object.entries(d.FixtureRefsByStepID)) {
        if (!Object.hasOwn(d.StepsByID, key) || !IsWorkflowFixtureRef(ref)) report('InvalidFixture', 'Invalid sample reference.', key);
    }
    issues.push(...ValidateWorkflowVisualRoots(d, { StrictReferences: false }));
    return issues;
}

function optionalStrings(...values: (string | undefined)[]): boolean {
    return values.every(value => value === undefined || typeof value === 'string');
}

function hasStepShape(step: WorkflowDraftStep): boolean {
    return typeof step.Name === 'string' && typeof step.StepType === 'string' && typeof step.StartingStep === 'boolean' &&
        optionalStrings(step.StepTypeID ?? undefined, step.LoopBodyType ?? undefined, step.PromptID, step.OwnedPromptID, step.PromptText,
            step.ActionID, step.Status, step.SubAgentID) &&
        [step.PositionX, step.PositionY, step.Width, step.Height, step.Sequence].every(value => value === undefined || Number.isFinite(value)) &&
        [step.Configuration, step.ActionInputMapping, step.ActionOutputMapping].every(value =>
            value === undefined || typeof value === 'string' || (value !== null && typeof value === 'object' && !Array.isArray(value)));
}

function hasTriggerShape(trigger: WorkflowDraftDocument['TriggersByID'][string]): boolean {
    switch (trigger.Type) {
        case 'OnDemand': return true;
        case 'Schedule': return typeof trigger.Cron === 'string' && optionalStrings(trigger.Timezone);
        case 'EntityEvent':
            return typeof trigger.EntityName === 'string' && typeof trigger.InvocationType === 'string' &&
                optionalStrings(trigger.Filter, trigger.ScopeEntityName, trigger.ScopeRecordID);
        default: return false;
    }
}

/** Validate the persisted wire shape. Empty graphs, incomplete settings and unconnected steps are editable drafts. */
export function HasWorkflowDraftSchema(d: WorkflowDraftDocument): boolean {
    if (ValidateWorkflowDraftStructure(d).some(issue => issue.Code === 'Schema' || issue.Code === 'InvalidKey')) return false;
    if (!HasWorkflowVisualSchema(d)) return false;
    const agent = d.Agent;
    return typeof agent.Name === 'string' &&
        (agent.AgentTypePromptParams == null || typeof agent.AgentTypePromptParams === 'string' ||
            (typeof agent.AgentTypePromptParams === 'object' && !Array.isArray(agent.AgentTypePromptParams))) &&
        optionalStrings(agent.Description, agent.TypeID, agent.CategoryID, agent.BaseAgentID ?? undefined, agent.Status,
            agent.InvocationMode, agent.TypeConfiguration ?? undefined, agent.StartingPayloadValidationMode,
            d.Base.AgentID, d.Base.ArtifactVersionID, d.Base.LiveFingerprint) &&
        [d.Unsupported, d.Losses].every(list => list === undefined || (Array.isArray(list) && list.every(item => typeof item === 'string'))) &&
        Object.values(d.StepsByID).every(hasStepShape) &&
        Object.values(d.PathsByID).every(path => typeof path.OriginStepID === 'string' && typeof path.DestinationStepID === 'string' &&
            Number.isSafeInteger(path.Priority) && Number.isSafeInteger(path.Sequence) &&
            optionalStrings(path.Description, path.Condition, path.PathPoints, path.DependencyType, path.ExclusiveGroup ?? undefined)) &&
        Object.values(d.TriggersByID).every(hasTriggerShape) &&
        Object.values(d.ActionsByID).every(action => typeof action.ActionID === 'string') &&
        Object.values(d.PromptsByID).every(prompt => typeof prompt.PromptID === 'string') &&
        Object.values(d.SubAgentsByID).every(item => (item.Type === 'child' || item.Type === 'related') &&
            !!item.SubAgent && typeof item.SubAgent === 'object' && !Array.isArray(item.SubAgent)) &&
        Object.values(d.FixtureRefsByStepID).every(IsWorkflowFixtureRef) &&
        (d.Notifications === null || (Array.isArray(d.Notifications?.Recipients) &&
            d.Notifications.Recipients.every(recipient => typeof recipient === 'string') &&
            ['Always', 'OnFailure', 'OnChange'].includes(d.Notifications.Condition)));
}
