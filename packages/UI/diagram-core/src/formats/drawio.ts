/**
 * Compressed and plain mxGraph (`.drawio`) reader and writer (§3.1–3.2, PR1-S12).
 */
import { DiagramIdMap, DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge,
    type DiagramGroup, type DiagramLayer, type DiagramNode, type DiagramPage, type DiagramPoint,
} from '../types.js';
import {
    AssertFormatNotAborted, BumpImportedElements, DecodeDiagramBase64Strict, DecodeDiagramUtf8,
    EncodeDiagramBase64, EncodeDiagramUtf8, EscapeFormatXml, FailFormat, MeasureUtf8ByteLength,
    ResolveConcreteColorOrFallback, ResolveConcreteExportTheme, RoundFormatPx, SanitizeExportFileStem,
    SanitizeFormatId, StripHtmlToPlainText, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import {
    FormatMxVertexStyle, InferMxSideFromRatios, MapMarkerToMxArrow, MapMxArrowToMarker,
    MapMxEdgeRouting, MapMxStyleToShapeKind, ParseMxStyle, SideToMxRatios, type MxCellStyle,
} from './mx-geometry.js';
import { FindXmlChild, FindXmlChildren, GetXmlAttribute, ParseStrictXmlTree, type StrictXmlElement } from './xml-reader.js';

const DRAWIO_MIME_TYPE = 'application/vnd.jgraph.mxfile';
const EMPTY_NAMESPACES: ReadonlySet<string> = new Set();

interface RawMxCell {
    ID: string; Value: string; Style: MxCellStyle; Vertex: boolean; Edge: boolean;
    Parent?: string; Source?: string; Target?: string; Visible: boolean; Locked: boolean;
    X: number; Y: number; Width: number; Height: number; Relative: boolean; Waypoints: DiagramPoint[];
}

export function ImportDrawioDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    AssertFormatNotAborted(options.Signal, 'drawio');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const xmlText = typeof input === 'string'
        ? checkTextBudget(input, limits.CompressedPageMaxAggregateBytes, options.FileName)
        : DecodeDiagramUtf8(input, limits.CompressedPageMaxAggregateBytes, options.FileName);
    const root = ParseStrictXmlTree(xmlText, { FileName: options.FileName, Limits: limits, AllowedNamespaces: EMPTY_NAMESPACES, AllowUnqualified: true, Signal: options.Signal });

    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const pages: DiagramPage[] = [], layers: DiagramLayer[] = [], allNodes: DiagramNode[] = [], allGroups: DiagramGroup[] = [], allEdges: DiagramEdge[] = [], allNotes: DiagramAnnotation[] = [];
    const totalElements = { Count: 0 };
    let aggregateBytes = 0;

    if (root.LocalName === 'mxGraphModel') {
        pages.push({ ID: 'page-1', Name: 'Page 1', Order: 0 });
        extractMxGraphModel(root, 'page-1', limits, totalElements, layers, allNodes, allGroups, allEdges, allNotes, warnings, losses);
    } else if (root.LocalName === 'mxfile') {
        const diagEls = FindXmlChildren(root, 'diagram');
        if (diagEls.length === 0) FailFormat('DRAWIO_EMPTY_MXFILE', '<mxfile> contains no <diagram> pages.', 'drawio', root.Location);
        for (let idx = 0; idx < diagEls.length; idx++) {
            AssertFormatNotAborted(options.Signal, 'drawio');
            const diagEl = diagEls[idx]!;
            const pageId = `page-${SanitizeFormatId(GetXmlAttribute(diagEl, 'id')?.trim() ?? '', idx + 1)}`;
            const pageName = GetXmlAttribute(diagEl, 'name')?.trim() || `Page ${idx + 1}`;
            pages.push({ ID: pageId, Name: pageName, Order: idx });
            let modelEl = FindXmlChild(diagEl, 'mxGraphModel');
            if (!modelEl) {
                const compressedText = diagEl.Text.trim();
                if (!compressedText) FailFormat('DRAWIO_EMPTY_DIAGRAM_PAGE', `<diagram> '${pageName}' contains neither <mxGraphModel> nor compressed payload.`, 'drawio', diagEl.Location);
                const decoded = decodeCompressedMxPage(compressedText, options, limits, aggregateBytes, diagEl.Location.File);
                aggregateBytes += decoded.ConsumedBytes;
                modelEl = ParseStrictXmlTree(decoded.Xml, { FileName: options.FileName, Limits: limits, MaxTextBytes: decoded.ConsumedBytes, AllowedNamespaces: EMPTY_NAMESPACES, AllowUnqualified: true, Signal: options.Signal });
                if (modelEl.LocalName !== 'mxGraphModel') FailFormat('DRAWIO_INVALID_MODEL', `Decoded compressed page root must be <mxGraphModel>, got <${modelEl.LocalName}>.`, 'drawio', modelEl.Location);
            }
            extractMxGraphModel(modelEl, pageId, limits, totalElements, layers, allNodes, allGroups, allEdges, allNotes, warnings, losses);
        }
    } else {
        FailFormat('DRAWIO_INVALID_ROOT', `Expected <mxfile> or <mxGraphModel> root element, got <${root.LocalName}>.`, 'drawio', root.Location);
    }

    const title = SanitizeExportFileStem(options.FileName, pages[0]?.Name ?? 'Imported mxGraph');
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `drawio-${SanitizeFormatId(title, 1)}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: pages, Layers: layers,
        Nodes: allNodes, Edges: allEdges, Groups: allGroups, ...(allNotes.length ? { Annotations: allNotes } : {}),
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'drawio', Warnings: warnings, Losses: losses };
}

function decodeCompressedMxPage(encoded: string, options: DiagramImportOptions, limits: Readonly<DiagramFormatLimits>, usedBytes: number, file?: string): { Xml: string; ConsumedBytes: number } {
    if (!options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Compressed .drawio pages require a DiagramArchivePort instance for bounded DEFLATE.', 'drawio', { File: file });
    const pageBudget = Math.min(limits.CompressedPageMaxInflatedBytes, limits.CompressedPageMaxAggregateBytes - usedBytes);
    if (pageBudget <= 0) FailFormat('DRAWIO_AGGREGATE_LIMIT_EXCEEDED', `Aggregate compressed page budget (${limits.CompressedPageMaxAggregateBytes} bytes) exceeded.`, 'drawio', { File: file });
    const deflatedBytes = DecodeDiagramBase64Strict(encoded, pageBudget, file);
    let inflatedBytes: Uint8Array;
    try { inflatedBytes = options.Archive.InflateRaw(deflatedBytes, pageBudget); }
    catch (err) { FailFormat('DRAWIO_INFLATE_FAILED', err instanceof Error ? err.message : 'Failed to inflate compressed mxGraph page.', 'drawio', { File: file }); }
    if (inflatedBytes.byteLength > pageBudget) FailFormat('DRAWIO_PAGE_LIMIT_EXCEEDED', `Inflated page size (${inflatedBytes.byteLength} bytes) exceeds budget (${pageBudget} bytes).`, 'drawio', { File: file });
    const uriEncoded = DecodeDiagramUtf8(inflatedBytes, pageBudget, file);
    let decodedXml: string;
    try { decodedXml = decodeURIComponent(uriEncoded); }
    catch { FailFormat('DRAWIO_INVALID_URI', 'Compressed mxGraph payload contains malformed URI percent-encoding.', 'drawio', { File: file }); }
    const decodedBytes = MeasureUtf8ByteLength(decodedXml);
    if (decodedBytes > pageBudget) FailFormat('DRAWIO_DECODED_LIMIT_EXCEEDED', `URI-decoded page size (${decodedBytes} bytes) exceeds budget (${pageBudget} bytes).`, 'drawio', { File: file });
    return { Xml: decodedXml, ConsumedBytes: Math.max(inflatedBytes.byteLength, decodedBytes) };
}

function extractMxGraphModel(
    modelEl: StrictXmlElement, pageId: string, limits: Readonly<DiagramFormatLimits>, totalElements: { Count: number },
    layersOut: DiagramLayer[], nodesOut: DiagramNode[], groupsOut: DiagramGroup[], edgesOut: DiagramEdge[],
    notesOut: DiagramAnnotation[], warnings: DiagramFormatDiagnostic[], losses: DiagramFormatDiagnostic[],
): void {
    const rootEl = FindXmlChild(modelEl, 'root');
    if (!rootEl) FailFormat('DRAWIO_MISSING_ROOT_CELL', '<mxGraphModel> is missing its <root> element.', 'drawio', modelEl.Location);
    const cells = collectRawMxCells(rootEl);
    const cellById = new Map(cells.map((c) => [c.ID, c]));
    const rootId = (cells.find((c) => !c.Parent) ?? cells.find((c) => c.ID === '0'))?.ID ?? '0';
    const layerIdByCellId = new Map<string, string>();
    const pageLayers: DiagramLayer[] = [];

    for (const lc of cells.filter((c) => c.Parent === rootId && !c.Vertex && !c.Edge)) {
        const lid = `${pageId}-layer-${SanitizeFormatId(lc.ID, pageLayers.length + 1)}`;
        layerIdByCellId.set(lc.ID, lid);
        pageLayers.push({ ID: lid, PageID: pageId, Name: lc.Value || `Layer ${pageLayers.length + 1}`, Order: pageLayers.length, Visible: lc.Visible, Locked: lc.Locked });
    }
    if (pageLayers.length === 0) {
        layerIdByCellId.set('1', `${pageId}-layer-1`);
        pageLayers.push({ ID: `${pageId}-layer-1`, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false });
    }
    layersOut.push(...pageLayers);
    const defaultLayerId = pageLayers[0]!.ID;

    const childCount = new Map<string, number>();
    for (const c of cells) {
        if (c.Vertex && c.Parent && !layerIdByCellId.has(c.Parent) && c.Parent !== rootId) childCount.set(c.Parent, (childCount.get(c.Parent) ?? 0) + 1);
    }
    const absCache = new Map<string, DiagramPoint>();
    const resolveAbs = (cell: RawMxCell): DiagramPoint => {
        const hit = absCache.get(cell.ID);
        if (hit) return hit;
        const visited = new Set([cell.ID]);
        let x = cell.X, y = cell.Y, pid = cell.Parent;
        while (pid && pid !== rootId && !layerIdByCellId.has(pid)) {
            if (visited.has(pid)) FailFormat('DRAWIO_PARENT_CYCLE', `Cyclic mxCell parent chain at '${cell.ID}'.`, 'drawio');
            visited.add(pid);
            const p = cellById.get(pid);
            if (!p) break;
            x += p.X; y += p.Y; pid = p.Parent;
        }
        const pt = { X: RoundFormatPx(x), Y: RoundFormatPx(y) };
        absCache.set(cell.ID, pt);
        return pt;
    };
    const resolveLayer = (cell: RawMxCell): string => {
        const visited = new Set([cell.ID]);
        let cur = cell.Parent;
        while (cur && cur !== rootId) {
            const lid = layerIdByCellId.get(cur);
            if (lid) return lid;
            if (visited.has(cur)) break;
            visited.add(cur);
            cur = cellById.get(cur)?.Parent;
        }
        return defaultLayerId;
    };

    const groupIdByCell = new Map<string, string>(), nodeIdByCell = new Map<string, string>();
    for (const c of cells) {
        if (c.Vertex && (c.Style.Swimlane || c.Style.Group || (childCount.get(c.ID) ?? 0) > 0)) {
            BumpImportedElements(totalElements, limits, 'drawio');
            groupIdByCell.set(c.ID, `${pageId}-g-${SanitizeFormatId(c.ID, totalElements.Count)}`);
        }
    }
    for (const c of cells) {
        const gid = groupIdByCell.get(c.ID);
        if (!gid) continue;
        const parentGid = c.Parent ? groupIdByCell.get(c.Parent) : undefined;
        groupsOut.push({
            ID: gid, PageID: pageId, LayerID: resolveLayer(c), Kind: c.Style.Swimlane ? 'swimlane' : 'group', Label: c.Value || 'Group',
            Position: resolveAbs(c), Size: { Width: Math.max(40, RoundFormatPx(c.Width)), Height: Math.max(40, RoundFormatPx(c.Height)) },
            ...(parentGid ? { ParentGroupID: parentGid } : {}), ...(c.Style.StrokeColor ? { AccentColor: c.Style.StrokeColor } : {}),
        });
    }
    for (const c of cells) {
        if (!c.Vertex || groupIdByCell.has(c.ID)) continue;
        BumpImportedElements(totalElements, limits, 'drawio');
        const abs = resolveAbs(c), layerId = resolveLayer(c);
        if (c.Style.TextOnly && !c.Parent?.startsWith('group')) {
            notesOut.push({ ID: `${pageId}-a-${SanitizeFormatId(c.ID, totalElements.Count)}`, PageID: pageId, LayerID: layerId, Kind: 'label', Text: c.Value || '', Position: abs, Size: { Width: Math.max(20, RoundFormatPx(c.Width)), Height: Math.max(20, RoundFormatPx(c.Height)) } });
            continue;
        }
        const nid = `${pageId}-n-${SanitizeFormatId(c.ID, totalElements.Count)}`;
        nodeIdByCell.set(c.ID, nid);
        const parentGid = c.Parent ? groupIdByCell.get(c.Parent) : undefined;
        const accent = c.Style.StrokeColor ?? c.Style.FillColor;
        nodesOut.push({
            ID: nid, PageID: pageId, LayerID: layerId, Kind: MapMxStyleToShapeKind(c.Style), Label: c.Value || 'Node',
            Position: abs, Size: { Width: Math.max(20, RoundFormatPx(c.Width)), Height: Math.max(20, RoundFormatPx(c.Height)) }, Ports: [],
            ...(parentGid ? { GroupID: parentGid } : {}), ...(accent ? { AccentColor: accent } : {}),
        });
    }
    for (const c of cells) {
        if (!c.Edge) continue;
        const srcId = c.Source ? nodeIdByCell.get(c.Source) : undefined, tgtId = c.Target ? nodeIdByCell.get(c.Target) : undefined;
        if (!srcId || !tgtId) {
            losses.push({ Code: 'DRAWIO_UNATTACHED_EDGE', Message: `Edge cell '${c.ID}' does not attach to two vertex nodes and was omitted.`, PageID: pageId, ElementID: c.ID });
            continue;
        }
        BumpImportedElements(totalElements, limits, 'drawio');
        const eid = `${pageId}-e-${SanitizeFormatId(c.ID, totalElements.Count)}`;
        const { Routing, LineStyle } = MapMxEdgeRouting(c.Style);
        const start = MapMxArrowToMarker(c.Style.StartArrow), end = MapMxArrowToMarker(c.Style.EndArrow);
        const sourceSide = InferMxSideFromRatios(c.Style.ExitX, c.Style.ExitY), targetSide = InferMxSideFromRatios(c.Style.EntryX, c.Style.EntryY);
        if (c.Relative && c.Waypoints.length > 0 && c.Parent && !layerIdByCellId.has(c.Parent) && c.Parent !== rootId) {
            warnings.push({ Code: 'DRAWIO_RELATIVE_EDGE_WAYPOINTS', Message: `Relative edge '${eid}' waypoints were converted to page coordinates.`, PageID: pageId, ElementID: eid });
        }
        edgesOut.push({
            ID: eid, PageID: pageId, LayerID: resolveLayer(c), SourceNodeID: srcId, TargetNodeID: tgtId,
            ...(sourceSide ? { SourceSide: sourceSide } : {}), ...(targetSide ? { TargetSide: targetSide } : {}),
            ...(c.Value ? { Label: c.Value } : {}), Routing, LineStyle,
            ...(c.Style.StrokeColor ? { Color: c.Style.StrokeColor } : {}), ...(c.Style.StrokeWidth ? { StrokeWidth: c.Style.StrokeWidth } : {}),
            StartMarker: start.Marker ?? 'none', EndMarker: end.Marker ?? 'arrow',
            ...(start.Cardinality ? { SourceCardinality: start.Cardinality } : {}), ...(end.Cardinality ? { TargetCardinality: end.Cardinality } : {}),
            ...(c.Waypoints.length > 0 ? { Waypoints: c.Waypoints } : {}),
        });
    }
}

function collectRawMxCells(rootEl: StrictXmlElement): RawMxCell[] {
    const out: RawMxCell[] = [];
    for (const child of rootEl.Children) {
        if (child.LocalName === 'mxCell') out.push(parseSingleMxCell(child));
        else if (child.LocalName === 'UserObject' || child.LocalName === 'object') {
            const inner = FindXmlChild(child, 'mxCell');
            if (inner) out.push(parseSingleMxCell(inner, GetXmlAttribute(child, 'id')?.trim(), GetXmlAttribute(child, 'label')));
        }
    }
    return out;
}

function parseSingleMxCell(cellEl: StrictXmlElement, overrideId?: string, overrideLabel?: string): RawMxCell {
    const style = ParseMxStyle(GetXmlAttribute(cellEl, 'style'));
    const rawValue = overrideLabel ?? GetXmlAttribute(cellEl, 'value') ?? '';
    const geom = FindXmlChild(cellEl, 'mxGeometry');
    const waypoints: DiagramPoint[] = [];
    if (geom) {
        for (const arr of FindXmlChildren(geom, 'Array')) {
            if (GetXmlAttribute(arr, 'as') !== 'points') continue;
            for (const ptEl of FindXmlChildren(arr, 'mxPoint')) {
                const px = parseNumAttr(ptEl, 'x', NaN), py = parseNumAttr(ptEl, 'y', NaN);
                if (Number.isFinite(px) && Number.isFinite(py)) waypoints.push({ X: RoundFormatPx(px), Y: RoundFormatPx(py) });
            }
        }
    }
    return {
        ID: overrideId || GetXmlAttribute(cellEl, 'id')?.trim() || '',
        Value: style.Html || rawValue.includes('<') ? StripHtmlToPlainText(rawValue) : rawValue,
        Style: style, Vertex: GetXmlAttribute(cellEl, 'vertex') === '1', Edge: GetXmlAttribute(cellEl, 'edge') === '1',
        Parent: GetXmlAttribute(cellEl, 'parent')?.trim() || undefined, Source: GetXmlAttribute(cellEl, 'source')?.trim() || undefined,
        Target: GetXmlAttribute(cellEl, 'target')?.trim() || undefined, Visible: GetXmlAttribute(cellEl, 'visible') !== '0',
        Locked: GetXmlAttribute(cellEl, 'locked') === '1', X: parseNumAttr(geom, 'x', 0), Y: parseNumAttr(geom, 'y', 0),
        Width: parseNumAttr(geom, 'width', 140), Height: parseNumAttr(geom, 'height', 60),
        Relative: geom ? GetXmlAttribute(geom, 'relative') === '1' : false, Waypoints: waypoints,
    };
}

export function ExportDrawioDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const theme = ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme);
    const compress = options.CompressDrawio === true;
    if (compress && !options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Compressed .drawio export requires a DiagramArchivePort instance.', 'drawio');
    const losses: DiagramFormatDiagnostic[] = [];
    if (normalized.SemanticModel) losses.push({ Code: 'DRAWIO_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was exported as mxGraph cells.` });

    const chunks = (normalized.Pages ?? []).map((page) => {
        const modelXml = renderMxGraphModelXml(
            page,
            (normalized.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, page.ID)),
            normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, page.ID)),
            normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, page.ID)),
            normalized.Edges.filter((e) => DiagramIdsEqual(e.PageID, page.ID)),
            (normalized.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, page.ID)),
            theme, losses,
        );
        if (compress) {
            const b64 = EncodeDiagramBase64(options.Archive!.DeflateRaw(EncodeDiagramUtf8(encodeURIComponent(modelXml))));
            return `  <diagram id="${EscapeFormatXml(page.ID)}" name="${EscapeFormatXml(page.Name)}">${b64}</diagram>`;
        }
        return `  <diagram id="${EscapeFormatXml(page.ID)}" name="${EscapeFormatXml(page.Name)}">\n${modelXml}\n  </diagram>`;
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="MemberJunction">\n${chunks.join('\n')}\n</mxfile>`;
    return {
        Format: 'drawio', MimeType: DRAWIO_MIME_TYPE, FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'diagram')}.drawio`,
        Bytes: EncodeDiagramUtf8(xml), Warnings: [], Losses: losses,
    };
}

function renderMxGraphModelXml(
    page: DiagramPage, layers: readonly DiagramLayer[], nodes: readonly DiagramNode[], groups: readonly DiagramGroup[],
    edges: readonly DiagramEdge[], notes: readonly DiagramAnnotation[],
    theme: ReturnType<typeof ResolveConcreteExportTheme>, losses: DiagramFormatDiagnostic[],
): string {
    const cells: string[] = ['      <mxCell id="0"/>'];
    const layerCell = new DiagramIdMap<string>();
    layers.forEach((l, i) => {
        const cid = i === 0 ? '1' : `layer-${i + 1}`;
        layerCell.Set(l.ID, cid);
        cells.push(`      <mxCell id="${cid}" value="${EscapeFormatXml(l.Name)}" parent="0"${l.Visible ? '' : ' visible="0"'}${l.Locked ? ' locked="1"' : ''}/>`);
    });
    const groupById = new DiagramIdMap<DiagramGroup>();
    const groupCell = new DiagramIdMap<string>(), nodeCell = new DiagramIdMap<string>();
    let seq = 2;
    for (const g of groups) { groupById.Set(g.ID, g); groupCell.Set(g.ID, `g_${seq++}`); }
    for (const g of groups) {
        const pg = g.ParentGroupID ? groupById.Get(g.ParentGroupID) : undefined;
        const parent = pg ? groupCell.Get(pg.ID)! : layerCell.Get(g.LayerID) ?? '1';
        const rx = pg ? RoundFormatPx(g.Position.X - pg.Position.X) : RoundFormatPx(g.Position.X);
        const ry = pg ? RoundFormatPx(g.Position.Y - pg.Position.Y) : RoundFormatPx(g.Position.Y);
        const style = FormatMxVertexStyle(g.Kind, theme.SurfaceCard, ResolveConcreteColorOrFallback(g.AccentColor, theme.BorderStrong), theme.TextPrimary);
        cells.push(`      <mxCell id="${groupCell.Get(g.ID)!}" value="${EscapeFormatXml(g.Label)}" style="${EscapeFormatXml(style)}" vertex="1" parent="${parent}"><mxGeometry x="${rx}" y="${ry}" width="${RoundFormatPx(g.Size.Width)}" height="${RoundFormatPx(g.Size.Height)}" as="geometry"/></mxCell>`);
    }
    for (const n of nodes) {
        const cid = `n_${seq++}`;
        nodeCell.Set(n.ID, cid);
        if (n.Card) losses.push({ Code: 'DRAWIO_CARD_FLATTENED', Message: `Data card on node '${n.ID}' exported as plain vertex.`, PageID: page.ID, ElementID: n.ID });
        const pg = n.GroupID ? groupById.Get(n.GroupID) : undefined;
        const parent = pg ? groupCell.Get(pg.ID)! : layerCell.Get(n.LayerID) ?? '1';
        const rx = pg ? RoundFormatPx(n.Position.X - pg.Position.X) : RoundFormatPx(n.Position.X);
        const ry = pg ? RoundFormatPx(n.Position.Y - pg.Position.Y) : RoundFormatPx(n.Position.Y);
        const style = FormatMxVertexStyle(n.Kind, theme.Surface, ResolveConcreteColorOrFallback(n.AccentColor, theme.Accent), theme.TextPrimary);
        cells.push(`      <mxCell id="${cid}" value="${EscapeFormatXml(n.Label)}" style="${EscapeFormatXml(style)}" vertex="1" parent="${parent}"><mxGeometry x="${rx}" y="${ry}" width="${RoundFormatPx(n.Size.Width)}" height="${RoundFormatPx(n.Size.Height)}" as="geometry"/></mxCell>`);
    }
    for (const a of notes) {
        const style = a.Kind === 'label' ? `text;html=0;strokeColor=none;fillColor=none;fontColor=${theme.TextPrimary};` : FormatMxVertexStyle(a.Kind, theme.Surface, theme.BorderStrong, theme.TextPrimary);
        cells.push(`      <mxCell id="a_${seq++}" value="${EscapeFormatXml(a.Text)}" style="${EscapeFormatXml(style)}" vertex="1" parent="${layerCell.Get(a.LayerID) ?? '1'}"><mxGeometry x="${RoundFormatPx(a.Position.X)}" y="${RoundFormatPx(a.Position.Y)}" width="${RoundFormatPx(a.Size.Width)}" height="${RoundFormatPx(a.Size.Height)}" as="geometry"/></mxCell>`);
    }
    for (const e of edges) {
        const src = nodeCell.Get(e.SourceNodeID), tgt = nodeCell.Get(e.TargetNodeID);
        if (!src || !tgt) continue;
        const sp: string[] = [e.Routing === 'straight' ? 'edgeStyle=none' : 'edgeStyle=orthogonalEdgeStyle'];
        if (e.Routing === 'curved') sp.push('curved=1');
        if (e.LineStyle === 'dashed') sp.push('dashed=1');
        if (e.LineStyle === 'dotted') sp.push('dashed=1', 'dashPattern=1 2');
        sp.push(`strokeColor=${ResolveConcreteColorOrFallback(e.Color, theme.EdgeStroke)}`);
        if (e.StrokeWidth) sp.push(`strokeWidth=${e.StrokeWidth}`);
        sp.push(`startArrow=${MapMarkerToMxArrow(e.StartMarker, e.SourceCardinality)}`, `endArrow=${MapMarkerToMxArrow(e.EndMarker ?? 'arrow', e.TargetCardinality)}`);
        const ex = SideToMxRatios(e.SourceSide), en = SideToMxRatios(e.TargetSide);
        if (ex) sp.push(`exitX=${ex.X}`, `exitY=${ex.Y}`);
        if (en) sp.push(`entryX=${en.X}`, `entryY=${en.Y}`);
        const pts = e.Waypoints?.length ? `<Array as="points">${e.Waypoints.map((pt) => `<mxPoint x="${RoundFormatPx(pt.X)}" y="${RoundFormatPx(pt.Y)}"/>`).join('')}</Array>` : '';
        cells.push(`      <mxCell id="e_${seq++}" value="${EscapeFormatXml(e.Label ?? '')}" style="${EscapeFormatXml(sp.join(';') + ';')}" edge="1" parent="${layerCell.Get(e.LayerID) ?? '1'}" source="${src}" target="${tgt}"><mxGeometry relative="1" as="geometry">${pts}</mxGeometry></mxCell>`);
    }
    return `    <mxGraphModel>\n      <root>\n${cells.join('\n')}\n      </root>\n    </mxGraphModel>`;
}

function parseNumAttr(el: StrictXmlElement | undefined, name: string, fallback: number): number {
    const raw = el ? GetXmlAttribute(el, name) : undefined;
    if (raw === undefined) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
}

function checkTextBudget(text: string, maxBytes: number, file?: string): string {
    const bytes = MeasureUtf8ByteLength(text);
    if (bytes > maxBytes) FailFormat('DRAWIO_BYTE_LIMIT_EXCEEDED', `Input size (${bytes} bytes) exceeds limit (${maxBytes} bytes).`, 'drawio', { File: file });
    return text;
}
