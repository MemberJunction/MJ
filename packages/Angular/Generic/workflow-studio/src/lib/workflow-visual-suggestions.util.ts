import { SafeJSONParse } from '@memberjunction/global';
import {
    ReadWorkflowNodeGeometry,
    ResolveWorkflowVisualKey,
    WORKFLOW_VISUAL_ANNOTATION_KINDS,
    WORKFLOW_VISUAL_ANNOTATION_TONES,
    WORKFLOW_VISUAL_DIRECTIONS,
    WORKFLOW_VISUAL_EDGE_ROUTINGS,
    WORKFLOW_VISUAL_GROUP_KINDS,
    WORKFLOW_VISUAL_GROUP_ORIENTATIONS,
    WORKFLOW_VISUAL_LABEL_PLACEMENTS,
    WORKFLOW_VISUAL_NODE_SHAPES,
    type WorkflowDraftDocument,
    type WorkflowEdgeGeometryPatch,
    type WorkflowNodeGeometryPatch,
    type WorkflowVisualAnnotationAnchor,
    type WorkflowVisualAnnotationKind,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualDirection,
    type WorkflowVisualGroupKind,
    type WorkflowVisualGroupOrientation,
    type WorkflowVisualGroupRow,
    type WorkflowVisualLabelPlacement,
    type WorkflowVisualNodeShape,
    type WorkflowVisualOperation,
} from '@memberjunction/workflow-studio-core';
import type { DiagramBadgeTone, DiagramEdgeRouting, DiagramPoint, DiagramSize, DiagramThemeBinding } from '@memberjunction/diagram-core';

/** Pending or reviewed presentation-only visual suggestion shown inside Workflow Studio (§4.3, §5.3). */
export interface WorkflowVisualSuggestionItem {
    SuggestionID: string;
    Title: string;
    Rationale?: string;
    AuthorName: string;
    Status: 'Pending' | 'Accepted' | 'Rejected';
    IsStale?: boolean;
    StaleReason?: string;
    /** Optional proposal-time draft revision enforced on Accept (never overwritten silently, F-6). */
    ExpectedRevision?: number;
    /** Optional proposal-time SHA-256 revision hash matching `WorkflowToolLibrary.ComputeRevisionHash`. */
    ExpectedRevisionHash?: string;
    /** Optional proposal-time target element hash from `propose_suggestion`. */
    ExpectedTargetHash?: string;
    /** Original element text or serialized geometry snapshot captured at proposal time. */
    OriginalSlice?: string;
    /** Anchor identifying the target workflow element (step, path, group, annotation). */
    Anchor?: { ElementKind?: string; ElementID?: string };
    /** Primary guarded visual operation applied on accept. */
    Operation: WorkflowVisualOperation;
    /** Optional multi-step visual operations when a suggestion proposes more than one visual command. */
    Operations?: WorkflowVisualOperation[];
    /** Origin of this suggestion (`persisted` config, live `room` map, or host `input`). */
    Source?: 'persisted' | 'room' | 'input';
}

export interface WorkflowSuggestionStalenessResult {
    IsStale: boolean;
    Reason?: string;
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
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

/**
 * Computes the SHA-256 hex revision hash matching `WorkflowToolLibrary.ComputeRevisionHash`
 * so Studio accepts/rejects send the exact server-expected `ExpectedRevisionHash` (F-6).
 */
export async function ComputeWorkflowDraftRevisionHash(draft: WorkflowDraftDocument): Promise<string | undefined> {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    const canonical = JSON.stringify({
        Kind: draft.Kind,
        SchemaVersion: draft.SchemaVersion,
        Revision: draft.Revision,
        Agent: draft.Agent,
        StepsByID: draft.StepsByID,
        PathsByID: draft.PathsByID,
        VisualNodesByID: draft.VisualNodesByID ?? null,
        VisualEdgesByID: draft.VisualEdgesByID ?? null,
        VisualGroupsByID: draft.VisualGroupsByID ?? null,
        VisualAnnotationsByID: draft.VisualAnnotationsByID ?? null,
        VisualSettings: draft.VisualSettings ?? null,
    });
    const encoded = new TextEncoder().encode(canonical);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

function parseToolCommandToVisualOp(
    raw: Record<string, unknown>,
    revision: number,
): WorkflowVisualOperation | null {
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
                    : typeof grp['ParentGroupID'] === 'string'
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
            let anchor: WorkflowVisualAnnotationAnchor | undefined;
            if (isRecord(ann['Anchor'])) {
                const aKind = ann['Anchor']['Kind'];
                if (aKind === 'canvas') {
                    const pt = parsePoint(ann['Anchor']['Point']);
                    if (pt) anchor = { Kind: 'canvas', Point: pt };
                } else if (
                    (aKind === 'step' || aKind === 'path' || aKind === 'group' || aKind === 'annotation') &&
                    typeof ann['Anchor']['ElementID'] === 'string' &&
                    ann['Anchor']['ElementID'].trim()
                ) {
                    anchor = { Kind: aKind, ElementID: ann['Anchor']['ElementID'].trim() };
                }
            }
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
            return { ExpectedRevision: expectedRev, Type: 'apply_workflow_theme', Theme: input['Theme'] === null ? null : theme };
        }
        default:
            return null;
    }
}

function readAnchorFields(anchor: unknown): { Domain?: string; ElementKind?: string; ElementID?: string } {
    if (!isRecord(anchor)) return {};
    const domain =
        typeof anchor['Domain'] === 'string'
            ? anchor['Domain'].trim().toLowerCase()
            : typeof anchor['domain'] === 'string'
              ? anchor['domain'].trim().toLowerCase()
              : undefined;
    const elementKind =
        typeof anchor['ElementKind'] === 'string'
            ? anchor['ElementKind'].trim().toLowerCase()
            : typeof anchor['elementKind'] === 'string'
              ? anchor['elementKind'].trim().toLowerCase()
              : undefined;
    const elementId =
        typeof anchor['ElementId'] === 'string'
            ? anchor['ElementId'].trim()
            : typeof anchor['ElementID'] === 'string'
              ? anchor['ElementID'].trim()
              : typeof anchor['elementId'] === 'string'
                ? anchor['elementId'].trim()
                : undefined;
    return { Domain: domain, ElementKind: elementKind, ElementID: elementId };
}

function buildOperationsForRecord(
    record: Record<string, unknown>,
    draft: WorkflowDraftDocument,
    anchor: { ElementKind?: string; ElementID?: string },
): WorkflowVisualOperation[] | null {
    const replacement = typeof record['ProposedReplacement'] === 'string' ? record['ProposedReplacement'].trim() : '';
    if (!replacement) return null;

    // 1. Try parsing structured JSON visual command(s) ({ tool, input } or { Type, ... } or array).
    if (replacement.startsWith('{') || replacement.startsWith('[')) {
        const parsed = SafeJSONParse<unknown>(replacement);
        if (parsed !== null && parsed !== undefined) {
            const list = Array.isArray(parsed) ? parsed : [parsed];
            const ops: WorkflowVisualOperation[] = [];
            for (const entry of list) {
                if (!isRecord(entry)) return null;
                const op = parseToolCommandToVisualOp(entry, draft.Revision);
                if (!op) return null;
                ops.push(op);
            }
            if (ops.length > 0) return ops;
        }
    }

    // 2. Plain-text replacement targeting an existing visual group label or annotation text.
    if (anchor.ElementKind === 'group' && anchor.ElementID) {
        const key = ResolveWorkflowVisualKey(draft.VisualGroupsByID, anchor.ElementID);
        const existing = key ? draft.VisualGroupsByID?.[key] : undefined;
        if (!key || !existing) return null;
        return [
            {
                ExpectedRevision: draft.Revision,
                Type: 'upsert_visual_group',
                GroupID: key,
                Group: {
                    Kind: existing.Kind,
                    Label: replacement,
                    Position: { X: existing.Position.X, Y: existing.Position.Y },
                    Size: { Width: existing.Size.Width, Height: existing.Size.Height },
                    ...(existing.ParentGroupID !== undefined ? { ParentGroupID: existing.ParentGroupID } : {}),
                    ...(existing.Orientation ? { Orientation: existing.Orientation } : {}),
                    ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
                    ...(existing.Collapsed !== undefined ? { Collapsed: existing.Collapsed } : {}),
                },
            },
        ];
    }

    if (anchor.ElementKind === 'annotation' && anchor.ElementID) {
        const key = ResolveWorkflowVisualKey(draft.VisualAnnotationsByID, anchor.ElementID);
        const existing = key ? draft.VisualAnnotationsByID?.[key] : undefined;
        if (!key || !existing) return null;
        return [
            {
                ExpectedRevision: draft.Revision,
                Type: 'upsert_visual_annotation',
                AnnotationID: key,
                Annotation: {
                    Kind: existing.Kind,
                    Text: replacement,
                    Position: { X: existing.Position.X, Y: existing.Position.Y },
                    Size: { Width: existing.Size.Width, Height: existing.Size.Height },
                    ...(existing.Anchor ? { Anchor: existing.Anchor } : {}),
                    ...(existing.Tone ? { Tone: existing.Tone } : {}),
                    ...(existing.AccentToken ? { AccentToken: existing.AccentToken } : {}),
                },
            },
        ];
    }

    return null;
}

function summarizeVisualOpTitle(op: WorkflowVisualOperation, fallbackRationale?: string): string {
    if (fallbackRationale && fallbackRationale.trim().length > 0 && fallbackRationale.trim().length <= 64) {
        return fallbackRationale.trim();
    }
    switch (op.Type) {
        case 'set_visual_geometry': return `Update step layout (${op.StepID})`;
        case 'set_visual_edge': return `Update connector routing (${op.PathID})`;
        case 'upsert_visual_group': return `Update section "${op.Group.Label}"`;
        case 'remove_visual_group': return `Remove section (${op.GroupID})`;
        case 'upsert_visual_annotation': return `Update note (${op.AnnotationID})`;
        case 'remove_visual_annotation': return `Remove note (${op.AnnotationID})`;
        case 'set_visual_direction': return `Switch layout direction to ${op.Direction}`;
        case 'layout_workflow': return `Auto-layout workflow (${op.Direction ?? 'TB'})`;
        case 'apply_workflow_theme': return 'Apply workflow visual theme';
    }
}

function parseOriginalGeometrySlice(slice: string): { X?: number; Y?: number; Width?: number; Height?: number } | null {
    const trimmed = slice.trim();
    if (!trimmed.startsWith('{')) return null;
    const parsed = SafeJSONParse<unknown>(trimmed);
    if (!isRecord(parsed)) return null;
    const out: { X?: number; Y?: number; Width?: number; Height?: number } = {};
    if (typeof parsed['X'] === 'number') out.X = parsed['X'];
    if (typeof parsed['Y'] === 'number') out.Y = parsed['Y'];
    if (typeof parsed['Width'] === 'number') out.Width = parsed['Width'];
    if (typeof parsed['Height'] === 'number') out.Height = parsed['Height'];
    return Object.keys(out).length > 0 ? out : null;
}

/**
 * Strictly evaluates whether a workflow visual suggestion is stale against the current draft
 * (checks explicit `IsStale`, `ExpectedRevision`, `ExpectedRevisionHash`, anchored element
 * existence, and `OriginalSlice` match so stale suggestions can never silently apply, F-6).
 */
export function EvaluateWorkflowSuggestionStaleness(
    item: WorkflowVisualSuggestionItem,
    draft: WorkflowDraftDocument,
    currentRevisionHash?: string,
): WorkflowSuggestionStalenessResult {
    if (item.IsStale) {
        return { IsStale: true, Reason: item.StaleReason || 'Suggestion was marked stale.' };
    }
    if (item.ExpectedRevision !== undefined && item.ExpectedRevision !== draft.Revision) {
        return {
            IsStale: true,
            Reason: `Draft revision changed (${item.ExpectedRevision} -> ${draft.Revision}).`,
        };
    }
    if (item.Source !== 'persisted' && item.Source !== 'room' && item.Operation.ExpectedRevision !== draft.Revision) {
        return {
            IsStale: true,
            Reason: `Draft revision changed (${item.Operation.ExpectedRevision} -> ${draft.Revision}).`,
        };
    }
    if (item.ExpectedRevisionHash && currentRevisionHash && item.ExpectedRevisionHash !== currentRevisionHash) {
        return {
            IsStale: true,
            Reason: 'Draft content changed since this suggestion was proposed.',
        };
    }

    const kind = item.Anchor?.ElementKind?.toLowerCase();
    const elementId = item.Anchor?.ElementID?.trim();
    if (kind && elementId) {
        if (kind === 'group') {
            const key = ResolveWorkflowVisualKey(draft.VisualGroupsByID, elementId);
            const grp = key ? draft.VisualGroupsByID?.[key] : undefined;
            if (!grp) return { IsStale: true, Reason: `Visual group "${elementId}" no longer exists.` };
            if (item.OriginalSlice !== undefined && item.OriginalSlice.trim() !== '') {
                const geom = parseOriginalGeometrySlice(item.OriginalSlice);
                if (geom) {
                    if (
                        (geom.X !== undefined && grp.Position.X !== geom.X) ||
                        (geom.Y !== undefined && grp.Position.Y !== geom.Y) ||
                        (geom.Width !== undefined && grp.Size.Width !== geom.Width) ||
                        (geom.Height !== undefined && grp.Size.Height !== geom.Height)
                    ) {
                        return { IsStale: true, Reason: `Visual group "${elementId}" moved or resized.` };
                    }
                } else if (grp.Label !== item.OriginalSlice) {
                    return { IsStale: true, Reason: `Visual group "${elementId}" label changed.` };
                }
            }
        } else if (kind === 'annotation') {
            const key = ResolveWorkflowVisualKey(draft.VisualAnnotationsByID, elementId);
            const ann = key ? draft.VisualAnnotationsByID?.[key] : undefined;
            if (!ann) return { IsStale: true, Reason: `Visual annotation "${elementId}" no longer exists.` };
            if (item.OriginalSlice !== undefined && item.OriginalSlice.trim() !== '') {
                const geom = parseOriginalGeometrySlice(item.OriginalSlice);
                if (geom) {
                    if (
                        (geom.X !== undefined && ann.Position.X !== geom.X) ||
                        (geom.Y !== undefined && ann.Position.Y !== geom.Y)
                    ) {
                        return { IsStale: true, Reason: `Visual annotation "${elementId}" moved.` };
                    }
                } else if (ann.Text !== item.OriginalSlice) {
                    return { IsStale: true, Reason: `Visual annotation "${elementId}" text changed.` };
                }
            }
        } else if (kind === 'step') {
            const key = ResolveWorkflowVisualKey(draft.StepsByID, elementId);
            const step = key ? draft.StepsByID[key] : undefined;
            if (!key || !step) return { IsStale: true, Reason: `Workflow step "${elementId}" no longer exists.` };
            if (item.OriginalSlice !== undefined && item.OriginalSlice.trim() !== '') {
                const geom = parseOriginalGeometrySlice(item.OriginalSlice);
                if (geom) {
                    const currentGeom = ReadWorkflowNodeGeometry(draft, key);
                    const curX = currentGeom?.Position.X ?? 0;
                    const curY = currentGeom?.Position.Y ?? 0;
                    if (
                        (geom.X !== undefined && curX !== geom.X) ||
                        (geom.Y !== undefined && curY !== geom.Y)
                    ) {
                        return { IsStale: true, Reason: `Workflow step "${elementId}" moved since proposal.` };
                    }
                } else if (step.Name !== item.OriginalSlice) {
                    return { IsStale: true, Reason: `Workflow step "${elementId}" was renamed.` };
                }
            }
        } else if (kind === 'path') {
            const key = ResolveWorkflowVisualKey(draft.PathsByID, elementId);
            if (!key || !draft.PathsByID[key]) {
                return { IsStale: true, Reason: `Workflow path "${elementId}" no longer exists.` };
            }
        }
    }

    return { IsStale: false };
}

function normalizeStoredRecord(
    raw: Record<string, unknown>,
    fallbackId: string,
    source: 'persisted' | 'room',
    draft: WorkflowDraftDocument,
): WorkflowVisualSuggestionItem | null {
    const anchor = readAnchorFields(raw['Anchor']);
    const domain = typeof raw['Domain'] === 'string' ? raw['Domain'].trim().toLowerCase() : anchor.Domain;
    if (domain !== 'workflow') return null;

    const suggestionId = typeof raw['SuggestionID'] === 'string' && raw['SuggestionID'].trim()
        ? raw['SuggestionID'].trim()
        : fallbackId;
    if (!suggestionId) return null;

    const rawStatus = raw['Status'];
    const status: 'Pending' | 'Accepted' | 'Rejected' =
        rawStatus === 'Accepted' || rawStatus === 'Rejected' ? rawStatus : 'Pending';

    const ops = buildOperationsForRecord(raw, draft, anchor);
    if (!ops || ops.length === 0) return null;

    const rationale = typeof raw['Rationale'] === 'string' ? raw['Rationale'].trim() : undefined;
    const authorName = typeof raw['AuthorName'] === 'string' && raw['AuthorName'].trim() ? raw['AuthorName'].trim() : 'Agent Manager';
    const expectedRevision =
        typeof raw['ExpectedRevision'] === 'number' && Number.isInteger(raw['ExpectedRevision'])
            ? raw['ExpectedRevision']
            : undefined;
    const expectedRevisionHash =
        typeof raw['ExpectedRevisionHash'] === 'string' && raw['ExpectedRevisionHash'].trim()
            ? raw['ExpectedRevisionHash'].trim()
            : undefined;
    const expectedTargetHash =
        typeof raw['ExpectedTargetHash'] === 'string' && raw['ExpectedTargetHash'].trim()
            ? raw['ExpectedTargetHash'].trim()
            : undefined;
    const originalSlice = typeof raw['OriginalSlice'] === 'string' ? raw['OriginalSlice'] : undefined;

    const item: WorkflowVisualSuggestionItem = {
        SuggestionID: suggestionId,
        Title: summarizeVisualOpTitle(ops[0]!, rationale),
        ...(rationale ? { Rationale: rationale } : {}),
        AuthorName: authorName,
        Status: status,
        ...(expectedRevision !== undefined ? { ExpectedRevision: expectedRevision } : {}),
        ...(expectedRevisionHash ? { ExpectedRevisionHash: expectedRevisionHash } : {}),
        ...(expectedTargetHash ? { ExpectedTargetHash: expectedTargetHash } : {}),
        ...(originalSlice !== undefined ? { OriginalSlice: originalSlice } : {}),
        ...(anchor.ElementKind || anchor.ElementID ? { Anchor: { ElementKind: anchor.ElementKind, ElementID: anchor.ElementID } } : {}),
        Operation: ops[0]!,
        ...(ops.length > 1 ? { Operations: ops } : {}),
        Source: source,
    };

    const staleness = EvaluateWorkflowSuggestionStaleness(item, draft);
    if (staleness.IsStale) {
        item.IsStale = true;
        item.StaleReason = staleness.Reason;
    }
    return item;
}

/**
 * Extracts and validates persisted (`MJ: Artifact Versions.Configuration.suggestions`) and live
 * collaboration room (`Y.Map('suggestions')`) Workflow visual suggestions (F-6).
 */
export function ParseWorkflowVisualSuggestions(options: {
    Draft: WorkflowDraftDocument;
    Configuration?: string | null;
    RoomSuggestionsRaw?: ReadonlyMap<string, string> | null;
}): WorkflowVisualSuggestionItem[] {
    const byId = new Map<string, WorkflowVisualSuggestionItem>();

    // 1. Persisted Configuration.suggestions first.
    if (options.Configuration && options.Configuration.trim().startsWith('{')) {
        const parsedCfg = SafeJSONParse<unknown>(options.Configuration);
        const list = isRecord(parsedCfg) && Array.isArray(parsedCfg['suggestions']) ? parsedCfg['suggestions'] : [];
        for (const entry of list) {
            if (!isRecord(entry)) continue;
            const id = typeof entry['SuggestionID'] === 'string' ? entry['SuggestionID'].trim() : '';
            const item = normalizeStoredRecord(entry, id, 'persisted', options.Draft);
            if (item) byId.set(item.SuggestionID, item);
        }
    }

    // 2. Live collaboration room entries override persisted ones for the same SuggestionID.
    if (options.RoomSuggestionsRaw) {
        for (const [id, rawJson] of options.RoomSuggestionsRaw.entries()) {
            const parsed = SafeJSONParse<unknown>(rawJson);
            if (!isRecord(parsed)) continue;
            const item = normalizeStoredRecord(parsed, id, 'room', options.Draft);
            if (item) byId.set(item.SuggestionID, item);
        }
    }

    return Array.from(byId.values());
}

/**
 * Merges session/room-loaded suggestions with host-bound `[PendingSuggestions]` inputs and
 * annotates live staleness against the active `WorkflowDraftDocument`.
 */
export function MergeWorkflowSuggestions(
    loaded: readonly WorkflowVisualSuggestionItem[],
    hostInput: readonly WorkflowVisualSuggestionItem[],
    draft: WorkflowDraftDocument | null,
    currentRevisionHash?: string,
): WorkflowVisualSuggestionItem[] {
    const byId = new Map<string, WorkflowVisualSuggestionItem>();
    for (const item of loaded) byId.set(item.SuggestionID, item);
    for (const item of hostInput) byId.set(item.SuggestionID, item);
    if (!draft) return Array.from(byId.values());
    return Array.from(byId.values()).map((item) => {
        if (item.Status !== 'Pending') return item;
        const staleness = EvaluateWorkflowSuggestionStaleness(item, draft, currentRevisionHash);
        if (!staleness.IsStale && !item.IsStale) return item;
        return {
            ...item,
            IsStale: staleness.IsStale,
            ...(staleness.Reason ? { StaleReason: staleness.Reason } : {}),
        };
    });
}
