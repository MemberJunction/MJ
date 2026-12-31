/**
 * Pure L0 immutable drawing scene builder (`BuildDiagramScene`) for `@memberjunction/diagram-core`.
 *
 * Computes visible groups, clipped paths, ports, markers, wrapped glyph runs, badges,
 * safe card slots, ERD field projections, and page bounds once so DOM, SVG, PDF, Draw.io,
 * frozen snapshots, and browser PNG renderers consume identical concrete geometry without
 * stylesheets or viewer-resolved card data.
 */
import { ComputeErdFieldSignatureHash, ResolveVisibleErdFields } from './erd-layout.js';
import { DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { DiagramPaintComparator, NormalizeDiagramDocument } from './model-validation.js';
import {
    ComputeDiagramPortPlacements,
    ComputeDiagramRoutes,
    type DiagramConcreteSide,
    type DiagramNodeSizeLookup,
    type DiagramOmittedSideDefaults,
    type DiagramRouteCache,
    type DiagramRouteResult,
} from './routing.js';
import {
    BuildDiagramMarkerGeometry,
    BuildDiagramShapePaths,
    BuildRoundedRectPath,
    BuildTopRoundedRectPath,
    ClipPolylineToRect,
    ClipRectToBounds,
    ComputeCubicExtrema1D,
    ComputeDiagramMarkerClipRadius,
    ComputeDiagramPathsBounds,
    ComputeShapeContentBoxes,
    ComputeTableBodyBox,
    DEFAULT_EDGE_STROKE_WIDTH_PX,
    IsRectInsideBounds,
    LayoutDiagramText,
    MIN_CARD_SLOT_HEIGHT_PX,
    MIN_CARD_SLOT_WIDTH_PX,
    MeasureDiagramTextWidth,
    ResolveEffectiveMarkerKind,
    SampleEdgePathPoints,
    TrimDiagramEdgePath,
    type DiagramSceneMarker,
    type DiagramScenePath,
    type DiagramSceneTextRun,
} from './scene-geometry.js';
import {
    CloneResolvedDiagramTheme,
    ComputeDiagramContrastRatio,
    EnsureDiagramContrast,
    FormatDiagramHexColor,
    MIN_GRAPHICAL_CONTRAST_RATIO,
    MIN_TEXT_CONTRAST_RATIO,
    MixDiagramColors,
    ParseDiagramColorRgba,
    ResolveConcreteColor,
    ResolveDiagramExportTheme,
    ValidateDiagramFontStack,
    ValidateResolvedDiagramTheme,
    type DiagramAppearance,
    type DiagramResolvedTheme,
} from './theme.js';
import type {
    DiagramAnnotation,
    DiagramBadge,
    DiagramBadgeTone,
    DiagramBounds,
    DiagramCard,
    DiagramDocument,
    DiagramEdge,
    DiagramEdgeLineStyle,
    DiagramEdgeRouting,
    DiagramGroup,
    DiagramLayoutDirection,
    DiagramMarkerKind,
    DiagramNode,
    DiagramNodeStatus,
    DiagramPage,
    DiagramPoint,
    DiagramPort,
    DiagramRect,
    DiagramShapeKind,
    DiagramSize,
} from './types.js';
import { ComputeDocumentBounds } from './viewport.js';

/** Constant placeholder label rendered in detached, frozen, and masked card slots (§2.7.2). */
export const RESTRICTED_CARD_PLACEHOLDER_LABEL = 'Restricted card';
/** Default outer padding (px) around unbounded auto-sized pages (matches `export.ts`). */
export const DEFAULT_SCENE_PADDING_PX = 36;
const DEFAULT_EMPTY_PAGE_WIDTH_PX = 640; // Fallback viewport width (px) for empty unbounded pages (matches export.ts).
const DEFAULT_EMPTY_PAGE_HEIGHT_PX = 360; // Fallback viewport height (px) for empty unbounded pages (matches export.ts).
const DEFAULT_GROUP_HEADER_PX = 36; // Default header strip height (px) on scene groups and swimlanes.
const GROUP_HEADER_GAP_PX = 12; // Minimum horizontal gap (px) separating group title and subtitle runs.
const MIN_GROUP_SUBTITLE_WIDTH_PX = 40; // Minimum width (px) below which a group subtitle is omitted.
const BADGE_HEIGHT_PX = 18; // Compact badge pill height (px) inside node footers.
const BADGE_GAP_PX = 4; // Horizontal/vertical spacing (px) between adjacent badge pills.
const BADGE_PAD_X_PX = 6; // Horizontal inner text margin (px) inside each badge pill.
const BADGE_WIDTH_FLOAT_EPSILON = 1e-6; // Absorbs IEEE-754 subtraction drift (e.g. 74.6 - 12 = 62.599999999999994 < 62.6) without inflating clamped pills.
const BADGE_SECTION_GAP_PX = 2; // Minimum vertical separation (px) between node labels and badge rows.
const MIN_BADGE_AREA_WIDTH_PX = 24; // Minimum width (px) required to fit a badge or overflow pill.
const CARD_BADGE_GAP_PX = 4; // Vertical separation (px) between a mounted card slot and badge rows.
const PREFERRED_CARD_SLOT_FLOOR_PX = 36; // Target card-slot floor (px) preserved before badges claim extra space.
const BASE_ROUTE_MARKER_MARGIN_PX = 10; // Base route bounds padding (px) matching routing.ts ROUTE_STROKE_MARKER_MARGIN_PX.
const EDGE_LABEL_FONT_SIZE_PX = 11.5; // Edge label font size (px), matching export.ts.
const EDGE_LABEL_PAD_X_PX = 8; // Horizontal inner margin (px) on each side of an edge label pill.
const EDGE_LABEL_PAD_Y_PX = 6; // Vertical inner margin (px) on top and bottom of an edge label pill.
const MIN_EDGE_LABEL_WIDTH_PX = 48; // Minimum edge label pill width (px), matching routing.ts half-width floor.
const MAX_EDGE_LABEL_WIDTH_PX = 300; // Maximum edge label pill width (px) before wrapping onto additional lines.
const MIN_EDGE_LABEL_HEIGHT_PX = 28; // Minimum single-line edge label pill height (px), matching routing.ts.
const MAX_EDGE_LABEL_LINES = 4; // Upper bound on wrapped edge label lines before ellipsizing and flagging LabelTruncated.
const DEFAULT_SPATIAL_CELL_SIZE_PX = 256; // Default grid bucket span (px) matching typical diagram node dimensions.
const MIN_SPATIAL_CELL_SIZE_PX = 64; // Minimum spatial grid bucket span (px) preventing tiny-cell proliferation.
const MAX_SPATIAL_CELL_SIZE_PX = 2048; // Maximum spatial grid bucket span (px) preserving fine query locality.
const MAX_GRID_CELLS_PER_ITEM = 64; // Items spanning more cells go to the oversized bucket to bound insert cost.
const MAX_GRID_QUERY_CELLS_BBOX = 64; // Polyline segments spanning more AABB cells switch to linear DDA traversal.
const MAX_DESCENDING_MERGE_BUCKETS = 32; // Above 32 touching cells, reverse-scanning grid items avoids k-way merge overhead.
const OPAQUE_TRANSMITTANCE_THRESHOLD = 0.1 / 255; // Remaining transmittance contributing < 0.1/255 per 8-bit channel (4x at 0.88 opacity leaves 0.053/255).

const OUTLINE_ACCENT_SHAPES = new Set<DiagramShapeKind>([
    'decision', 'start-end', 'database', 'subprocess', 'data', 'document',
    'manual-operation', 'callout', 'page-reference', 'lifeline', 'sticky',
]);
const HEADER_BAND_SHAPES = new Set<DiagramShapeKind>(['card', 'table', 'swimlane']);

interface ThemeFontMetrics {
    HeadingIsMono: boolean;
    BodyIsMono: boolean;
}

/** Shared placement & clipping contract for scene containers, nodes, and annotations. */
export interface DiagramSceneElementBase {
    ID: string;
    LayerID: string;
    ZIndex: number;
    Bounds: DiagramRect;
    ClippedBounds: DiagramRect;
    Clipped: boolean;
    Locked: boolean;
}

/** Safe card mounting slot geometry without exposing card IDs, parameters, or resolved values. */
export interface DiagramSceneCardSlot {
    OwnerID: string;
    OwnerKind: 'node' | 'annotation';
    Bounds: DiagramRect;
    CardKind: DiagramCard['Kind'];
    Display: 'kpi' | 'summary' | 'table' | 'link' | 'preview' | 'live-record';
    PlaceholderText: string;
    PlaceholderRuns: readonly DiagramSceneTextRun[];
    Fill: string;
    Border: string;
    TextColor: string;
    BorderRadius: number;
}

export interface DiagramSceneBadge {
    Label: string;
    Value: string;
    Text: string;
    Tone: DiagramBadgeTone;
    Bounds: DiagramRect;
    Fill: string;
    Border: string;
    TextColor: string;
    BorderRadius: number;
    TextRun: DiagramSceneTextRun;
    IsOverflow?: boolean;
}

export interface DiagramScenePort {
    ID: string;
    Direction: DiagramPort['Direction'];
    Side: DiagramConcreteSide;
    Ratio: number;
    Point: DiagramPoint;
    Disabled: boolean;
    Label?: string;
}

/** Single immutable ERD field row in a computed `DiagramSceneNode`. */
export interface DiagramSceneErdField {
    Name: string;
    Type: string;
    PrimaryKey: boolean;
    Nullable: boolean;
}

export interface DiagramSceneGroup extends DiagramSceneElementBase {
    LocalID: string;
    OriginalID?: string;
    Kind: DiagramGroup['Kind'];
    ParentGroupID?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    HeaderBounds: DiagramRect;
    Collapsed: boolean;
    Label: string;
    Subtitle?: string;
    AccentColor: string;
    IsDynamicPlaceholder: boolean;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    TextTruncated: boolean;
}

export interface DiagramSceneNode extends DiagramSceneElementBase {
    LocalID: string;
    OriginalID?: string;
    Kind: DiagramShapeKind;
    GroupID?: string;
    Position: DiagramPoint;
    Size: DiagramSize;
    Collapsed: boolean;
    Status: DiagramNodeStatus;
    Label: string;
    Subtitle?: string;
    TargetPageID?: string;
    AccentColor: string;
    IsMaskedCard: boolean;
    Pinned: boolean;
    ErdFields?: readonly DiagramSceneErdField[];
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    SubtitleRuns: readonly DiagramSceneTextRun[];
    Ports: readonly DiagramScenePort[];
    Badges: readonly DiagramSceneBadge[];
    HiddenBadgeCount: number;
    BadgesTruncated: boolean;
    CardSlot?: DiagramSceneCardSlot;
    CardSlotOmitted: boolean;
    TextTruncated: boolean;
}

export interface DiagramSceneEdge {
    ID: string;
    LocalID: string;
    OriginalID?: string;
    LayerID: string;
    ZIndex: number;
    SourceNodeID: string;
    TargetNodeID: string;
    SourceLocalID: string;
    TargetLocalID: string;
    /** Set when `SourceNodeID` is hidden inside a collapsed group and the edge re-anchors to that group's header. */
    ReanchoredSourceGroupID?: string;
    /** Set when `TargetNodeID` is hidden inside a collapsed group and the edge re-anchors to that group's header. */
    ReanchoredTargetGroupID?: string;
    SourcePortID?: string;
    TargetPortID?: string;
    Routing: DiagramEdgeRouting;
    LineStyle: DiagramEdgeLineStyle;
    Color: string;
    StrokeWidth: number;
    PathD: string;
    /** Stroke path trimmed at start/end to meet filled and hollow marker bases cleanly. */
    LinePathD: string;
    Points: readonly DiagramPoint[];
    /** Polyline vertices corresponding to `LinePathD` (trimmed to marker bases). */
    LinePoints: readonly DiagramPoint[];
    ClippedSegments: readonly (readonly DiagramPoint[])[];
    /** Page-clipped polyline segments of the trimmed stroke path (`LinePathD`). */
    ClippedLineSegments: readonly (readonly DiagramPoint[])[];
    Bounds: DiagramBounds;
    ClippedBounds: DiagramRect;
    Clipped: boolean;
    Degraded: boolean;
    StartMarker?: DiagramSceneMarker;
    EndMarker?: DiagramSceneMarker;
    StartMarkerKind: DiagramMarkerKind;
    EndMarkerKind: DiagramMarkerKind;
    Label?: string;
    LabelPosition: DiagramPoint;
    LabelBounds?: DiagramRect;
    LabelFill?: string;
    LabelBorder?: string;
    LabelRuns: readonly DiagramSceneTextRun[];
    LabelTruncated: boolean;
}

export interface DiagramSceneAnnotation extends DiagramSceneElementBase {
    LocalID: string;
    Kind: DiagramAnnotation['Kind'];
    Position: DiagramPoint;
    Size: DiagramSize;
    Tone: DiagramBadgeTone;
    Text: string;
    AnchorPoint?: DiagramPoint;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    CardSlot?: DiagramSceneCardSlot;
    CardSlotOmitted: boolean;
    TextTruncated: boolean;
}

export interface DiagramScenePaintItem {
    Kind: 'group' | 'edge' | 'node' | 'annotation';
    ID: string;
    Index: number;
}

export interface BuildDiagramSceneOptions {
    Padding?: number;
    /** Clip elements and bounds to explicit `page.Size` when present (default `true`). */
    ClipToPage?: boolean;
    MaxTokens?: number;
    DefaultRouting?: DiagramEdgeRouting;
    DefaultDirection?: DiagramLayoutDirection;
    MeasuredSizes?: DiagramNodeSizeLookup;
    RouteCache?: DiagramRouteCache;
    OmittedSideDefaults?: DiagramOmittedSideDefaults;
    /** When true, masks all bound cards as `"Restricted card"` and replaces dynamic groups with placeholders. */
    MaskLiveCards?: boolean;
    /** When true, omits original document/record IDs and emits anonymous local ordinal IDs only. */
    AnonymizeIds?: boolean;
    /** When true, omits arbitrary annotation text (required for shared frozen snapshots). */
    OmitAnnotations?: boolean;
}

export interface DiagramScene {
    DocumentID: string;
    Title: string;
    PageID: string;
    PageName: string;
    Appearance: DiagramAppearance;
    Theme: DiagramResolvedTheme;
    Background: string;
    ShowGrid?: boolean;
    HasExplicitPageSize: boolean;
    ClipToPage: boolean;
    ViewBox: DiagramRect;
    ClipRect: DiagramRect;
    Bounds: DiagramBounds;
    ContentBounds: DiagramBounds;
    Groups: readonly DiagramSceneGroup[];
    Edges: readonly DiagramSceneEdge[];
    Nodes: readonly DiagramSceneNode[];
    Annotations: readonly DiagramSceneAnnotation[];
    CardSlots: readonly DiagramSceneCardSlot[];
    PaintOrder: readonly DiagramScenePaintItem[];
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
    if (value && typeof value === 'object' && !seen.has(value)) {
        seen.add(value);
        for (const prop of Object.values(value as Record<string, unknown>)) deepFreeze(prop, seen);
        if (!Object.isFrozen(value)) Object.freeze(value);
    }
    return value;
}

function resolvePageBackground(page: DiagramPage, theme: DiagramResolvedTheme): string {
    const token = page.BackgroundToken?.trim();
    if (!token) return theme.Background;
    if (token.startsWith('--')) {
        return ResolveConcreteColor(`var(${token})`, theme.Appearance, theme.CssTokens, theme.Background, 'Page.BackgroundToken');
    }
    const roles: Readonly<Record<string, string>> = {
        background: theme.Background, canvas: theme.Background, surface: theme.Surface,
        surfacecard: theme.SurfaceCard, card: theme.SurfaceCard, surfacesunken: theme.SurfaceSunken, sunken: theme.SurfaceSunken,
    };
    const hit = roles[token.toLowerCase()];
    if (!hit) throw new Error(`Page.BackgroundToken: unknown semantic role "${token}"`);
    return hit;
}

function resolveThemeFontMetrics(theme: DiagramResolvedTheme): ThemeFontMetrics {
    return {
        HeadingIsMono: ValidateDiagramFontStack(theme.HeadingFont, theme.CssTokens, 'Theme.HeadingFont').StandardFace === 'Courier',
        BodyIsMono: ValidateDiagramFontStack(theme.BodyFont, theme.CssTokens, 'Theme.BodyFont').StandardFace === 'Courier',
    };
}

function measureEdgeLabelSize(label: string | undefined, theme: DiagramResolvedTheme, bodyIsMono: boolean): DiagramSize {
    const trimmed = label?.trim();
    if (!trimmed) return { Width: 0, Height: 0 };
    const maxTextW = MAX_EDGE_LABEL_WIDTH_PX - EDGE_LABEL_PAD_X_PX * 2;
    const probe = LayoutDiagramText(trimmed, {
        Box: { X: 0, Y: 0, Width: maxTextW, Height: MAX_EDGE_LABEL_LINES * r2(EDGE_LABEL_FONT_SIZE_PX * 1.3) + 1 },
        FontFamily: theme.BodyFont,
        FontSize: EDGE_LABEL_FONT_SIZE_PX,
        FontWeight: 500,
        Align: 'center',
        Color: theme.TextPrimary,
        MaxLines: MAX_EDGE_LABEL_LINES,
        IsMono: bodyIsMono,
    });
    const contentW =
        probe.Truncated && probe.Bounds.Width >= maxTextW - EDGE_LABEL_FONT_SIZE_PX * 2 ? maxTextW : probe.Bounds.Width;
    const width = Math.min(
        MAX_EDGE_LABEL_WIDTH_PX,
        Math.max(MIN_EDGE_LABEL_WIDTH_PX, Math.ceil(contentW + EDGE_LABEL_PAD_X_PX * 2)),
    );
    const height = Math.max(MIN_EDGE_LABEL_HEIGHT_PX, Math.ceil(probe.Bounds.Height + EDGE_LABEL_PAD_Y_PX * 2));
    return { Width: width, Height: height };
}

function buildCardSlot(
    ownerID: string,
    ownerKind: 'node' | 'annotation',
    card: DiagramCard,
    rawBounds: DiagramRect,
    ownerFill: string,
    clipRect: DiagramRect,
    clipToPage: boolean,
    theme: DiagramResolvedTheme,
    bodyIsMono: boolean,
): DiagramSceneCardSlot | undefined {
    const bounds = clipToPage ? ClipRectToBounds(rawBounds, clipRect) : rawBounds;
    if (!bounds || bounds.Width < MIN_CARD_SLOT_WIDTH_PX || bounds.Height < MIN_CARD_SLOT_HEIGHT_PX) return undefined;
    const fill = theme.SurfaceCard;
    const border = EnsureDiagramContrast(theme.BorderStrong, [ownerFill, fill], MIN_GRAPHICAL_CONTRAST_RATIO);
    const textColor = EnsureDiagramContrast(theme.TextSecondary, [fill], MIN_TEXT_CONTRAST_RATIO);
    const padX = Math.min(8, bounds.Width * 0.12);
    const padY = Math.min(2, bounds.Height * 0.1);
    const innerH = Math.max(0, bounds.Height - padY * 2);
    const maxLines = Math.min(2, Math.max(1, Math.floor(innerH / r2(11 * 1.3))));
    const layout = LayoutDiagramText(RESTRICTED_CARD_PLACEHOLDER_LABEL, {
        Box: { X: bounds.X + padX, Y: bounds.Y + padY, Width: Math.max(0, bounds.Width - padX * 2), Height: innerH },
        FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 500, Align: 'center', Color: textColor, MaxLines: maxLines, IsMono: bodyIsMono,
    });
    return {
        OwnerID: ownerID, OwnerKind: ownerKind, Bounds: bounds, CardKind: card.Kind,
        Display: card.Kind === 'LiveEntityRecord' ? 'live-record' : card.Display,
        PlaceholderText: RESTRICTED_CARD_PLACEHOLDER_LABEL, PlaceholderRuns: layout.Runs,
        Fill: fill, Border: border, TextColor: textColor, BorderRadius: 6,
    };
}

interface BadgeLayoutResult {
    Badges: DiagramSceneBadge[];
    HiddenBadgeCount: number;
    BadgesTruncated: boolean;
}

interface PlacedBadgeSlot {
    Badge: DiagramBadge;
    Text: string;
    Bounds: DiagramRect;
}

const badgeDisplayText = (badge: DiagramBadge): string => (badge.Value ? `${badge.Label}: ${badge.Value}` : badge.Label);
const badgePillWidth = (text: string, maxWidth: number, isMono: boolean): number =>
    Math.min(maxWidth, r2(MeasureDiagramTextWidth(text, 10, 500, isMono) + BADGE_PAD_X_PX * 2));
const badgeRowsHeight = (rows: number): number => (rows <= 0 ? 0 : rows * BADGE_HEIGHT_PX + (rows - 1) * BADGE_GAP_PX);

function measureBadgeRows(badges: readonly DiagramBadge[], maxWidth: number, isMono: boolean): number {
    if (!badges.length || maxWidth < MIN_BADGE_AREA_WIDTH_PX) return 0;
    let rows = 1;
    let cx = 0;
    for (const badge of badges) {
        const w = badgePillWidth(badgeDisplayText(badge), maxWidth, isMono);
        if (cx > 0 && cx + w > maxWidth + BADGE_WIDTH_FLOAT_EPSILON) {
            rows++;
            cx = w + BADGE_GAP_PX;
        } else {
            cx += w + BADGE_GAP_PX;
        }
    }
    return rows;
}

function computeFittingBadgeRows(neededRows: number, availHeight: number, availWidth: number): number {
    if (neededRows <= 0 || availWidth < MIN_BADGE_AREA_WIDTH_PX || availHeight + 0.01 < BADGE_HEIGHT_PX) return 0;
    const maxRows = Math.floor((availHeight + BADGE_GAP_PX + 0.01) / (BADGE_HEIGHT_PX + BADGE_GAP_PX));
    return Math.min(neededRows, Math.max(0, maxRows));
}

function buildBadgePill(
    label: string,
    value: string,
    text: string,
    tone: DiagramBadgeTone,
    customColor: string | undefined,
    bounds: DiagramRect,
    nodeFill: string,
    theme: DiagramResolvedTheme,
    bodyIsMono: boolean,
    isOverflow = false,
): { Badge: DiagramSceneBadge; Truncated: boolean } | null {
    const pal = theme.Tones[tone];
    const custom = customColor
        ? ResolveConcreteColor(customColor, theme.Appearance, theme.CssTokens, nodeFill, 'Badge.Color')
        : undefined;
    const fill = custom ? MixDiagramColors(custom, nodeFill, 0.16) : pal.Fill;
    const border = EnsureDiagramContrast(custom ?? pal.Border, [nodeFill, fill], MIN_GRAPHICAL_CONTRAST_RATIO);
    const textColor = EnsureDiagramContrast(custom ?? pal.Text, [fill], MIN_TEXT_CONTRAST_RATIO);
    const rawInnerWidth = bounds.Width - BADGE_PAD_X_PX * 2;
    const roundedInnerWidth = r2(rawInnerWidth);
    const innerWidth =
        Math.abs(roundedInnerWidth - rawInnerWidth) < BADGE_WIDTH_FLOAT_EPSILON ? roundedInnerWidth : rawInnerWidth;
    const layout = LayoutDiagramText(text, {
        Box: { X: bounds.X + BADGE_PAD_X_PX, Y: bounds.Y, Width: Math.max(8, innerWidth), Height: BADGE_HEIGHT_PX },
        FontFamily: theme.BodyFont, FontSize: 10, FontWeight: 500, Align: 'center', Color: textColor, MaxLines: 1, IsMono: bodyIsMono,
    });
    const run = layout.Runs[0];
    if (!run) return null;
    return {
        Badge: {
            Label: label, Value: value, Text: text, Tone: tone, Bounds: bounds,
            Fill: fill, Border: border, TextColor: textColor, BorderRadius: BADGE_HEIGHT_PX / 2, TextRun: run,
            ...(isOverflow ? { IsOverflow: true } : {}),
        },
        Truncated: layout.Truncated,
    };
}

function tryPlaceOverflowPill(
    kept: readonly PlacedBadgeSlot[],
    hiddenCount: number,
    area: DiagramRect,
    bodyIsMono: boolean,
): DiagramRect | null {
    const rawW = r2(MeasureDiagramTextWidth(`+${hiddenCount}`, 10, 500, bodyIsMono) + BADGE_PAD_X_PX * 2);
    if (rawW > area.Width) return null;
    let cx = area.X;
    let cy = area.Y;
    if (kept.length > 0) {
        const last = kept[kept.length - 1]!;
        cx = last.Bounds.X + last.Bounds.Width + BADGE_GAP_PX;
        cy = last.Bounds.Y;
        if (r2(cx) + rawW > area.X + area.Width + BADGE_WIDTH_FLOAT_EPSILON) {
            cx = area.X;
            cy += BADGE_HEIGHT_PX + BADGE_GAP_PX;
        }
    }
    if (cy + BADGE_HEIGHT_PX > area.Y + area.Height + 0.01) return null;
    const clampedY = r2(Math.max(area.Y, Math.min(cy, area.Y + area.Height - BADGE_HEIGHT_PX)));
    return { X: r2(cx), Y: clampedY, Width: rawW, Height: BADGE_HEIGHT_PX };
}

function layoutNodeBadges(
    badges: readonly DiagramBadge[] | undefined,
    area: DiagramRect,
    nodeFill: string,
    theme: DiagramResolvedTheme,
    bodyIsMono: boolean,
): BadgeLayoutResult {
    if (!badges?.length) return { Badges: [], HiddenBadgeCount: 0, BadgesTruncated: false };
    if (area.Height + 0.01 < BADGE_HEIGHT_PX || area.Width < MIN_BADGE_AREA_WIDTH_PX) {
        return { Badges: [], HiddenBadgeCount: badges.length, BadgesTruncated: true };
    }
    const placed: PlacedBadgeSlot[] = [];
    let cx = area.X;
    let cy = area.Y;
    for (const badge of badges) {
        const text = badgeDisplayText(badge);
        const pillW = badgePillWidth(text, area.Width, bodyIsMono);
        if (cx > area.X && r2(cx) + pillW > area.X + area.Width + BADGE_WIDTH_FLOAT_EPSILON) {
            cx = area.X;
            cy += BADGE_HEIGHT_PX + BADGE_GAP_PX;
        }
        if (cy + BADGE_HEIGHT_PX > area.Y + area.Height + 0.01) break;
        const clampedY = r2(Math.max(area.Y, Math.min(cy, area.Y + area.Height - BADGE_HEIGHT_PX)));
        placed.push({ Badge: badge, Text: text, Bounds: { X: r2(cx), Y: clampedY, Width: pillW, Height: BADGE_HEIGHT_PX } });
        cx += pillW + BADGE_GAP_PX;
    }

    let overflowBounds: DiagramRect | null = null;
    if (placed.length < badges.length) {
        while (true) {
            const cand = tryPlaceOverflowPill(placed, badges.length - placed.length, area, bodyIsMono);
            if (cand) {
                overflowBounds = cand;
                break;
            }
            if (placed.length === 0) break;
            placed.pop();
        }
    }

    const hiddenCount = badges.length - placed.length;
    const results: DiagramSceneBadge[] = [];
    let anyTruncated = hiddenCount > 0;
    for (const slot of placed) {
        const built = buildBadgePill(
            slot.Badge.Label, slot.Badge.Value, slot.Text, slot.Badge.Tone ?? 'neutral',
            slot.Badge.Color, slot.Bounds, nodeFill, theme, bodyIsMono,
        );
        if (built) {
            results.push(built.Badge);
            if (built.Truncated) anyTruncated = true;
        }
    }
    if (overflowBounds && hiddenCount > 0) {
        const label = `+${hiddenCount}`;
        const built = buildBadgePill(label, '', label, 'neutral', undefined, overflowBounds, nodeFill, theme, bodyIsMono, true);
        if (built) results.push(built.Badge);
    }
    return { Badges: results, HiddenBadgeCount: hiddenCount, BadgesTruncated: anyTruncated };
}

function layoutGroupHeaderText(
    label: string,
    subtitle: string | undefined,
    headerBox: DiagramRect,
    headerFill: string,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): { Runs: DiagramSceneTextRun[]; Truncated: boolean } {
    const titleColor = EnsureDiagramContrast(theme.TextPrimary, [headerFill], MIN_TEXT_CONTRAST_RATIO);
    const trimmedSub = subtitle?.trim().replace(/\s+/g, ' ');
    if (!trimmedSub) {
        const titleLayout = LayoutDiagramText(label, {
            Box: headerBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: 'left', Color: titleColor, MaxLines: 1,
            IsMono: fontMetrics.HeadingIsMono,
        });
        return { Runs: [...titleLayout.Runs], Truncated: titleLayout.Truncated || (Boolean(label.trim()) && titleLayout.Runs.length === 0) };
    }
    const totalW = headerBox.Width;
    const titleNaturalW = Math.ceil(MeasureDiagramTextWidth(label.trim().replace(/\s+/g, ' '), 13, 600, fontMetrics.HeadingIsMono));
    const subNaturalW = Math.ceil(MeasureDiagramTextWidth(trimmedSub, 11, 400, fontMetrics.BodyIsMono));
    const remForSub = totalW - titleNaturalW - GROUP_HEADER_GAP_PX;
    if (remForSub < MIN_GROUP_SUBTITLE_WIDTH_PX) {
        const titleLayout = LayoutDiagramText(label, {
            Box: headerBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: 'left', Color: titleColor, MaxLines: 1,
            IsMono: fontMetrics.HeadingIsMono,
        });
        return { Runs: [...titleLayout.Runs], Truncated: true };
    }
    const titleBoxW = Math.min(totalW - GROUP_HEADER_GAP_PX - Math.min(subNaturalW, remForSub), titleNaturalW);
    const subX = r2(headerBox.X + titleBoxW + GROUP_HEADER_GAP_PX);
    const subBoxW = r2(Math.max(0, headerBox.X + totalW - subX));
    const titleLayout = LayoutDiagramText(label, {
        Box: { X: headerBox.X, Y: headerBox.Y, Width: r2(titleBoxW), Height: headerBox.Height },
        FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: 'left', Color: titleColor, MaxLines: 1,
        IsMono: fontMetrics.HeadingIsMono,
    });
    const subColor = EnsureDiagramContrast(theme.TextSecondary, [headerFill], MIN_TEXT_CONTRAST_RATIO);
    const subLayout = LayoutDiagramText(trimmedSub, {
        Box: { X: subX, Y: headerBox.Y, Width: subBoxW, Height: headerBox.Height },
        FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 400, Align: 'right', Color: subColor, MaxLines: 1,
        IsMono: fontMetrics.BodyIsMono,
    });
    return {
        Runs: [...titleLayout.Runs, ...subLayout.Runs],
        Truncated: titleLayout.Truncated || subLayout.Truncated || subLayout.Runs.length === 0,
    };
}

function computeGroupHeaderHeight(group: DiagramGroup): number {
    return Math.min(group.Size.Height, Math.max(24, group.HeaderHeight ?? DEFAULT_GROUP_HEADER_PX));
}

function buildGroupScene(
    group: DiagramGroup,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): DiagramSceneGroup | null {
    const collapsed = Boolean(group.Collapsed);
    const headerH = computeGroupHeaderHeight(group);
    const bounds: DiagramRect = {
        X: group.Position.X,
        Y: group.Position.Y,
        Width: group.Size.Width,
        Height: collapsed ? headerH : group.Size.Height,
    };
    const clipped = ClipRectToBounds(bounds, clipRect);
    if (clipToPage && !clipped) return null;
    const activeRect = clipToPage && clipped ? clipped : bounds;
    const groupBackdrops = collectRectBackdrops(
        activeRect,
        { ID: group.ID, LayerID: group.LayerID!, ZIndex: group.ZIndex },
        0,
        backdropCtx,
        true,
    );
    const accent = group.AccentColor
        ? ResolveConcreteColor(group.AccentColor, theme.Appearance, theme.CssTokens, theme.SurfaceCard, 'Group.AccentColor')
        : theme.Accent;
    const bodyFill = group.Kind === 'swimlane' ? MixDiagramColors(accent, theme.SurfaceCard, 0.05) : theme.SurfaceCard;
    const headerFill = MixDiagramColors(accent, theme.SurfaceCard, theme.Appearance === 'dark' ? 0.22 : 0.12);
    const dash = group.Kind === 'group' ? { StrokeDasharray: '6 4' } : {};
    const paths: DiagramScenePath[] = collapsed
        ? [
              {
                  PathD: BuildRoundedRectPath(bounds.X, bounds.Y, bounds.Width, headerH, 12),
                  Fill: headerFill,
                  Stroke: EnsureDiagramContrast(theme.BorderStrong, [...groupBackdrops, headerFill], MIN_GRAPHICAL_CONTRAST_RATIO),
                  StrokeWidth: 1.5,
                  ...dash,
              },
          ]
        : [
              {
                  PathD: BuildRoundedRectPath(bounds.X, bounds.Y, bounds.Width, bounds.Height, 12),
                  Fill: bodyFill,
                  FillOpacity: 0.88,
                  Stroke: EnsureDiagramContrast(
                      theme.BorderStrong,
                      [...groupBackdrops, bodyFill, headerFill, ...groupBackdrops.map((bg) => MixDiagramColors(bodyFill, bg, 0.88))],
                      MIN_GRAPHICAL_CONTRAST_RATIO,
                  ),
                  StrokeWidth: 1.5,
                  ...dash,
              },
              { PathD: BuildTopRoundedRectPath(bounds.X, bounds.Y, bounds.Width, headerH, 12), Fill: headerFill, Stroke: 'none', StrokeWidth: 0 },
              {
                  PathD: `M ${r2(bounds.X)} ${r2(bounds.Y + headerH)} L ${r2(bounds.X + bounds.Width)} ${r2(bounds.Y + headerH)}`,
                  Fill: 'none', Stroke: theme.Border, StrokeWidth: 1,
              },
          ];
    const headerBox: DiagramRect = { X: bounds.X + 14, Y: bounds.Y + 2, Width: Math.max(16, bounds.Width - 28), Height: Math.max(16, headerH - 4) };
    const headerText = layoutGroupHeaderText(group.Label, group.Subtitle, headerBox, headerFill, theme, fontMetrics);
    return {
        ID: group.ID, LocalID: group.ID, OriginalID: group.ID, Kind: group.Kind,
        ...(group.ParentGroupID ? { ParentGroupID: group.ParentGroupID } : {}),
        LayerID: group.LayerID!, ZIndex: group.ZIndex ?? 0,
        Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height },
        Bounds: bounds, ClippedBounds: clipped ?? bounds,
        HeaderBounds: { X: bounds.X, Y: bounds.Y, Width: bounds.Width, Height: headerH },
        Clipped: !IsRectInsideBounds(bounds, clipRect), Locked: Boolean(group.Locked) || layerLocked,
        Collapsed: collapsed, Label: group.Label, Subtitle: group.Subtitle,
        AccentColor: accent, IsDynamicPlaceholder: Boolean(group.Binding),
        Paths: paths, TextRuns: headerText.Runs, TextTruncated: headerText.Truncated,
    };
}

interface OverlayAccumulator {
    R: number;
    G: number;
    B: number;
    Transmittance: number;
}

function createOverlayAccumulator(): OverlayAccumulator {
    return { R: 0, G: 0, B: 0, Transmittance: 1 };
}

function compositeOverAccumulator(acc: OverlayAccumulator, baseHex: string): string {
    if (acc.Transmittance >= 1) return baseHex;
    const rgba = ParseDiagramColorRgba(baseHex);
    if (!rgba) return FormatDiagramHexColor(acc);
    return FormatDiagramHexColor({
        R: acc.R + acc.Transmittance * rgba.R,
        G: acc.G + acc.Transmittance * rgba.G,
        B: acc.B + acc.Transmittance * rgba.B,
    });
}

function pushOverlayUnderAccumulator(acc: OverlayAccumulator, fillHex: string, opacity: number): boolean {
    const alpha = Math.max(0, Math.min(1, opacity));
    if (alpha <= 0) return false;
    const rgba = ParseDiagramColorRgba(fillHex);
    if (rgba) {
        const weight = acc.Transmittance * alpha;
        acc.R += weight * rgba.R;
        acc.G += weight * rgba.G;
        acc.B += weight * rgba.B;
    }
    acc.Transmittance *= 1 - alpha;
    return acc.Transmittance <= OPAQUE_TRANSMITTANCE_THRESHOLD;
}

function resolveGroupBackdropColors(
    groupID: string | null | undefined,
    ctx: BackdropSceneContext,
): readonly string[] {
    if (!groupID) return [ctx.PageBackground];
    const cached = ctx.GroupBackdropCache.Get(groupID);
    if (cached) return cached;

    const acc = createOverlayAccumulator();
    let innermostRaw: string | undefined;
    let lastFill = ctx.PageBackground;
    let fullyCovered = false;
    let allAncestorsBuilt = true;
    const seen = new DiagramIdSet();
    let curID: string | null | undefined = groupID;
    while (curID && !seen.Has(curID)) {
        seen.Add(curID);
        const sceneGroup = ctx.GroupSceneMap.Get(curID);
        if (!sceneGroup) {
            if (ctx.GroupMap.Has(curID)) allAncestorsBuilt = false;
        } else {
            const body = sceneGroup.Paths[0];
            const opacity = body?.FillOpacity ?? 1;
            if (body && body.Fill !== 'none' && opacity > 0) {
                if (innermostRaw === undefined) innermostRaw = body.Fill;
                lastFill = body.Fill;
                if (pushOverlayUnderAccumulator(acc, body.Fill, opacity)) {
                    fullyCovered = true;
                    break;
                }
            }
        }
        curID = ctx.GroupMap.Get(curID)?.ParentGroupID;
    }

    let result: readonly string[];
    if (innermostRaw === undefined) {
        result = [ctx.PageBackground];
    } else {
        const composited = compositeOverAccumulator(acc, fullyCovered ? lastFill : ctx.PageBackground);
        result = composited === innermostRaw ? [composited] : [composited, innermostRaw];
    }
    if (allAncestorsBuilt) ctx.GroupBackdropCache.Set(groupID, result);
    return result;
}

function allocateNodeBadgesAndSlot(
    node: DiagramNode,
    rect: DiagramRect,
    textBox: DiagramRect,
    cardSlotBox: DiagramRect | undefined,
    nodeFill: string,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): { LabelArea: DiagramRect; SlotBox?: DiagramRect; BadgeLayout: BadgeLayoutResult } {
    const badges = node.Badges;
    if (!badges?.length) {
        return { LabelArea: textBox, SlotBox: cardSlotBox, BadgeLayout: { Badges: [], HiddenBadgeCount: 0, BadgesTruncated: false } };
    }
    if (cardSlotBox) {
        const neededRows = measureBadgeRows(badges, cardSlotBox.Width, fontMetrics.BodyIsMono);
        const minSlotH = Math.max(MIN_CARD_SLOT_HEIGHT_PX, Math.min(PREFERRED_CARD_SLOT_FLOOR_PX, cardSlotBox.Height * 0.45));
        const fittingRows = computeFittingBadgeRows(neededRows, cardSlotBox.Height - CARD_BADGE_GAP_PX - minSlotH, cardSlotBox.Width);
        if (fittingRows <= 0) {
            return { LabelArea: textBox, SlotBox: cardSlotBox, BadgeLayout: { Badges: [], HiddenBadgeCount: badges.length, BadgesTruncated: true } };
        }
        const badgeH = badgeRowsHeight(fittingRows);
        const slotH = r2(cardSlotBox.Height - badgeH - CARD_BADGE_GAP_PX);
        const adjustedSlot: DiagramRect = { X: cardSlotBox.X, Y: cardSlotBox.Y, Width: cardSlotBox.Width, Height: slotH };
        const badgeArea: DiagramRect = { X: cardSlotBox.X, Y: r2(cardSlotBox.Y + slotH + CARD_BADGE_GAP_PX), Width: cardSlotBox.Width, Height: badgeH };
        return { LabelArea: textBox, SlotBox: adjustedSlot, BadgeLayout: layoutNodeBadges(badges, badgeArea, nodeFill, theme, fontMetrics.BodyIsMono) };
    }
    if (node.Kind === 'table') {
        return { LabelArea: textBox, BadgeLayout: layoutNodeBadges(badges, ComputeTableBodyBox(rect), nodeFill, theme, fontMetrics.BodyIsMono) };
    }
    const titleLineH = r2(13 * 1.3);
    const subLineH = r2(11 * 1.3);
    const hasSubText = Boolean(node.Subtitle?.trim());
    const probeBox: DiagramRect = { X: textBox.X, Y: textBox.Y, Width: textBox.Width, Height: Math.max(textBox.Height, 1000) };
    const natTitleH = Math.max(
        titleLineH,
        LayoutDiagramText(node.Label, {
            Box: probeBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: 'left', Color: theme.TextPrimary,
            IsMono: fontMetrics.HeadingIsMono,
        }).Bounds.Height,
    );
    const natSubH = hasSubText
        ? Math.max(
              subLineH,
              LayoutDiagramText(node.Subtitle!, {
                  Box: probeBox, FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 400, Align: 'left', Color: theme.TextSecondary,
                  IsMono: fontMetrics.BodyIsMono,
              }).Bounds.Height,
          )
        : 0;
    const natLabelH = natTitleH + (hasSubText ? 2 + natSubH : 0);
    const minLabelH = hasSubText ? titleLineH + 2 + subLineH : titleLineH;
    const neededRows = measureBadgeRows(badges, textBox.Width, fontMetrics.BodyIsMono);
    const neededBadgeH = badgeRowsHeight(neededRows);
    const fittingRows =
        natLabelH + BADGE_SECTION_GAP_PX + neededBadgeH <= textBox.Height + 0.01
            ? neededRows
            : computeFittingBadgeRows(neededRows, textBox.Height - minLabelH - BADGE_SECTION_GAP_PX, textBox.Width);
    if (fittingRows <= 0) {
        return { LabelArea: textBox, BadgeLayout: { Badges: [], HiddenBadgeCount: badges.length, BadgesTruncated: true } };
    }
    const badgeH = badgeRowsHeight(fittingRows);
    const labelH = r2(Math.max(0, textBox.Height - badgeH - BADGE_SECTION_GAP_PX));
    const badgeArea: DiagramRect = { X: textBox.X, Y: r2(textBox.Y + textBox.Height - badgeH), Width: textBox.Width, Height: badgeH };
    return {
        LabelArea: { X: textBox.X, Y: textBox.Y, Width: textBox.Width, Height: labelH },
        BadgeLayout: layoutNodeBadges(badges, badgeArea, nodeFill, theme, fontMetrics.BodyIsMono),
    };
}

function resolveNodeTextColorsAndBacking(
    node: DiagramNode,
    isUnfilled: boolean,
    fill: string,
    headerFill: string,
    labelArea: DiagramRect,
    hasSub: boolean,
    subH: number,
    clipRect: DiagramRect,
    clipToPage: boolean,
    nodeMeta: { ID: string; LayerID: string; ZIndex?: number },
    nodeBackdrops: readonly string[],
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
): { TitleColor: string; SubColor: string; BackingPath?: DiagramScenePath } {
    if (!isUnfilled) {
        const textBackdrops: readonly string[] =
            node.Kind === 'table' || (node.Kind === 'card' && Boolean(node.Card)) ? [headerFill] : [fill];
        return {
            TitleColor: EnsureDiagramContrast(theme.TextPrimary, textBackdrops, MIN_TEXT_CONTRAST_RATIO),
            SubColor: EnsureDiagramContrast(theme.TextSecondary, textBackdrops, MIN_TEXT_CONTRAST_RATIO),
        };
    }
    const activeLabelRect = clipToPage ? (ClipRectToBounds(labelArea, clipRect) ?? labelArea) : labelArea;
    const labelBackdrops =
        activeLabelRect.Width > 0 && activeLabelRect.Height > 0
            ? collectRectBackdrops(activeLabelRect, nodeMeta, 2, backdropCtx, true)
            : nodeBackdrops;
    const titleCand = EnsureDiagramContrast(theme.TextPrimary, labelBackdrops, MIN_TEXT_CONTRAST_RATIO);
    const subCand = EnsureDiagramContrast(theme.TextSecondary, labelBackdrops, MIN_TEXT_CONTRAST_RATIO);
    const titleWorst = node.Label.trim()
        ? Math.min(...labelBackdrops.map((bg) => ComputeDiagramContrastRatio(titleCand, bg)))
        : MIN_TEXT_CONTRAST_RATIO;
    const subWorst =
        hasSub && subH > 0
            ? Math.min(...labelBackdrops.map((bg) => ComputeDiagramContrastRatio(subCand, bg)))
            : MIN_TEXT_CONTRAST_RATIO;
    if (
        (titleWorst >= MIN_TEXT_CONTRAST_RATIO && subWorst >= MIN_TEXT_CONTRAST_RATIO) ||
        labelArea.Width <= 0 ||
        labelArea.Height <= 0
    ) {
        return { TitleColor: titleCand, SubColor: subCand };
    }
    const backingFill = theme.Surface;
    const backingStroke = EnsureDiagramContrast(theme.BorderStrong, labelBackdrops, MIN_GRAPHICAL_CONTRAST_RATIO);
    return {
        TitleColor: EnsureDiagramContrast(theme.TextPrimary, [backingFill], MIN_TEXT_CONTRAST_RATIO),
        SubColor: EnsureDiagramContrast(theme.TextSecondary, [backingFill], MIN_TEXT_CONTRAST_RATIO),
        BackingPath: {
            PathD: BuildRoundedRectPath(labelArea.X, labelArea.Y, labelArea.Width, labelArea.Height, Math.min(6, labelArea.Height / 4)),
            Fill: backingFill,
            Stroke: backingStroke,
            StrokeWidth: 1,
        },
    };
}

function buildNodeScene(
    node: DiagramNode,
    rect: DiagramRect,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    flowDir: DiagramLayoutDirection,
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
    omittedSides?: DiagramOmittedSideDefaults,
): DiagramSceneNode | null {
    const clipped = ClipRectToBounds(rect, clipRect);
    if (clipToPage && !clipped) return null;
    const nodeMeta = { ID: node.ID, LayerID: node.LayerID!, ZIndex: node.ZIndex };
    const nodeBackdrops = collectRectBackdrops(clipToPage && clipped ? clipped : rect, nodeMeta, 2, backdropCtx, true);
    const status: DiagramNodeStatus = node.Status ?? 'default';
    const rawAccent = node.AccentColor
        ? ResolveConcreteColor(node.AccentColor, theme.Appearance, theme.CssTokens, nodeBackdrops[0] ?? theme.Surface, 'Node.AccentColor')
        : status !== 'default'
          ? theme.Statuses[status].Accent
          : theme.Accent;
    const isUnfilled = node.Kind === 'actor';
    const fill =
        node.Kind === 'start-end'
            ? MixDiagramColors(rawAccent, theme.Surface, theme.Appearance === 'dark' ? 0.16 : 0.08)
            : node.Kind === 'note' || node.Kind === 'sticky'
              ? theme.Tones.warning.Fill
              : theme.Surface;
    const accent = isUnfilled
        ? EnsureDiagramContrast(rawAccent, nodeBackdrops, MIN_GRAPHICAL_CONTRAST_RATIO)
        : OUTLINE_ACCENT_SHAPES.has(node.Kind)
          ? EnsureDiagramContrast(rawAccent, [...nodeBackdrops, fill], MIN_GRAPHICAL_CONTRAST_RATIO)
          : rawAccent;
    const headerFill = MixDiagramColors(accent, theme.SurfaceCard, theme.Appearance === 'dark' ? 0.22 : 0.12);
    const borderBackdrops = HEADER_BAND_SHAPES.has(node.Kind)
        ? [...nodeBackdrops, fill, headerFill]
        : [...nodeBackdrops, fill];
    const borderColor = EnsureDiagramContrast(theme.BorderStrong, borderBackdrops, MIN_GRAPHICAL_CONTRAST_RATIO);
    const paths = BuildDiagramShapePaths(node.Kind, rect, fill, borderColor, accent, headerFill);
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(node.Kind, rect, Boolean(node.Card));
    for (const b of node.Badges ?? []) {
        if (b.Color) ResolveConcreteColor(b.Color, theme.Appearance, theme.CssTokens, fill, 'Badge.Color');
    }
    const { LabelArea: labelArea, SlotBox: effectiveSlotBox, BadgeLayout: badgeLayout } = allocateNodeBadgesAndSlot(
        node, rect, TextBox, CardSlotBox, fill, theme, fontMetrics,
    );
    const hasNonEmptySubtitle = Boolean(node.Subtitle?.trim());
    const hasSub = hasNonEmptySubtitle && labelArea.Height >= 22;
    const subMinH = r2(11 * 1.3);
    const titleH = hasSub
        ? labelArea.Height >= r2(13 * 1.3) + 2 + subMinH
            ? Math.min(labelArea.Height - subMinH - 2, Math.max(r2(13 * 1.3), labelArea.Height * 0.56))
            : Math.min(labelArea.Height, Math.max(12, labelArea.Height * 0.58))
        : labelArea.Height;
    const titleBox: DiagramRect = { X: labelArea.X, Y: labelArea.Y, Width: labelArea.Width, Height: titleH };
    const subTop = titleBox.Y + titleBox.Height + 2;
    const subH = Math.max(0, labelArea.Y + labelArea.Height - subTop);
    const textInk = resolveNodeTextColorsAndBacking(
        node, isUnfilled, fill, headerFill, labelArea, hasSub, subH, clipRect, clipToPage, nodeMeta, nodeBackdrops, backdropCtx, theme,
    );
    const align: 'left' | 'center' = node.Kind === 'note' || node.Kind === 'sticky' ? 'left' : 'center';
    const titleLayout = LayoutDiagramText(node.Label, {
        Box: titleBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: align,
        Color: textInk.TitleColor,
        VerticalAlign: hasSub && subH > 0 ? 'bottom' : 'middle',
        IsMono: fontMetrics.HeadingIsMono,
    });
    const subLayout =
        hasSub && subH > 0
            ? LayoutDiagramText(node.Subtitle!, {
                  Box: { X: labelArea.X, Y: subTop, Width: labelArea.Width, Height: subH },
                  FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 400, Align: align,
                  Color: textInk.SubColor,
                  VerticalAlign: 'top',
                  IsMono: fontMetrics.BodyIsMono,
              })
            : { Runs: [], Bounds: titleBox, Truncated: false };
    if (textInk.BackingPath && (titleLayout.Runs.length > 0 || subLayout.Runs.length > 0)) {
        paths.push(textInk.BackingPath);
    }
    const cardSlot = node.Card && effectiveSlotBox
        ? buildCardSlot(node.ID, 'node', node.Card, effectiveSlotBox, fill, clipRect, clipToPage, theme, fontMetrics.BodyIsMono)
        : undefined;
    const titleDropped = Boolean(node.Label.trim()) && titleLayout.Runs.length === 0;
    const subtitleDropped = hasNonEmptySubtitle && subLayout.Runs.length === 0;
    const ports: DiagramScenePort[] = ComputeDiagramPortPlacements(node, rect, flowDir, omittedSides).map((pl) => ({
        ID: pl.Port.ID, Direction: pl.Port.Direction, Side: pl.Side, Ratio: pl.Ratio,
        Point: { X: pl.Point.X, Y: pl.Point.Y }, Disabled: Boolean(pl.Port.Disabled), Label: pl.Port.Label,
    }));
    const erdFields: DiagramSceneErdField[] | undefined =
        !node.Card && node.ErdBinding
            ? ResolveVisibleErdFields(node.ErdBinding).map((f) => ({
                  Name: f.Name,
                  Type: f.Type,
                  PrimaryKey: f.PrimaryKey,
                  Nullable: f.Nullable,
              }))
            : undefined;
    return {
        ID: node.ID, LocalID: node.ID, OriginalID: node.ID, Kind: node.Kind,
        ...(node.GroupID ? { GroupID: node.GroupID } : {}),
        LayerID: node.LayerID!, ZIndex: node.ZIndex ?? 0,
        Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height },
        Bounds: { ...rect }, ClippedBounds: clipped ?? { ...rect }, Clipped: !IsRectInsideBounds(rect, clipRect),
        Locked: Boolean(node.Locked) || layerLocked, Collapsed: Boolean(node.Collapsed), Status: status,
        Label: node.Label, Subtitle: node.Subtitle, TargetPageID: node.TargetPageID, AccentColor: accent,
        IsMaskedCard: Boolean(node.Card) && node.Label === RESTRICTED_CARD_PLACEHOLDER_LABEL,
        Pinned: node.LayoutPin === 'user',
        ...(erdFields ? { ErdFields: erdFields } : {}),
        Paths: paths, TextRuns: titleLayout.Runs, SubtitleRuns: subLayout.Runs, Ports: ports,
        Badges: badgeLayout.Badges, HiddenBadgeCount: badgeLayout.HiddenBadgeCount, BadgesTruncated: badgeLayout.BadgesTruncated,
        CardSlot: cardSlot, CardSlotOmitted: Boolean(node.Card) && !cardSlot,
        TextTruncated: titleLayout.Truncated || subLayout.Truncated || titleDropped || subtitleDropped,
    };
}

function endpointNeighbor(points: readonly DiagramPoint[], fromEnd: boolean, hint: DiagramPoint): DiagramPoint {
    const tip = fromEnd ? points[points.length - 1]! : points[0]!;
    if (Math.hypot(tip.X - hint.X, tip.Y - hint.Y) > 0.01) return hint;
    const step = fromEnd ? -1 : 1;
    for (let i = fromEnd ? points.length - 2 : 1; fromEnd ? i >= 0 : i < points.length; i += step) {
        if (Math.hypot(tip.X - points[i]!.X, tip.Y - points[i]!.Y) > 0.01) return points[i]!;
    }
    return fromEnd ? points[0]! : points[points.length - 1]!;
}

function isMarkerVisible(
    marker: DiagramSceneMarker,
    clipRect: DiagramRect,
    clipToPage: boolean,
    strokeWidth: number,
): boolean {
    if (!clipToPage) return true;
    const markerBox = ComputeDiagramPathsBounds(marker.Paths);
    if (markerBox) return ClipRectToBounds(markerBox, clipRect) !== null;
    const radius = ComputeDiagramMarkerClipRadius(strokeWidth);
    const box: DiagramRect = {
        X: marker.Tip.X - radius, Y: marker.Tip.Y - radius,
        Width: radius * 2, Height: radius * 2,
    };
    return ClipRectToBounds(box, clipRect) !== null;
}

function computeExpandedEdgeBounds(
    edge: DiagramEdge,
    route: DiagramRouteResult,
    defaultRouting: DiagramEdgeRouting,
): DiagramBounds {
    const sw = edge.StrokeWidth ?? DEFAULT_EDGE_STROKE_WIDTH_PX;
    const routing = edge.Routing ?? defaultRouting;
    let minX = route.Bounds.MinX, minY = route.Bounds.MinY;
    let maxX = route.Bounds.MaxX, maxY = route.Bounds.MaxY;
    const includeRect = (rect: DiagramRect): void => {
        minX = Math.min(minX, rect.X);
        minY = Math.min(minY, rect.Y);
        maxX = Math.max(maxX, rect.X + rect.Width);
        maxY = Math.max(maxY, rect.Y + rect.Height);
    };
    const wirePad = Math.max(BASE_ROUTE_MARKER_MARGIN_PX, Math.ceil(sw / 2));
    if (wirePad > BASE_ROUTE_MARKER_MARGIN_PX) {
        for (const pt of route.Points) {
            includeRect({ X: pt.X - wirePad, Y: pt.Y - wirePad, Width: wirePad * 2, Height: wirePad * 2 });
        }
        if (routing === 'curved' && route.Points.length >= 2) {
            const p0 = route.Points[0]!, p3 = route.Points[route.Points.length - 1]!;
            const c1 = route.SecondPoint, c2 = route.PenultimatePoint;
            const evalCoord = (a: number, b: number, c: number, d: number, t: number): number => {
                const mt = 1 - t;
                return mt ** 3 * a + 3 * mt ** 2 * t * b + 3 * mt * t ** 2 * c + t ** 3 * d;
            };
            for (const tx of ComputeCubicExtrema1D(p0.X, c1.X, c2.X, p3.X)) {
                const x = evalCoord(p0.X, c1.X, c2.X, p3.X, tx);
                minX = Math.min(minX, x - wirePad);
                maxX = Math.max(maxX, x + wirePad);
            }
            for (const ty of ComputeCubicExtrema1D(p0.Y, c1.Y, c2.Y, p3.Y)) {
                const y = evalCoord(p0.Y, c1.Y, c2.Y, p3.Y, ty);
                minY = Math.min(minY, y - wirePad);
                maxY = Math.max(maxY, y + wirePad);
            }
        }
    }
    const startTip = route.Points[0]!;
    const endTip = route.Points[route.Points.length - 1]!;
    const startKind = ResolveEffectiveMarkerKind(edge.StartMarker, 'none', edge.SourceCardinality);
    const endKind = ResolveEffectiveMarkerKind(edge.EndMarker, 'arrow', edge.TargetCardinality);
    const startProbe = BuildDiagramMarkerGeometry(startKind, 'start', startTip, endpointNeighbor(route.Points, false, route.SecondPoint), '#000000', '#ffffff', sw);
    const endProbe = BuildDiagramMarkerGeometry(endKind, 'end', endTip, endpointNeighbor(route.Points, true, route.PenultimatePoint), '#000000', '#ffffff', sw);
    for (const probe of [startProbe, endProbe]) {
        const mb = probe ? ComputeDiagramPathsBounds(probe.Paths) : null;
        if (mb) includeRect(mb);
    }
    return {
        MinX: r2(minX), MinY: r2(minY), MaxX: r2(maxX), MaxY: r2(maxY),
        Width: Math.max(1, r2(maxX - minX)), Height: Math.max(1, r2(maxY - minY)),
    };
}

type PaintComparatorFn = ReturnType<typeof DiagramPaintComparator>;

interface NodeGridEntry {
    Node: DiagramSceneNode;
    Filled: DiagramRect;
}

function rectsTouchOrOverlap(a: DiagramRect, b: DiagramRect): boolean {
    return a.X <= b.X + b.Width && a.X + a.Width >= b.X && a.Y <= b.Y + b.Height && a.Y + a.Height >= b.Y;
}

function computeSpatialCellSize(rects: Iterable<DiagramRect>): number {
    let sum = 0;
    let count = 0;
    for (const r of rects) {
        sum += Math.max(r.Width, r.Height);
        count++;
        if (count >= 64) break;
    }
    if (count === 0) return DEFAULT_SPATIAL_CELL_SIZE_PX;
    return Math.max(MIN_SPATIAL_CELL_SIZE_PX, Math.min(MAX_SPATIAL_CELL_SIZE_PX, Math.round((sum / count) * 1.5)));
}

interface SpatialGridItem<T> {
    Rect: DiagramRect;
    Seq: number;
    Value: T;
}

class DescendingRectStream<T> {
    private readonly items: readonly SpatialGridItem<T>[];
    private readonly rect: DiagramRect;
    private readonly buckets: readonly (readonly number[])[] | null;
    private readonly cursors: number[] | null;
    private readonly visitedStamp: number[];
    private readonly stamp: number;
    private directIndex: number;
    private current: SpatialGridItem<T> | undefined;

    public constructor(
        items: readonly SpatialGridItem<T>[],
        rect: DiagramRect,
        buckets: readonly (readonly number[])[] | null,
        visitedStamp: number[],
        stamp: number,
    ) {
        this.items = items;
        this.rect = rect;
        this.buckets = buckets;
        this.cursors = buckets ? buckets.map((b) => b.length - 1) : null;
        this.visitedStamp = visitedStamp;
        this.stamp = stamp;
        this.directIndex = buckets ? -1 : items.length - 1;
        this.advance();
    }

    public PeekSeq(): number {
        return this.current ? this.current.Seq : -1;
    }

    public Pop(): T {
        const value = this.current!.Value;
        this.advance();
        return value;
    }

    private advance(): void {
        if (!this.buckets || !this.cursors) {
            while (this.directIndex >= 0) {
                const entry = this.items[this.directIndex--]!;
                if (rectsTouchOrOverlap(this.rect, entry.Rect)) {
                    this.current = entry;
                    return;
                }
            }
            this.current = undefined;
            return;
        }
        while (true) {
            const idx = this.popMaxBucketIndex();
            if (idx < 0) {
                this.current = undefined;
                return;
            }
            if (this.visitedStamp[idx] === this.stamp) continue;
            this.visitedStamp[idx] = this.stamp;
            const entry = this.items[idx]!;
            if (rectsTouchOrOverlap(this.rect, entry.Rect)) {
                this.current = entry;
                return;
            }
        }
    }

    private popMaxBucketIndex(): number {
        const buckets = this.buckets!;
        const cursors = this.cursors!;
        if (buckets.length === 1) {
            const pos = cursors[0]!;
            if (pos < 0) return -1;
            cursors[0] = pos - 1;
            return buckets[0]![pos]!;
        }
        let bestBucket = -1;
        let bestIdx = -1;
        for (let b = 0; b < buckets.length; b++) {
            const pos = cursors[b]!;
            if (pos < 0) continue;
            const idx = buckets[b]![pos]!;
            if (idx > bestIdx) {
                bestIdx = idx;
                bestBucket = b;
            }
        }
        if (bestBucket < 0) return -1;
        cursors[bestBucket] = cursors[bestBucket]! - 1;
        return bestIdx;
    }
}

function isSafeCellRange(c0: number, c1: number): boolean {
    return (
        Number.isSafeInteger(c0) &&
        Number.isSafeInteger(c1) &&
        Number.isSafeInteger(c1 + 1) &&
        Number.isSafeInteger(c1 - c0 + 1)
    );
}

function segmentIntersectsRect(a: DiagramPoint, b: DiagramPoint, rect: DiagramRect): boolean {
    const rMaxX = rect.X + rect.Width;
    const rMaxY = rect.Y + rect.Height;
    if (Math.max(a.X, b.X) < rect.X || Math.min(a.X, b.X) > rMaxX) return false;
    if (Math.max(a.Y, b.Y) < rect.Y || Math.min(a.Y, b.Y) > rMaxY) return false;
    const dx = b.X - a.X;
    const dy = b.Y - a.Y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return true;
    let t0 = 0;
    let t1 = 1;
    if (Math.abs(dx) < 1e-9) {
        if (a.X < rect.X || a.X > rMaxX) return false;
    } else {
        const tx1 = (rect.X - a.X) / dx;
        const tx2 = (rMaxX - a.X) / dx;
        t0 = Math.max(t0, Math.min(tx1, tx2));
        t1 = Math.min(t1, Math.max(tx1, tx2));
        if (t0 > t1) return false;
    }
    if (Math.abs(dy) < 1e-9) {
        if (a.Y < rect.Y || a.Y > rMaxY) return false;
    } else {
        const ty1 = (rect.Y - a.Y) / dy;
        const ty2 = (rMaxY - a.Y) / dy;
        t0 = Math.max(t0, Math.min(ty1, ty2));
        t1 = Math.min(t1, Math.max(ty1, ty2));
        if (t0 > t1) return false;
    }
    return t0 <= t1;
}

class SpatialRectGrid<T> {
    private readonly cellSize: number;
    private readonly items: SpatialGridItem<T>[] = [];
    private readonly rows = new Map<number, Map<number, number[]>>();
    private readonly oversized: number[] = [];
    private readonly visitedStamp: number[] = [];
    private queryStamp = 0;
    private minCx = Number.POSITIVE_INFINITY;
    private maxCx = Number.NEGATIVE_INFINITY;
    private minCy = Number.POSITIVE_INFINITY;
    private maxCy = Number.NEGATIVE_INFINITY;

    public constructor(cellSize: number) {
        this.cellSize = Math.max(MIN_SPATIAL_CELL_SIZE_PX, cellSize);
    }

    public Insert(rect: DiagramRect, value: T, seq: number): void {
        const idx = this.items.length;
        this.items.push({ Rect: rect, Seq: seq, Value: value });
        this.visitedStamp.push(0);
        const cs = this.cellSize;
        const c0x = Math.floor(rect.X / cs);
        const c1x = Math.floor((rect.X + Math.max(0, rect.Width)) / cs);
        const c0y = Math.floor(rect.Y / cs);
        const c1y = Math.floor((rect.Y + Math.max(0, rect.Height)) / cs);
        const cellCount = (c1x - c0x + 1) * (c1y - c0y + 1);
        if (
            !isSafeCellRange(c0x, c1x) ||
            !isSafeCellRange(c0y, c1y) ||
            !Number.isSafeInteger(cellCount) ||
            cellCount > MAX_GRID_CELLS_PER_ITEM
        ) {
            this.oversized.push(idx);
            return;
        }
        this.minCx = Math.min(this.minCx, c0x);
        this.maxCx = Math.max(this.maxCx, c1x);
        this.minCy = Math.min(this.minCy, c0y);
        this.maxCy = Math.max(this.maxCy, c1y);
        for (let cy = c0y; cy <= c1y; cy++) {
            let row = this.rows.get(cy);
            if (!row) {
                row = new Map<number, number[]>();
                this.rows.set(cy, row);
            }
            for (let cx = c0x; cx <= c1x; cx++) {
                let bucket = row.get(cx);
                if (!bucket) {
                    bucket = [];
                    row.set(cx, bucket);
                }
                bucket.push(idx);
            }
        }
    }

    public QueryPointHighest(pt: DiagramPoint, predicate: (value: T) => boolean): T | undefined {
        if (this.items.length === 0) return undefined;
        const bestOversized = this.findHighestInBucket(this.oversized, pt, predicate);
        const cs = this.cellSize;
        const cellBucket = this.rows.get(Math.floor(pt.Y / cs))?.get(Math.floor(pt.X / cs));
        const bestCell = cellBucket ? this.findHighestInBucket(cellBucket, pt, predicate) : undefined;
        if (!bestOversized) return bestCell?.Value;
        if (!bestCell) return bestOversized.Value;
        return bestOversized.Seq > bestCell.Seq ? bestOversized.Value : bestCell.Value;
    }

    public OpenRectDescending(rect: DiagramRect): DescendingRectStream<T> {
        if (this.items.length === 0) return new DescendingRectStream(this.items, rect, [], this.visitedStamp, 0);
        const buckets: Array<readonly number[]> = [];
        if (this.oversized.length > 0) buckets.push(this.oversized);
        if (this.rows.size > 0) {
            const cs = this.cellSize;
            const c0x = Math.max(this.minCx, Math.floor(rect.X / cs));
            const c1x = Math.min(this.maxCx, Math.floor((rect.X + Math.max(0, rect.Width)) / cs));
            const c0y = Math.max(this.minCy, Math.floor(rect.Y / cs));
            const c1y = Math.min(this.maxCy, Math.floor((rect.Y + Math.max(0, rect.Height)) / cs));
            if (c0x <= c1x && c0y <= c1y) {
                const cellCount = (c1x - c0x + 1) * (c1y - c0y + 1);
                if (
                    !isSafeCellRange(c0x, c1x) ||
                    !isSafeCellRange(c0y, c1y) ||
                    !Number.isSafeInteger(cellCount) ||
                    cellCount > this.items.length
                ) {
                    return new DescendingRectStream(this.items, rect, null, this.visitedStamp, 0);
                }
                for (let cy = c0y; cy <= c1y; cy++) {
                    const row = this.rows.get(cy);
                    if (!row) continue;
                    for (let cx = c0x; cx <= c1x; cx++) {
                        const bucket = row.get(cx);
                        if (!bucket || bucket.length === 0) continue;
                        buckets.push(bucket);
                        if (buckets.length > MAX_DESCENDING_MERGE_BUCKETS) {
                            return new DescendingRectStream(this.items, rect, null, this.visitedStamp, 0);
                        }
                    }
                }
            }
        }
        return new DescendingRectStream(this.items, rect, buckets, this.visitedStamp, ++this.queryStamp);
    }

    private findHighestInBucket(
        bucket: readonly number[],
        pt: DiagramPoint,
        predicate: (value: T) => boolean,
    ): SpatialGridItem<T> | undefined {
        for (let i = bucket.length - 1; i >= 0; i--) {
            const entry = this.items[bucket[i]!]!;
            if (pointInRect(pt, entry.Rect) && predicate(entry.Value)) return entry;
        }
        return undefined;
    }

    public QueryPolyline(segments: readonly (readonly DiagramPoint[])[]): T[] {
        if (this.items.length === 0 || segments.length === 0) return [];
        const stamp = ++this.queryStamp;
        const out: T[] = [];
        this.visitBucket(this.oversized, stamp, out);
        if (this.rows.size === 0 || out.length === this.items.length) return out;
        const cs = this.cellSize;
        for (const seg of segments) {
            if (seg.length === 0) continue;
            if (seg.length === 1) {
                this.visitCell(Math.floor(seg[0]!.X / cs), Math.floor(seg[0]!.Y / cs), stamp, out);
                continue;
            }
            for (let i = 0; i < seg.length - 1; i++) {
                this.visitSegmentCells(seg[i]!, seg[i + 1]!, stamp, out);
                if (out.length === this.items.length) return out;
            }
        }
        return out;
    }

    private visitBucket(
        bucket: readonly number[],
        stamp: number,
        out: T[],
        filter?: (rect: DiagramRect) => boolean,
    ): void {
        for (let i = 0; i < bucket.length; i++) {
            const idx = bucket[i]!;
            if (this.visitedStamp[idx] === stamp) continue;
            this.visitedStamp[idx] = stamp;
            const entry = this.items[idx]!;
            if (!filter || filter(entry.Rect)) out.push(entry.Value);
        }
    }

    private visitCell(
        cx: number,
        cy: number,
        stamp: number,
        out: T[],
        filter?: (rect: DiagramRect) => boolean,
    ): void {
        const bucket = this.rows.get(cy)?.get(cx);
        if (bucket) this.visitBucket(bucket, stamp, out, filter);
    }

    private scanItemsForSegment(a: DiagramPoint, b: DiagramPoint, stamp: number, out: T[]): void {
        for (let idx = 0; idx < this.items.length; idx++) {
            if (this.visitedStamp[idx] === stamp) continue;
            const entry = this.items[idx]!;
            if (segmentIntersectsRect(a, b, entry.Rect)) {
                this.visitedStamp[idx] = stamp;
                out.push(entry.Value);
            }
        }
    }

    private visitSegmentCells(a: DiagramPoint, b: DiagramPoint, stamp: number, out: T[]): void {
        const cs = this.cellSize;
        const c0x = Math.max(this.minCx, Math.floor(Math.min(a.X, b.X) / cs));
        const c1x = Math.min(this.maxCx, Math.floor(Math.max(a.X, b.X) / cs));
        const c0y = Math.max(this.minCy, Math.floor(Math.min(a.Y, b.Y) / cs));
        const c1y = Math.min(this.maxCy, Math.floor(Math.max(a.Y, b.Y) / cs));
        if (c0x > c1x || c0y > c1y) return;
        const bboxCells = (c1x - c0x + 1) * (c1y - c0y + 1);
        if (
            isSafeCellRange(c0x, c1x) &&
            isSafeCellRange(c0y, c1y) &&
            Number.isSafeInteger(bboxCells) &&
            bboxCells <= MAX_GRID_QUERY_CELLS_BBOX &&
            bboxCells <= this.items.length
        ) {
            for (let cy = c0y; cy <= c1y; cy++) {
                const row = this.rows.get(cy);
                if (!row) continue;
                for (let cx = c0x; cx <= c1x; cx++) {
                    const bucket = row.get(cx);
                    if (bucket) this.visitBucket(bucket, stamp, out);
                }
            }
            return;
        }
        this.traverseDdaCells(a, b, c0x, c1x, c0y, c1y, stamp, out);
    }

    private traverseDdaCells(
        a: DiagramPoint,
        b: DiagramPoint,
        c0x: number,
        c1x: number,
        c0y: number,
        c1y: number,
        stamp: number,
        out: T[],
    ): void {
        const cs = this.cellSize;
        if (!isSafeCellRange(c0x, c1x) || !isSafeCellRange(c0y, c1y)) {
            this.scanItemsForSegment(a, b, stamp, out);
            return;
        }
        const spanX = c1x - c0x + 1;
        const spanY = c1y - c0y + 1;
        if (c0y === c1y) {
            if (spanX > this.items.length) {
                this.scanItemsForSegment(a, b, stamp, out);
                return;
            }
            for (let x = c0x; x <= c1x; x++) this.visitCell(x, c0y, stamp, out);
            return;
        }
        if (c0x === c1x) {
            if (spanY > this.items.length) {
                this.scanItemsForSegment(a, b, stamp, out);
                return;
            }
            for (let y = c0y; y <= c1y; y++) this.visitCell(c0x, y, stamp, out);
            return;
        }
        const clipMinX = c0x * cs;
        const clipMinY = c0y * cs;
        const clipWidth = spanX * cs;
        const clipHeight = spanY * cs;
        if (
            !Number.isSafeInteger(clipMinX) ||
            !Number.isSafeInteger(clipMinY) ||
            !Number.isSafeInteger(clipWidth) ||
            !Number.isSafeInteger(clipHeight) ||
            !Number.isSafeInteger(clipMinX + clipWidth) ||
            !Number.isSafeInteger(clipMinY + clipHeight)
        ) {
            this.scanItemsForSegment(a, b, stamp, out);
            return;
        }
        const clipped = ClipPolylineToRect([a, b], { X: clipMinX, Y: clipMinY, Width: clipWidth, Height: clipHeight });
        if (clipped.length === 0) return;
        const p0 = clipped[0]![0]!;
        const p1 = clipped[0]![1]!;
        const cx = Math.max(c0x, Math.min(c1x, Math.floor(p0.X / cs)));
        const cy = Math.max(c0y, Math.min(c1y, Math.floor(p0.Y / cs)));
        const endCx = Math.max(c0x, Math.min(c1x, Math.floor(p1.X / cs)));
        const endCy = Math.max(c0y, Math.min(c1y, Math.floor(p1.Y / cs)));
        const minX = Math.min(cx, endCx);
        const maxX = Math.max(cx, endCx);
        const minY = Math.min(cy, endCy);
        const maxY = Math.max(cy, endCy);
        const totalCells = (maxX - minX) + (maxY - minY) + 1;
        if (
            !isSafeCellRange(minX, maxX) ||
            !isSafeCellRange(minY, maxY) ||
            !Number.isSafeInteger(totalCells) ||
            totalCells > this.items.length
        ) {
            this.scanItemsForSegment(a, b, stamp, out);
            return;
        }
        if (cy === endCy) {
            for (let x = minX; x <= maxX; x++) this.visitCell(x, cy, stamp, out);
            return;
        }
        if (cx === endCx) {
            for (let y = minY; y <= maxY; y++) this.visitCell(cx, y, stamp, out);
            return;
        }
        this.stepDiagonalDda(p0, p1, cx, cy, endCx, endCy, totalCells, stamp, out);
    }

    private stepDiagonalDda(
        p0: DiagramPoint,
        p1: DiagramPoint,
        startCx: number,
        startCy: number,
        endCx: number,
        endCy: number,
        totalCells: number,
        stamp: number,
        out: T[],
    ): void {
        const cs = this.cellSize;
        let cx = startCx;
        let cy = startCy;
        const dx = p1.X - p0.X;
        const dy = p1.Y - p0.Y;
        const stepX = dx > 0 ? 1 : -1;
        const stepY = dy > 0 ? 1 : -1;
        let tMaxX = Math.abs(dx) > 1e-9 ? ((stepX > 0 ? cx + 1 : cx) * cs - p0.X) / dx : Number.POSITIVE_INFINITY;
        let tMaxY = Math.abs(dy) > 1e-9 ? ((stepY > 0 ? cy + 1 : cy) * cs - p0.Y) / dy : Number.POSITIVE_INFINITY;
        const tDeltaX = Math.abs(dx) > 1e-9 ? Math.abs(cs / dx) : Number.POSITIVE_INFINITY;
        const tDeltaY = Math.abs(dy) > 1e-9 ? Math.abs(cs / dy) : Number.POSITIVE_INFINITY;
        const maxSteps = totalCells + 1;
        this.visitCell(cx, cy, stamp, out);
        for (let step = 0; step < maxSteps && (cx !== endCx || cy !== endCy); step++) {
            if (Math.abs(tMaxX - tMaxY) <= 1e-9) {
                if (cx !== endCx) this.visitCell(cx + stepX, cy, stamp, out);
                if (cy !== endCy) this.visitCell(cx, cy + stepY, stamp, out);
                if (cx !== endCx) {
                    cx += stepX;
                    tMaxX += tDeltaX;
                }
                if (cy !== endCy) {
                    cy += stepY;
                    tMaxY += tDeltaY;
                }
            } else if (tMaxX < tMaxY && cx !== endCx) {
                cx += stepX;
                tMaxX += tDeltaX;
            } else if (cy !== endCy) {
                cy += stepY;
                tMaxY += tDeltaY;
            } else {
                cx += stepX;
                tMaxX += tDeltaX;
            }
            this.visitCell(cx, cy, stamp, out);
        }
    }
}

interface BackdropSceneContext {
    PaintComparator: PaintComparatorFn;
    GroupGrid: SpatialRectGrid<DiagramSceneGroup>;
    NodeGrid: SpatialRectGrid<NodeGridEntry>;
    GroupMap: DiagramIdMap<DiagramGroup>;
    GroupSceneMap: DiagramIdMap<DiagramSceneGroup>;
    GroupBackdropCache: DiagramIdMap<readonly string[]>;
    PageBackground: string;
}

const RECTANGULAR_FILLED_KINDS = new Set<DiagramShapeKind>([
    'process', 'card', 'table', 'swimlane', 'group', 'custom', 'subprocess', 'lifeline',
]);

function groupBodyRect(g: DiagramSceneGroup): DiagramRect {
    const top = g.HeaderBounds.Y + g.HeaderBounds.Height;
    return { X: g.Bounds.X, Y: top, Width: g.Bounds.Width, Height: Math.max(0, g.Bounds.Y + g.Bounds.Height - top) };
}

function nodeFilledRect(n: DiagramSceneNode): DiagramRect | null {
    if (n.Kind === 'actor') return null;
    if (n.Kind === 'lifeline') {
        return { X: n.Bounds.X, Y: n.Bounds.Y, Width: n.Bounds.Width, Height: Math.min(44, n.Bounds.Height * 0.3) };
    }
    return n.Bounds;
}

function pointInRect(pt: DiagramPoint, rect: DiagramRect): boolean {
    return pt.X >= rect.X && pt.X <= rect.X + rect.Width && pt.Y >= rect.Y && pt.Y <= rect.Y + rect.Height;
}

function polylineIntersectsRect(points: readonly DiagramPoint[], rect: DiagramRect): boolean {
    if (points.length === 0) return false;
    if (points.length === 1) return pointInRect(points[0]!, rect);
    return ClipPolylineToRect(points, rect).length > 0;
}

function resolvePointBackdrop(
    tip: DiagramPoint,
    targetItem: { ID: string; LayerID: string; ZIndex?: number },
    targetRank: number,
    ctx: BackdropSceneContext,
    excludeGroupID?: string,
): string {
    const cmp = ctx.PaintComparator;
    const target = { item: targetItem, rank: targetRank };
    const winner = ctx.GroupGrid.QueryPointHighest(
        tip,
        (g) => (!excludeGroupID || !DiagramIdsEqual(g.ID, excludeGroupID)) && cmp({ item: g, rank: 0 }, target) < 0,
    );
    if (!winner) return ctx.PageBackground;
    const headerPath = winner.Paths[1] ?? winner.Paths[0];
    if (pointInRect(tip, winner.HeaderBounds) && headerPath && headerPath.Fill !== 'none') return headerPath.Fill;
    return resolveGroupBackdropColors(winner.ID, ctx)[0] ?? ctx.PageBackground;
}

function collectNodeOverlapColors(
    n: DiagramSceneNode,
    overlaps: (r: DiagramRect) => boolean,
    addColor: (color: string) => void,
): void {
    const headerH =
        n.Kind === 'card'
            ? Math.min(n.Bounds.Height, Math.min(30, Math.max(20, n.Bounds.Height * 0.22)))
            : n.Kind === 'table'
              ? Math.min(34, n.Bounds.Height * 0.3)
              : n.Kind === 'swimlane'
                ? Math.min(38, n.Bounds.Height * 0.28)
                : 0;
    if (headerH > 0) {
        const headerRect: DiagramRect = { X: n.Bounds.X, Y: n.Bounds.Y, Width: n.Bounds.Width, Height: headerH };
        const bodyRect: DiagramRect = { X: n.Bounds.X, Y: n.Bounds.Y + headerH, Width: n.Bounds.Width, Height: Math.max(0, n.Bounds.Height - headerH) };
        if (overlaps(headerRect) && n.Paths[1] && n.Paths[1].Fill !== 'none') addColor(n.Paths[1].Fill);
        if (overlaps(bodyRect) && n.Paths[0] && n.Paths[0].Fill !== 'none') addColor(n.Paths[0].Fill);
    } else {
        if (n.Paths[0] && n.Paths[0].Fill !== 'none') addColor(n.Paths[0].Fill);
        if (n.Kind === 'process' && n.Paths[1] && n.Paths[1].Fill !== 'none') {
            const barRect: DiagramRect = { X: n.Bounds.X, Y: n.Bounds.Y, Width: Math.min(5, n.Bounds.Width * 0.1), Height: n.Bounds.Height };
            if (overlaps(barRect)) addColor(n.Paths[1].Fill);
        }
    }
    if (n.CardSlot && overlaps(n.CardSlot.Bounds)) addColor(n.CardSlot.Fill);
}

function nodeOpaquelyCoversRect(n: DiagramSceneNode, filled: DiagramRect, rect: DiagramRect): boolean {
    if (RECTANGULAR_FILLED_KINDS.has(n.Kind) && IsRectInsideBounds(rect, filled)) return true;
    return IsRectInsideBounds(rect, ComputeShapeContentBoxes(n.Kind, n.Bounds, false).TextBox);
}

function processGroupBackdrop(
    g: DiagramSceneGroup,
    rect: DiagramRect,
    acc: OverlayAccumulator,
    addColor: (base: string) => void,
    ctx: BackdropSceneContext,
): boolean {
    const headerPath = g.Paths[1] ?? g.Paths[0];
    if (ClipRectToBounds(rect, g.HeaderBounds) && headerPath && headerPath.Fill !== 'none') {
        addColor(headerPath.Fill);
        if (IsRectInsideBounds(rect, g.HeaderBounds)) return true;
    }
    const bodyRect = groupBodyRect(g);
    if (bodyRect.Width > 0 && bodyRect.Height > 0 && ClipRectToBounds(rect, bodyRect)) {
        const body = g.Paths[0];
        if (IsRectInsideBounds(rect, g.Bounds) && body && body.Fill !== 'none') {
            const opacity = body.FillOpacity ?? 1;
            if (opacity > 0) {
                addColor(body.Fill);
                if (opacity >= 1 || pushOverlayUnderAccumulator(acc, body.Fill, opacity)) return true;
            }
        } else {
            for (const c of resolveGroupBackdropColors(g.ID, ctx)) addColor(c);
        }
    }
    return false;
}

function collectRectBackdrops(
    rect: DiagramRect,
    targetItem: { ID: string; LayerID: string; ZIndex?: number },
    targetRank: number,
    ctx: BackdropSceneContext,
    allLower = false,
): readonly string[] {
    const cmp = ctx.PaintComparator;
    const target = { item: targetItem, rank: targetRank };
    const colors = new Set<string>();
    const acc = createOverlayAccumulator();
    const addColor = (base: string): void => {
        colors.add(compositeOverAccumulator(acc, base));
    };

    const groupStream = ctx.GroupGrid.OpenRectDescending(rect);
    const nodeStream = ctx.NodeGrid.OpenRectDescending(rect);
    let fullyCovered = false;
    while (!fullyCovered) {
        const gSeq = groupStream.PeekSeq();
        const nSeq = nodeStream.PeekSeq();
        if (gSeq < 0 && nSeq < 0) break;
        if (nSeq > gSeq) {
            const item = nodeStream.Pop();
            if (!allLower && cmp({ item: item.Node, rank: 2 }, target) >= 0) continue;
            if (!ClipRectToBounds(rect, item.Filled)) continue;
            collectNodeOverlapColors(item.Node, (r) => ClipRectToBounds(rect, r) !== null, addColor);
            if (nodeOpaquelyCoversRect(item.Node, item.Filled, rect)) fullyCovered = true;
        } else {
            const g = groupStream.Pop();
            if (!allLower && cmp({ item: g, rank: 0 }, target) >= 0) continue;
            if (!ClipRectToBounds(rect, g.Bounds)) continue;
            fullyCovered = processGroupBackdrop(g, rect, acc, addColor, ctx);
        }
    }
    if (!fullyCovered || colors.size === 0) addColor(ctx.PageBackground);
    return [...colors];
}

function collectEdgeBackdrops(
    entry: EffectivePageEdge,
    segments: readonly (readonly DiagramPoint[])[],
    ctx: BackdropSceneContext,
): readonly string[] {
    const edge = entry.Edge;
    const cmp = ctx.PaintComparator;
    const target = { item: { ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex }, rank: 1 };
    const colors = new Set<string>();
    const allPts = segments.flat();
    let fullyCovered = false;
    for (const g of ctx.GroupGrid.QueryPolyline(segments)) {
        if (cmp({ item: g, rank: 0 }, target) >= 0) continue;
        if (!segments.some((seg) => polylineIntersectsRect(seg, g.Bounds))) continue;
        if (allPts.length > 0 && allPts.every((p) => pointInRect(p, g.Bounds))) fullyCovered = true;
        const headerPath = g.Paths[1] ?? g.Paths[0];
        if (segments.some((seg) => polylineIntersectsRect(seg, g.HeaderBounds)) && headerPath && headerPath.Fill !== 'none') {
            colors.add(headerPath.Fill);
        }
        const body = groupBodyRect(g);
        if (body.Width > 0 && body.Height > 0 && segments.some((seg) => polylineIntersectsRect(seg, body))) {
            for (const c of resolveGroupBackdropColors(g.ID, ctx)) colors.add(c);
        }
    }
    for (const item of ctx.NodeGrid.QueryPolyline(segments)) {
        const n = item.Node;
        if (
            DiagramIdsEqual(n.ID, edge.SourceNodeID) ||
            DiagramIdsEqual(n.ID, edge.TargetNodeID) ||
            DiagramIdsEqual(n.ID, entry.RoutedEdge.SourceNodeID) ||
            DiagramIdsEqual(n.ID, entry.RoutedEdge.TargetNodeID)
        ) {
            continue;
        }
        if (cmp({ item: n, rank: 2 }, target) >= 0) continue;
        if (!segments.some((seg) => polylineIntersectsRect(seg, item.Filled))) continue;
        collectNodeOverlapColors(n, (r) => segments.some((seg) => polylineIntersectsRect(seg, r)), (c) => colors.add(c));
    }
    if (!fullyCovered || colors.size === 0) colors.add(ctx.PageBackground);
    return [...colors];
}

function buildEdgeScene(
    entry: EffectivePageEdge,
    route: DiagramRouteResult,
    edgeBounds: DiagramBounds,
    defaultRouting: DiagramEdgeRouting,
    clipRect: DiagramRect,
    clipToPage: boolean,
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): DiagramSceneEdge | null {
    const edge = entry.Edge;
    const edgeRect: DiagramRect = { X: edgeBounds.MinX, Y: edgeBounds.MinY, Width: edgeBounds.Width, Height: edgeBounds.Height };
    const clipped = ClipRectToBounds(edgeRect, clipRect);
    if (clipToPage && !clipped) return null;
    const routing = edge.Routing ?? defaultRouting;
    const rawSampled = SampleEdgePathPoints(route.PathD, clipRect);
    const sampledPoints = rawSampled.length >= 2 ? rawSampled : route.Points;
    const clippedSegments = ClipPolylineToRect(sampledPoints, clipRect);
    const activeSegments = clipToPage && clippedSegments.length > 0 ? clippedSegments : [sampledPoints];
    const backdrops = collectEdgeBackdrops(entry, activeSegments, backdropCtx);
    const rawColor = edge.Color
        ? ResolveConcreteColor(edge.Color, theme.Appearance, theme.CssTokens, backdrops[0] ?? backdropCtx.PageBackground, 'Edge.Color')
        : theme.EdgeStroke;
    const color = EnsureDiagramContrast(rawColor, backdrops, MIN_GRAPHICAL_CONTRAST_RATIO);
    const sw = edge.StrokeWidth ?? DEFAULT_EDGE_STROKE_WIDTH_PX;
    const startTip = route.Points[0]!;
    const endTip = route.Points[route.Points.length - 1]!;
    const edgeMeta = { ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex };
    const startBg = resolvePointBackdrop(startTip, edgeMeta, 1, backdropCtx, entry.ReanchoredSourceGroupID);
    const endBg = resolvePointBackdrop(endTip, edgeMeta, 1, backdropCtx, entry.ReanchoredTargetGroupID);
    const effectiveStartKind = ResolveEffectiveMarkerKind(edge.StartMarker, 'none', edge.SourceCardinality);
    const effectiveEndKind = ResolveEffectiveMarkerKind(edge.EndMarker, 'arrow', edge.TargetCardinality);
    const rawStartMarker = BuildDiagramMarkerGeometry(
        effectiveStartKind,
        'start', startTip, endpointNeighbor(route.Points, false, route.SecondPoint), color, startBg, sw,
    );
    const rawEndMarker = BuildDiagramMarkerGeometry(
        effectiveEndKind,
        'end', endTip, endpointNeighbor(route.Points, true, route.PenultimatePoint), color, endBg, sw,
    );
    const startMarker = rawStartMarker && isMarkerVisible(rawStartMarker, clipRect, clipToPage, sw) ? rawStartMarker : undefined;
    const endMarker = rawEndMarker && isMarkerVisible(rawEndMarker, clipRect, clipToPage, sw) ? rawEndMarker : undefined;
    const trimStart = rawStartMarker?.TrimDistance ?? 0;
    const trimEnd = rawEndMarker?.TrimDistance ?? 0;
    const trimmed = TrimDiagramEdgePath(route.PathD, route.Points, trimStart, trimEnd);
    const sampledLinePoints = trimmed.PathD ? SampleEdgePathPoints(trimmed.PathD, clipRect) : [];
    const clippedLineSegments: readonly (readonly DiagramPoint[])[] =
        sampledLinePoints.length >= 2 ? ClipPolylineToRect(sampledLinePoints, clipRect) : [];
    const labelVisible = Boolean(edge.Label?.trim()) && (!clipToPage || ClipRectToBounds(route.LabelRect, clipRect) !== null);
    const labelBorder = labelVisible
        ? EnsureDiagramContrast(
              theme.BorderStrong,
              [...collectRectBackdrops(route.LabelRect, edgeMeta, 1, backdropCtx), theme.Surface],
              MIN_GRAPHICAL_CONTRAST_RATIO,
          )
        : undefined;
    const labelLayout = labelVisible
        ? LayoutDiagramText(edge.Label!.trim(), {
              Box: {
                  X: route.LabelRect.X + EDGE_LABEL_PAD_X_PX,
                  Y: route.LabelRect.Y + EDGE_LABEL_PAD_Y_PX,
                  Width: Math.max(12, route.LabelRect.Width - EDGE_LABEL_PAD_X_PX * 2),
                  Height: Math.max(12, route.LabelRect.Height - EDGE_LABEL_PAD_Y_PX * 2),
              },
              FontFamily: theme.BodyFont, FontSize: EDGE_LABEL_FONT_SIZE_PX, FontWeight: 500, Align: 'center',
              Color: EnsureDiagramContrast(theme.TextPrimary, [theme.Surface], MIN_TEXT_CONTRAST_RATIO),
              MaxLines: MAX_EDGE_LABEL_LINES,
              IsMono: fontMetrics.BodyIsMono,
          })
        : null;
    return {
        ID: edge.ID, LocalID: edge.ID, OriginalID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex ?? 0,
        SourceNodeID: edge.SourceNodeID, TargetNodeID: edge.TargetNodeID,
        SourceLocalID: edge.SourceNodeID, TargetLocalID: edge.TargetNodeID,
        ...(entry.ReanchoredSourceGroupID ? { ReanchoredSourceGroupID: entry.ReanchoredSourceGroupID } : {}),
        ...(entry.ReanchoredTargetGroupID ? { ReanchoredTargetGroupID: entry.ReanchoredTargetGroupID } : {}),
        SourcePortID: entry.ReanchoredSourceGroupID ? undefined : edge.SourcePortID,
        TargetPortID: entry.ReanchoredTargetGroupID ? undefined : edge.TargetPortID,
        Routing: routing, LineStyle: edge.LineStyle ?? 'solid', Color: color, StrokeWidth: sw,
        PathD: route.PathD, LinePathD: trimmed.PathD,
        Points: route.Points.map((pt) => ({ X: pt.X, Y: pt.Y })),
        LinePoints: trimmed.Points,
        ClippedSegments: clippedSegments,
        ClippedLineSegments: clippedLineSegments,
        Bounds: { ...edgeBounds }, ClippedBounds: clipped ?? edgeRect,
        Clipped: !IsRectInsideBounds(edgeRect, clipRect), Degraded: route.Degraded,
        StartMarker: startMarker, EndMarker: endMarker,
        StartMarkerKind: effectiveStartKind, EndMarkerKind: effectiveEndKind,
        Label: edge.Label,
        LabelPosition: { X: route.LabelPoint.X, Y: route.LabelPoint.Y },
        LabelBounds: labelVisible ? { ...route.LabelRect } : undefined,
        LabelFill: labelVisible ? theme.Surface : undefined,
        LabelBorder: labelBorder,
        LabelRuns: labelLayout ? labelLayout.Runs : [],
        LabelTruncated: labelLayout ? labelLayout.Truncated : false,
    };
}

function buildAnnotationScene(
    ann: DiagramAnnotation,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
    anchorPoint?: DiagramPoint,
): DiagramSceneAnnotation | null {
    const rect: DiagramRect = { X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height };
    const clipped = ClipRectToBounds(rect, clipRect);
    if (clipToPage && !clipped) return null;
    const activeRect = clipToPage && clipped ? clipped : rect;
    const annMeta = { ID: ann.ID, LayerID: ann.LayerID, ZIndex: ann.ZIndex };
    const tone: DiagramBadgeTone = ann.Tone ?? (ann.Kind === 'sticky' ? 'warning' : 'neutral');
    const pal = theme.Tones[tone];
    const shapeKind: DiagramShapeKind = ann.Kind === 'label' ? 'custom' : ann.Kind;
    let paths: DiagramScenePath[] = [];
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(shapeKind, rect, Boolean(ann.Card));
    let textColor: string;
    if (ann.Kind === 'label') {
        const backdrops = collectRectBackdrops(activeRect, annMeta, 3, backdropCtx);
        const candidate = EnsureDiagramContrast(theme.TextPrimary, backdrops, MIN_TEXT_CONTRAST_RATIO);
        const worst = Math.min(...backdrops.map((bg) => ComputeDiagramContrastRatio(candidate, bg)));
        if (worst >= MIN_TEXT_CONTRAST_RATIO) {
            textColor = candidate;
        } else {
            const backingFill = theme.Surface;
            const backingStroke = EnsureDiagramContrast(theme.BorderStrong, backdrops, MIN_GRAPHICAL_CONTRAST_RATIO);
            paths = [{
                PathD: BuildRoundedRectPath(rect.X, rect.Y, rect.Width, rect.Height, 6),
                Fill: backingFill, Stroke: backingStroke, StrokeWidth: 1,
            }];
            textColor = EnsureDiagramContrast(theme.TextPrimary, [backingFill], MIN_TEXT_CONTRAST_RATIO);
        }
    } else {
        const backdrops = collectRectBackdrops(activeRect, annMeta, 3, backdropCtx);
        const stroke = EnsureDiagramContrast(pal.Border, [...backdrops, pal.Fill], MIN_GRAPHICAL_CONTRAST_RATIO);
        paths = BuildDiagramShapePaths(shapeKind, rect, pal.Fill, stroke, stroke, pal.Fill);
        textColor = EnsureDiagramContrast(pal.Text, [pal.Fill], MIN_TEXT_CONTRAST_RATIO);
    }
    const textLayout = LayoutDiagramText(ann.Text, {
        Box: TextBox, FontFamily: theme.BodyFont, FontSize: 12,
        FontWeight: ann.Kind === 'label' ? 600 : 500,
        Align: ann.Kind === 'label' ? 'center' : 'left',
        Color: textColor,
        IsMono: fontMetrics.BodyIsMono,
    });
    const cardSlot = ann.Card && CardSlotBox
        ? buildCardSlot(ann.ID, 'annotation', ann.Card, CardSlotBox, pal.Fill, clipRect, clipToPage, theme, fontMetrics.BodyIsMono)
        : undefined;
    const textDropped = Boolean(ann.Text.trim()) && textLayout.Runs.length === 0;
    return {
        ID: ann.ID, LocalID: ann.ID, Kind: ann.Kind, LayerID: ann.LayerID, ZIndex: ann.ZIndex ?? 0,
        Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height },
        Bounds: rect, ClippedBounds: clipped ?? rect, Clipped: !IsRectInsideBounds(rect, clipRect),
        Locked: Boolean(ann.Locked) || layerLocked, Tone: tone, Text: ann.Text, AnchorPoint: anchorPoint,
        Paths: paths, TextRuns: textLayout.Runs, CardSlot: cardSlot,
        CardSlotOmitted: Boolean(ann.Card) && !cardSlot,
        TextTruncated: textLayout.Truncated || textDropped,
    };
}

function groupHeaderCenter(g: DiagramGroup): DiagramPoint {
    const headerH = computeGroupHeaderHeight(g);
    return { X: r2(g.Position.X + g.Size.Width / 2), Y: r2(g.Position.Y + headerH / 2) };
}

function resolveAnchor(
    ann: DiagramAnnotation,
    nodeRects: DiagramIdMap<DiagramRect>,
    groups: DiagramIdMap<DiagramGroup>,
    routes: DiagramIdMap<DiagramRouteResult>,
    anns: DiagramIdMap<DiagramAnnotation>,
    slice: VisiblePageSlice,
): DiagramPoint | undefined {
    const a = ann.Anchor;
    if (!a || a.Kind === 'bound-record') return undefined;
    if (a.Kind === 'canvas') return { X: a.Point.X, Y: a.Point.Y };
    if (a.Kind === 'node') {
        const r = nodeRects.Get(a.ElementID);
        if (r) return { X: r2(r.X + r.Width / 2), Y: r2(r.Y + r.Height / 2) };
        const collapsed = slice.CollapsedOwnerByNodeID.Get(a.ElementID);
        return collapsed ? groupHeaderCenter(collapsed) : undefined;
    }
    if (a.Kind === 'group') {
        const g = groups.Get(a.ElementID);
        if (g) return { X: r2(g.Position.X + g.Size.Width / 2), Y: r2(g.Position.Y + Math.min(18, computeGroupHeaderHeight(g) / 2)) };
        const collapsed = slice.CollapsedOwnerByGroupID.Get(a.ElementID);
        return collapsed ? groupHeaderCenter(collapsed) : undefined;
    }
    if (a.Kind === 'edge') {
        const lp = routes.Get(a.ElementID)?.LabelPoint;
        if (lp) return { X: lp.X, Y: lp.Y };
        const collapsed = slice.HiddenInternalEdgeOwnerByID.Get(a.ElementID);
        return collapsed ? groupHeaderCenter(collapsed) : undefined;
    }
    const t = anns.Get(a.ElementID);
    return t ? { X: r2(t.Position.X + t.Size.Width / 2), Y: r2(t.Position.Y + t.Size.Height / 2) } : undefined;
}

interface EffectivePageEdge {
    Edge: DiagramEdge;
    RoutedEdge: DiagramEdge;
    ReanchoredSourceGroupID?: string;
    ReanchoredTargetGroupID?: string;
}

interface VisiblePageSlice {
    Groups: DiagramGroup[];
    CollapsedGroupProxies: DiagramNode[];
    CollapsedGroupHeightMap: DiagramIdMap<number>;
    CollapsedOwnerByNodeID: DiagramIdMap<DiagramGroup>;
    CollapsedOwnerByGroupID: DiagramIdMap<DiagramGroup>;
    HiddenInternalEdgeOwnerByID: DiagramIdMap<DiagramGroup>;
    Nodes: DiagramNode[];
    Edges: EffectivePageEdge[];
    Annotations: DiagramAnnotation[];
    LockedLayers: DiagramIdSet;
}

function findOutermostCollapsedGroup(
    startGroupID: string | null | undefined,
    groupById: DiagramIdMap<DiagramGroup>,
    cache: DiagramIdMap<DiagramGroup | null>,
): DiagramGroup | undefined {
    if (!startGroupID) return undefined;
    const cached = cache.Get(startGroupID);
    if (cached !== undefined) return cached ?? undefined;
    const chain: DiagramGroup[] = [];
    const seen = new DiagramIdSet();
    let curID: string | null | undefined = startGroupID;
    let inherited: DiagramGroup | undefined;
    let hitCycle = false;
    while (curID) {
        if (seen.Has(curID)) {
            hitCycle = true;
            break;
        }
        const hit = cache.Get(curID);
        if (hit !== undefined) {
            inherited = hit ?? undefined;
            break;
        }
        seen.Add(curID);
        const grp = groupById.Get(curID);
        if (!grp) break;
        chain.push(grp);
        curID = grp.ParentGroupID;
    }
    let outermost = inherited;
    for (let i = chain.length - 1; i >= 0; i--) {
        const grp = chain[i]!;
        if (grp.Collapsed) outermost = grp;
        if (!hitCycle) cache.Set(grp.ID, outermost ?? null);
    }
    return outermost;
}

function collectVisiblePageSlice(doc: DiagramDocument, pageID: string, omitAnnotations = false): VisiblePageSlice {
    const visibleLayers = new DiagramIdSet(
        doc.Layers!.filter((l) => l.Visible && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const lockedLayers = new DiagramIdSet(
        doc.Layers!.filter((l) => l.Locked && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const isVisible = (item: { LayerID?: string }) => visibleLayers.Has(item.LayerID);
    const layerGroups = doc.Groups.filter(isVisible);
    const layerGroupById = new DiagramIdMap<DiagramGroup>();
    for (const g of layerGroups) layerGroupById.Set(g.ID, g);
    const collapsedAncestorCache = new DiagramIdMap<DiagramGroup | null>();

    const groups: DiagramGroup[] = [];
    const collapsedGroupProxies: DiagramNode[] = [];
    const collapsedGroupHeightMap = new DiagramIdMap<number>();
    const collapsedOwnerByGroupID = new DiagramIdMap<DiagramGroup>();
    for (const g of layerGroups) {
        const collapsedAncestor = findOutermostCollapsedGroup(g.ParentGroupID, layerGroupById, collapsedAncestorCache);
        if (collapsedAncestor) {
            collapsedOwnerByGroupID.Set(g.ID, collapsedAncestor);
            continue;
        }
        groups.push(g);
        if (g.Collapsed) {
            const headerH = computeGroupHeaderHeight(g);
            collapsedGroupHeightMap.Set(g.ID, headerH);
            collapsedGroupProxies.push({
                ID: g.ID, Kind: 'group', Label: g.Label, PageID: g.PageID, LayerID: g.LayerID,
                Position: { X: g.Position.X, Y: g.Position.Y }, Size: { Width: g.Size.Width, Height: headerH }, Ports: [],
            });
        }
    }

    const layerNodes = doc.Nodes.filter((n) => !n.BoundRecordHandle && isVisible(n));
    const layerNodeIDs = new DiagramIdSet(layerNodes.map((n) => n.ID));
    const nodes: DiagramNode[] = [];
    const collapsedOwnerByNodeID = new DiagramIdMap<DiagramGroup>();
    for (const n of layerNodes) {
        const collapsedOwner = findOutermostCollapsedGroup(n.GroupID, layerGroupById, collapsedAncestorCache);
        if (collapsedOwner) collapsedOwnerByNodeID.Set(n.ID, collapsedOwner);
        else nodes.push(n);
    }

    const edges: EffectivePageEdge[] = [];
    const hiddenInternalEdgeOwnerByID = new DiagramIdMap<DiagramGroup>();
    for (const e of doc.Edges) {
        if (e.Hidden || !isVisible(e) || !layerNodeIDs.Has(e.SourceNodeID) || !layerNodeIDs.Has(e.TargetNodeID)) continue;
        const srcOwner = collapsedOwnerByNodeID.Get(e.SourceNodeID);
        const tgtOwner = collapsedOwnerByNodeID.Get(e.TargetNodeID);
        if (srcOwner && tgtOwner && DiagramIdsEqual(srcOwner.ID, tgtOwner.ID)) {
            hiddenInternalEdgeOwnerByID.Set(e.ID, srcOwner);
            continue;
        }
        if (!srcOwner && !tgtOwner) {
            edges.push({ Edge: e, RoutedEdge: e });
            continue;
        }
        const routedEdge: DiagramEdge = {
            ...e,
            SourceNodeID: srcOwner ? srcOwner.ID : e.SourceNodeID,
            SourcePortID: srcOwner ? undefined : e.SourcePortID,
            SourceSide: srcOwner ? 'auto' : e.SourceSide,
            TargetNodeID: tgtOwner ? tgtOwner.ID : e.TargetNodeID,
            TargetPortID: tgtOwner ? undefined : e.TargetPortID,
            TargetSide: tgtOwner ? 'auto' : e.TargetSide,
            Waypoints: undefined,
        };
        edges.push({
            Edge: e,
            RoutedEdge: routedEdge,
            ReanchoredSourceGroupID: srcOwner?.ID,
            ReanchoredTargetGroupID: tgtOwner?.ID,
        });
    }

    return {
        Groups: groups,
        CollapsedGroupProxies: collapsedGroupProxies,
        CollapsedGroupHeightMap: collapsedGroupHeightMap,
        CollapsedOwnerByNodeID: collapsedOwnerByNodeID,
        CollapsedOwnerByGroupID: collapsedOwnerByGroupID,
        HiddenInternalEdgeOwnerByID: hiddenInternalEdgeOwnerByID,
        Nodes: nodes,
        Edges: edges,
        Annotations: omitAnnotations ? [] : (doc.Annotations ?? []).filter(isVisible),
        LockedLayers: lockedLayers,
    };
}

function computePageBoundsAndViewBox(
    slice: VisiblePageSlice,
    nodeRects: DiagramIdMap<DiagramRect>,
    edgeBoundsMap: DiagramIdMap<DiagramBounds>,
    activePage: DiagramPage,
    pad: number,
    clipOption?: boolean,
): { ContentBounds: DiagramBounds; ViewBox: DiagramRect; HasExplicitPageSize: boolean; ClipToPage: boolean } {
    const sizedNodes = slice.Nodes.map((n) => {
        const r = nodeRects.Get(n.ID)!;
        return { ...n, Size: { Width: r.Width, Height: r.Height } };
    });
    const sizedGroups = slice.Groups.map((g) => {
        const collapsedH = slice.CollapsedGroupHeightMap.Get(g.ID);
        return collapsedH !== undefined ? { ...g, Size: { Width: g.Size.Width, Height: collapsedH } } : g;
    });
    const ContentBounds: DiagramBounds = ComputeDocumentBounds(
        { Nodes: sizedNodes, Groups: sizedGroups },
        {
            ExtraBounds: [...edgeBoundsMap.Values()],
            ExtraRects: slice.Annotations.map((a) => ({ X: a.Position.X, Y: a.Position.Y, Width: a.Size.Width, Height: a.Size.Height })),
        },
    ) ?? {
        MinX: 0, MinY: 0,
        MaxX: DEFAULT_EMPTY_PAGE_WIDTH_PX, MaxY: DEFAULT_EMPTY_PAGE_HEIGHT_PX,
        Width: DEFAULT_EMPTY_PAGE_WIDTH_PX, Height: DEFAULT_EMPTY_PAGE_HEIGHT_PX,
    };
    const HasExplicitPageSize = Boolean(activePage.Size);
    const ClipToPage = HasExplicitPageSize && clipOption !== false;
    const vx = HasExplicitPageSize ? 0 : Math.floor(ContentBounds.MinX - pad);
    const vy = HasExplicitPageSize ? 0 : Math.floor(ContentBounds.MinY - pad);
    const ViewBox: DiagramRect = activePage.Size
        ? { X: 0, Y: 0, Width: activePage.Size.Width, Height: activePage.Size.Height }
        : { X: vx, Y: vy, Width: Math.max(1, Math.ceil(ContentBounds.MaxX + pad) - vx), Height: Math.max(1, Math.ceil(ContentBounds.MaxY + pad) - vy) };
    return { ContentBounds, ViewBox, HasExplicitPageSize, ClipToPage };
}

/** Builds an immutable, concrete drawing scene for one page of a `DiagramDocument`. */
export function BuildDiagramScene(
    document: DiagramDocument,
    page?: string | DiagramPage,
    resolvedTheme?: DiagramResolvedTheme,
    options?: BuildDiagramSceneOptions,
): DiagramScene {
    const normalized = NormalizeDiagramDocument(document, { wire: true, maxTokens: options?.MaxTokens });
    if (options?.Padding !== undefined && (!Number.isFinite(options.Padding) || options.Padding < 0)) {
        throw new Error('Scene padding must be finite and non-negative');
    }
    const rawTheme = resolvedTheme ?? ResolveDiagramExportTheme({ ThemeBinding: normalized.Theme });
    ValidateResolvedDiagramTheme(rawTheme);
    const theme = CloneResolvedDiagramTheme(rawTheme);
    const fontMetrics = resolveThemeFontMetrics(theme);
    const pageID = typeof page === 'string' ? page : page?.ID ?? normalized.Pages![0]!.ID;
    const activePage = normalized.Pages!.find((p) => DiagramIdsEqual(p.ID, pageID));
    if (!activePage) throw new Error(`Unknown diagram page "${pageID}"`);
    const background = resolvePageBackground(activePage, theme);

    const maskLive = Boolean(options?.MaskLiveCards);
    const anonymize = Boolean(options?.AnonymizeIds);
    const omitAnnotations = Boolean(options?.OmitAnnotations);

    const rawSlice = collectVisiblePageSlice(normalized, activePage.ID, omitAnnotations);
    const slice: VisiblePageSlice = maskLive
        ? {
              ...rawSlice,
              Groups: rawSlice.Groups.map((g) =>
                  g.Binding ? { ...g, Label: RESTRICTED_CARD_PLACEHOLDER_LABEL, Subtitle: undefined } : g,
              ),
              Nodes: rawSlice.Nodes.map((n) =>
                  n.Card ? { ...n, Label: RESTRICTED_CARD_PLACEHOLDER_LABEL, Subtitle: undefined } : n,
              ),
              Annotations: rawSlice.Annotations.map((a) =>
                  a.Card ? { ...a, Text: RESTRICTED_CARD_PLACEHOLDER_LABEL } : a,
              ),
          }
        : rawSlice;

    const flowDir = options?.DefaultDirection ?? normalized.Direction ?? 'horizontal';
    const defaultRouting = options?.DefaultRouting ?? normalized.DefaultRouting ?? 'orthogonal';
    const routingNodes = slice.CollapsedGroupProxies.length > 0
        ? [...slice.Nodes, ...slice.CollapsedGroupProxies]
        : slice.Nodes;
    const routes = ComputeDiagramRoutes(
        { Nodes: routingNodes, Edges: slice.Edges.map((e) => e.RoutedEdge), Direction: flowDir, DefaultRouting: defaultRouting },
        {
            MeasuredSizes: options?.MeasuredSizes, DefaultDirection: flowDir, DefaultRouting: defaultRouting,
            EstimateLabelSize: (label) => measureEdgeLabelSize(label, theme, fontMetrics.BodyIsMono),
            Cache: options?.RouteCache, OmittedSideDefaults: options?.OmittedSideDefaults,
        },
    );
    const edgeBoundsMap = new DiagramIdMap<DiagramBounds>();
    for (const entry of slice.Edges) {
        const r = routes.Get(entry.Edge.ID);
        if (r) edgeBoundsMap.Set(entry.Edge.ID, computeExpandedEdgeBounds(entry.Edge, r, defaultRouting));
    }
    const nodeRects = new DiagramIdMap<DiagramRect>();
    for (const n of slice.Nodes) {
        const m = options?.MeasuredSizes?.Get(n.ID);
        nodeRects.Set(n.ID, { X: n.Position.X, Y: n.Position.Y, Width: m?.Width ?? n.Size.Width, Height: m?.Height ?? n.Size.Height });
    }
    const { ContentBounds, ViewBox, HasExplicitPageSize, ClipToPage } = computePageBoundsAndViewBox(
        slice, nodeRects, edgeBoundsMap, activePage, options?.Padding ?? DEFAULT_SCENE_PADDING_PX, options?.ClipToPage,
    );

    const groupMap = new DiagramIdMap<DiagramGroup>();
    const annMap = new DiagramIdMap<DiagramAnnotation>();
    for (const g of slice.Groups) groupMap.Set(g.ID, g);
    for (const a of slice.Annotations) annMap.Set(a.ID, a);

    const paintCmp = DiagramPaintComparator(normalized.Layers!);
    const groupCellSize = computeSpatialCellSize(
        slice.Groups.map((g) => ({
            X: g.Position.X,
            Y: g.Position.Y,
            Width: g.Size.Width,
            Height: slice.CollapsedGroupHeightMap.Get(g.ID) ?? g.Size.Height,
        })),
    );
    const nodeCellSize = computeSpatialCellSize(nodeRects.Values());
    const groupSceneMap = new DiagramIdMap<DiagramSceneGroup>();
    const builtNodeMap = new DiagramIdMap<DiagramSceneNode>();
    const backdropCtx: BackdropSceneContext = {
        PaintComparator: paintCmp,
        GroupGrid: new SpatialRectGrid<DiagramSceneGroup>(groupCellSize),
        NodeGrid: new SpatialRectGrid<NodeGridEntry>(nodeCellSize),
        GroupMap: groupMap,
        GroupSceneMap: groupSceneMap,
        GroupBackdropCache: new DiagramIdMap<readonly string[]>(),
        PageBackground: background,
    };
    const paintBuildQueue: Array<
        | { Kind: 'group'; item: DiagramGroup; rank: 0 }
        | { Kind: 'node'; item: DiagramNode; rank: 2 }
    > = [
        ...slice.Groups.map((item) => ({ Kind: 'group' as const, item, rank: 0 as const })),
        ...slice.Nodes.map((item) => ({ Kind: 'node' as const, item, rank: 2 as const })),
    ].sort(paintCmp);

    let paintSeq = 0;
    for (const entry of paintBuildQueue) {
        if (entry.Kind === 'group') {
            const built = buildGroupScene(
                entry.item, ViewBox, ClipToPage, slice.LockedLayers.Has(entry.item.LayerID), backdropCtx, theme, fontMetrics,
            );
            if (built) {
                groupSceneMap.Set(built.ID, built);
                backdropCtx.GroupGrid.Insert(built.Bounds, built, paintSeq++);
            }
        } else {
            const built = buildNodeScene(
                entry.item, nodeRects.Get(entry.item.ID)!, ViewBox, ClipToPage,
                slice.LockedLayers.Has(entry.item.LayerID), flowDir, backdropCtx, theme, fontMetrics, options?.OmittedSideDefaults,
            );
            if (built) {
                builtNodeMap.Set(built.ID, built);
                const filled = nodeFilledRect(built);
                if (filled) backdropCtx.NodeGrid.Insert(filled, { Node: built, Filled: filled }, paintSeq++);
            }
        }
    }

    const rawGroups = slice.Groups
        .map((g) => groupSceneMap.Get(g.ID))
        .filter((g): g is DiagramSceneGroup => g !== undefined);
    const rawNodes = slice.Nodes
        .map((n) => builtNodeMap.Get(n.ID))
        .filter((n): n is DiagramSceneNode => n !== undefined);
    const rawEdges = slice.Edges
        .map((entry) => {
            const r = routes.Get(entry.Edge.ID);
            const eb = edgeBoundsMap.Get(entry.Edge.ID);
            return r && eb ? buildEdgeScene(entry, r, eb, defaultRouting, ViewBox, ClipToPage, backdropCtx, theme, fontMetrics) : null;
        })
        .filter((e): e is DiagramSceneEdge => e !== null);
    const rawAnnotations = slice.Annotations
        .map((a) =>
            buildAnnotationScene(
                a, ViewBox, ClipToPage, slice.LockedLayers.Has(a.LayerID), backdropCtx, theme, fontMetrics,
                resolveAnchor(a, nodeRects, groupMap, routes, annMap, slice),
            ),
        )
        .filter((a): a is DiagramSceneAnnotation => a !== null);

    const groupLocalIds = new DiagramIdMap<string>();
    const nodeLocalIds = new DiagramIdMap<string>();
    rawGroups.forEach((g, idx) => groupLocalIds.Set(g.ID, `grp_${idx + 1}`));
    rawNodes.forEach((n, idx) => nodeLocalIds.Set(n.ID, `node_${idx + 1}`));

    const groups: DiagramSceneGroup[] = rawGroups.map((g, idx) => {
        const localID = `grp_${idx + 1}`;
        const parentLocal = g.ParentGroupID ? groupLocalIds.Get(g.ParentGroupID) : undefined;
        return {
            ...g,
            ID: anonymize ? localID : g.ID,
            LocalID: localID,
            OriginalID: anonymize ? undefined : g.ID,
            LayerID: anonymize ? 'layer_anon' : g.LayerID,
            ...(g.ParentGroupID ? { ParentGroupID: anonymize ? parentLocal : g.ParentGroupID } : {}),
        };
    });

    const nodes: DiagramSceneNode[] = rawNodes.map((n, idx) => {
        const localID = `node_${idx + 1}`;
        const groupLocal = n.GroupID ? groupLocalIds.Get(n.GroupID) : undefined;
        return {
            ...n,
            ID: anonymize ? localID : n.ID,
            LocalID: localID,
            OriginalID: anonymize ? undefined : n.ID,
            LayerID: anonymize ? 'layer_anon' : n.LayerID,
            ...(n.GroupID ? { GroupID: anonymize ? groupLocal : n.GroupID } : {}),
            TargetPageID: anonymize ? undefined : n.TargetPageID,
            Ports: anonymize ? n.Ports.map((p, pi) => ({ ...p, ID: `${localID}_p_${pi + 1}` })) : n.Ports,
            CardSlot: n.CardSlot ? { ...n.CardSlot, OwnerID: anonymize ? localID : n.CardSlot.OwnerID } : undefined,
        };
    });

    const edges: DiagramSceneEdge[] = rawEdges.map((e, idx) => {
        const localID = `edge_${idx + 1}`;
        const srcLocal = nodeLocalIds.Get(e.SourceNodeID) ?? (e.ReanchoredSourceGroupID ? groupLocalIds.Get(e.ReanchoredSourceGroupID) : undefined) ?? `node_src_${idx + 1}`;
        const tgtLocal = nodeLocalIds.Get(e.TargetNodeID) ?? (e.ReanchoredTargetGroupID ? groupLocalIds.Get(e.ReanchoredTargetGroupID) : undefined) ?? `node_tgt_${idx + 1}`;
        return {
            ...e,
            ID: anonymize ? localID : e.ID,
            LocalID: localID,
            OriginalID: anonymize ? undefined : e.ID,
            LayerID: anonymize ? 'layer_anon' : e.LayerID,
            SourceNodeID: anonymize ? srcLocal : e.SourceNodeID,
            TargetNodeID: anonymize ? tgtLocal : e.TargetNodeID,
            SourceLocalID: srcLocal,
            TargetLocalID: tgtLocal,
            SourcePortID: anonymize ? undefined : e.SourcePortID,
            TargetPortID: anonymize ? undefined : e.TargetPortID,
            ...(e.ReanchoredSourceGroupID ? { ReanchoredSourceGroupID: anonymize ? groupLocalIds.Get(e.ReanchoredSourceGroupID) : e.ReanchoredSourceGroupID } : {}),
            ...(e.ReanchoredTargetGroupID ? { ReanchoredTargetGroupID: anonymize ? groupLocalIds.Get(e.ReanchoredTargetGroupID) : e.ReanchoredTargetGroupID } : {}),
        };
    });

    const annotations: DiagramSceneAnnotation[] = rawAnnotations.map((a, idx) => {
        const localID = `ann_${idx + 1}`;
        return {
            ...a,
            ID: anonymize ? localID : a.ID,
            LocalID: localID,
            LayerID: anonymize ? 'layer_anon' : a.LayerID,
            CardSlot: a.CardSlot ? { ...a.CardSlot, OwnerID: anonymize ? localID : a.CardSlot.OwnerID } : undefined,
        };
    });

    const cardSlots = [...nodes.map((n) => n.CardSlot), ...annotations.map((a) => a.CardSlot)].filter(
        (s): s is DiagramSceneCardSlot => Boolean(s),
    );
    const paint = [
        ...rawGroups.map((item, Index) => ({ item, rank: 0, entry: { Kind: 'group' as const, ID: groups[Index]!.ID, Index } })),
        ...rawEdges.map((item, Index) => ({ item, rank: 1, entry: { Kind: 'edge' as const, ID: edges[Index]!.ID, Index } })),
        ...rawNodes.map((item, Index) => ({ item, rank: 2, entry: { Kind: 'node' as const, ID: nodes[Index]!.ID, Index } })),
        ...rawAnnotations.map((item, Index) => ({ item, rank: 3, entry: { Kind: 'annotation' as const, ID: annotations[Index]!.ID, Index } })),
    ]
        .sort(paintCmp)
        .map((p) => p.entry);

    const bounds: DiagramBounds = {
        MinX: ViewBox.X,
        MinY: ViewBox.Y,
        MaxX: ViewBox.X + ViewBox.Width,
        MaxY: ViewBox.Y + ViewBox.Height,
        Width: ViewBox.Width,
        Height: ViewBox.Height,
    };

    return deepFreeze({
        DocumentID: anonymize ? 'doc_anon' : normalized.ID,
        Title: normalized.Title ?? 'Diagram',
        PageID: activePage.ID,
        PageName: activePage.Name,
        Appearance: theme.Appearance,
        Theme: theme,
        Background: background,
        ...(normalized.ShowGrid !== undefined ? { ShowGrid: normalized.ShowGrid } : {}),
        HasExplicitPageSize,
        ClipToPage,
        ViewBox,
        ClipRect: { ...ViewBox },
        Bounds: bounds,
        ContentBounds,
        Groups: groups,
        Edges: edges,
        Nodes: nodes,
        Annotations: annotations,
        CardSlots: cardSlots,
        PaintOrder: paint,
    });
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
    const scene = obj['Scene'];
    if (!scene || typeof scene !== 'object' || Array.isArray(scene)) return false;
    const sceneRec = scene as Record<string, unknown>;
    return (
        obj['SceneSchema'] === 1 &&
        (obj['SourceType'] === 'Diagram' || obj['SourceType'] === 'Workflow') &&
        typeof obj['PageID'] === 'string' &&
        (sceneRec['ShowGrid'] === undefined || typeof sceneRec['ShowGrid'] === 'boolean')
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
        ...(scene.ShowGrid !== undefined ? { ShowGrid: scene.ShowGrid } : {}),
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
        Edges: scene.Edges.map((e) => {
            const rawStart = e.StartMarker as DiagramMarkerKind | { Kind?: DiagramMarkerKind } | undefined;
            const rawEnd = e.EndMarker as DiagramMarkerKind | { Kind?: DiagramMarkerKind } | undefined;
            const startMarker = typeof rawStart === 'string' ? rawStart : (rawStart?.Kind ?? e.StartMarkerKind);
            const endMarker = typeof rawEnd === 'string' ? rawEnd : (rawEnd?.Kind ?? e.EndMarkerKind);
            return {
                ID: e.LocalID,
                SourceNodeID: e.SourceLocalID,
                TargetNodeID: e.TargetLocalID,
                Label: e.Label,
                LineStyle: e.LineStyle,
                Color: e.Color,
                StartMarker: startMarker,
                EndMarker: endMarker,
                PageID: pageId,
                LayerID: layerId,
            };
        }),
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
