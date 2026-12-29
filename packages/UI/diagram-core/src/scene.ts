/**
 * Pure L0 immutable drawing scene builder (`BuildDiagramScene`) for `@memberjunction/diagram-core`.
 *
 * Computes visible groups, clipped paths, ports, markers, wrapped glyph runs, badges,
 * safe card slots, and page bounds once so DOM, SVG, PDF, and browser PNG renderers
 * consume identical concrete geometry without stylesheets or viewer-resolved card data.
 */
import { DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { EstimateDiagramEdgeLabelSize } from './layout.js';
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
    ComputeShapeContentBoxes,
    IsRectInsideBounds,
    LayoutDiagramText,
    MIN_CARD_SLOT_HEIGHT_PX,
    MIN_CARD_SLOT_WIDTH_PX,
    MeasureDiagramTextWidth,
    ResolveEffectiveMarkerKind,
    type DiagramSceneMarker,
    type DiagramScenePath,
    type DiagramSceneTextRun,
} from './scene-geometry.js';
import {
    CloneResolvedDiagramTheme,
    EnsureDiagramContrast,
    MIN_GRAPHICAL_CONTRAST_RATIO,
    MIN_TEXT_CONTRAST_RATIO,
    MixDiagramColors,
    ResolveConcreteColor,
    ResolveDiagramExportTheme,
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
} from './types.js';
import { ComputeDocumentBounds } from './viewport.js';

/** Constant placeholder label rendered in detached, frozen, and masked card slots (§2.7.2). */
export const RESTRICTED_CARD_PLACEHOLDER_LABEL = 'Restricted card';
/** Default outer padding (px) around unbounded auto-sized pages (matches `export.ts`). */
export const DEFAULT_SCENE_PADDING_PX = 36;
const DEFAULT_EMPTY_PAGE_WIDTH_PX = 640; // Fallback viewport width (px) for empty unbounded pages (matches export.ts).
const DEFAULT_EMPTY_PAGE_HEIGHT_PX = 360; // Fallback viewport height (px) for empty unbounded pages (matches export.ts).
const DEFAULT_GROUP_HEADER_PX = 36; // Default header strip height (px) on scene groups and swimlanes.
const BADGE_HEIGHT_PX = 18; // Compact badge pill height (px) inside node footers.
const BADGE_GAP_PX = 4; // Horizontal/vertical spacing (px) between adjacent badge pills.
const BADGE_PAD_X_PX = 6; // Horizontal inner text margin (px) inside each badge pill.
const CURVE_CLIP_SAMPLES = 32; // Fixed cubic Bézier sampling steps combined with exact extrema and boundary crossings.
const CURVE_CROSSING_BISECT_STEPS = 20; // Bisection iterations yielding <1e-6 parameter precision at clip boundaries.
const MARKER_CLIP_RADIUS_PX = 18; // Half-box margin (px) around marker tips when checking page-clip visibility.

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
    CardSlot?: DiagramSceneCardSlot;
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
    Points: readonly DiagramPoint[];
    ClippedSegments: readonly (readonly DiagramPoint[])[];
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
}

export interface DiagramSceneAnnotation extends DiagramSceneElementBase {
    Kind: DiagramAnnotation['Kind'];
    Tone: DiagramBadgeTone;
    Text: string;
    AnchorPoint?: DiagramPoint;
    Paths: readonly DiagramScenePath[];
    TextRuns: readonly DiagramSceneTextRun[];
    CardSlot?: DiagramSceneCardSlot;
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

function buildCardSlot(
    ownerID: string,
    ownerKind: 'node' | 'annotation',
    card: DiagramCard,
    rawBounds: DiagramRect,
    clipRect: DiagramRect,
    clipToPage: boolean,
    theme: DiagramResolvedTheme,
): DiagramSceneCardSlot | undefined {
    const bounds = clipToPage ? ClipRectToBounds(rawBounds, clipRect) : rawBounds;
    if (!bounds || bounds.Width < MIN_CARD_SLOT_WIDTH_PX || bounds.Height < MIN_CARD_SLOT_HEIGHT_PX) return undefined;
    const fill = theme.SurfaceCard;
    const textColor = EnsureDiagramContrast(theme.TextSecondary, [fill], MIN_TEXT_CONTRAST_RATIO);
    const padX = Math.min(8, bounds.Width * 0.12);
    const padY = Math.min(2, bounds.Height * 0.1);
    const layout = LayoutDiagramText(RESTRICTED_CARD_PLACEHOLDER_LABEL, {
        Box: { X: bounds.X + padX, Y: bounds.Y + padY, Width: Math.max(0, bounds.Width - padX * 2), Height: Math.max(0, bounds.Height - padY * 2) },
        FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 500, Align: 'center', Color: textColor, MaxLines: 2,
    });
    return {
        OwnerID: ownerID, OwnerKind: ownerKind, Bounds: bounds, CardKind: card.Kind, Display: card.Display,
        PlaceholderText: RESTRICTED_CARD_PLACEHOLDER_LABEL, PlaceholderRuns: layout.Runs,
        Fill: fill, Border: theme.BorderStrong, TextColor: textColor, BorderRadius: 6,
    };
}

function layoutNodeBadges(
    badges: readonly DiagramBadge[] | undefined,
    area: DiagramRect,
    theme: DiagramResolvedTheme,
): DiagramSceneBadge[] {
    if (!badges?.length || area.Height < BADGE_HEIGHT_PX || area.Width < 24) return [];
    const results: DiagramSceneBadge[] = [];
    let cx = area.X;
    let cy = area.Y;
    for (const badge of badges) {
        const tone: DiagramBadgeTone = badge.Tone ?? 'neutral';
        const pal = theme.Tones[tone];
        const custom = badge.Color ? ResolveConcreteColor(badge.Color, theme.Appearance, theme.CssTokens, theme.Surface, 'Badge.Color') : undefined;
        const fill = custom ? MixDiagramColors(custom, theme.Surface, 0.16) : pal.Fill;
        const border = custom ?? pal.Border;
        const textColor = EnsureDiagramContrast(custom ?? pal.Text, [fill], MIN_TEXT_CONTRAST_RATIO);
        const text = badge.Value ? `${badge.Label}: ${badge.Value}` : badge.Label;
        const pillW = Math.min(area.Width, r2(MeasureDiagramTextWidth(text, 10, 500) + BADGE_PAD_X_PX * 2));
        if (cx > area.X && cx + pillW > area.X + area.Width) {
            cx = area.X;
            cy += BADGE_HEIGHT_PX + BADGE_GAP_PX;
        }
        if (cy + BADGE_HEIGHT_PX > area.Y + area.Height) break;
        const pb: DiagramRect = { X: r2(cx), Y: r2(cy), Width: pillW, Height: BADGE_HEIGHT_PX };
        const run = LayoutDiagramText(text, {
            Box: { X: pb.X + BADGE_PAD_X_PX, Y: pb.Y, Width: Math.max(8, pillW - BADGE_PAD_X_PX * 2), Height: BADGE_HEIGHT_PX },
            FontFamily: theme.BodyFont, FontSize: 10, FontWeight: 500, Align: 'center', Color: textColor, MaxLines: 1,
        }).Runs[0];
        if (run) {
            results.push({
                Label: badge.Label, Value: badge.Value, Text: text, Tone: tone, Bounds: pb,
                Fill: fill, Border: border, TextColor: textColor, BorderRadius: BADGE_HEIGHT_PX / 2, TextRun: run,
            });
        }
        cx += pillW + BADGE_GAP_PX;
    }
    return results;
}

function buildGroupScene(
    group: DiagramGroup,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    theme: DiagramResolvedTheme,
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
    const titleColor = EnsureDiagramContrast(theme.TextPrimary, [headerFill], MIN_TEXT_CONTRAST_RATIO);
    const textRuns = [
        ...LayoutDiagramText(group.Label, {
            Box: headerBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: 'left', Color: titleColor, MaxLines: 1,
        }).Runs,
    ];
    if (group.Subtitle) {
        const subColor = EnsureDiagramContrast(theme.TextSecondary, [headerFill], MIN_TEXT_CONTRAST_RATIO);
        textRuns.push(
            ...LayoutDiagramText(group.Subtitle, {
                Box: headerBox, FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 400, Align: 'right', Color: subColor, MaxLines: 1,
            }).Runs,
        );
    }
    return {
        ID: group.ID, Kind: group.Kind, LayerID: group.LayerID!, ZIndex: group.ZIndex ?? 0,
        Bounds: bounds, ClippedBounds: clipped ?? bounds,
        HeaderBounds: { X: bounds.X, Y: bounds.Y, Width: bounds.Width, Height: headerH },
        Clipped: !IsRectInsideBounds(bounds, clipRect), Locked: Boolean(group.Locked) || layerLocked,
        Collapsed: Boolean(group.Collapsed), Label: group.Label, Subtitle: group.Subtitle,
        AccentColor: accent, Paths: paths, TextRuns: textRuns,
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

function buildNodeScene(
    node: DiagramNode,
    rect: DiagramRect,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    flowDir: DiagramLayoutDirection,
    backdropColors: readonly string[],
    theme: DiagramResolvedTheme,
    omittedSides?: DiagramOmittedSideDefaults,
): DiagramSceneNode | null {
    const clipped = ClipRectToBounds(rect, clipRect);
    if (clipToPage && !clipped) return null;
    const status: DiagramNodeStatus = node.Status ?? 'default';
    const rawAccent = node.AccentColor
        ? ResolveConcreteColor(node.AccentColor, theme.Appearance, theme.CssTokens, backdropColors[0] ?? theme.Surface, 'Node.AccentColor')
        : status !== 'default'
          ? theme.Statuses[status].Accent
          : theme.Accent;
    const isUnfilled = node.Kind === 'actor';
    const accent = isUnfilled ? EnsureDiagramContrast(rawAccent, backdropColors, MIN_GRAPHICAL_CONTRAST_RATIO) : rawAccent;
    const fill =
        node.Kind === 'start-end'
            ? MixDiagramColors(accent, theme.Surface, theme.Appearance === 'dark' ? 0.16 : 0.08)
            : node.Kind === 'note' || node.Kind === 'sticky'
              ? theme.Tones.warning.Fill
              : theme.Surface;
    const headerFill = MixDiagramColors(accent, theme.SurfaceCard, theme.Appearance === 'dark' ? 0.22 : 0.12);
    const paths = BuildDiagramShapePaths(node.Kind, rect, fill, theme.BorderStrong, accent, headerFill);
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(node.Kind, rect, Boolean(node.Card));
    for (const b of node.Badges ?? []) {
        if (b.Color) ResolveConcreteColor(b.Color, theme.Appearance, theme.CssTokens, theme.Surface, 'Badge.Color');
    }
    const textBackdrops: readonly string[] = isUnfilled
        ? backdropColors
        : node.Kind === 'table' || (node.Kind === 'card' && Boolean(node.Card))
          ? [headerFill]
          : [fill];
    const hasBadges = Boolean(node.Badges?.length) && !CardSlotBox && TextBox.Height >= 46;
    const badgeH = hasBadges ? Math.min(BADGE_HEIGHT_PX + 4, TextBox.Height * 0.36) : 0;
    const labelArea: DiagramRect = { X: TextBox.X, Y: TextBox.Y, Width: TextBox.Width, Height: Math.max(0, TextBox.Height - badgeH) };
    const hasSub = Boolean(node.Subtitle?.trim()) && labelArea.Height >= 22;
    const titleH = hasSub ? Math.min(labelArea.Height, Math.max(12, labelArea.Height * 0.58)) : labelArea.Height;
    const titleBox: DiagramRect = { X: labelArea.X, Y: labelArea.Y, Width: labelArea.Width, Height: titleH };
    const subTop = titleBox.Y + titleBox.Height + 2;
    const subH = Math.max(0, labelArea.Y + labelArea.Height - subTop);
    const align: 'left' | 'center' = node.Kind === 'note' || node.Kind === 'sticky' ? 'left' : 'center';
    const titleLayout = LayoutDiagramText(node.Label, {
        Box: titleBox, FontFamily: theme.HeadingFont, FontSize: 13, FontWeight: 600, Align: align,
        Color: EnsureDiagramContrast(theme.TextPrimary, textBackdrops, MIN_TEXT_CONTRAST_RATIO),
        VerticalAlign: hasSub && subH > 0 ? 'bottom' : 'middle',
    });
    const subLayout =
        hasSub && subH > 0
            ? LayoutDiagramText(node.Subtitle!, {
                  Box: { X: labelArea.X, Y: subTop, Width: labelArea.Width, Height: subH },
                  FontFamily: theme.BodyFont, FontSize: 11, FontWeight: 400, Align: align,
                  Color: EnsureDiagramContrast(theme.TextSecondary, textBackdrops, MIN_TEXT_CONTRAST_RATIO),
                  VerticalAlign: 'top',
              })
            : { Runs: [], Bounds: titleBox, Truncated: false };
    const badges = hasBadges
        ? layoutNodeBadges(node.Badges, { X: TextBox.X, Y: TextBox.Y + TextBox.Height - badgeH + 2, Width: TextBox.Width, Height: badgeH - 2 }, theme)
        : [];
    const cardSlot = node.Card && CardSlotBox
        ? buildCardSlot(node.ID, 'node', node.Card, CardSlotBox, clipRect, clipToPage, theme)
        : undefined;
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
        Badges: badges, CardSlot: cardSlot, TextTruncated: titleLayout.Truncated || subLayout.Truncated,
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

function sampleRoutePoints(
    route: DiagramRouteResult,
    routing: DiagramEdgeRouting,
    clipRect: DiagramRect,
): readonly DiagramPoint[] {
    if (routing !== 'curved' || route.Points.length < 2) return route.Points;
    const p0 = route.Points[0]!;
    const p3 = route.Points[route.Points.length - 1]!;
    const c1 = route.SecondPoint;
    const c2 = route.PenultimatePoint;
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

function endpointNeighbor(points: readonly DiagramPoint[], fromEnd: boolean, hint: DiagramPoint): DiagramPoint {
    const tip = fromEnd ? points[points.length - 1]! : points[0]!;
    if (Math.hypot(tip.X - hint.X, tip.Y - hint.Y) > 0.01) return hint;
    const step = fromEnd ? -1 : 1;
    for (let i = fromEnd ? points.length - 2 : 1; fromEnd ? i >= 0 : i < points.length; i += step) {
        if (Math.hypot(tip.X - points[i]!.X, tip.Y - points[i]!.Y) > 0.01) return points[i]!;
    }
    return fromEnd ? points[0]! : points[points.length - 1]!;
}

function isMarkerVisible(tip: DiagramPoint, clipRect: DiagramRect, clipToPage: boolean): boolean {
    if (!clipToPage) return true;
    const box: DiagramRect = {
        X: tip.X - MARKER_CLIP_RADIUS_PX, Y: tip.Y - MARKER_CLIP_RADIUS_PX,
        Width: MARKER_CLIP_RADIUS_PX * 2, Height: MARKER_CLIP_RADIUS_PX * 2,
    };
    return ClipRectToBounds(box, clipRect) !== null;
}

function buildEdgeScene(
    edge: DiagramEdge,
    route: DiagramRouteResult,
    defaultRouting: DiagramEdgeRouting,
    clipRect: DiagramRect,
    clipToPage: boolean,
    pageBackground: string,
    theme: DiagramResolvedTheme,
): DiagramSceneEdge | null {
    const edgeRect: DiagramRect = { X: route.Bounds.MinX, Y: route.Bounds.MinY, Width: route.Bounds.Width, Height: route.Bounds.Height };
    const clipped = ClipRectToBounds(edgeRect, clipRect);
    if (clipToPage && !clipped) return null;
    const routing = edge.Routing ?? defaultRouting;
    const color = edge.Color
        ? ResolveConcreteColor(edge.Color, theme.Appearance, theme.CssTokens, pageBackground, 'Edge.Color')
        : EnsureDiagramContrast(theme.EdgeStroke, [pageBackground], MIN_GRAPHICAL_CONTRAST_RATIO);
    const sw = edge.StrokeWidth ?? 2;
    const startTip = route.Points[0]!;
    const endTip = route.Points[route.Points.length - 1]!;
    const startMarker = isMarkerVisible(startTip, clipRect, clipToPage)
        ? BuildDiagramMarkerGeometry(ResolveEffectiveMarkerKind(edge.StartMarker, 'none', edge.SourceCardinality), 'start', startTip, endpointNeighbor(route.Points, false, route.SecondPoint), color, pageBackground, sw)
        : undefined;
    const endMarker = isMarkerVisible(endTip, clipRect, clipToPage)
        ? BuildDiagramMarkerGeometry(ResolveEffectiveMarkerKind(edge.EndMarker, 'arrow', edge.TargetCardinality), 'end', endTip, endpointNeighbor(route.Points, true, route.PenultimatePoint), color, pageBackground, sw)
        : undefined;
    const labelVisible = Boolean(edge.Label?.trim()) && (!clipToPage || ClipRectToBounds(route.LabelRect, clipRect) !== null);
    const labelRuns = labelVisible
        ? LayoutDiagramText(edge.Label!, {
              Box: { X: route.LabelRect.X + 4, Y: route.LabelRect.Y + 2, Width: Math.max(12, route.LabelRect.Width - 8), Height: Math.max(12, route.LabelRect.Height - 4) },
              FontFamily: theme.BodyFont, FontSize: 11.5, FontWeight: 500, Align: 'center',
              Color: EnsureDiagramContrast(theme.TextPrimary, [theme.Surface], MIN_TEXT_CONTRAST_RATIO),
              MaxLines: 1,
          }).Runs
        : [];
    return {
        ID: edge.ID, LayerID: edge.LayerID!, ZIndex: edge.ZIndex ?? 0,
        SourceNodeID: edge.SourceNodeID, TargetNodeID: edge.TargetNodeID,
        SourcePortID: edge.SourcePortID, TargetPortID: edge.TargetPortID,
        Routing: routing, LineStyle: edge.LineStyle ?? 'solid', Color: color, StrokeWidth: sw,
        PathD: route.PathD, Points: route.Points.map((pt) => ({ X: pt.X, Y: pt.Y })),
        ClippedSegments: ClipPolylineToRect(sampleRoutePoints(route, routing, clipRect), clipRect),
        Bounds: { ...route.Bounds }, ClippedBounds: clipped ?? edgeRect,
        Clipped: !IsRectInsideBounds(edgeRect, clipRect), Degraded: route.Degraded,
        StartMarker: startMarker, EndMarker: endMarker, Label: edge.Label,
        LabelBounds: labelVisible ? { ...route.LabelRect } : undefined,
        LabelFill: labelVisible ? theme.Surface : undefined,
        LabelBorder: labelVisible ? theme.BorderStrong : undefined,
        LabelRuns: labelRuns,
    };
}

function buildAnnotationScene(
    ann: DiagramAnnotation,
    clipRect: DiagramRect,
    clipToPage: boolean,
    layerLocked: boolean,
    pageBackground: string,
    theme: DiagramResolvedTheme,
    anchorPoint?: DiagramPoint,
): DiagramSceneAnnotation | null {
    const rect: DiagramRect = { X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height };
    const clipped = ClipRectToBounds(rect, clipRect);
    if (clipToPage && !clipped) return null;
    const tone: DiagramBadgeTone = ann.Tone ?? (ann.Kind === 'sticky' ? 'warning' : 'neutral');
    const pal = theme.Tones[tone];
    const shapeKind: DiagramShapeKind = ann.Kind === 'label' ? 'custom' : ann.Kind;
    const paths = ann.Kind === 'label' ? [] : BuildDiagramShapePaths(shapeKind, rect, pal.Fill, pal.Border, pal.Border, pal.Fill);
    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(shapeKind, rect, Boolean(ann.Card));
    const textBg = ann.Kind === 'label' ? pageBackground : pal.Fill;
    const textColor = EnsureDiagramContrast(ann.Kind === 'label' ? theme.TextPrimary : pal.Text, [textBg], MIN_TEXT_CONTRAST_RATIO);
    const textLayout = LayoutDiagramText(ann.Text, {
        Box: TextBox, FontFamily: theme.BodyFont, FontSize: 12,
        FontWeight: ann.Kind === 'label' ? 600 : 500,
        Align: ann.Kind === 'label' ? 'center' : 'left',
        Color: textColor,
    });
    const cardSlot = ann.Card && CardSlotBox
        ? buildCardSlot(ann.ID, 'annotation', ann.Card, CardSlotBox, clipRect, clipToPage, theme)
        : undefined;
    return {
        ID: ann.ID, Kind: ann.Kind, LayerID: ann.LayerID, ZIndex: ann.ZIndex ?? 0,
        Bounds: rect, ClippedBounds: clipped ?? rect, Clipped: !IsRectInsideBounds(rect, clipRect),
        Locked: Boolean(ann.Locked) || layerLocked, Tone: tone, Text: ann.Text, AnchorPoint: anchorPoint,
        Paths: paths, TextRuns: textLayout.Runs, CardSlot: cardSlot, TextTruncated: textLayout.Truncated,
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
    routes: DiagramIdMap<DiagramRouteResult>,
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
            ExtraBounds: [...routes.Values()].map((r) => r.Bounds),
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
            EstimateLabelSize: EstimateDiagramEdgeLabelSize, Cache: options?.RouteCache, OmittedSideDefaults: options?.OmittedSideDefaults,
        },
    );
    const nodeRects = new DiagramIdMap<DiagramRect>();
    for (const n of slice.Nodes) {
        const m = options?.MeasuredSizes?.Get(n.ID);
        nodeRects.Set(n.ID, { X: n.Position.X, Y: n.Position.Y, Width: m?.Width ?? n.Size.Width, Height: m?.Height ?? n.Size.Height });
    }
    const { ContentBounds, ViewBox, HasExplicitPageSize, ClipToPage } = computePageBoundsAndViewBox(
        slice, nodeRects, routes, activePage, options?.Padding ?? DEFAULT_SCENE_PADDING_PX, options?.ClipToPage,
    );

    const groupMap = new DiagramIdMap<DiagramGroup>();
    const annMap = new DiagramIdMap<DiagramAnnotation>();
    for (const g of slice.Groups) groupMap.Set(g.ID, g);
    for (const a of slice.Annotations) annMap.Set(a.ID, a);

    const groups = slice.Groups
        .map((g) => buildGroupScene(g, ViewBox, ClipToPage, slice.LockedLayers.Has(g.LayerID), theme))
        .filter((g): g is DiagramSceneGroup => g !== null);
    const groupSceneMap = new DiagramIdMap<DiagramSceneGroup>();
    for (const g of groups) groupSceneMap.Set(g.ID, g);
    const edges = slice.Edges
        .map((e) => {
            const r = routes.Get(e.ID);
            return r ? buildEdgeScene(e, r, defaultRouting, ViewBox, ClipToPage, background, theme) : null;
        })
        .filter((e): e is DiagramSceneEdge => e !== null);
    const nodes = slice.Nodes
        .map((n) =>
            buildNodeScene(
                n,
                nodeRects.Get(n.ID)!,
                ViewBox,
                ClipToPage,
                slice.LockedLayers.Has(n.LayerID),
                flowDir,
                resolveGroupBackdropColors(n.GroupID, groupMap, groupSceneMap, background),
                theme,
                options?.OmittedSideDefaults,
            ),
        )
        .filter((n): n is DiagramSceneNode => n !== null);
    const annotations = slice.Annotations
        .map((a) => buildAnnotationScene(a, ViewBox, ClipToPage, slice.LockedLayers.Has(a.LayerID), background, theme, resolveAnchor(a, nodeRects, groupMap, routes, annMap)))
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
