/**
 * Pure L0 immutable drawing scene builder (`BuildDiagramScene`) for `@memberjunction/diagram-core`.
 *
 * Computes visible groups, clipped paths, ports, markers, wrapped glyph runs, badges,
 * safe card slots, and page bounds once so DOM, SVG, PDF, and browser PNG renderers
 * consume identical concrete geometry without stylesheets or viewer-resolved card data.
 */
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
    TrimDiagramEdgePath,
    type DiagramSceneMarker,
    type DiagramScenePath,
    type DiagramSceneTextRun,
} from './scene-geometry.js';
import {
    CloneResolvedDiagramTheme,
    ComputeDiagramContrastRatio,
    EnsureDiagramContrast,
    MIN_GRAPHICAL_CONTRAST_RATIO,
    MIN_TEXT_CONTRAST_RATIO,
    MixDiagramColors,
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
const BADGE_SECTION_GAP_PX = 2; // Minimum vertical separation (px) between node labels and badge rows.
const MIN_BADGE_AREA_WIDTH_PX = 24; // Minimum width (px) required to fit a badge or overflow pill.
const CARD_BADGE_GAP_PX = 4; // Vertical separation (px) between a mounted card slot and badge rows.
const PREFERRED_CARD_SLOT_FLOOR_PX = 36; // Target card-slot floor (px) preserved before badges claim extra space.
const CURVE_CLIP_SAMPLES = 32; // Fixed cubic Bézier sampling steps combined with exact extrema and boundary crossings.
const CURVE_CROSSING_BISECT_STEPS = 20; // Bisection iterations yielding <1e-6 parameter precision at clip boundaries.
const BASE_ROUTE_MARKER_MARGIN_PX = 10; // Base route bounds padding (px) matching routing.ts ROUTE_STROKE_MARKER_MARGIN_PX.
const EDGE_LABEL_FONT_SIZE_PX = 11.5; // Edge label font size (px), matching export.ts.
const EDGE_LABEL_PAD_X_PX = 8; // Horizontal inner margin (px) on each side of an edge label pill.
const EDGE_LABEL_PAD_Y_PX = 6; // Vertical inner margin (px) on top and bottom of an edge label pill.
const MIN_EDGE_LABEL_WIDTH_PX = 48; // Minimum edge label pill width (px), matching routing.ts half-width floor.
const MAX_EDGE_LABEL_WIDTH_PX = 300; // Maximum edge label pill width (px) before wrapping onto additional lines.
const MIN_EDGE_LABEL_HEIGHT_PX = 28; // Minimum single-line edge label pill height (px), matching routing.ts.
const MAX_EDGE_LABEL_LINES = 4; // Upper bound on wrapped edge label lines before ellipsizing and flagging LabelTruncated.

const OUTLINE_ACCENT_SHAPES = new Set<DiagramShapeKind>([
    'decision', 'start-end', 'database', 'subprocess', 'data', 'document',
    'manual-operation', 'callout', 'page-reference', 'lifeline', 'sticky',
]);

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
    Display: DiagramCard['Display'];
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

export interface DiagramSceneGroup extends DiagramSceneElementBase {
    Kind: DiagramGroup['Kind'];
    HeaderBounds: DiagramRect;
    Collapsed: boolean;
    Label: string;
    Subtitle?: string;
    AccentColor: string;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    TextTruncated: boolean;
}

export interface DiagramSceneNode extends DiagramSceneElementBase {
    Kind: DiagramShapeKind;
    Collapsed: boolean;
    Status: DiagramNodeStatus;
    Label: string;
    Subtitle?: string;
    TargetPageID?: string;
    AccentColor: string;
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
    LayerID: string;
    ZIndex: number;
    SourceNodeID: string;
    TargetNodeID: string;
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
    Label?: string;
    LabelBounds?: DiagramRect;
    LabelFill?: string;
    LabelBorder?: string;
    LabelRuns: readonly DiagramSceneTextRun[];
    LabelTruncated: boolean;
}

export interface DiagramSceneAnnotation extends DiagramSceneElementBase {
    Kind: DiagramAnnotation['Kind'];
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
}

export interface DiagramScene {
    DocumentID: string;
    Title: string;
    PageID: string;
    PageName: string;
    Appearance: DiagramAppearance;
    Theme: DiagramResolvedTheme;
    Background: string;
    HasExplicitPageSize: boolean;
    ClipToPage: boolean;
    ViewBox: DiagramRect;
    ClipRect: DiagramRect;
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
    clipRect: DiagramRect,
    clipToPage: boolean,
    theme: DiagramResolvedTheme,
    bodyIsMono: boolean,
): DiagramSceneCardSlot | undefined {
    const bounds = clipToPage ? ClipRectToBounds(rawBounds, clipRect) : rawBounds;
    if (!bounds || bounds.Width < MIN_CARD_SLOT_WIDTH_PX || bounds.Height < MIN_CARD_SLOT_HEIGHT_PX) return undefined;
    const fill = theme.SurfaceCard;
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
        OwnerID: ownerID, OwnerKind: ownerKind, Bounds: bounds, CardKind: card.Kind, Display: card.Display,
        PlaceholderText: RESTRICTED_CARD_PLACEHOLDER_LABEL, PlaceholderRuns: layout.Runs,
        Fill: fill, Border: theme.BorderStrong, TextColor: textColor, BorderRadius: 6,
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
        if (cx > 0 && cx + w > maxWidth) {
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
    theme: DiagramResolvedTheme,
    bodyIsMono: boolean,
    isOverflow = false,
): { Badge: DiagramSceneBadge; Truncated: boolean } | null {
    const pal = theme.Tones[tone];
    const custom = customColor
        ? ResolveConcreteColor(customColor, theme.Appearance, theme.CssTokens, theme.Surface, 'Badge.Color')
        : undefined;
    const fill = custom ? MixDiagramColors(custom, theme.Surface, 0.16) : pal.Fill;
    const border = custom ? EnsureDiagramContrast(custom, [theme.Surface, fill], MIN_GRAPHICAL_CONTRAST_RATIO) : pal.Border;
    const textColor = EnsureDiagramContrast(custom ?? pal.Text, [fill], MIN_TEXT_CONTRAST_RATIO);
    const layout = LayoutDiagramText(text, {
        Box: { X: bounds.X + BADGE_PAD_X_PX, Y: bounds.Y, Width: Math.max(8, bounds.Width - BADGE_PAD_X_PX * 2), Height: BADGE_HEIGHT_PX },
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
        if (r2(cx) + rawW > area.X + area.Width) {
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
        if (cx > area.X && r2(cx) + pillW > area.X + area.Width) {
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
            slot.Badge.Color, slot.Bounds, theme, bodyIsMono,
        );
        if (built) {
            results.push(built.Badge);
            if (built.Truncated) anyTruncated = true;
        }
    }
    if (overflowBounds && hiddenCount > 0) {
        const label = `+${hiddenCount}`;
        const built = buildBadgePill(label, '', label, 'neutral', undefined, overflowBounds, theme, bodyIsMono, true);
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

function buildGroupScene(
    group: DiagramGroup,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): DiagramSceneGroup | null {
    const bounds: DiagramRect = { X: group.Position.X, Y: group.Position.Y, Width: group.Size.Width, Height: group.Size.Height };
    const clipped = ClipRectToBounds(bounds, clipRect);
    if (clipToPage && !clipped) return null;
    const accent = group.AccentColor
        ? ResolveConcreteColor(group.AccentColor, theme.Appearance, theme.CssTokens, theme.SurfaceCard, 'Group.AccentColor')
        : theme.Accent;
    const headerH = Math.min(bounds.Height, Math.max(24, group.HeaderHeight ?? DEFAULT_GROUP_HEADER_PX));
    const bodyFill = group.Kind === 'swimlane' ? MixDiagramColors(accent, theme.SurfaceCard, 0.05) : theme.SurfaceCard;
    const headerFill = MixDiagramColors(accent, theme.SurfaceCard, theme.Appearance === 'dark' ? 0.22 : 0.12);
    const paths: DiagramScenePath[] = [
        {
            PathD: BuildRoundedRectPath(bounds.X, bounds.Y, bounds.Width, bounds.Height, 12),
            Fill: bodyFill, FillOpacity: 0.88, Stroke: theme.BorderStrong, StrokeWidth: 1.5,
            ...(group.Kind === 'group' ? { StrokeDasharray: '6 4' } : {}),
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
        ID: group.ID, Kind: group.Kind, LayerID: group.LayerID!, ZIndex: group.ZIndex ?? 0,
        Bounds: bounds, ClippedBounds: clipped ?? bounds,
        HeaderBounds: { X: bounds.X, Y: bounds.Y, Width: bounds.Width, Height: headerH },
        Clipped: !IsRectInsideBounds(bounds, clipRect), Locked: Boolean(group.Locked) || layerLocked,
        Collapsed: Boolean(group.Collapsed), Label: group.Label, Subtitle: group.Subtitle,
        AccentColor: accent, Paths: paths, TextRuns: headerText.Runs, TextTruncated: headerText.Truncated,
    };
}

function resolveGroupBackdropColors(
    groupID: string | null | undefined,
    groupMap: DiagramIdMap<DiagramGroup>,
    groupSceneMap: DiagramIdMap<DiagramSceneGroup>,
    pageBackground: string,
): readonly string[] {
    if (!groupID) return [pageBackground];
    const chain: DiagramSceneGroup[] = [];
    const seen = new DiagramIdSet();
    let curID: string | null | undefined = groupID;
    while (curID && !seen.Has(curID)) {
        seen.Add(curID);
        const sceneGroup = groupSceneMap.Get(curID);
        if (sceneGroup) chain.push(sceneGroup);
        curID = groupMap.Get(curID)?.ParentGroupID;
    }
    if (chain.length === 0) return [pageBackground];
    let composited = pageBackground;
    let innermostRaw = pageBackground;
    for (let i = chain.length - 1; i >= 0; i--) {
        const body = chain[i]!.Paths[0];
        if (body && body.Fill !== 'none') {
            innermostRaw = body.Fill;
            composited = MixDiagramColors(body.Fill, composited, body.FillOpacity ?? 1);
        }
    }
    return composited === innermostRaw ? [composited] : [composited, innermostRaw];
}

function allocateNodeBadgesAndSlot(
    node: DiagramNode,
    rect: DiagramRect,
    textBox: DiagramRect,
    cardSlotBox: DiagramRect | undefined,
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
        return { LabelArea: textBox, SlotBox: adjustedSlot, BadgeLayout: layoutNodeBadges(badges, badgeArea, theme, fontMetrics.BodyIsMono) };
    }
    if (node.Kind === 'table') {
        return { LabelArea: textBox, BadgeLayout: layoutNodeBadges(badges, ComputeTableBodyBox(rect), theme, fontMetrics.BodyIsMono) };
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
        BadgeLayout: layoutNodeBadges(badges, badgeArea, theme, fontMetrics.BodyIsMono),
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
            ? collectRectBackdrops(activeLabelRect, nodeMeta, 2, backdropCtx)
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
    const nodeBackdrops = collectRectBackdrops(clipToPage && clipped ? clipped : rect, nodeMeta, 2, backdropCtx);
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
    const paths = BuildDiagramShapePaths(node.Kind, rect, fill, theme.BorderStrong, accent, headerFill);
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(node.Kind, rect, Boolean(node.Card));
    for (const b of node.Badges ?? []) {
        if (b.Color) ResolveConcreteColor(b.Color, theme.Appearance, theme.CssTokens, theme.Surface, 'Badge.Color');
    }
    const { LabelArea: labelArea, SlotBox: effectiveSlotBox, BadgeLayout: badgeLayout } = allocateNodeBadgesAndSlot(
        node, rect, TextBox, CardSlotBox, theme, fontMetrics,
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
        ? buildCardSlot(node.ID, 'node', node.Card, effectiveSlotBox, clipRect, clipToPage, theme, fontMetrics.BodyIsMono)
        : undefined;
    const titleDropped = Boolean(node.Label.trim()) && titleLayout.Runs.length === 0;
    const subtitleDropped = hasNonEmptySubtitle && subLayout.Runs.length === 0;
    const ports: DiagramScenePort[] = ComputeDiagramPortPlacements(node, rect, flowDir, omittedSides).map((pl) => ({
        ID: pl.Port.ID, Direction: pl.Port.Direction, Side: pl.Side, Ratio: pl.Ratio,
        Point: { X: pl.Point.X, Y: pl.Point.Y }, Disabled: Boolean(pl.Port.Disabled), Label: pl.Port.Label,
    }));
    return {
        ID: node.ID, Kind: node.Kind, LayerID: node.LayerID!, ZIndex: node.ZIndex ?? 0,
        Bounds: { ...rect }, ClippedBounds: clipped ?? { ...rect }, Clipped: !IsRectInsideBounds(rect, clipRect),
        Locked: Boolean(node.Locked) || layerLocked, Collapsed: Boolean(node.Collapsed), Status: status,
        Label: node.Label, Subtitle: node.Subtitle, TargetPageID: node.TargetPageID, AccentColor: accent,
        Paths: paths, TextRuns: titleLayout.Runs, SubtitleRuns: subLayout.Runs, Ports: ports,
        Badges: badgeLayout.Badges, HiddenBadgeCount: badgeLayout.HiddenBadgeCount, BadgesTruncated: badgeLayout.BadgesTruncated,
        CardSlot: cardSlot, CardSlotOmitted: Boolean(node.Card) && !cardSlot,
        TextTruncated: titleLayout.Truncated || subLayout.Truncated || titleDropped || subtitleDropped,
    };
}

function cubicExtrema1D(p0: number, c1: number, c2: number, p3: number): number[] {
    const a = -p0 + 3 * c1 - 3 * c2 + p3;
    const b = 2 * p0 - 4 * c1 + 2 * c2;
    const c = c1 - p0;
    const roots: number[] = [];
    if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) > 1e-9) {
            const t = -c / b;
            if (t > 0 && t < 1) roots.push(t);
        }
        return roots;
    }
    const disc = b * b - 4 * a * c;
    if (disc < 0) return roots;
    const s = Math.sqrt(disc);
    for (const t of [(-b - s) / (2 * a), (-b + s) / (2 * a)]) {
        if (t > 0 && t < 1) roots.push(t);
    }
    return roots;
}

function bisectCubicCrossing(evalCoord: (t: number) => number, target: number, tLo: number, tHi: number): number {
    let lo = tLo, hi = tHi;
    const fLo = evalCoord(lo) - target;
    for (let i = 0; i < CURVE_CROSSING_BISECT_STEPS; i++) {
        const mid = (lo + hi) / 2;
        if ((evalCoord(mid) - target) * fLo <= 0) hi = mid;
        else lo = mid;
    }
    return (lo + hi) / 2;
}

function sampleCubicCurvePoints(
    p0: DiagramPoint,
    c1: DiagramPoint,
    c2: DiagramPoint,
    p3: DiagramPoint,
    clipRect: DiagramRect,
): readonly DiagramPoint[] {
    const evalX = (t: number): number => {
        const mt = 1 - t;
        return mt ** 3 * p0.X + 3 * mt ** 2 * t * c1.X + 3 * mt * t ** 2 * c2.X + t ** 3 * p3.X;
    };
    const evalY = (t: number): number => {
        const mt = 1 - t;
        return mt ** 3 * p0.Y + 3 * mt ** 2 * t * c1.Y + 3 * mt * t ** 2 * c2.Y + t ** 3 * p3.Y;
    };
    const baseTs: number[] = [];
    for (let i = 0; i <= CURVE_CLIP_SAMPLES; i++) baseTs.push(i / CURVE_CLIP_SAMPLES);
    baseTs.push(...cubicExtrema1D(p0.X, c1.X, c2.X, p3.X), ...cubicExtrema1D(p0.Y, c1.Y, c2.Y, p3.Y));
    baseTs.sort((a, b) => a - b);

    const boundaries: ReadonlyArray<readonly [(t: number) => number, number]> = [
        [evalX, clipRect.X], [evalX, clipRect.X + clipRect.Width],
        [evalY, clipRect.Y], [evalY, clipRect.Y + clipRect.Height],
    ];
    const allTs = [...baseTs];
    for (let i = 0; i < baseTs.length - 1; i++) {
        const t0 = baseTs[i]!, t1 = baseTs[i + 1]!;
        if (t1 - t0 < 1e-7) continue;
        for (const [fn, target] of boundaries) {
            const d0 = fn(t0) - target, d1 = fn(t1) - target;
            if ((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0)) {
                allTs.push(bisectCubicCrossing(fn, target, t0, t1));
            }
        }
    }
    allTs.sort((a, b) => a - b);
    const pts: DiagramPoint[] = [];
    for (const t of allTs) {
        const pt = { X: r2(evalX(t)), Y: r2(evalY(t)) };
        const prev = pts[pts.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) pts.push(pt);
    }
    return pts;
}

function sampleRoutePoints(
    route: DiagramRouteResult,
    routing: DiagramEdgeRouting,
    clipRect: DiagramRect,
): readonly DiagramPoint[] {
    if (routing !== 'curved' || route.Points.length < 2) return route.Points;
    return sampleCubicCurvePoints(
        route.Points[0]!,
        route.SecondPoint,
        route.PenultimatePoint,
        route.Points[route.Points.length - 1]!,
        clipRect,
    );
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
            for (const tx of cubicExtrema1D(p0.X, c1.X, c2.X, p3.X)) {
                const x = evalCoord(p0.X, c1.X, c2.X, p3.X, tx);
                minX = Math.min(minX, x - wirePad);
                maxX = Math.max(maxX, x + wirePad);
            }
            for (const ty of cubicExtrema1D(p0.Y, c1.Y, c2.Y, p3.Y)) {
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

interface BackdropSceneContext {
    Layers: NonNullable<DiagramDocument['Layers']>;
    Groups: readonly DiagramSceneGroup[];
    Nodes: readonly DiagramSceneNode[];
    GroupMap: DiagramIdMap<DiagramGroup>;
    GroupSceneMap: DiagramIdMap<DiagramSceneGroup>;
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
): string {
    const cmp = DiagramPaintComparator(ctx.Layers);
    const target = { item: targetItem, rank: targetRank };
    let winner: { Group: DiagramSceneGroup; Entry: { item: DiagramSceneGroup; rank: number } } | undefined;
    for (const g of ctx.Groups) {
        const entry = { item: g, rank: 0 };
        if (cmp(entry, target) >= 0 || !pointInRect(tip, g.Bounds)) continue;
        if (!winner || cmp(winner.Entry, entry) < 0) winner = { Group: g, Entry: entry };
    }
    if (!winner) return ctx.PageBackground;
    const g = winner.Group;
    if (pointInRect(tip, g.HeaderBounds) && g.Paths[1] && g.Paths[1].Fill !== 'none') return g.Paths[1].Fill;
    return resolveGroupBackdropColors(g.ID, ctx.GroupMap, ctx.GroupSceneMap, ctx.PageBackground)[0] ?? ctx.PageBackground;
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

type PaintedBackdropItem =
    | { Kind: 'group'; Group: DiagramSceneGroup; Entry: { item: DiagramSceneGroup; rank: number } }
    | { Kind: 'node'; Node: DiagramSceneNode; Filled: DiagramRect; Entry: { item: DiagramSceneNode; rank: number } };

function nodeOpaquelyCoversRect(n: DiagramSceneNode, filled: DiagramRect, rect: DiagramRect): boolean {
    if (RECTANGULAR_FILLED_KINDS.has(n.Kind) && IsRectInsideBounds(rect, filled)) return true;
    return IsRectInsideBounds(rect, ComputeShapeContentBoxes(n.Kind, n.Bounds, false).TextBox);
}

function collectLowerPaintedItems(
    rect: DiagramRect,
    targetItem: { ID: string; LayerID: string; ZIndex?: number },
    targetRank: number,
    ctx: BackdropSceneContext,
): PaintedBackdropItem[] {
    const cmp = DiagramPaintComparator(ctx.Layers);
    const target = { item: targetItem, rank: targetRank };
    const painted: PaintedBackdropItem[] = [];
    for (const g of ctx.Groups) {
        const entry = { item: g, rank: 0 };
        if (cmp(entry, target) < 0 && ClipRectToBounds(rect, g.Bounds)) {
            painted.push({ Kind: 'group', Group: g, Entry: entry });
        }
    }
    for (const n of ctx.Nodes) {
        const filled = nodeFilledRect(n);
        const entry = { item: n, rank: 2 };
        if (filled && cmp(entry, target) < 0 && ClipRectToBounds(rect, filled)) {
            painted.push({ Kind: 'node', Node: n, Filled: filled, Entry: entry });
        }
    }
    return painted.sort((a, b) => cmp(b.Entry, a.Entry));
}

function collectRectBackdrops(
    rect: DiagramRect,
    targetItem: { ID: string; LayerID: string; ZIndex?: number },
    targetRank: number,
    ctx: BackdropSceneContext,
): readonly string[] {
    const painted = collectLowerPaintedItems(rect, targetItem, targetRank, ctx);
    const colors = new Set<string>();
    const overlays: Array<{ Fill: string; Opacity: number }> = [];
    const addColor = (base: string): void => {
        let c = base;
        for (let i = overlays.length - 1; i >= 0; i--) {
            c = MixDiagramColors(overlays[i]!.Fill, c, overlays[i]!.Opacity);
        }
        colors.add(c);
    };

    let fullyCovered = false;
    for (const item of painted) {
        if (item.Kind === 'node') {
            collectNodeOverlapColors(item.Node, (r) => ClipRectToBounds(rect, r) !== null, addColor);
            if (nodeOpaquelyCoversRect(item.Node, item.Filled, rect)) {
                fullyCovered = true;
                break;
            }
            continue;
        }
        const g = item.Group;
        if (ClipRectToBounds(rect, g.HeaderBounds) && g.Paths[1] && g.Paths[1].Fill !== 'none') {
            addColor(g.Paths[1].Fill);
            if (IsRectInsideBounds(rect, g.HeaderBounds)) {
                fullyCovered = true;
                break;
            }
        }
        if (ClipRectToBounds(rect, groupBodyRect(g))) {
            const body = g.Paths[0];
            if (IsRectInsideBounds(rect, g.Bounds) && body && body.Fill !== 'none') {
                addColor(body.Fill);
                const opacity = body.FillOpacity ?? 1;
                if (opacity >= 1) {
                    fullyCovered = true;
                    break;
                }
                overlays.push({ Fill: body.Fill, Opacity: opacity });
            } else {
                for (const c of resolveGroupBackdropColors(g.ID, ctx.GroupMap, ctx.GroupSceneMap, ctx.PageBackground)) {
                    addColor(c);
                }
            }
        }
    }
    if (!fullyCovered || colors.size === 0) addColor(ctx.PageBackground);
    return [...colors];
}

function collectEdgeBackdrops(
    edge: DiagramEdge,
    segments: readonly (readonly DiagramPoint[])[],
    ctx: BackdropSceneContext,
): readonly string[] {
    const cmp = DiagramPaintComparator(ctx.Layers);
    const target = { item: { ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex }, rank: 1 };
    const colors = new Set<string>();
    const allPts = segments.flat();
    let fullyCovered = false;
    for (const g of ctx.Groups) {
        if (cmp({ item: g, rank: 0 }, target) >= 0) continue;
        if (!segments.some((seg) => polylineIntersectsRect(seg, g.Bounds))) continue;
        if (allPts.length > 0 && allPts.every((p) => pointInRect(p, g.Bounds))) fullyCovered = true;
        if (segments.some((seg) => polylineIntersectsRect(seg, g.HeaderBounds)) && g.Paths[1] && g.Paths[1].Fill !== 'none') {
            colors.add(g.Paths[1].Fill);
        }
        const body = groupBodyRect(g);
        if (segments.some((seg) => polylineIntersectsRect(seg, body))) {
            for (const c of resolveGroupBackdropColors(g.ID, ctx.GroupMap, ctx.GroupSceneMap, ctx.PageBackground)) colors.add(c);
        }
    }
    for (const n of ctx.Nodes) {
        if (DiagramIdsEqual(n.ID, edge.SourceNodeID) || DiagramIdsEqual(n.ID, edge.TargetNodeID)) continue;
        const filled = nodeFilledRect(n);
        if (!filled || cmp({ item: n, rank: 2 }, target) >= 0) continue;
        if (!segments.some((seg) => polylineIntersectsRect(seg, filled))) continue;
        collectNodeOverlapColors(n, (r) => segments.some((seg) => polylineIntersectsRect(seg, r)), (c) => colors.add(c));
    }
    if (!fullyCovered || colors.size === 0) colors.add(ctx.PageBackground);
    return [...colors];
}

function buildEdgeScene(
    edge: DiagramEdge,
    route: DiagramRouteResult,
    edgeBounds: DiagramBounds,
    defaultRouting: DiagramEdgeRouting,
    clipRect: DiagramRect,
    clipToPage: boolean,
    backdropCtx: BackdropSceneContext,
    theme: DiagramResolvedTheme,
    fontMetrics: ThemeFontMetrics,
): DiagramSceneEdge | null {
    const edgeRect: DiagramRect = { X: edgeBounds.MinX, Y: edgeBounds.MinY, Width: edgeBounds.Width, Height: edgeBounds.Height };
    const clipped = ClipRectToBounds(edgeRect, clipRect);
    if (clipToPage && !clipped) return null;
    const routing = edge.Routing ?? defaultRouting;
    const sampledPoints = sampleRoutePoints(route, routing, clipRect);
    const clippedSegments = ClipPolylineToRect(sampledPoints, clipRect);
    const activeSegments = clipToPage && clippedSegments.length > 0 ? clippedSegments : [sampledPoints];
    const backdrops = collectEdgeBackdrops(edge, activeSegments, backdropCtx);
    const rawColor = edge.Color
        ? ResolveConcreteColor(edge.Color, theme.Appearance, theme.CssTokens, backdrops[0] ?? backdropCtx.PageBackground, 'Edge.Color')
        : theme.EdgeStroke;
    const color = EnsureDiagramContrast(rawColor, backdrops, MIN_GRAPHICAL_CONTRAST_RATIO);
    const sw = edge.StrokeWidth ?? DEFAULT_EDGE_STROKE_WIDTH_PX;
    const startTip = route.Points[0]!;
    const endTip = route.Points[route.Points.length - 1]!;
    const edgeMeta = { ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex };
    const startBg = resolvePointBackdrop(startTip, edgeMeta, 1, backdropCtx);
    const endBg = resolvePointBackdrop(endTip, edgeMeta, 1, backdropCtx);
    const rawStartMarker = BuildDiagramMarkerGeometry(
        ResolveEffectiveMarkerKind(edge.StartMarker, 'none', edge.SourceCardinality),
        'start', startTip, endpointNeighbor(route.Points, false, route.SecondPoint), color, startBg, sw,
    );
    const rawEndMarker = BuildDiagramMarkerGeometry(
        ResolveEffectiveMarkerKind(edge.EndMarker, 'arrow', edge.TargetCardinality),
        'end', endTip, endpointNeighbor(route.Points, true, route.PenultimatePoint), color, endBg, sw,
    );
    const startMarker = rawStartMarker && isMarkerVisible(rawStartMarker, clipRect, clipToPage, sw) ? rawStartMarker : undefined;
    const endMarker = rawEndMarker && isMarkerVisible(rawEndMarker, clipRect, clipToPage, sw) ? rawEndMarker : undefined;
    const trimStart = rawStartMarker?.TrimDistance ?? 0;
    const trimEnd = rawEndMarker?.TrimDistance ?? 0;
    const trimmed = TrimDiagramEdgePath(route.PathD, route.Points, trimStart, trimEnd);
    const clippedLineSegments: readonly (readonly DiagramPoint[])[] =
        !trimmed.PathD
            ? []
            : trimmed.Cubic
              ? ClipPolylineToRect(sampleCubicCurvePoints(...trimmed.Cubic, clipRect), clipRect)
              : trimStart === 0 && trimEnd === 0
                ? clippedSegments
                : ClipPolylineToRect(trimmed.Points, clipRect);
    const labelVisible = Boolean(edge.Label?.trim()) && (!clipToPage || ClipRectToBounds(route.LabelRect, clipRect) !== null);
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
        ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex ?? 0,
        SourceNodeID: edge.SourceNodeID, TargetNodeID: edge.TargetNodeID,
        SourcePortID: edge.SourcePortID, TargetPortID: edge.TargetPortID,
        Routing: routing, LineStyle: edge.LineStyle ?? 'solid', Color: color, StrokeWidth: sw,
        PathD: route.PathD, LinePathD: trimmed.PathD,
        Points: route.Points.map((pt) => ({ X: pt.X, Y: pt.Y })),
        LinePoints: trimmed.Points,
        ClippedSegments: clippedSegments,
        ClippedLineSegments: clippedLineSegments,
        Bounds: { ...edgeBounds }, ClippedBounds: clipped ?? edgeRect,
        Clipped: !IsRectInsideBounds(edgeRect, clipRect), Degraded: route.Degraded,
        StartMarker: startMarker, EndMarker: endMarker, Label: edge.Label,
        LabelBounds: labelVisible ? { ...route.LabelRect } : undefined,
        LabelFill: labelVisible ? theme.Surface : undefined,
        LabelBorder: labelVisible ? theme.BorderStrong : undefined,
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
    const tone: DiagramBadgeTone = ann.Tone ?? (ann.Kind === 'sticky' ? 'warning' : 'neutral');
    const pal = theme.Tones[tone];
    const shapeKind: DiagramShapeKind = ann.Kind === 'label' ? 'custom' : ann.Kind;
    let paths: DiagramScenePath[] =
        ann.Kind === 'label' ? [] : BuildDiagramShapePaths(shapeKind, rect, pal.Fill, pal.Border, pal.Border, pal.Fill);
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(shapeKind, rect, Boolean(ann.Card));
    let textColor: string;
    if (ann.Kind === 'label') {
        const backdrops = collectRectBackdrops(rect, { ID: ann.ID, LayerID: ann.LayerID, ZIndex: ann.ZIndex }, 3, backdropCtx);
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
        ? buildCardSlot(ann.ID, 'annotation', ann.Card, CardSlotBox, clipRect, clipToPage, theme, fontMetrics.BodyIsMono)
        : undefined;
    const textDropped = Boolean(ann.Text.trim()) && textLayout.Runs.length === 0;
    return {
        ID: ann.ID, Kind: ann.Kind, LayerID: ann.LayerID, ZIndex: ann.ZIndex ?? 0,
        Bounds: rect, ClippedBounds: clipped ?? rect, Clipped: !IsRectInsideBounds(rect, clipRect),
        Locked: Boolean(ann.Locked) || layerLocked, Tone: tone, Text: ann.Text, AnchorPoint: anchorPoint,
        Paths: paths, TextRuns: textLayout.Runs, CardSlot: cardSlot,
        CardSlotOmitted: Boolean(ann.Card) && !cardSlot,
        TextTruncated: textLayout.Truncated || textDropped,
    };
}

function resolveAnchor(
    ann: DiagramAnnotation,
    nodeRects: DiagramIdMap<DiagramRect>,
    groups: DiagramIdMap<DiagramGroup>,
    routes: DiagramIdMap<DiagramRouteResult>,
    anns: DiagramIdMap<DiagramAnnotation>,
): DiagramPoint | undefined {
    const a = ann.Anchor;
    if (!a) return undefined;
    if (a.Kind === 'canvas') return { X: a.Point.X, Y: a.Point.Y };
    if (a.Kind === 'node') {
        const r = nodeRects.Get(a.ElementID);
        return r ? { X: r2(r.X + r.Width / 2), Y: r2(r.Y + r.Height / 2) } : undefined;
    }
    if (a.Kind === 'group') {
        const g = groups.Get(a.ElementID);
        return g ? { X: r2(g.Position.X + g.Size.Width / 2), Y: r2(g.Position.Y + 18) } : undefined;
    }
    if (a.Kind === 'edge') {
        const lp = routes.Get(a.ElementID)?.LabelPoint;
        return lp ? { X: lp.X, Y: lp.Y } : undefined;
    }
    const t = anns.Get(a.ElementID);
    return t ? { X: r2(t.Position.X + t.Size.Width / 2), Y: r2(t.Position.Y + t.Size.Height / 2) } : undefined;
}

interface VisiblePageSlice {
    Groups: DiagramGroup[];
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Annotations: DiagramAnnotation[];
    LockedLayers: DiagramIdSet;
}

function collectVisiblePageSlice(doc: DiagramDocument, pageID: string): VisiblePageSlice {
    const visibleLayers = new DiagramIdSet(
        doc.Layers!.filter((l) => l.Visible && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const lockedLayers = new DiagramIdSet(
        doc.Layers!.filter((l) => l.Locked && DiagramIdsEqual(l.PageID, pageID)).map((l) => l.ID),
    );
    const isVisible = (item: { LayerID?: string }) => visibleLayers.Has(item.LayerID);
    const nodes = doc.Nodes.filter(isVisible);
    const visNodeIDs = new DiagramIdSet(nodes.map((n) => n.ID));
    return {
        Groups: doc.Groups.filter(isVisible),
        Nodes: nodes,
        Edges: doc.Edges.filter((e) => isVisible(e) && visNodeIDs.Has(e.SourceNodeID) && visNodeIDs.Has(e.TargetNodeID)),
        Annotations: (doc.Annotations ?? []).filter(isVisible),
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
    const ContentBounds: DiagramBounds = ComputeDocumentBounds(
        { Nodes: sizedNodes, Groups: slice.Groups },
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

    const slice = collectVisiblePageSlice(normalized, activePage.ID);
    const flowDir = options?.DefaultDirection ?? normalized.Direction ?? 'horizontal';
    const defaultRouting = options?.DefaultRouting ?? normalized.DefaultRouting ?? 'orthogonal';
    const routes = ComputeDiagramRoutes(
        { Nodes: slice.Nodes, Edges: slice.Edges, Direction: flowDir, DefaultRouting: defaultRouting },
        {
            MeasuredSizes: options?.MeasuredSizes, DefaultDirection: flowDir, DefaultRouting: defaultRouting,
            EstimateLabelSize: (label) => measureEdgeLabelSize(label, theme, fontMetrics.BodyIsMono),
            Cache: options?.RouteCache, OmittedSideDefaults: options?.OmittedSideDefaults,
        },
    );
    const edgeBoundsMap = new DiagramIdMap<DiagramBounds>();
    for (const e of slice.Edges) {
        const r = routes.Get(e.ID);
        if (r) edgeBoundsMap.Set(e.ID, computeExpandedEdgeBounds(e, r, defaultRouting));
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

    const groups = slice.Groups
        .map((g) => buildGroupScene(g, ViewBox, ClipToPage, slice.LockedLayers.Has(g.LayerID), theme, fontMetrics))
        .filter((g): g is DiagramSceneGroup => g !== null);
    const groupSceneMap = new DiagramIdMap<DiagramSceneGroup>();
    for (const g of groups) groupSceneMap.Set(g.ID, g);
    const paintCmp = DiagramPaintComparator(normalized.Layers!);
    const orderedNodes = slice.Nodes
        .map((item) => ({ item, rank: 2 }))
        .sort(paintCmp)
        .map((entry) => entry.item);
    const builtNodes: DiagramSceneNode[] = [];
    const builtNodeMap = new DiagramIdMap<DiagramSceneNode>();
    const backdropCtx: BackdropSceneContext = {
        Layers: normalized.Layers!,
        Groups: groups,
        Nodes: builtNodes,
        GroupMap: groupMap,
        GroupSceneMap: groupSceneMap,
        PageBackground: background,
    };
    for (const n of orderedNodes) {
        const built = buildNodeScene(
            n,
            nodeRects.Get(n.ID)!,
            ViewBox,
            ClipToPage,
            slice.LockedLayers.Has(n.LayerID),
            flowDir,
            backdropCtx,
            theme,
            fontMetrics,
            options?.OmittedSideDefaults,
        );
        if (built) {
            builtNodes.push(built);
            builtNodeMap.Set(built.ID, built);
        }
    }
    const nodes = slice.Nodes
        .map((n) => builtNodeMap.Get(n.ID))
        .filter((n): n is DiagramSceneNode => n !== undefined);
    const edges = slice.Edges
        .map((e) => {
            const r = routes.Get(e.ID);
            const eb = edgeBoundsMap.Get(e.ID);
            return r && eb ? buildEdgeScene(e, r, eb, defaultRouting, ViewBox, ClipToPage, backdropCtx, theme, fontMetrics) : null;
        })
        .filter((e): e is DiagramSceneEdge => e !== null);
    const annotations = slice.Annotations
        .map((a) => buildAnnotationScene(a, ViewBox, ClipToPage, slice.LockedLayers.Has(a.LayerID), backdropCtx, theme, fontMetrics, resolveAnchor(a, nodeRects, groupMap, routes, annMap)))
        .filter((a): a is DiagramSceneAnnotation => a !== null);

    const cardSlots = [...nodes.map((n) => n.CardSlot), ...annotations.map((a) => a.CardSlot)].filter(
        (s): s is DiagramSceneCardSlot => Boolean(s),
    );
    const paint = [
        ...groups.map((item, Index) => ({ item, rank: 0, entry: { Kind: 'group' as const, ID: item.ID, Index } })),
        ...edges.map((item, Index) => ({ item, rank: 1, entry: { Kind: 'edge' as const, ID: item.ID, Index } })),
        ...nodes.map((item, Index) => ({ item, rank: 2, entry: { Kind: 'node' as const, ID: item.ID, Index } })),
        ...annotations.map((item, Index) => ({ item, rank: 3, entry: { Kind: 'annotation' as const, ID: item.ID, Index } })),
    ]
        .sort(DiagramPaintComparator(normalized.Layers!))
        .map((p) => p.entry);

    return deepFreeze({
        DocumentID: normalized.ID, Title: normalized.Title ?? 'Diagram', PageID: activePage.ID, PageName: activePage.Name,
        Appearance: theme.Appearance, Theme: theme, Background: background, HasExplicitPageSize, ClipToPage,
        ViewBox, ClipRect: { ...ViewBox }, ContentBounds, Groups: groups, Edges: edges, Nodes: nodes, Annotations: annotations,
        CardSlots: cardSlots, PaintOrder: paint,
    });
}
