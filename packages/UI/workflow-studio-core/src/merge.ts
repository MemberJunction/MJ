import { CloneDiagramValue } from '@memberjunction/diagram-core';
import { CanonicalWorkflowJSON, ComputeWorkflowDraftDiff } from './diff.js';
import { ReconcileLegacyWorkflowGeometry, SyncWorkflowVisualMirrorsInPlace } from './diagram/visual-geometry.js';
import { ResolveWorkflowVisualKey } from './diagram/visual-identity.js';
import { NormalizeWorkflowVisualContainers, WithNormalizedWorkflowVisualRoots } from './diagram/visual-schema.js';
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

function hasNonEmptyWaypoints(value: WorkflowValue | undefined): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const waypoints = (value as WorkflowObject).Waypoints;
    return Array.isArray(waypoints) && waypoints.length > 0;
}

function hasObjectProperty(value: WorkflowValue | undefined, property: string): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return (value as WorkflowObject)[property] !== undefined;
}

function clearPathPointsMirror(target: WorkflowObject, pathKey: string): void {
    const pathsSection = target.PathsByID;
    if (!pathsSection || typeof pathsSection !== 'object' || Array.isArray(pathsSection)) return;
    const pathsMap = pathsSection as Record<string, WorkflowValue>;
    const resolvedKey = ResolveWorkflowVisualKey(pathsMap, pathKey);
    if (!resolvedKey) return;
    const pathRow = pathsMap[resolvedKey];
    if (pathRow && typeof pathRow === 'object' && !Array.isArray(pathRow)) {
        delete (pathRow as WorkflowObject).PathPoints;
    }
}

function clearStepGeometryMirrors(
    target: WorkflowObject,
    stepKey: string,
    fields: readonly ('PositionX' | 'PositionY' | 'Width' | 'Height')[],
): void {
    const stepsSection = target.StepsByID;
    if (!stepsSection || typeof stepsSection !== 'object' || Array.isArray(stepsSection)) return;
    const stepsMap = stepsSection as Record<string, WorkflowValue>;
    const resolvedKey = ResolveWorkflowVisualKey(stepsMap, stepKey);
    if (!resolvedKey) return;
    const stepRow = stepsMap[resolvedKey];
    if (stepRow && typeof stepRow === 'object' && !Array.isArray(stepRow)) {
        for (const field of fields) delete (stepRow as WorkflowObject)[field];
    }
}

/**
 * When a merged visual change clears or removes `Waypoints` (or node `Position`/`Size`),
 * also clear the corresponding suppressed legacy mirror columns so stale coordinates or
 * waypoints cannot re-emerge on projection after merge/rebase (§2.5.2, §2.5.3).
 */
function syncClearedVisualMirrors(target: WorkflowObject, change: WorkflowDraftChange): void {
    const { Section, Key, Field, Before, After } = change;
    if (Section === 'VisualEdgesByID') {
        const clearedField =
            Field === 'Waypoints' && (After === undefined || (Array.isArray(After) && After.length === 0));
        const clearedRow = !Field && hasNonEmptyWaypoints(Before) && !hasNonEmptyWaypoints(After);
        if (clearedField || clearedRow) {
            clearPathPointsMirror(target, Key);
        }
        return;
    }
    if (Section === 'VisualNodesByID') {
        const clearedPosition =
            (Field === 'Position' && After === undefined) ||
            (!Field && hasObjectProperty(Before, 'Position') && !hasObjectProperty(After, 'Position'));
        if (clearedPosition) {
            clearStepGeometryMirrors(target, Key, ['PositionX', 'PositionY']);
        }
        const clearedSize =
            (Field === 'Size' && After === undefined) ||
            (!Field && hasObjectProperty(Before, 'Size') && !hasObjectProperty(After, 'Size'));
        if (clearedSize) {
            clearStepGeometryMirrors(target, Key, ['Width', 'Height']);
        }
    }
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
        syncClearedVisualMirrors(target, change);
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
    syncClearedVisualMirrors(target, change);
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

function restorePreOverlayLegacyMirrors(
    base: WorkflowDraftDocument,
    target: WorkflowDraftDocument,
    merged: WorkflowDraftDocument,
): void {
    for (const [stepKey, step] of Object.entries(merged.StepsByID)) {
        const targetStep = target.StepsByID[stepKey];
        if (!targetStep) continue;
        if (
            base.VisualNodesByID?.[stepKey]?.Position !== undefined &&
            target.VisualNodesByID?.[stepKey]?.Position === undefined &&
            merged.VisualNodesByID?.[stepKey]?.Position === undefined
        ) {
            if (targetStep.PositionX !== undefined) step.PositionX = targetStep.PositionX;
            if (targetStep.PositionY !== undefined) step.PositionY = targetStep.PositionY;
        }
        if (
            base.VisualNodesByID?.[stepKey]?.Size !== undefined &&
            target.VisualNodesByID?.[stepKey]?.Size === undefined &&
            merged.VisualNodesByID?.[stepKey]?.Size === undefined
        ) {
            if (targetStep.Width !== undefined) step.Width = targetStep.Width;
            if (targetStep.Height !== undefined) step.Height = targetStep.Height;
        }
    }
    for (const [pathKey, path] of Object.entries(merged.PathsByID)) {
        const targetPath = target.PathsByID[pathKey];
        if (!targetPath) continue;
        if (
            Boolean(base.VisualEdgesByID?.[pathKey]?.Waypoints?.length) &&
            !target.VisualEdgesByID?.[pathKey]?.Waypoints?.length &&
            !merged.VisualEdgesByID?.[pathKey]?.Waypoints?.length &&
            targetPath.PathPoints !== undefined
        ) {
            path.PathPoints = targetPath.PathPoints;
        }
    }
}

/**
 * Applies a selective local undo or redo transition (`fromState -> toState`) onto `current`
 * via three-way merge so concurrent collaborator or Agent Manager additions are preserved
 * and remote deletions/conflicts are never silently overwritten (§2.4.2).
 * Always returns explicit normalized visual roots so undoing the first visual edit reaches
 * the collaboration room cleanly (§2.4.3).
 */
export function ApplyWorkflowDraftHistoryTransition(
    current: WorkflowDraftDocument,
    fromState: WorkflowDraftDocument,
    toState: WorkflowDraftDocument,
): WorkflowDraftDocument | null {
    const base = WithNormalizedWorkflowVisualRoots(CloneDiagramValue(fromState));
    const target = WithNormalizedWorkflowVisualRoots(CloneDiagramValue(toState));
    const live = WithNormalizedWorkflowVisualRoots(CloneDiagramValue(current));

    if (ComputeWorkflowDraftDiff(base, target).length === 0) return null;
    if (CanonicalWorkflowJSON(base.Base) !== CanonicalWorkflowJSON(live.Base)) return null;

    if (ComputeWorkflowDraftDiff(base, live).length === 0) {
        const restored = WithNormalizedWorkflowVisualRoots(CloneDiagramValue(toState));
        restored.Revision = live.Revision + 1;
        return restored;
    }

    const merged = MergeWorkflowDrafts(base, target, live);
    if (!merged) return null;
    restorePreOverlayLegacyMirrors(base, target, merged);
    const normalized = WithNormalizedWorkflowVisualRoots(merged);
    normalized.Revision = Math.max(normalized.Revision, live.Revision + 1);
    return normalized;
}
