/**
 * Pure L0 deterministic projection and strict verification for frozen Diagram and Workflow
 * embeds (`ProjectDiagramForFreeze`, `ValidateProjectedFrozenDiagramScene`, and
 * `RenderProjectedFrozenSceneToSvg`) per §2.7.2–2.7.4.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 * Guarantees that frozen snapshots contain ONLY concrete geometry, resolved literal styles,
 * allowlisted plain labels, and constant `'Restricted card'` masks — never live KPI values,
 * card source identifiers, or executable Workflow prompts/mappings/conditions/configuration.
 */

import {
    AssertConcreteCssColor,
    AutoLayoutDiagramDocument,
    BuildDiagramScene,
    CompareDiagramOrder,
    DiagramIdMap,
    DiagramIdsEqual,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    ResolveDiagramExportTheme,
    ValidateDiagramDocument,
    ValidateDiagramFontStack,
    type DiagramAppearance,
    type DiagramBadge,
    type DiagramBrandThemeInput,
    type DiagramCard,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeLineStyle,
    type DiagramGroup,
    type DiagramLayoutDirection,
    type DiagramNode,
    type DiagramPage,
    type DiagramPoint,
    type DiagramRect,
    type DiagramScene,
    type DiagramSceneMarker,
    type DiagramScenePath,
    type DiagramSceneTextRun,
    type DiagramShapeKind,
} from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument, WorkflowDraftPath, WorkflowDraftStep } from '@memberjunction/workflow-studio-core';
import { NormalizeUuid, UuidsEqual } from '../common/uuid.js';

/** Current closed schema version for frozen diagram/workflow scenes (§2.7.2). */
export const FROZEN_DIAGRAM_SCENE_SCHEMA_VERSION = 1; // Wire schema integer 1 per §2.7.2.
/** Canonical page identifier for Workflow visual projections (§2.5.1, §2.7.2). */
export const WORKFLOW_CANONICAL_PAGE_ID = 'flow';
/** Maximum allowed character length for any single projected plain label. */
export const MAX_FROZEN_SCENE_LABEL_CHARS = 240; // Caps individual labels in signed snapshots to bound payload size.
/** Maximum allowed UTF-8 payload ceiling for a frozen scene JSON string (512 KiB, §2.7.2). */
export const MAX_FROZEN_SCENE_BYTES = 512 * 1024; // 512 KiB UTF-8 ceiling matching Resolver & §2.7.2.

const COORD_ROUNDING_FACTOR = 100; // Two decimal places prevent floating-point drift in canonical signatures.
const DEFAULT_WORKFLOW_STEP_WIDTH_PX = 240; // Fallback width (px) when a workflow step has no persisted geometry.
const DEFAULT_WORKFLOW_STEP_HEIGHT_PX = 84; // Fallback height (px) when a workflow step has no persisted geometry.
const MAX_JSON_DUPLICATE_CHECK_DEPTH = 64; // Bounds recursive JSON duplicate-key scanner against deep inputs.

/** Authoritative protected leaf types covered by `ProjectDiagramForFreeze`. */
export type ProtectedDiagramLeafType = 'Diagram' | 'Workflow';

/** Resolved server identity supplied to `ProjectDiagramForFreeze`. */
export interface DiagramFreezeIdentity {
    SourceType: ProtectedDiagramLeafType;
    SourceArtifactID: string;
    SourceVersionID: string;
    PageID?: string | null;
    Appearance?: DiagramAppearance;
    BrandTheme?: DiagramBrandThemeInput;
    Title?: string;
}

/** Concrete literal style summary stored inside a projected frozen scene. */
export interface ProjectedFrozenSceneTheme {
    Appearance: DiagramAppearance;
    Background: string;
    Surface: string;
    SurfaceCard: string;
    Border: string;
    BorderStrong: string;
    TextPrimary: string;
    TextSecondary: string;
    Accent: string;
    EdgeStroke: string;
    HeadingFont: string;
    BodyFont: string;
}

/** Constant card mask geometry — zero source IDs, parameters, entity/query names, or values (§2.7.2). */
export interface ProjectedFrozenCardMask {
    SceneElementID: string;
    OwnerKind: 'node' | 'annotation';
    Bounds: DiagramRect;
    Label: typeof RESTRICTED_CARD_PLACEHOLDER_LABEL;
    Fill: string;
    Border: string;
    TextColor: string;
    BorderRadius: number;
    PlaceholderRuns: readonly DiagramSceneTextRun[];
}

export interface ProjectedFrozenSceneGroup {
    SceneID: string;
    Kind: DiagramGroup['Kind'];
    Label: string;
    Bounds: DiagramRect;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
}

export interface ProjectedFrozenSceneNode {
    SceneID: string;
    Kind: DiagramShapeKind;
    Label: string;
    Bounds: DiagramRect;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    SubtitleRuns: readonly DiagramSceneTextRun[];
    HasMaskedCard: boolean;
}

export interface ProjectedFrozenSceneEdge {
    SceneID: string;
    LineStyle: DiagramEdgeLineStyle;
    Color: string;
    StrokeWidth: number;
    PathD: string;
    LinePathD: string;
    StartMarker?: DiagramSceneMarker;
    EndMarker?: DiagramSceneMarker;
    Label?: string;
    LabelBounds?: DiagramRect;
    LabelFill?: string;
    LabelBorder?: string;
    LabelRuns: readonly DiagramSceneTextRun[];
}

export interface ProjectedFrozenSceneAnnotation {
    SceneID: string;
    Kind: 'sticky' | 'callout' | 'label';
    Text: string;
    Bounds: DiagramRect;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    HasMaskedCard: boolean;
}

export interface ProjectedFrozenPaintItem {
    Kind: 'group' | 'edge' | 'node' | 'annotation';
    Index: number;
}

/** Closed metadata container inside `ProjectedFrozenDiagramScene.Primitives`. */
export interface ProjectedFrozenScenePrimitives {
    PageName: string;
    ShowGrid?: boolean;
}

/**
 * Closed, viewer-safe DTO signed inside `FrozenBlockSnapshot.ArtifactContentSnapshot` (§2.7.2).
 * Root keys align strictly with the server-enforced frozen scene allowlist (`SceneSchema`,
 * `SourceType`, `SourceArtifactID`, `SourceVersionID`, `PageID`, `Title`, `Bounds`, `Width`,
 * `Height`, `Theme`, `Groups`, `Nodes`, `Edges`, `Annotations`, `Cards`, `Elements`, `Primitives`).
 */
export interface ProjectedFrozenDiagramScene {
    SceneSchema: 1;
    SourceType: ProtectedDiagramLeafType;
    SourceArtifactID: string;
    SourceVersionID: string;
    PageID: string;
    Title: string;
    Bounds: DiagramRect;
    Width: number;
    Height: number;
    Theme: ProjectedFrozenSceneTheme;
    Groups: readonly ProjectedFrozenSceneGroup[];
    Nodes: readonly ProjectedFrozenSceneNode[];
    Edges: readonly ProjectedFrozenSceneEdge[];
    Annotations: readonly ProjectedFrozenSceneAnnotation[];
    Cards: readonly ProjectedFrozenCardMask[];
    Elements: readonly ProjectedFrozenPaintItem[];
    Primitives: ProjectedFrozenScenePrimitives;
}

/** Validation options for `ValidateProjectedFrozenDiagramScene`. */
export interface ProjectedFrozenSceneExpectedSelectors {
    SourceType?: ProtectedDiagramLeafType;
    SourceArtifactID?: string;
    SourceVersionID?: string | null;
    PageID?: string | null;
}

/** Validation verdict returned by `ValidateProjectedFrozenDiagramScene`. */
export interface ProjectedFrozenSceneValidationResult {
    Valid: boolean;
    Scene?: ProjectedFrozenDiagramScene;
    ErrorMessage?: string;
}

const ALLOWED_SCENE_ROOT_KEYS: ReadonlySet<string> = new Set([
    'SceneSchema', 'SourceType', 'SourceArtifactID', 'SourceVersionID', 'PageID',
    'Title', 'Bounds', 'Width', 'Height', 'Theme', 'Groups', 'Nodes', 'Edges',
    'Annotations', 'Cards', 'Elements', 'Primitives',
]);
const ALLOWED_PRIMITIVES_KEYS: ReadonlySet<string> = new Set(['PageName', 'ShowGrid']);

const ALLOWED_RECT_KEYS: ReadonlySet<string> = new Set(['X', 'Y', 'Width', 'Height']);
const ALLOWED_THEME_KEYS: ReadonlySet<string> = new Set([
    'Appearance', 'Background', 'Surface', 'SurfaceCard', 'Border', 'BorderStrong',
    'TextPrimary', 'TextSecondary', 'Accent', 'EdgeStroke', 'HeadingFont', 'BodyFont',
]);
const ALLOWED_GROUP_KEYS: ReadonlySet<string> = new Set(['SceneID', 'Kind', 'Label', 'Bounds', 'Paths', 'TextRuns']);
const ALLOWED_NODE_KEYS: ReadonlySet<string> = new Set([
    'SceneID', 'Kind', 'Label', 'Bounds', 'Paths', 'TextRuns', 'SubtitleRuns', 'HasMaskedCard',
]);
const ALLOWED_EDGE_KEYS: ReadonlySet<string> = new Set([
    'SceneID', 'LineStyle', 'Color', 'StrokeWidth', 'PathD', 'LinePathD', 'StartMarker', 'EndMarker',
    'Label', 'LabelBounds', 'LabelFill', 'LabelBorder', 'LabelRuns',
]);
const ALLOWED_ANNOTATION_KEYS: ReadonlySet<string> = new Set([
    'SceneID', 'Kind', 'Text', 'Bounds', 'Paths', 'TextRuns', 'HasMaskedCard',
]);
const ALLOWED_CARD_MASK_KEYS: ReadonlySet<string> = new Set([
    'SceneElementID', 'OwnerKind', 'Bounds', 'Label', 'Fill', 'Border', 'TextColor', 'BorderRadius', 'PlaceholderRuns',
]);
const ALLOWED_PAINT_ITEM_KEYS: ReadonlySet<string> = new Set(['Kind', 'Index']);

const r2 = (n: number): number => Math.round(n * COORD_ROUNDING_FACTOR) / COORD_ROUNDING_FACTOR;

function sanitizePlainLabel(raw: string | undefined | null, fallback = ''): string {
    const cleaned = (raw ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .trim();
    if (!cleaned) {
        return fallback;
    }
    return cleaned.length > MAX_FROZEN_SCENE_LABEL_CHARS
        ? cleaned.slice(0, MAX_FROZEN_SCENE_LABEL_CHARS)
        : cleaned;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
    for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) {
            return false;
        }
    }
    return true;
}

function cloneRect(rect: DiagramRect): DiagramRect {
    return {
        X: r2(rect.X),
        Y: r2(rect.Y),
        Width: r2(rect.Width),
        Height: r2(rect.Height),
    };
}

function clonePath(path: DiagramScenePath): DiagramScenePath {
    const out: DiagramScenePath = {
        PathD: path.PathD,
        Fill: path.Fill,
        Stroke: path.Stroke,
        StrokeWidth: r2(path.StrokeWidth),
    };
    if (path.FillOpacity !== undefined && isFiniteNumber(path.FillOpacity)) {
        out.FillOpacity = r2(path.FillOpacity);
    }
    if (path.StrokeDasharray) {
        out.StrokeDasharray = path.StrokeDasharray;
    }
    if (path.StrokeLinecap) {
        out.StrokeLinecap = path.StrokeLinecap;
    }
    if (path.StrokeLinejoin) {
        out.StrokeLinejoin = path.StrokeLinejoin;
    }
    return out;
}

function cloneTextRun(run: DiagramSceneTextRun): DiagramSceneTextRun {
    return {
        Text: sanitizePlainLabel(run.Text),
        X: r2(run.X),
        Y: r2(run.Y),
        FontFamily: run.FontFamily,
        FontSize: r2(run.FontSize),
        FontWeight: run.FontWeight,
        Color: run.Color,
        Align: run.Align,
        Width: r2(run.Width),
        Height: r2(run.Height),
    };
}

function cloneMarker(marker: DiagramSceneMarker | undefined): DiagramSceneMarker | undefined {
    if (!marker) {
        return undefined;
    }
    return {
        Kind: marker.Kind,
        End: marker.End,
        Tip: { X: r2(marker.Tip.X), Y: r2(marker.Tip.Y) },
        Base: { X: r2(marker.Base.X), Y: r2(marker.Base.Y) },
        Scale: r2(marker.Scale),
        TrimDistance: r2(marker.TrimDistance),
        AngleRad: r2(marker.AngleRad),
        Paths: marker.Paths.map(clonePath),
    };
}

/**
 * Returns the canonical protected leaf name (`'Diagram'` or `'Workflow'`) if `typeName`
 * matches a protected diagram leaf type, or `null` otherwise.
 */
export function NormalizeProtectedDiagramLeafType(typeName: string | null | undefined): ProtectedDiagramLeafType | null {
    const lower = (typeName ?? '').trim().toLowerCase();
    if (lower === 'diagram') {
        return 'Diagram';
    }
    if (lower === 'workflow') {
        return 'Workflow';
    }
    return null;
}

/**
 * Returns `true` when `typeName` names a protected Diagram or Workflow leaf type.
 */
export function IsProtectedDiagramLeafType(typeName: string | null | undefined): boolean {
    return NormalizeProtectedDiagramLeafType(typeName) !== null;
}

/**
 * Detects duplicate keys in any JSON object within a raw JSON string so tampered frozen
 * scenes carrying duplicated fields are rejected before parsing (§2.7.4).
 */
export function HasDuplicateJsonKeys(rawJson: string): boolean {
    const len = rawJson.length;
    let i = 0;

    const skipWs = (): void => {
        while (i < len) {
            const ch = rawJson.charCodeAt(i);
            if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
                i++;
            } else {
                break;
            }
        }
    };

    const readString = (): string | null => {
        if (rawJson[i] !== '"') return null;
        const start = i;
        i++;
        while (i < len) {
            const ch = rawJson[i];
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === '"') {
                i++;
                try {
                    return JSON.parse(rawJson.slice(start, i)) as string;
                } catch {
                    return null;
                }
            }
            i++;
        }
        return null;
    };

    const scanValue = (depth: number): boolean => {
        if (depth > MAX_JSON_DUPLICATE_CHECK_DEPTH) return true;
        skipWs();
        if (i >= len) return true;
        const ch = rawJson[i];
        if (ch === '{') {
            i++;
            const seenKeys = new Set<string>();
            skipWs();
            if (rawJson[i] === '}') {
                i++;
                return false;
            }
            while (i < len) {
                skipWs();
                const key = readString();
                if (key === null) return true;
                if (seenKeys.has(key)) return true;
                seenKeys.add(key);
                skipWs();
                if (rawJson[i] !== ':') return true;
                i++;
                if (scanValue(depth + 1)) return true;
                skipWs();
                if (rawJson[i] === ',') {
                    i++;
                    continue;
                }
                if (rawJson[i] === '}') {
                    i++;
                    return false;
                }
                return true;
            }
            return true;
        }
        if (ch === '[') {
            i++;
            skipWs();
            if (rawJson[i] === ']') {
                i++;
                return false;
            }
            while (i < len) {
                if (scanValue(depth + 1)) return true;
                skipWs();
                if (rawJson[i] === ',') {
                    i++;
                    continue;
                }
                if (rawJson[i] === ']') {
                    i++;
                    return false;
                }
                return true;
            }
            return true;
        }
        if (ch === '"') {
            return readString() === null;
        }
        // Primitive token (number, true, false, null)
        const start = i;
        while (i < len && !/[\s,}\]]/.test(rawJson[i]!)) {
            i++;
        }
        return i === start;
    };

    return scanValue(0);
}

interface WorkflowVisualOverlayNode {
    Position?: DiagramPoint;
    Size?: { Width: number; Height: number };
    GroupID?: string;
    Shape?: DiagramShapeKind;
    Collapsed?: boolean;
    AccentToken?: string;
}

interface WorkflowVisualOverlayEdge {
    Routing?: DiagramEdge['Routing'];
    Waypoints?: DiagramPoint[];
}

interface WorkflowVisualOverlayGroup {
    ID: string;
    Kind: DiagramGroup['Kind'];
    Label: string;
    Position: DiagramPoint;
    Size: { Width: number; Height: number };
    ParentGroupID?: string;
    Orientation?: 'horizontal' | 'vertical';
    AccentToken?: string;
}

interface WorkflowExtractedVisualOverlay {
    Direction: DiagramLayoutDirection;
    NodesByStepID: Map<string, WorkflowVisualOverlayNode>;
    EdgesByPathID: Map<string, WorkflowVisualOverlayEdge>;
    Groups: WorkflowVisualOverlayGroup[];
}

const ALLOWED_WORKFLOW_SHAPES: ReadonlySet<DiagramShapeKind> = new Set([
    'process', 'decision', 'start-end', 'subprocess', 'data', 'document', 'manual-operation', 'actor', 'database', 'card',
]);

function readFinitePoint(raw: unknown): DiagramPoint | undefined {
    if (!isPlainRecord(raw)) return undefined;
    if (!isFiniteNumber(raw.X) || !isFiniteNumber(raw.Y)) return undefined;
    return { X: r2(raw.X), Y: r2(raw.Y) };
}

function readFiniteSize(raw: unknown): { Width: number; Height: number } | undefined {
    if (!isPlainRecord(raw)) return undefined;
    if (!isFiniteNumber(raw.Width) || !isFiniteNumber(raw.Height) || raw.Width <= 0 || raw.Height <= 0) return undefined;
    return { Width: r2(raw.Width), Height: r2(raw.Height) };
}

function extractWorkflowVisualOverlay(draft: WorkflowDraftDocument): WorkflowExtractedVisualOverlay {
    const draftRecord = draft as unknown as Record<string, unknown>;
    const nodesByStepId = new Map<string, WorkflowVisualOverlayNode>();
    const edgesByPathId = new Map<string, WorkflowVisualOverlayEdge>();
    const groups: WorkflowVisualOverlayGroup[] = [];
    let direction: DiagramLayoutDirection = 'vertical';

    // Check lifted draft visual roots first (§2.4.3 / §2.5.1), else fallback to Agent.TypeConfiguration.diagram
    let rawNodes: Record<string, unknown> | null = isPlainRecord(draftRecord.VisualNodesByID)
        ? draftRecord.VisualNodesByID
        : null;
    let rawEdges: Record<string, unknown> | null = isPlainRecord(draftRecord.VisualEdgesByID)
        ? draftRecord.VisualEdgesByID
        : null;
    let rawGroups: Record<string, unknown> | null = isPlainRecord(draftRecord.VisualGroupsByID)
        ? draftRecord.VisualGroupsByID
        : null;
    let rawDirection: unknown = isPlainRecord(draftRecord.VisualSettings)
        ? draftRecord.VisualSettings.Direction
        : undefined;

    if (!rawNodes && !rawEdges && !rawGroups && typeof draft.Agent?.TypeConfiguration === 'string' && draft.Agent.TypeConfiguration.trim()) {
        try {
            const parsedCfg: unknown = JSON.parse(draft.Agent.TypeConfiguration);
            if (isPlainRecord(parsedCfg) && isPlainRecord(parsedCfg.diagram)) {
                const diagram = parsedCfg.diagram;
                if (isPlainRecord(diagram.NodesByStepID)) rawNodes = diagram.NodesByStepID;
                if (isPlainRecord(diagram.EdgesByPathID)) rawEdges = diagram.EdgesByPathID;
                if (isPlainRecord(diagram.GroupsByID)) rawGroups = diagram.GroupsByID;
                if (diagram.Direction !== undefined) rawDirection = diagram.Direction;
            }
        } catch {
            // Ignore malformed residual TypeConfiguration; fall back to step coordinates / deterministic layout.
        }
    }

    if (rawDirection === 'LR' || rawDirection === 'horizontal') {
        direction = 'horizontal';
    }

    if (rawNodes) {
        for (const [key, entry] of Object.entries(rawNodes)) {
            if (!isPlainRecord(entry)) continue;
            const pos = readFinitePoint(entry.Position);
            const size = readFiniteSize(entry.Size);
            const shape = typeof entry.Shape === 'string' && ALLOWED_WORKFLOW_SHAPES.has(entry.Shape as DiagramShapeKind)
                ? (entry.Shape as DiagramShapeKind)
                : undefined;
            const groupId = typeof entry.GroupID === 'string' && entry.GroupID.trim() ? entry.GroupID.trim() : undefined;
            const accentToken = typeof entry.AccentToken === 'string' && entry.AccentToken.trim() ? entry.AccentToken.trim() : undefined;
            nodesByStepId.set(key.toLowerCase(), {
                ...(pos ? { Position: pos } : {}),
                ...(size ? { Size: size } : {}),
                ...(groupId ? { GroupID: groupId } : {}),
                ...(shape ? { Shape: shape } : {}),
                ...(typeof entry.Collapsed === 'boolean' ? { Collapsed: entry.Collapsed } : {}),
                ...(accentToken ? { AccentToken: accentToken } : {}),
            });
        }
    }

    if (rawEdges) {
        for (const [key, entry] of Object.entries(rawEdges)) {
            if (!isPlainRecord(entry)) continue;
            const routing = entry.Routing === 'orthogonal' || entry.Routing === 'curved' || entry.Routing === 'straight'
                ? entry.Routing
                : undefined;
            const waypoints = Array.isArray(entry.Waypoints)
                ? entry.Waypoints.map(readFinitePoint).filter((pt): pt is DiagramPoint => Boolean(pt))
                : undefined;
            edgesByPathId.set(key.toLowerCase(), {
                ...(routing ? { Routing: routing } : {}),
                ...(waypoints && waypoints.length > 0 ? { Waypoints: waypoints } : {}),
            });
        }
    }

    if (rawGroups) {
        const sortedEntries = Object.entries(rawGroups).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        for (const [key, entry] of sortedEntries) {
            if (!isPlainRecord(entry)) continue;
            const pos = readFinitePoint(entry.Position);
            const size = readFiniteSize(entry.Size);
            if (!pos || !size) continue;
            const id = typeof entry.ID === 'string' && entry.ID.trim() ? entry.ID.trim() : key;
            const kind: DiagramGroup['Kind'] = entry.Kind === 'swimlane' ? 'swimlane' : 'group';
            const label = sanitizePlainLabel(typeof entry.Label === 'string' ? entry.Label : '', 'Phase');
            const parentGroupId = typeof entry.ParentGroupID === 'string' && entry.ParentGroupID.trim()
                ? entry.ParentGroupID.trim()
                : undefined;
            const orientation = entry.Orientation === 'horizontal' || entry.Orientation === 'vertical'
                ? entry.Orientation
                : undefined;
            const accentToken = typeof entry.AccentToken === 'string' && entry.AccentToken.trim()
                ? entry.AccentToken.trim()
                : undefined;
            groups.push({
                ID: id,
                Kind: kind,
                Label: label,
                Position: pos,
                Size: size,
                ...(parentGroupId ? { ParentGroupID: parentGroupId } : {}),
                ...(orientation ? { Orientation: orientation } : {}),
                ...(accentToken ? { AccentToken: accentToken } : {}),
            });
        }
    }

    return { Direction: direction, NodesByStepID: nodesByStepId, EdgesByPathID: edgesByPathId, Groups: groups };
}

function mapWorkflowStepKind(step: WorkflowDraftStep, overlayShape?: DiagramShapeKind): DiagramShapeKind {
    if (overlayShape) {
        return overlayShape;
    }
    if (step.StartingStep) {
        return 'start-end';
    }
    const lowerType = (step.StepType ?? '').trim().toLowerCase();
    if (lowerType === 'decision' || lowerType === 'branch') return 'decision';
    if (lowerType === 'sub-agent' || lowerType === 'subagent' || lowerType === 'foreach' || lowerType === 'while' || lowerType === 'loop') {
        return 'subprocess';
    }
    if (lowerType === 'human' || lowerType === 'approval') return 'manual-operation';
    return 'process';
}

function resolveWorkflowOverlayAccent(token?: string): string | undefined {
    if (!token) return undefined;
    const trimmed = token.trim();
    if (/^--mj-[a-z0-9-]+$/i.test(trimmed)) {
        return `var(${trimmed})`;
    }
    if (/^var\(--mj-[a-z0-9-]+\)$/i.test(trimmed)) {
        return trimmed;
    }
    return undefined;
}

/**
 * Pure closed Workflow → Safe DiagramDocument projection for frozen embeds (§2.7.2).
 * Reads ONLY Agent.Name, step display names/types/geometry, path endpoints/order (with generic
 * branch ordinals only — NEVER Condition or Description), and group headings/geometry.
 * Strips ALL prompts, mappings, actions, sub-agents, conditions, descriptions, annotations,
 * triggers, notifications, fixtures, and executable configuration.
 */
function buildSafeDiagramFromWorkflowDraft(
    draft: WorkflowDraftDocument,
    titleOverride?: string,
): DiagramDocument {
    if (!draft || draft.Kind !== 'Flow' || draft.SchemaVersion !== 1 || !isPlainRecord(draft.StepsByID) || !isPlainRecord(draft.PathsByID)) {
        throw new Error('ProjectDiagramForFreeze: invalid Workflow draft document.');
    }
    const overlay = extractWorkflowVisualOverlay(draft);
    const layerId = 'flow-layer';
    const validGroupIds = new Set(overlay.Groups.map((g) => g.ID));

    const groups: DiagramGroup[] = overlay.Groups.map((g, idx) => {
        const accent = resolveWorkflowOverlayAccent(g.AccentToken);
        return {
            ID: g.ID,
            Kind: g.Kind,
            Label: g.Label,
            Position: g.Position,
            Size: g.Size,
            PageID: WORKFLOW_CANONICAL_PAGE_ID,
            LayerID: layerId,
            ZIndex: idx,
            ...(g.ParentGroupID && validGroupIds.has(g.ParentGroupID) && !DiagramIdsEqual(g.ParentGroupID, g.ID)
                ? { ParentGroupID: g.ParentGroupID }
                : {}),
            ...(g.Orientation ? { Orientation: g.Orientation } : {}),
            ...(accent ? { AccentColor: accent } : {}),
        };
    });

    const stepEntries = Object.entries(draft.StepsByID).sort(([idA, a], [idB, b]) => {
        const seqA = isFiniteNumber(a.Sequence) ? a.Sequence : Number.MAX_SAFE_INTEGER;
        const seqB = isFiniteNumber(b.Sequence) ? b.Sequence : Number.MAX_SAFE_INTEGER;
        if (seqA !== seqB) return seqA - seqB;
        return idA < idB ? -1 : idA > idB ? 1 : 0;
    });

    let needsAutoLayout = false;
    const stepIdByCanonical = new Map<string, string>();
    const nodes: DiagramNode[] = stepEntries.map(([stepKey, step], idx) => {
        const canonicalKey = stepKey.toLowerCase();
        stepIdByCanonical.set(canonicalKey, stepKey);
        const vis = overlay.NodesByStepID.get(canonicalKey);
        const hasPersistedPos = Boolean(vis?.Position) || (isFiniteNumber(step.PositionX) && isFiniteNumber(step.PositionY));
        if (!hasPersistedPos) {
            needsAutoLayout = true;
        }
        const position: DiagramPoint = vis?.Position ?? {
            X: isFiniteNumber(step.PositionX) ? r2(step.PositionX) : 80,
            Y: isFiniteNumber(step.PositionY) ? r2(step.PositionY) : 80 + idx * 140,
        };
        const size = vis?.Size ?? {
            Width: isFiniteNumber(step.Width) && step.Width > 0 ? r2(step.Width) : DEFAULT_WORKFLOW_STEP_WIDTH_PX,
            Height: isFiniteNumber(step.Height) && step.Height > 0 ? r2(step.Height) : DEFAULT_WORKFLOW_STEP_HEIGHT_PX,
        };
        const groupId = vis?.GroupID && validGroupIds.has(vis.GroupID) ? vis.GroupID : undefined;
        const accent = resolveWorkflowOverlayAccent(vis?.AccentToken);

        return {
            ID: stepKey,
            Kind: mapWorkflowStepKind(step, vis?.Shape),
            Label: sanitizePlainLabel(step.Name, `Step ${idx + 1}`),
            Position: position,
            Size: size,
            Ports: [
                { ID: `${stepKey}:in`, Direction: 'input', Side: overlay.Direction === 'horizontal' ? 'left' : 'top' },
                { ID: `${stepKey}:out`, Direction: 'output', Side: overlay.Direction === 'horizontal' ? 'right' : 'bottom' },
            ],
            PageID: WORKFLOW_CANONICAL_PAGE_ID,
            LayerID: layerId,
            ZIndex: idx,
            ...(groupId ? { GroupID: groupId } : {}),
            ...(vis?.Collapsed ? { Collapsed: true } : {}),
            ...(accent ? { AccentColor: accent } : {}),
            Status: step.Status === 'Disabled' ? 'disabled' : 'default',
        };
    });

    // Group outgoing paths per origin step to assign generic branch ordinals only when branched (>1 path).
    const pathEntries = Object.entries(draft.PathsByID)
        .filter(([, p]: [string, WorkflowDraftPath]) => {
            const src = stepIdByCanonical.get((p.OriginStepID ?? '').toLowerCase());
            const dst = stepIdByCanonical.get((p.DestinationStepID ?? '').toLowerCase());
            return Boolean(src && dst);
        })
        .sort(([idA, a], [idB, b]) => {
            if (a.Sequence !== b.Sequence) return a.Sequence - b.Sequence;
            if (a.Priority !== b.Priority) return a.Priority - b.Priority;
            return idA < idB ? -1 : idA > idB ? 1 : 0;
        });

    const outgoingCountByOrigin = new Map<string, number>();
    for (const [, p] of pathEntries) {
        const originKey = (p.OriginStepID ?? '').toLowerCase();
        outgoingCountByOrigin.set(originKey, (outgoingCountByOrigin.get(originKey) ?? 0) + 1);
    }

    const outgoingOrdinalByOrigin = new Map<string, number>();
    const edges: DiagramEdge[] = pathEntries.map(([pathKey, p], idx) => {
        const originKey = (p.OriginStepID ?? '').toLowerCase();
        const sourceId = stepIdByCanonical.get(originKey)!;
        const targetId = stepIdByCanonical.get((p.DestinationStepID ?? '').toLowerCase())!;
        const vis = overlay.EdgesByPathID.get(pathKey.toLowerCase());
        const branchTotal = outgoingCountByOrigin.get(originKey) ?? 0;
        const ordinal = (outgoingOrdinalByOrigin.get(originKey) ?? 0) + 1;
        outgoingOrdinalByOrigin.set(originKey, ordinal);

        // Generic branch ordinals ONLY — NEVER project path.Condition or path.Description (§2.7.2).
        const safeBranchLabel = branchTotal > 1 ? `Branch ${ordinal}` : undefined;

        return {
            ID: pathKey,
            SourceNodeID: sourceId,
            SourcePortID: `${sourceId}:out`,
            TargetNodeID: targetId,
            TargetPortID: `${targetId}:in`,
            ...(safeBranchLabel ? { Label: safeBranchLabel } : {}),
            Routing: vis?.Routing ?? 'orthogonal',
            LineStyle: 'solid',
            EndMarker: 'arrow',
            ...(vis?.Waypoints && vis.Waypoints.length > 0 ? { Waypoints: vis.Waypoints } : {}),
            PageID: WORKFLOW_CANONICAL_PAGE_ID,
            LayerID: layerId,
            ZIndex: idx,
        };
    });

    const safeTitle = sanitizePlainLabel(titleOverride ?? draft.Agent?.Name, 'Workflow');
    const doc: DiagramDocument = {
        SchemaVersion: 2,
        ID: 'workflow-projection',
        Title: safeTitle,
        Direction: overlay.Direction,
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: WORKFLOW_CANONICAL_PAGE_ID, Name: 'Workflow', Order: 0 }],
        Layers: [{ ID: layerId, PageID: WORKFLOW_CANONICAL_PAGE_ID, Name: 'Flow', Order: 0, Visible: true, Locked: false }],
        Groups: groups,
        Nodes: nodes,
        Edges: edges,
        Annotations: [], // Workflow annotations with arbitrary text are explicitly omitted (§2.7.2).
    };

    if (needsAutoLayout && doc.Nodes.length > 0) {
        return AutoLayoutDiagramDocument(doc, { Direction: overlay.Direction });
    }
    return doc;
}

/**
 * Strips all opaque `Data`, `Metadata`, `Description`, `StatusMessage`, and card source
 * identifiers from a validated native `DiagramDocument` before scene building so no live
 * card reference, parameter, or raw metric can ever reach `BuildDiagramScene`.
 */
function sanitizeNativeDiagramForFreeze(rawDoc: DiagramDocument, titleOverride?: string): DiagramDocument {
    const normalized = NormalizeDiagramDocument(rawDoc);
    const issues = ValidateDiagramDocument(normalized);
    const fatal = issues.find((i) => i.Severity === 'error');
    if (fatal) {
        throw new Error(`ProjectDiagramForFreeze: invalid Diagram document (${fatal.Code}: ${fatal.Message}).`);
    }

    const maskedCardStub = (card: DiagramCard): DiagramCard => {
        if (card.Kind === 'EntityView') {
            return { Kind: 'EntityView', ViewID: 'masked', EntityName: 'masked', Display: card.Display };
        }
        if (card.Kind === 'SavedQuery') {
            return { Kind: 'SavedQuery', QueryID: 'masked', Display: card.Display };
        }
        if (card.Kind === 'LiveEntityRecord') {
            return {
                Kind: 'LiveEntityRecord',
                EntityName: 'masked',
                RecordID: '00000000-0000-0000-0000-000000000000',
                TemplateSpec: { TitleField: 'Name' },
                RefreshMode: { Kind: 'manual' },
            };
        }
        return { Kind: 'Artifact', ArtifactID: 'masked', Display: card.Display };
    };

    const sanitizeBadges = (badges: DiagramBadge[] | undefined, hasCard: boolean): DiagramBadge[] | undefined => {
        if (hasCard || !Array.isArray(badges) || badges.length === 0) {
            return undefined; // Never retain card-adjacent badges on card-bearing nodes.
        }
        return badges.map((b) => ({
            Label: sanitizePlainLabel(b.Label),
            Value: sanitizePlainLabel(b.Value),
            ...(b.Tone ? { Tone: b.Tone } : {}),
        }));
    };

    return {
        SchemaVersion: 2,
        ID: normalized.ID,
        Title: sanitizePlainLabel(titleOverride ?? normalized.Title, 'Diagram'),
        Direction: normalized.Direction,
        DefaultRouting: normalized.DefaultRouting,
        GridSize: normalized.GridSize,
        ...(normalized.ShowGrid !== undefined ? { ShowGrid: normalized.ShowGrid } : {}),
        Pages: (normalized.Pages ?? []).map((p) => ({
            ID: p.ID,
            Name: sanitizePlainLabel(p.Name, 'Page'),
            Order: p.Order,
            ...(p.Size ? { Size: { Width: r2(p.Size.Width), Height: r2(p.Size.Height) } } : {}),
            ...(p.BackgroundToken ? { BackgroundToken: p.BackgroundToken } : {}),
        })),
        Layers: (normalized.Layers ?? []).map((l) => ({
            ID: l.ID,
            PageID: l.PageID,
            Name: sanitizePlainLabel(l.Name, 'Layer'),
            Order: l.Order,
            Visible: l.Visible,
            Locked: l.Locked,
        })),
        Theme: normalized.Theme
            ? {
                  Appearance: normalized.Theme.Appearance,
                  ...(normalized.Theme.BrandKitID ? { BrandKitID: normalized.Theme.BrandKitID } : {}),
                  ...(normalized.Theme.BrandKitVersionID ? { BrandKitVersionID: normalized.Theme.BrandKitVersionID } : {}),
                  ...(normalized.Theme.PresetID ? { PresetID: normalized.Theme.PresetID } : {}),
                  ...(normalized.Theme.Tokens ? { Tokens: { ...normalized.Theme.Tokens } } : {}),
              }
            : undefined,
        Groups: normalized.Groups.map((g) => ({
            ID: g.ID,
            Kind: g.Kind,
            Label: sanitizePlainLabel(g.Label),
            ...(g.Subtitle ? { Subtitle: sanitizePlainLabel(g.Subtitle) } : {}),
            Position: { X: r2(g.Position.X), Y: r2(g.Position.Y) },
            Size: { Width: r2(g.Size.Width), Height: r2(g.Size.Height) },
            ...(g.AccentColor ? { AccentColor: g.AccentColor } : {}),
            ...(g.ParentGroupID ? { ParentGroupID: g.ParentGroupID } : {}),
            ...(g.Collapsed !== undefined ? { Collapsed: g.Collapsed } : {}),
            ...(g.Padding !== undefined ? { Padding: g.Padding } : {}),
            ...(g.HeaderHeight !== undefined ? { HeaderHeight: g.HeaderHeight } : {}),
            ...(g.Orientation ? { Orientation: g.Orientation } : {}),
            PageID: g.PageID,
            LayerID: g.LayerID,
            ZIndex: g.ZIndex,
        })),
        Nodes: normalized.Nodes.map((n) => {
            const hasCard = Boolean(n.Card);
            const badges = sanitizeBadges(n.Badges, hasCard);
            // Card-bearing nodes unconditionally replace authored labels with the constant
            // mask placeholder and strip Subtitle, Badges, Status, and AccentColor so neither
            // card text nor metric-derived styling can survive into the signed frozen scene (§2.7.2).
            return {
                ID: n.ID,
                Kind: n.Kind,
                Label: hasCard ? RESTRICTED_CARD_PLACEHOLDER_LABEL : sanitizePlainLabel(n.Label),
                ...(!hasCard && n.Subtitle ? { Subtitle: sanitizePlainLabel(n.Subtitle) } : {}),
                ...(!hasCard && n.AccentColor ? { AccentColor: n.AccentColor } : {}),
                ...(!hasCard && n.Status ? { Status: n.Status } : {}),
                Position: { X: r2(n.Position.X), Y: r2(n.Position.Y) },
                Size: { Width: r2(n.Size.Width), Height: r2(n.Size.Height) },
                Ports: n.Ports.map((p) => ({
                    ID: p.ID,
                    Direction: p.Direction,
                    Side: p.Side,
                    ...(p.OffsetRatio !== undefined ? { OffsetRatio: p.OffsetRatio } : {}),
                    ...(p.Multiple !== undefined ? { Multiple: p.Multiple } : {}),
                    ...(p.Disabled !== undefined ? { Disabled: p.Disabled } : {}),
                    ...(p.Label ? { Label: sanitizePlainLabel(p.Label) } : {}),
                })),
                ...(badges ? { Badges: badges } : {}),
                ...(n.GroupID ? { GroupID: n.GroupID } : {}),
                ...(n.Collapsed !== undefined ? { Collapsed: n.Collapsed } : {}),
                ...(n.Card ? { Card: maskedCardStub(n.Card) } : {}),
                PageID: n.PageID,
                LayerID: n.LayerID,
                ZIndex: n.ZIndex,
            };
        }),
        Edges: normalized.Edges.map((e) => ({
            ID: e.ID,
            SourceNodeID: e.SourceNodeID,
            ...(e.SourcePortID ? { SourcePortID: e.SourcePortID } : {}),
            ...(e.SourceSide ? { SourceSide: e.SourceSide } : {}),
            TargetNodeID: e.TargetNodeID,
            ...(e.TargetPortID ? { TargetPortID: e.TargetPortID } : {}),
            ...(e.TargetSide ? { TargetSide: e.TargetSide } : {}),
            ...(e.Label ? { Label: sanitizePlainLabel(e.Label) } : {}),
            ...(e.Routing ? { Routing: e.Routing } : {}),
            ...(e.LineStyle ? { LineStyle: e.LineStyle } : {}),
            ...(e.Color ? { Color: e.Color } : {}),
            ...(e.StrokeWidth !== undefined ? { StrokeWidth: e.StrokeWidth } : {}),
            ...(e.StartMarker ? { StartMarker: e.StartMarker } : {}),
            ...(e.EndMarker ? { EndMarker: e.EndMarker } : {}),
            ...(e.SourceCardinality ? { SourceCardinality: e.SourceCardinality } : {}),
            ...(e.TargetCardinality ? { TargetCardinality: e.TargetCardinality } : {}),
            ...(e.Waypoints ? { Waypoints: e.Waypoints.map((w) => ({ X: r2(w.X), Y: r2(w.Y) })) } : {}),
            PageID: e.PageID,
            LayerID: e.LayerID,
            ZIndex: e.ZIndex,
        })),
        Annotations: (normalized.Annotations ?? []).map((a) => {
            const hasCard = Boolean(a.Card);
            return {
                ID: a.ID,
                Kind: a.Kind,
                Text: hasCard ? RESTRICTED_CARD_PLACEHOLDER_LABEL : sanitizePlainLabel(a.Text),
                Position: { X: r2(a.Position.X), Y: r2(a.Position.Y) },
                Size: { Width: r2(a.Size.Width), Height: r2(a.Size.Height) },
                ...(!hasCard && a.Tone ? { Tone: a.Tone } : {}),
                ...(a.Card ? { Card: maskedCardStub(a.Card) } : {}),
                PageID: a.PageID,
                LayerID: a.LayerID,
                ZIndex: a.ZIndex,
            };
        }),
    };
}

function selectTargetDiagramPage(doc: DiagramDocument, requestedPageId?: string | null): DiagramPage {
    const pages = [...(doc.Pages ?? [])].sort((a, b) => CompareDiagramOrder(a, b));
    if (pages.length === 0) {
        throw new Error('ProjectDiagramForFreeze: Diagram has no pages.');
    }
    const trimmed = requestedPageId?.trim();
    if (!trimmed) {
        return pages[0]!;
    }
    const match = pages.find((p) => DiagramIdsEqual(p.ID, trimmed));
    if (!match) {
        throw new Error(`ProjectDiagramForFreeze: requested PageID '${trimmed}' does not exist in Diagram.`);
    }
    return match;
}

function convertSceneToClosedFrozenDto(
    scene: DiagramScene,
    identity: {
        SourceType: ProtectedDiagramLeafType;
        SourceArtifactID: string;
        SourceVersionID: string;
        PageID: string;
        PageName: string;
    },
): ProjectedFrozenDiagramScene {
    const nodeOrdinalById = new DiagramIdMap<string>();
    const annotationOrdinalById = new DiagramIdMap<string>();

    const groups: ProjectedFrozenSceneGroup[] = scene.Groups.map((g, idx) => ({
        SceneID: `g-${idx}`,
        Kind: g.Kind,
        Label: sanitizePlainLabel(g.Label),
        Bounds: cloneRect(g.Bounds),
        Paths: g.Paths.map(clonePath),
        TextRuns: g.TextRuns.map(cloneTextRun),
    }));

    const nodes: ProjectedFrozenSceneNode[] = scene.Nodes.map((n, idx) => {
        const sceneId = `n-${idx}`;
        const hasCard = Boolean(n.CardSlot);
        nodeOrdinalById.Set(n.ID, sceneId);
        return {
            SceneID: sceneId,
            Kind: n.Kind,
            Label: hasCard ? RESTRICTED_CARD_PLACEHOLDER_LABEL : sanitizePlainLabel(n.Label),
            Bounds: cloneRect(n.Bounds),
            Paths: n.Paths.map(clonePath),
            TextRuns: hasCard
                ? n.TextRuns.map((run) => ({ ...cloneTextRun(run), Text: RESTRICTED_CARD_PLACEHOLDER_LABEL }))
                : n.TextRuns.map(cloneTextRun),
            SubtitleRuns: hasCard ? [] : n.SubtitleRuns.map(cloneTextRun),
            HasMaskedCard: hasCard,
        };
    });

    const edges: ProjectedFrozenSceneEdge[] = scene.Edges.map((e, idx) => ({
        SceneID: `e-${idx}`,
        LineStyle: e.LineStyle,
        Color: e.Color,
        StrokeWidth: r2(e.StrokeWidth),
        PathD: e.PathD,
        LinePathD: e.LinePathD,
        ...(e.StartMarker ? { StartMarker: cloneMarker(e.StartMarker) } : {}),
        ...(e.EndMarker ? { EndMarker: cloneMarker(e.EndMarker) } : {}),
        ...(e.Label ? { Label: sanitizePlainLabel(e.Label) } : {}),
        ...(e.LabelBounds ? { LabelBounds: cloneRect(e.LabelBounds) } : {}),
        ...(e.LabelFill ? { LabelFill: e.LabelFill } : {}),
        ...(e.LabelBorder ? { LabelBorder: e.LabelBorder } : {}),
        LabelRuns: e.LabelRuns.map(cloneTextRun),
    }));

    const annotations: ProjectedFrozenSceneAnnotation[] = scene.Annotations.map((a, idx) => {
        const sceneId = `a-${idx}`;
        const hasCard = Boolean(a.CardSlot);
        annotationOrdinalById.Set(a.ID, sceneId);
        return {
            SceneID: sceneId,
            Kind: a.Kind,
            Text: hasCard ? RESTRICTED_CARD_PLACEHOLDER_LABEL : sanitizePlainLabel(a.Text),
            Bounds: cloneRect(a.Bounds),
            Paths: a.Paths.map(clonePath),
            TextRuns: hasCard
                ? a.TextRuns.map((run) => ({ ...cloneTextRun(run), Text: RESTRICTED_CARD_PLACEHOLDER_LABEL }))
                : a.TextRuns.map(cloneTextRun),
            HasMaskedCard: hasCard,
        };
    });

    const cards: ProjectedFrozenCardMask[] = scene.CardSlots.map((slot, idx) => {
        const sceneElementId =
            slot.OwnerKind === 'node'
                ? (nodeOrdinalById.Get(slot.OwnerID) ?? `n-${idx}`)
                : (annotationOrdinalById.Get(slot.OwnerID) ?? `a-${idx}`);
        return {
            SceneElementID: sceneElementId,
            OwnerKind: slot.OwnerKind,
            Bounds: cloneRect(slot.Bounds),
            Label: RESTRICTED_CARD_PLACEHOLDER_LABEL,
            Fill: slot.Fill,
            Border: slot.Border,
            TextColor: slot.TextColor,
            BorderRadius: r2(slot.BorderRadius),
            PlaceholderRuns: slot.PlaceholderRuns.map((run) => ({
                ...cloneTextRun(run),
                Text: RESTRICTED_CARD_PLACEHOLDER_LABEL,
            })),
        };
    });

    const elements: ProjectedFrozenPaintItem[] = scene.PaintOrder.map((item) => ({
        Kind: item.Kind,
        Index: item.Index,
    }));

    const viewBounds = cloneRect(scene.ViewBox);
    return {
        SceneSchema: FROZEN_DIAGRAM_SCENE_SCHEMA_VERSION,
        SourceType: identity.SourceType,
        SourceArtifactID: identity.SourceArtifactID,
        SourceVersionID: identity.SourceVersionID,
        PageID: identity.PageID,
        Title: sanitizePlainLabel(scene.Title, identity.SourceType),
        Bounds: viewBounds,
        Width: viewBounds.Width,
        Height: viewBounds.Height,
        Theme: {
            Appearance: scene.Theme.Appearance,
            Background: scene.Theme.Background,
            Surface: scene.Theme.Surface,
            SurfaceCard: scene.Theme.SurfaceCard,
            Border: scene.Theme.Border,
            BorderStrong: scene.Theme.BorderStrong,
            TextPrimary: scene.Theme.TextPrimary,
            TextSecondary: scene.Theme.TextSecondary,
            Accent: scene.Theme.Accent,
            EdgeStroke: scene.Theme.EdgeStroke,
            HeadingFont: scene.Theme.HeadingFont,
            BodyFont: scene.Theme.BodyFont,
        },
        Groups: groups,
        Nodes: nodes,
        Edges: edges,
        Annotations: annotations,
        Cards: cards,
        Elements: elements,
        Primitives: {
            PageName: sanitizePlainLabel(identity.PageName, identity.PageID),
            ...(scene.ShowGrid !== undefined ? { ShowGrid: scene.ShowGrid } : {}),
        },
    };
}

/**
 * Pure, deterministic projection of a validated native Diagram or Workflow Flow draft into
 * a closed, viewer-safe `ProjectedFrozenDiagramScene` DTO suitable for HMAC-SHA256 signing (§2.7.2).
 *
 * - Never accepts or reads live KPI resolution output.
 * - Strips all Workflow prompts, mappings, conditions, descriptions, annotations, triggers,
 *   notifications, fixtures, and executable configuration.
 * - Masks every Diagram card slot with the constant `'Restricted card'` placeholder and zero
 *   source/entity/query/artifact identifiers.
 * - Embeds authoritative `SourceType`, `SourceArtifactID`, `SourceVersionID`, and resolved `PageID`
 *   inside the signed scene payload.
 */
export function ProjectDiagramForFreeze(
    source: DiagramDocument | WorkflowDraftDocument | string,
    resolvedIdentity: DiagramFreezeIdentity,
): ProjectedFrozenDiagramScene {
    const sourceType = NormalizeProtectedDiagramLeafType(resolvedIdentity?.SourceType);
    if (!sourceType) {
        throw new Error(`ProjectDiagramForFreeze: unsupported SourceType '${String(resolvedIdentity?.SourceType)}'.`);
    }
    const normalizedArtifactId = NormalizeUuid(resolvedIdentity.SourceArtifactID);
    const normalizedVersionId = NormalizeUuid(resolvedIdentity.SourceVersionID);
    if (!normalizedArtifactId) {
        throw new Error('ProjectDiagramForFreeze: SourceArtifactID is required.');
    }
    if (!normalizedVersionId) {
        throw new Error('ProjectDiagramForFreeze: SourceVersionID is required.');
    }

    let safeDiagram: DiagramDocument;
    let targetPage: DiagramPage;

    if (sourceType === 'Workflow') {
        const requestedPage = resolvedIdentity.PageID?.trim();
        if (requestedPage && requestedPage.toLowerCase() !== WORKFLOW_CANONICAL_PAGE_ID) {
            throw new Error(
                `ProjectDiagramForFreeze: Workflow embeds only support PageID '${WORKFLOW_CANONICAL_PAGE_ID}', received '${requestedPage}'.`,
            );
        }
        let draft: WorkflowDraftDocument;
        if (typeof source === 'string') {
            if (HasDuplicateJsonKeys(source)) {
                throw new Error('ProjectDiagramForFreeze: Workflow draft JSON contains duplicate keys.');
            }
            const parsed: unknown = JSON.parse(source);
            if (!isPlainRecord(parsed)) {
                throw new Error('ProjectDiagramForFreeze: Workflow draft JSON must be an object.');
            }
            draft = parsed as unknown as WorkflowDraftDocument;
        } else {
            draft = source as WorkflowDraftDocument;
        }
        safeDiagram = buildSafeDiagramFromWorkflowDraft(draft, resolvedIdentity.Title);
        targetPage = safeDiagram.Pages![0]!;
    } else {
        let parsedDoc: DiagramDocument;
        if (typeof source === 'string') {
            if (HasDuplicateJsonKeys(source)) {
                throw new Error('ProjectDiagramForFreeze: Diagram JSON contains duplicate keys.');
            }
            parsedDoc = ParseDiagramJson(source);
        } else {
            parsedDoc = source as DiagramDocument;
        }
        safeDiagram = sanitizeNativeDiagramForFreeze(parsedDoc, resolvedIdentity.Title);
        targetPage = selectTargetDiagramPage(safeDiagram, resolvedIdentity.PageID);
    }

    const theme = ResolveDiagramExportTheme({
        Appearance: resolvedIdentity.Appearance ?? safeDiagram.Theme?.Appearance ?? 'light',
        ThemeBinding: safeDiagram.Theme,
        BrandTheme: resolvedIdentity.BrandTheme,
        EnforceContrast: true,
    });
    const scene = BuildDiagramScene(safeDiagram, targetPage, theme);

    return convertSceneToClosedFrozenDto(scene, {
        SourceType: sourceType,
        SourceArtifactID: normalizedArtifactId,
        SourceVersionID: normalizedVersionId,
        PageID: targetPage.ID,
        PageName: targetPage.Name,
    });
}

function isValidRect(raw: unknown): raw is DiagramRect {
    if (!isPlainRecord(raw) || !hasOnlyAllowedKeys(raw, ALLOWED_RECT_KEYS)) return false;
    return isFiniteNumber(raw.X) && isFiniteNumber(raw.Y) && isFiniteNumber(raw.Width) && isFiniteNumber(raw.Height)
        && raw.Width >= 0 && raw.Height >= 0;
}

function isValidScenePaths(raw: unknown): raw is readonly DiagramScenePath[] {
    if (!Array.isArray(raw)) return false;
    for (const p of raw) {
        if (!isPlainRecord(p)) return false;
        if (typeof p.PathD !== 'string' || typeof p.Fill !== 'string' || typeof p.Stroke !== 'string' || !isFiniteNumber(p.StrokeWidth)) {
            return false;
        }
        if (p.Fill !== 'none') {
            try { AssertConcreteCssColor(p.Fill, 'ScenePath.Fill'); } catch { return false; }
        }
        if (p.Stroke !== 'none') {
            try { AssertConcreteCssColor(p.Stroke, 'ScenePath.Stroke'); } catch { return false; }
        }
    }
    return true;
}

function isValidSceneTextRuns(raw: unknown): raw is readonly DiagramSceneTextRun[] {
    if (!Array.isArray(raw)) return false;
    for (const r of raw) {
        if (!isPlainRecord(r)) return false;
        if (
            typeof r.Text !== 'string' ||
            !isFiniteNumber(r.X) ||
            !isFiniteNumber(r.Y) ||
            typeof r.FontFamily !== 'string' ||
            !isFiniteNumber(r.FontSize) ||
            !isFiniteNumber(r.FontWeight) ||
            typeof r.Color !== 'string' ||
            (r.Align !== 'left' && r.Align !== 'center' && r.Align !== 'right') ||
            !isFiniteNumber(r.Width)
        ) {
            return false;
        }
        try {
            AssertConcreteCssColor(r.Color, 'TextRun.Color');
            ValidateDiagramFontStack(r.FontFamily, {}, 'TextRun.FontFamily');
        } catch {
            return false;
        }
    }
    return true;
}

/**
 * Strictly validates a serialized or parsed `ProjectedFrozenDiagramScene` against the closed
 * §2.7.2 schema, duplicate JSON key check, constant card mask invariant, concrete colors/fonts,
 * and expected outer selectors (`SourceType`, `SourceArtifactID`, `SourceVersionID`, `PageID`).
 */
export function ValidateProjectedFrozenDiagramScene(
    rawInput: string | ProjectedFrozenDiagramScene | null | undefined,
    expected?: ProjectedFrozenSceneExpectedSelectors,
): ProjectedFrozenSceneValidationResult {
    if (rawInput === null || rawInput === undefined) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene payload is missing.' };
    }
    let parsed: unknown;
    if (typeof rawInput === 'string') {
        const trimmed = rawInput.trim();
        if (!trimmed) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene payload is empty.' };
        }
        const byteLen = typeof TextEncoder !== 'undefined'
            ? new TextEncoder().encode(trimmed).byteLength
            : trimmed.length * 2;
        if (byteLen > MAX_FROZEN_SCENE_BYTES) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene exceeds the 512 KiB UTF-8 payload limit.' };
        }
        if (HasDuplicateJsonKeys(trimmed)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene JSON contains duplicate keys.' };
        }
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene is not valid JSON.' };
        }
    } else {
        parsed = rawInput;
    }

    if (!isPlainRecord(parsed) || !hasOnlyAllowedKeys(parsed, ALLOWED_SCENE_ROOT_KEYS)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene contains unrecognized root fields or is not an object.' };
    }
    if (parsed.SceneSchema !== FROZEN_DIAGRAM_SCENE_SCHEMA_VERSION) {
        return { Valid: false, ErrorMessage: `Unsupported frozen diagram SceneSchema '${String(parsed.SceneSchema)}'.` };
    }
    const sourceType = NormalizeProtectedDiagramLeafType(typeof parsed.SourceType === 'string' ? parsed.SourceType : null);
    if (!sourceType || parsed.SourceType !== sourceType) {
        return { Valid: false, ErrorMessage: `Invalid frozen diagram SourceType '${String(parsed.SourceType)}'.` };
    }
    if (typeof parsed.SourceArtifactID !== 'string' || !parsed.SourceArtifactID.trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene is missing SourceArtifactID.' };
    }
    if (typeof parsed.SourceVersionID !== 'string' || !parsed.SourceVersionID.trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene is missing SourceVersionID.' };
    }
    if (typeof parsed.PageID !== 'string' || !parsed.PageID.trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene is missing PageID.' };
    }
    if (sourceType === 'Workflow' && parsed.PageID !== WORKFLOW_CANONICAL_PAGE_ID) {
        return { Valid: false, ErrorMessage: `Workflow frozen scene must use PageID '${WORKFLOW_CANONICAL_PAGE_ID}'.` };
    }
    if (typeof parsed.Title !== 'string') {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Title must be a string.' };
    }
    if (!isValidRect(parsed.Bounds)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Bounds are invalid.' };
    }
    if (!isFiniteNumber(parsed.Width) || !isFiniteNumber(parsed.Height)
        || parsed.Width !== parsed.Bounds.Width || parsed.Height !== parsed.Bounds.Height) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Width/Height must match Bounds.' };
    }
    if (!isPlainRecord(parsed.Primitives) || !hasOnlyAllowedKeys(parsed.Primitives, ALLOWED_PRIMITIVES_KEYS)
        || typeof parsed.Primitives.PageName !== 'string'
        || (parsed.Primitives.ShowGrid !== undefined && typeof parsed.Primitives.ShowGrid !== 'boolean')) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Primitives metadata is invalid.' };
    }

    if (!isPlainRecord(parsed.Theme) || !hasOnlyAllowedKeys(parsed.Theme, ALLOWED_THEME_KEYS)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Theme is invalid or contains extra keys.' };
    }
    if (parsed.Theme.Appearance !== 'light' && parsed.Theme.Appearance !== 'dark') {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene Theme.Appearance must be light or dark.' };
    }
    for (const colorField of ['Background', 'Surface', 'SurfaceCard', 'Border', 'BorderStrong', 'TextPrimary', 'TextSecondary', 'Accent', 'EdgeStroke'] as const) {
        const val = parsed.Theme[colorField];
        if (typeof val !== 'string') {
            return { Valid: false, ErrorMessage: `Frozen diagram scene Theme.${colorField} is missing.` };
        }
        try { AssertConcreteCssColor(val, `Theme.${colorField}`); } catch {
            return { Valid: false, ErrorMessage: `Frozen diagram scene Theme.${colorField} is not a concrete color.` };
        }
    }
    for (const fontField of ['HeadingFont', 'BodyFont'] as const) {
        const val = parsed.Theme[fontField];
        if (typeof val !== 'string') {
            return { Valid: false, ErrorMessage: `Frozen diagram scene Theme.${fontField} is missing.` };
        }
        try { ValidateDiagramFontStack(val, {}, `Theme.${fontField}`); } catch {
            return { Valid: false, ErrorMessage: `Frozen diagram scene Theme.${fontField} is invalid.` };
        }
    }

    if (!Array.isArray(parsed.Groups) || !Array.isArray(parsed.Nodes) || !Array.isArray(parsed.Edges)
        || !Array.isArray(parsed.Annotations) || !Array.isArray(parsed.Cards) || !Array.isArray(parsed.Elements)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram scene arrays are missing or malformed.' };
    }
    if (sourceType === 'Workflow' && parsed.Annotations.length > 0) {
        return { Valid: false, ErrorMessage: 'Workflow frozen scene must not contain annotations.' };
    }

    for (const g of parsed.Groups) {
        if (!isPlainRecord(g) || !hasOnlyAllowedKeys(g, ALLOWED_GROUP_KEYS) || typeof g.SceneID !== 'string'
            || (g.Kind !== 'group' && g.Kind !== 'swimlane') || typeof g.Label !== 'string'
            || !isValidRect(g.Bounds) || !isValidScenePaths(g.Paths) || !isValidSceneTextRuns(g.TextRuns)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene contains an invalid Group entry.' };
        }
    }
    for (const n of parsed.Nodes) {
        if (!isPlainRecord(n) || !hasOnlyAllowedKeys(n, ALLOWED_NODE_KEYS) || typeof n.SceneID !== 'string'
            || typeof n.Kind !== 'string' || typeof n.Label !== 'string' || typeof n.HasMaskedCard !== 'boolean'
            || !isValidRect(n.Bounds) || !isValidScenePaths(n.Paths) || !isValidSceneTextRuns(n.TextRuns)
            || !isValidSceneTextRuns(n.SubtitleRuns)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene contains an invalid Node entry.' };
        }
        if (n.HasMaskedCard) {
            if (n.Label !== RESTRICTED_CARD_PLACEHOLDER_LABEL || n.SubtitleRuns.length > 0) {
                return { Valid: false, ErrorMessage: 'Frozen diagram scene card-bearing node label or subtitle was not masked.' };
            }
            for (const run of n.TextRuns) {
                if (run.Text !== RESTRICTED_CARD_PLACEHOLDER_LABEL) {
                    return { Valid: false, ErrorMessage: 'Frozen diagram scene card-bearing node text run was tampered.' };
                }
            }
        }
    }
    for (const e of parsed.Edges) {
        if (!isPlainRecord(e) || !hasOnlyAllowedKeys(e, ALLOWED_EDGE_KEYS) || typeof e.SceneID !== 'string'
            || (e.LineStyle !== 'solid' && e.LineStyle !== 'dashed' && e.LineStyle !== 'dotted')
            || typeof e.Color !== 'string' || !isFiniteNumber(e.StrokeWidth)
            || typeof e.PathD !== 'string' || typeof e.LinePathD !== 'string'
            || !isValidSceneTextRuns(e.LabelRuns)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene contains an invalid Edge entry.' };
        }
        try { AssertConcreteCssColor(e.Color, 'Edge.Color'); } catch {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene Edge.Color is not a concrete color.' };
        }
    }
    for (const a of parsed.Annotations) {
        if (!isPlainRecord(a) || !hasOnlyAllowedKeys(a, ALLOWED_ANNOTATION_KEYS) || typeof a.SceneID !== 'string'
            || (a.Kind !== 'sticky' && a.Kind !== 'callout' && a.Kind !== 'label') || typeof a.Text !== 'string'
            || typeof a.HasMaskedCard !== 'boolean' || !isValidRect(a.Bounds)
            || !isValidScenePaths(a.Paths) || !isValidSceneTextRuns(a.TextRuns)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene contains an invalid Annotation entry.' };
        }
        if (a.HasMaskedCard) {
            if (a.Text !== RESTRICTED_CARD_PLACEHOLDER_LABEL) {
                return { Valid: false, ErrorMessage: 'Frozen diagram scene card-bearing annotation text was not masked.' };
            }
            for (const run of a.TextRuns) {
                if (run.Text !== RESTRICTED_CARD_PLACEHOLDER_LABEL) {
                    return { Valid: false, ErrorMessage: 'Frozen diagram scene card-bearing annotation text run was tampered.' };
                }
            }
        }
    }
    for (const mask of parsed.Cards) {
        if (!isPlainRecord(mask) || !hasOnlyAllowedKeys(mask, ALLOWED_CARD_MASK_KEYS)
            || typeof mask.SceneElementID !== 'string'
            || (mask.OwnerKind !== 'node' && mask.OwnerKind !== 'annotation')
            || !isValidRect(mask.Bounds)
            || mask.Label !== RESTRICTED_CARD_PLACEHOLDER_LABEL
            || typeof mask.Fill !== 'string' || typeof mask.Border !== 'string'
            || typeof mask.TextColor !== 'string' || !isFiniteNumber(mask.BorderRadius)
            || !isValidSceneTextRuns(mask.PlaceholderRuns)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene contains a tampered or invalid CardMask.' };
        }
        for (const run of mask.PlaceholderRuns) {
            if (run.Text !== RESTRICTED_CARD_PLACEHOLDER_LABEL) {
                return { Valid: false, ErrorMessage: 'Frozen diagram scene CardMask placeholder run text was tampered.' };
            }
        }
    }
    for (const item of parsed.Elements) {
        if (!isPlainRecord(item) || !hasOnlyAllowedKeys(item, ALLOWED_PAINT_ITEM_KEYS)
            || (item.Kind !== 'group' && item.Kind !== 'edge' && item.Kind !== 'node' && item.Kind !== 'annotation')
            || typeof item.Index !== 'number' || !Number.isInteger(item.Index) || item.Index < 0) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene Elements paint order contains an invalid entry.' };
        }
    }

    const scene = parsed as unknown as ProjectedFrozenDiagramScene;

    // Enforce exact selector consistency with outer block spec (§2.7.3).
    if (expected) {
        if (expected.SourceType && scene.SourceType !== expected.SourceType) {
            return { Valid: false, ErrorMessage: `Frozen diagram scene SourceType mismatch (expected '${expected.SourceType}', got '${scene.SourceType}').` };
        }
        if (expected.SourceArtifactID && !UuidsEqual(scene.SourceArtifactID, expected.SourceArtifactID)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene SourceArtifactID mismatch.' };
        }
        if (expected.SourceVersionID && !UuidsEqual(scene.SourceVersionID, expected.SourceVersionID)) {
            return { Valid: false, ErrorMessage: 'Frozen diagram scene SourceVersionID mismatch with pinned VersionID.' };
        }
        if (expected.PageID && !DiagramIdsEqual(scene.PageID, expected.PageID)) {
            return { Valid: false, ErrorMessage: `Frozen diagram scene PageID mismatch (expected '${expected.PageID}', got '${scene.PageID}').` };
        }
    }

    return { Valid: true, Scene: scene };
}

function escapeSvgXml(value: string): string {
    return value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function renderSvgPath(path: DiagramScenePath): string {
    const attrs = [`d="${escapeSvgXml(path.PathD)}"`, `fill="${escapeSvgXml(path.Fill)}"`];
    if (path.FillOpacity !== undefined && path.FillOpacity < 1) {
        attrs.push(`fill-opacity="${r2(path.FillOpacity)}"`);
    }
    attrs.push(`stroke="${escapeSvgXml(path.Stroke)}"`);
    if (path.Stroke !== 'none' && path.StrokeWidth > 0) {
        attrs.push(`stroke-width="${r2(path.StrokeWidth)}"`);
        if (path.StrokeDasharray) attrs.push(`stroke-dasharray="${escapeSvgXml(path.StrokeDasharray)}"`);
        if (path.StrokeLinecap) attrs.push(`stroke-linecap="${path.StrokeLinecap}"`);
        if (path.StrokeLinejoin) attrs.push(`stroke-linejoin="${path.StrokeLinejoin}"`);
    }
    return `<path ${attrs.join(' ')}/>`;
}

function renderSvgTextRun(run: DiagramSceneTextRun): string {
    const anchor = run.Align === 'center' ? 'middle' : run.Align === 'right' ? 'end' : 'start';
    return (
        `<text x="${r2(run.X)}" y="${r2(run.Y)}" text-anchor="${anchor}" ` +
        `font-family="${escapeSvgXml(run.FontFamily)}" font-size="${r2(run.FontSize)}" ` +
        `font-weight="${run.FontWeight}" fill="${escapeSvgXml(run.Color)}">${escapeSvgXml(run.Text)}</text>`
    );
}

/**
 * Renders an already-validated `ProjectedFrozenDiagramScene` into self-contained, stylesheet-free
 * SVG 1.1 markup without ever touching source artifact content or external resources (§2.7.2, §3.3).
 */
export function RenderProjectedFrozenSceneToSvg(
    scene: ProjectedFrozenDiagramScene,
    options?: { IncludeDimensions?: boolean },
): string {
    const check = ValidateProjectedFrozenDiagramScene(scene);
    if (!check.Valid) {
        throw new Error(`RenderProjectedFrozenSceneToSvg: ${check.ErrorMessage}`);
    }
    const vb = scene.Bounds;
    const includeDims = options?.IncludeDimensions !== false;
    const dimAttrs = includeDims ? ` width="${r2(vb.Width)}" height="${r2(vb.Height)}"` : '';

    const masksByElement = new Map<string, ProjectedFrozenCardMask>();
    for (const mask of scene.Cards) {
        masksByElement.set(mask.SceneElementID, mask);
    }

    const renderMask = (mask: ProjectedFrozenCardMask): string => {
        const b = mask.Bounds;
        return (
            `<g data-card-mask="${escapeSvgXml(mask.SceneElementID)}">` +
            `<rect x="${r2(b.X)}" y="${r2(b.Y)}" width="${r2(b.Width)}" height="${r2(b.Height)}" ` +
            `rx="${r2(mask.BorderRadius)}" fill="${escapeSvgXml(mask.Fill)}" stroke="${escapeSvgXml(mask.Border)}" stroke-width="1"/>` +
            mask.PlaceholderRuns.map(renderSvgTextRun).join('') +
            '</g>'
        );
    };

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r2(vb.X)} ${r2(vb.Y)} ${r2(vb.Width)} ${r2(vb.Height)}"${dimAttrs} ` +
            `role="img" aria-label="${escapeSvgXml(scene.Title)}" data-source-type="${escapeSvgXml(scene.SourceType)}" ` +
            `data-page-id="${escapeSvgXml(scene.PageID)}" data-appearance="${scene.Theme.Appearance}">`,
        `<title>${escapeSvgXml(scene.Title)}</title>`,
        `<rect x="${r2(vb.X)}" y="${r2(vb.Y)}" width="${r2(vb.Width)}" height="${r2(vb.Height)}" fill="${escapeSvgXml(scene.Theme.Background)}"/>`,
    ];

    for (const item of scene.Elements) {
        if (item.Kind === 'group') {
            const g = scene.Groups[item.Index];
            if (!g) continue;
            parts.push(
                `<g data-scene-group="${escapeSvgXml(g.SceneID)}">` +
                    g.Paths.map(renderSvgPath).join('') +
                    g.TextRuns.map(renderSvgTextRun).join('') +
                    '</g>',
            );
        } else if (item.Kind === 'edge') {
            const e = scene.Edges[item.Index];
            if (!e) continue;
            const dash = e.LineStyle === 'dashed' ? '7 4' : e.LineStyle === 'dotted' ? '2.5 3.5' : undefined;
            const strokePath: DiagramScenePath = {
                PathD: e.LinePathD || e.PathD,
                Fill: 'none',
                Stroke: e.Color,
                StrokeWidth: e.StrokeWidth,
                StrokeDasharray: dash,
                StrokeLinecap: 'round',
                StrokeLinejoin: 'round',
            };
            const edgeParts: string[] = [
                `<g data-scene-edge="${escapeSvgXml(e.SceneID)}">`,
                renderSvgPath(strokePath),
            ];
            if (e.StartMarker) edgeParts.push(...e.StartMarker.Paths.map(renderSvgPath));
            if (e.EndMarker) edgeParts.push(...e.EndMarker.Paths.map(renderSvgPath));
            if (e.LabelBounds && e.LabelRuns.length > 0) {
                const lb = e.LabelBounds;
                const rx = r2(Math.min(14, lb.Height / 2));
                edgeParts.push(
                    `<rect x="${r2(lb.X)}" y="${r2(lb.Y)}" width="${r2(lb.Width)}" height="${r2(lb.Height)}" ` +
                        `rx="${rx}" fill="${escapeSvgXml(e.LabelFill ?? scene.Theme.Surface)}" ` +
                        `stroke="${escapeSvgXml(e.LabelBorder ?? e.Color)}" stroke-width="1.2"/>`,
                    ...e.LabelRuns.map(renderSvgTextRun),
                );
            }
            edgeParts.push('</g>');
            parts.push(edgeParts.join(''));
        } else if (item.Kind === 'node') {
            const n = scene.Nodes[item.Index];
            if (!n) continue;
            const mask = masksByElement.get(n.SceneID);
            parts.push(
                `<g data-scene-node="${escapeSvgXml(n.SceneID)}">` +
                    n.Paths.map(renderSvgPath).join('') +
                    n.TextRuns.map(renderSvgTextRun).join('') +
                    n.SubtitleRuns.map(renderSvgTextRun).join('') +
                    (mask ? renderMask(mask) : '') +
                    '</g>',
            );
        } else if (item.Kind === 'annotation') {
            const a = scene.Annotations[item.Index];
            if (!a) continue;
            const mask = masksByElement.get(a.SceneID);
            parts.push(
                `<g data-scene-annotation="${escapeSvgXml(a.SceneID)}">` +
                    a.Paths.map(renderSvgPath).join('') +
                    a.TextRuns.map(renderSvgTextRun).join('') +
                    (mask ? renderMask(mask) : '') +
                    '</g>',
            );
        }
    }

    parts.push('</svg>');
    return parts.join('\n');
}
