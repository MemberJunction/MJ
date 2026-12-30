import { CloneDiagramValue } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument } from '../types.js';
import {
    WORKFLOW_LOGICAL_LAYER_ID,
    WORKFLOW_LOGICAL_PAGE_ID,
    type WorkflowDiagramOverlay,
    type WorkflowVisualAnnotationAnchor,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualEdgeRow,
    type WorkflowVisualGroupRow,
    type WorkflowVisualNodeRow,
} from './visual-types.js';

const UUID_RE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const WORKFLOW_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_:-]*$/;
const LOWERCASE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const RESERVED_VISUAL_IDS: ReadonlySet<string> = new Set([
    WORKFLOW_LOGICAL_PAGE_ID,
    WORKFLOW_LOGICAL_LAYER_ID,
    '__proto__',
    'constructor',
    'prototype',
]);

/**
 * Normalizes a workflow identifier: UUIDs become lowercase, opaque existing keys retain
 * their authored casing, and unsafe/prototype keys throw (§2.5.1).
 */
export function NormalizeWorkflowVisualKey(value: string): string {
    if (typeof value !== 'string' || !WORKFLOW_KEY_RE.test(value) || Object.hasOwn(Object.prototype, value)) {
        throw new Error(`Invalid workflow key: ${String(value)}`);
    }
    return UUID_RE.test(value) ? value.toLowerCase() : value;
}

/** Returns true when `value` is a valid lowercase slug for new temporary, group, or annotation IDs (§2.5.1). */
export function IsValidWorkflowSlug(value: string): boolean {
    if (typeof value !== 'string' || !LOWERCASE_SLUG_RE.test(value)) return false;
    if (RESERVED_VISUAL_IDS.has(value) || Object.hasOwn(Object.prototype, value)) return false;
    return true;
}

/** Asserts that `value` is a valid lowercase slug for a group or annotation ID. */
export function AssertWorkflowSlug(value: string, label: string): string {
    if (!IsValidWorkflowSlug(value)) {
        throw new Error(`${label} "${String(value)}" must be a non-reserved lowercase slug (a-z, 0-9, -, _).`);
    }
    return value;
}

/**
 * Resolves a key against a map using canonical `NormalizeWorkflowVisualKey` matching.
 * Handles uppercase UUID lookups cleanly while preserving case-sensitive opaque keys.
 */
export function ResolveWorkflowVisualKey<T>(map: Readonly<Record<string, T>> | undefined, key: string): string | undefined {
    if (!map) return undefined;
    const normalized = NormalizeWorkflowVisualKey(key);
    if (Object.hasOwn(map, normalized)) return normalized;
    if (Object.hasOwn(map, key)) return key;
    if (UUID_RE.test(key)) {
        for (const existing of Object.keys(map)) {
            if (UUID_RE.test(existing) && existing.toLowerCase() === normalized) {
                return existing;
            }
        }
    }
    return undefined;
}

/**
 * Builds a normalized old-key → new-key lookup table and rejects any many-to-one collision (§2.5.3).
 * Uppercase UUID keys and targets are canonicalized to lowercase.
 */
function buildValidatedRemapTable(
    rawMap: Readonly<Record<string, string>> | ReadonlyMap<string, string> | undefined,
    label: string,
): Map<string, string> {
    const normalized = new Map<string, string>();
    if (!rawMap) return normalized;
    const entries: Iterable<[string, string]> = rawMap instanceof Map ? rawMap.entries() : Object.entries(rawMap);
    const targetsByCanonical = new Map<string, string>();

    for (const [rawFrom, rawTo] of entries) {
        const from = NormalizeWorkflowVisualKey(rawFrom);
        const to = NormalizeWorkflowVisualKey(rawTo);
        const existingTo = normalized.get(from);
        if (existingTo !== undefined && existingTo !== to) {
            throw new Error(`Ambiguous ${label} remap for "${from}": "${existingTo}" vs "${to}".`);
        }
        normalized.set(from, to);
        const previousSource = targetsByCanonical.get(to);
        if (previousSource !== undefined && previousSource !== from) {
            throw new Error(`Many-to-one ${label} remap collision onto "${to}" from "${previousSource}" and "${from}".`);
        }
        targetsByCanonical.set(to, from);
    }
    return normalized;
}

function remapKeyMap<T>(
    source: Readonly<Record<string, T>> | undefined,
    remap: ReadonlyMap<string, string>,
    label: string,
): { Map: Record<string, T>; Changed: boolean } {
    const out: Record<string, T> = {};
    let changed = false;
    if (!source) return { Map: out, Changed: false };

    for (const [rawKey, value] of Object.entries(source)) {
        const canonicalKey = NormalizeWorkflowVisualKey(rawKey);
        const nextKey = remap.get(canonicalKey) ?? canonicalKey;
        if (Object.hasOwn(out, nextKey)) {
            throw new Error(`Identifier remap collision in ${label} for target key "${nextKey}".`);
        }
        if (nextKey !== rawKey) changed = true;
        out[nextKey] = CloneDiagramValue(value);
    }
    return { Map: out, Changed: changed };
}

function remapAnchor(
    anchor: WorkflowVisualAnnotationAnchor | undefined,
    stepRemap: ReadonlyMap<string, string>,
    pathRemap: ReadonlyMap<string, string>,
): { Anchor: WorkflowVisualAnnotationAnchor | undefined; Changed: boolean } {
    if (!anchor) return { Anchor: undefined, Changed: false };
    if (anchor.Kind === 'canvas') {
        return { Anchor: { Kind: 'canvas', Point: { X: anchor.Point.X, Y: anchor.Point.Y } }, Changed: false };
    }
    if (anchor.Kind === 'step') {
        const canonical = NormalizeWorkflowVisualKey(anchor.ElementID);
        const mapped = stepRemap.get(canonical) ?? canonical;
        return {
            Anchor: { Kind: 'step', ElementID: mapped },
            Changed: mapped !== anchor.ElementID,
        };
    }
    if (anchor.Kind === 'path') {
        const canonical = NormalizeWorkflowVisualKey(anchor.ElementID);
        const mapped = pathRemap.get(canonical) ?? canonical;
        return {
            Anchor: { Kind: 'path', ElementID: mapped },
            Changed: mapped !== anchor.ElementID,
        };
    }
    return { Anchor: { Kind: anchor.Kind, ElementID: anchor.ElementID }, Changed: false };
}

function remapAnnotations(
    source: Readonly<Record<string, WorkflowVisualAnnotationRow>> | undefined,
    stepRemap: ReadonlyMap<string, string>,
    pathRemap: ReadonlyMap<string, string>,
): { Map: Record<string, WorkflowVisualAnnotationRow>; Changed: boolean } {
    const out: Record<string, WorkflowVisualAnnotationRow> = {};
    let changed = false;
    if (!source) return { Map: out, Changed: false };

    for (const [id, row] of Object.entries(source)) {
        const cloned: WorkflowVisualAnnotationRow = CloneDiagramValue(row);
        const remapped = remapAnchor(cloned.Anchor, stepRemap, pathRemap);
        if (remapped.Changed) changed = true;
        if (remapped.Anchor) cloned.Anchor = remapped.Anchor;
        else delete cloned.Anchor;
        // Group and annotation IDs remain stable; free text is never rewritten (§2.5.3).
        out[id] = cloned;
    }
    return { Map: out, Changed: changed };
}

/** Input maps accepted by `RemapWorkflowDiagramIdentifiers` (§2.5.3). */
export interface WorkflowIdentifierRemapMaps {
    StepIDMap?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
    PathIDMap?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
}

/** Result of remapping a persisted `WorkflowDiagramOverlay`. */
export interface RemappedWorkflowOverlayResult {
    Overlay: WorkflowDiagramOverlay;
    Changed: boolean;
}

/** Result of remapping a `WorkflowDraftDocument`'s visual roots. */
export interface RemappedWorkflowDraftResult {
    Draft: WorkflowDraftDocument;
    Changed: boolean;
}

/**
 * Remaps step and path identifiers across a persisted `WorkflowDiagramOverlay` (`AIAgent.TypeConfiguration.diagram`).
 * Handles zero-path remaps, uppercase UUID keys, anchor targets, and rejects many-to-one collisions (§2.5.3, §2.5.4).
 */
export function RemapWorkflowOverlayIdentifiers(
    overlay: WorkflowDiagramOverlay,
    maps: WorkflowIdentifierRemapMaps,
): RemappedWorkflowOverlayResult {
    const stepRemap = buildValidatedRemapTable(maps.StepIDMap, 'step');
    const pathRemap = buildValidatedRemapTable(maps.PathIDMap, 'path');

    const nodes = remapKeyMap<WorkflowVisualNodeRow>(overlay.NodesByStepID, stepRemap, 'NodesByStepID');
    const edges = remapKeyMap<WorkflowVisualEdgeRow>(overlay.EdgesByPathID, pathRemap, 'EdgesByPathID');
    const annotations = remapAnnotations(overlay.AnnotationsByID, stepRemap, pathRemap);
    const groups: Record<string, WorkflowVisualGroupRow> = CloneDiagramValue(overlay.GroupsByID ?? {});

    const next: WorkflowDiagramOverlay = {
        SchemaVersion: 1,
        ...(overlay.Direction ? { Direction: overlay.Direction } : {}),
        ...(overlay.Theme ? { Theme: CloneDiagramValue(overlay.Theme) } : {}),
        NodesByStepID: nodes.Map,
        EdgesByPathID: edges.Map,
        GroupsByID: groups,
        AnnotationsByID: annotations.Map,
    };
    return {
        Overlay: next,
        Changed: nodes.Changed || edges.Changed || annotations.Changed,
    };
}

/**
 * Remaps step and path identifiers across a `WorkflowDraftDocument`'s lifted visual roots.
 * Rejects many-to-one collisions, normalizes uppercase UUIDs, leaves group/annotation IDs stable,
 * and never rewrites free text (§2.5.3).
 */
export function RemapWorkflowDraftVisualIdentifiers(
    draft: WorkflowDraftDocument,
    maps: WorkflowIdentifierRemapMaps,
): RemappedWorkflowDraftResult {
    const stepRemap = buildValidatedRemapTable(maps.StepIDMap, 'step');
    const pathRemap = buildValidatedRemapTable(maps.PathIDMap, 'path');
    const next: WorkflowDraftDocument = CloneDiagramValue(draft);
    let changed = false;

    if (next.VisualNodesByID) {
        const nodes = remapKeyMap(next.VisualNodesByID, stepRemap, 'VisualNodesByID');
        next.VisualNodesByID = nodes.Map;
        if (nodes.Changed) changed = true;
    }
    if (next.VisualEdgesByID) {
        const edges = remapKeyMap(next.VisualEdgesByID, pathRemap, 'VisualEdgesByID');
        next.VisualEdgesByID = edges.Map;
        if (edges.Changed) changed = true;
    }
    if (next.VisualAnnotationsByID) {
        const annotations = remapAnnotations(next.VisualAnnotationsByID, stepRemap, pathRemap);
        next.VisualAnnotationsByID = annotations.Map;
        if (annotations.Changed) changed = true;
    }
    return { Draft: next, Changed: changed };
}

/**
 * Unified identifier remap helper accepting either a `WorkflowDiagramOverlay` or a `WorkflowDraftDocument` (§2.5.3).
 * Used by both `AgentSpecSync` and `workflow-rebase`.
 */
export function RemapWorkflowDiagramIdentifiers(
    target: WorkflowDiagramOverlay,
    maps: WorkflowIdentifierRemapMaps,
): RemappedWorkflowOverlayResult;
export function RemapWorkflowDiagramIdentifiers(
    target: WorkflowDraftDocument,
    maps: WorkflowIdentifierRemapMaps,
): RemappedWorkflowDraftResult;
export function RemapWorkflowDiagramIdentifiers(
    target: WorkflowDiagramOverlay | WorkflowDraftDocument,
    maps: WorkflowIdentifierRemapMaps,
): RemappedWorkflowOverlayResult | RemappedWorkflowDraftResult {
    if ('Kind' in target && target.Kind === 'Flow') {
        return RemapWorkflowDraftVisualIdentifiers(target, maps);
    }
    return RemapWorkflowOverlayIdentifiers(target as WorkflowDiagramOverlay, maps);
}

/** Identifiers to prune from a Workflow draft's visual collections (§2.5.3). */
export interface WorkflowVisualPruneInput {
    RemovedStepIDs?: readonly string[];
    RemovedPathIDs?: readonly string[];
    RemovedGroupIDs?: readonly string[];
    RemovedAnnotationIDs?: readonly string[];
}

/**
 * Mutates a cloned draft candidate to remove visual rows for deleted steps/paths/groups,
 * clear removed group memberships, and detach annotations whose target was deleted while
 * preserving unrelated notes (§2.5.3).
 */
export function PruneWorkflowVisualReferences(
    draft: WorkflowDraftDocument,
    input: WorkflowVisualPruneInput,
): void {
    const removedSteps = new Set((input.RemovedStepIDs ?? []).map(NormalizeWorkflowVisualKey));
    const removedPaths = new Set((input.RemovedPathIDs ?? []).map(NormalizeWorkflowVisualKey));
    const removedGroups = new Set((input.RemovedGroupIDs ?? []).map(NormalizeWorkflowVisualKey));
    const removedAnnotations = new Set((input.RemovedAnnotationIDs ?? []).map(NormalizeWorkflowVisualKey));

    if (draft.VisualNodesByID) {
        for (const [key, row] of Object.entries(draft.VisualNodesByID)) {
            const canonical = NormalizeWorkflowVisualKey(key);
            if (removedSteps.has(canonical)) {
                delete draft.VisualNodesByID[key];
                continue;
            }
            if (row.GroupID && removedGroups.has(NormalizeWorkflowVisualKey(row.GroupID))) {
                delete row.GroupID;
            }
        }
    }

    if (draft.VisualEdgesByID) {
        for (const key of Object.keys(draft.VisualEdgesByID)) {
            const canonical = NormalizeWorkflowVisualKey(key);
            if (removedPaths.has(canonical)) {
                delete draft.VisualEdgesByID[key];
            }
        }
    }

    if (draft.VisualGroupsByID) {
        for (const [key, group] of Object.entries(draft.VisualGroupsByID)) {
            const canonical = NormalizeWorkflowVisualKey(key);
            if (removedGroups.has(canonical)) {
                delete draft.VisualGroupsByID[key];
                continue;
            }
            if (group.ParentGroupID && removedGroups.has(NormalizeWorkflowVisualKey(group.ParentGroupID))) {
                delete group.ParentGroupID;
            }
        }
    }

    if (draft.VisualAnnotationsByID) {
        for (const [key, ann] of Object.entries(draft.VisualAnnotationsByID)) {
            const canonical = NormalizeWorkflowVisualKey(key);
            if (removedAnnotations.has(canonical)) {
                delete draft.VisualAnnotationsByID[key];
                continue;
            }
            if (!ann.Anchor || ann.Anchor.Kind === 'canvas') continue;
            const targetKey = NormalizeWorkflowVisualKey(ann.Anchor.ElementID);
            const targetRemoved =
                (ann.Anchor.Kind === 'step' && removedSteps.has(targetKey)) ||
                (ann.Anchor.Kind === 'path' && removedPaths.has(targetKey)) ||
                (ann.Anchor.Kind === 'group' && removedGroups.has(targetKey)) ||
                (ann.Anchor.Kind === 'annotation' && removedAnnotations.has(targetKey));
            if (targetRemoved) {
                delete ann.Anchor;
            }
        }
    }
}
