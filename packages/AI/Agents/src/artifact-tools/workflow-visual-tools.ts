/**
 * @fileoverview Guarded Workflow visual commands and safe Workflow-to-Diagram projection
 * for `WorkflowToolLibrary` (§2.5.1, §4.1–4.3).
 *
 * All mutating visual commands require an authenticated `Agent Manager` caller with
 * draft edit access (`context.isEditor === true`, `context.agentName === 'Agent Manager'`,
 * and matching metadata ID `E1691AE0-00BB-4414-A74D-F7F36D348A06` when `agentId` is bound).
 */
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ArtifactJsonValue,
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    AutoLayoutDiagramDocument,
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    type DiagramAnnotation,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramNode,
    type DiagramPoint,
    type DiagramShapeKind,
    type DiagramSize,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';
import {
    ImportDiagram,
    type DiagramFormatId,
} from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import type {
    WorkflowDraftDocument,
    WorkflowDraftPath,
    WorkflowDraftStep,
} from '@memberjunction/workflow-studio-core';

/** Canonical `MJ: AI Agents` UUID for Agent Manager (`metadata/agents/.agent-manager.json`). */
export const AGENT_MANAGER_METADATA_ID = 'E1691AE0-00BB-4414-A74D-F7F36D348A06';

/** Executable Workflow tool names forbidden inside visual suggestion proposals (§4.3). */
export const EXECUTABLE_WORKFLOW_TOOL_NAMES: ReadonlySet<string> = new Set([
    'add_step', 'update_step', 'remove_step', 'connect_steps', 'update_path', 'remove_path',
    'set_trigger', 'remove_trigger', 'set_mapping', 'set_fixture', 'set_agent_fields',
]);

/** Workflow visual node overlay entry (§2.5.1). */
export interface WorkflowVisualNodeRow {
    Position?: DiagramPoint;
    Size?: DiagramSize;
    GroupID?: string | null;
    Shape?: DiagramShapeKind;
    Collapsed?: boolean;
    AccentToken?: string;
}

/** Workflow visual edge overlay entry (§2.5.1). */
export interface WorkflowVisualEdgeRow {
    Routing?: DiagramEdge['Routing'];
    Waypoints?: DiagramPoint[];
    LabelPlacement?: 'start' | 'center' | 'end';
}

/** Workflow visual group overlay entry (§2.5.1). */
export interface WorkflowVisualGroupRow {
    ID: string;
    Kind: 'group' | 'swimlane';
    Label: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    ParentGroupID?: string | null;
    Orientation?: 'horizontal' | 'vertical';
    AccentToken?: string;
}

/** Workflow visual annotation anchor (§2.5.1). */
export type WorkflowVisualAnnotationAnchor =
    | { Kind: 'step' | 'path' | 'group' | 'annotation'; ElementID: string }
    | { Kind: 'canvas'; Point: DiagramPoint };

/** Workflow visual annotation overlay entry (§2.5.1). */
export interface WorkflowVisualAnnotationRow {
    ID: string;
    Kind: 'sticky' | 'callout' | 'label';
    Text: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    Anchor?: WorkflowVisualAnnotationAnchor;
}

/** Workflow visual settings (§2.5.1). */
export interface WorkflowVisualSettings {
    SchemaVersion: 1;
    Direction?: 'TB' | 'LR';
    Theme?: DiagramThemeBinding;
}

/** Extended Workflow draft view including lifted visual collections (§2.4.3, §2.5.1). */
export interface WorkflowDraftWithVisuals extends WorkflowDraftDocument {
    VisualNodesByID?: Record<string, WorkflowVisualNodeRow>;
    VisualEdgesByID?: Record<string, WorkflowVisualEdgeRow>;
    VisualGroupsByID?: Record<string, WorkflowVisualGroupRow>;
    VisualAnnotationsByID?: Record<string, WorkflowVisualAnnotationRow>;
    VisualSettings?: WorkflowVisualSettings;
}

/** Result of checking Agent Manager co-authoring authority on a Workflow draft. */
export interface WorkflowAgentManagerAuthResult {
    Allowed: boolean;
    ErrorMessage?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WORKFLOW_PAGE_ID = 'flow';
const WORKFLOW_LAYER_ID = 'layer-flow';
const DEFAULT_STEP_WIDTH = 240; // Default Workflow step card width in CSS px when unpositioned
const DEFAULT_STEP_HEIGHT = 88; // Default Workflow step card height in CSS px when unpositioned
const GRID_STEP_PX = 8; // Integer grid snap resolution for Workflow geometry writes (§2.5.2)

/** All 9 guarded Workflow visual tool names (§4.3). */
export const WORKFLOW_VISUAL_TOOL_NAMES: ReadonlySet<string> = new Set([
    'set_visual_geometry', 'set_visual_edge', 'upsert_visual_group', 'remove_visual_group',
    'upsert_visual_annotation', 'remove_visual_annotation', 'layout_workflow', 'apply_workflow_theme', 'import_flowchart',
]);

/**
 * Verifies trusted Agent Manager identity and draft edit permission (§4.1, §4.3).
 * Never inspects model-supplied arguments; reads only host-populated context fields.
 */
export function CheckWorkflowAgentManagerAuthority(
    context: ArtifactToolExecutionContext | undefined,
    requireEditFlag: boolean = true
): WorkflowAgentManagerAuthResult {
    if (!context?.contextUser?.ID) {
        return { Allowed: false, ErrorMessage: 'Authenticated workflow caller required.' };
    }
    if (requireEditFlag && !context.isEditor) {
        return { Allowed: false, ErrorMessage: 'Only Agent Manager with draft edit access may co-author.' };
    }
    if (context.agentName !== 'Agent Manager') {
        return { Allowed: false, ErrorMessage: 'Only Agent Manager with draft edit access may co-author.' };
    }
    if (context.agentId !== undefined && !UUIDsEqual(context.agentId, AGENT_MANAGER_METADATA_ID)) {
        return {
            Allowed: false,
            ErrorMessage: 'Agent identity mismatch: workflow co-authoring requires the trusted Agent Manager agent ID.',
        };
    }
    return { Allowed: true };
}

/** Returns the 9 closed, classified Workflow visual tool definitions (§4.3). */
export function GetWorkflowVisualToolDefinitions(): ArtifactToolDefinition[] {
    const pointSchema: ArtifactToolArgs = { type: 'object', properties: { X: { type: 'number' }, Y: { type: 'number' } }, required: ['X', 'Y'], additionalProperties: false };
    const sizeSchema: ArtifactToolArgs = { type: 'object', properties: { Width: { type: 'number', minimum: 16 }, Height: { type: 'number', minimum: 16 } }, required: ['Width', 'Height'], additionalProperties: false };
    const strProp: ArtifactToolArgs = { type: 'string' };
    const visualTool = (name: string, description: string, properties: ArtifactToolArgs, requiredExtra: string[] = []): ArtifactToolDefinition => ({
        name,
        description,
        inputSchema: {
            type: 'object',
            properties: { ExpectedRevision: { type: 'integer', minimum: 0 }, ...properties },
            required: ['ExpectedRevision', ...requiredExtra],
            additionalProperties: false,
        },
        Mutates: true,
        Permission: 'edit',
    });
    return [
        visualTool('set_visual_geometry', 'Updates visual position, size, group membership, shape, or accent token for an existing workflow step.', { StepID: strProp, Position: pointSchema, Size: sizeSchema, GroupID: { type: ['string', 'null'] }, Shape: strProp, Collapsed: { type: 'boolean' }, AccentToken: strProp }, ['StepID']),
        visualTool('set_visual_edge', 'Updates visual routing, waypoints, or label placement for an existing workflow path.', { PathID: strProp, Routing: { type: 'string', enum: ['orthogonal', 'bezier', 'straight', 'step'] }, Waypoints: { type: 'array', items: pointSchema }, LabelPlacement: { type: 'string', enum: ['start', 'center', 'end'] } }, ['PathID']),
        visualTool('upsert_visual_group', 'Creates or updates a visual phase or swimlane group overlay on the workflow canvas.', { GroupID: strProp, Group: { type: 'object', properties: { Kind: { type: 'string', enum: ['group', 'swimlane'] }, Label: strProp, Position: pointSchema, Size: sizeSchema, ParentGroupID: { type: ['string', 'null'] }, Orientation: { type: 'string', enum: ['horizontal', 'vertical'] }, AccentToken: strProp }, required: ['Kind', 'Label', 'Position', 'Size'], additionalProperties: false } }, ['GroupID', 'Group']),
        visualTool('remove_visual_group', 'Removes a visual group overlay from the workflow canvas and clears member references.', { GroupID: strProp }, ['GroupID']),
        visualTool('upsert_visual_annotation', 'Creates or updates a visual sticky note, callout, or label annotation on the workflow canvas.', { AnnotationID: strProp, Annotation: { type: 'object', properties: { Kind: { type: 'string', enum: ['sticky', 'callout', 'label'] }, Text: strProp, Position: pointSchema, Size: sizeSchema, Anchor: { type: 'object' } }, required: ['Kind', 'Text', 'Position', 'Size'], additionalProperties: false } }, ['AnnotationID', 'Annotation']),
        visualTool('remove_visual_annotation', 'Removes a visual annotation overlay from the workflow canvas.', { AnnotationID: strProp }, ['AnnotationID']),
        visualTool('layout_workflow', 'Computes deterministic hierarchical layout (TB or LR) for all workflow steps in one revision.', { Direction: { type: 'string', enum: ['TB', 'LR'] } }),
        visualTool('apply_workflow_theme', 'Binds a Brand Kit, preset, or appearance setting to the workflow visual overlay.', { BrandKitID: strProp, BrandKitVersionID: strProp, PresetID: strProp, Appearance: { type: 'string', enum: ['system', 'light', 'dark'] } }),
        visualTool('import_flowchart', 'Validates and converts an imported flowchart (.vsdx, .drawio, .lucid, Mermaid, SVG, JSON) into visual overlay groups/annotations and unbound candidate step proposals without inferring executable bindings.', { Format: { type: 'string', enum: ['vsdx', 'drawio', 'lucid', 'mermaid', 'svg', 'json'] }, Source: { type: 'string', description: 'Inline text or base64-encoded binary diagram payload.' }, SourceEncoding: { type: 'string', enum: ['utf8', 'base64'] }, FileName: strProp }, ['Source']),
    ];
}

function isObjectRecord(val: unknown): val is Record<string, ArtifactJsonValue | undefined> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseFinitePoint(raw: unknown, label: string): DiagramPoint {
    if (!isObjectRecord(raw)) throw new Error(`${label} must be an object with finite X and Y.`);
    const x = raw.X;
    const y = raw.Y;
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
        throw new Error(`${label} requires finite numeric X and Y.`);
    }
    return { X: Math.round(x / GRID_STEP_PX) * GRID_STEP_PX, Y: Math.round(y / GRID_STEP_PX) * GRID_STEP_PX };
}

function parseFiniteSize(raw: unknown, label: string): DiagramSize {
    if (!isObjectRecord(raw)) throw new Error(`${label} must be an object with positive finite Width and Height.`);
    const w = raw.Width;
    const h = raw.Height;
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
        throw new Error(`${label} requires positive finite Width and Height.`);
    }
    return { Width: Math.round(w), Height: Math.round(h) };
}

function assertExpectedRevision(draft: WorkflowDraftWithVisuals, input: ArtifactToolArgs): void {
    const rev = input.ExpectedRevision;
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev !== draft.Revision) {
        throw new Error(`Revision conflict: expected ${String(rev)}, current draft revision is ${draft.Revision}.`);
    }
}

function assertSafeKey(raw: unknown, label: string, requireSlug: boolean = false): string {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error(`${label} must be a non-empty string.`);
    const trimmed = raw.trim();
    if (UNSAFE_KEYS.has(trimmed)) throw new Error(`${label} "${trimmed}" is reserved.`);
    if (requireSlug && !SLUG_RE.test(trimmed)) {
        throw new Error(`${label} "${trimmed}" must be a lowercase slug (a-z, 0-9, -, _).`);
    }
    return trimmed;
}

function resolveCaseKey<T>(map: Record<string, T>, key: string): string | undefined {
    if (Object.hasOwn(map, key)) return key;
    const lower = key.toLowerCase();
    return Object.keys(map).find((k) => k.toLowerCase() === lower);
}

function cloneDraft(draft: WorkflowDraftWithVisuals): WorkflowDraftWithVisuals {
    return JSON.parse(JSON.stringify(draft)) as WorkflowDraftWithVisuals;
}

function ensureVisualContainers(draft: WorkflowDraftWithVisuals): {
    nodes: Record<string, WorkflowVisualNodeRow>;
    edges: Record<string, WorkflowVisualEdgeRow>;
    groups: Record<string, WorkflowVisualGroupRow>;
    annotations: Record<string, WorkflowVisualAnnotationRow>;
    settings: WorkflowVisualSettings;
} {
    if (!draft.VisualNodesByID) draft.VisualNodesByID = {};
    if (!draft.VisualEdgesByID) draft.VisualEdgesByID = {};
    if (!draft.VisualGroupsByID) draft.VisualGroupsByID = {};
    if (!draft.VisualAnnotationsByID) draft.VisualAnnotationsByID = {};
    if (!draft.VisualSettings) draft.VisualSettings = { SchemaVersion: 1 };
    return {
        nodes: draft.VisualNodesByID,
        edges: draft.VisualEdgesByID,
        groups: draft.VisualGroupsByID,
        annotations: draft.VisualAnnotationsByID,
        settings: draft.VisualSettings,
    };
}

function hasGroupCycle(
    groups: Record<string, WorkflowVisualGroupRow>,
    groupId: string,
    parentId: string | null | undefined
): boolean {
    let cursor = parentId ?? null;
    const seen = new Set<string>([groupId]);
    while (cursor) {
        if (seen.has(cursor)) return true;
        seen.add(cursor);
        cursor = groups[cursor]?.ParentGroupID ?? null;
    }
    return false;
}

/**
 * Executes one of the 9 guarded Workflow visual tools on a parsed Workflow draft (§4.3).
 */
export function ExecuteWorkflowVisualTool(
    toolName: string,
    input: ArtifactToolArgs,
    draft: WorkflowDraftWithVisuals,
    context?: ArtifactToolExecutionContext
): ArtifactToolResult {
    const auth = CheckWorkflowAgentManagerAuthority(context, true);
    if (!auth.Allowed) {
        return { success: false, data: null, errorMessage: auth.ErrorMessage };
    }

    try {
        assertExpectedRevision(draft, input);
        const next = cloneDraft(draft);
        const containers = ensureVisualContainers(next);

        switch (toolName) {
            case 'set_visual_geometry':
                return handleSetVisualGeometry(next, containers, input);
            case 'set_visual_edge':
                return handleSetVisualEdge(next, containers, input);
            case 'upsert_visual_group':
                return handleUpsertVisualGroup(next, containers, input);
            case 'remove_visual_group':
                return handleRemoveVisualGroup(next, containers, input);
            case 'upsert_visual_annotation':
                return handleUpsertVisualAnnotation(next, containers, input);
            case 'remove_visual_annotation':
                return handleRemoveVisualAnnotation(next, containers, input);
            case 'layout_workflow':
                return handleLayoutWorkflow(next, containers, input);
            case 'apply_workflow_theme':
                return handleApplyWorkflowTheme(next, containers, input);
            case 'import_flowchart':
                return handleImportFlowchart(next, containers, input);
            default:
                return { success: false, data: null, errorMessage: `Unsupported workflow visual tool "${toolName}".` };
        }
    } catch (error) {
        return {
            success: false,
            data: null,
            errorMessage: error instanceof Error ? error.message : 'Workflow visual edit failed.',
        };
    }
}

function handleSetVisualGeometry(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const requestedStep = assertSafeKey(input.StepID, 'StepID');
    const stepKey = resolveCaseKey(next.StepsByID, requestedStep);
    if (!stepKey) throw new Error(`Step "${requestedStep}" not found in workflow draft.`);

    const step: WorkflowDraftStep = next.StepsByID[stepKey];
    const current: WorkflowVisualNodeRow = { ...(containers.nodes[stepKey] ?? {}) };
    if (input.Position !== undefined) {
        const pt = parseFinitePoint(input.Position, 'Position');
        current.Position = pt;
        step.PositionX = pt.X;
        step.PositionY = pt.Y;
    }
    if (input.Size !== undefined) {
        const sz = parseFiniteSize(input.Size, 'Size');
        current.Size = sz;
        step.Width = sz.Width;
        step.Height = sz.Height;
    }
    if (input.GroupID !== undefined) {
        if (input.GroupID === null) {
            current.GroupID = null;
        } else {
            const gid = assertSafeKey(input.GroupID, 'GroupID');
            if (!Object.hasOwn(containers.groups, gid)) {
                throw new Error(`Group "${gid}" does not exist in workflow draft.`);
            }
            current.GroupID = gid;
        }
    }
    if (typeof input.Shape === 'string' && input.Shape.trim()) {
        current.Shape = input.Shape.trim() as DiagramShapeKind;
    }
    if (typeof input.Collapsed === 'boolean') {
        current.Collapsed = input.Collapsed;
    }
    if (typeof input.AccentToken === 'string' && input.AccentToken.trim()) {
        current.AccentToken = input.AccentToken.trim();
    }

    containers.nodes[stepKey] = current;
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, StepID: stepKey },
    };
}

function handleSetVisualEdge(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const requestedPath = assertSafeKey(input.PathID, 'PathID');
    const pathKey = resolveCaseKey(next.PathsByID, requestedPath);
    if (!pathKey) throw new Error(`Path "${requestedPath}" not found in workflow draft.`);

    const path: WorkflowDraftPath = next.PathsByID[pathKey];
    const current: WorkflowVisualEdgeRow = { ...(containers.edges[pathKey] ?? {}) };
    if (typeof input.Routing === 'string') {
        current.Routing = input.Routing as DiagramEdge['Routing'];
    }
    if (input.Waypoints !== undefined) {
        if (!Array.isArray(input.Waypoints)) throw new Error('Waypoints must be an array of points.');
        const pts = input.Waypoints.map((p, idx) => parseFinitePoint(p, `Waypoints[${idx}]`));
        current.Waypoints = pts;
        path.PathPoints = JSON.stringify(pts);
    }
    if (input.LabelPlacement === 'start' || input.LabelPlacement === 'center' || input.LabelPlacement === 'end') {
        current.LabelPlacement = input.LabelPlacement;
    }

    containers.edges[pathKey] = current;
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, PathID: pathKey },
    };
}

function handleUpsertVisualGroup(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const groupId = assertSafeKey(input.GroupID, 'GroupID', true);
    if (!isObjectRecord(input.Group)) throw new Error('Group object is required.');
    const kind = input.Group.Kind === 'swimlane' ? 'swimlane' : 'group';
    const label = typeof input.Group.Label === 'string' && input.Group.Label.trim() ? input.Group.Label.trim() : '';
    if (!label) throw new Error('Group.Label must be a non-empty string.');
    const position = parseFinitePoint(input.Group.Position, 'Group.Position');
    const size = parseFiniteSize(input.Group.Size, 'Group.Size');
    let parentGroupId: string | null | undefined = undefined;
    if (input.Group.ParentGroupID !== undefined) {
        if (input.Group.ParentGroupID === null) {
            parentGroupId = null;
        } else {
            const pid = assertSafeKey(input.Group.ParentGroupID, 'Group.ParentGroupID', true);
            if (!Object.hasOwn(containers.groups, pid)) throw new Error(`Parent group "${pid}" not found.`);
            if (hasGroupCycle(containers.groups, groupId, pid)) throw new Error(`Group "${groupId}" parent cycle detected.`);
            parentGroupId = pid;
        }
    }
    const orientation =
        input.Group.Orientation === 'horizontal' || input.Group.Orientation === 'vertical'
            ? input.Group.Orientation
            : undefined;
    const accentToken =
        typeof input.Group.AccentToken === 'string' && input.Group.AccentToken.trim()
            ? input.Group.AccentToken.trim()
            : undefined;

    containers.groups[groupId] = {
        ID: groupId,
        Kind: kind,
        Label: label,
        Position: position,
        Size: size,
        ...(parentGroupId !== undefined ? { ParentGroupID: parentGroupId } : {}),
        ...(orientation ? { Orientation: orientation } : {}),
        ...(accentToken ? { AccentToken: accentToken } : {}),
    };
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, GroupID: groupId },
    };
}

function handleRemoveVisualGroup(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const groupId = assertSafeKey(input.GroupID, 'GroupID');
    if (!Object.hasOwn(containers.groups, groupId)) {
        throw new Error(`Group "${groupId}" not found.`);
    }
    delete containers.groups[groupId];
    for (const node of Object.values(containers.nodes)) {
        if (node.GroupID === groupId) node.GroupID = null;
    }
    for (const group of Object.values(containers.groups)) {
        if (group.ParentGroupID === groupId) group.ParentGroupID = null;
    }
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, RemovedGroupID: groupId },
    };
}

function handleUpsertVisualAnnotation(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const annId = assertSafeKey(input.AnnotationID, 'AnnotationID', true);
    if (!isObjectRecord(input.Annotation)) throw new Error('Annotation object is required.');
    const kind =
        input.Annotation.Kind === 'callout' || input.Annotation.Kind === 'label' ? input.Annotation.Kind : 'sticky';
    const text = typeof input.Annotation.Text === 'string' ? input.Annotation.Text.trim() : '';
    if (!text) throw new Error('Annotation.Text must be a non-empty string.');
    const position = parseFinitePoint(input.Annotation.Position, 'Annotation.Position');
    const size = parseFiniteSize(input.Annotation.Size, 'Annotation.Size');

    let anchor: WorkflowVisualAnnotationAnchor | undefined;
    if (input.Annotation.Anchor !== undefined) {
        if (!isObjectRecord(input.Annotation.Anchor)) throw new Error('Annotation.Anchor must be an object.');
        const aKind = input.Annotation.Anchor.Kind;
        if (aKind === 'canvas') {
            anchor = { Kind: 'canvas', Point: parseFinitePoint(input.Annotation.Anchor.Point, 'Anchor.Point') };
        } else if (aKind === 'step' || aKind === 'path' || aKind === 'group' || aKind === 'annotation') {
            const elemId = assertSafeKey(input.Annotation.Anchor.ElementID, 'Anchor.ElementID');
            anchor = { Kind: aKind, ElementID: elemId };
        } else {
            throw new Error(`Unsupported annotation anchor kind "${String(aKind)}".`);
        }
    }

    containers.annotations[annId] = {
        ID: annId,
        Kind: kind,
        Text: text,
        Position: position,
        Size: size,
        ...(anchor ? { Anchor: anchor } : {}),
    };
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, AnnotationID: annId },
    };
}

function handleRemoveVisualAnnotation(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const annId = assertSafeKey(input.AnnotationID, 'AnnotationID');
    if (!Object.hasOwn(containers.annotations, annId)) {
        throw new Error(`Annotation "${annId}" not found.`);
    }
    delete containers.annotations[annId];
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, RemovedAnnotationID: annId },
    };
}

function handleLayoutWorkflow(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const direction: 'TB' | 'LR' = input.Direction === 'LR' ? 'LR' : input.Direction === 'TB' ? 'TB' : containers.settings.Direction ?? 'TB';
    const projected = ProjectWorkflowDraftToDiagram(next);
    const laidOut = AutoLayoutDiagramDocument(projected, {
        Direction: direction === 'LR' ? 'horizontal' : 'vertical',
    });

    const laidOutPositions = new Map<string, DiagramNode>();
    for (const node of laidOut.Nodes) {
        laidOutPositions.set(node.ID, node);
    }

    for (const [stepKey, step] of Object.entries(next.StepsByID)) {
        const placed = laidOutPositions.get(stepKey);
        if (!placed) continue;
        const pos: DiagramPoint = {
            X: Math.round(placed.Position.X / GRID_STEP_PX) * GRID_STEP_PX,
            Y: Math.round(placed.Position.Y / GRID_STEP_PX) * GRID_STEP_PX,
        };
        const sz: DiagramSize = {
            Width: Math.round(placed.Size.Width),
            Height: Math.round(placed.Size.Height),
        };
        step.PositionX = pos.X;
        step.PositionY = pos.Y;
        step.Width = sz.Width;
        step.Height = sz.Height;
        containers.nodes[stepKey] = {
            ...(containers.nodes[stepKey] ?? {}),
            Position: pos,
            Size: sz,
        };
    }

    containers.settings.Direction = direction;
    next.Revision += 1;
    return {
        success: true,
        data: {
            updatedContent: JSON.stringify(next),
            Revision: next.Revision,
            Direction: direction === 'LR' ? 'horizontal' : 'vertical',
            LayoutCount: Object.keys(next.StepsByID).length,
        },
    };
}

function handleApplyWorkflowTheme(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const appearance =
        input.Appearance === 'light' || input.Appearance === 'dark' || input.Appearance === 'system'
            ? input.Appearance
            : 'system';
    const theme: DiagramThemeBinding = {
        Appearance: appearance,
        ...(typeof input.BrandKitID === 'string' && input.BrandKitID.trim() ? { BrandKitID: input.BrandKitID.trim() } : {}),
        ...(typeof input.BrandKitVersionID === 'string' && input.BrandKitVersionID.trim()
            ? { BrandKitVersionID: input.BrandKitVersionID.trim() }
            : {}),
        ...(typeof input.PresetID === 'string' && input.PresetID.trim() ? { PresetID: input.PresetID.trim() } : {}),
    };
    containers.settings.Theme = theme;
    next.Revision += 1;
    return {
        success: true,
        data: { updatedContent: JSON.stringify(next), Revision: next.Revision, Theme: theme },
    };
}

function handleImportFlowchart(
    next: WorkflowDraftWithVisuals,
    containers: ReturnType<typeof ensureVisualContainers>,
    input: ArtifactToolArgs
): ArtifactToolResult {
    const source = typeof input.Source === 'string' ? input.Source : '';
    if (!source.trim()) throw new Error('Source payload is required for import_flowchart.');
    const encoding = input.SourceEncoding === 'base64' ? 'base64' : 'utf8';
    const archive = CreateDiagramArchiveAdapter();
    const payload: string | Uint8Array = encoding === 'base64' ? archive.DecodeBase64(source) : source;
    const format = typeof input.Format === 'string' ? (input.Format as DiagramFormatId) : undefined;
    const fileName = typeof input.FileName === 'string' ? input.FileName : undefined;

    const imported = ImportDiagram(payload, { Format: format, FileName: fileName, Archive: archive });
    const importedDoc = imported.Document;

    // Import visual groups & annotations into the workflow overlay; emit candidate unbound step/path proposals
    // without synthesizing executable expressions, actions, prompts, or live bindings (§5.3).
    const importedGroups: string[] = [];
    for (const group of importedDoc.Groups) {
        const slug = toSafeSlug(group.ID, 'group');
        containers.groups[slug] = {
            ID: slug,
            Kind: group.Kind === 'swimlane' ? 'swimlane' : 'group',
            Label: group.Label,
            Position: { X: Math.round(group.Position.X), Y: Math.round(group.Position.Y) },
            Size: { Width: Math.max(80, Math.round(group.Size.Width)), Height: Math.max(60, Math.round(group.Size.Height)) },
            ...(group.Orientation ? { Orientation: group.Orientation } : {}),
        };
        importedGroups.push(slug);
    }

    const importedAnnotations: string[] = [];
    for (const ann of importedDoc.Annotations ?? []) {
        const slug = toSafeSlug(ann.ID, 'note');
        containers.annotations[slug] = {
            ID: slug,
            Kind: ann.Kind,
            Text: ann.Text,
            Position: { X: Math.round(ann.Position.X), Y: Math.round(ann.Position.Y) },
            Size: { Width: Math.max(60, Math.round(ann.Size.Width)), Height: Math.max(40, Math.round(ann.Size.Height)) },
        };
        importedAnnotations.push(slug);
    }

    const candidateSteps = importedDoc.Nodes.map((n, index) => ({
        TempStepID: toSafeSlug(n.ID, `step-${index + 1}`),
        Label: n.Label,
        SuggestedKind: n.Kind,
        RequiresBinding: true,
        Position: { X: Math.round(n.Position.X), Y: Math.round(n.Position.Y) },
    }));
    const candidatePaths = importedDoc.Edges.map((e, index) => ({
        TempPathID: toSafeSlug(e.ID, `path-${index + 1}`),
        OriginTempStepID: toSafeSlug(e.SourceNodeID, 'step'),
        DestinationTempStepID: toSafeSlug(e.TargetNodeID, 'step'),
        Description: e.Label ?? undefined,
    }));

    next.Revision += 1;
    return {
        success: true,
        data: {
            updatedContent: JSON.stringify(next),
            Revision: next.Revision,
            SourceFormat: imported.Format,
            ImportedGroupIDs: importedGroups,
            ImportedAnnotationIDs: importedAnnotations,
            CandidateSteps: candidateSteps,
            CandidatePaths: candidatePaths,
            Warnings: imported.Warnings,
            Losses: imported.Losses,
            Note: 'Executable step bindings and conditions must be authored explicitly via Workflow draft operations; labels are preserved as descriptions only.',
        },
    };
}

function toSafeSlug(raw: string, fallback: string): string {
    const cleaned = raw
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 96);
    if (!cleaned || UNSAFE_KEYS.has(cleaned) || !/^[a-z0-9]/.test(cleaned)) {
        return fallback;
    }
    return cleaned;
}

function mapStepToShape(step: WorkflowDraftStep, visual?: WorkflowVisualNodeRow): DiagramShapeKind {
    if (visual?.Shape) return visual.Shape;
    if (step.StartingStep) return 'start-end';
    const typeLower = (step.StepType ?? '').toLowerCase();
    if (typeLower.includes('decision') || typeLower.includes('branch')) return 'decision';
    if (typeLower.includes('loop') || typeLower.includes('foreach') || typeLower.includes('while') || typeLower.includes('sub')) {
        return 'subprocess';
    }
    if (typeLower.includes('human') || typeLower.includes('wait')) return 'manual-operation';
    return 'process';
}

/**
 * Projects a validated `WorkflowDraftDocument` into a viewer-safe, reference-only
 * `DiagramDocument` (`SchemaVersion: 2`) for inherited Diagram inspection and export (§2.2, §4.3).
 * Strips prompts, conditions, mappings, bindings, payloads, and executable configuration.
 */
export function ProjectWorkflowDraftToDiagram(draft: WorkflowDraftWithVisuals): DiagramDocument {
    const direction = draft.VisualSettings?.Direction === 'LR' ? 'LR' : 'TB';
    const visualNodes = draft.VisualNodesByID ?? {};
    const visualEdges = draft.VisualEdgesByID ?? {};
    const visualGroups = draft.VisualGroupsByID ?? {};
    const visualAnnotations = draft.VisualAnnotationsByID ?? {};

    const stepEntries = Object.entries(draft.StepsByID).sort(([a], [b]) => a.localeCompare(b));
    const nodes: DiagramNode[] = stepEntries.map(([stepId, step], idx) => {
        const visual = visualNodes[stepId];
        const x = visual?.Position?.X ?? step.PositionX ?? 80 + (idx % 4) * 280;
        const y = visual?.Position?.Y ?? step.PositionY ?? 80 + Math.floor(idx / 4) * 140;
        const width = visual?.Size?.Width ?? step.Width ?? DEFAULT_STEP_WIDTH;
        const height = visual?.Size?.Height ?? step.Height ?? DEFAULT_STEP_HEIGHT;
        const groupId = visual?.GroupID && Object.hasOwn(visualGroups, visual.GroupID) ? visual.GroupID : undefined;
        return {
            ID: stepId,
            Kind: mapStepToShape(step, visual),
            Type: step.StepType,
            Label: (step.Name ?? '').trim() || stepId,
            Position: { X: x, Y: y },
            Size: { Width: width, Height: height },
            Ports: [
                { ID: `${stepId}:in`, Direction: 'input', Side: direction === 'LR' ? 'left' : 'top' },
                { ID: `${stepId}:out`, Direction: 'output', Side: direction === 'LR' ? 'right' : 'bottom' },
            ],
            ...(groupId ? { GroupID: groupId } : {}),
            ...(visual?.Collapsed !== undefined ? { Collapsed: visual.Collapsed } : {}),
            ...(visual?.AccentToken ? { AccentColor: visual.AccentToken } : {}),
            PageID: WORKFLOW_PAGE_ID,
            LayerID: WORKFLOW_LAYER_ID,
        };
    });

    const stepIdSet = new Set(stepEntries.map(([id]) => id));
    const edges: DiagramEdge[] = [];
    const sortedPaths = Object.entries(draft.PathsByID).sort(([a], [b]) => a.localeCompare(b));
    for (let i = 0; i < sortedPaths.length; i++) {
        const [pathId, path] = sortedPaths[i];
        if (!stepIdSet.has(path.OriginStepID) || !stepIdSet.has(path.DestinationStepID)) continue;
        const visual = visualEdges[pathId];
        // Safe label only — never expose executable Condition expressions in projected scenes (§2.7.2, §4.3).
        const safeLabel = path.Condition ? `Branch ${i + 1}` : undefined;
        edges.push({
            ID: pathId,
            SourceNodeID: path.OriginStepID,
            SourcePortID: `${path.OriginStepID}:out`,
            TargetNodeID: path.DestinationStepID,
            TargetPortID: `${path.DestinationStepID}:in`,
            ...(safeLabel ? { Label: safeLabel } : {}),
            ...(visual?.Routing ? { Routing: visual.Routing } : {}),
            ...(visual?.Waypoints ? { Waypoints: visual.Waypoints } : {}),
            PageID: WORKFLOW_PAGE_ID,
            LayerID: WORKFLOW_LAYER_ID,
        });
    }

    const groups: DiagramGroup[] = Object.values(visualGroups)
        .sort((a, b) => a.ID.localeCompare(b.ID))
        .map((g) => ({
            ID: g.ID,
            Kind: g.Kind,
            Label: g.Label,
            Position: g.Position,
            Size: g.Size,
            ...(g.ParentGroupID && Object.hasOwn(visualGroups, g.ParentGroupID) ? { ParentGroupID: g.ParentGroupID } : {}),
            ...(g.Orientation ? { Orientation: g.Orientation } : {}),
            ...(g.AccentToken ? { AccentColor: g.AccentToken } : {}),
            PageID: WORKFLOW_PAGE_ID,
            LayerID: WORKFLOW_LAYER_ID,
        }));

    const annotations: DiagramAnnotation[] = Object.values(visualAnnotations)
        .sort((a, b) => a.ID.localeCompare(b.ID))
        .map((a) => ({
            ID: a.ID,
            Kind: a.Kind,
            Text: a.Text,
            Position: a.Position,
            Size: a.Size,
            PageID: WORKFLOW_PAGE_ID,
            LayerID: WORKFLOW_LAYER_ID,
        }));

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: draft.Base.AgentID ?? 'workflow-draft',
        Title: (draft.Agent.Name ?? '').trim() || 'Workflow',
        Direction: direction === 'LR' ? 'horizontal' : 'vertical',
        DefaultRouting: 'orthogonal',
        GridSize: GRID_STEP_PX,
        Pages: [{ ID: WORKFLOW_PAGE_ID, Name: 'Flow', Order: 0 }],
        Layers: [{ ID: WORKFLOW_LAYER_ID, PageID: WORKFLOW_PAGE_ID, Name: 'Flow', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        Annotations: annotations,
        ...(draft.VisualSettings?.Theme ? { Theme: draft.VisualSettings.Theme } : {}),
    };
    return NormalizeDiagramDocument(rawDoc);
}

/**
 * Checks whether a Workflow suggestion replacement attempts to smuggle an executable
 * Workflow draft operation (forbidden by §4.3).
 */
export function ContainsExecutableWorkflowOperation(proposedReplacement: string): boolean {
    const trimmed = proposedReplacement.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        return false;
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
            if (!isObjectRecord(item)) continue;
            const opType = typeof item.Type === 'string' ? item.Type : typeof item.type === 'string' ? item.type : typeof item.tool === 'string' ? item.tool : '';
            if (EXECUTABLE_WORKFLOW_TOOL_NAMES.has(opType)) {
                return true;
            }
        }
    } catch {
        // Non-JSON prose replacement is not an executable operation
    }
    return false;
}
