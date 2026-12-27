import { WorkflowKey, IsWorkflowFixtureRef } from './operations.js';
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
    return issues;
}
