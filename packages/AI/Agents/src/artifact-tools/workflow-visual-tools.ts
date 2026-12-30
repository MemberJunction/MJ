/**
 * @fileoverview Guarded Workflow visual commands and safe Workflow-to-Diagram projection
 * for `WorkflowToolLibrary` (§2.5.1, §4.1–4.3).
 *
 * All mutating visual commands require an authenticated `Agent Manager` caller with
 * draft edit access (`context.isEditor === true`, `context.agentName === 'Agent Manager'`,
 * and matching trusted metadata ID `E1691AE0-00BB-4414-A74D-F7F36D348A06`), and delegate
 * every write to the single canonical L0 writer (`ApplyWorkflowVisualOperation(s)` in
 * `@memberjunction/workflow-studio-core/diagram`) so Studio and Agent Manager never diverge (F-9).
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
    CheckDiagramColor,
    ResolveConcreteColor,
    ResolveDiagramExportTheme,
    type DiagramDocument,
    type DiagramPoint,
    type DiagramSize,
} from '@memberjunction/diagram-core';
import {
    ImportDiagram,
    type DiagramFormatId,
} from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
    ResolveWorkflowVisualKey,
    WORKFLOW_VISUAL_ANNOTATION_KINDS,
    WORKFLOW_VISUAL_ANNOTATION_TONES,
    WORKFLOW_VISUAL_APPEARANCES,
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
    type WorkflowVisualOperation,
} from '@memberjunction/workflow-studio-core';
import {
    ApplyWorkflowVisualOperation,
    ApplyWorkflowVisualOperations,
    ConvertDiagramToWorkflowCandidate,
    ProjectWorkflowToDiagram,
    ResolveWorkflowDirection,
} from '@memberjunction/workflow-studio-core/diagram';
import { ResolveGovernedBrandKitTheme } from './diagram-edit-tools';

/** Canonical `MJ: AI Agents` UUID for Agent Manager (`metadata/agents/.agent-manager.json`). */
export const AGENT_MANAGER_METADATA_ID = 'E1691AE0-00BB-4414-A74D-F7F36D348A06';

/** Executable Workflow tool names forbidden inside visual suggestion proposals (§4.3). */
export const EXECUTABLE_WORKFLOW_TOOL_NAMES: ReadonlySet<string> = new Set([
    'add_step', 'update_step', 'remove_step', 'connect_steps', 'update_path', 'remove_path',
    'set_trigger', 'remove_trigger', 'set_mapping', 'set_fixture', 'set_agent_fields',
]);

/** Backwards-compatible alias for `WorkflowDraftDocument` carrying optional lifted visual roots (§2.5.1). */
export interface WorkflowDraftWithVisuals extends WorkflowDraftDocument {}

/** Result of checking Agent Manager co-authoring authority on a Workflow draft. */
export interface WorkflowAgentManagerAuthResult {
    Allowed: boolean;
    ErrorMessage?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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
    requireEditFlag: boolean = true,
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
    if (!context.agentId || !UUIDsEqual(context.agentId, AGENT_MANAGER_METADATA_ID)) {
        return {
            Allowed: false,
            ErrorMessage: 'Agent identity mismatch: workflow co-authoring requires the trusted Agent Manager agent ID.',
        };
    }
    return { Allowed: true };
}

const WORKFLOW_VISUAL_IMPORT_FORMATS = ['vsdx', 'drawio', 'lucid', 'mermaid', 'svg', 'json'] as const;
const WORKFLOW_VISUAL_SOURCE_ENCODINGS = ['utf8', 'base64'] as const;

const WORKFLOW_VISUAL_SHAPE_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_NODE_SHAPES);
const WORKFLOW_VISUAL_EDGE_ROUTING_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_EDGE_ROUTINGS);
const WORKFLOW_VISUAL_LABEL_PLACEMENT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_LABEL_PLACEMENTS);
const WORKFLOW_VISUAL_GROUP_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_KINDS);
const WORKFLOW_VISUAL_GROUP_ORIENTATION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_ORIENTATIONS);
const WORKFLOW_VISUAL_ANNOTATION_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_KINDS);
const WORKFLOW_VISUAL_ANNOTATION_TONE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_TONES);
const WORKFLOW_VISUAL_DIRECTION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_DIRECTIONS);
const WORKFLOW_VISUAL_APPEARANCE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_APPEARANCES);
const WORKFLOW_VISUAL_IMPORT_FORMAT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_IMPORT_FORMATS);
const WORKFLOW_VISUAL_SOURCE_ENCODING_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_SOURCE_ENCODINGS);

/** Returns the 9 closed, classified Workflow visual tool definitions (§4.3). */
export function GetWorkflowVisualToolDefinitions(): ArtifactToolDefinition[] {
    const pointSchema: ArtifactToolArgs = {
        type: 'object',
        properties: { X: { type: 'number' }, Y: { type: 'number' } },
        required: ['X', 'Y'],
        additionalProperties: false,
    };
    const sizeSchema: ArtifactToolArgs = {
        type: 'object',
        properties: { Width: { type: 'number', minimum: 16 }, Height: { type: 'number', minimum: 16 } },
        required: ['Width', 'Height'],
        additionalProperties: false,
    };
    const strProp: ArtifactToolArgs = { type: 'string' };
    const visualTool = (
        name: string,
        description: string,
        properties: ArtifactToolArgs,
        requiredExtra: string[] = [],
    ): ArtifactToolDefinition => ({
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
        visualTool(
            'set_visual_geometry',
            'Updates visual position, size, group membership, shape, or accent token for an existing workflow step.',
            {
                StepID: strProp,
                Position: pointSchema,
                Size: sizeSchema,
                GroupID: { type: ['string', 'null'] },
                Shape: { type: 'string', enum: [...WORKFLOW_VISUAL_NODE_SHAPES] },
                Collapsed: { type: 'boolean' },
                AccentToken: strProp,
            },
            ['StepID'],
        ),
        visualTool(
            'set_visual_edge',
            'Updates visual routing, waypoints, or label placement for an existing workflow path.',
            {
                PathID: strProp,
                Routing: { type: 'string', enum: [...WORKFLOW_VISUAL_EDGE_ROUTINGS] },
                Waypoints: { type: 'array', items: pointSchema },
                LabelPlacement: { type: 'string', enum: [...WORKFLOW_VISUAL_LABEL_PLACEMENTS] },
            },
            ['PathID'],
        ),
        visualTool(
            'upsert_visual_group',
            'Creates or updates a visual phase or swimlane group overlay on the workflow canvas.',
            {
                GroupID: strProp,
                Group: {
                    type: 'object',
                    properties: {
                        Kind: { type: 'string', enum: [...WORKFLOW_VISUAL_GROUP_KINDS] },
                        Label: strProp,
                        Position: pointSchema,
                        Size: sizeSchema,
                        ParentGroupID: { type: ['string', 'null'] },
                        Orientation: { type: 'string', enum: [...WORKFLOW_VISUAL_GROUP_ORIENTATIONS] },
                        AccentToken: strProp,
                    },
                    required: ['Kind', 'Label', 'Position', 'Size'],
                    additionalProperties: false,
                },
            },
            ['GroupID', 'Group'],
        ),
        visualTool(
            'remove_visual_group',
            'Removes a visual group overlay from the workflow canvas and clears member references.',
            { GroupID: strProp },
            ['GroupID'],
        ),
        visualTool(
            'upsert_visual_annotation',
            'Creates or updates a visual sticky note, callout, or label annotation on the workflow canvas.',
            {
                AnnotationID: strProp,
                Annotation: {
                    type: 'object',
                    properties: {
                        Kind: { type: 'string', enum: [...WORKFLOW_VISUAL_ANNOTATION_KINDS] },
                        Text: strProp,
                        Position: pointSchema,
                        Size: sizeSchema,
                        Anchor: { type: 'object' },
                        Tone: { type: 'string', enum: [...WORKFLOW_VISUAL_ANNOTATION_TONES] },
                        AccentToken: strProp,
                    },
                    required: ['Kind', 'Text', 'Position', 'Size'],
                    additionalProperties: false,
                },
            },
            ['AnnotationID', 'Annotation'],
        ),
        visualTool(
            'remove_visual_annotation',
            'Removes a visual annotation overlay from the workflow canvas.',
            { AnnotationID: strProp },
            ['AnnotationID'],
        ),
        visualTool(
            'layout_workflow',
            'Computes deterministic hierarchical layout (TB or LR) for all workflow steps in one revision.',
            { Direction: { type: 'string', enum: [...WORKFLOW_VISUAL_DIRECTIONS] } },
        ),
        visualTool(
            'apply_workflow_theme',
            'Binds a Brand Kit, preset, or appearance setting to the workflow visual overlay.',
            {
                BrandKitID: strProp,
                BrandKitVersionID: strProp,
                PresetID: strProp,
                Appearance: { type: 'string', enum: [...WORKFLOW_VISUAL_APPEARANCES] },
            },
        ),
        visualTool(
            'import_flowchart',
            'Validates and converts an imported flowchart (.vsdx, .drawio, .lucid, Mermaid, SVG, JSON) into visual overlay groups/annotations and unbound candidate step proposals without inferring executable bindings.',
            {
                Format: { type: 'string', enum: [...WORKFLOW_VISUAL_IMPORT_FORMATS] },
                Source: { type: 'string', description: 'Inline text or base64-encoded binary diagram payload.' },
                SourceEncoding: { type: 'string', enum: [...WORKFLOW_VISUAL_SOURCE_ENCODINGS] },
                FileName: strProp,
                PageID: strProp,
            },
            ['Source'],
        ),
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
    return { X: x, Y: y };
}

function parseFiniteSize(raw: unknown, label: string): DiagramSize {
    if (!isObjectRecord(raw)) throw new Error(`${label} must be an object with positive finite Width and Height.`);
    const w = raw.Width;
    const h = raw.Height;
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
        throw new Error(`${label} requires positive finite Width and Height.`);
    }
    return { Width: w, Height: h };
}

function assertExpectedRevision(draft: WorkflowDraftDocument, input: ArtifactToolArgs): number {
    const rev = input.ExpectedRevision;
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev !== draft.Revision) {
        throw new Error(`Revision conflict: expected ${String(rev)}, current draft revision is ${draft.Revision}.`);
    }
    return rev;
}

function assertSafeKey(raw: unknown, label: string, requireSlug: boolean = false): string {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error(`${label} must be a non-empty string.`);
    const trimmed = raw.trim();
    if (UNSAFE_KEYS.has(trimmed) || /[\x00-\x1f]/.test(trimmed)) throw new Error(`${label} "${trimmed}" is reserved or invalid.`);
    if (requireSlug && !SLUG_RE.test(trimmed)) {
        throw new Error(`${label} "${trimmed}" must be a lowercase slug (a-z, 0-9, -, _).`);
    }
    return trimmed;
}

function assertEnumValue<T extends string>(
    raw: unknown,
    allowed: readonly T[],
    allowedSet: ReadonlySet<string>,
    label: string,
): T {
    if (typeof raw !== 'string' || !allowedSet.has(raw.trim())) {
        throw new Error(`Invalid ${label} ${JSON.stringify(raw)}. Allowed values: ${allowed.join(', ')}.`);
    }
    return raw.trim() as T;
}

function assertValidAccentToken(raw: unknown, label: string): string {
    if (typeof raw !== 'string' || !raw.trim()) {
        throw new Error(`${label} must be a non-empty CSS color or var(--mj-...) token.`);
    }
    const trimmed = raw.trim();
    CheckDiagramColor(trimmed, label);
    const defaultTheme = ResolveDiagramExportTheme({ Appearance: 'light' });
    // Fail closed on unresolved CSS variables (e.g. var(--unknown)) or currentColor so SVG/PDF exports never fail.
    ResolveConcreteColor(trimmed, defaultTheme.Appearance, defaultTheme.CssTokens, defaultTheme.Surface, label);
    return trimmed;
}

/**
 * Executes one of the 9 guarded Workflow visual tools on a parsed Workflow draft (§4.3),
 * delegating every write to `ApplyWorkflowVisualOperation(s)` so Agent Manager and Studio
 * share the exact same single geometry writer, validation, and revision rules (F-9).
 */
export async function ExecuteWorkflowVisualTool(
    toolName: string,
    input: ArtifactToolArgs,
    draft: WorkflowDraftDocument,
    context?: ArtifactToolExecutionContext,
): Promise<ArtifactToolResult> {
    const auth = CheckWorkflowAgentManagerAuthority(context, true);
    if (!auth.Allowed) {
        return { success: false, data: null, errorMessage: auth.ErrorMessage };
    }

    try {
        const expectedRevision = assertExpectedRevision(draft, input);

        let result: ArtifactToolResult;
        switch (toolName) {
            case 'set_visual_geometry':
                result = handleSetVisualGeometry(draft, expectedRevision, input);
                break;
            case 'set_visual_edge':
                result = handleSetVisualEdge(draft, expectedRevision, input);
                break;
            case 'upsert_visual_group':
                result = handleUpsertVisualGroup(draft, expectedRevision, input);
                break;
            case 'remove_visual_group':
                result = handleRemoveVisualGroup(draft, expectedRevision, input);
                break;
            case 'upsert_visual_annotation':
                result = handleUpsertVisualAnnotation(draft, expectedRevision, input);
                break;
            case 'remove_visual_annotation':
                result = handleRemoveVisualAnnotation(draft, expectedRevision, input);
                break;
            case 'layout_workflow':
                result = handleLayoutWorkflow(draft, expectedRevision, input);
                break;
            case 'apply_workflow_theme':
                result = await handleApplyWorkflowTheme(draft, expectedRevision, input, context);
                break;
            case 'import_flowchart':
                result = handleImportFlowchart(draft, expectedRevision, input);
                break;
            default:
                return { success: false, data: null, errorMessage: `Unsupported workflow visual tool "${toolName}".` };
        }
        if (result.success && isObjectRecord(result.data) && typeof result.data.updatedContent === 'string') {
            // Verify the mutated draft projects to a schema-valid DiagramDocument before saving (§4.3).
            const parsedNext = JSON.parse(result.data.updatedContent) as WorkflowDraftDocument;
            ProjectWorkflowDraftToDiagram(parsedNext);
        }
        return result;
    } catch (error) {
        return {
            success: false,
            data: null,
            errorMessage: error instanceof Error ? error.message : 'Workflow visual edit failed.',
        };
    }
}

function handleSetVisualGeometry(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const requestedStep = assertSafeKey(input.StepID, 'StepID');
    const stepKey = ResolveWorkflowVisualKey(draft.StepsByID, requestedStep);
    if (!stepKey) throw new Error(`Step "${requestedStep}" not found in workflow draft.`);

    const geometry: WorkflowNodeGeometryPatch = {};
    if (input.Position !== undefined) {
        geometry.Position = parseFinitePoint(input.Position, 'Position');
    }
    if (input.Size !== undefined) {
        geometry.Size = parseFiniteSize(input.Size, 'Size');
    }
    if (input.GroupID !== undefined) {
        geometry.GroupID = input.GroupID === null ? null : assertSafeKey(input.GroupID, 'GroupID');
    }
    if (input.Shape !== undefined) {
        geometry.Shape = assertEnumValue(input.Shape, WORKFLOW_VISUAL_NODE_SHAPES, WORKFLOW_VISUAL_SHAPE_KIND_SET, 'Shape');
    }
    if (input.Collapsed !== undefined) {
        if (typeof input.Collapsed !== 'boolean') throw new Error('Collapsed must be a boolean.');
        geometry.Collapsed = input.Collapsed;
    }
    if (input.AccentToken !== undefined) {
        geometry.AccentToken = assertValidAccentToken(input.AccentToken, 'AccentToken');
    }

    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'set_visual_geometry',
        StepID: stepKey,
        Geometry: geometry,
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, StepID: stepKey },
    };
}

function handleSetVisualEdge(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const requestedPath = assertSafeKey(input.PathID, 'PathID');
    const pathKey = ResolveWorkflowVisualKey(draft.PathsByID, requestedPath);
    if (!pathKey) throw new Error(`Path "${requestedPath}" not found in workflow draft.`);

    const geometry: WorkflowEdgeGeometryPatch = {};
    if (input.Routing !== undefined) {
        geometry.Routing = assertEnumValue(input.Routing, WORKFLOW_VISUAL_EDGE_ROUTINGS, WORKFLOW_VISUAL_EDGE_ROUTING_SET, 'Routing');
    }
    if (input.Waypoints !== undefined) {
        if (!Array.isArray(input.Waypoints)) throw new Error('Waypoints must be an array of points.');
        const pts = input.Waypoints.map((p, idx) => parseFinitePoint(p, `Waypoints[${idx}]`));
        geometry.Waypoints = pts.length === 0 ? null : pts;
    }
    if (input.LabelPlacement !== undefined) {
        geometry.LabelPlacement = assertEnumValue(
            input.LabelPlacement,
            WORKFLOW_VISUAL_LABEL_PLACEMENTS,
            WORKFLOW_VISUAL_LABEL_PLACEMENT_SET,
            'LabelPlacement',
        );
    }

    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'set_visual_edge',
        PathID: pathKey,
        Geometry: geometry,
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, PathID: pathKey },
    };
}

function handleUpsertVisualGroup(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const groupId = assertSafeKey(input.GroupID, 'GroupID', true);
    if (!isObjectRecord(input.Group)) throw new Error('Group object is required.');
    const kind = assertEnumValue(input.Group.Kind, WORKFLOW_VISUAL_GROUP_KINDS, WORKFLOW_VISUAL_GROUP_KIND_SET, 'Group.Kind');
    const label = typeof input.Group.Label === 'string' && input.Group.Label.trim() ? input.Group.Label.trim() : '';
    if (!label) throw new Error('Group.Label must be a non-empty string.');
    const position = parseFinitePoint(input.Group.Position, 'Group.Position');
    const size = parseFiniteSize(input.Group.Size, 'Group.Size');
    const parentGroupId =
        input.Group.ParentGroupID === undefined
            ? undefined
            : input.Group.ParentGroupID === null
              ? null
              : assertSafeKey(input.Group.ParentGroupID, 'Group.ParentGroupID', true);
    const orientation =
        input.Group.Orientation !== undefined
            ? assertEnumValue(
                  input.Group.Orientation,
                  WORKFLOW_VISUAL_GROUP_ORIENTATIONS,
                  WORKFLOW_VISUAL_GROUP_ORIENTATION_SET,
                  'Group.Orientation',
              )
            : undefined;
    const accentToken =
        input.Group.AccentToken !== undefined
            ? assertValidAccentToken(input.Group.AccentToken, 'Group.AccentToken')
            : undefined;

    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'upsert_visual_group',
        GroupID: groupId,
        Group: {
            Kind: kind,
            Label: label,
            Position: position,
            Size: size,
            ...(parentGroupId !== undefined ? { ParentGroupID: parentGroupId } : {}),
            ...(orientation ? { Orientation: orientation } : {}),
            ...(accentToken ? { AccentToken: accentToken } : {}),
        },
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, GroupID: groupId },
    };
}

function handleRemoveVisualGroup(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const groupId = assertSafeKey(input.GroupID, 'GroupID');
    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'remove_visual_group',
        GroupID: groupId,
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, RemovedGroupID: groupId },
    };
}

function handleUpsertVisualAnnotation(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const annId = assertSafeKey(input.AnnotationID, 'AnnotationID', true);
    if (!isObjectRecord(input.Annotation)) throw new Error('Annotation object is required.');
    const kind = assertEnumValue(
        input.Annotation.Kind,
        WORKFLOW_VISUAL_ANNOTATION_KINDS,
        WORKFLOW_VISUAL_ANNOTATION_KIND_SET,
        'Annotation.Kind',
    );
    const text = typeof input.Annotation.Text === 'string' ? input.Annotation.Text.trim() : '';
    if (!text) throw new Error('Annotation.Text must be a non-empty string.');
    const position = parseFinitePoint(input.Annotation.Position, 'Annotation.Position');
    const size = parseFiniteSize(input.Annotation.Size, 'Annotation.Size');
    const tone =
        input.Annotation.Tone !== undefined
            ? assertEnumValue(
                  input.Annotation.Tone,
                  WORKFLOW_VISUAL_ANNOTATION_TONES,
                  WORKFLOW_VISUAL_ANNOTATION_TONE_SET,
                  'Annotation.Tone',
              )
            : undefined;
    const accentToken =
        input.Annotation.AccentToken !== undefined
            ? assertValidAccentToken(input.Annotation.AccentToken, 'Annotation.AccentToken')
            : undefined;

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

    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'upsert_visual_annotation',
        AnnotationID: annId,
        Annotation: {
            Kind: kind,
            Text: text,
            Position: position,
            Size: size,
            ...(anchor ? { Anchor: anchor } : {}),
            ...(tone ? { Tone: tone } : {}),
            ...(accentToken ? { AccentToken: accentToken } : {}),
        },
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, AnnotationID: annId },
    };
}

function handleRemoveVisualAnnotation(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const annId = assertSafeKey(input.AnnotationID, 'AnnotationID');
    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'remove_visual_annotation',
        AnnotationID: annId,
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, RemovedAnnotationID: annId },
    };
}

function handleLayoutWorkflow(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const direction =
        input.Direction !== undefined
            ? assertEnumValue(input.Direction, WORKFLOW_VISUAL_DIRECTIONS, WORKFLOW_VISUAL_DIRECTION_SET, 'Direction')
            : ResolveWorkflowDirection(draft);

    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'layout_workflow',
        Direction: direction,
    });
    return {
        success: true,
        data: {
            updatedContent: JSON.stringify(updated),
            Revision: updated.Revision,
            Direction: direction === 'LR' ? 'horizontal' : 'vertical',
            LayoutCount: Object.keys(updated.StepsByID).length,
        },
    };
}

async function handleApplyWorkflowTheme(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
    context?: ArtifactToolExecutionContext,
): Promise<ArtifactToolResult> {
    const appearance =
        input.Appearance !== undefined
            ? assertEnumValue(input.Appearance, WORKFLOW_VISUAL_APPEARANCES, WORKFLOW_VISUAL_APPEARANCE_SET, 'Appearance')
            : 'system';
    const brandKitId = input.BrandKitID !== undefined ? assertSafeKey(input.BrandKitID, 'BrandKitID') : undefined;
    const brandKitVersionId =
        input.BrandKitVersionID !== undefined ? assertSafeKey(input.BrandKitVersionID, 'BrandKitVersionID') : undefined;
    const presetId = input.PresetID !== undefined ? assertSafeKey(input.PresetID, 'PresetID') : undefined;
    const theme = await ResolveGovernedBrandKitTheme({
        Appearance: appearance,
        BrandKitID: brandKitId,
        BrandKitVersionID: brandKitVersionId,
        PresetID: presetId,
        Context: context,
    });
    const updated = ApplyWorkflowVisualOperation(draft, {
        ExpectedRevision: expectedRevision,
        Type: 'apply_workflow_theme',
        Theme: theme,
    });
    return {
        success: true,
        data: { updatedContent: JSON.stringify(updated), Revision: updated.Revision, Theme: theme },
    };
}

function handleImportFlowchart(
    draft: WorkflowDraftDocument,
    expectedRevision: number,
    input: ArtifactToolArgs,
): ArtifactToolResult {
    const source = typeof input.Source === 'string' ? input.Source : '';
    if (!source.trim()) throw new Error('Source payload is required for import_flowchart.');
    const encoding =
        input.SourceEncoding !== undefined
            ? assertEnumValue(
                  input.SourceEncoding,
                  WORKFLOW_VISUAL_SOURCE_ENCODINGS,
                  WORKFLOW_VISUAL_SOURCE_ENCODING_SET,
                  'SourceEncoding',
              )
            : 'utf8';
    const archive = CreateDiagramArchiveAdapter();
    const payload: string | Uint8Array = encoding === 'base64' ? archive.DecodeBase64(source) : source;
    const format: DiagramFormatId | undefined =
        input.Format !== undefined
            ? assertEnumValue(input.Format, WORKFLOW_VISUAL_IMPORT_FORMATS, WORKFLOW_VISUAL_IMPORT_FORMAT_SET, 'Format')
            : undefined;
    const fileName = typeof input.FileName === 'string' ? input.FileName : undefined;
    const pageId = typeof input.PageID === 'string' && input.PageID.trim() ? input.PageID.trim() : undefined;

    const imported = ImportDiagram(payload, { Format: format, FileName: fileName, Archive: archive });
    const converted = ConvertDiagramToWorkflowCandidate(imported.Document, {
        TargetDraft: draft,
        PageID: pageId,
    });
    if (!converted.Success) {
        return {
            success: false,
            data: {
                SourceFormat: imported.Format,
                SelectedPageID: converted.SelectedPageID,
                Errors: converted.Errors,
                Warnings: [...imported.Warnings, ...converted.Warnings],
                Losses: [...imported.Losses, ...converted.Losses],
            },
            errorMessage:
                converted.Errors.map((e) => e.Message).join(' ') || 'Flowchart topology is not convertible to a workflow draft.',
        };
    }

    // Apply ONLY non-functional visual groups/annotations to the draft via the canonical batch writer;
    // executable step & path candidates and per-step visual geometry (Shape, GroupID, Position, Size)
    // are returned sequentially restamped from the post-import revision so replaying them verbatim succeeds (F-8).
    const importedGroups: string[] = [];
    const importedAnnotations: string[] = [];
    const containerOps: WorkflowVisualOperation[] = [];
    const deferredVisualOps: WorkflowVisualOperation[] = [];

    for (const op of converted.VisualOperations) {
        if (op.Type === 'upsert_visual_group') {
            containerOps.push({ ...op, ExpectedRevision: expectedRevision });
            importedGroups.push(op.GroupID);
        } else if (op.Type === 'upsert_visual_annotation') {
            containerOps.push({ ...op, ExpectedRevision: expectedRevision });
            importedAnnotations.push(op.AnnotationID);
        } else {
            deferredVisualOps.push(op);
        }
    }

    let updated =
        containerOps.length > 0
            ? ApplyWorkflowVisualOperations(draft, containerOps, { AtomicBatch: true })
            : (JSON.parse(JSON.stringify(draft)) as WorkflowDraftDocument);
    if (updated.Revision === draft.Revision) {
        // import_flowchart is a mutating workflow tool that always records an import revision boundary;
        // restamping returned StepOperations/PathOperations/VisualOperations from updated.Revision keeps replay valid (F-8).
        updated = { ...updated, Revision: draft.Revision + 1 };
    }

    // Restamp StepOperations -> PathOperations -> deferred VisualOperations (set_visual_geometry)
    // starting at updated.Revision so replaying them verbatim never hits Stale workflow revision (F-8).
    let nextRevision = updated.Revision;
    const stepOperations = converted.StepOperations.map((op) => ({
        ...op,
        ExpectedRevision: nextRevision++,
    }));
    const pathOperations = converted.PathOperations.map((op) => ({
        ...op,
        ExpectedRevision: nextRevision++,
    }));
    const visualOperations = deferredVisualOps.map((op) => ({
        ...op,
        ExpectedRevision: nextRevision++,
    }));

    return {
        success: true,
        data: {
            updatedContent: JSON.stringify(updated),
            Revision: updated.Revision,
            SourceFormat: imported.Format,
            SelectedPageID: converted.SelectedPageID,
            ImportedGroupIDs: importedGroups,
            ImportedAnnotationIDs: importedAnnotations,
            CandidateSteps: converted.CandidateSteps,
            CandidatePaths: converted.CandidatePaths,
            UnresolvedBindings: converted.UnresolvedBindings,
            StepOperations: stepOperations,
            PathOperations: pathOperations,
            VisualOperations: visualOperations,
            Warnings: [...imported.Warnings, ...converted.Warnings],
            Losses: [...imported.Losses, ...converted.Losses],
            Note: 'Executable step bindings and branch conditions must be authored explicitly via Workflow draft operations; replay StepOperations, PathOperations, then VisualOperations in order to preserve phase membership and source shapes. No publication or live execution occurred.',
        },
    };
}

/**
 * Projects a validated `WorkflowDraftDocument` into a viewer-safe, reference-only
 * `DiagramDocument` (`SchemaVersion: 2`) for inherited Diagram inspection and export (§2.2, §4.3).
 * Delegates directly to L0 `ProjectWorkflowToDiagram` with `SafeLabelsOnly: true`.
 */
export function ProjectWorkflowDraftToDiagram(draft: WorkflowDraftDocument): DiagramDocument {
    return ProjectWorkflowToDiagram(draft, { SafeLabelsOnly: true });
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
            const opType =
                typeof item.Type === 'string'
                    ? item.Type
                    : typeof item.type === 'string'
                      ? item.type
                      : typeof item.tool === 'string'
                        ? item.tool
                        : '';
            if (EXECUTABLE_WORKFLOW_TOOL_NAMES.has(opType)) {
                return true;
            }
        }
    } catch {
        // Non-JSON prose replacement is not an executable operation
    }
    return false;
}
