import { CloneDiagramValue } from '@memberjunction/diagram-core';
import { CanonicalWorkflowJSON, ComputeWorkflowDraftDiff } from './diff.js';
import { ReconcileLegacyWorkflowGeometry, SyncWorkflowVisualMirrorsInPlace } from './diagram/visual-geometry.js';
import { NormalizeWorkflowVisualContainers } from './diagram/visual-schema.js';
import { DetectWorkflowDraftConflicts } from './operations.js';
import { HasWorkflowDraftSchema } from './validate.js';
import type { WorkflowDraftChange, WorkflowDraftDocument, WorkflowObject, WorkflowValue } from './types.js';

const VISUAL_COLLECTION_SECTIONS: ReadonlySet<WorkflowDraftChange['Section']> = new Set([
    'VisualNodesByID',
    'VisualEdgesByID',
    'VisualGroupsByID',
    'VisualAnnotationsByID',
]);

function toWorkflowObj(value: object): WorkflowObject {
    return JSON.parse(JSON.stringify(value)) as WorkflowObject;
}

function normalizeDraftForComparison(draft: WorkflowDraftDocument): WorkflowObject {
    const cloned: WorkflowObject = toWorkflowObj(draft);
    const visuals = NormalizeWorkflowVisualContainers(draft);
    cloned.VisualNodesByID = toWorkflowObj(visuals.VisualNodesByID);
    cloned.VisualEdgesByID = toWorkflowObj(visuals.VisualEdgesByID);
    cloned.VisualGroupsByID = toWorkflowObj(visuals.VisualGroupsByID);
    cloned.VisualAnnotationsByID = toWorkflowObj(visuals.VisualAnnotationsByID);
    cloned.VisualSettings = toWorkflowObj(visuals.VisualSettings);
    return cloned;
}

/**
 * Shared single field-patch routine used by both `MergeWorkflowDrafts` and `RebaseWorkflowDraft` (§2.5.3).
 * Initializes absent visual sections, handles scalar settings, clones values, distinguishes deletion
 * (`undefined`) from explicit `null`, and supports merging disjoint newly-created visual rows.
 */
export function ApplyWorkflowDraftChange(target: WorkflowObject, change: WorkflowDraftChange): void {
    const { Section, Key, Field, After } = change;
    const scalar = Section === 'Notifications' || Section === 'Unsupported' || Section === 'Losses';
    if (scalar) {
        if (After === undefined) delete target[Section];
        else Object.defineProperty(target, Section, { value: CloneDiagramValue(After), writable: true, enumerable: true, configurable: true });
        return;
    }

    if (Section === 'VisualSettings') {
        if (target.VisualSettings === undefined || target.VisualSettings === null || typeof target.VisualSettings !== 'object' || Array.isArray(target.VisualSettings)) {
            target.VisualSettings = { SchemaVersion: 1 };
        }
        const settings = target.VisualSettings as WorkflowObject;
        if (settings.SchemaVersion === undefined) settings.SchemaVersion = 1;
        if (After === undefined) delete settings[Key];
        else Object.defineProperty(settings, Key, { value: CloneDiagramValue(After), writable: true, enumerable: true, configurable: true });
        return;
    }

    if (target[Section] === undefined || target[Section] === null || typeof target[Section] !== 'object' || Array.isArray(target[Section])) {
        target[Section] = {};
    }
    const section = target[Section] as WorkflowObject;

    if (Field) {
        if (section[Key] === undefined || section[Key] === null || typeof section[Key] !== 'object' || Array.isArray(section[Key])) {
            section[Key] = {};
        }
        const row = section[Key] as WorkflowObject;
        if (After === undefined) delete row[Field];
        else Object.defineProperty(row, Field, { value: CloneDiagramValue(After), writable: true, enumerable: true, configurable: true });
        return;
    }

    // Whole-row add/change/remove: when both sides independently added disjoint fields to the same new
    // visual row, merge top-level fields from an empty baseline without recursing into atomic tuples (§2.5.3).
    if (
        VISUAL_COLLECTION_SECTIONS.has(Section) &&
        change.Kind === 'Added' &&
        After &&
        typeof After === 'object' &&
        !Array.isArray(After) &&
        section[Key] &&
        typeof section[Key] === 'object' &&
        !Array.isArray(section[Key])
    ) {
        const existingRow = section[Key] as WorkflowObject;
        const incomingRow = CloneDiagramValue(After) as WorkflowObject;
        for (const [k, v] of Object.entries(incomingRow)) {
            Object.defineProperty(existingRow, k, { value: v, writable: true, enumerable: true, configurable: true });
        }
        return;
    }

    if (After === undefined) delete section[Key];
    else Object.defineProperty(section, Key, { value: CloneDiagramValue(After), writable: true, enumerable: true, configurable: true });
}

/**
 * Merge independent fields only. A publication can remap every temporary key, so an
 * edit against a different live baseline must be reconciled explicitly by its author (§2.5.3).
 */
export function MergeWorkflowDrafts(
    base: WorkflowDraftDocument,
    local: WorkflowDraftDocument,
    remote: WorkflowDraftDocument,
): WorkflowDraftDocument | null {
    const reconciledLocal = ReconcileLegacyWorkflowGeometry(base, local);
    const reconciledRemote = ReconcileLegacyWorkflowGeometry(base, remote);
    const equal = (a: object, b: object) => CanonicalWorkflowJSON(a) === CanonicalWorkflowJSON(b);
    const normBase = normalizeDraftForComparison(base);
    const normLocal = normalizeDraftForComparison(reconciledLocal);
    const normRemote = normalizeDraftForComparison(reconciledRemote);

    if (equal(normBase, normLocal) || equal(normLocal, normRemote)) return reconciledRemote;
    if (equal(normBase, normRemote)) return reconciledLocal;
    if (!equal(base.Base, reconciledRemote.Base) || DetectWorkflowDraftConflicts(base, reconciledLocal, reconciledRemote).length) return null;

    const target: WorkflowObject = JSON.parse(JSON.stringify(base));
    for (const change of ComputeWorkflowDraftDiff(base, reconciledRemote)) {
        ApplyWorkflowDraftChange(target, change);
    }
    for (const change of ComputeWorkflowDraftDiff(base, reconciledLocal)) {
        ApplyWorkflowDraftChange(target, change);
    }

    const merged: WorkflowDraftDocument = JSON.parse(JSON.stringify(target)) as WorkflowDraftDocument;
    SyncWorkflowVisualMirrorsInPlace(merged);
    merged.Revision = Math.max(reconciledLocal.Revision, reconciledRemote.Revision) + 1;
    if (!HasWorkflowDraftSchema(merged)) return null;
    return merged;
}
