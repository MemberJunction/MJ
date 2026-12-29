/**
 * Safe SVG importer built by geometry/text allowlist reconstruction (§3.1–3.2, PR1-S16).
 */
import { DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge,
    type DiagramGroup, type DiagramNode, type DiagramPoint, type DiagramRect, type DiagramShapeKind,
} from '../types.js';
import {
    AssertFormatNotAborted, BumpImportedElements, DecodeDiagramUtf8, FailFormat, FormatIdAllocator,
    MeasureUtf8ByteLength, RoundFormatPx, SanitizeExportFileStem, SanitizeImportedColor,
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

interface SvgMatrix { A: number; B: number; C: number; D: number; E: number; F: number; }
const IDENTITY_MAT: Readonly<SvgMatrix> = Object.freeze({ A: 1, B: 0, C: 0, D: 1, E: 0, F: 0 });
interface PendingEdge { ID: string; Start: DiagramPoint; End: DiagramPoint; Label?: string; Color?: string; }
interface SvgCtx {
    PageID: string; LayerID: string; Limits: Readonly<DiagramFormatLimits>; Signal?: DiagramAbortSignalLike; ViewBox?: DiagramRect;
    Nodes: DiagramNode[]; Groups: DiagramGroup[]; Edges: DiagramEdge[]; Annotations: DiagramAnnotation[];
    PendingEdges: PendingEdge[]; PendingTexts: Array<{ Text: string; Point: DiagramPoint }>;
    Warnings: DiagramFormatDiagnostic[]; Losses: DiagramFormatDiagnostic[]; IdAlloc: FormatIdAllocator; Counter: { Count: number };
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
        Warnings: [], Losses: [], IdAlloc: idAlloc, Counter: { Count: 0 },
    };
    const title = root.Children.find((c) => c.LocalName === 'title')?.Text.trim() || GetXmlAttribute(root, 'aria-label')?.trim() || SanitizeExportFileStem(options.FileName, 'Imported SVG Diagram');
    const rootMat = composeMat(IDENTITY_MAT, parseSvgTransform(GetXmlAttribute(root, 'transform')));
    for (const child of root.Children) reconstructElement(child, rootMat, ctx);
    attachPendingTexts(ctx);
    resolvePendingEdges(ctx);

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `svg-${SanitizeExportFileStem(title, 'diagram')}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }],
        Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: ctx.Nodes, Edges: ctx.Edges, Groups: ctx.Groups, ...(ctx.Annotations.length ? { Annotations: ctx.Annotations } : {}),
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'svg', Warnings: ctx.Warnings, Losses: ctx.Losses };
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

function reconstructElement(el: StrictXmlElement, parentMat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    AssertFormatNotAborted(ctx.Signal, 'svg');
    const tag = el.LocalName.toLowerCase();
    if (tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'marker') return;
    if (!ALLOWED_GEOMETRY.has(tag)) {
        ctx.Warnings.push({ Code: 'SVG_UNSUPPORTED_ELEMENT_SKIPPED', Message: `Unsupported SVG element <${el.LocalName}> was skipped during reconstruction.`, Location: el.Location });
        return;
    }
    const mat = composeMat(parentMat, parseSvgTransform(GetXmlAttribute(el, 'transform')));
    if (tag === 'g') {
        const nodeId = GetXmlAttribute(el, 'data-node-id')?.trim(), groupId = GetXmlAttribute(el, 'data-group-id')?.trim();
        const edgeId = GetXmlAttribute(el, 'data-edge-id')?.trim(), annId = GetXmlAttribute(el, 'data-annotation-id')?.trim();
        if (nodeId) { reconstructNodeGroup(el, nodeId, mat, ctx); return; }
        if (groupId) { reconstructGroup(el, groupId, mat, ctx); return; }
        if (edgeId) { reconstructEdgeGroup(el, edgeId, mat, ctx); return; }
        if (annId) { reconstructAnnotation(el, annId, mat, ctx); return; }
        for (const child of el.Children) reconstructElement(child, mat, ctx);
        return;
    }
    if (tag === 'text') {
        const label = CollectXmlText(el).trim();
        if (label) {
            BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
            ctx.PendingTexts.push({ Text: label, Point: applyMat(mat, parseNum(GetXmlAttribute(el, 'x'), 0), parseNum(GetXmlAttribute(el, 'y'), 0)) });
        }
        return;
    }
    if (tag === 'line' || tag === 'polyline') {
        const pts = extractLinePoints(el, mat);
        if (pts.length >= 2) {
            BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
            ctx.PendingEdges.push({ ID: ctx.IdAlloc.Allocate(GetXmlAttribute(el, 'id') ?? 'svg-edge', 'svg-edge'), Start: pts[0]!, End: pts[pts.length - 1]!, Color: SanitizeImportedColor(GetXmlAttribute(el, 'stroke')) });
        }
        return;
    }
    if (tag === 'rect' && !GetXmlAttribute(el, 'stroke') && !GetXmlAttribute(el, 'id') && ctx.ViewBox) {
        const x = parseNum(GetXmlAttribute(el, 'x'), 0), y = parseNum(GetXmlAttribute(el, 'y'), 0), w = parseNum(GetXmlAttribute(el, 'width'), 0), h = parseNum(GetXmlAttribute(el, 'height'), 0);
        if (Math.abs(x - ctx.ViewBox.X) <= 1 && Math.abs(y - ctx.ViewBox.Y) <= 1 && Math.abs(w - ctx.ViewBox.Width) <= 1 && Math.abs(h - ctx.ViewBox.Height) <= 1) return;
    }
    const geom = extractPrimitiveBounds(el, mat, ctx.Limits.MaxPathCommands);
    if (!geom) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const id = ctx.IdAlloc.Allocate(GetXmlAttribute(el, 'id') ?? `svg-node-${ctx.Nodes.length + 1}`, 'svg-node');
    const accent = SanitizeImportedColor(GetXmlAttribute(el, 'stroke')) ?? SanitizeImportedColor(GetXmlAttribute(el, 'fill'));
    ctx.Nodes.push({
        ID: id, PageID: ctx.PageID, LayerID: ctx.LayerID, Kind: geom.Kind, Label: GetXmlAttribute(el, 'aria-label')?.trim() || id,
        Position: { X: geom.Rect.X, Y: geom.Rect.Y }, Size: { Width: geom.Rect.Width, Height: geom.Rect.Height }, Ports: [], ...(accent ? { AccentColor: accent } : {}),
    });
}

function reconstructNodeGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let bounds: DiagramRect | null = null, kind: DiagramShapeKind = 'process', accent: string | undefined;
    const labels: string[] = [];
    for (const child of el.Children) {
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (child.LocalName.toLowerCase() === 'text') { const t = CollectXmlText(child).trim(); if (t) labels.push(t); continue; }
        const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands);
        if (geom && (!bounds || geom.Rect.Width * geom.Rect.Height > bounds.Width * bounds.Height)) {
            bounds = geom.Rect; kind = geom.Kind; accent = SanitizeImportedColor(GetXmlAttribute(child, 'stroke')) ?? accent;
        }
    }
    if (!bounds) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    ctx.Nodes.push({
        ID: ctx.IdAlloc.Allocate(rawId, 'svg-node'), PageID: ctx.PageID, LayerID: ctx.LayerID, Kind: kind, Label: labels[0] || rawId,
        ...(labels[1] ? { Subtitle: labels[1] } : {}), Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height },
        Ports: [], ...(accent ? { AccentColor: accent } : {}),
    });
}

function reconstructGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let bounds: DiagramRect | null = null, label = rawId;
    for (const child of el.Children) {
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (child.LocalName.toLowerCase() === 'text') { const t = CollectXmlText(child).trim(); if (t) label = t; continue; }
        const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands);
        if (geom && (!bounds || geom.Rect.Width * geom.Rect.Height > bounds.Width * bounds.Height)) bounds = geom.Rect;
    }
    if (!bounds) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    ctx.Groups.push({ ID: ctx.IdAlloc.Allocate(rawId, 'svg-group'), PageID: ctx.PageID, LayerID: ctx.LayerID, Kind: 'group', Label: label, Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height } });
}

function reconstructEdgeGroup(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let start: DiagramPoint | undefined, end: DiagramPoint | undefined, label: string | undefined, color: string | undefined;
    for (const child of el.Children) {
        const tag = child.LocalName.toLowerCase(), cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (tag === 'text') { const t = CollectXmlText(child).trim(); if (t) label = t; }
        else if (tag === 'path') {
            const p = parseSvgPathBounds(GetXmlAttribute(child, 'd') ?? '', cm, ctx.Limits.MaxPathCommands);
            if (p) { start = p.Start; end = p.End; color = SanitizeImportedColor(GetXmlAttribute(child, 'stroke')); }
        } else if (tag === 'line' || tag === 'polyline') {
            const pts = extractLinePoints(child, cm);
            if (pts.length >= 2) { start = pts[0]; end = pts[pts.length - 1]; color = SanitizeImportedColor(GetXmlAttribute(child, 'stroke')); }
        }
    }
    if (start && end) {
        BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
        ctx.PendingEdges.push({ ID: ctx.IdAlloc.Allocate(rawId, 'svg-edge'), Start: start, End: end, Label: label, Color: color });
    }
}

function reconstructAnnotation(el: StrictXmlElement, rawId: string, mat: Readonly<SvgMatrix>, ctx: SvgCtx): void {
    let bounds: DiagramRect | null = null, text = '';
    for (const child of el.Children) {
        const cm = composeMat(mat, parseSvgTransform(GetXmlAttribute(child, 'transform')));
        if (child.LocalName.toLowerCase() === 'text') { const t = CollectXmlText(child).trim(); if (t) text = text ? `${text}\n${t}` : t; }
        else {
            const geom = extractPrimitiveBounds(child, cm, ctx.Limits.MaxPathCommands);
            if (geom && (!bounds || geom.Rect.Width * geom.Rect.Height > bounds.Width * bounds.Height)) bounds = geom.Rect;
        }
    }
    if (!text) return;
    BumpImportedElements(ctx.Counter, ctx.Limits, 'svg', el.Location);
    const rect = bounds ?? { X: 0, Y: 0, Width: 140, Height: 40 };
    ctx.Annotations.push({ ID: ctx.IdAlloc.Allocate(rawId, 'svg-ann'), PageID: ctx.PageID, LayerID: ctx.LayerID, Kind: bounds ? 'sticky' : 'label', Text: text, Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height } });
}

function attachPendingTexts(ctx: SvgCtx): void {
    for (const item of ctx.PendingTexts) {
        AssertFormatNotAborted(ctx.Signal, 'svg');
        const enclosing = ctx.Nodes.find((n) => item.Point.X >= n.Position.X && item.Point.X <= n.Position.X + n.Size.Width && item.Point.Y >= n.Position.Y && item.Point.Y <= n.Position.Y + n.Size.Height);
        if (enclosing && DiagramIdsEqual(enclosing.Label, enclosing.ID)) { enclosing.Label = item.Text; continue; }
        ctx.Annotations.push({ ID: ctx.IdAlloc.Allocate(`svg-label-${ctx.Annotations.length + 1}`, 'svg-label'), PageID: ctx.PageID, LayerID: ctx.LayerID, Kind: 'label', Text: item.Text, Position: { X: RoundFormatPx(item.Point.X), Y: RoundFormatPx(item.Point.Y) }, Size: { Width: Math.max(60, item.Text.length * 8), Height: 24 } });
    }
}

function resolvePendingEdges(ctx: SvgCtx): void {
    for (const p of ctx.PendingEdges) {
        AssertFormatNotAborted(ctx.Signal, 'svg');
        const src = findNearestNode(ctx.Nodes, p.Start), tgt = findNearestNode(ctx.Nodes, p.End);
        if (!src || !tgt) {
            ctx.Losses.push({ Code: 'SVG_UNATTACHED_CONNECTOR', Message: `SVG connector '${p.ID}' did not match two shape endpoints and was omitted.`, PageID: ctx.PageID, ElementID: p.ID });
            continue;
        }
        ctx.Edges.push({ ID: p.ID, PageID: ctx.PageID, LayerID: ctx.LayerID, SourceNodeID: src.ID, TargetNodeID: tgt.ID, ...(p.Label ? { Label: p.Label } : {}), ...(p.Color ? { Color: p.Color } : {}), EndMarker: 'arrow' });
    }
}

function findNearestNode(nodes: readonly DiagramNode[], pt: DiagramPoint): DiagramNode | undefined {
    let best: DiagramNode | undefined, bestDist = ENDPOINT_SNAP_TOLERANCE_PX;
    for (const n of nodes) {
        const d = Math.hypot(Math.max(n.Position.X - pt.X, 0, pt.X - (n.Position.X + n.Size.Width)), Math.max(n.Position.Y - pt.Y, 0, pt.Y - (n.Position.Y + n.Size.Height)));
        if (d <= bestDist) { bestDist = d; best = n; }
    }
    return best;
}

function extractPrimitiveBounds(el: StrictXmlElement, mat: Readonly<SvgMatrix>, maxCmds: number): { Rect: DiagramRect; Kind: DiagramShapeKind } | null {
    const tag = el.LocalName.toLowerCase();
    if (tag === 'rect') {
        const x = parseNum(GetXmlAttribute(el, 'x'), 0), y = parseNum(GetXmlAttribute(el, 'y'), 0), w = parseNum(GetXmlAttribute(el, 'width'), 0), h = parseNum(GetXmlAttribute(el, 'height'), 0);
        if (w <= 0 || h <= 0) return null;
        const rx = parseNum(GetXmlAttribute(el, 'rx'), 0);
        return { Rect: rectFromPts([applyMat(mat, x, y), applyMat(mat, x + w, y), applyMat(mat, x + w, y + h), applyMat(mat, x, y + h)]), Kind: rx >= Math.min(w, h) * 0.4 ? 'start-end' : 'process' };
    }
    if (tag === 'circle' || tag === 'ellipse') {
        const cx = parseNum(GetXmlAttribute(el, 'cx'), 0), cy = parseNum(GetXmlAttribute(el, 'cy'), 0);
        const rx = parseNum(GetXmlAttribute(el, tag === 'circle' ? 'r' : 'rx'), 0), ry = parseNum(GetXmlAttribute(el, tag === 'circle' ? 'r' : 'ry'), 0);
        return rx > 0 && ry > 0 ? { Rect: rectFromPts([applyMat(mat, cx - rx, cy - ry), applyMat(mat, cx + rx, cy + ry)]), Kind: 'start-end' } : null;
    }
    if (tag === 'polygon') {
        const pts = parsePointsAttr(GetXmlAttribute(el, 'points') ?? '', mat);
        return pts.length >= 3 ? { Rect: rectFromPts(pts), Kind: pts.length === 4 ? 'decision' : 'custom' } : null;
    }
    if (tag === 'path') {
        const p = parseSvgPathBounds(GetXmlAttribute(el, 'd') ?? '', mat, maxCmds);
        return p ? { Rect: p.Rect, Kind: 'process' } : null;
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

function parseSvgPathBounds(d: string, mat: Readonly<SvgMatrix>, maxCmds: number): { Rect: DiagramRect; Start: DiagramPoint; End: DiagramPoint } | null {
    const tokens = tokenizeSvgPath(d);
    const argCounts: Record<string, number> = { Z: 0, H: 1, V: 1, M: 2, L: 2, T: 2, Q: 4, S: 4, C: 6, A: 7 };
    let idx = 0, cmdCount = 0, cx = 0, cy = 0, sx = 0, sy = 0, cmd = '';
    const pts: DiagramPoint[] = [];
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
        if (upper === 'Z') { cx = sx; cy = sy; cmd = ''; }
        else if (upper === 'H') cx = rel ? cx + args[0]! : args[0]!;
        else if (upper === 'V') cy = rel ? cy + args[0]! : args[0]!;
        else if (upper === 'A') { cx = rel ? cx + args[5]! : args[5]!; cy = rel ? cy + args[6]! : args[6]!; }
        else {
            for (let k = 0; k < count - 2; k += 2) pts.push(applyMat(mat, rel ? cx + args[k]! : args[k]!, rel ? cy + args[k + 1]! : args[k + 1]!));
            cx = rel ? cx + args[count - 2]! : args[count - 2]!;
            cy = rel ? cy + args[count - 1]! : args[count - 1]!;
            if (upper === 'M') { sx = cx; sy = cy; cmd = rel ? 'l' : 'L'; }
        }
        pts.push(applyMat(mat, cx, cy));
    }
    return pts.length > 0 ? { Rect: rectFromPts(pts), Start: pts[0]!, End: pts[pts.length - 1]! } : null;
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
        } else if (fn === 'matrix' && a.length === 6) mat = composeMat(mat, { A: a[0]!, B: a[1]!, C: a[2]!, D: a[3]!, E: a[4]!, F: a[5]! });
    }
    return mat;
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
