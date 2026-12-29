/**
 * Safe SVG importer built by geometry/text allowlist reconstruction (§3.1–3.2, PR1-S16).
 */
import { DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramCardinality, type DiagramDocument,
    type DiagramEdge, type DiagramEdgeLineStyle, type DiagramEdgeRouting, type DiagramGroup,
    type DiagramMarkerKind, type DiagramNode, type DiagramPoint, type DiagramRect, type DiagramShapeKind,
} from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements, DecodeDiagramUtf8, FailFormat,
    FormatIdAllocator, MeasureUtf8ByteLength, NormalizeImportedDocument, RoundFormatPx, SanitizeExportFileStem,
    SanitizeImportedColor,
    type DiagramAbortSignalLike, type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import { CollectXmlText, GetXmlAttribute, ParseStrictXmlTree, type StrictXmlElement } from './xml-reader.js';

const SVG_NS: ReadonlySet<string> = new Set(['http://www.w3.org/2000/svg']);
const FORBIDDEN_ELEMENTS: ReadonlySet<string> = new Set([
    'script', 'foreignobject', 'animate', 'animatetransform', 'animatemotion', 'animatecolor',
    'set', 'mpath', 'use', 'image', 'iframe', 'object', 'embed', 'audio', 'video', 'a', 'handler', 'feimage', 'style',
]);
const ALLOWED_GEOMETRY: ReadonlySet<string> = new Set(['svg', 'g', 'title', 'desc', 'defs', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line', 'path', 'text', 'tspan', 'marker']);
const ACTIVE_ATTR_RE = /\b(?:javascript|vbscript)\s*:|\bdata\s*:|\bexpression\s*\(|\burl\s*\(|@import\b/i;
const URI_OR_CSS_ATTRS: ReadonlySet<string> = new Set([
    'style', 'fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor',
    'marker', 'marker-start', 'marker-mid', 'marker-end',
    'src', 'action', 'formaction', 'poster', 'background', 'base', 'from', 'to', 'values', 'by',
]);
const ENDPOINT_SNAP_TOLERANCE_PX = 28; // Snap distance (px) matching SVG connector endpoints to nearby shapes
const AMBIGUOUS_ENDPOINT_DELTA_PX = 2; // Boundary distance tie window (px) flagging ambiguous SVG endpoint attachment
const SVG_TRANSFORM_EPSILON = 1e-6; // Floating-point tolerance detecting rotation, skew, or reflection in SVG transforms
const STENCIL_COORD_BOX_SIZE = 100; // Canonical 100x100 local coordinate space for MJ stencil paths
const ACCENT_BAR_MAX_WIDTH_PX = 8; // Maximum width (px) identifying a left accent bar <rect> on process cards
const ROUNDED_CORNER_PERP_TOLERANCE_PX = 0.75; // Max perpendicular offset (px) matching rounded orthogonal Q fillets
const ROUNDED_CORNER_MIN_LEG_PX = 0.5; // Minimum corner leg length (px) matching BuildRoundedOrthogonalPath fillets
const ROUNDED_CORNER_MIN_RADIUS_PX = 0.1; // Minimum fillet arm distance (px) from corner vertex to tangent point

interface SvgMatrix { A: number; B: number; C: number; D: number; E: number; F: number; }
const IDENTITY_MAT: Readonly<SvgMatrix> = Object.freeze({ A: 1, B: 0, C: 0, D: 1, E: 0, F: 0 });
const DOTTED_DASH_THRESHOLD_PX = 3.5; // Dash segment length <= 3.5px maps to 'dotted', larger maps to 'dashed'

const MJ_STENCIL_PATHS: ReadonlyMap<string, DiagramShapeKind> = new Map([
    ['M0 0H100V100H0Z M10 0V100 M90 0V100', 'subprocess'],
    ['M15 0H100L85 100H0Z', 'data'],
    ['M0 0H100V88C65 55 35 120 0 88Z', 'document'],
    ['M50 0A6 10 0 1 1 50 20A6 10 0 1 1 50 0 M50 20V46L35 70 M50 46L65 70 M32 29H68', 'actor'],
    ['M0 0H100L85 100H15Z', 'manual-operation'],
    ['M0 0H100V75L80 100H0Z M80 100V75H100', 'sticky'],
    ['M0 0H100V80H40L20 100V80H0Z', 'callout'],
    ['M0 0H100V70L50 100L0 70Z', 'page-reference'],
    ['M0 0H100V30H0Z M50 30V38 M50 44V52 M50 58V66 M50 72V80 M50 86V94', 'lifeline'],
    ['M0 0H100V100H0Z M0 30H100 M0 65H100 M30 30V100', 'table'],
    ['M0 0H100V100H0Z M0 16H100 M6 8H12 M16 8H22', 'card'],
]);

const MJ_EXP_MARKER_MAP: Readonly<Record<string, { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality }>> = {
    arrow: { Marker: 'arrow' },
    open: { Marker: 'open-arrow' },
    'open-arrow': { Marker: 'open-arrow' },
    diamond: { Marker: 'diamond' },
    'open-diamond': { Marker: 'open-diamond' },
    circle: { Marker: 'circle' },
    triangle: { Marker: 'triangle' },
    'open-triangle': { Marker: 'open-triangle' },
    'crow-foot': { Marker: 'crow-foot' },
    one: { Marker: 'one', Cardinality: 'one' },
    'zero-or-one': { Marker: 'zero-or-one', Cardinality: 'zero-or-one' },
    'one-or-many': { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    'zero-or-many': { Marker: 'zero-or-many', Cardinality: 'zero-or-many' },
};

interface PendingEdge {
    ID: string;
    ZIndex: number;
    Start: DiagramPoint;
    End: DiagramPoint;
    Waypoints: DiagramPoint[];
    Label?: string;
    Color?: string;
    StrokeWidth?: number;
    LineStyle?: DiagramEdgeLineStyle;
    Routing?: DiagramEdgeRouting;
    StartMarker: DiagramMarkerKind;
    EndMarker: DiagramMarkerKind;
    SourceCardinality?: DiagramCardinality;
    TargetCardinality?: DiagramCardinality;
}
interface SvgCtx {
    PageID: string; LayerID: string; Limits: Readonly<DiagramFormatLimits>; Signal?: DiagramAbortSignalLike; ViewBox?: DiagramRect;
    Nodes: DiagramNode[]; Groups: DiagramGroup[]; Edges: DiagramEdge[]; Annotations: DiagramAnnotation[];
    PendingEdges: PendingEdge[]; PendingTexts: Array<{ Text: string; Point: DiagramPoint; ZIndex: number }>;
    Warnings: DiagramFormatDiagnostic[]; Losses: DiagramFormatDiagnostic[]; IdAlloc: FormatIdAllocator; Counter: { Count: number };
    FallbackLabelNodeIds: DiagramIdSet;
    NextZIndex: number;
}

export function ImportSvgDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    AssertFormatNotAborted(options.Signal, 'svg');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const svgText = typeof input === 'string'
        ? checkSvgBytes(input, limits.SvgMaxInputBytes, options.FileName)
        : DecodeDiagramUtf8(input, limits.SvgMaxInputBytes, options.FileName);
    const root = ParseStrictXmlTree(svgText, { FileName: options.FileName, Limits: limits, AllowedNamespaces: SVG_NS, AllowUnqualified: true, ForeignNamespacePolicy: 'reject', Signal: options.Signal });
    if (root.LocalName !== 'svg') FailFormat('SVG_INVALID_ROOT', `Expected <svg> root element, got <${root.LocalName}>.`, 'svg', root.Location);

    auditSvgSubtreeSecurity(root, options.Signal);
    const pageId = 'page-1', layerId = 'layer-1';
    const idAlloc = new FormatIdAllocator();
    idAlloc.Reserve(pageId);
    idAlloc.Reserve(layerId);
    const ctx: SvgCtx = {
        PageID: pageId, LayerID: layerId, Limits: limits, Signal: options.Signal, ViewBox: parseSvgViewBox(GetXmlAttribute(root, 'viewBox')),
        Nodes: [], Groups: [], Edges: [], Annotations: [], PendingEdges: [], PendingTexts: [],
        Warnings: [], Losses: [], IdAlloc: idAlloc, Counter: { Count: 0 }, FallbackLabelNodeIds: new DiagramIdSet(), NextZIndex: 0,
    };
    const titleEl = root.Children.find((c) => c.LocalName === 'title');
    const title = (titleEl ? CollectXmlText(titleEl).trim() : '') || GetXmlAttribute(root, 'aria-label')?.trim() || SanitizeExportFileStem(options.FileName, 'Imported SVG Diagram');
    if (isSvgDisplayNone(root)) {
        ctx.Warnings.push({ Code: 'SVG_HIDDEN_ELEMENT_SKIPPED', Message: 'Hidden root <svg> (display:none) was skipped during import.', PageID: pageId, Location: root.Location });
    } else {
        const rootMat = composeMat(IDENTITY_MAT, parseSvgTransform(GetXmlAttribute(root, 'transform')));
        for (const child of root.Children) reconstructElement(child, rootMat, ctx, true);
        attachPendingTexts(ctx);
        emitUnresolvedSvgFallbackLabelWarnings(ctx);
        resolvePendingEdges(ctx);
    }

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `svg-${SanitizeExportFileStem(title, 'diagram', false)}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }],
        Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: ctx.Nodes, Edges: ctx.Edges, Groups: ctx.Groups, ...(ctx.Annotations.length ? { Annotations: ctx.Annotations } : {}),
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'svg', options.FileName), Format: 'svg', Warnings: ctx.Warnings, Losses: ctx.Losses };
}

function checkSvgBytes(raw: string, maxBytes: number, file?: string): string {
    const bytes = MeasureUtf8ByteLength(raw);
    if (bytes > maxBytes) FailFormat('SVG_BYTE_LIMIT_EXCEEDED', `SVG input (${bytes} bytes) exceeds limit (${maxBytes} bytes).`, 'svg', { File: file });
    return raw;
}

function auditSvgSubtreeSecurity(root: StrictXmlElement, signal?: DiagramAbortSignalLike): void {
    const stack: StrictXmlElement[] = [root];
    while (stack.length > 0) {
        AssertFormatNotAborted(signal, 'svg');
        const el = stack.pop()!;
        if (FORBIDDEN_ELEMENTS.has(el.LocalName.toLowerCase())) {
            FailFormat('SVG_ACTIVE_CONTENT_FORBIDDEN', `Forbidden active or external SVG element <${el.LocalName}> rejected.`, 'svg', el.Location);
        }
        for (const attr of el.Attributes) {
            const nameLower = attr.LocalName.toLowerCase();
            if (nameLower.startsWith('on')) FailFormat('SVG_EVENT_HANDLER_FORBIDDEN', `Event handler attribute '${attr.LocalName}' is forbidden in SVG.`, 'svg', el.Location);
            if (nameLower === 'href') FailFormat('SVG_EXTERNAL_REF_FORBIDDEN', `Attribute '${attr.LocalName}' is forbidden in SVG.`, 'svg', el.Location);
            if (!URI_OR_CSS_ATTRS.has(nameLower)) continue;
            const allowMarkerUrl = (nameLower === 'marker-start' || nameLower === 'marker-mid' || nameLower === 'marker-end') && /^url\(#[\w-]+\)$/.test(attr.Value.trim());
            if (!allowMarkerUrl && ACTIVE_ATTR_RE.test(attr.Value)) FailFormat('SVG_ACTIVE_CONTENT_FORBIDDEN', `Forbidden active or external URI value in attribute '${attr.LocalName}'.`, 'svg', el.Location);
        }
        for (const child of el.Children) stack.push(child);
    }
}

function isSvgDisplayNone(el: StrictXmlElement): boolean {
    const val = getSvgPresentationProp(el, 'display')?.trim().toLowerCase().replace(/\s*!important\s*$/, '');
    return val === 'none';
}

function computeNestedSvgMatrix(el: StrictXmlElement, parentMat: Readonly<SvgMatrix>): SvgMatrix {
    const x = parseNum(GetXmlAttribute(el, 'x'), 0);
    const y = parseNum(GetXmlAttribute(el, 'y'), 0);
    let mat = composeMat(parentMat, { A: 1, B: 0, C: 0, D: 1, E: x, F: y });
    const vb = parseSvgViewBox(GetXmlAttribute(el, 'viewBox'));
    if (!vb) return mat;
    const rawW = parseNum(GetXmlAttribute(el, 'width'), vb.Width);
    const rawH = parseNum(GetXmlAttribute(el, 'height'), vb.Height);
    const w = rawW > 0 ? rawW : vb.Width;
    const h = rawH > 0 ? rawH : vb.Height;
    const par = (GetXmlAttribute(el, 'preserveAspectRatio') ?? '').trim().toLowerCase();
    let sx: number, sy: number, tx: number, ty: number;
    if (par === 'none') {
        sx = w / vb.Width;
        sy = h / vb.Height;
        tx = 0;
        ty = 0;
    } else {
        const s = Math.min(w / vb.Width, h / vb.Height);
        sx = s;
        sy = s;
        tx = (w - vb.Width * s) / 2;
        ty = (h - vb.Height * s) / 2;
    }
    mat = composeMat(mat, { A: sx, B: 0, C: 0, D: sy, E: tx - vb.X * sx, F: ty - vb.Y * sy });
    return mat;
}

function reconstructElement(el: StrictXmlElement, parentMat: Readonly<SvgMatrix>, ctx: SvgCtx, isRootChild = false): void {
    AssertFormatNotAborted(ctx.Signal, 'svg');
    const tag = el.LocalName.toLowerCase();
    if (tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'marker') return;
    if (isSvgDisplayNone(el)) {
        ctx.Warnings.push({
            Code: 'SVG_HIDDEN_ELEMENT_SKIPPED',
            Message: `Hidden SVG element <${el.LocalName}> (display:none) was skipped during import.`,
            PageID: ctx.PageID,
            Location: el.Location,
        });
        return;
    }
    if (!ALLOWED_GEOMETRY.has(tag)) {
        ctx.Warnings.push({ Code: 'SVG_UNSUPPORTED_ELEMENT_SKIPPED', Message: `Unsupported SVG element <${el.LocalName}> was skipped during reconstruction.`, Location: el.Location });
        return;
    }
    const mat = composeMat(parentMat, parseSvgTransform(GetXmlAttribute(el, 'transform')));
    if (tag === 'svg') {
        const nestedMat = computeNestedSvgMatrix(el, mat);
        for (const child of el.Children) reconstructElement(child, nestedMat, ctx, false);
        return;
    }
    if (tag === 'g') {
        const nodeId = GetXmlAttribute(el, 'data-node-id')?.trim(), groupId = GetXmlAttribute(el, 'data-group-id')?.trim();
        const edgeId = GetXmlAttribute(el, 'data-edge-id')?.trim(), annId = GetXmlAttribute(el, 'data-annotation-id')?.trim();
        if (nodeId) { reconstructNodeGroup(el, AssertSafeFormatIdentifier(nodeId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER'), mat, ctx); return; }
        if (groupId) { reconstructGroup(el, AssertSafeFormatIdentifier(groupId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER'), mat, ctx); return; }
        if (edgeId) { reconstructEdgeGroup(el, AssertSafeFormatIdentifier(edgeId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER'), mat, ctx); return; }
        if (annId) { reconstructAnnotation(el, AssertSafeFormatIdentifier(annId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER'), mat, ctx); return; }
        for (const child of el.Children) reconstructElement(child, mat, ctx, false);
        return;
    }
    if (tag === 'text') {
        const label = CollectXmlText(el).trim();
        if (label) {
            BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
            ctx.PendingTexts.push({ Text: label, Point: applyMat(mat, parseNum(GetXmlAttribute(el, 'x'), 0), parseNum(GetXmlAttribute(el, 'y'), 0)), ZIndex: ctx.NextZIndex++ });
        }
        return;
    }
    if (tag === 'line' || tag === 'polyline') {
        const pts = extractLinePoints(el, mat);
        if (pts.length >= 2) {
            BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
            const rawAttrId = GetXmlAttribute(el, 'id')?.trim();
            if (rawAttrId) AssertSafeFormatIdentifier(rawAttrId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER');
            const id = ctx.IdAlloc.Allocate(rawAttrId ?? 'svg-edge', 'svg-edge');
            const visual = extractSvgEdgeVisualProps(el, id, ctx);
            ctx.PendingEdges.push({
                ID: id, ZIndex: ctx.NextZIndex++, Start: pts[0]!, End: pts[pts.length - 1]!, Waypoints: pts.slice(1, -1),
                Routing: pts.length === 2 ? 'straight' : 'orthogonal', ...visual,
            });
        }
        return;
    }
    if (tag === 'path') {
        const d = GetXmlAttribute(el, 'd') ?? '';
        const parsed = parseSvgPathBounds(d, mat, ctx.Limits.MaxPathCommands);
        if (!parsed) return;
        const fillVal = (getSvgPresentationProp(el, 'fill') ?? '').trim().toLowerCase();
        const isOpenUnfilled = !parsed.Closed && (fillVal === 'none' || fillVal === 'transparent') && parsed.AnchorPoints.length >= 2;
        if (isOpenUnfilled && !classifyMjStencilPath(d)) {
            BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
            const rawAttrId = GetXmlAttribute(el, 'id')?.trim();
            if (rawAttrId) AssertSafeFormatIdentifier(rawAttrId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER');
            const id = ctx.IdAlloc.Allocate(rawAttrId ?? 'svg-edge', 'svg-edge');
            const visual = extractSvgEdgeVisualProps(el, id, ctx);
            const extracted = extractPathWaypoints(parsed);
            if (extracted.DiscardedCurveBends) {
                ctx.Warnings.push({
                    Code: 'SVG_CURVE_BENDS_DISCARDED',
                    Message: `SVG connector '${id}' contains curved path segments whose intermediate bends were discarded during import.`,
                    PageID: ctx.PageID,
                    ElementID: id,
                    Location: el.Location,
                });
            }
            ctx.PendingEdges.push({
                ID: id, ZIndex: ctx.NextZIndex++, Start: parsed.Start, End: parsed.End, Waypoints: extracted.Waypoints,
                Routing: classifyPathRouting(parsed), ...visual,
            });
            return;
        }
    }
    if (isRootChild && tag === 'rect' && !GetXmlAttribute(el, 'stroke') && !GetXmlAttribute(el, 'id') && ctx.ViewBox) {
        const x = parseNum(GetXmlAttribute(el, 'x'), 0), y = parseNum(GetXmlAttribute(el, 'y'), 0), w = parseNum(GetXmlAttribute(el, 'width'), 0), h = parseNum(GetXmlAttribute(el, 'height'), 0);
        if (Math.abs(x - ctx.ViewBox.X) <= 1 && Math.abs(y - ctx.ViewBox.Y) <= 1 && Math.abs(w - ctx.ViewBox.Width) <= 1 && Math.abs(h - ctx.ViewBox.Height) <= 1) return;
    }
    const geom = extractPrimitiveBounds(el, mat, ctx.Limits.MaxPathCommands);
    if (!geom) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const rawAttrId = GetXmlAttribute(el, 'id')?.trim();
    if (rawAttrId) AssertSafeFormatIdentifier(rawAttrId, 'svg', el.Location, 'SVG_FORBIDDEN_IDENTIFIER');
    const id = ctx.IdAlloc.Allocate(rawAttrId ?? `svg-node-${ctx.Nodes.length + 1}`, 'svg-node');
    const finalKind = normalizeImportedSvgNodeKind(geom.Kind, geom.Approximated, id, ctx);
    if (hasSvgNonAxisTransform(mat)) {
        ctx.Warnings.push({
            Code: 'SVG_SHAPE_TRANSFORM_APPROXIMATED',
            Message: `Rotation, skew, or flip transform on SVG shape '${id}' was flattened to axis-aligned bounds.`,
            PageID: ctx.PageID,
            ElementID: id,
            Location: el.Location,
        });
    }
    const accent = SanitizeImportedColor(getSvgPresentationProp(el, 'stroke')) ?? SanitizeImportedColor(getSvgPresentationProp(el, 'fill'));
    const ariaLabel = GetXmlAttribute(el, 'aria-label');
    const label = ariaLabel !== undefined ? ariaLabel.trim() : id;
    if (ariaLabel === undefined) ctx.FallbackLabelNodeIds.Add(id);
    ctx.Nodes.push({
        ID: id, PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: ctx.NextZIndex++, Kind: finalKind, Label: label,
        Position: { X: geom.Rect.X, Y: geom.Rect.Y }, Size: { Width: geom.Rect.Width, Height: geom.Rect.Height }, Ports: [], ...(accent ? { AccentColor: accent } : {}),
    });
}

function reconstructNodeGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    const labels: string[] = [];
    let hasTextEl = false;
    const primitives: Array<{ Tag: string; El: StrictXmlElement; Geom: PrimitiveBoundsResult; Mat: SvgMatrix; ParsedPath?: ParsedSvgPath }> = [];
    for (const child of el.Children) {
        if (isSvgDisplayNone(child)) {
            ctx.Warnings.push({ Code: 'SVG_HIDDEN_ELEMENT_SKIPPED', Message: `Hidden SVG child <${child.LocalName}> (display:none) was skipped during import.`, PageID: ctx.PageID, Location: child.Location });
            continue;
        }
        const tag = child.LocalName.toLowerCase();
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (tag === 'text') {
            hasTextEl = true;
            labels.push(CollectXmlText(child).trim());
            continue;
        }
        const parsedPath = tag === 'path' ? parseSvgPathBounds(GetXmlAttribute(child, 'd') ?? '', cm, ctx.Limits.MaxPathCommands) ?? undefined : undefined;
        const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands, parsedPath);
        if (geom) primitives.push({ Tag: tag, El: child, Geom: geom, Mat: cm, ParsedPath: parsedPath });
    }
    if (primitives.length === 0) return;

    let bounds: DiagramRect | null = null;
    let kind: DiagramShapeKind = 'process';
    let approximated = false;
    let accent: string | undefined;
    let nonAxisTransform = hasSvgNonAxisTransform(mat);

    const arcPath = primitives.find((p) => p.Tag === 'path' && p.ParsedPath?.HasArc && !classifyMjStencilPath(GetXmlAttribute(p.El, 'd') ?? ''));
    const ellipsePrim = primitives.find((p) => p.Tag === 'ellipse');
    const closedFivePtPath = primitives.find((p) => p.Tag === 'path' && p.ParsedPath?.Closed && p.ParsedPath.AnchorPoints.length >= 5 && !classifyMjStencilPath(GetXmlAttribute(p.El, 'd') ?? ''));
    const openCornerPath = primitives.find((p) => p.Tag === 'path' && p.ParsedPath && !p.ParsedPath.Closed && p.ParsedPath.AnchorPoints.length === 3 && (getSvgPresentationProp(p.El, 'fill') ?? '').trim().toLowerCase() === 'none');
    const stencilPrim = primitives.find((p) => p.Tag === 'path' && Boolean(classifyMjStencilPath(GetXmlAttribute(p.El, 'd') ?? '')));

    if (stencilPrim) {
        bounds = stencilBoundsFromMatrix(stencilPrim.Mat);
        kind = stencilPrim.Geom.Kind;
        approximated = false;
        accent = SanitizeImportedColor(getSvgPresentationProp(stencilPrim.El, 'stroke'));
        nonAxisTransform ||= hasSvgNonAxisTransform(stencilPrim.Mat);
    } else if (arcPath && ellipsePrim) {
        const bottomArcRy = ellipsePrim.Geom.Rect.Height / 2;
        const expandedArcRect: DiagramRect = {
            X: arcPath.Geom.Rect.X,
            Y: arcPath.Geom.Rect.Y,
            Width: arcPath.Geom.Rect.Width,
            Height: RoundFormatPx(arcPath.Geom.Rect.Height + bottomArcRy),
        };
        bounds = unionRects(expandedArcRect, ellipsePrim.Geom.Rect);
        kind = 'database';
        approximated = false;
        accent = SanitizeImportedColor(getSvgPresentationProp(arcPath.El, 'stroke')) ?? SanitizeImportedColor(getSvgPresentationProp(ellipsePrim.El, 'stroke'));
        nonAxisTransform ||= hasSvgNonAxisTransform(arcPath.Mat) || hasSvgNonAxisTransform(ellipsePrim.Mat);
    } else if (closedFivePtPath && openCornerPath) {
        bounds = closedFivePtPath.Geom.Rect;
        kind = 'note';
        approximated = false;
        accent = SanitizeImportedColor(getSvgPresentationProp(closedFivePtPath.El, 'stroke'));
        nonAxisTransform ||= hasSvgNonAxisTransform(closedFivePtPath.Mat);
    } else {
        const accentPair = findProcessAccentBarPair(primitives);
        if (accentPair) {
            bounds = accentPair.Main.Geom.Rect;
            kind = 'process';
            approximated = false;
            accent = accentPair.AccentColor ?? SanitizeImportedColor(getSvgPresentationProp(accentPair.Main.El, 'stroke'));
            nonAxisTransform ||= hasSvgNonAxisTransform(accentPair.Main.Mat) || hasSvgNonAxisTransform(accentPair.Bar.Mat);
        } else {
            for (const p of primitives) {
                if (!bounds || p.Geom.Rect.Width * p.Geom.Rect.Height > bounds.Width * bounds.Height) {
                    bounds = p.Geom.Rect;
                    kind = p.Geom.Kind;
                    approximated = p.Geom.Approximated;
                    accent = SanitizeImportedColor(getSvgPresentationProp(p.El, 'stroke')) ?? accent;
                    nonAxisTransform ||= hasSvgNonAxisTransform(p.Mat);
                }
            }
        }
    }
    if (!bounds) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const id = ctx.IdAlloc.Allocate(rawId, 'svg-node');
    const finalKind = normalizeImportedSvgNodeKind(kind, approximated, id, ctx);
    if (nonAxisTransform) {
        ctx.Warnings.push({
            Code: 'SVG_SHAPE_TRANSFORM_APPROXIMATED',
            Message: `Rotation, skew, or flip transform on SVG shape '${id}' was flattened to axis-aligned bounds.`,
            PageID: ctx.PageID,
            ElementID: id,
            Location: el.Location,
        });
    }
    let nodeLabel: string;
    if (hasTextEl) {
        nodeLabel = labels[0] ?? '';
    } else {
        nodeLabel = rawId;
        ctx.Warnings.push({
            Code: 'SVG_MISSING_SHAPE_LABEL',
            Message: `SVG node group '${id}' had no <text> element; fell back to '${rawId}'.`,
            PageID: ctx.PageID,
            ElementID: id,
            Location: el.Location,
        });
    }
    ctx.Nodes.push({
        ID: id, PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: ctx.NextZIndex++, Kind: finalKind, Label: nodeLabel,
        ...(labels[1] ? { Subtitle: labels[1] } : {}), Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height },
        Ports: [], ...(accent ? { AccentColor: accent } : {}),
    });
}

function reconstructGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let bounds: DiagramRect | null = null, label = rawId, hasTextEl = false;
    let groupKind: 'group' | 'swimlane' = 'group';
    for (const child of el.Children) {
        if (isSvgDisplayNone(child)) {
            ctx.Warnings.push({ Code: 'SVG_HIDDEN_ELEMENT_SKIPPED', Message: `Hidden SVG child <${child.LocalName}> (display:none) was skipped during import.`, PageID: ctx.PageID, Location: child.Location });
            continue;
        }
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (child.LocalName.toLowerCase() === 'text') {
            hasTextEl = true;
            label = CollectXmlText(child).trim();
            continue;
        }
        const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands);
        if (geom && (!bounds || geom.Rect.Width * geom.Rect.Height > bounds.Width * bounds.Height)) {
            bounds = geom.Rect;
            if (child.LocalName.toLowerCase() === 'rect' && !getSvgPresentationProp(child, 'stroke-dasharray') && getSvgPresentationProp(child, 'stroke')) {
                groupKind = 'swimlane';
            }
        }
    }
    if (!bounds) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const gid = ctx.IdAlloc.Allocate(rawId, 'svg-group');
    if (!hasTextEl) {
        ctx.Warnings.push({
            Code: 'SVG_MISSING_SHAPE_LABEL',
            Message: `SVG group '${gid}' had no <text> element; fell back to '${rawId}'.`,
            PageID: ctx.PageID,
            ElementID: gid,
            Location: el.Location,
        });
    }
    ctx.Groups.push({ ID: gid, PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: ctx.NextZIndex++, Kind: groupKind, Label: label, Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height } });
}

function reconstructEdgeGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let start: DiagramPoint | undefined, end: DiagramPoint | undefined, label: string | undefined;
    let waypoints: DiagramPoint[] = [];
    let discardedCurveBends = false;
    let routing: DiagramEdgeRouting | undefined;
    let visualEl: StrictXmlElement | undefined;
    for (const child of el.Children) {
        const tag = child.LocalName.toLowerCase(), cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (tag === 'text') { const t = CollectXmlText(child).trim(); if (t) label = t; }
        else if (tag === 'path') {
            const p = parseSvgPathBounds(GetXmlAttribute(child, 'd') ?? '', cm, ctx.Limits.MaxPathCommands);
            if (p) {
                const extracted = extractPathWaypoints(p);
                start = p.Start; end = p.End; waypoints = extracted.Waypoints;
                discardedCurveBends = extracted.DiscardedCurveBends;
                routing = classifyPathRouting(p); visualEl = child;
            }
        } else if (tag === 'line' || tag === 'polyline') {
            const pts = extractLinePoints(child, cm);
            if (pts.length >= 2) {
                start = pts[0]; end = pts[pts.length - 1]; waypoints = pts.slice(1, -1);
                discardedCurveBends = false;
                routing = pts.length === 2 ? 'straight' : 'orthogonal'; visualEl = child;
            }
        }
    }
    if (start && end && visualEl) {
        BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
        const edgeId = ctx.IdAlloc.Allocate(rawId, 'svg-edge');
        if (discardedCurveBends) {
            ctx.Warnings.push({
                Code: 'SVG_CURVE_BENDS_DISCARDED',
                Message: `SVG connector '${edgeId}' contains curved path segments whose intermediate bends were discarded during import.`,
                PageID: ctx.PageID,
                ElementID: edgeId,
                Location: visualEl.Location,
            });
        }
        const visual = extractSvgEdgeVisualProps(visualEl, edgeId, ctx);
        ctx.PendingEdges.push({ ID: edgeId, ZIndex: ctx.NextZIndex++, Start: start, End: end, Waypoints: waypoints, Label: label, Routing: routing, ...visual });
    }
}

function reconstructAnnotation(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let bounds: DiagramRect | null = null, text = '', textPt: DiagramPoint | null = null;
    let kind: DiagramAnnotation['Kind'] = 'label';
    for (const child of el.Children) {
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (child.LocalName.toLowerCase() === 'text') {
            const t = CollectXmlText(child).trim();
            if (t) {
                text = text ? `${text}\n${t}` : t;
                if (!textPt) textPt = applyMat(cm, parseNum(GetXmlAttribute(child, 'x'), 0), parseNum(GetXmlAttribute(child, 'y'), 0));
            }
        } else {
            const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands);
            if (geom && (!bounds || geom.Rect.Width * geom.Rect.Height > bounds.Width * bounds.Height)) {
                bounds = geom.Rect;
                kind = geom.Kind === 'callout' ? 'callout' : 'sticky';
            }
        }
    }
    if (!text) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const rect = bounds ?? { X: textPt ? textPt.X : 0, Y: textPt ? textPt.Y : 0, Width: Math.max(60, text.length * 8), Height: 24 };
    ctx.Annotations.push({ ID: ctx.IdAlloc.Allocate(rawId, 'svg-ann'), PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: ctx.NextZIndex++, Kind: kind, Text: text, Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height } });
}

function nodeEnclosesNode(outer: DiagramNode, inner: DiagramNode): boolean {
    return (
        outer.Position.X <= inner.Position.X &&
        outer.Position.Y <= inner.Position.Y &&
        outer.Position.X + outer.Size.Width >= inner.Position.X + inner.Size.Width &&
        outer.Position.Y + outer.Size.Height >= inner.Position.Y + inner.Size.Height
    );
}

function attachPendingTexts(ctx: SvgCtx): void {
    for (const item of ctx.PendingTexts) {
        AssertFormatNotAborted(ctx.Signal, 'svg');
        const enclosing = ctx.Nodes.filter(
            (n) => item.Point.X >= n.Position.X && item.Point.X <= n.Position.X + n.Size.Width && item.Point.Y >= n.Position.Y && item.Point.Y <= n.Position.Y + n.Size.Height,
        );
        if (enclosing.length > 0) {
            enclosing.sort((a, b) => a.Size.Width * a.Size.Height - b.Size.Width * b.Size.Height || (b.ZIndex ?? 0) - (a.ZIndex ?? 0));
            const best = enclosing[0]!;
            if (enclosing.length > 1) {
                const second = enclosing[1]!;
                const equalArea = Math.abs(best.Size.Width * best.Size.Height - second.Size.Width * second.Size.Height) <= 1;
                if (equalArea || !nodeEnclosesNode(second, best)) {
                    ctx.Warnings.push({
                        Code: 'SVG_AMBIGUOUS_TEXT_BINDING',
                        Message: `SVG text '${item.Text}' overlapped multiple shapes (${best.ID}, ${second.ID}) and was bound to '${best.ID}'.`,
                        PageID: ctx.PageID,
                        ElementID: best.ID,
                    });
                }
            }
            if (ctx.FallbackLabelNodeIds.Has(best.ID) || DiagramIdsEqual(best.Label, best.ID)) {
                best.Label = item.Text;
                ctx.FallbackLabelNodeIds.Delete(best.ID);
                continue;
            }
        }
        ctx.Annotations.push({ ID: ctx.IdAlloc.Allocate(`svg-label-${ctx.Annotations.length + 1}`, 'svg-label'), PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: item.ZIndex, Kind: 'label', Text: item.Text, Position: { X: RoundFormatPx(item.Point.X), Y: RoundFormatPx(item.Point.Y) }, Size: { Width: Math.max(60, item.Text.length * 8), Height: 24 } });
    }
}

function emitUnresolvedSvgFallbackLabelWarnings(ctx: SvgCtx): void {
    for (const node of ctx.Nodes) {
        if (ctx.FallbackLabelNodeIds.Has(node.ID)) {
            ctx.Warnings.push({
                Code: 'SVG_MISSING_SHAPE_LABEL',
                Message: `SVG shape '${node.ID}' had no label text; fell back to '${node.ID}'.`,
                PageID: ctx.PageID,
                ElementID: node.ID,
            });
        }
    }
}

function resolvePendingEdges(ctx: SvgCtx): void {
    for (const p of ctx.PendingEdges) {
        AssertFormatNotAborted(ctx.Signal, 'svg');
        const srcMatch = findNearestNode(ctx.Nodes, p.Start), tgtMatch = findNearestNode(ctx.Nodes, p.End);
        const src = srcMatch.Node, tgt = tgtMatch.Node;
        if (!src || !tgt) {
            ctx.Losses.push({ Code: 'SVG_UNATTACHED_CONNECTOR', Message: `SVG connector '${p.ID}' did not match two shape endpoints and was omitted.`, PageID: ctx.PageID, ElementID: p.ID });
            continue;
        }
        if (srcMatch.Ambiguous) {
            ctx.Warnings.push({
                Code: 'SVG_AMBIGUOUS_ENDPOINT_BINDING',
                Message: `SVG connector '${p.ID}' start endpoint matched multiple nearby shapes (${srcMatch.RunnerUpID ? `${src.ID}, ${srcMatch.RunnerUpID}` : src.ID}) and bound to '${src.ID}'.`,
                PageID: ctx.PageID,
                ElementID: p.ID,
            });
        }
        if (tgtMatch.Ambiguous) {
            ctx.Warnings.push({
                Code: 'SVG_AMBIGUOUS_ENDPOINT_BINDING',
                Message: `SVG connector '${p.ID}' end endpoint matched multiple nearby shapes (${tgtMatch.RunnerUpID ? `${tgt.ID}, ${tgtMatch.RunnerUpID}` : tgt.ID}) and bound to '${tgt.ID}'.`,
                PageID: ctx.PageID,
                ElementID: p.ID,
            });
        }
        ctx.Edges.push({
            ID: p.ID, PageID: ctx.PageID, LayerID: ctx.LayerID, ZIndex: p.ZIndex, SourceNodeID: src.ID, TargetNodeID: tgt.ID,
            ...(p.Label ? { Label: p.Label } : {}),
            ...(p.Routing ? { Routing: p.Routing } : {}),
            ...(p.LineStyle ? { LineStyle: p.LineStyle } : {}),
            ...(p.Color ? { Color: p.Color } : {}),
            ...(p.StrokeWidth ? { StrokeWidth: p.StrokeWidth } : {}),
            StartMarker: p.StartMarker,
            EndMarker: p.EndMarker,
            ...(p.SourceCardinality ? { SourceCardinality: p.SourceCardinality } : {}),
            ...(p.TargetCardinality ? { TargetCardinality: p.TargetCardinality } : {}),
            ...(p.Waypoints.length > 0 ? { Waypoints: p.Waypoints } : {}),
        });
    }
}

function normalizeImportedSvgNodeKind(kind: DiagramShapeKind, approximated: boolean, elementId: string, ctx: SvgCtx): DiagramShapeKind {
    if (kind === 'page-reference') {
        ctx.Losses.push({ Code: 'SVG_UNLINKED_PAGE_REFERENCE', Message: `Off-page shape '${elementId}' had no cross-page target in single-page SVG and was imported as 'process'.`, PageID: ctx.PageID, ElementID: elementId });
        return 'process';
    }
    if (kind === 'card') {
        ctx.Losses.push({ Code: 'SVG_CARD_SEMANTICS_LOST', Message: `Static card artwork on '${elementId}' cannot restore live card metadata and was imported as 'process'.`, PageID: ctx.PageID, ElementID: elementId });
        return 'process';
    }
    if (approximated) {
        ctx.Losses.push({ Code: 'SVG_SHAPE_APPROXIMATED', Message: `Arbitrary SVG vector shape '${elementId}' could not be matched to a built-in stencil and was approximated as '${kind}'.`, PageID: ctx.PageID, ElementID: elementId });
    }
    return kind;
}

function classifyMjStencilPath(d: string): DiagramShapeKind | undefined {
    const normalized = d.trim().replace(/\s+/g, ' ');
    return MJ_STENCIL_PATHS.get(normalized);
}

function getSvgPresentationProp(el: StrictXmlElement, propName: string): string | undefined {
    const direct = GetXmlAttribute(el, propName);
    if (direct !== undefined) return direct;
    const style = GetXmlAttribute(el, 'style');
    if (!style) return undefined;
    const target = propName.toLowerCase();
    for (const decl of style.split(';')) {
        const colon = decl.indexOf(':');
        if (colon <= 0) continue;
        if (decl.slice(0, colon).trim().toLowerCase() === target) {
            return decl.slice(colon + 1).trim();
        }
    }
    return undefined;
}

function extractSvgEdgeVisualProps(
    el: StrictXmlElement,
    edgeId: string,
    ctx: SvgCtx,
): Pick<PendingEdge, 'Color' | 'StrokeWidth' | 'LineStyle' | 'StartMarker' | 'EndMarker' | 'SourceCardinality' | 'TargetCardinality'> {
    const color = SanitizeImportedColor(getSvgPresentationProp(el, 'stroke'));
    const rawWidth = parseNum(getSvgPresentationProp(el, 'stroke-width'), NaN);
    const strokeWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? RoundFormatPx(rawWidth) : undefined;
    const lineStyle = parseSvgLineStyle(getSvgPresentationProp(el, 'stroke-dasharray'));
    const start = parseSvgMarkerRef(getSvgPresentationProp(el, 'marker-start'), edgeId, 'start', ctx);
    const end = parseSvgMarkerRef(getSvgPresentationProp(el, 'marker-end'), edgeId, 'end', ctx);
    return {
        ...(color ? { Color: color } : {}),
        ...(strokeWidth ? { StrokeWidth: strokeWidth } : {}),
        ...(lineStyle ? { LineStyle: lineStyle } : {}),
        StartMarker: start.Marker,
        EndMarker: end.Marker,
        ...(start.Cardinality ? { SourceCardinality: start.Cardinality } : {}),
        ...(end.Cardinality ? { TargetCardinality: end.Cardinality } : {}),
    };
}

function parseSvgLineStyle(raw: string | undefined): DiagramEdgeLineStyle | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || trimmed === 'none') return 'solid';
    const nums = trimmed.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (nums.length === 0) return 'solid';
    return nums[0]! <= DOTTED_DASH_THRESHOLD_PX ? 'dotted' : 'dashed';
}

function parseSvgMarkerRef(
    raw: string | undefined,
    edgeId: string,
    which: 'start' | 'end',
    ctx: SvgCtx,
): { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality } {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed || trimmed.toLowerCase() === 'none') return { Marker: 'none' };
    const m = /^url\(#([\w-]+)\)$/i.exec(trimmed);
    const markerId = (m ? m[1]! : trimmed).toLowerCase();
    const mjKey = markerId.startsWith('mj-exp-') ? markerId.slice('mj-exp-'.length) : markerId;
    if (Object.hasOwn(MJ_EXP_MARKER_MAP, mjKey)) return MJ_EXP_MARKER_MAP[mjKey]!;
    if (markerId.includes('zero-or-many')) return { Marker: 'zero-or-many', Cardinality: 'zero-or-many' };
    if (markerId.includes('one-or-many')) return { Marker: 'one-or-many', Cardinality: 'one-or-many' };
    if (markerId.includes('zero-or-one')) return { Marker: 'zero-or-one', Cardinality: 'zero-or-one' };
    if (markerId.includes('open-diamond')) return { Marker: 'open-diamond' };
    if (markerId.includes('open-triangle')) return { Marker: 'open-triangle' };
    if (markerId.includes('open-arrow') || markerId.includes('open')) return { Marker: 'open-arrow' };
    if (markerId.includes('diamond')) return { Marker: 'diamond' };
    if (markerId.includes('triangle')) return { Marker: 'triangle' };
    if (markerId.includes('crow')) return { Marker: 'crow-foot' };
    if (markerId.includes('circle') || markerId.includes('dot')) return { Marker: 'circle' };
    if (markerId.includes('arrow')) return { Marker: 'arrow' };
    ctx.Losses.push({
        Code: 'SVG_EDGE_MARKER_APPROXIMATED',
        Message: `Unrecognized SVG marker-${which} '${trimmed}' on connector '${edgeId}' fell back to 'arrow'.`,
        PageID: ctx.PageID,
        ElementID: edgeId,
    });
    return { Marker: 'arrow' };
}

function classifyPathRouting(parsed: ParsedSvgPath): DiagramEdgeRouting {
    if (parsed.HasCubicCurve) return 'curved';
    if (parsed.HasQuadCurve || parsed.AnchorPoints.length > 2) return 'orthogonal';
    return 'straight';
}

function stencilBoundsFromMatrix(mat: Readonly<SvgMatrix>): DiagramRect {
    return rectFromPts([
        applyMat(mat, 0, 0),
        applyMat(mat, STENCIL_COORD_BOX_SIZE, 0),
        applyMat(mat, STENCIL_COORD_BOX_SIZE, STENCIL_COORD_BOX_SIZE),
        applyMat(mat, 0, STENCIL_COORD_BOX_SIZE),
    ]);
}

function findProcessAccentBarPair<T extends { Tag: string; El: StrictXmlElement; Geom: PrimitiveBoundsResult; Mat: SvgMatrix }>(
    primitives: readonly T[],
): { Main: T; Bar: T; AccentColor?: string } | null {
    const rects = primitives.filter((p) => p.Tag === 'rect');
    if (rects.length < 2) return null;
    for (const main of rects) {
        const mainStroke = getSvgPresentationProp(main.El, 'stroke')?.trim().toLowerCase();
        if (!mainStroke || mainStroke === 'none') continue;
        for (const bar of rects) {
            if (bar === main) continue;
            const barStroke = getSvgPresentationProp(bar.El, 'stroke')?.trim().toLowerCase();
            if (barStroke && barStroke !== 'none') continue;
            const barFill = SanitizeImportedColor(getSvgPresentationProp(bar.El, 'fill'));
            if (!barFill) continue;
            const alignedLeft =
                Math.abs(bar.Geom.Rect.X - main.Geom.Rect.X) <= 1 &&
                Math.abs(bar.Geom.Rect.Y - main.Geom.Rect.Y) <= 1 &&
                Math.abs(bar.Geom.Rect.Height - main.Geom.Rect.Height) <= 1;
            const isNarrowBar = bar.Geom.Rect.Width <= ACCENT_BAR_MAX_WIDTH_PX && bar.Geom.Rect.Width <= Math.max(ACCENT_BAR_MAX_WIDTH_PX, main.Geom.Rect.Width);
            if (alignedLeft && isNarrowBar) {
                return { Main: main, Bar: bar, AccentColor: barFill };
            }
        }
    }
    return null;
}

function isPointOnForwardSegment(pt: DiagramPoint, from: DiagramPoint, to: DiagramPoint): boolean {
    const dx = to.X - from.X;
    const dy = to.Y - from.Y;
    const len = Math.hypot(dx, dy);
    if (len < ROUNDED_CORNER_MIN_LEG_PX) return false;
    const t = ((pt.X - from.X) * dx + (pt.Y - from.Y) * dy) / (len * len);
    if (t < -0.01 || t > 1.01) return false;
    const perp = Math.abs((pt.X - from.X) * dy - (pt.Y - from.Y) * dx) / len;
    return perp <= ROUNDED_CORNER_PERP_TOLERANCE_PX;
}

function extractPathWaypoints(parsed: ParsedSvgPath): { Waypoints: DiagramPoint[]; DiscardedCurveBends: boolean } {
    if (parsed.HasCubicCurve || parsed.HasArc) {
        return { Waypoints: [], DiscardedCurveBends: true };
    }
    if (!parsed.HasQuadCurve) {
        return { Waypoints: parsed.AnchorPoints.length > 2 ? parsed.AnchorPoints.slice(1, -1) : [], DiscardedCurveBends: false };
    }
    const segs = parsed.Segments;
    const corners: DiagramPoint[] = [];
    for (let k = 0; k < segs.length; k++) {
        const seg = segs[k]!;
        if (seg.Kind !== 'Q') continue;
        if (!seg.Ctrl || k === 0 || k + 1 >= segs.length) return { Waypoints: [], DiscardedCurveBends: true };
        const prevSeg = segs[k - 1]!;
        const nextSeg = segs[k + 1]!;
        if (prevSeg.Kind !== 'L' || nextSeg.Kind !== 'L') return { Waypoints: [], DiscardedCurveBends: true };
        const prevAnchor = k >= 2 && segs[k - 2]!.Kind === 'Q' && segs[k - 2]!.Ctrl ? segs[k - 2]!.Ctrl! : prevSeg.From;
        const nextAnchor = k + 2 < segs.length && segs[k + 2]!.Kind === 'Q' && segs[k + 2]!.Ctrl ? segs[k + 2]!.Ctrl! : nextSeg.To;
        const enterDist = Math.hypot(seg.Ctrl.X - seg.From.X, seg.Ctrl.Y - seg.From.Y);
        const exitDist = Math.hypot(seg.To.X - seg.Ctrl.X, seg.To.Y - seg.Ctrl.Y);
        if (
            enterDist < ROUNDED_CORNER_MIN_RADIUS_PX ||
            exitDist < ROUNDED_CORNER_MIN_RADIUS_PX ||
            !isPointOnForwardSegment(seg.From, prevAnchor, seg.Ctrl) ||
            !isPointOnForwardSegment(seg.To, seg.Ctrl, nextAnchor)
        ) {
            return { Waypoints: [], DiscardedCurveBends: true };
        }
    }
    const pushCorner = (pt: DiagramPoint): void => {
        const prev = corners[corners.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) corners.push(pt);
    };
    for (let k = 0; k < segs.length; k++) {
        const seg = segs[k]!;
        if (seg.Kind === 'Q' && seg.Ctrl) {
            pushCorner(seg.Ctrl);
        } else if (seg.Kind === 'L') {
            const nextIsQ = k + 1 < segs.length && segs[k + 1]!.Kind === 'Q';
            const isLast = k === segs.length - 1;
            if (!nextIsQ && !isLast) pushCorner(seg.To);
        }
    }
    return { Waypoints: corners, DiscardedCurveBends: false };
}

function unionRects(a: DiagramRect, b: DiagramRect): DiagramRect {
    const minX = Math.min(a.X, b.X);
    const minY = Math.min(a.Y, b.Y);
    const maxX = Math.max(a.X + a.Width, b.X + b.Width);
    const maxY = Math.max(a.Y + a.Height, b.Y + b.Height);
    return { X: RoundFormatPx(minX), Y: RoundFormatPx(minY), Width: Math.max(1, RoundFormatPx(maxX - minX)), Height: Math.max(1, RoundFormatPx(maxY - minY)) };
}

function distanceToNodeBoundary(node: DiagramNode, pt: DiagramPoint): { BoundaryDist: number; Inside: boolean } {
    const x1 = node.Position.X, y1 = node.Position.Y;
    const x2 = x1 + node.Size.Width, y2 = y1 + node.Size.Height;
    const dx = Math.max(x1 - pt.X, 0, pt.X - x2);
    const dy = Math.max(y1 - pt.Y, 0, pt.Y - y2);
    if (dx === 0 && dy === 0) {
        return { BoundaryDist: Math.min(pt.X - x1, x2 - pt.X, pt.Y - y1, y2 - pt.Y), Inside: true };
    }
    return { BoundaryDist: Math.hypot(dx, dy), Inside: false };
}

function findNearestNode(nodes: readonly DiagramNode[], pt: DiagramPoint): { Node?: DiagramNode; Ambiguous: boolean; RunnerUpID?: string } {
    const boundaryCandidates: Array<{ Node: DiagramNode; BoundaryDist: number; Area: number }> = [];
    const containingCandidates: Array<{ Node: DiagramNode; Area: number }> = [];
    for (const n of nodes) {
        const { BoundaryDist, Inside } = distanceToNodeBoundary(n, pt);
        const area = n.Size.Width * n.Size.Height;
        if (BoundaryDist <= ENDPOINT_SNAP_TOLERANCE_PX) {
            boundaryCandidates.push({ Node: n, BoundaryDist, Area: area });
        }
        if (Inside) {
            containingCandidates.push({ Node: n, Area: area });
        }
    }
    if (boundaryCandidates.length > 0) {
        boundaryCandidates.sort(
            (a, b) => a.BoundaryDist - b.BoundaryDist || a.Area - b.Area || (b.Node.ZIndex ?? 0) - (a.Node.ZIndex ?? 0),
        );
        const best = boundaryCandidates[0]!;
        const second = boundaryCandidates[1];
        const ambiguous = Boolean(second && second.BoundaryDist - best.BoundaryDist <= AMBIGUOUS_ENDPOINT_DELTA_PX);
        return { Node: best.Node, Ambiguous: ambiguous, ...(ambiguous && second ? { RunnerUpID: second.Node.ID } : {}) };
    }
    if (containingCandidates.length > 0) {
        containingCandidates.sort((a, b) => a.Area - b.Area || (b.Node.ZIndex ?? 0) - (a.Node.ZIndex ?? 0));
        const best = containingCandidates[0]!;
        const second = containingCandidates[1];
        const ambiguous = Boolean(second && (Math.abs(second.Area - best.Area) <= 1 || !nodeEnclosesNode(second.Node, best.Node)));
        return { Node: best.Node, Ambiguous: ambiguous, ...(ambiguous && second ? { RunnerUpID: second.Node.ID } : {}) };
    }
    return { Ambiguous: false };
}

interface PrimitiveBoundsResult { Rect: DiagramRect; Kind: DiagramShapeKind; Approximated: boolean; }
interface SvgPathSegment { Kind: 'L' | 'Q' | 'C' | 'A'; From: DiagramPoint; To: DiagramPoint; Ctrl?: DiagramPoint; }
interface ParsedSvgPath {
    Rect: DiagramRect;
    Start: DiagramPoint;
    End: DiagramPoint;
    AnchorPoints: DiagramPoint[];
    Segments: SvgPathSegment[];
    Closed: boolean;
    HasCubicCurve: boolean;
    HasQuadCurve: boolean;
    HasArc: boolean;
}

function extractPrimitiveBounds(el: StrictXmlElement, mat: Readonly<SvgMatrix>, maxCmds: number, preParsedPath?: ParsedSvgPath): PrimitiveBoundsResult | null {
    const tag = el.LocalName.toLowerCase();
    if (tag === 'rect') {
        const x = parseNum(GetXmlAttribute(el, 'x'), 0), y = parseNum(GetXmlAttribute(el, 'y'), 0), w = parseNum(GetXmlAttribute(el, 'width'), 0), h = parseNum(GetXmlAttribute(el, 'height'), 0);
        if (w <= 0 || h <= 0) return null;
        const rx = parseNum(GetXmlAttribute(el, 'rx'), 0);
        return { Rect: rectFromPts([applyMat(mat, x, y), applyMat(mat, x + w, y), applyMat(mat, x + w, y + h), applyMat(mat, x, y + h)]), Kind: rx >= Math.min(w, h) * 0.4 ? 'start-end' : 'process', Approximated: false };
    }
    if (tag === 'circle' || tag === 'ellipse') {
        const cx = parseNum(GetXmlAttribute(el, 'cx'), 0), cy = parseNum(GetXmlAttribute(el, 'cy'), 0);
        const rx = parseNum(GetXmlAttribute(el, tag === 'circle' ? 'r' : 'rx'), 0), ry = parseNum(GetXmlAttribute(el, tag === 'circle' ? 'r' : 'ry'), 0);
        if (rx <= 0 || ry <= 0) return null;
        const tcx = mat.A * cx + mat.C * cy + mat.E;
        const tcy = mat.B * cx + mat.D * cy + mat.F;
        const halfW = Math.hypot(mat.A * rx, mat.C * ry);
        const halfH = Math.hypot(mat.B * rx, mat.D * ry);
        return {
            Rect: {
                X: RoundFormatPx(tcx - halfW),
                Y: RoundFormatPx(tcy - halfH),
                Width: Math.max(1, RoundFormatPx(2 * halfW)),
                Height: Math.max(1, RoundFormatPx(2 * halfH)),
            },
            Kind: 'start-end',
            Approximated: false,
        };
    }
    if (tag === 'polygon') {
        const pts = parsePointsAttr(GetXmlAttribute(el, 'points') ?? '', mat);
        if (pts.length < 3) return null;
        return pts.length === 4
            ? { Rect: rectFromPts(pts), Kind: 'decision', Approximated: false }
            : { Rect: rectFromPts(pts), Kind: 'custom', Approximated: true };
    }
    if (tag === 'path') {
        const d = GetXmlAttribute(el, 'd') ?? '';
        const p = preParsedPath ?? parseSvgPathBounds(d, mat, maxCmds);
        if (!p) return null;
        const stencil = classifyMjStencilPath(d);
        return stencil
            ? { Rect: stencilBoundsFromMatrix(mat), Kind: stencil, Approximated: false }
            : { Rect: p.Rect, Kind: 'process', Approximated: true };
    }
    return null;
}

function extractLinePoints(el: StrictXmlElement, mat: Readonly<SvgMatrix>): DiagramPoint[] {
    if (el.LocalName.toLowerCase() === 'line') {
        return [applyMat(mat, parseNum(GetXmlAttribute(el, 'x1'), 0), parseNum(GetXmlAttribute(el, 'y1'), 0)), applyMat(mat, parseNum(GetXmlAttribute(el, 'x2'), 0), parseNum(GetXmlAttribute(el, 'y2'), 0))];
    }
    return parsePointsAttr(GetXmlAttribute(el, 'points') ?? '', mat);
}

function parsePointsAttr(raw: string, mat: Readonly<SvgMatrix>): DiagramPoint[] {
    const nums = raw.trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite);
    const out: DiagramPoint[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) out.push(applyMat(mat, nums[i]!, nums[i + 1]!));
    return out;
}

function parseSvgPathBounds(d: string, mat: Readonly<SvgMatrix>, maxCmds: number): ParsedSvgPath | null {
    const tokens = tokenizeSvgPath(d);
    const argCounts: Record<string, number> = { Z: 0, H: 1, V: 1, M: 2, L: 2, T: 2, Q: 4, S: 4, C: 6, A: 7 };
    let idx = 0, cmdCount = 0, cx = 0, cy = 0, sx = 0, sy = 0, cmd = '';
    let lastQuadCtrlX: number | undefined, lastQuadCtrlY: number | undefined;
    let closed = false, hasCubicCurve = false, hasQuadCurve = false, hasArc = false;
    const pts: DiagramPoint[] = [];
    const anchorPoints: DiagramPoint[] = [];
    const segments: SvgPathSegment[] = [];
    const pushAnchor = (pt: DiagramPoint): void => {
        const prev = anchorPoints[anchorPoints.length - 1];
        if (!prev || prev.X !== pt.X || prev.Y !== pt.Y) anchorPoints.push(pt);
    };
    while (idx < tokens.length) {
        if (/^[a-zA-Z]$/.test(tokens[idx]!)) cmd = tokens[idx++]!;
        else if (!cmd) break;
        if (++cmdCount > maxCmds) FailFormat('SVG_PATH_LIMIT_EXCEEDED', `SVG path command count exceeded limit (${maxCmds}).`, 'svg');
        const upper = cmd.toUpperCase(), rel = cmd !== upper, count = argCounts[upper];
        if (count === undefined) break;
        if (idx + count > tokens.length) break;
        const args = tokens.slice(idx, idx + count).map(Number);
        if (args.some((n) => !Number.isFinite(n))) break;
        idx += count;
        const fromPt = applyMat(mat, cx, cy);
        let segKind: SvgPathSegment['Kind'] | undefined;
        let segCtrl: DiagramPoint | undefined;
        if (upper === 'Z') { closed = true; cx = sx; cy = sy; cmd = ''; lastQuadCtrlX = undefined; lastQuadCtrlY = undefined; }
        else if (upper === 'H') { cx = rel ? cx + args[0]! : args[0]!; segKind = 'L'; lastQuadCtrlX = undefined; lastQuadCtrlY = undefined; }
        else if (upper === 'V') { cy = rel ? cy + args[0]! : args[0]!; segKind = 'L'; lastQuadCtrlX = undefined; lastQuadCtrlY = undefined; }
        else if (upper === 'A') { hasArc = true; cx = rel ? cx + args[5]! : args[5]!; cy = rel ? cy + args[6]! : args[6]!; segKind = 'A'; lastQuadCtrlX = undefined; lastQuadCtrlY = undefined; }
        else {
            if (upper === 'C' || upper === 'S') { hasCubicCurve = true; segKind = 'C'; lastQuadCtrlX = undefined; lastQuadCtrlY = undefined; }
            else if (upper === 'Q') {
                hasQuadCurve = true;
                segKind = 'Q';
                const qx = rel ? cx + args[0]! : args[0]!;
                const qy = rel ? cy + args[1]! : args[1]!;
                lastQuadCtrlX = qx;
                lastQuadCtrlY = qy;
                segCtrl = applyMat(mat, qx, qy);
            } else if (upper === 'T') {
                hasQuadCurve = true;
                segKind = 'Q';
                const qx = lastQuadCtrlX !== undefined ? 2 * cx - lastQuadCtrlX : cx;
                const qy = lastQuadCtrlY !== undefined ? 2 * cy - lastQuadCtrlY : cy;
                lastQuadCtrlX = qx;
                lastQuadCtrlY = qy;
                segCtrl = applyMat(mat, qx, qy);
                pts.push(segCtrl);
            } else {
                if (upper === 'L') segKind = 'L';
                lastQuadCtrlX = undefined;
                lastQuadCtrlY = undefined;
            }
            for (let k = 0; k < count - 2; k += 2) pts.push(applyMat(mat, rel ? cx + args[k]! : args[k]!, rel ? cy + args[k + 1]! : args[k + 1]!));
            cx = rel ? cx + args[count - 2]! : args[count - 2]!;
            cy = rel ? cy + args[count - 1]! : args[count - 1]!;
            if (upper === 'M') { sx = cx; sy = cy; cmd = rel ? 'l' : 'L'; }
        }
        const pt = applyMat(mat, cx, cy);
        pts.push(pt);
        if (upper !== 'Z') pushAnchor(pt);
        if (segKind) {
            segments.push({ Kind: segKind, From: fromPt, To: pt, ...(segCtrl ? { Ctrl: segCtrl } : {}) });
        }
    }
    if (pts.length === 0 || anchorPoints.length === 0) return null;
    return {
        Rect: rectFromPts(pts), Start: anchorPoints[0]!, End: anchorPoints[anchorPoints.length - 1]!,
        AnchorPoints: anchorPoints, Segments: segments, Closed: closed, HasCubicCurve: hasCubicCurve, HasQuadCurve: hasQuadCurve, HasArc: hasArc,
    };
}

function tokenizeSvgPath(d: string): string[] {
    const out: string[] = [];
    let i = 0;
    while (i < d.length) {
        const ch = d[i]!;
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') { i++; continue; }
        if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) { out.push(ch); i++; continue; }
        const start = i;
        if (ch === '+' || ch === '-') i++;
        while (i < d.length && d[i]! >= '0' && d[i]! <= '9') i++;
        if (d[i] === '.') { i++; while (i < d.length && d[i]! >= '0' && d[i]! <= '9') i++; }
        if (d[i] === 'e' || d[i] === 'E') { i++; if (d[i] === '+' || d[i] === '-') i++; while (i < d.length && d[i]! >= '0' && d[i]! <= '9') i++; }
        if (i > start) out.push(d.slice(start, i)); else i++;
    }
    return out;
}

function parseSvgTransform(raw: string | undefined): SvgMatrix {
    if (!raw?.trim()) return { ...IDENTITY_MAT };
    let mat: SvgMatrix = { ...IDENTITY_MAT }, cursor = 0;
    while (cursor < raw.length) {
        const open = raw.indexOf('(', cursor);
        if (open < 0) break;
        const close = raw.indexOf(')', open + 1);
        if (close < 0) break;
        const fn = raw.slice(cursor, open).replace(/[\s,]+/g, '').toLowerCase();
        const a = raw.slice(open + 1, close).trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite);
        cursor = close + 1;
        if (fn === 'translate' && a.length >= 1) mat = composeMat(mat, { A: 1, B: 0, C: 0, D: 1, E: a[0]!, F: a[1] ?? 0 });
        else if (fn === 'scale' && a.length >= 1) mat = composeMat(mat, { A: a[0]!, B: 0, C: 0, D: a[1] ?? a[0]!, E: 0, F: 0 });
        else if (fn === 'rotate' && a.length >= 1) {
            const rad = (a[0]! * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad), cx = a[1] ?? 0, cy = a[2] ?? 0;
            if (cx || cy) mat = composeMat(mat, { A: 1, B: 0, C: 0, D: 1, E: cx, F: cy });
            mat = composeMat(mat, { A: cos, B: sin, C: -sin, D: cos, E: 0, F: 0 });
            if (cx || cy) mat = composeMat(mat, { A: 1, B: 0, C: 0, D: 1, E: -cx, F: -cy });
        } else if (fn === 'skewx' && a.length >= 1) {
            mat = composeMat(mat, { A: 1, B: 0, C: Math.tan((a[0]! * Math.PI) / 180), D: 1, E: 0, F: 0 });
        } else if (fn === 'skewy' && a.length >= 1) {
            mat = composeMat(mat, { A: 1, B: Math.tan((a[0]! * Math.PI) / 180), C: 0, D: 1, E: 0, F: 0 });
        } else if (fn === 'matrix' && a.length === 6) mat = composeMat(mat, { A: a[0]!, B: a[1]!, C: a[2]!, D: a[3]!, E: a[4]!, F: a[5]! });
    }
    return mat;
}

function hasSvgNonAxisTransform(m: Readonly<SvgMatrix>): boolean {
    return (
        Math.abs(m.B) > SVG_TRANSFORM_EPSILON ||
        Math.abs(m.C) > SVG_TRANSFORM_EPSILON ||
        m.A < -SVG_TRANSFORM_EPSILON ||
        m.D < -SVG_TRANSFORM_EPSILON
    );
}

function composeMat(p: Readonly<SvgMatrix>, l: Readonly<SvgMatrix>): SvgMatrix {
    return { A: p.A * l.A + p.C * l.B, B: p.B * l.A + p.D * l.B, C: p.A * l.C + p.C * l.D, D: p.B * l.C + p.D * l.D, E: p.A * l.E + p.C * l.F + p.E, F: p.B * l.E + p.D * l.F + p.F };
}
function applyMat(m: Readonly<SvgMatrix>, x: number, y: number): DiagramPoint { return { X: RoundFormatPx(m.A * x + m.C * y + m.E), Y: RoundFormatPx(m.B * x + m.D * y + m.F) }; }
function rectFromPts(pts: readonly DiagramPoint[]): DiagramRect {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) { minX = Math.min(minX, p.X); minY = Math.min(minY, p.Y); maxX = Math.max(maxX, p.X); maxY = Math.max(maxY, p.Y); }
    return { X: RoundFormatPx(minX), Y: RoundFormatPx(minY), Width: Math.max(1, RoundFormatPx(maxX - minX)), Height: Math.max(1, RoundFormatPx(maxY - minY)) };
}
function parseNum(raw: string | undefined, fallback: number): number {
    if (raw === undefined) return fallback;
    const n = Number(raw.replace(/px$/i, '').trim());
    return Number.isFinite(n) ? n : fallback;
}
function parseSvgViewBox(raw: string | undefined): DiagramRect | undefined {
    const p = raw?.trim().split(/[\s,]+/).map(Number);
    return p && p.length === 4 && p.every(Number.isFinite) && p[2]! > 0 && p[3]! > 0 ? { X: p[0]!, Y: p[1]!, Width: p[2]!, Height: p[3]! } : undefined;
}
