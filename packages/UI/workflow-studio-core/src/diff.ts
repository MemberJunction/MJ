import type { WorkflowDiffSection, WorkflowDraftDocument, WorkflowDraftDiff, WorkflowValue, WorkflowObject } from './types.js';

/** Object key order is immaterial. Array order (including prompt fragments) is significant. */
export function CanonicalWorkflowJSON(value: object | WorkflowValue): string {
    return JSON.stringify(value, (_key, item: WorkflowValue) =>
        item && typeof item === 'object' && !Array.isArray(item)
            ? Object.fromEntries(
                  Object.keys(item)
                      .sort()
                      .map((k) => [k, item[k]])
              )
            : item
    );
}

function compare(
    diff: WorkflowDraftDiff,
    section: WorkflowDiffSection,
    key: string,
    before?: WorkflowValue,
    after?: WorkflowValue,
    field?: string
): void {
    if (
        /(?:ID|Id)$/.test(field ?? key) &&
        typeof before === 'string' &&
        typeof after === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(before) &&
        before.toLowerCase() === after.toLowerCase()
    )
        return;
    if (
        before === after ||
        (CanonicalWorkflowJSON([before]) === CanonicalWorkflowJSON([after]) && before !== undefined && after !== undefined)
    )
        return;
    diff.push({
        Section: section,
        Key: key,
        Field: field,
        Before: before,
        After: after,
        Kind: before === undefined ? 'Added' : after === undefined ? 'Removed' : 'Changed',
    });
}
function keys(left: object, right: object): string[] {
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
}
/** Diff all authored fields including configuration, layout, relationships and samples. */
export function ComputeWorkflowDraftDiff(before: WorkflowDraftDocument, after: WorkflowDraftDocument): WorkflowDraftDiff {
    const diff: WorkflowDraftDiff = [];
    for (const key of keys(before.Agent, after.Agent)) compare(diff, 'Agent', key, before.Agent[key], after.Agent[key]);
    const sections = [
        'StepsByID',
        'PathsByID',
        'ActionsByID',
        'PromptsByID',
        'SubAgentsByID',
        'TriggersByID',
        'FixtureRefsByStepID',
    ] as const;
    for (const section of sections) {
        for (const key of keys(before[section], after[section])) {
            const left = before[section][key] as WorkflowObject | undefined;
            const right = after[section][key] as WorkflowObject | undefined;
            if (!left || !right) compare(diff, section, key, left, right);
            else for (const field of keys(left, right)) compare(diff, section, key, left[field], right[field], field);
        }
    }
    compare(
        diff,
        'Notifications',
        'Notifications',
        before.Notifications && { ...before.Notifications },
        after.Notifications && { ...after.Notifications }
    );
    for (const section of ['Unsupported', 'Losses'] as const) compare(diff, section, section, before[section], after[section]);
    return diff;
}
