/**
 * Compressed and plain mxGraph (`.drawio`) reader and writer (§3.1–3.2, PR1-S12).
 */
import { DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import { DiagramPaintComparator, NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge,
    type DiagramEdgeRouting, type DiagramGroup, type DiagramLayer, type DiagramNode, type DiagramPage, type DiagramPoint,
} from '../types.js';
import {
    AssertFormatNotAborted, AssertProjectedImportNativeTokenBudget, BumpImportedElements,
    CollectUnemittedAnnotationFieldLosses, CollectUnemittedDocumentAndPageFieldLosses,
    CollectUnemittedEdgeFieldLosses, CollectUnemittedGroupFieldLosses, CollectUnemittedNodeFieldLosses,
    CollectUnemittedPortFieldLosses, CountSerializedXmlEvents, DecodeDiagramBase64Strict, DecodeDiagramUtf8,
    EncodeDiagramBase64, EncodeDiagramUtf8, EnforceStrictExport, EscapeFormatXmlAttribute, FailFormat,
    FormatIdAllocator, MeasureUtf8ByteLength, NormalizeImportedDocument, ResolveConcreteColorOrFallback,
    ResolveConcreteExportTheme, ResolveExportFileStem, RoundFormatPx, SanitizeExportFileStem, SanitizeFormatId,
    SanitizeLoneSurrogates, StripHtmlToPlainText,
    type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramFormatLocation, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import {
    FormatMxArrowStyle, FormatMxVertexStyle, MapMxArrowToMarker,
    MapMxEdgeRouting, MapMxStyleToShapeKind, ParseMxStyle, PortOrSideToMxRatios,
    ResolveMxEndpointAttachment, type MxCellStyle, type ResolvedMxEndpoint,
} from './mx-geometry.js';
import { FindXmlChild, FindXmlChildren, GetXmlAttribute, ParseStrictXmlTree, type StrictXmlElement } from './xml-reader.js';

const DRAWIO_MIME_TYPE = 'application/vnd.jgraph.mxfile';
const EMPTY_NAMESPACES: ReadonlySet<string> = new Set();
const MAX_MX_PARENT_DEPTH = 128; // Maximum mxCell parent-chain nesting depth bounding ancestor traversal
const CENTER_OFFSET_EPSILON = 0.001; // Tolerance treating near-0.5 perimeter offsets as centered side attachments

interface RawMxCell {
    ID: string; RawID: string; Value: string; Style: MxCellStyle; Vertex: boolean; Edge: boolean;
    Parent?: string; Source?: string; Target?: string; Visible: boolean; Locked: boolean;
    X: number; Y: number; Width: number; Height: number; OffsetX: number; OffsetY: number;
    Relative: boolean; Waypoints: DiagramPoint[]; SourceOrder: number; Location?: DiagramFormatLocation;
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
    const idAlloc = new FormatIdAllocator();
    let aggregateBytes = 0;

    if (root.LocalName === 'mxGraphModel') {
        const pageId = idAlloc.Allocate('page-1', 'page-1');
        pages.push({ ID: pageId, Name: 'Page 1', Order: 0 });
        extractMxGraphModel(root, pageId, limits, options.Signal, idAlloc, totalElements, layers, allNodes, allGroups, allEdges, allNotes, warnings, losses);
    } else if (root.LocalName === 'mxfile') {
        const diagEls = FindXmlChildren(root, 'diagram');
        if (diagEls.length === 0) FailFormat('DRAWIO_EMPTY_MXFILE', '<mxfile> contains no <diagram> pages.', 'drawio', root.Location);
        for (let idx = 0; idx < diagEls.length; idx++) {
            AssertFormatNotAborted(options.Signal, 'drawio');
            const diagEl = diagEls[idx]!;
            const pageId = idAlloc.Allocate(`page-${SanitizeFormatId(GetXmlAttribute(diagEl, 'id')?.trim() ?? '', idx + 1)}`, `page-${idx + 1}`);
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
            extractMxGraphModel(modelEl, pageId, limits, options.Signal, idAlloc, totalElements, layers, allNodes, allGroups, allEdges, allNotes, warnings, losses);
        }
    } else {
        FailFormat('DRAWIO_INVALID_ROOT', `Expected <mxfile> or <mxGraphModel> root element, got <${root.LocalName}>.`, 'drawio', root.Location);
    }

    const mxTitle = root.LocalName === 'mxfile' ? GetXmlAttribute(root, 'name')?.trim() : undefined;
    const title = mxTitle || SanitizeExportFileStem(options.FileName, pages[0]?.Name ?? 'Imported mxGraph', true);
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `drawio-${SanitizeFormatId(title, 1)}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: pages, Layers: layers,
        Nodes: allNodes, Edges: allEdges, Groups: allGroups, ...(allNotes.length ? { Annotations: allNotes } : {}),
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'drawio', options.FileName), Format: 'drawio', Warnings: warnings, Losses: losses };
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
    modelEl: StrictXmlElement, pageId: string, limits: Readonly<DiagramFormatLimits>, signal: DiagramAbortSignalLike | undefined,
    idAlloc: FormatIdAllocator, totalElements: { Count: number },
    layersOut: DiagramLayer[], nodesOut: DiagramNode[], groupsOut: DiagramGroup[], edgesOut: DiagramEdge[],
    notesOut: DiagramAnnotation[], warnings: DiagramFormatDiagnostic[], losses: DiagramFormatDiagnostic[],
): void {
    const rootEl = FindXmlChild(modelEl, 'root');
    if (!rootEl) FailFormat('DRAWIO_MISSING_ROOT_CELL', '<mxGraphModel> is missing its <root> element.', 'drawio', modelEl.Location);
    const cells = collectRawMxCells(rootEl, totalElements, limits, signal);
    const cellById = new Map(cells.map((c) => [c.ID, c]));
    const rootId = (cells.find((c) => !c.Parent) ?? cells.find((c) => c.ID === '0'))?.ID ?? '0';
    const maxParentDepth = Math.min(MAX_MX_PARENT_DEPTH, limits.XmlMaxDepth);
    const layerIdByCellId = new Map<string, string>();
    const pageLayers: DiagramLayer[] = [];

    for (const lc of cells.filter((c) => c.Parent === rootId && !c.Vertex && !c.Edge)) {
        const lid = idAlloc.Allocate(`${pageId}-layer-${SanitizeFormatId(lc.ID, pageLayers.length + 1)}`, `${pageId}-layer`);
        layerIdByCellId.set(lc.ID, lid);
        pageLayers.push({ ID: lid, PageID: pageId, Name: lc.Value || `Layer ${pageLayers.length + 1}`, Order: pageLayers.length, Visible: lc.Visible, Locked: lc.Locked });
    }
    if (pageLayers.length === 0) {
        const lid = idAlloc.Allocate(`${pageId}-layer-1`, `${pageId}-layer-1`);
        layerIdByCellId.set('1', lid);
        pageLayers.push({ ID: lid, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false });
    }
    for (const layer of pageLayers) layersOut.push(layer);
    const defaultLayerId = pageLayers[0]!.ID;

    const edgeLabelCellIds = new Set<string>();
    const edgeLabelsByEdgeId = new Map<string, string[]>();
    for (const c of cells) {
        if (!c.Parent || c.Edge) continue;
        const parentCell = cellById.get(c.Parent);
        if (parentCell?.Edge) {
            edgeLabelCellIds.add(c.ID);
            if (c.Value.trim()) {
                const list = edgeLabelsByEdgeId.get(parentCell.ID) ?? [];
                list.push(c.Value.trim());
                edgeLabelsByEdgeId.set(parentCell.ID, list);
            }
        }
    }

    const childCount = new Map<string, number>();
    for (const c of cells) {
        if (c.Vertex && !edgeLabelCellIds.has(c.ID) && c.Parent && !layerIdByCellId.has(c.Parent) && c.Parent !== rootId) {
            childCount.set(c.Parent, (childCount.get(c.Parent) ?? 0) + 1);
        }
    }

    const absCache = new Map<string, DiagramPoint>();
    const depthCache = new Map<string, number>();
    const resolveAbs = (cell: RawMxCell): DiagramPoint => {
        const hit = absCache.get(cell.ID);
        if (hit) return hit;
        const chain: RawMxCell[] = [];
        const inChain = new Set<string>();
        let cur: RawMxCell | undefined = cell;
        let basePt: DiagramPoint = { X: 0, Y: 0 };
        let baseDepth = 0;
        let baseParent: RawMxCell | undefined;
        while (cur && !DiagramIdsEqual(cur.ID, rootId) && !layerIdByCellId.has(cur.ID)) {
            AssertFormatNotAborted(signal, 'drawio');
            const cached = absCache.get(cur.ID);
            if (cached) {
                basePt = cached;
                baseDepth = depthCache.get(cur.ID) ?? 0;
                baseParent = cur;
                break;
            }
            if (inChain.has(cur.ID)) FailFormat('DRAWIO_PARENT_CYCLE', `Cyclic mxCell parent chain at '${cell.ID}'.`, 'drawio');
            inChain.add(cur.ID);
            chain.push(cur);
            if (chain.length > maxParentDepth) {
                FailFormat('DRAWIO_PARENT_DEPTH_EXCEEDED', `mxCell parent chain depth exceeded limit (${maxParentDepth}).`, 'drawio');
            }
            const pid = cur.Parent;
            if (!pid || pid === rootId || layerIdByCellId.has(pid)) break;
            cur = cellById.get(pid);
        }
        if (baseDepth + chain.length > maxParentDepth) {
            FailFormat('DRAWIO_PARENT_DEPTH_EXCEEDED', `mxCell parent chain depth exceeded limit (${maxParentDepth}).`, 'drawio');
        }
        let curPt = basePt;
        let curDepth = baseDepth;
        let parentCell = baseParent;
        for (let i = chain.length - 1; i >= 0; i--) {
            const item = chain[i]!;
            curDepth++;
            const nextX = item.Relative && parentCell ? curPt.X + item.X * parentCell.Width + item.OffsetX : curPt.X + item.X;
            const nextY = item.Relative && parentCell ? curPt.Y + item.Y * parentCell.Height + item.OffsetY : curPt.Y + item.Y;
            curPt = { X: RoundFormatPx(nextX), Y: RoundFormatPx(nextY) };
            absCache.set(item.ID, curPt);
            depthCache.set(item.ID, curDepth);
            parentCell = item;
        }
        return absCache.get(cell.ID) ?? { X: RoundFormatPx(cell.X), Y: RoundFormatPx(cell.Y) };
    };

    const layerCache = new Map<string, string>();
    const resolveLayer = (cell: RawMxCell): string => {
        const hit = layerCache.get(cell.ID);
        if (hit) return hit;
        const chain: string[] = [cell.ID];
        const inChain = new Set<string>([cell.ID]);
        let cur = cell.Parent;
        let resolved = defaultLayerId;
        while (cur && cur !== rootId) {
            AssertFormatNotAborted(signal, 'drawio');
            const direct = layerIdByCellId.get(cur) ?? layerCache.get(cur);
            if (direct) { resolved = direct; break; }
            if (inChain.has(cur)) FailFormat('DRAWIO_PARENT_CYCLE', `Cyclic mxCell parent chain at '${cell.ID}'.`, 'drawio');
            if (chain.length > maxParentDepth) {
                FailFormat('DRAWIO_PARENT_DEPTH_EXCEEDED', `mxCell parent chain depth exceeded limit (${maxParentDepth}).`, 'drawio');
            }
            inChain.add(cur);
            chain.push(cur);
            cur = cellById.get(cur)?.Parent;
        }
        for (const cid of chain) layerCache.set(cid, resolved);
        return resolved;
    };

    const groupIdByCell = new Map<string, string>(), nodeIdByCell = new Map<string, string>();
    const nodeById = new DiagramIdMap<DiagramNode>();
    const expandedPorts = { Count: 0 };
    const emittedInSourceOrder: Array<{ Item: { ZIndex?: number }; Order: number }> = [];
    for (const c of cells) {
        AssertFormatNotAborted(signal, 'drawio');
        if (c.Vertex && !edgeLabelCellIds.has(c.ID) && (c.Style.Swimlane || c.Style.Group || (childCount.get(c.ID) ?? 0) > 0)) {
            groupIdByCell.set(c.ID, idAlloc.Allocate(`${pageId}-g-${SanitizeFormatId(c.RawID, groupIdByCell.size + 1)}`, `${pageId}-g`));
        }
    }
    for (const c of cells) {
        AssertFormatNotAborted(signal, 'drawio');
        const gid = groupIdByCell.get(c.ID);
        if (!gid) continue;
        const parentGid = c.Parent ? groupIdByCell.get(c.Parent) : undefined;
        if (!c.Visible) {
            losses.push({ Code: 'DRAWIO_CELL_VISIBILITY_LOST', Message: `Hidden mxGraph group cell '${c.RawID || c.ID}' imported as visible because visibility is per-layer.`, PageID: pageId, ElementID: gid, Location: c.Location });
        }
        collectMxStyleDiagnostics(c, pageId, gid, warnings, losses);
        const groupSize = resolvePositiveMxSize(c.Width, c.Height, 40, 40, pageId, gid, c.Location, warnings);
        const group: DiagramGroup = {
            ID: gid, PageID: pageId, LayerID: resolveLayer(c), Kind: c.Style.Swimlane ? 'swimlane' : 'group', Label: c.Value,
            Position: resolveAbs(c), Size: groupSize,
            ...(parentGid ? { ParentGroupID: parentGid } : {}), ...(c.Style.StrokeColor ? { AccentColor: c.Style.StrokeColor } : {}),
        };
        groupsOut.push(group);
        emittedInSourceOrder.push({ Item: group, Order: c.SourceOrder });
    }
    for (const c of cells) {
        AssertFormatNotAborted(signal, 'drawio');
        if (!c.Vertex || groupIdByCell.has(c.ID) || edgeLabelCellIds.has(c.ID)) continue;
        const abs = resolveAbs(c), layerId = resolveLayer(c);
        const parentGid = c.Parent ? groupIdByCell.get(c.Parent) : undefined;
        if (c.Style.TextOnly || c.Style.EdgeLabel) {
            const aid = idAlloc.Allocate(`${pageId}-a-${SanitizeFormatId(c.RawID, notesOut.length + 1)}`, `${pageId}-a`);
            if (!c.Visible) {
                losses.push({ Code: 'DRAWIO_CELL_VISIBILITY_LOST', Message: `Hidden mxGraph text cell '${c.RawID || c.ID}' imported as visible because visibility is per-layer.`, PageID: pageId, ElementID: aid, Location: c.Location });
            }
            if (parentGid) {
                warnings.push({
                    Code: 'DRAWIO_GROUP_TEXT_ANCHORED',
                    Message: `Text cell '${c.RawID || c.ID}' inside container '${parentGid}' was imported as a group-anchored label annotation.`,
                    PageID: pageId,
                    ElementID: aid,
                    Location: c.Location,
                });
            }
            collectMxStyleDiagnostics(c, pageId, aid, warnings, losses);
            const noteSize = resolvePositiveMxSize(c.Width, c.Height, 20, 20, pageId, aid, c.Location, warnings);
            const note: DiagramAnnotation = {
                ID: aid, PageID: pageId, LayerID: layerId, Kind: 'label', Text: c.Value, Position: abs,
                Size: noteSize,
                ...(parentGid ? { Anchor: { Kind: 'group', PageID: pageId, ElementID: parentGid } } : {}),
            };
            notesOut.push(note);
            emittedInSourceOrder.push({ Item: note, Order: c.SourceOrder });
            continue;
        }
        const nid = idAlloc.Allocate(`${pageId}-n-${SanitizeFormatId(c.RawID, nodesOut.length + 1)}`, `${pageId}-n`);
        nodeIdByCell.set(c.ID, nid);
        if (!c.Visible) {
            losses.push({ Code: 'DRAWIO_CELL_VISIBILITY_LOST', Message: `Hidden mxGraph vertex cell '${c.RawID || c.ID}' imported as visible because visibility is per-layer.`, PageID: pageId, ElementID: nid, Location: c.Location });
        }
        const accent = c.Style.StrokeColor ?? c.Style.FillColor;
        const mapped = MapMxStyleToShapeKind(c.Style);
        let kind = mapped.Kind;
        if (mapped.Unsupported) {
            losses.push({
                Code: 'DRAWIO_UNSUPPORTED_SHAPE',
                Message: `Unsupported mxGraph shape '${mapped.SourceShape ?? 'unknown'}' on cell '${c.RawID || c.ID}' fell back to 'process'.`,
                PageID: pageId,
                ElementID: nid,
            });
        }
        collectMxStyleDiagnostics(c, pageId, nid, warnings, losses);
        if (kind === 'page-reference') {
            kind = 'process';
            losses.push({ Code: 'DRAWIO_UNLINKED_PAGE_REFERENCE', Message: `Off-page shape '${c.RawID || c.ID}' had no valid cross-page target and was imported as 'process'.`, PageID: pageId, ElementID: nid });
        }
        const nodeSize = resolvePositiveMxSize(c.Width, c.Height, 20, 20, pageId, nid, c.Location, warnings);
        const node: DiagramNode = {
            ID: nid, PageID: pageId, LayerID: layerId, Kind: kind, Label: c.Value,
            Position: abs, Size: nodeSize, Ports: [],
            ...(parentGid ? { GroupID: parentGid } : {}), ...(accent ? { AccentColor: accent } : {}),
        };
        nodesOut.push(node);
        nodeById.Set(nid, node);
        emittedInSourceOrder.push({ Item: node, Order: c.SourceOrder });
    }
    for (const c of cells) {
        AssertFormatNotAborted(signal, 'drawio');
        if (!c.Edge) continue;
        const srcId = c.Source ? nodeIdByCell.get(c.Source) : undefined, tgtId = c.Target ? nodeIdByCell.get(c.Target) : undefined;
        if (!srcId || !tgtId) {
            losses.push({ Code: 'DRAWIO_UNATTACHED_EDGE', Message: `Edge cell '${c.RawID || c.ID}' does not attach to two vertex nodes and was omitted.`, PageID: pageId, ElementID: c.RawID || c.ID });
            continue;
        }
        const eid = idAlloc.Allocate(`${pageId}-e-${SanitizeFormatId(c.RawID, edgesOut.length + 1)}`, `${pageId}-e`);
        if (!c.Visible) {
            losses.push({ Code: 'DRAWIO_CELL_VISIBILITY_LOST', Message: `Hidden mxGraph edge cell '${c.RawID || c.ID}' imported as visible because visibility is per-layer.`, PageID: pageId, ElementID: eid, Location: c.Location });
        }
        collectMxStyleDiagnostics(c, pageId, eid, warnings, losses);
        const { Routing, LineStyle } = MapMxEdgeRouting(c.Style);
        const start = MapMxArrowToMarker(c.Style.StartArrow, c.Style.StartFill);
        const end = MapMxArrowToMarker(c.Style.EndArrow, c.Style.EndFill);
        const srcAttach = applyMxEndpointToNode(nodeById.Get(srcId), ResolveMxEndpointAttachment(c.Style.ExitX, c.Style.ExitY), eid, 'source', pageId, limits, expandedPorts, idAlloc, warnings);
        const tgtAttach = applyMxEndpointToNode(nodeById.Get(tgtId), ResolveMxEndpointAttachment(c.Style.EntryX, c.Style.EntryY), eid, 'target', pageId, limits, expandedPorts, idAlloc, warnings);
        const childLabels = edgeLabelsByEdgeId.get(c.ID);
        const combinedLabel = [c.Value.trim(), ...(childLabels ?? [])].filter(Boolean).join('\n');
        let resolvedWaypoints = c.Waypoints;
        if (c.Waypoints.length > 0 && c.Parent && !layerIdByCellId.has(c.Parent) && c.Parent !== rootId) {
            const parentCell = cellById.get(c.Parent);
            if (parentCell) {
                const offset = resolveAbs(parentCell);
                resolvedWaypoints = c.Waypoints.map((wp) => ({ X: RoundFormatPx(wp.X + offset.X), Y: RoundFormatPx(wp.Y + offset.Y) }));
                warnings.push({ Code: 'DRAWIO_RELATIVE_EDGE_WAYPOINTS', Message: `Container-parented edge '${eid}' waypoints were translated to page coordinates.`, PageID: pageId, ElementID: eid });
            }
        }
        const edge: DiagramEdge = {
            ID: eid, PageID: pageId, LayerID: resolveLayer(c), SourceNodeID: srcId, TargetNodeID: tgtId,
            ...(srcAttach.PortID ? { SourcePortID: srcAttach.PortID } : {}),
            ...(srcAttach.Side ? { SourceSide: srcAttach.Side } : {}),
            ...(tgtAttach.PortID ? { TargetPortID: tgtAttach.PortID } : {}),
            ...(tgtAttach.Side ? { TargetSide: tgtAttach.Side } : {}),
            ...(combinedLabel ? { Label: combinedLabel } : {}), Routing, LineStyle,
            ...(c.Style.StrokeColor ? { Color: c.Style.StrokeColor } : {}), ...(c.Style.StrokeWidth ? { StrokeWidth: c.Style.StrokeWidth } : {}),
            StartMarker: start.Marker ?? 'none', EndMarker: end.Marker ?? 'arrow',
            ...(start.Cardinality ? { SourceCardinality: start.Cardinality } : {}), ...(end.Cardinality ? { TargetCardinality: end.Cardinality } : {}),
            ...(resolvedWaypoints.length > 0 ? { Waypoints: resolvedWaypoints } : {}),
        };
        edgesOut.push(edge);
        emittedInSourceOrder.push({ Item: edge, Order: c.SourceOrder });
    }
    emittedInSourceOrder.sort((a, b) => a.Order - b.Order);
    for (let z = 0; z < emittedInSourceOrder.length; z++) {
        emittedInSourceOrder[z]!.Item.ZIndex = z;
    }
}

function resolvePositiveMxSize(
    rawWidth: number,
    rawHeight: number,
    fallbackWidth: number,
    fallbackHeight: number,
    pageId: string,
    elementId: string,
    location: DiagramFormatLocation | undefined,
    warnings: DiagramFormatDiagnostic[],
): { Width: number; Height: number } {
    const roundedW = RoundFormatPx(rawWidth);
    const roundedH = RoundFormatPx(rawHeight);
    const width = roundedW > 0 ? roundedW : fallbackWidth;
    const height = roundedH > 0 ? roundedH : fallbackHeight;
    if (width !== roundedW || height !== roundedH) {
        warnings.push({
            Code: 'DRAWIO_SIZE_ADJUSTED',
            Message: `Non-positive mxGeometry size (${rawWidth}x${rawHeight}) on '${elementId}' was adjusted to ${width}x${height}.`,
            PageID: pageId,
            ElementID: elementId,
            ...(location ? { Location: location } : {}),
        });
    }
    return { Width: width, Height: height };
}

function collectMxStyleDiagnostics(
    cell: RawMxCell,
    pageId: string,
    elementId: string,
    warnings: DiagramFormatDiagnostic[],
    losses: DiagramFormatDiagnostic[],
): void {
    const s = cell.Style;
    if (s.Image || s.Shape === 'image' || s.BaseShape === 'image') {
        losses.push({
            Code: 'DRAWIO_IMAGE_DROPPED',
            Message: `Image payload on mxGraph cell '${cell.ID}' was dropped during import.`,
            PageID: pageId,
            ElementID: elementId,
        });
    }
    if (s.Rotation !== undefined) {
        warnings.push({
            Code: 'DRAWIO_SHAPE_ROTATION_APPROXIMATED',
            Message: `Rotation (${s.Rotation} deg) on mxGraph cell '${cell.ID}' was flattened to axis-aligned bounds.`,
            PageID: pageId,
            ElementID: elementId,
        });
    }
    if (s.FlipH || s.FlipV) {
        warnings.push({
            Code: 'DRAWIO_SHAPE_TRANSFORM_APPROXIMATED',
            Message: `Flip transform on mxGraph cell '${cell.ID}' was flattened during import.`,
            PageID: pageId,
            ElementID: elementId,
        });
    }
    const droppedStyles: string[] = [];
    if (s.GradientColor) droppedStyles.push('gradientColor');
    if (s.Opacity !== undefined) droppedStyles.push('opacity');
    if (s.FillOpacity !== undefined) droppedStyles.push('fillOpacity');
    if (s.StrokeOpacity !== undefined) droppedStyles.push('strokeOpacity');
    if (s.Shadow) droppedStyles.push('shadow');
    if (s.Glass) droppedStyles.push('glass');
    if (droppedStyles.length > 0) {
        warnings.push({
            Code: 'DRAWIO_VISUAL_STYLE_DROPPED',
            Message: `Unsupported visual style(s) (${droppedStyles.join(', ')}) on mxGraph cell '${cell.ID}' were dropped.`,
            PageID: pageId,
            ElementID: elementId,
        });
    }
}

function applyMxEndpointToNode(
    node: DiagramNode | undefined,
    att: ResolvedMxEndpoint,
    edgeId: string,
    which: 'source' | 'target',
    pageId: string,
    limits: Readonly<DiagramFormatLimits>,
    expandedPorts: { Count: number },
    idAlloc: FormatIdAllocator,
    warnings: DiagramFormatDiagnostic[],
): { Side?: DiagramNode['Ports'][number]['Side']; PortID?: string } {
    if (att.Interior) {
        warnings.push({
            Code: 'DRAWIO_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Interior ${which} attachment coordinates on mxGraph edge '${edgeId}' cannot be mapped to a perimeter side.`,
            PageID: pageId,
            ElementID: edgeId,
        });
        return {};
    }
    if (att.OffPerimeter) {
        warnings.push({
            Code: 'DRAWIO_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Off-perimeter ${which} attachment coordinates on mxGraph edge '${edgeId}' were snapped to the nearest shape edge.`,
            PageID: pageId,
            ElementID: edgeId,
        });
    }
    if (!att.Side) return {};
    if (node && att.OffsetRatio !== undefined && Math.abs(att.OffsetRatio - 0.5) > CENTER_OFFSET_EPSILON) {
        const existing = node.Ports.find((p) => p.Side === att.Side && Math.abs((p.OffsetRatio ?? 0.5) - att.OffsetRatio!) <= CENTER_OFFSET_EPSILON);
        if (existing) return { Side: att.Side, PortID: existing.ID };
        if (node.Ports.length < limits.MaxConnectionPointsPerShape && expandedPorts.Count < limits.MaxExpandedPorts) {
            const portId = idAlloc.Allocate(`${node.ID}-port-${att.Side}`, `${node.ID}-port`);
            node.Ports.push({ ID: portId, Direction: 'both', Side: att.Side, OffsetRatio: att.OffsetRatio });
            expandedPorts.Count++;
            return { Side: att.Side, PortID: portId };
        }
        warnings.push({
            Code: 'DRAWIO_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Off-center ${which} offset (${att.OffsetRatio}) on mxGraph edge '${edgeId}' exceeded port budget and fell back to side '${att.Side}'.`,
            PageID: pageId,
            ElementID: edgeId,
        });
    }
    return { Side: att.Side };
}

function collectRawMxCells(
    rootEl: StrictXmlElement,
    totalElements: { Count: number },
    limits: Readonly<DiagramFormatLimits>,
    signal?: DiagramAbortSignalLike,
): RawMxCell[] {
    const out: RawMxCell[] = [];
    const seenIds = new Set<string>();
    const pushCell = (cell: RawMxCell, loc: DiagramFormatLocation): void => {
        if (cell.RawID) {
            if (seenIds.has(cell.RawID)) {
                FailFormat('DRAWIO_DUPLICATE_CELL_ID', `Duplicate mxCell id '${cell.RawID}' in mxGraphModel.`, 'drawio', loc);
            }
            seenIds.add(cell.RawID);
        }
        out.push(cell);
    };
    for (const child of rootEl.Children) {
        AssertFormatNotAborted(signal, 'drawio');
        if (child.LocalName === 'mxCell') {
            BumpImportedElements(totalElements, limits, 'drawio', child.Location);
            pushCell(parseSingleMxCell(child, out.length, undefined, undefined, signal), child.Location);
        } else if (child.LocalName === 'UserObject' || child.LocalName === 'object') {
            const inner = FindXmlChild(child, 'mxCell');
            if (inner) {
                BumpImportedElements(totalElements, limits, 'drawio', child.Location);
                pushCell(parseSingleMxCell(inner, out.length, GetXmlAttribute(child, 'id')?.trim(), GetXmlAttribute(child, 'label'), signal), child.Location);
            }
        }
    }
    return out;
}

function parseSingleMxCell(cellEl: StrictXmlElement, sourceOrder: number, overrideId?: string, overrideLabel?: string, signal?: DiagramAbortSignalLike): RawMxCell {
    const style = ParseMxStyle(GetXmlAttribute(cellEl, 'style'));
    const rawValue = overrideLabel ?? GetXmlAttribute(cellEl, 'value') ?? '';
    const geom = FindXmlChild(cellEl, 'mxGeometry');
    const waypoints: DiagramPoint[] = [];
    let offsetX = 0, offsetY = 0;
    if (geom) {
        for (const ptEl of FindXmlChildren(geom, 'mxPoint')) {
            if (GetXmlAttribute(ptEl, 'as') === 'offset') {
                offsetX = parseNumAttr(ptEl, 'x', 0);
                offsetY = parseNumAttr(ptEl, 'y', 0);
            }
        }
        for (const arr of FindXmlChildren(geom, 'Array')) {
            if (GetXmlAttribute(arr, 'as') !== 'points') continue;
            for (const ptEl of FindXmlChildren(arr, 'mxPoint')) {
                const px = parseNumAttr(ptEl, 'x', NaN), py = parseNumAttr(ptEl, 'y', NaN);
                if (Number.isFinite(px) && Number.isFinite(py)) waypoints.push({ X: RoundFormatPx(px), Y: RoundFormatPx(py) });
            }
        }
    }
    const rawId = overrideId || GetXmlAttribute(cellEl, 'id')?.trim() || '';
    return {
        ID: rawId || `__anon_${sourceOrder}`,
        RawID: rawId,
        Value: style.Html ? StripHtmlToPlainText(rawValue, signal) : rawValue,
        Style: style, Vertex: GetXmlAttribute(cellEl, 'vertex') === '1', Edge: GetXmlAttribute(cellEl, 'edge') === '1',
        Parent: GetXmlAttribute(cellEl, 'parent')?.trim() || undefined, Source: GetXmlAttribute(cellEl, 'source')?.trim() || undefined,
        Target: GetXmlAttribute(cellEl, 'target')?.trim() || undefined, Visible: GetXmlAttribute(cellEl, 'visible') !== '0',
        Locked: GetXmlAttribute(cellEl, 'locked') === '1', X: parseNumAttr(geom, 'x', 0), Y: parseNumAttr(geom, 'y', 0),
        Width: parseNumAttr(geom, 'width', 140), Height: parseNumAttr(geom, 'height', 60),
        OffsetX: offsetX, OffsetY: offsetY, Relative: geom ? GetXmlAttribute(geom, 'relative') === '1' : false, Waypoints: waypoints,
        SourceOrder: sourceOrder, Location: cellEl.Location,
    };
}

export function ExportDrawioDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const pages = normalized.Pages ?? [];
    const totalCells =
        pages.length +
        (normalized.Layers?.length ?? 0) +
        normalized.Groups.length +
        normalized.Nodes.length +
        (normalized.Annotations?.length ?? 0) +
        normalized.Edges.length;
    if (totalCells > limits.MaxImportedElements) {
        FailFormat('ELEMENT_LIMIT_EXCEEDED', `Exported mxGraph cell count (${totalCells}) exceeds limit (${limits.MaxImportedElements}).`, 'drawio');
    }
    AssertProjectedImportNativeTokenBudget('drawio', limits, {
        PagesCount: pages.length,
        LayersCount: normalized.Layers?.length ?? 0,
        Nodes: normalized.Nodes,
        Groups: normalized.Groups,
        Edges: normalized.Edges,
        Annotations: normalized.Annotations ?? [],
        NodeAlwaysHasAccent: true,
        GroupAlwaysHasAccent: true,
        PreserveNodeGroupId: true,
        PreserveNodeSubtitle: false,
        PreserveNodeTargetPageId: false,
        PreserveGroupParentId: true,
        PreservePageSize: false,
        AnnotationsBecomeNodes: true,
        LabelAnnotationsStayAnnotations: true,
        EdgeAlwaysHasRouting: true,
        EdgeAlwaysHasLineStyle: true,
        EdgeAlwaysHasColor: true,
        EdgeAlwaysHasStrokeWidth: false,
    });
    const theme = ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme);
    const compress = options.CompressDrawio === true;
    if (compress && !options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Compressed .drawio export requires a DiagramArchivePort instance.', 'drawio');
    const losses: DiagramFormatDiagnostic[] = [];
    if (normalized.SemanticModel) losses.push({ Code: 'DRAWIO_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was exported as mxGraph cells.` });
    CollectUnemittedDocumentAndPageFieldLosses(normalized, pages, 'DRAWIO', losses);

    let aggregateCompressedBytes = 0;
    const chunks = pages.map((page) => {
        const modelXml = renderMxGraphModelXml(
            page,
            (normalized.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, page.ID)),
            normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, page.ID)),
            normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, page.ID)),
            normalized.Edges.filter((e) => DiagramIdsEqual(e.PageID, page.ID)),
            (normalized.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, page.ID)),
            normalized.DefaultRouting,
            theme, losses,
        );
        if (compress) {
            const pageEvents = CountSerializedXmlEvents(modelXml);
            if (pageEvents > limits.XmlMaxEvents) {
                FailFormat('XML_EVENT_LIMIT_EXCEEDED', `Exported compressed mxGraph page '${page.Name}' XML event count (${pageEvents}) exceeds limit (${limits.XmlMaxEvents}).`, 'drawio');
            }
            const uriEncodedBytes = EncodeDiagramUtf8(encodeURIComponent(SanitizeLoneSurrogates(modelXml)));
            const decodedBytes = MeasureUtf8ByteLength(modelXml);
            const pageConsumed = Math.max(uriEncodedBytes.byteLength, decodedBytes);
            if (pageConsumed > limits.CompressedPageMaxInflatedBytes) {
                FailFormat('DRAWIO_PAGE_LIMIT_EXCEEDED', `Exported compressed page '${page.Name}' size (${pageConsumed} bytes) exceeds limit (${limits.CompressedPageMaxInflatedBytes} bytes).`, 'drawio');
            }
            aggregateCompressedBytes += pageConsumed;
            if (aggregateCompressedBytes > limits.CompressedPageMaxAggregateBytes) {
                FailFormat('DRAWIO_AGGREGATE_LIMIT_EXCEEDED', `Exported aggregate compressed page size (${aggregateCompressedBytes} bytes) exceeds limit (${limits.CompressedPageMaxAggregateBytes} bytes).`, 'drawio');
            }
            const b64 = EncodeDiagramBase64(options.Archive!.DeflateRaw(uriEncodedBytes));
            return `  <diagram id="${EscapeFormatXmlAttribute(page.ID)}" name="${EscapeFormatXmlAttribute(page.Name)}">${b64}</diagram>`;
        }
        return `  <diagram id="${EscapeFormatXmlAttribute(page.ID)}" name="${EscapeFormatXmlAttribute(page.Name)}">\n${modelXml}\n  </diagram>`;
    });

    const titleAttr = normalized.Title?.trim() ? ` name="${EscapeFormatXmlAttribute(normalized.Title)}"` : '';
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="MemberJunction"${titleAttr}>\n${chunks.join('\n')}\n</mxfile>`;
    const xmlBytes = EncodeDiagramUtf8(xml);
    if (xmlBytes.byteLength > limits.CompressedPageMaxAggregateBytes) {
        FailFormat('BYTE_LIMIT_EXCEEDED', `Exported .drawio size (${xmlBytes.byteLength} bytes) exceeds limit (${limits.CompressedPageMaxAggregateBytes} bytes).`, 'drawio');
    }
    const totalEvents = CountSerializedXmlEvents(xml);
    if (totalEvents > limits.XmlMaxEvents) {
        FailFormat('XML_EVENT_LIMIT_EXCEEDED', `Exported .drawio XML event count (${totalEvents}) exceeds limit (${limits.XmlMaxEvents}).`, 'drawio');
    }
    return EnforceStrictExport(
        {
            Format: 'drawio', MimeType: DRAWIO_MIME_TYPE, FileName: `${ResolveExportFileStem(options.FileName, normalized.Title, 'diagram')}.drawio`,
            Bytes: xmlBytes, Warnings: [], Losses: losses,
        },
        options,
    );
}

function renderMxGraphModelXml(
    page: DiagramPage, layers: readonly DiagramLayer[], nodes: readonly DiagramNode[], groups: readonly DiagramGroup[],
    edges: readonly DiagramEdge[], notes: readonly DiagramAnnotation[], defaultRouting: DiagramEdgeRouting | undefined,
    theme: ReturnType<typeof ResolveConcreteExportTheme>, losses: DiagramFormatDiagnostic[],
): string {
    const cells: string[] = ['      <mxCell id="0"/>'];
    const layerCell = new DiagramIdMap<string>();
    layers.forEach((l, i) => {
        const cid = i === 0 ? '1' : `layer-${i + 1}`;
        layerCell.Set(l.ID, cid);
        cells.push(`      <mxCell id="${cid}" value="${EscapeFormatXmlAttribute(l.Name)}" parent="0"${l.Visible ? '' : ' visible="0"'}${l.Locked ? ' locked="1"' : ''}/>`);
    });
    const groupById = new DiagramIdMap<DiagramGroup>();
    const groupCell = new DiagramIdMap<string>(), nodeCell = new DiagramIdMap<string>();
    const nodeById = new DiagramIdMap<DiagramNode>();
    let seq = 2;
    for (const g of groups) { groupById.Set(g.ID, g); groupCell.Set(g.ID, `g_${seq++}`); }
    for (const n of nodes) { nodeById.Set(n.ID, n); nodeCell.Set(n.ID, `n_${seq++}`); }

    const attachedPortsByNode = new DiagramIdMap<DiagramIdSet>();
    const markAttachedPort = (nodeId: string, portId: string | undefined): void => {
        if (!portId) return;
        let set = attachedPortsByNode.Get(nodeId);
        if (!set) {
            set = new DiagramIdSet();
            attachedPortsByNode.Set(nodeId, set);
        }
        set.Add(portId);
    };
    for (const e of edges) {
        if (!nodeCell.Has(e.SourceNodeID) || !nodeCell.Has(e.TargetNodeID)) continue;
        markAttachedPort(e.SourceNodeID, e.SourcePortID);
        markAttachedPort(e.TargetNodeID, e.TargetPortID);
    }

    const rendered: Array<{ item: { ID: string; LayerID?: string; ZIndex?: number }; rank: number; xml: string }> = [];
    for (const g of groups) {
        CollectUnemittedGroupFieldLosses(g, page.ID, 'DRAWIO', losses);
        const pg = g.ParentGroupID ? groupById.Get(g.ParentGroupID) : undefined;
        const parent = pg ? groupCell.Get(pg.ID)! : layerCell.Get(g.LayerID) ?? '1';
        const rx = pg ? RoundFormatPx(g.Position.X - pg.Position.X) : RoundFormatPx(g.Position.X);
        const ry = pg ? RoundFormatPx(g.Position.Y - pg.Position.Y) : RoundFormatPx(g.Position.Y);
        const style = FormatMxVertexStyle(g.Kind, theme.SurfaceCard, ResolveConcreteColorOrFallback(g.AccentColor, theme.BorderStrong), theme.TextPrimary);
        rendered.push({
            item: g,
            rank: 0,
            xml: `      <mxCell id="${groupCell.Get(g.ID)!}" value="${EscapeFormatXmlAttribute(g.Label)}" style="${EscapeFormatXmlAttribute(style)}" vertex="1" parent="${parent}"><mxGeometry x="${rx}" y="${ry}" width="${RoundFormatPx(g.Size.Width)}" height="${RoundFormatPx(g.Size.Height)}" as="geometry"/></mxCell>`,
        });
    }
    for (const n of nodes) {
        const cid = nodeCell.Get(n.ID)!;
        if (n.Card) {
            losses.push({ Code: 'DRAWIO_CARD_FLATTENED', Message: `Data card on node '${n.ID}' exported as plain vertex.`, PageID: page.ID, ElementID: n.ID });
        } else if (n.Kind === 'custom' || n.Kind === 'card' || n.Kind === 'swimlane' || n.Kind === 'group' || (n.Kind === 'page-reference' && !n.TargetPageID)) {
            losses.push({ Code: 'DRAWIO_NODE_KIND_LOST', Message: `Node '${n.ID}' kind '${n.Kind}' cannot be preserved cleanly in mxGraph export.`, PageID: page.ID, ElementID: n.ID });
        }
        CollectUnemittedNodeFieldLosses(n, page.ID, 'DRAWIO', losses, { IncludeTargetPage: true });
        const attachedPorts = attachedPortsByNode.Get(n.ID);
        for (const p of n.Ports) {
            if (!attachedPorts?.Has(p.ID)) {
                losses.push({
                    Code: 'DRAWIO_UNATTACHED_PORT_LOST',
                    Message: `Unattached port '${p.ID}' on node '${n.ID}' cannot be represented in mxGraph export without a connected edge.`,
                    PageID: page.ID,
                    ElementID: n.ID,
                });
            } else {
                const roundedOffset = RoundFormatPx(Math.max(0, Math.min(1, p.OffsetRatio ?? 0.5)));
                if (p.Side !== 'auto' && Math.abs(roundedOffset - 0.5) <= CENTER_OFFSET_EPSILON) {
                    losses.push({
                        Code: 'DRAWIO_PORT_IDENTITY_LOST',
                        Message: `Centered port '${p.ID}' on node '${n.ID}' (side '${p.Side}', offset ${roundedOffset}) exports as a plain side attachment and loses port identity on re-import.`,
                        PageID: page.ID,
                        ElementID: n.ID,
                    });
                }
                CollectUnemittedPortFieldLosses(n.ID, p, page.ID, 'DRAWIO', losses, { SupportsLabel: false });
            }
        }
        const pg = n.GroupID ? groupById.Get(n.GroupID) : undefined;
        const parent = pg ? groupCell.Get(pg.ID)! : layerCell.Get(n.LayerID) ?? '1';
        const rx = pg ? RoundFormatPx(n.Position.X - pg.Position.X) : RoundFormatPx(n.Position.X);
        const ry = pg ? RoundFormatPx(n.Position.Y - pg.Position.Y) : RoundFormatPx(n.Position.Y);
        const style = FormatMxVertexStyle(n.Kind, theme.Surface, ResolveConcreteColorOrFallback(n.AccentColor, theme.Accent), theme.TextPrimary);
        rendered.push({
            item: n,
            rank: 2,
            xml: `      <mxCell id="${cid}" value="${EscapeFormatXmlAttribute(n.Label)}" style="${EscapeFormatXmlAttribute(style)}" vertex="1" parent="${parent}"><mxGeometry x="${rx}" y="${ry}" width="${RoundFormatPx(n.Size.Width)}" height="${RoundFormatPx(n.Size.Height)}" as="geometry"/></mxCell>`,
        });
    }
    for (const a of notes) {
        if (a.Kind !== 'label') {
            losses.push({
                Code: 'DRAWIO_ANNOTATION_CONVERTED_TO_NODE',
                Message: `Annotation '${a.ID}' (kind '${a.Kind}') was exported as a vertex cell and will re-import as a node.`,
                PageID: page.ID,
                ElementID: a.ID,
            });
        }
        if (a.Card) losses.push({ Code: 'DRAWIO_CARD_FLATTENED', Message: `Data card on annotation '${a.ID}' exported as plain vertex.`, PageID: page.ID, ElementID: a.ID });
        if (a.Anchor) losses.push({ Code: 'DRAWIO_ANNOTATION_ANCHOR_FLATTENED', Message: `Annotation anchor on '${a.ID}' cannot be represented in mxGraph export.`, PageID: page.ID, ElementID: a.ID });
        CollectUnemittedAnnotationFieldLosses(a, page.ID, 'DRAWIO', losses);
        const style = a.Kind === 'label' ? `text;html=0;strokeColor=none;fillColor=none;fontColor=${theme.TextPrimary};` : FormatMxVertexStyle(a.Kind, theme.Surface, theme.BorderStrong, theme.TextPrimary);
        rendered.push({
            item: a,
            rank: 3,
            xml: `      <mxCell id="a_${seq++}" value="${EscapeFormatXmlAttribute(a.Text)}" style="${EscapeFormatXmlAttribute(style)}" vertex="1" parent="${layerCell.Get(a.LayerID) ?? '1'}"><mxGeometry x="${RoundFormatPx(a.Position.X)}" y="${RoundFormatPx(a.Position.Y)}" width="${RoundFormatPx(a.Size.Width)}" height="${RoundFormatPx(a.Size.Height)}" as="geometry"/></mxCell>`,
        });
    }
    for (const e of edges) {
        const src = nodeCell.Get(e.SourceNodeID), tgt = nodeCell.Get(e.TargetNodeID);
        if (!src || !tgt) continue;
        CollectUnemittedEdgeFieldLosses(e, page.ID, 'DRAWIO', losses);
        const effectiveRouting = e.Routing ?? defaultRouting;
        const sp: string[] = [effectiveRouting === 'straight' ? 'edgeStyle=none' : 'edgeStyle=orthogonalEdgeStyle'];
        if (effectiveRouting === 'curved') sp.push('curved=1');
        if (e.LineStyle === 'dashed') sp.push('dashed=1');
        if (e.LineStyle === 'dotted') sp.push('dashed=1', 'dashPattern=1 2');
        sp.push(`strokeColor=${ResolveConcreteColorOrFallback(e.Color, theme.EdgeStroke)}`);
        if (e.StrokeWidth) sp.push(`strokeWidth=${e.StrokeWidth}`);
        if (e.SourceCardinality && e.StartMarker && e.StartMarker !== 'none' && e.StartMarker !== 'arrow' && e.StartMarker !== e.SourceCardinality) {
            losses.push({ Code: 'DRAWIO_EDGE_MARKER_LOST', Message: `Source marker '${e.StartMarker}' on edge '${e.ID}' was superseded by cardinality '${e.SourceCardinality}' in mxGraph export.`, PageID: page.ID, ElementID: e.ID });
        }
        if (e.TargetCardinality && e.EndMarker && e.EndMarker !== 'none' && e.EndMarker !== 'arrow' && e.EndMarker !== e.TargetCardinality) {
            losses.push({ Code: 'DRAWIO_EDGE_MARKER_LOST', Message: `Target marker '${e.EndMarker}' on edge '${e.ID}' was superseded by cardinality '${e.TargetCardinality}' in mxGraph export.`, PageID: page.ID, ElementID: e.ID });
        }
        const startArrowSpec = FormatMxArrowStyle(e.StartMarker, e.SourceCardinality);
        const endArrowSpec = FormatMxArrowStyle(e.EndMarker ?? 'arrow', e.TargetCardinality);
        sp.push(`startArrow=${startArrowSpec.Arrow}`);
        if (startArrowSpec.Fill !== undefined) sp.push(`startFill=${startArrowSpec.Fill}`);
        sp.push(`endArrow=${endArrowSpec.Arrow}`);
        if (endArrowSpec.Fill !== undefined) sp.push(`endFill=${endArrowSpec.Fill}`);
        const exRes = PortOrSideToMxRatios(nodeById.Get(e.SourceNodeID), e.SourcePortID, e.SourceSide);
        const enRes = PortOrSideToMxRatios(nodeById.Get(e.TargetNodeID), e.TargetPortID, e.TargetSide);
        if (exRes.PortLost) losses.push({ Code: 'DRAWIO_PORT_ATTACHMENT_LOST', Message: `Source port '${e.SourcePortID}' on edge '${e.ID}' could not be mapped to concrete mxGraph exit coordinates.`, PageID: page.ID, ElementID: e.ID });
        if (enRes.PortLost) losses.push({ Code: 'DRAWIO_PORT_ATTACHMENT_LOST', Message: `Target port '${e.TargetPortID}' on edge '${e.ID}' could not be mapped to concrete mxGraph entry coordinates.`, PageID: page.ID, ElementID: e.ID });
        if (exRes.Ratios) sp.push(`exitX=${exRes.Ratios.X}`, `exitY=${exRes.Ratios.Y}`);
        if (enRes.Ratios) sp.push(`entryX=${enRes.Ratios.X}`, `entryY=${enRes.Ratios.Y}`);
        const pts = e.Waypoints?.length ? `<Array as="points">${e.Waypoints.map((pt) => `<mxPoint x="${RoundFormatPx(pt.X)}" y="${RoundFormatPx(pt.Y)}"/>`).join('')}</Array>` : '';
        rendered.push({
            item: e,
            rank: 1,
            xml: `      <mxCell id="e_${seq++}" value="${EscapeFormatXmlAttribute(e.Label ?? '')}" style="${EscapeFormatXmlAttribute(sp.join(';') + ';')}" edge="1" parent="${layerCell.Get(e.LayerID) ?? '1'}" source="${src}" target="${tgt}"><mxGeometry relative="1" as="geometry">${pts}</mxGeometry></mxCell>`,
        });
    }
    rendered.sort(DiagramPaintComparator([...layers]));
    for (const entry of rendered) cells.push(entry.xml);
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
