import { CanonicalWorkflowJSON, ComputeWorkflowDraftDiff } from './diff.js';
import type {
    WorkflowDraftDocument,
    WorkflowDraftOperation,
    WorkflowDraftPath,
    WorkflowDraftChange,
    WorkflowDraftConflict,
} from './types.js';

export function WorkflowKey(value: string): string {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_:-]*$/.test(value) || Object.hasOwn(Object.prototype, value)) {
        throw new Error('Invalid workflow key');
    }
    return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : value;
}

function requireItem<T>(items: Record<string, T>, key: string): T {
    const item = items[key];
    if (!Object.hasOwn(items, key) || !item) throw new Error('Missing item ' + key);
    return item;
}

function ensureFields(fields: object, forbidden: string[]): void {
    if (
        !fields ||
        Array.isArray(fields) ||
        typeof fields !== 'object' ||
        Object.keys(fields).some((k) => forbidden.includes(k) || Object.hasOwn(Object.prototype, k))
    ) {
        throw new Error('Invalid or protected workflow field');
    }
}

function changePath(d: WorkflowDraftDocument, op: Extract<WorkflowDraftOperation, { PathID: string }>): void {
    const key = WorkflowKey(op.PathID);
    const items = d.PathsByID;
    if (op.Type !== 'connect_steps') requireItem(items, key);
    else if (items[key]) throw new Error('Duplicate path');
    if (op.Type === 'remove_path') {
        delete items[key];
        return;
    }
    const fields = op.Type === 'connect_steps' ? op.Path : op.Changes;
    ensureFields(fields, ['ID']);
    const path = { ...items[key], ...fields } as WorkflowDraftPath;
    path.OriginStepID = WorkflowKey(path.OriginStepID);
    path.DestinationStepID = WorkflowKey(path.DestinationStepID);
    requireItem(d.StepsByID, path.OriginStepID);
    requireItem(d.StepsByID, path.DestinationStepID);
    const siblings = Object.entries(items).filter(([id, p]) => id !== key && p.OriginStepID === path.OriginStepID);
    path.Sequence ??= siblings.reduce((n, [, p]) => Math.max(n, p.Sequence + 1), 0);
    if (!Number.isSafeInteger(path.Sequence) || path.Sequence < 0 || !Number.isSafeInteger(path.Priority))
        throw new Error('Invalid path order');
    // Insertion is explicit. Leave gaps on deletion to avoid unrelated reorder conflicts.
    if (siblings.some(([, p]) => p.Sequence === path.Sequence)) {
        for (const [, p] of siblings) if (p.Sequence >= path.Sequence) p.Sequence++;
    }
    items[key] = path;
}

function changeStep(d: WorkflowDraftDocument, op: Extract<WorkflowDraftOperation, { StepID: string }>): void {
    const key = WorkflowKey(op.StepID);
    if (op.Type === 'add_step') {
        if (d.StepsByID[key]) throw new Error('Duplicate step');
        ensureFields(op.Step, ['ID', 'Paths']);
        d.StepsByID[key] = op.Step;
        return;
    }
    const step = requireItem(d.StepsByID, key);
    switch (op.Type) {
        case 'update_step':
            ensureFields(op.Changes, ['ID', 'Paths']);
            Object.assign(step, op.Changes);
            break;
        case 'set_mapping':
            if (!['ActionInputMapping', 'ActionOutputMapping'].includes(op.Field)) throw new Error('Invalid mapping field');
            if (op.Mapping === null) delete step[op.Field];
            else step[op.Field] = op.Mapping;
            break;
        case 'set_fixture':
            if (op.Fixture === null) delete d.FixtureRefsByStepID[key];
            else if (IsWorkflowFixtureRef(op.Fixture)) d.FixtureRefsByStepID[key] = op.Fixture;
            else throw new Error('Expected sanitized fixture reference');
            break;
        case 'remove_step':
            delete d.StepsByID[key];
            delete d.FixtureRefsByStepID[key];
            for (const [id, p] of Object.entries(d.PathsByID)) {
                if (p.OriginStepID === key || p.DestinationStepID === key) delete d.PathsByID[id];
            }
    }
}

export function IsWorkflowFixtureRef(value: WorkflowDraftDocument['FixtureRefsByStepID'][string]): boolean {
    return (
        value?.SchemaVersion === 1 &&
        typeof value.FixtureID === 'string' &&
        !!value.FixtureID.trim() &&
        ['Redacted', 'Synthetic'].includes(value.Provenance) &&
        Object.keys(value).length === 3
    );
}

export function ApplyWorkflowDraftOperation(draft: WorkflowDraftDocument, operation: WorkflowDraftOperation): WorkflowDraftDocument {
    if (operation.ExpectedRevision !== draft.Revision) throw new Error('Stale workflow revision, reload before editing');
    const [d, op]: [WorkflowDraftDocument, WorkflowDraftOperation] = JSON.parse(JSON.stringify([draft, operation]));
    switch (op.Type) {
        case 'add_step':
        case 'update_step':
        case 'remove_step':
        case 'set_mapping':
        case 'set_fixture':
            changeStep(d, op);
            break;
        case 'connect_steps':
        case 'update_path':
        case 'remove_path':
            changePath(d, op);
            break;
        case 'set_trigger':
            d.TriggersByID[WorkflowKey(op.TriggerID)] = op.Trigger;
            break;
        case 'remove_trigger':
            requireItem(d.TriggersByID, WorkflowKey(op.TriggerID));
            delete d.TriggersByID[WorkflowKey(op.TriggerID)];
            break;
        case 'set_agent_fields':
            ensureFields(op.Changes, ['ID', 'OwnerUserID', 'Steps', 'Paths', 'Actions', 'Prompts', 'SubAgents']);
            Object.assign(d.Agent, op.Changes);
            break;
        default:
            throw new Error('Unsupported workflow operation');
    }
    d.Revision++;
    return d;
}

export function ApplyWorkflowDraftOperations(
    draft: WorkflowDraftDocument,
    operations: readonly WorkflowDraftOperation[]
): WorkflowDraftDocument {
    return operations.reduce(ApplyWorkflowDraftOperation, draft);
}

function invalidates(a: WorkflowDraftChange, b: WorkflowDraftChange): boolean {
    if (a.Section !== 'StepsByID' || a.Field || a.Kind !== 'Removed' || b.Kind === 'Removed') return false;
    if (b.Section === 'FixtureRefsByStepID') return b.Key === a.Key;
    if (b.Section !== 'PathsByID') return false;
    const path = b.After;
    return (
        path === a.Key ||
        (!!path &&
            typeof path === 'object' &&
            !Array.isArray(path) &&
            (path.OriginStepID === a.Key || path.DestinationStepID === a.Key))
    );
}

/** Three-way conflict detection. Identical edits and independent fields commute. */
export function DetectWorkflowDraftConflicts(
    base: WorkflowDraftDocument,
    local: WorkflowDraftDocument,
    remote: WorkflowDraftDocument
): WorkflowDraftConflict[] {
    const conflicts: WorkflowDraftConflict[] = [];
    const other = ComputeWorkflowDraftDiff(base, remote);
    for (const a of ComputeWorkflowDraftDiff(base, local)) {
        for (const b of other) {
            const overlaps = a.Section === b.Section && a.Key === b.Key && (!a.Field || !b.Field || a.Field === b.Field);
            const left = local.PathsByID[a.Key];
            const right = remote.PathsByID[b.Key];
            const orderConflict =
                a.Section === 'PathsByID' &&
                b.Section === 'PathsByID' &&
                a.Key !== b.Key &&
                left &&
                right &&
                left.OriginStepID === right.OriginStepID &&
                left.Sequence === right.Sequence;
            if (
                orderConflict ||
                (overlaps && CanonicalWorkflowJSON(a) !== CanonicalWorkflowJSON(b)) ||
                invalidates(a, b) ||
                invalidates(b, a)
            ) {
                conflicts.push({ Local: a, Remote: b });
            }
        }
    }
    return conflicts;
}
