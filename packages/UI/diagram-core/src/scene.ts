/**
 * Pure L0 immutable drawing scene (`BuildDiagramScene`) and literal color resolver
 * (`ResolveDiagramExportTheme`) shared across SVG, VSDX, Draw.io, PDF, PNG, and
 * frozen MJ Page/Doc/Slide/Whiteboard structural snapshots.
 *
 * Security rule (§3.3 / §5.3):
 * - In detached export or freeze mode, EVERY live data card renders as the constant
 *   `"Restricted card"`, dynamic groups become fixed structural placeholders with zero
 *   live members/counts/bindings, and all CSS `var(...)` / `currentColor` / `url(...)`
 *   values are resolved to concrete literal colors before serialization.
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { ComputeErdFieldSignatureHash, ResolveVisibleErdFields } from './erd-layout.js';
import { ComputeDiagramRoutes, type DiagramRouteResult } from './routing.js';
import type {
    DiagramAnnotation,
    DiagramBounds,
    DiagramDocument,
    DiagramEdgeLineStyle,
    DiagramGroup,
    DiagramMarkerKind,
    DiagramNode,
    DiagramPoint,
    DiagramSize,
    DiagramThemeTokens,
} from './types.js';
import { ComputeDocumentBounds } from './viewport.js';

/** Resolved concrete visual theme containing only literal CSS colors (zero `var(...)` or URLs). */
export interface ResolvedDiagramExportTheme {
    Appearance: 'light' | 'dark';
    Background: string;
    Surface: string;
    SurfaceCard: string;
    Border: string;
    BorderStrong: string;
    TextPrimary: string;
    TextSecondary: string;
    Accent: string;
    EdgeStroke: string;
    NoteFill: string;
    NoteBorder: string;
    NoteText: string;
}

/** Allowed literal color syntax for standalone serialization (hex or rgb/rgba). */
const LITERAL_COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;

/** Constant masked label emitted for any live/bound card in detached export or frozen scenes. */
export const RESTRICTED_CARD_PLACEHOLDER_LABEL = 'Restricted card';

/** Default outer padding (px) around computed scene bounds. */
const DEFAULT_SCENE_PADDING_PX = 36; // matches SVG export outer whitespace margin

const LIGHT_EXPORT_THEME: ResolvedDiagramExportTheme = {
    Appearance: 'light',
    Background: '#f8fafc',
    Surface: '#ffffff',
    SurfaceCard: '#f1f5f9',
    Border: '#cbd5e1',
    BorderStrong: '#94a3b8',
    TextPrimary: '#1e293b',
    TextSecondary: '#475569',
    Accent: '#0076b6',
    EdgeStroke: '#64748b',
    NoteFill: '#fff0b6',
    NoteBorder: '#edcd69',
    NoteText: '#714608',
};

const DARK_EXPORT_THEME: ResolvedDiagramExportTheme = {
    Appearance: 'dark',
    Background: '#0f172a',
    Surface: '#1e293b',
    SurfaceCard: '#253347',
    Border: '#334155',
    BorderStrong: '#475569',
    TextPrimary: '#f1f5f9',
    TextSecondary: '#cbd5e1',
    Accent: '#2699cc',
    EdgeStroke: '#94a3b8',
    NoteFill: '#ffdf88',
    NoteBorder: '#eab753',
    NoteText: '#573b0d',
};

/** Single immutable group shape in a computed `DiagramScene`. */
export interface DiagramSceneGroup {
    LocalID: string;
    OriginalID?: string;
    Kind: DiagramGroup['Kind'];
    Label: string;
    Subtitle?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    AccentColor: string;
    IsDynamicPlaceholder: boolean;
}

/** Single immutable ERD field row in a computed `DiagramSceneNode`. */
export interface DiagramSceneErdField {
    Name: string;
    Type: string;
    PrimaryKey: boolean;
    Nullable: boolean;
}

/** Single immutable node shape in a computed `DiagramScene`. */
export interface DiagramSceneNode {
    LocalID: string;
    OriginalID?: string;
    Kind: DiagramNode['Kind'];
    Label: string;
    Subtitle?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    AccentColor: string;
    IsMaskedCard: boolean;
    Pinned: boolean;
    ErdFields?: readonly DiagramSceneErdField[];
}

/** Single immutable routed edge in a computed `DiagramScene`. */
export interface DiagramSceneEdge {
    LocalID: string;
    OriginalID?: string;
    SourceLocalID: string;
    TargetLocalID: string;
    Label?: string;
    PathD: string;
    LabelPosition: DiagramPoint;
    LineStyle: DiagramEdgeLineStyle;
    Color: string;
    StartMarker: DiagramMarkerKind;
    EndMarker: DiagramMarkerKind;
}

/** Single immutable annotation in a computed `DiagramScene`. */
export interface DiagramSceneAnnotation {
    LocalID: string;
    Kind: DiagramAnnotation['Kind'];
    Text: string;
    Position: DiagramPoint;
    Size: DiagramSize;
}

/** Complete deterministic drawing scene for a single diagram page. */
export interface DiagramScene {
    PageID: string;
    Theme: ResolvedDiagramExportTheme;
    Bounds: DiagramBounds;
    Groups: readonly DiagramSceneGroup[];
    Nodes: readonly DiagramSceneNode[];
    Edges: readonly DiagramSceneEdge[];
    Annotations: readonly DiagramSceneAnnotation[];
}

/** Options controlling scene projection (live canvas vs detached export vs frozen snapshot). */
export interface BuildDiagramSceneOptions {
    /** When true, masks all bound cards as `"Restricted card"` and replaces dynamic groups with placeholders. */
    MaskLiveCards?: boolean;
    /** When true, omits original document/record IDs and emits anonymous local ordinal IDs only. */
    AnonymizeIds?: boolean;
    /** When true, omits arbitrary annotation text (required for shared frozen snapshots). */
    OmitAnnotations?: boolean;
    Padding?: number;
}

/**
 * Resolves a concrete literal color theme for standalone serialization, rejecting
 * unresolved `var(...)`, `currentColor`, and `url(...)` values in token overrides.
 */
export function ResolveDiagramExportTheme(
    appearance: 'light' | 'dark' = 'light',
    tokens?: DiagramThemeTokens,
): ResolvedDiagramExportTheme {
    const base = appearance === 'dark' ? { ...DARK_EXPORT_THEME } : { ...LIGHT_EXPORT_THEME };
    if (!tokens) {
        return base;
    }

    const keys: (keyof DiagramThemeTokens)[] = [
        'Background',
        'Surface',
        'SurfaceCard',
        'Border',
        'BorderStrong',
        'TextPrimary',
        'TextSecondary',
        'Accent',
        'EdgeStroke',
    ];
    for (const key of keys) {
        const raw = tokens[key];
        if (raw !== undefined) {
            base[key] = assertLiteralColor(raw, base[key]);
        }
    }
    return base;
}

/**
 * Builds one deterministic, theme-resolved `DiagramScene` for a page, pruning hidden
 * layers/edges/dormant sparse handles and applying live-card masking when requested.
 */
export function BuildDiagramScene(
    doc: DiagramDocument,
    pageId: string,
    theme: ResolvedDiagramExportTheme,
    options: BuildDiagramSceneOptions = {},
): DiagramScene {
    const maskLive = options.MaskLiveCards ?? true;
    const anonymize = options.AnonymizeIds ?? false;
    const omitAnnotations = options.OmitAnnotations ?? false;
    const hiddenLayerIds = new DiagramIdSet(
        (doc.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId) && !l.Visible).map((l) => l.ID),
    );

    const visibleGroups = doc.Groups.filter(
        (g) => isOnPage(g.PageID, pageId) && (!g.LayerID || !hiddenLayerIds.Has(g.LayerID)),
    );
    const visibleNodes = doc.Nodes.filter(
        (n) =>
            !n.BoundRecordHandle &&
            isOnPage(n.PageID, pageId) &&
            (!n.LayerID || !hiddenLayerIds.Has(n.LayerID)),
    );
    const visibleNodeIdSet = new DiagramIdSet(visibleNodes.map((n) => n.ID));
    const visibleEdges = doc.Edges.filter(
        (e) =>
            !e.Hidden &&
            isOnPage(e.PageID, pageId) &&
            (!e.LayerID || !hiddenLayerIds.Has(e.LayerID)) &&
            visibleNodeIdSet.Has(e.SourceNodeID) &&
            visibleNodeIdSet.Has(e.TargetNodeID),
    );

    const routes: DiagramIdMap<DiagramRouteResult> = ComputeDiagramRoutes(
        {
            Nodes: visibleNodes,
            Edges: visibleEdges,
            Direction: doc.Direction,
            DefaultRouting: doc.DefaultRouting,
        },
        {
            DefaultRouting: doc.DefaultRouting ?? 'orthogonal',
            DefaultDirection: doc.Direction ?? 'horizontal',
        },
    );

    const nodeLocalIdMap = new DiagramIdMap<string>();
    const sceneGroups: DiagramSceneGroup[] = visibleGroups.map((g, idx) => {
        const isDynamic = Boolean(g.Binding);
        return {
            LocalID: `grp_${idx + 1}`,
            ...(anonymize ? {} : { OriginalID: g.ID }),
            Kind: g.Kind,
            Label: maskLive && isDynamic ? RESTRICTED_CARD_PLACEHOLDER_LABEL : g.Label,
            Subtitle: maskLive && isDynamic ? undefined : g.Subtitle,
            Position: { X: g.Position.X, Y: g.Position.Y },
            Size: { Width: g.Size.Width, Height: g.Size.Height },
            AccentColor: resolveSafeColor(g.AccentColor, theme.Accent),
            IsDynamicPlaceholder: isDynamic,
        };
    });

    const sceneNodes: DiagramSceneNode[] = visibleNodes.map((n, idx) => {
        const localId = `node_${idx + 1}`;
        nodeLocalIdMap.Set(n.ID, localId);
        const isLiveCard = Boolean(n.Card);
        const masked = maskLive && isLiveCard;
        const erdFields =
            !masked && n.ErdBinding
                ? ResolveVisibleErdFields(n.ErdBinding).map((f) => ({
                      Name: f.Name,
                      Type: f.Type,
                      PrimaryKey: f.PrimaryKey,
                      Nullable: f.Nullable,
                  }))
                : undefined;

        return {
            LocalID: localId,
            ...(anonymize ? {} : { OriginalID: n.ID }),
            Kind: n.Kind,
            Label: masked ? RESTRICTED_CARD_PLACEHOLDER_LABEL : n.Label,
            Subtitle: masked ? undefined : n.Subtitle,
            Position: { X: n.Position.X, Y: n.Position.Y },
            Size: { Width: n.Size.Width, Height: n.Size.Height },
            AccentColor: resolveSafeColor(n.AccentColor, theme.Accent),
            IsMaskedCard: masked,
            Pinned: n.LayoutPin === 'user',
            ErdFields: erdFields,
        };
    });

    const sceneEdges: DiagramSceneEdge[] = [];
    visibleEdges.forEach((e, idx) => {
        const route = routes.Get(e.ID);
        const srcLocal = nodeLocalIdMap.Get(e.SourceNodeID);
        const tgtLocal = nodeLocalIdMap.Get(e.TargetNodeID);
        if (!route || !srcLocal || !tgtLocal) return;
        sceneEdges.push({
            LocalID: `edge_${idx + 1}`,
            ...(anonymize ? {} : { OriginalID: e.ID }),
            SourceLocalID: srcLocal,
            TargetLocalID: tgtLocal,
            Label: e.Label,
            PathD: route.PathD,
            LabelPosition: { X: route.LabelPoint.X, Y: route.LabelPoint.Y },
            LineStyle: e.LineStyle ?? 'solid',
            Color: resolveSafeColor(e.Color, theme.EdgeStroke),
            StartMarker: e.StartMarker ?? e.SourceCardinality ?? 'none',
            EndMarker: e.EndMarker ?? e.TargetCardinality ?? 'arrow',
        });
    });

    const sceneAnnotations: DiagramSceneAnnotation[] = omitAnnotations
        ? []
        : (doc.Annotations ?? [])
              .filter((a) => DiagramIdsEqual(a.PageID, pageId) && !hiddenLayerIds.Has(a.LayerID))
              .map((a, idx) => ({
                  LocalID: `ann_${idx + 1}`,
                  Kind: a.Kind,
                  Text: maskLive && a.Card ? RESTRICTED_CARD_PLACEHOLDER_LABEL : a.Text,
                  Position: { X: a.Position.X, Y: a.Position.Y },
                  Size: { Width: a.Size.Width, Height: a.Size.Height },
              }));

    const padding = options.Padding ?? DEFAULT_SCENE_PADDING_PX;
    const rawBounds = ComputeDocumentBounds({
        Nodes: visibleNodes,
        Groups: visibleGroups,
    }) ?? { MinX: 0, MinY: 0, MaxX: 400, MaxY: 240, Width: 400, Height: 240 };
    const bounds = expandBoundsWithAnnotations(rawBounds, sceneAnnotations, padding);

    return {
        PageID: pageId,
        Theme: theme,
        Bounds: bounds,
        Groups: sceneGroups,
        Nodes: sceneNodes,
        Edges: sceneEdges,
        Annotations: sceneAnnotations,
    };
}

function expandBoundsWithAnnotations(
    base: DiagramBounds,
    annotations: readonly DiagramSceneAnnotation[],
    padding: number,
): DiagramBounds {
    let minX = base.MinX;
    let minY = base.MinY;
    let maxX = base.MaxX;
    let maxY = base.MaxY;
    for (const ann of annotations) {
        minX = Math.min(minX, ann.Position.X);
        minY = Math.min(minY, ann.Position.Y);
        maxX = Math.max(maxX, ann.Position.X + ann.Size.Width);
        maxY = Math.max(maxY, ann.Position.Y + ann.Size.Height);
    }
    const paddedMinX = minX - padding;
    const paddedMinY = minY - padding;
    const paddedMaxX = maxX + padding;
    const paddedMaxY = maxY + padding;
    return {
        MinX: paddedMinX,
        MinY: paddedMinY,
        MaxX: paddedMaxX,
        MaxY: paddedMaxY,
        Width: Math.max(200, paddedMaxX - paddedMinX),
        Height: Math.max(120, paddedMaxY - paddedMinY),
    };
}

function assertLiteralColor(raw: string, fallback: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    if (/var\s*\(|currentColor|url\s*\(/i.test(trimmed)) {
        throw new Error(`Unresolved CSS color "${raw}" is forbidden in standalone diagram export.`);
    }
    if (!LITERAL_COLOR_RE.test(trimmed)) {
        throw new Error(`Unsupported export color "${raw}"; expected literal hex or rgb/rgba color.`);
    }
    return trimmed;
}

function resolveSafeColor(raw: string | undefined, fallback: string): string {
    if (!raw) return fallback;
    const trimmed = raw.trim();
    return LITERAL_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function isOnPage(elPageId: string | undefined, pageId: string): boolean {
    if (!elPageId) return true;
    return DiagramIdsEqual(elPageId, pageId) || CanonicalDiagramKey(elPageId) === CanonicalDiagramKey(pageId);
}

/** Structural envelope persisted for frozen MJ Diagram snapshots (`SceneSchema: 1`). */
export interface FrozenDiagramSceneEnvelope {
    SceneSchema: 1;
    SourceType: 'Diagram' | 'Workflow';
    SourceArtifactID: string;
    SourceVersionID: string;
    PageID: string;
    Scene: DiagramScene;
}

/** Type guard distinguishing a frozen `DiagramScene` envelope from a raw `DiagramDocument`. */
export function IsFrozenDiagramSceneEnvelope(value: unknown): value is FrozenDiagramSceneEnvelope {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const obj = value as Record<string, unknown>;
    return (
        obj['SceneSchema'] === 1 &&
        (obj['SourceType'] === 'Diagram' || obj['SourceType'] === 'Workflow') &&
        typeof obj['PageID'] === 'string' &&
        Boolean(obj['Scene'] && typeof obj['Scene'] === 'object')
    );
}

/**
 * Converts an immutable `DiagramScene` (from a verified frozen snapshot) into a read-only
 * `DiagramDocument` with zero live bindings or entity handles for dedicated frozen canvas rendering.
 */
export function BuildDiagramDocumentFromFrozenScene(
    scene: DiagramScene,
    title = 'Frozen Diagram Snapshot',
): DiagramDocument {
    const pageId = scene.PageID || 'page_frozen';
    const layerId = 'layer_frozen';
    return {
        SchemaVersion: 2,
        ID: `frozen_${pageId}`,
        Title: title,
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Snapshot', Order: 0 }],
        Layers: [{ ID: layerId, PageID: pageId, Name: 'Frozen Scene', Order: 0, Visible: true, Locked: true }],
        Groups: scene.Groups.map((g) => ({
            ID: g.LocalID,
            Kind: g.Kind,
            Label: g.Label,
            Subtitle: g.Subtitle,
            PageID: pageId,
            LayerID: layerId,
            Position: { X: g.Position.X, Y: g.Position.Y },
            Size: { Width: g.Size.Width, Height: g.Size.Height },
            AccentColor: g.AccentColor,
            Locked: true,
        })),
        Nodes: scene.Nodes.map((n) => {
            const frozenErdFields = n.ErdFields?.map((f, idx) => ({
                FieldID: `${n.LocalID}_f_${idx}`,
                Name: f.Name,
                Type: f.Type,
                Ordinal: idx + 1,
                Nullable: f.Nullable,
                PrimaryKey: f.PrimaryKey,
            }));
            return {
                ID: n.LocalID,
                Kind: n.Kind,
                Label: n.Label,
                Subtitle: n.Subtitle,
                PageID: pageId,
                LayerID: layerId,
                Position: { X: n.Position.X, Y: n.Position.Y },
                Size: { Width: n.Size.Width, Height: n.Size.Height },
                AccentColor: n.AccentColor,
                Locked: true,
                Ports: [
                    { ID: 'top', Direction: 'both', Side: 'top', OffsetRatio: 0.5 },
                    { ID: 'right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
                    { ID: 'bottom', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5 },
                    { ID: 'left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
                ],
                Badges: n.IsMaskedCard ? [{ Label: 'Restricted', Value: '', Tone: 'warning' }] : undefined,
                ErdBinding:
                    frozenErdFields && frozenErdFields.length > 0
                        ? {
                              EntityID: n.OriginalID ?? n.LocalID,
                              EntityName: n.Label,
                              SchemaName: n.Subtitle ?? 'dbo',
                              CapturedAt: '1970-01-01T00:00:00.000Z',
                              FieldSignatureHash: ComputeErdFieldSignatureHash(frozenErdFields),
                              FieldSelection: 'selected' as const,
                              VisibleFieldNames: frozenErdFields.map((f) => f.Name),
                              FieldOverrides: {},
                              Fields: frozenErdFields,
                          }
                        : undefined,
            };
        }),
        Edges: scene.Edges.map((e) => ({
            ID: e.LocalID,
            SourceNodeID: e.SourceLocalID,
            TargetNodeID: e.TargetLocalID,
            Label: e.Label,
            LineStyle: e.LineStyle,
            Color: e.Color,
            StartMarker: e.StartMarker,
            EndMarker: e.EndMarker,
            PageID: pageId,
            LayerID: layerId,
        })),
        Annotations: scene.Annotations.map((a) => ({
            ID: a.LocalID,
            Kind: a.Kind,
            Text: a.Text,
            PageID: pageId,
            LayerID: layerId,
            Position: { X: a.Position.X, Y: a.Position.Y },
            Size: { Width: a.Size.Width, Height: a.Size.Height },
        })),
        Metadata: { FrozenSceneRender: true },
    };
}
