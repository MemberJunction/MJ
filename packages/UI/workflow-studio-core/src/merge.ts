import { CanonicalWorkflowJSON } from './diff.js';
import { DetectWorkflowDraftConflicts } from './operations.js';
import type { WorkflowDraftDocument, WorkflowObject, WorkflowValue } from './types.js';

/** Merge independent fields only. A publication can remap every temporary key, so an
 * edit against a different live baseline must be reconciled explicitly by its author. */
export function MergeWorkflowDrafts(base: WorkflowDraftDocument, local: WorkflowDraftDocument,
                                    remote: WorkflowDraftDocument): WorkflowDraftDocument | null {
    const equal = (a: object, b: object) => CanonicalWorkflowJSON(a) === CanonicalWorkflowJSON(b);
    if (equal(base, local) || equal(local, remote)) return remote;
    if (equal(base, remote)) return local;
    if (!equal(base.Base, remote.Base) || DetectWorkflowDraftConflicts(base, local, remote).length) return null;
    const merge = (a: WorkflowValue | undefined, b: WorkflowValue | undefined, c: WorkflowValue | undefined): WorkflowValue | undefined => {
        if (a === b || (a && b && equal([a], [b]))) return c;
        if (typeof a !== 'object' || !a || Array.isArray(a) || typeof b !== 'object' || !b || Array.isArray(b) ||
            typeof c !== 'object' || !c || Array.isArray(c)) return b;
        const result: WorkflowObject = { ...c };
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (!Object.hasOwn(b, key)) delete result[key];
            else result[key] = merge(a[key], b[key], c[key]);
        }
        return result;
    };
    const asValue = (draft: WorkflowDraftDocument): WorkflowObject => JSON.parse(JSON.stringify(draft));
    const merged: WorkflowDraftDocument = JSON.parse(JSON.stringify(merge(asValue(base), asValue(local), asValue(remote))));
    merged.Revision = Math.max(local.Revision, remote.Revision) + 1;
    return merged;
}
