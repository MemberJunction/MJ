import { NormalizeWorkflowVisualContainers } from './diagram/visual-schema.js';
import type { WorkflowDiffSection, WorkflowDraftDocument, WorkflowDraftDiff, WorkflowValue, WorkflowObject } from './types.js';

/** Object key order is immaterial. Array order (including prompt fragments) is significant. */
export function CanonicalWorkflowJSON(value: object | WorkflowValue): string {
    return JSON.stringify(value, (_key, item: WorkflowValue) =>
        item && typeof item === 'object' && !Array.isArray(item)
            ? Object.fromEntries(
                  Object.keys(item)
                      .sort()
                      .map((k) => [k, item[k]]),
              )
            : item,
    );
}

function compare(
    diff: WorkflowDraftDiff,
    section: WorkflowDiffSection,
    key: string,
    before?: WorkflowValue,
    after?: WorkflowValue,
    field?: string,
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

const STEP_MIRROR_FIELDS = new Set(['PositionX', 'PositionY', 'Width', 'Height']);

function hasVisualStepGeometryChange(
    beforeVisual: WorkflowObject | undefined,
    afterVisual: WorkflowObject | undefined,
    field: string,
): boolean {
    if (!beforeVisual && !afterVisual) return false;
    const coversPos = (field === 'PositionX' || field === 'PositionY') && (beforeVisual?.Position !== undefined || afterVisual?.Position !== undefined);
    const coversSize = (field === 'Width' || field === 'Height') && (beforeVisual?.Size !== undefined || afterVisual?.Size !== undefined);
    return coversPos || coversSize;
}

function hasVisualEdgeGeometryChange(
    beforeVisual: WorkflowObject | undefined,
    afterVisual: WorkflowObject | undefined,
    field: string,
): boolean {
    if (field !== 'PathPoints') return false;
    return beforeVisual?.Waypoints !== undefined || afterVisual?.Waypoints !== undefined;
}

function toWorkflowRecordMap(source: object): Record<string, WorkflowObject> {
    return JSON.parse(JSON.stringify(source)) as Record<string, WorkflowObject>;
}

function toWorkflowObj(source: object): WorkflowObject {
    return JSON.parse(JSON.stringify(source)) as WorkflowObject;
}

/** Diff all authored fields including configuration, layout, relationships, samples, and visual overlays (§2.5.3). */
export function ComputeWorkflowDraftDiff(before: WorkflowDraftDocument, after: WorkflowDraftDocument): WorkflowDraftDiff {
    const diff: WorkflowDraftDiff = [];
    const beforeVisuals = NormalizeWorkflowVisualContainers(before);
    const afterVisuals = NormalizeWorkflowVisualContainers(after);
    const beforeVisualNodes = toWorkflowRecordMap(beforeVisuals.VisualNodesByID);
    const afterVisualNodes = toWorkflowRecordMap(afterVisuals.VisualNodesByID);
    const beforeVisualEdges = toWorkflowRecordMap(beforeVisuals.VisualEdgesByID);
    const afterVisualEdges = toWorkflowRecordMap(afterVisuals.VisualEdgesByID);

    for (const key of keys(before.Agent, after.Agent)) compare(diff, 'Agent', key, before.Agent[key], after.Agent[key]);

    const coreSections = [
        'StepsByID',
        'PathsByID',
        'ActionsByID',
        'PromptsByID',
        'SubAgentsByID',
        'TriggersByID',
        'FixtureRefsByStepID',
    ] as const;

    for (const section of coreSections) {
        for (const key of keys(before[section], after[section])) {
            const left = before[section][key] as WorkflowObject | undefined;
            const right = after[section][key] as WorkflowObject | undefined;
            if (!left || !right) {
                compare(diff, section, key, left, right);
            } else {
                for (const field of keys(left, right)) {
                    // Exclude duplicate legacy mirror diffs when covered by visual overlay rows (§2.5.2, §2.5.3).
                    if (
                        section === 'StepsByID' &&
                        STEP_MIRROR_FIELDS.has(field) &&
                        hasVisualStepGeometryChange(beforeVisualNodes[key], afterVisualNodes[key], field)
                    ) {
                        continue;
                    }
                    if (
                        section === 'PathsByID' &&
                        hasVisualEdgeGeometryChange(beforeVisualEdges[key], afterVisualEdges[key], field)
                    ) {
                        continue;
                    }
                    compare(diff, section, key, left[field], right[field], field);
                }
            }
        }
    }

    const visualSections = [
        'VisualNodesByID',
        'VisualEdgesByID',
        'VisualGroupsByID',
        'VisualAnnotationsByID',
    ] as const;

    for (const section of visualSections) {
        const beforeMap = toWorkflowRecordMap(beforeVisuals[section]);
        const afterMap = toWorkflowRecordMap(afterVisuals[section]);
        for (const key of keys(beforeMap, afterMap)) {
            const left = beforeMap[key];
            const right = afterMap[key];
            if (!left || !right) compare(diff, section, key, left, right);
            else for (const field of keys(left, right)) compare(diff, section, key, left[field], right[field], field);
        }
    }

    // Diff VisualSettings by key (Direction, Theme) like Agent, ignoring SchemaVersion constant.
    const beforeSettings = toWorkflowObj(beforeVisuals.VisualSettings);
    const afterSettings = toWorkflowObj(afterVisuals.VisualSettings);
    for (const key of keys(beforeSettings, afterSettings)) {
        if (key === 'SchemaVersion') continue;
        compare(diff, 'VisualSettings', key, beforeSettings[key], afterSettings[key]);
    }

    compare(
        diff,
        'Notifications',
        'Notifications',
        before.Notifications && { ...before.Notifications },
        after.Notifications && { ...after.Notifications },
    );
    for (const section of ['Unsupported', 'Losses'] as const) compare(diff, section, section, before[section], after[section]);
    return diff;
}
