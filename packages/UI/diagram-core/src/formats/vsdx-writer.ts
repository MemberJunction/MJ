/**
 * OPC `.vsdx` drawing package writer (§3.2, PR1-S11).
 */
import { DiagramIdMap, DiagramIdsEqual } from '../ids.js';
import { DiagramPaintComparator, NormalizeDiagramDocument } from '../model-validation.js';
import type {
    DiagramAnnotation, DiagramCardinality, DiagramDocument, DiagramEdge, DiagramEdgeLineStyle, DiagramEdgeRouting,
    DiagramGroup, DiagramLayer, DiagramMarkerKind, DiagramNode, DiagramPage, DiagramPort, DiagramShapeKind,
} from '../types.js';
import {
    AssertProjectedImportNativeTokenBudget, CollectUnemittedAnnotationFieldLosses,
    CollectUnemittedDocumentAndPageFieldLosses, CollectUnemittedEdgeFieldLosses,
    CollectUnemittedGroupFieldLosses, CollectUnemittedNodeFieldLosses, CollectUnemittedPortFieldLosses,
    EnforceStrictExport, EscapeFormatXml, EscapeFormatXmlAttribute, FailFormat,
    ResolveConcreteColorOrFallback, ResolveConcreteExportTheme, ResolveExportFileStem,
    type DiagramExportOptions, type DiagramExportResult, type DiagramFormatDiagnostic,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits } from './limits.js';
import { DRAWING_PX_PER_INCH } from './master-shapes.js';
import { DRAWING_CONTENT_TYPES, DRAWING_REL_TYPES, DRAWING_XML_NAMESPACE, OFFICE_DOC_RELS_NAMESPACE } from './opc-parts.js';
import { OpcPackageBuilder } from './opc-writer.js';

const VSDX_MIME_TYPE = 'application/vnd.ms-visio.drawing.main+xml';
const PAGE_MARGIN_PX = 72; // 0.75-inch outer page margin when computing bounds-based page size

const MASTER_NAMES: Record<DiagramShapeKind | 'connector', string> = {
    process: 'Process', decision: 'Decision', 'start-end': 'Start/End', database: 'Database',
    subprocess: 'Subprocess', data: 'Data', document: 'Document', actor: 'Actor',
    'manual-operation': 'Manual Operation', note: 'Note', sticky: 'Sticky', callout: 'Callout',
    swimlane: 'Swimlane', group: 'Group', lifeline: 'Lifeline', table: 'Table',
    'page-reference': 'Off-page reference', card: 'Process', custom: 'Process', connector: 'Dynamic Connector',
};

const RECT_OUTLINE: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
const STENCIL_REL_OUTLINES: Partial<Record<DiagramShapeKind, ReadonlyArray<readonly [number, number]>>> = {
    decision: [[0.5, 1], [1, 0.5], [0.5, 0], [0, 0.5], [0.5, 1]],
    'start-end': [[0.2, 1], [0.8, 1], [0.95, 0.8], [1, 0.5], [0.95, 0.2], [0.8, 0], [0.2, 0], [0.05, 0.2], [0, 0.5], [0.05, 0.8], [0.2, 1]],
    data: [[0.15, 1], [1, 1], [0.85, 0], [0, 0], [0.15, 1]],
    'manual-operation': [[0, 1], [1, 1], [0.85, 0], [0.15, 0], [0, 1]],
    database: [[0, 0.85], [0.25, 1], [0.75, 1], [1, 0.85], [1, 0.15], [0.75, 0], [0.25, 0], [0, 0.15], [0, 0.85]],
    document: [[0, 1], [1, 1], [1, 0.15], [0.75, 0.05], [0.5, 0.15], [0.25, 0.22], [0, 0.12], [0, 1]],
    note: [[0, 1], [0.82, 1], [1, 0.82], [1, 0], [0, 0], [0, 1]],
    sticky: [[0, 1], [0.82, 1], [1, 0.82], [1, 0], [0, 0], [0, 1]],
    callout: [[0, 1], [1, 1], [1, 0.2], [0.4, 0.2], [0.2, 0], [0.2, 0.2], [0, 0.2], [0, 1]],
    'page-reference': [[0, 1], [1, 1], [1, 0.3], [0.5, 0], [0, 0.3], [0, 1]],
    actor: [[0.35, 1], [0.65, 1], [0.65, 0.7], [0.85, 0.55], [0.65, 0.45], [0.75, 0], [0.5, 0.3], [0.25, 0], [0.35, 0.45], [0.15, 0.55], [0.35, 0.7], [0.35, 1]],
};

interface MasterEntry { MasterId: string; Kind: DiagramShapeKind | 'connector'; Name: string; PartPath: string; }
interface WrittenRef { SheetId: string; PortCellByPortId: Map<string, string>; }

export function ExportVsdxDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    if (!options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Exporting .vsdx archives requires a DiagramArchivePort instance.', 'vsdx');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const totalElements =
        (normalized.Pages?.length ?? 0) +
        (normalized.Layers?.length ?? 0) +
        normalized.Groups.length +
        normalized.Nodes.length +
        normalized.Edges.length +
        (normalized.Annotations?.length ?? 0);
    if (totalElements > limits.MaxImportedElements) {
        FailFormat('ELEMENT_LIMIT_EXCEEDED', `Diagram element count (${totalElements}) exceeds maximum limit (${limits.MaxImportedElements}).`, 'vsdx');
    }
    AssertProjectedImportNativeTokenBudget('vsdx', limits, {
        PagesCount: normalized.Pages?.length ?? 0,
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
        PreservePageSize: true,
        AnnotationsBecomeNodes: true,
        EdgeAlwaysHasRouting: false,
        EdgeAlwaysHasLineStyle: true,
        EdgeAlwaysHasColor: true,
        EdgeAlwaysHasStrokeWidth: false,
    });
    const theme = ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme);
    const losses: DiagramFormatDiagnostic[] = [];
    if (normalized.SemanticModel) losses.push({ Code: 'VSDX_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was exported as standard drawing geometry.` });
    CollectUnemittedDocumentAndPageFieldLosses(normalized, normalized.Pages ?? [], 'VSDX', losses, { SupportsPageSize: true });

    const pkg = new OpcPackageBuilder();
    const docPart = 'visio/document.xml';
    pkg.AddRelationship('', DRAWING_REL_TYPES.Document, docPart);

    const masters = buildMasterCatalog(normalized);
    writeMasters(pkg, docPart, masters, theme.Surface, theme.Accent);

    const pagesPart = 'visio/pages/pages.xml';
    pkg.AddRelationship(docPart, DRAWING_REL_TYPES.Pages, pagesPart);
    pkg.AddXmlPart(docPart, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<VisioDocument xmlns="${DRAWING_XML_NAMESPACE}">\n<DocumentProperties><Title>${EscapeFormatXml(normalized.Title ?? 'Diagram')}</Title></DocumentProperties>\n</VisioDocument>`, DRAWING_CONTENT_TYPES.Document);

    const pageEntriesXml: string[] = [];
    const pages = normalized.Pages ?? [];
    const allLayers = normalized.Layers ?? [];
    for (let idx = 0; idx < pages.length; idx++) {
        const page = pages[idx]!;
        const pageLayers = allLayers.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
        const pageNodes = normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, page.ID));
        const pageGroups = normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, page.ID));
        const pageEdges = normalized.Edges.filter((e) => DiagramIdsEqual(e.PageID, page.ID));
        const pageNotes = (normalized.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, page.ID));
        const { WidthIn, HeightIn } = computePageDimensionsInches(page, pageNodes, pageGroups, pageNotes);
        const pagePart = `visio/pages/page${idx + 1}.xml`;
        const pageRelId = pkg.AddRelationship(pagesPart, DRAWING_REL_TYPES.Page, pagePart);
        for (const m of masters.values()) pkg.AddRelationship(pagePart, DRAWING_REL_TYPES.Master, m.PartPath);

        pkg.AddXmlPart(pagePart, renderPageXml(page, pageLayers, pageNodes, pageGroups, pageEdges, pageNotes, normalized.DefaultRouting, HeightIn, masters, theme, losses), DRAWING_CONTENT_TYPES.Page);
        const layerRows = pageLayers.map((l, i) => `<Row IX="${i}"><Cell N="Name" V="${EscapeFormatXmlAttribute(l.Name)}"/><Cell N="Visible" V="${l.Visible ? '1' : '0'}"/><Cell N="Lock" V="${l.Locked ? '1' : '0'}"/></Row>`).join('');
        pageEntriesXml.push(`<Page ID="${idx + 1}" Name="${EscapeFormatXmlAttribute(page.Name)}" NameU="${EscapeFormatXmlAttribute(page.Name)}"><PageSheet><Cell N="PageWidth" V="${WidthIn}"/><Cell N="PageHeight" V="${HeightIn}"/>${layerRows ? `<Section N="Layer">${layerRows}</Section>` : ''}</PageSheet><Rel r:id="${pageRelId}"/></Page>`);
    }

    pkg.AddXmlPart(pagesPart, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Pages xmlns="${DRAWING_XML_NAMESPACE}" xmlns:r="${OFFICE_DOC_RELS_NAMESPACE}">\n${pageEntriesXml.join('\n')}\n</Pages>`, DRAWING_CONTENT_TYPES.Pages);
    const bytes = pkg.Build(options.Archive, limits);
    return EnforceStrictExport(
        {
            Format: 'vsdx', MimeType: VSDX_MIME_TYPE, FileName: `${ResolveExportFileStem(options.FileName, normalized.Title, 'diagram')}.vsdx`,
            Bytes: bytes, Warnings: [], Losses: losses,
        },
        options,
    );
}

function buildMasterCatalog(doc: DiagramDocument): Map<DiagramShapeKind | 'connector', MasterEntry> {
    const kinds = new Set<DiagramShapeKind | 'connector'>();
    for (const n of doc.Nodes) kinds.add(n.Kind);
    for (const g of doc.Groups) kinds.add(g.Kind);
    for (const a of doc.Annotations ?? []) kinds.add(a.Kind === 'label' ? 'note' : a.Kind);
    if (doc.Edges.length > 0) kinds.add('connector');
    if (kinds.size === 0) kinds.add('process');
    const map = new Map<DiagramShapeKind | 'connector', MasterEntry>();
    let seq = 1;
    for (const kind of [...kinds].sort()) {
        const MasterId = String(seq++);
        map.set(kind, { MasterId, Kind: kind, Name: MASTER_NAMES[kind] ?? 'Process', PartPath: `visio/masters/master${MasterId}.xml` });
    }
    return map;
}

function writeMasters(pkg: OpcPackageBuilder, docPart: string, masters: ReadonlyMap<DiagramShapeKind | 'connector', MasterEntry>, surface: string, accent: string): void {
    const mastersPart = 'visio/masters/masters.xml';
    pkg.AddRelationship(docPart, DRAWING_REL_TYPES.Masters, mastersPart);
    const entries: string[] = [];
    for (const e of masters.values()) {
        const relId = pkg.AddRelationship(mastersPart, DRAWING_REL_TYPES.Master, e.PartPath);
        const shapeXml = e.Kind === 'connector'
            ? `<Shape ID="1" NameU="Dynamic Connector" Type="Shape"><Cell N="ObjType" V="2"/><Cell N="PinX" V="0.5"/><Cell N="PinY" V="0"/><Cell N="Width" V="1"/><Cell N="Height" V="0"/><Cell N="LocPinX" V="0.5"/><Cell N="LocPinY" V="0"/><Cell N="BeginX" V="0"/><Cell N="BeginY" V="0"/><Cell N="EndX" V="1"/><Cell N="EndY" V="0"/><Cell N="LinePattern" V="1"/><Cell N="EndArrow" V="4"/>${renderMasterConnectorGeometryXml()}</Shape>`
            : `<Shape ID="1" NameU="${EscapeFormatXmlAttribute(e.Name)}" Type="Shape"><Cell N="Width" V="1.5"/><Cell N="Height" V="0.75"/><Cell N="FillForegnd" V="${EscapeFormatXmlAttribute(surface)}"/><Cell N="LineColor" V="${EscapeFormatXmlAttribute(accent)}"/>${renderRelativeGeometryXml(e.Kind)}</Shape>`;
        pkg.AddXmlPart(e.PartPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<MasterContents xmlns="${DRAWING_XML_NAMESPACE}"><Shapes>${shapeXml}</Shapes></MasterContents>`, DRAWING_CONTENT_TYPES.Master);
        entries.push(`<Master ID="${e.MasterId}" Name="${EscapeFormatXmlAttribute(e.Name)}" NameU="${EscapeFormatXmlAttribute(e.Name)}"><Rel r:id="${relId}"/></Master>`);
    }
    pkg.AddXmlPart(mastersPart, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Masters xmlns="${DRAWING_XML_NAMESPACE}" xmlns:r="${OFFICE_DOC_RELS_NAMESPACE}">\n${entries.join('\n')}\n</Masters>`, DRAWING_CONTENT_TYPES.Masters);
}

function computePageDimensionsInches(page: DiagramPage, nodes: readonly DiagramNode[], groups: readonly DiagramGroup[], notes: readonly DiagramAnnotation[]): { WidthIn: number; HeightIn: number } {
    let maxX = page.Size?.Width ?? 816, maxY = page.Size?.Height ?? 1056;
    for (const item of [...nodes, ...groups, ...notes]) {
        maxX = Math.max(maxX, item.Position.X + item.Size.Width + PAGE_MARGIN_PX);
        maxY = Math.max(maxY, item.Position.Y + item.Size.Height + PAGE_MARGIN_PX);
    }
    return { WidthIn: roundIn(maxX / DRAWING_PX_PER_INCH), HeightIn: roundIn(maxY / DRAWING_PX_PER_INCH) };
}

function renderPageXml(
    page: DiagramPage, layers: readonly DiagramLayer[], nodes: readonly DiagramNode[], groups: readonly DiagramGroup[],
    edges: readonly DiagramEdge[], notes: readonly DiagramAnnotation[], defaultRouting: DiagramEdgeRouting | undefined,
    pageHIn: number, masters: ReadonlyMap<DiagramShapeKind | 'connector', MasterEntry>,
    theme: ReturnType<typeof ResolveConcreteExportTheme>, losses: DiagramFormatDiagnostic[],
): string {
    const layerIx = new DiagramIdMap<string>();
    layers.forEach((l, i) => { layerIx.Set(l.ID, String(i)); });
    const paintCompare = DiagramPaintComparator([...layers]);
    let nextSheetId = 1;
    const alloc = (): string => String(nextSheetId++);
    const refs = new DiagramIdMap<WrittenRef>();
    const groupKids = new DiagramIdMap<DiagramGroup[]>(), groupNodes = new DiagramIdMap<DiagramNode[]>();
    const rootGroups: DiagramGroup[] = [], rootNodes: DiagramNode[] = [];
    for (const g of groups) {
        if (g.ParentGroupID) { const l = groupKids.Get(g.ParentGroupID) ?? []; l.push(g); groupKids.Set(g.ParentGroupID, l); }
        else rootGroups.push(g);
    }
    for (const n of nodes) {
        if (n.GroupID) { const l = groupNodes.Get(n.GroupID) ?? []; l.push(n); groupNodes.Set(n.GroupID, l); }
        else rootNodes.push(n);
    }

    const writeNode = (n: DiagramNode, originXIn: number, originBottomYIn: number, parentHIn: number, inGroup: boolean, checkNodeFields = true): string => {
        const sheetId = alloc(), master = masters.get(n.Kind) ?? masters.values().next().value!;
        const wIn = roundIn(n.Size.Width / DRAWING_PX_PER_INCH), hIn = roundIn(n.Size.Height / DRAWING_PX_PER_INCH);
        const locX = roundIn(wIn / 2), locY = roundIn(hIn / 2);
        const bottomIn = pageHIn - (n.Position.Y + n.Size.Height) / DRAWING_PX_PER_INCH;
        const pinX = inGroup ? roundIn(n.Position.X / DRAWING_PX_PER_INCH - originXIn + locX) : roundIn(n.Position.X / DRAWING_PX_PER_INCH + locX);
        const pinY = inGroup ? roundIn(bottomIn - originBottomYIn + locY) : roundIn(parentHIn - (n.Position.Y + n.Size.Height / 2) / DRAWING_PX_PER_INCH);
        if (checkNodeFields) {
            if (n.Card) {
                losses.push({ Code: 'VSDX_CARD_FLATTENED', Message: `Data card on node '${n.ID}' exported as static shape placeholder.`, PageID: page.ID, ElementID: n.ID });
            } else if (n.Kind === 'custom' || n.Kind === 'card' || (n.Kind === 'page-reference' && !n.TargetPageID)) {
                losses.push({ Code: 'VSDX_NODE_KIND_LOST', Message: `Node '${n.ID}' kind '${n.Kind}' cannot be preserved in .vsdx export and imports as 'process'.`, PageID: page.ID, ElementID: n.ID });
            }
            for (const p of n.Ports) {
                if (p.Side === 'auto') {
                    losses.push({ Code: 'VSDX_PORT_ATTACHMENT_LOST', Message: `Auto-sided port '${p.ID}' on node '${n.ID}' cannot preserve dynamic placement in .vsdx export.`, PageID: page.ID, ElementID: n.ID });
                }
                CollectUnemittedPortFieldLosses(n.ID, p, page.ID, 'VSDX', losses, { SupportsLabel: true });
            }
            CollectUnemittedNodeFieldLosses(n, page.ID, 'VSDX', losses, { IncludeTargetPage: true });
        }
        const portCell = new Map<string, string>();
        const connSec = renderConnectionsXml(n.Ports, wIn, hIn, portCell);
        const geomSec = renderAbsoluteShapeGeometryXml(n.Kind, wIn, hIn);
        refs.Set(n.ID, { SheetId: sheetId, PortCellByPortId: portCell });
        return `<Shape ID="${sheetId}" Name="${EscapeFormatXmlAttribute(`${master.Name}.${sheetId}`)}" NameU="${EscapeFormatXmlAttribute(master.Name)}" Type="Shape" Master="${master.MasterId}"><Cell N="PinX" V="${pinX}"/><Cell N="PinY" V="${pinY}"/><Cell N="Width" V="${wIn}"/><Cell N="Height" V="${hIn}"/><Cell N="LocPinX" V="${locX}"/><Cell N="LocPinY" V="${locY}"/><Cell N="LayerMember" V="${layerIx.Get(n.LayerID) ?? '0'}"/><Cell N="FillForegnd" V="${EscapeFormatXmlAttribute(theme.Surface)}"/><Cell N="LineColor" V="${EscapeFormatXmlAttribute(ResolveConcreteColorOrFallback(n.AccentColor, theme.Accent))}"/>${geomSec}${connSec}<Text>${EscapeFormatXml(n.Label)}</Text></Shape>`;
    };

    const writeGroup = (g: DiagramGroup, originXIn: number, originBottomYIn: number, inGroup: boolean): { Xml: string; EmittedIds: string[] } => {
        const sheetId = alloc(), master = masters.get(g.Kind) ?? masters.values().next().value!;
        CollectUnemittedGroupFieldLosses(g, page.ID, 'VSDX', losses);
        const wIn = roundIn(g.Size.Width / DRAWING_PX_PER_INCH), hIn = roundIn(g.Size.Height / DRAWING_PX_PER_INCH);
        const locX = roundIn(wIn / 2), locY = roundIn(hIn / 2);
        const leftIn = g.Position.X / DRAWING_PX_PER_INCH, bottomIn = pageHIn - (g.Position.Y + g.Size.Height) / DRAWING_PX_PER_INCH;
        const pinX = inGroup ? roundIn(leftIn - originXIn + locX) : roundIn(leftIn + locX);
        const pinY = inGroup ? roundIn(bottomIn - originBottomYIn + locY) : roundIn(bottomIn + locY);
        const geomSec = renderAbsoluteShapeGeometryXml(g.Kind, wIn, hIn);
        const kidEntries: Array<{ item: { ID: string; LayerID?: string; ZIndex?: number }; rank: number; Xml: string; EmittedIds: string[] }> = [
            ...(groupKids.Get(g.ID) ?? []).map((sg) => {
                const res = writeGroup(sg, leftIn, bottomIn, true);
                return { item: sg, rank: 0, Xml: res.Xml, EmittedIds: res.EmittedIds };
            }),
            ...(groupNodes.Get(g.ID) ?? []).map((m) => ({
                item: m, rank: 2, Xml: writeNode(m, leftIn, bottomIn, hIn, true), EmittedIds: [m.ID],
            })),
        ];
        kidEntries.sort(paintCompare);
        const emittedIds = [g.ID];
        const kids: string[] = [];
        for (const k of kidEntries) {
            kids.push(k.Xml);
            for (const cid of k.EmittedIds) emittedIds.push(cid);
        }
        return {
            Xml: `<Shape ID="${sheetId}" Name="${EscapeFormatXmlAttribute(`${master.Name}.${sheetId}`)}" NameU="${EscapeFormatXmlAttribute(master.Name)}" Type="Group" Master="${master.MasterId}"><Cell N="PinX" V="${pinX}"/><Cell N="PinY" V="${pinY}"/><Cell N="Width" V="${wIn}"/><Cell N="Height" V="${hIn}"/><Cell N="LocPinX" V="${locX}"/><Cell N="LocPinY" V="${locY}"/><Cell N="LayerMember" V="${layerIx.Get(g.LayerID) ?? '0'}"/><Cell N="LineColor" V="${EscapeFormatXmlAttribute(ResolveConcreteColorOrFallback(g.AccentColor, theme.Accent))}"/>${geomSec}<Text>${EscapeFormatXml(g.Label)}</Text>${kids.length ? `<Shapes>${kids.join('')}</Shapes>` : ''}</Shape>`,
            EmittedIds: emittedIds,
        };
    };

    const topShapeEntries: Array<{ item: { ID: string; LayerID?: string; ZIndex?: number }; rank: number; Xml: string; EmittedIds: string[] }> = [
        ...rootGroups.map((g) => {
            const res = writeGroup(g, 0, 0, false);
            return { item: g, rank: 0, Xml: res.Xml, EmittedIds: res.EmittedIds };
        }),
        ...rootNodes.map((n) => ({ item: n, rank: 2, Xml: writeNode(n, 0, 0, pageHIn, false), EmittedIds: [n.ID] })),
        ...notes.map((a) => {
            losses.push({
                Code: 'VSDX_ANNOTATION_CONVERTED_TO_SHAPE',
                Message: `Annotation '${a.ID}' (kind '${a.Kind}') was exported as a shape and will re-import as a node.`,
                PageID: page.ID,
                ElementID: a.ID,
            });
            if (a.Card) losses.push({ Code: 'VSDX_CARD_FLATTENED', Message: `Data card on annotation '${a.ID}' exported as static shape placeholder.`, PageID: page.ID, ElementID: a.ID });
            if (a.Anchor) losses.push({ Code: 'VSDX_ANNOTATION_ANCHOR_FLATTENED', Message: `Annotation anchor on '${a.ID}' cannot be represented in .vsdx export.`, PageID: page.ID, ElementID: a.ID });
            CollectUnemittedAnnotationFieldLosses(a, page.ID, 'VSDX', losses);
            return {
                item: a,
                rank: 3,
                Xml: writeNode({ ID: a.ID, PageID: a.PageID, LayerID: a.LayerID, Kind: a.Kind === 'label' ? 'note' : a.Kind, Label: a.Text, Position: a.Position, Size: a.Size, Ports: [] }, 0, 0, pageHIn, false, false),
                EmittedIds: [a.ID],
            };
        }),
    ];

    const nodeById = new DiagramIdMap<DiagramNode>();
    for (const n of nodes) nodeById.Set(n.ID, n);
    const connMaster = masters.get('connector');
    const connectsXml: string[] = [];

    for (const e of edges) {
        const sRef = refs.Get(e.SourceNodeID), tRef = refs.Get(e.TargetNodeID), sNode = nodeById.Get(e.SourceNodeID), tNode = nodeById.Get(e.TargetNodeID);
        if (!sRef || !tRef || !sNode || !tNode) continue;
        CollectUnemittedEdgeFieldLosses(e, page.ID, 'VSDX', losses);
        const effectiveRouting = e.Routing ?? defaultRouting;
        const sCell = e.SourcePortID ? sRef.PortCellByPortId.get(e.SourcePortID) : undefined;
        const tCell = e.TargetPortID ? tRef.PortCellByPortId.get(e.TargetPortID) : undefined;
        recordVsdxEdgeAttachmentLosses(e, effectiveRouting, sCell, tCell, page.ID, losses);
        const beginArrow = resolveVsdxEndpointArrow(e.StartMarker, e.SourceCardinality, 'none', 'Source', e.ID, page.ID, losses);
        const endArrow = resolveVsdxEndpointArrow(e.EndMarker, e.TargetCardinality, 'arrow', 'Target', e.ID, page.ID, losses);
        const sheetId = alloc();
        const bx = roundIn((sNode.Position.X + sNode.Size.Width / 2) / DRAWING_PX_PER_INCH), by = roundIn(pageHIn - (sNode.Position.Y + sNode.Size.Height / 2) / DRAWING_PX_PER_INCH);
        const ex = roundIn((tNode.Position.X + tNode.Size.Width / 2) / DRAWING_PX_PER_INCH), ey = roundIn(pageHIn - (tNode.Position.Y + tNode.Size.Height / 2) / DRAWING_PX_PER_INCH);
        const cWidth = roundIn(ex - bx), cHeight = roundIn(ey - by);
        const cLocX = roundIn(cWidth / 2), cLocY = roundIn(cHeight / 2);
        const cPinX = roundIn(bx + cLocX), cPinY = roundIn(by + cLocY);
        const geomXml = renderConnectorGeometryXml(e, bx, by, ex, ey, pageHIn);
        const lineWeightXml = e.StrokeWidth !== undefined ? `<Cell N="LineWeight" V="${roundIn(e.StrokeWidth / DRAWING_PX_PER_INCH)}"/>` : '';
        const routeStyleXml = effectiveRouting === 'straight' ? '<Cell N="ShapeRouteStyle" V="16"/>' : '';
        topShapeEntries.push({
            item: e,
            rank: 1,
            Xml: `<Shape ID="${sheetId}" Name="Dynamic Connector.${sheetId}" NameU="Dynamic Connector" Type="Shape"${connMaster ? ` Master="${connMaster.MasterId}"` : ''}><Cell N="ObjType" V="2"/><Cell N="PinX" V="${cPinX}"/><Cell N="PinY" V="${cPinY}"/><Cell N="Width" V="${cWidth}"/><Cell N="Height" V="${cHeight}"/><Cell N="LocPinX" V="${cLocX}"/><Cell N="LocPinY" V="${cLocY}"/><Cell N="BeginX" V="${bx}"/><Cell N="BeginY" V="${by}"/><Cell N="EndX" V="${ex}"/><Cell N="EndY" V="${ey}"/><Cell N="LayerMember" V="${layerIx.Get(e.LayerID) ?? '0'}"/><Cell N="LinePattern" V="${toDrawingLinePattern(e.LineStyle)}"/>${lineWeightXml}${routeStyleXml}<Cell N="LineColor" V="${EscapeFormatXmlAttribute(ResolveConcreteColorOrFallback(e.Color, theme.EdgeStroke))}"/><Cell N="BeginArrow" V="${beginArrow}"/><Cell N="EndArrow" V="${endArrow}"/>${geomXml}${e.Label ? `<Text>${EscapeFormatXml(e.Label)}</Text>` : ''}</Shape>`,
            EmittedIds: [e.ID],
        });
        connectsXml.push(`<Connect FromSheet="${sheetId}" FromCell="BeginX" ToSheet="${sRef.SheetId}" ToCell="${sCell ? `Connections.X${sCell}` : 'PinX'}"/><Connect FromSheet="${sheetId}" FromCell="EndX" ToSheet="${tRef.SheetId}" ToCell="${tCell ? `Connections.X${tCell}` : 'PinX'}"/>`);
    }
    topShapeEntries.sort(paintCompare);
    const emittedOrder: string[] = [];
    const shapesXml: string[] = [];
    for (const entry of topShapeEntries) {
        shapesXml.push(entry.Xml);
        for (const eid of entry.EmittedIds) emittedOrder.push(eid);
    }
    detectVsdxStackingOrderLoss(page.ID, layers, groups, edges, nodes, notes, emittedOrder, losses);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<PageContents xmlns="${DRAWING_XML_NAMESPACE}"><Shapes>${shapesXml.join('')}</Shapes>${connectsXml.length ? `<Connects>${connectsXml.join('')}</Connects>` : ''}</PageContents>`;
}

/** Reports stacking loss whenever .vsdx XML group nesting reorders elements relative to canonical paint order. */
function detectVsdxStackingOrderLoss(
    pageId: string,
    layers: readonly DiagramLayer[],
    groups: readonly DiagramGroup[],
    edges: readonly DiagramEdge[],
    nodes: readonly DiagramNode[],
    notes: readonly DiagramAnnotation[],
    emittedOrder: readonly string[],
    losses: DiagramFormatDiagnostic[],
): void {
    const emittedSet = new DiagramIdMap<number>();
    emittedOrder.forEach((id, idx) => emittedSet.Set(id, idx));
    const expected: Array<{ item: { ID: string; LayerID?: string; ZIndex?: number }; rank: number }> = [
        ...groups.filter((g) => emittedSet.Has(g.ID)).map((g) => ({ item: g, rank: 0 })),
        ...edges.filter((e) => emittedSet.Has(e.ID)).map((e) => ({ item: e, rank: 1 })),
        ...nodes.filter((n) => emittedSet.Has(n.ID)).map((n) => ({ item: n, rank: 2 })),
        ...notes.filter((a) => emittedSet.Has(a.ID)).map((a) => ({ item: a, rank: 3 })),
    ];
    expected.sort(DiagramPaintComparator([...layers]));
    for (let i = 0; i < expected.length && i < emittedOrder.length; i++) {
        if (!DiagramIdsEqual(expected[i]!.item.ID, emittedOrder[i]!)) {
            losses.push({
                Code: 'VSDX_STACKING_ORDER_LOST',
                Message: `Paint order of element '${expected[i]!.item.ID}' (displaced by '${emittedOrder[i]!}') cannot be preserved under .vsdx XML group nesting.`,
                PageID: pageId,
                ElementID: expected[i]!.item.ID,
            });
            return;
        }
    }
}

function renderRelativeGeometryXml(kind: DiagramShapeKind): string {
    const pts = STENCIL_REL_OUTLINES[kind] ?? RECT_OUTLINE;
    const rows = pts.map(([rx, ry], idx) => `<Row T="${idx === 0 ? 'RelMoveTo' : 'RelLineTo'}" IX="${idx + 1}"><Cell N="X" V="${rx}"/><Cell N="Y" V="${ry}"/></Row>`);
    return `<Section N="Geometry" IX="0"><Cell N="NoFill" V="0"/><Cell N="NoLine" V="0"/>${rows.join('')}</Section>`;
}

function renderAbsoluteShapeGeometryXml(kind: DiagramShapeKind, wIn: number, hIn: number): string {
    const pts = STENCIL_REL_OUTLINES[kind] ?? RECT_OUTLINE;
    const rows = pts.map(([rx, ry], idx) => `<Row T="${idx === 0 ? 'MoveTo' : 'LineTo'}" IX="${idx + 1}"><Cell N="X" V="${roundIn(rx * wIn)}"/><Cell N="Y" V="${roundIn(ry * hIn)}"/></Row>`);
    return `<Section N="Geometry" IX="0"><Cell N="NoFill" V="0"/><Cell N="NoLine" V="0"/>${rows.join('')}</Section>`;
}

function renderMasterConnectorGeometryXml(): string {
    return '<Section N="Geometry" IX="0"><Cell N="NoFill" V="1"/><Cell N="NoLine" V="0"/><Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row><Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="0"/></Row></Section>';
}

function renderConnectionsXml(ports: readonly DiagramPort[], wIn: number, hIn: number, portCellByPortId: Map<string, string>): string {
    if (ports.length === 0) return '';
    const rows = ports.map((p, i) => {
        const r = p.OffsetRatio ?? 0.5;
        portCellByPortId.set(p.ID, String(i + 1)); // Visio Connection rows are 0-based (IX=0..) while Connect ToCell is 1-based (Connections.X1..)
        const x = p.Side === 'left' ? 0 : p.Side === 'right' ? wIn : p.Side === 'top' || p.Side === 'bottom' ? wIn * r : wIn / 2;
        const y = p.Side === 'left' || p.Side === 'right' ? hIn * (1 - r) : p.Side === 'top' ? hIn : p.Side === 'bottom' ? 0 : hIn / 2;
        return `<Row IX="${i}"${p.Label ? ` N="${EscapeFormatXmlAttribute(p.Label)}"` : ''}><Cell N="X" V="${roundIn(x)}"/><Cell N="Y" V="${roundIn(y)}"/></Row>`;
    });
    return `<Section N="Connection">${rows.join('')}</Section>`;
}

function renderConnectorGeometryXml(edge: DiagramEdge, bx: number, by: number, ex: number, ey: number, pageHIn: number): string {
    const wps = edge.Waypoints ?? [];
    const rows = [
        '<Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>',
        ...wps.map((wp, i) => `<Row T="LineTo" IX="${i + 2}"><Cell N="X" V="${roundIn(wp.X / DRAWING_PX_PER_INCH - bx)}"/><Cell N="Y" V="${roundIn(pageHIn - wp.Y / DRAWING_PX_PER_INCH - by)}"/></Row>`),
        `<Row T="LineTo" IX="${wps.length + 2}"><Cell N="X" V="${roundIn(ex - bx)}"/><Cell N="Y" V="${roundIn(ey - by)}"/></Row>`,
    ];
    return `<Section N="Geometry" IX="0"><Cell N="NoFill" V="1"/><Cell N="NoLine" V="0"/>${rows.join('')}</Section>`;
}

const VSDX_MARKER_TO_ARROW: Record<DiagramMarkerKind, string> = {
    none: '0',
    'open-arrow': '3',
    arrow: '4',
    triangle: '5',
    circle: '10',
    diamond: '11',
    'open-triangle': '16',
    'open-diamond': '22',
    one: '24',
    'zero-or-one': '25',
    'crow-foot': '27',
    'one-or-many': '28',
    'zero-or-many': '29',
};

function recordVsdxEdgeAttachmentLosses(
    edge: DiagramEdge,
    effectiveRouting: DiagramEdgeRouting | undefined,
    sourcePortCell: string | undefined,
    targetPortCell: string | undefined,
    pageId: string,
    losses: DiagramFormatDiagnostic[],
): void {
    if (effectiveRouting === 'curved') {
        losses.push({
            Code: 'VSDX_EDGE_ROUTING_LOST',
            Message: `Curved routing on edge '${edge.ID}' was flattened to polyline geometry in .vsdx export.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    }
    if (edge.SourcePortID && !sourcePortCell) {
        losses.push({
            Code: 'VSDX_PORT_ATTACHMENT_LOST',
            Message: `Source port '${edge.SourcePortID}' on edge '${edge.ID}' could not be glued to a connection row.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    } else if (!edge.SourcePortID && edge.SourceSide && edge.SourceSide !== 'auto') {
        losses.push({
            Code: 'VSDX_EDGE_SIDE_LOST',
            Message: `Source side '${edge.SourceSide}' on edge '${edge.ID}' cannot be preserved without a glued port in .vsdx export.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    }
    if (edge.TargetPortID && !targetPortCell) {
        losses.push({
            Code: 'VSDX_PORT_ATTACHMENT_LOST',
            Message: `Target port '${edge.TargetPortID}' on edge '${edge.ID}' could not be glued to a connection row.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    } else if (!edge.TargetPortID && edge.TargetSide && edge.TargetSide !== 'auto') {
        losses.push({
            Code: 'VSDX_EDGE_SIDE_LOST',
            Message: `Target side '${edge.TargetSide}' on edge '${edge.ID}' cannot be preserved without a glued port in .vsdx export.`,
            PageID: pageId,
            ElementID: edge.ID,
        });
    }
}

function resolveVsdxEndpointArrow(
    marker: DiagramMarkerKind | undefined,
    cardinality: DiagramCardinality | undefined,
    defaultMarker: DiagramMarkerKind,
    endpointLabel: 'Source' | 'Target',
    edgeId: string,
    pageId: string,
    losses: DiagramFormatDiagnostic[],
): string {
    if (cardinality && marker && marker !== 'none' && marker !== 'arrow' && marker !== cardinality) {
        losses.push({
            Code: 'VSDX_EDGE_MARKER_LOST',
            Message: `${endpointLabel} marker '${marker}' on edge '${edgeId}' was superseded by cardinality '${cardinality}' in .vsdx export.`,
            PageID: pageId,
            ElementID: edgeId,
        });
    }
    const effective = cardinality ?? marker ?? defaultMarker;
    if (Object.hasOwn(VSDX_MARKER_TO_ARROW, effective)) return VSDX_MARKER_TO_ARROW[effective];
    losses.push({
        Code: 'VSDX_EDGE_MARKER_LOST',
        Message: `${endpointLabel} marker '${effective}' on edge '${edgeId}' is unsupported in .vsdx export.`,
        PageID: pageId,
        ElementID: edgeId,
    });
    return '4';
}

function toDrawingLinePattern(style: DiagramEdgeLineStyle | undefined): string { return style === 'dashed' ? '2' : style === 'dotted' ? '3' : '1'; }
function roundIn(val: number): number { return Math.round(val * 10_000) / 10_000; }
