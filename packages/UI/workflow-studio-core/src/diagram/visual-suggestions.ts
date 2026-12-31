import { CanonicalDiagramKey, type DiagramBadgeTone, type DiagramEdgeRouting, type DiagramPoint, type DiagramSize, type DiagramThemeBinding } from '@memberjunction/diagram-core';

function canonicalJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalJsonValue);
    if (value && typeof value === 'object') {
        const sorted: Record<string, unknown> = {};
        for (const k of Object.keys(value as Record<string, unknown>).sort()) {
            const v = (value as Record<string, unknown>)[k];
            if (v !== undefined) sorted[k] = canonicalJsonValue(v);
        }
        return sorted;
    }
    return value;
}

function CanonicalDiagramJsonStringify(value: unknown): string {
    return JSON.stringify(canonicalJsonValue(value));
}
import type { WorkflowDraftDocument } from '../types.js';
import { ResolveWorkflowVisualKey } from './visual-identity.js';
import { ApplyWorkflowVisualOperation } from './visual-operations.js';
import { ValidateWorkflowVisualRoots } from './visual-schema.js';
import {
    WORKFLOW_VISUAL_ANNOTATION_KINDS,
    WORKFLOW_VISUAL_ANNOTATION_TONES,
    WORKFLOW_VISUAL_DIRECTIONS,
    WORKFLOW_VISUAL_EDGE_ROUTINGS,
    WORKFLOW_VISUAL_GROUP_KINDS,
    WORKFLOW_VISUAL_GROUP_ORIENTATIONS,
    WORKFLOW_VISUAL_LABEL_PLACEMENTS,
    WORKFLOW_VISUAL_NODE_SHAPES,
    WORKFLOW_VISUAL_ROOT_KEYS,
    type WorkflowVisualAnnotationAnchor,
    type WorkflowVisualAnnotationKind,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualDirection,
    type WorkflowVisualGroupKind,
    type WorkflowVisualGroupOrientation,
    type WorkflowVisualGroupRow,
    type WorkflowVisualLabelPlacement,
    type WorkflowEdgeGeometryPatch,
    type WorkflowNodeGeometryPatch,
    type WorkflowVisualNodeShape,
    type WorkflowVisualOperation,
} from './visual-types.js';

const VISUAL_ROOT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ROOT_KEYS);
const VISUAL_PATCH_ALLOWED_ROOTS: ReadonlySet<string> = new Set(['Revision', ...WORKFLOW_VISUAL_ROOT_KEYS]);
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const VALID_VISUAL_OP_TYPES: ReadonlySet<string> = new Set([
    'set_visual_geometry',
    'set_visual_edge',
    'upsert_visual_group',
    'remove_visual_group',
    'upsert_visual_annotation',
    'remove_visual_annotation',
    'set_visual_direction',
    'layout_workflow',
    'apply_workflow_theme',
]);

const EXECUTABLE_TOOL_NAMES: ReadonlySet<string> = new Set([
    'add_step', 'update_step', 'remove_step', 'connect_steps', 'update_path', 'remove_path',
    'set_trigger', 'remove_trigger', 'set_mapping', 'set_fixture', 'set_agent_fields',
]);

const SHAPE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_NODE_SHAPES);
const ROUTING_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_EDGE_ROUTINGS);
const LABEL_PLACEMENT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_LABEL_PLACEMENTS);
const GROUP_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_KINDS);
const GROUP_ORIENTATION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_ORIENTATIONS);
const ANNOTATION_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_KINDS);
const ANNOTATION_TONE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_TONES);
const DIRECTION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_DIRECTIONS);

export type WorkflowVisualPatchMap = Record<string, Record<string, unknown>>;

export interface ParsedStoredWorkflowVisualSuggestion {
    Operations?: WorkflowVisualOperation[];
    VisualPatch?: WorkflowVisualPatchMap;
    Error?: string;
}

export interface AppliedStoredWorkflowVisualSuggestion {
    Draft?: WorkflowDraftDocument;
    Operations?: WorkflowVisualOperation[];
    VisualPatch?: WorkflowVisualPatchMap;
    Error?: string;
}

function cloneJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnsafeKeyDeep(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(hasUnsafeKeyDeep);
    if (!isRecord(value)) return false;
    for (const [k, v] of Object.entries(value)) {
        if (UNSAFE_KEYS.has(k)) return true;
        if (hasUnsafeKeyDeep(v)) return true;
    }
    return false;
}

function parsePoint(raw: unknown): DiagramPoint | null {
    if (!isRecord(raw)) return null;
    if (typeof raw['X'] !== 'number' || !Number.isFinite(raw['X'])) return null;
    if (typeof raw['Y'] !== 'number' || !Number.isFinite(raw['Y'])) return null;
    return { X: raw['X'], Y: raw['Y'] };
}

function parseSize(raw: unknown): DiagramSize | null {
    if (!isRecord(raw)) return null;
    if (typeof raw['Width'] !== 'number' || !Number.isFinite(raw['Width']) || raw['Width'] <= 0) return null;
    if (typeof raw['Height'] !== 'number' || !Number.isFinite(raw['Height']) || raw['Height'] <= 0) return null;
    return { Width: raw['Width'], Height: raw['Height'] };
}

function readAnchorKindAndId(record: Record<string, unknown>): { ElementKind?: string; ElementID?: string } {
    const raw = isRecord(record['Anchor']) ? record['Anchor'] : isRecord(record['TargetAnchor']) ? record['TargetAnchor'] : null;
    if (!raw) return {};
    const kindRaw = raw['ElementKind'] ?? raw['elementKind'] ?? raw['Kind'] ?? raw['kind'];
    const idRaw = raw['ElementID'] ?? raw['ElementId'] ?? raw['elementId'] ?? raw['elementID'];
    return {
        ElementKind: typeof kindRaw === 'string' && kindRaw.trim() ? kindRaw.trim().toLowerCase() : undefined,
        ElementID: typeof idRaw === 'string' && idRaw.trim() ? idRaw.trim() : undefined,
    };
}

function parseAnnotationAnchor(raw: unknown): WorkflowVisualAnnotationAnchor | undefined {
    if (!isRecord(raw)) return undefined;
    const aKind = raw['Kind'];
    if (aKind === 'canvas') {
        const pt = parsePoint(raw['Point']);
        return pt ? { Kind: 'canvas', Point: pt } : undefined;
    }
    if (
        (aKind === 'step' || aKind === 'path' || aKind === 'group' || aKind === 'annotation') &&
        typeof raw['ElementID'] === 'string' &&
        raw['ElementID'].trim()
    ) {
        return { Kind: aKind, ElementID: raw['ElementID'].trim() };
    }
    return undefined;
}

function parseToolCommandToVisualOp(raw: Record<string, unknown>, revision: number): WorkflowVisualOperation | null {
    const rawType =
        typeof raw['Type'] === 'string'
            ? raw['Type']
            : typeof raw['type'] === 'string'
              ? raw['type']
              : typeof raw['tool'] === 'string'
                ? raw['tool']
                : '';
    if (!rawType || EXECUTABLE_TOOL_NAMES.has(rawType) || !VALID_VISUAL_OP_TYPES.has(rawType)) {
        return null;
    }

    const input: Record<string, unknown> = isRecord(raw['input']) ? raw['input'] : raw;
    const expectedRev =
        typeof input['ExpectedRevision'] === 'number' && Number.isInteger(input['ExpectedRevision'])
            ? input['ExpectedRevision']
            : typeof raw['ExpectedRevision'] === 'number' && Number.isInteger(raw['ExpectedRevision'])
              ? raw['ExpectedRevision']
              : revision;

    switch (rawType) {
        case 'set_visual_geometry': {
            const stepId = typeof input['StepID'] === 'string' ? input['StepID'].trim() : '';
            if (!stepId) return null;
            const src = isRecord(input['Geometry']) ? input['Geometry'] : input;
            const geom: WorkflowNodeGeometryPatch = {};
            const pos = parsePoint(src['Position']);
            if (pos) geom.Position = pos;
            const sz = parseSize(src['Size']);
            if (sz) geom.Size = sz;
            if (src['GroupID'] === null) geom.GroupID = null;
            else if (typeof src['GroupID'] === 'string' && src['GroupID'].trim()) geom.GroupID = src['GroupID'].trim();
            if (typeof src['Shape'] === 'string' && SHAPE_SET.has(src['Shape'])) {
                geom.Shape = src['Shape'] as WorkflowVisualNodeShape;
            }
            if (typeof src['Collapsed'] === 'boolean') geom.Collapsed = src['Collapsed'];
            if (typeof src['AccentToken'] === 'string' && src['AccentToken'].trim()) {
                geom.AccentToken = src['AccentToken'].trim();
            }
            return { ExpectedRevision: expectedRev, Type: 'set_visual_geometry', StepID: stepId, Geometry: geom };
        }
        case 'set_visual_edge': {
            const pathId = typeof input['PathID'] === 'string' ? input['PathID'].trim() : '';
            if (!pathId) return null;
            const src = isRecord(input['Geometry']) ? input['Geometry'] : input;
            const geom: WorkflowEdgeGeometryPatch = {};
            if (typeof src['Routing'] === 'string' && ROUTING_SET.has(src['Routing'])) {
                geom.Routing = src['Routing'] as DiagramEdgeRouting;
            }
            if (src['Waypoints'] === null) {
                geom.Waypoints = null;
            } else if (Array.isArray(src['Waypoints'])) {
                const pts = src['Waypoints'].map(parsePoint).filter((p): p is DiagramPoint => p !== null);
                geom.Waypoints = pts.length > 0 ? pts : null;
            }
            if (typeof src['LabelPlacement'] === 'string' && LABEL_PLACEMENT_SET.has(src['LabelPlacement'])) {
                geom.LabelPlacement = src['LabelPlacement'] as WorkflowVisualLabelPlacement;
            }
            if (src['Label'] === null) {
                geom.Label = null;
            } else if (typeof src['Label'] === 'string' && src['Label'].trim()) {
                geom.Label = src['Label'].trim();
            }
            return { ExpectedRevision: expectedRev, Type: 'set_visual_edge', PathID: pathId, Geometry: geom };
        }
        case 'upsert_visual_group': {
            const groupId = typeof input['GroupID'] === 'string' ? input['GroupID'].trim() : '';
            const grp = isRecord(input['Group']) ? input['Group'] : null;
            if (!groupId || !grp) return null;
            const kind = typeof grp['Kind'] === 'string' && GROUP_KIND_SET.has(grp['Kind'])
                ? (grp['Kind'] as WorkflowVisualGroupKind)
                : null;
            const label = typeof grp['Label'] === 'string' ? grp['Label'].trim() : '';
            const pos = parsePoint(grp['Position']);
            const sz = parseSize(grp['Size']);
            if (!kind || !label || !pos || !sz) return null;
            const groupRow: Omit<WorkflowVisualGroupRow, 'ID'> = {
                Kind: kind,
                Label: label,
                Position: pos,
                Size: sz,
                ...(grp['ParentGroupID'] === null
                    ? { ParentGroupID: null }
                    : typeof grp['ParentGroupID'] === 'string' && grp['ParentGroupID'].trim()
                      ? { ParentGroupID: grp['ParentGroupID'].trim() }
                      : {}),
                ...(typeof grp['Orientation'] === 'string' && GROUP_ORIENTATION_SET.has(grp['Orientation'])
                    ? { Orientation: grp['Orientation'] as WorkflowVisualGroupOrientation }
                    : {}),
                ...(typeof grp['AccentToken'] === 'string' && grp['AccentToken'].trim()
                    ? { AccentToken: grp['AccentToken'].trim() }
                    : {}),
                ...(typeof grp['Collapsed'] === 'boolean' ? { Collapsed: grp['Collapsed'] } : {}),
            };
            return { ExpectedRevision: expectedRev, Type: 'upsert_visual_group', GroupID: groupId, Group: groupRow };
        }
        case 'remove_visual_group': {
            const groupId = typeof input['GroupID'] === 'string' ? input['GroupID'].trim() : '';
            return groupId ? { ExpectedRevision: expectedRev, Type: 'remove_visual_group', GroupID: groupId } : null;
        }
        case 'upsert_visual_annotation': {
            const annId = typeof input['AnnotationID'] === 'string' ? input['AnnotationID'].trim() : '';
            const ann = isRecord(input['Annotation']) ? input['Annotation'] : null;
            if (!annId || !ann) return null;
            const kind = typeof ann['Kind'] === 'string' && ANNOTATION_KIND_SET.has(ann['Kind'])
                ? (ann['Kind'] as WorkflowVisualAnnotationKind)
                : null;
            const text = typeof ann['Text'] === 'string' ? ann['Text'] : '';
            const pos = parsePoint(ann['Position']);
            const sz = parseSize(ann['Size']);
            if (!kind || !pos || !sz) return null;
            const anchor = parseAnnotationAnchor(ann['Anchor']);
            const annRow: Omit<WorkflowVisualAnnotationRow, 'ID'> = {
                Kind: kind,
                Text: text,
                Position: pos,
                Size: sz,
                ...(anchor ? { Anchor: anchor } : {}),
                ...(typeof ann['Tone'] === 'string' && ANNOTATION_TONE_SET.has(ann['Tone'])
                    ? { Tone: ann['Tone'] as DiagramBadgeTone }
                    : {}),
                ...(typeof ann['AccentToken'] === 'string' && ann['AccentToken'].trim()
                    ? { AccentToken: ann['AccentToken'].trim() }
                    : {}),
            };
            return { ExpectedRevision: expectedRev, Type: 'upsert_visual_annotation', AnnotationID: annId, Annotation: annRow };
        }
        case 'remove_visual_annotation': {
            const annId = typeof input['AnnotationID'] === 'string' ? input['AnnotationID'].trim() : '';
            return annId ? { ExpectedRevision: expectedRev, Type: 'remove_visual_annotation', AnnotationID: annId } : null;
        }
        case 'set_visual_direction': {
            const dir = typeof input['Direction'] === 'string' && DIRECTION_SET.has(input['Direction'])
                ? (input['Direction'] as WorkflowVisualDirection)
                : null;
            if (!dir) return null;
            return {
                ExpectedRevision: expectedRev,
                Type: 'set_visual_direction',
                Direction: dir,
                ...(typeof input['Relayout'] === 'boolean' ? { Relayout: input['Relayout'] } : {}),
            };
        }
        case 'layout_workflow': {
            const dir = typeof input['Direction'] === 'string' && DIRECTION_SET.has(input['Direction'])
                ? (input['Direction'] as WorkflowVisualDirection)
                : undefined;
            return { ExpectedRevision: expectedRev, Type: 'layout_workflow', ...(dir ? { Direction: dir } : {}) };
        }
        case 'apply_workflow_theme': {
            if (input['Theme'] === null) {
                return { ExpectedRevision: expectedRev, Type: 'apply_workflow_theme', Theme: null };
            }
            const rawTheme = isRecord(input['Theme']) ? input['Theme'] : input;
            const appearance: DiagramThemeBinding['Appearance'] =
                rawTheme['Appearance'] === 'light' || rawTheme['Appearance'] === 'dark' || rawTheme['Appearance'] === 'system'
                    ? rawTheme['Appearance']
                    : 'system';
            const theme: DiagramThemeBinding = {
                Appearance: appearance,
                ...(typeof rawTheme['BrandKitID'] === 'string' ? { BrandKitID: rawTheme['BrandKitID'] } : {}),
                ...(typeof rawTheme['BrandKitVersionID'] === 'string' ? { BrandKitVersionID: rawTheme['BrandKitVersionID'] } : {}),
                ...(typeof rawTheme['PresetID'] === 'string' ? { PresetID: rawTheme['PresetID'] } : {}),
            };
            return { ExpectedRevision: expectedRev, Type: 'apply_workflow_theme', Theme: theme };
        }
        default:
            return null;
    }
}

function isVisualOverlayPatchObject(parsed: Record<string, unknown>): boolean {
    const keys = Object.keys(parsed);
    return keys.some((k) => VISUAL_ROOT_SET.has(k));
}

function parseOverlayPatch(parsed: Record<string, unknown>): { Patch?: WorkflowVisualPatchMap; Error?: string } {
    if (hasUnsafeKeyDeep(parsed)) {
        return { Error: 'Workflow visual patch contains forbidden prototype key.' };
    }
    const patch: WorkflowVisualPatchMap = {};
    let visualSectionCount = 0;
    for (const [key, value] of Object.entries(parsed)) {
        if (!VISUAL_PATCH_ALLOWED_ROOTS.has(key)) {
            return { Error: `Workflow visual suggestions cannot mutate non-visual root '${key}'.` };
        }
        if (key === 'Revision') continue;
        if (!isRecord(value)) {
            return { Error: `Workflow visual root '${key}' must be a JSON object.` };
        }
        patch[key] = { ...value };
        visualSectionCount++;
    }
    if (visualSectionCount === 0) {
        return { Error: 'Workflow visual patch must touch at least one visual root.' };
    }
    return { Patch: patch };
}

function convertOverlayPatchToOperations(
    patch: WorkflowVisualPatchMap,
    draft: WorkflowDraftDocument,
): { Operations?: WorkflowVisualOperation[]; Error?: string } {
    const ops: WorkflowVisualOperation[] = [];
    const rev = draft.Revision;

    if (patch['VisualGroupsByID']) {
        for (const [groupId, val] of Object.entries(patch['VisualGroupsByID'])) {
            if (val === null) {
                ops.push({ ExpectedRevision: rev, Type: 'remove_visual_group', GroupID: groupId });
            } else if (isRecord(val)) {
                if (typeof val['ID'] === 'string' && val['ID'] !== groupId) {
                    return { Error: `VisualGroupsByID[${groupId}].ID must match key '${groupId}'.` };
                }
                const op = parseToolCommandToVisualOp(
                    { Type: 'upsert_visual_group', GroupID: groupId, Group: val },
                    rev,
                );
                if (!op) return { Error: `Invalid VisualGroupsByID[${groupId}] entry.` };
                ops.push(op);
            } else {
                return { Error: `VisualGroupsByID[${groupId}] must be an object or null.` };
            }
        }
    }

    if (patch['VisualNodesByID']) {
        for (const [stepId, val] of Object.entries(patch['VisualNodesByID'])) {
            if (val === null) {
                ops.push({ ExpectedRevision: rev, Type: 'set_visual_geometry', StepID: stepId, Geometry: { GroupID: null } });
            } else if (isRecord(val)) {
                const op = parseToolCommandToVisualOp(
                    { Type: 'set_visual_geometry', StepID: stepId, Geometry: val },
                    rev,
                );
                if (!op) return { Error: `Invalid VisualNodesByID[${stepId}] entry.` };
                ops.push(op);
            } else {
                return { Error: `VisualNodesByID[${stepId}] must be an object or null.` };
            }
        }
    }

    if (patch['VisualEdgesByID']) {
        for (const [pathId, val] of Object.entries(patch['VisualEdgesByID'])) {
            if (val === null) {
                ops.push({ ExpectedRevision: rev, Type: 'set_visual_edge', PathID: pathId, Geometry: { Waypoints: null } });
            } else if (isRecord(val)) {
                const op = parseToolCommandToVisualOp(
                    { Type: 'set_visual_edge', PathID: pathId, Geometry: val },
                    rev,
                );
                if (!op) return { Error: `Invalid VisualEdgesByID[${pathId}] entry.` };
                ops.push(op);
            } else {
                return { Error: `VisualEdgesByID[${pathId}] must be an object or null.` };
            }
        }
    }

    if (patch['VisualAnnotationsByID']) {
        for (const [annId, val] of Object.entries(patch['VisualAnnotationsByID'])) {
            if (val === null) {
                ops.push({ ExpectedRevision: rev, Type: 'remove_visual_annotation', AnnotationID: annId });
            } else if (isRecord(val)) {
                if (typeof val['ID'] === 'string' && val['ID'] !== annId) {
                    return { Error: `VisualAnnotationsByID[${annId}].ID must match key '${annId}'.` };
                }
                const op = parseToolCommandToVisualOp(
                    { Type: 'upsert_visual_annotation', AnnotationID: annId, Annotation: val },
                    rev,
                );
                if (!op) return { Error: `Invalid VisualAnnotationsByID[${annId}] entry.` };
                ops.push(op);
            } else {
                return { Error: `VisualAnnotationsByID[${annId}] must be an object or null.` };
            }
        }
    }

    if (patch['VisualSettings']) {
        const settings = patch['VisualSettings'];
        if (settings['Direction'] !== undefined) {
            const op = parseToolCommandToVisualOp(
                { Type: 'set_visual_direction', Direction: settings['Direction'] },
                rev,
            );
            if (!op) return { Error: 'Invalid VisualSettings.Direction.' };
            ops.push(op);
        }
        if ('Theme' in settings) {
            const op = parseToolCommandToVisualOp(
                { Type: 'apply_workflow_theme', Theme: settings['Theme'] },
                rev,
            );
            if (!op) return { Error: 'Invalid VisualSettings.Theme.' };
            ops.push(op);
        }
    }

    return { Operations: ops };
}

function buildVisualPatchDiff(before: WorkflowDraftDocument, after: WorkflowDraftDocument): WorkflowVisualPatchMap {
    const patch: WorkflowVisualPatchMap = {};
    for (const rootKey of WORKFLOW_VISUAL_ROOT_KEYS) {
        if (rootKey === 'VisualSettings') {
            const prev = (before.VisualSettings ?? {}) as Record<string, unknown>;
            const next = (after.VisualSettings ?? {}) as Record<string, unknown>;
            const changes: Record<string, unknown> = {};
            const allKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);
            for (const k of allKeys) {
                if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) {
                    changes[k] = k in next ? next[k] : null;
                }
            }
            if (Object.keys(changes).length > 0) patch[rootKey] = changes;
            continue;
        }
        const prevMap = ((before as unknown as Record<string, unknown>)[rootKey] ?? {}) as Record<string, unknown>;
        const nextMap = ((after as unknown as Record<string, unknown>)[rootKey] ?? {}) as Record<string, unknown>;
        const changes: Record<string, unknown> = {};
        const allKeys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
        for (const k of allKeys) {
            if (JSON.stringify(prevMap[k]) !== JSON.stringify(nextMap[k])) {
                changes[k] = k in nextMap ? nextMap[k] : null;
            }
        }
        if (Object.keys(changes).length > 0) patch[rootKey] = changes;
    }
    return patch;
}

/**
 * Shared L0 parser for stored Workflow visual suggestions used by BOTH Workflow Studio
 * and MJServer (`DeriveStoredWorkflowCandidate`), supporting:
 *  1. Guarded visual tool commands (`{"tool":"...","input":{...}}`, `{"Type":"..."}`, or array)
 *  2. Visual overlay patches (`{"VisualNodesByID":{...}, ...}` with `null` deletions)
 *  3. Plain-text replacements targeting an existing visual group label or annotation text via Anchor
 */
export function ParseStoredWorkflowVisualSuggestion(
    record: Record<string, unknown>,
    draft: WorkflowDraftDocument,
): ParsedStoredWorkflowVisualSuggestion {
    const replacement = typeof record['ProposedReplacement'] === 'string' ? record['ProposedReplacement'].trim() : '';
    if (!replacement) {
        return { Error: 'Stored Workflow suggestion has no ProposedReplacement to apply.' };
    }

    if (replacement.startsWith('{') || replacement.startsWith('[')) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(replacement);
        } catch {
            return { Error: 'Workflow visual suggestion replacement is not valid JSON.' };
        }
        if (hasUnsafeKeyDeep(parsed)) {
            return { Error: 'Workflow visual suggestion contains forbidden prototype key.' };
        }

        // Format B: Visual overlay patch ({ VisualNodesByID, VisualEdgesByID, VisualGroupsByID, VisualAnnotationsByID, VisualSettings })
        if (isRecord(parsed) && isVisualOverlayPatchObject(parsed)) {
            const patchRes = parseOverlayPatch(parsed);
            if (!patchRes.Patch) return { Error: patchRes.Error };
            const opsRes = convertOverlayPatchToOperations(patchRes.Patch, draft);
            if (opsRes.Error) return { Error: opsRes.Error };
            return { Operations: opsRes.Operations ?? [], VisualPatch: patchRes.Patch };
        }

        // Format A: Guarded visual tool command(s)
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const ops: WorkflowVisualOperation[] = [];
        for (const entry of list) {
            if (!isRecord(entry)) {
                return { Error: 'Workflow visual tool command entries must be JSON objects.' };
            }
            const op = parseToolCommandToVisualOp(entry, draft.Revision);
            if (!op) {
                const badRoot = Object.keys(entry)[0] ?? 'unknown';
                return { Error: `Workflow visual suggestions cannot mutate non-visual root '${badRoot}'.` };
            }
            ops.push(op);
        }
        if (ops.length === 0) {
            return { Error: 'Workflow visual suggestion must contain at least one visual operation.' };
        }
        return { Operations: ops };
    }

    // Format C: Plain-text replacement targeting an existing visual group label or annotation text
    const anchor = readAnchorKindAndId(record);
    if (anchor.ElementKind === 'group' && anchor.ElementID) {
        const key = ResolveWorkflowVisualKey(draft.VisualGroupsByID, anchor.ElementID);
        const existing = key ? draft.VisualGroupsByID?.[key] : undefined;
        if (!key || !existing) {
            return { Error: `Anchored visual group '${anchor.ElementID}' was not found.` };
        }
        const op: WorkflowVisualOperation = {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_group',
            GroupID: key,
            Group: {
                Kind: existing.Kind,
                Label: replacement,
                Position: { X: existing.Position.X, Y: existing.Position.Y },
                Size: { Width: existing.Size.Width, Height: existing.Size.Height },
                ...(existing.ParentGroupID !== undefined ? { ParentGroupID: existing.ParentGroupID } : {}),
                ...(existing.Orientation !== undefined ? { Orientation: existing.Orientation } : {}),
                ...(existing.AccentToken !== undefined ? { AccentToken: existing.AccentToken } : {}),
                ...(existing.Collapsed !== undefined ? { Collapsed: existing.Collapsed } : {}),
            },
        };
        return { Operations: [op] };
    }

    if (anchor.ElementKind === 'annotation' && anchor.ElementID) {
        const key = ResolveWorkflowVisualKey(draft.VisualAnnotationsByID, anchor.ElementID);
        const existing = key ? draft.VisualAnnotationsByID?.[key] : undefined;
        if (!key || !existing) {
            return { Error: `Anchored visual annotation '${anchor.ElementID}' was not found.` };
        }
        const op: WorkflowVisualOperation = {
            ExpectedRevision: draft.Revision,
            Type: 'upsert_visual_annotation',
            AnnotationID: key,
            Annotation: {
                Kind: existing.Kind,
                Text: replacement,
                Position: { X: existing.Position.X, Y: existing.Position.Y },
                Size: { Width: existing.Size.Width, Height: existing.Size.Height },
                ...(existing.Anchor !== undefined ? { Anchor: cloneJson(existing.Anchor) } : {}),
                ...(existing.Tone !== undefined ? { Tone: existing.Tone } : {}),
                ...(existing.AccentToken !== undefined ? { AccentToken: existing.AccentToken } : {}),
            },
        };
        return { Operations: [op] };
    }

    return { Error: 'Workflow visual suggestions must contain a validated visual overlay patch, guarded visual tool command, or anchored group/annotation text replacement.' };
}

function validatePatchDeletions(draft: WorkflowDraftDocument, patch: WorkflowVisualPatchMap): string | null {
    for (const [sectionKey, incoming] of Object.entries(patch)) {
        if (sectionKey === 'VisualSettings') {
            for (const [k, v] of Object.entries(incoming)) {
                if (v === null && k !== 'Theme') {
                    return `VisualSettings.${k} cannot be deleted by a Workflow visual patch.`;
                }
            }
            continue;
        }
        const existingSection = ((draft as unknown as Record<string, unknown>)[sectionKey] ?? {}) as Record<string, unknown>;
        for (const [entryKey, entryVal] of Object.entries(incoming)) {
            if (entryVal !== null) continue;
            if (sectionKey === 'VisualNodesByID' && !ResolveWorkflowVisualKey(draft.StepsByID, entryKey) && !ResolveWorkflowVisualKey(existingSection, entryKey)) {
                return `VisualNodesByID[${entryKey}] references nonexistent step '${entryKey}'.`;
            }
            if (sectionKey === 'VisualEdgesByID' && !ResolveWorkflowVisualKey(draft.PathsByID, entryKey) && !ResolveWorkflowVisualKey(existingSection, entryKey)) {
                return `VisualEdgesByID[${entryKey}] references nonexistent path '${entryKey}'.`;
            }
            if ((sectionKey === 'VisualGroupsByID' || sectionKey === 'VisualAnnotationsByID') && !ResolveWorkflowVisualKey(existingSection, entryKey)) {
                return `${sectionKey}[${entryKey}] cannot delete nonexistent entry '${entryKey}'.`;
            }
        }
    }
    return null;
}

/**
 * Shared L0 applier & validator for stored Workflow visual suggestions.
 * Guarantees Studio and Server accept and reject the exact same payloads and visual schemas.
 */
export function ApplyStoredWorkflowVisualSuggestion(
    draft: WorkflowDraftDocument,
    record: Record<string, unknown>,
): AppliedStoredWorkflowVisualSuggestion {
    const parsed = ParseStoredWorkflowVisualSuggestion(record, draft);
    if (parsed.Error) return { Error: parsed.Error };

    if (parsed.VisualPatch) {
        const delErr = validatePatchDeletions(draft, parsed.VisualPatch);
        if (delErr) return { Error: delErr };

        const merged = cloneJson(draft) as unknown as Record<string, unknown>;
        for (const [sectionKey, incoming] of Object.entries(parsed.VisualPatch)) {
            const existingSection =
                merged[sectionKey] && typeof merged[sectionKey] === 'object' && !Array.isArray(merged[sectionKey])
                    ? { ...(merged[sectionKey] as Record<string, unknown>) }
                    : {};
            for (const [entryKey, entryVal] of Object.entries(incoming)) {
                const actualKey = ResolveWorkflowVisualKey(existingSection, entryKey) ?? entryKey;
                if (entryVal === null) delete existingSection[actualKey];
                else existingSection[actualKey] = cloneJson(entryVal);
            }
            merged[sectionKey] = existingSection;
        }
        const candidate = merged as unknown as WorkflowDraftDocument;
        const issues = ValidateWorkflowVisualRoots(candidate, { StrictReferences: true });
        const firstErr = issues.find((i) => i.Severity === 'error');
        if (firstErr) return { Error: firstErr.Message };
        return {
            Draft: candidate,
            Operations: parsed.Operations ?? [],
            VisualPatch: parsed.VisualPatch,
        };
    }

    let current = cloneJson(draft);
    for (const op of parsed.Operations ?? []) {
        try {
            current = ApplyWorkflowVisualOperation(current, { ...op, ExpectedRevision: current.Revision });
        } catch (err) {
            return { Error: err instanceof Error ? err.message : String(err) };
        }
    }
    // Preserve executable StepsByID / PathsByID untouched so visual-only server locks remain strictly visual-root-only.
    current.StepsByID = cloneJson(draft.StepsByID);
    current.PathsByID = cloneJson(draft.PathsByID);
    const issues = ValidateWorkflowVisualRoots(current, { StrictReferences: true });
    const firstErr = issues.find((i) => i.Severity === 'error');
    if (firstErr) return { Error: firstErr.Message };

    const visualPatch = buildVisualPatchDiff(draft, current);
    return {
        Draft: current,
        Operations: parsed.Operations ?? [],
        VisualPatch: visualPatch,
    };
}

export interface WorkflowSuggestionTargetPayloadOptions {
    ProposedReplacement?: string | null;
    AnchorKind?: string | null;
    AnchorElementID?: string | null;
    /** Optional predicate to recognize a full-draft replacement string. */
    IsFullDraftReplacement?: (raw: string) => boolean;
}

function normalizeWorkflowDraftForCanonicalHash(draft: WorkflowDraftDocument): Record<string, unknown> {
    const normalized: Record<string, unknown> = { ...(draft as unknown as Record<string, unknown>) };
    for (const vk of WORKFLOW_VISUAL_ROOT_KEYS) {
        const val = normalized[vk];
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            const keys = Object.keys(val as Record<string, unknown>);
            if (keys.length === 0 || (vk === 'VisualSettings' && keys.length === 1 && keys[0] === 'SchemaVersion')) {
                delete normalized[vk];
            }
        }
    }
    return normalized;
}

function normalizeWorkflowAnchorKindForHash(rawKind: string | null | undefined): string {
    const k = (rawKind ?? '').trim().toLowerCase();
    if (k === 'step') return 'node';
    if (k === 'path') return 'edge';
    return k;
}

function findCaseInsensitiveRecordEntry(record: Record<string, unknown> | null | undefined, id: string): unknown {
    if (!record || typeof record !== 'object') return null;
    const key = ResolveWorkflowVisualKey(record, id);
    return key ? (record[key] ?? null) : null;
}

function collectWorkflowAnchorSliceForHash(
    draft: Record<string, unknown>,
    kind: string,
    elementId: string,
): unknown {
    if (kind === 'node') {
        return {
            Step: findCaseInsensitiveRecordEntry(draft['StepsByID'] as Record<string, unknown> | undefined, elementId),
            VisualNode: findCaseInsensitiveRecordEntry(draft['VisualNodesByID'] as Record<string, unknown> | undefined, elementId),
        };
    }
    if (kind === 'edge') {
        return {
            Path: findCaseInsensitiveRecordEntry(draft['PathsByID'] as Record<string, unknown> | undefined, elementId),
            VisualEdge: findCaseInsensitiveRecordEntry(draft['VisualEdgesByID'] as Record<string, unknown> | undefined, elementId),
        };
    }
    if (kind === 'group') {
        return findCaseInsensitiveRecordEntry(draft['VisualGroupsByID'] as Record<string, unknown> | undefined, elementId);
    }
    if (kind === 'annotation') {
        return findCaseInsensitiveRecordEntry(draft['VisualAnnotationsByID'] as Record<string, unknown> | undefined, elementId);
    }
    return null;
}

/**
 * Shared L0 canonical target-hash payload builder for Workflow visual suggestions.
 * Used identically by both WorkflowToolLibrary (propose_suggestion) and MJServer
 * (ComputeSuggestionTargetHash) so agent-authored suggestions always match server
 * acceptance checks (PR1-M07 C5-2b).
 */
export function BuildWorkflowSuggestionTargetCanonicalPayload(
    draft: WorkflowDraftDocument,
    options?: WorkflowSuggestionTargetPayloadOptions,
): string {
    const normalizedDraft = normalizeWorkflowDraftForCanonicalHash(draft);
    const rawReplacement = typeof options?.ProposedReplacement === 'string' ? options.ProposedReplacement.trim() : '';
    const anchorKind = normalizeWorkflowAnchorKindForHash(options?.AnchorKind);
    const anchorId = typeof options?.AnchorElementID === 'string' ? options.AnchorElementID.trim() : '';

    if (rawReplacement && options?.IsFullDraftReplacement?.(rawReplacement)) {
        return CanonicalDiagramJsonStringify(normalizedDraft);
    }

    if (rawReplacement.startsWith('{') || rawReplacement.startsWith('[')) {
        let parsedJson: unknown = null;
        try {
            parsedJson = JSON.parse(rawReplacement);
        } catch {
            parsedJson = null;
        }
        if (isRecord(parsedJson) && isVisualOverlayPatchObject(parsedJson)) {
            const patchRes = parseOverlayPatch(parsedJson);
            if (patchRes.Patch) {
                const scopedTargets: Record<string, unknown> = {};
                for (const [sectionKey, incoming] of Object.entries(patchRes.Patch)) {
                    const currentSection = normalizedDraft[sectionKey] as Record<string, unknown> | undefined;
                    if (sectionKey === 'VisualSettings') {
                        scopedTargets[sectionKey] = currentSection ?? null;
                    } else {
                        const entryTargets: Record<string, unknown> = {};
                        for (const entryKey of Object.keys(incoming)) {
                            entryTargets[CanonicalDiagramKey(entryKey)] = findCaseInsensitiveRecordEntry(currentSection, entryKey);
                        }
                        scopedTargets[sectionKey] = entryTargets;
                    }
                }
                if (anchorKind && anchorKind !== 'canvas' && anchorId && anchorId !== 'root') {
                    scopedTargets['__anchor'] = {
                        Kind: anchorKind,
                        ElementID: CanonicalDiagramKey(anchorId),
                        Target: collectWorkflowAnchorSliceForHash(normalizedDraft, anchorKind, anchorId),
                    };
                }
                return CanonicalDiagramJsonStringify({
                    Scope: 'workflow-visual-patch',
                    Targets: scopedTargets,
                });
            }
        }

        const parsedTool = ParseStoredWorkflowVisualSuggestion(
            {
                ProposedReplacement: rawReplacement,
                ...(anchorKind && anchorId ? { Anchor: { ElementKind: anchorKind, ElementID: anchorId } } : {}),
            },
            draft,
        );
        if (!parsedTool.Error && parsedTool.Operations && parsedTool.Operations.length > 0) {
            const scopedToolTargets: Record<string, unknown> = {};
            for (const op of parsedTool.Operations) {
                if (op.Type === 'layout_workflow' || (op.Type === 'set_visual_direction' && op.Relayout)) {
                    return CanonicalDiagramJsonStringify(normalizedDraft);
                }
                if (op.Type === 'set_visual_geometry') {
                    scopedToolTargets[`node:${CanonicalDiagramKey(op.StepID)}`] = findCaseInsensitiveRecordEntry(
                        normalizedDraft['VisualNodesByID'] as Record<string, unknown> | undefined,
                        op.StepID,
                    );
                } else if (op.Type === 'set_visual_edge') {
                    scopedToolTargets[`edge:${CanonicalDiagramKey(op.PathID)}`] = findCaseInsensitiveRecordEntry(
                        normalizedDraft['VisualEdgesByID'] as Record<string, unknown> | undefined,
                        op.PathID,
                    );
                } else if (op.Type === 'upsert_visual_group' || op.Type === 'remove_visual_group') {
                    scopedToolTargets[`group:${CanonicalDiagramKey(op.GroupID)}`] = findCaseInsensitiveRecordEntry(
                        normalizedDraft['VisualGroupsByID'] as Record<string, unknown> | undefined,
                        op.GroupID,
                    );
                } else if (op.Type === 'upsert_visual_annotation' || op.Type === 'remove_visual_annotation') {
                    scopedToolTargets[`annotation:${CanonicalDiagramKey(op.AnnotationID)}`] = findCaseInsensitiveRecordEntry(
                        normalizedDraft['VisualAnnotationsByID'] as Record<string, unknown> | undefined,
                        op.AnnotationID,
                    );
                } else if (op.Type === 'set_visual_direction' || op.Type === 'apply_workflow_theme') {
                    scopedToolTargets['VisualSettings'] = normalizedDraft['VisualSettings'] ?? null;
                }
            }
            if (anchorKind && anchorKind !== 'canvas' && anchorId && anchorId !== 'root') {
                scopedToolTargets['__anchor'] = {
                    Kind: anchorKind,
                    ElementID: CanonicalDiagramKey(anchorId),
                    Target: collectWorkflowAnchorSliceForHash(normalizedDraft, anchorKind, anchorId),
                };
            }
            return CanonicalDiagramJsonStringify({
                Scope: 'workflow-visual-tools',
                Targets: scopedToolTargets,
            });
        }
    }

    if (anchorKind && anchorKind !== 'canvas' && anchorId && anchorId !== 'root') {
        return CanonicalDiagramJsonStringify({
            Scope: `workflow-${anchorKind}`,
            ElementID: CanonicalDiagramKey(anchorId),
            Target: collectWorkflowAnchorSliceForHash(normalizedDraft, anchorKind, anchorId),
        });
    }
    if (anchorKind === 'canvas') {
        return CanonicalDiagramJsonStringify({
            Scope: 'workflow-visuals',
            VisualNodesByID: normalizedDraft['VisualNodesByID'] ?? null,
            VisualEdgesByID: normalizedDraft['VisualEdgesByID'] ?? null,
            VisualGroupsByID: normalizedDraft['VisualGroupsByID'] ?? null,
            VisualAnnotationsByID: normalizedDraft['VisualAnnotationsByID'] ?? null,
            VisualSettings: normalizedDraft['VisualSettings'] ?? null,
        });
    }
    return CanonicalDiagramJsonStringify(normalizedDraft);
}
