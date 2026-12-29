/**
 * OPC `.vsdx` drawing package reader (§3.2, PR1-S10).
 */
import { DiagramIdMap, DiagramIdsEqual } from '../ids.js';
import {
    DIAGRAM_SCHEMA_VERSION,
    type DiagramCardinality,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramEdgeLineStyle,
    type DiagramEdgeRouting,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramMarkerKind,
    type DiagramNode,
    type DiagramPage,
    type DiagramPoint,
} from '../types.js';
import { CanonicalOpcPartKey } from './archive-port.js';
import {
    AssertFormatNotAborted,
    BumpImportedElements,
    FailFormat,
    FormatIdAllocator,
    NormalizeImportedDocument,
    RoundFormatPx,
    SanitizeExportFileStem,
    SanitizeFormatId,
    type DiagramAbortSignalLike,
    type DiagramFormatDiagnostic,
    type DiagramImportOptions,
    type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import {
    ApplyDrawingTransform,
    BuildPortsFromConnectionPoints,
    ClassifyDrawingShapeKind,
    ComposeConnectorLocalTransform,
    ComposeShapeLocalTransform,
    ComputeShapeCanvasRect,
    CreateDrawingExpansionBudget,
    DRAWING_PX_PER_INCH,
    DrawingInchesToCanvasPoint,
    HasDrawingRotationOrFlip,
    IDENTITY_DRAWING_TRANSFORM,
    IndexMasterShapes,
    ParseDrawingShapeElement,
    ReadDrawingNumericCell,
    ReadSafeDrawingColor,
    ResolveShapeWithMaster,
    type DrawingAffineTransform,
    type DrawingExpansionBudget,
    type DrawingMasterDefinition,
    type ParsedDrawingShape,
} from './master-shapes.js';
import { DRAWING_REL_TYPES, DRAWING_XML_NAMESPACE, OFFICE_DOC_RELS_NAMESPACE, OpcPackageReader } from './opc-parts.js';
import { CollectXmlText, FindXmlChild, FindXmlChildren, GetXmlAttribute, type StrictXmlElement } from './xml-reader.js';

const DRAWING_NS: ReadonlySet<string> = new Set([DRAWING_XML_NAMESPACE, OFFICE_DOC_RELS_NAMESPACE]);
const DEFAULT_PAGE_WIDTH_INCHES = 8.5; // US Letter default width in inches when PageWidth is omitted
const DEFAULT_PAGE_HEIGHT_INCHES = 11; // US Letter default height in inches when PageHeight is omitted

interface ConnectRecord { FromSheet: string; FromCell: string; ToSheet: string; ToCell: string; }
interface ShapeLayerOverride { OwnLayer: DiagramLayer; AssignedLayer?: DiagramLayer; }

interface PageState {
    PageID: string; PageHeightInches: number; LayerByIx: Map<string, DiagramLayer>; LayerById: DiagramIdMap<DiagramLayer>; DefaultLayerID: string;
    NodeByShapeId: Map<string, DiagramNode>; IdAlloc: FormatIdAllocator;
    Connectors: Array<{ Shape: ParsedDrawingShape; Transform: DrawingAffineTransform; LayerID: string; ZIndex: number; MultiLayerIndices: string[]; LayerOverride?: ShapeLayerOverride }>;
    Nodes: DiagramNode[]; Groups: DiagramGroup[]; Edges: DiagramEdge[];
    Warnings: DiagramFormatDiagnostic[]; Losses: DiagramFormatDiagnostic[];
    TotalElements: { Count: number }; ExpansionBudget: DrawingExpansionBudget;
    Masters: ReadonlyMap<string, DrawingMasterDefinition>; Limits: Readonly<DiagramFormatLimits>;
    NextZIndex: number;
    Signal?: DiagramAbortSignalLike;
}

export function ImportVsdxDiagram(bytes: Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    AssertFormatNotAborted(options.Signal, 'vsdx');
    if (!options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Importing .vsdx archives requires a DiagramArchivePort instance.', 'vsdx');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const pkg = new OpcPackageReader(bytes, options.Archive, limits, options.Signal);

    const documentPart = pkg.ResolveTargetByType('', DRAWING_REL_TYPES.Document);
    if (!documentPart) FailFormat('VSDX_MISSING_DOCUMENT', 'Package _rels/.rels does not contain a drawing document relationship.', 'vsdx', { File: '_rels/.rels' });
    const docXml = pkg.ReadPartXml(documentPart, DRAWING_NS, false, 'skip');
    const title = extractDocumentTitle(docXml, options.FileName);
    const masters = loadMasters(pkg, documentPart, limits, options.Signal);

    const pagesPart = pkg.ResolveTargetByType(documentPart, DRAWING_REL_TYPES.Pages);
    if (!pagesPart) FailFormat('VSDX_MISSING_PAGES', 'Drawing document relationships do not reference a pages index part.', 'vsdx', { File: documentPart });
    const pagesXml = pkg.ReadPartXml(pagesPart, DRAWING_NS, false, 'skip');
    const pageEls = FindXmlChildren(pagesXml, 'Page', DRAWING_XML_NAMESPACE);
    if (pageEls.length === 0) FailFormat('VSDX_EMPTY_PAGES', 'Drawing pages part contains no <Page> definitions.', 'vsdx', { File: pagesPart });
    if (pageEls.length > limits.MaxVsdxPages) {
        FailFormat('VSDX_PAGE_LIMIT_EXCEEDED', `Drawing pages index contains ${pageEls.length} entries, exceeding limit (${limits.MaxVsdxPages}).`, 'vsdx', { File: pagesPart });
    }

    const pages: DiagramPage[] = [], layers: DiagramLayer[] = [], allNodes: DiagramNode[] = [], allGroups: DiagramGroup[] = [], allEdges: DiagramEdge[] = [];
    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const totalElements = { Count: 0 };
    const expansionBudget = CreateDrawingExpansionBudget(limits);
    const idAlloc = new FormatIdAllocator();
    const seenPageParts = new Set<string>();

    for (let idx = 0; idx < pageEls.length; idx++) {
        AssertFormatNotAborted(options.Signal, 'vsdx');
        const pageEl = pageEls[idx]!;
        BumpImportedElements(totalElements, limits, 'vsdx', pageEl.Location);
        const pageId = idAlloc.Allocate(`page-${GetXmlAttribute(pageEl, 'ID')?.trim() || String(idx + 1)}`, `page-${idx + 1}`);
        const pageName = GetXmlAttribute(pageEl, 'Name')?.trim() || GetXmlAttribute(pageEl, 'NameU')?.trim() || `Page ${idx + 1}`;
        const pageSheet = FindXmlChild(pageEl, 'PageSheet', DRAWING_XML_NAMESPACE);
        const pageCells = readDirectCells(pageSheet);
        const pageW = Math.max(1, ReadDrawingNumericCell(pageCells, 'PageWidth', DEFAULT_PAGE_WIDTH_INCHES));
        const pageH = Math.max(1, ReadDrawingNumericCell(pageCells, 'PageHeight', DEFAULT_PAGE_HEIGHT_INCHES));
        pages.push({ ID: pageId, Name: pageName, Order: idx, Size: { Width: Math.round(pageW * DRAWING_PX_PER_INCH), Height: Math.round(pageH * DRAWING_PX_PER_INCH) } });

        const pageLayerRes = parsePageLayers(pageSheet, pageId, idAlloc, totalElements, limits);
        for (const layer of pageLayerRes.Layers) layers.push(layer);
        const relEl = FindXmlChild(pageEl, 'Rel', DRAWING_XML_NAMESPACE);
        const relId = relEl ? GetXmlAttribute(relEl, 'id', OFFICE_DOC_RELS_NAMESPACE)?.trim() : undefined;
        const pagePartPath = relId ? pkg.ResolveTargetById(pagesPart, relId) : undefined;
        if (!pagePartPath) {
            warnings.push({ Code: 'VSDX_PAGE_PART_MISSING', Message: `Page '${pageName}' has no resolvable content relationship.`, PageID: pageId });
            continue;
        }
        const pagePartKey = CanonicalOpcPartKey(pagePartPath);
        if (seenPageParts.has(pagePartKey)) {
            FailFormat(
                'VSDX_DUPLICATE_PAGE_PART',
                `Multiple <Page> entries reference the same page content part '${pagePartPath}'.`,
                'vsdx',
                pageEl.Location,
            );
        }
        seenPageParts.add(pagePartKey);
        const pageContentXml = pkg.ReadPartXml(pagePartPath, DRAWING_NS, false, 'skip');
        const state: PageState = {
            PageID: pageId, PageHeightInches: pageH, LayerByIx: pageLayerRes.LayerByIx, LayerById: pageLayerRes.LayerById, DefaultLayerID: pageLayerRes.DefaultLayerID,
            NodeByShapeId: new Map(), IdAlloc: idAlloc, Connectors: [], Nodes: [], Groups: [], Edges: [],
            Warnings: warnings, Losses: losses, TotalElements: totalElements, ExpansionBudget: expansionBudget,
            Masters: masters, Limits: limits, NextZIndex: 0, Signal: options.Signal,
        };
        extractPageContents(pageContentXml, state);
        for (const n of state.Nodes) allNodes.push(n);
        for (const g of state.Groups) allGroups.push(g);
        for (const e of state.Edges) allEdges.push(e);
    }

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `vsdx-${SanitizeFormatId(title.toLowerCase(), 'drawing').slice(0, 48)}`,
        Title: title, Direction: 'horizontal', DefaultRouting: 'orthogonal',
        Pages: pages, Layers: layers, Nodes: allNodes, Edges: allEdges, Groups: allGroups,
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'vsdx', options.FileName), Format: 'vsdx', Warnings: warnings, Losses: losses };
}

function extractDocumentTitle(docXml: StrictXmlElement, fileName?: string): string {
    const props = FindXmlChild(docXml, 'DocumentProperties', DRAWING_XML_NAMESPACE);
    const titleEl = props ? FindXmlChild(props, 'Title', DRAWING_XML_NAMESPACE) : undefined;
    const fromXml = titleEl ? CollectXmlText(titleEl).trim() : undefined;
    if (fromXml) return fromXml;
    const baseName = fileName ? fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1) : '';
    return baseName ? SanitizeExportFileStem(baseName, 'Imported Drawing') : 'Imported Drawing';
}

function loadMasters(
    pkg: OpcPackageReader,
    docPart: string,
    limits: Readonly<DiagramFormatLimits>,
    signal?: DiagramAbortSignalLike,
): Map<string, DrawingMasterDefinition> {
    const masters = new Map<string, DrawingMasterDefinition>();
    const mastersPart = pkg.ResolveTargetByType(docPart, DRAWING_REL_TYPES.Masters);
    if (!mastersPart || !pkg.HasPart(mastersPart)) return masters;
    const mastersXml = pkg.ReadPartXml(mastersPart, DRAWING_NS, false, 'skip');
    const masterEls = FindXmlChildren(mastersXml, 'Master', DRAWING_XML_NAMESPACE);
    if (masterEls.length > limits.MaxVsdxMasters) {
        FailFormat('VSDX_MASTER_LIMIT_EXCEEDED', `Drawing masters index contains ${masterEls.length} entries, exceeding limit (${limits.MaxVsdxMasters}).`, 'vsdx', { File: mastersPart });
    }
    const parsedPartCache = new Map<string, { RootShapes: ParsedDrawingShape[]; ShapesByID: Map<string, ParsedDrawingShape> }>();
    for (const mEl of masterEls) {
        AssertFormatNotAborted(signal, 'vsdx');
        const id = GetXmlAttribute(mEl, 'ID')?.trim();
        if (!id) continue;
        const relEl = FindXmlChild(mEl, 'Rel', DRAWING_XML_NAMESPACE);
        const relId = relEl ? GetXmlAttribute(relEl, 'id', OFFICE_DOC_RELS_NAMESPACE)?.trim() : undefined;
        const partPath = relId ? pkg.ResolveTargetById(mastersPart, relId) : undefined;
        if (!partPath || !pkg.HasPart(partPath)) continue;
        const partKey = CanonicalOpcPartKey(partPath);
        let parsed = parsedPartCache.get(partKey);
        if (!parsed) {
            const shapesEl = FindXmlChild(pkg.ReadPartXml(partPath, DRAWING_NS, false, 'skip'), 'Shapes', DRAWING_XML_NAMESPACE);
            const rootShapes = shapesEl
                ? FindXmlChildren(shapesEl, 'Shape', DRAWING_XML_NAMESPACE).map((s) =>
                    ParseDrawingShapeElement(s, limits.MaxPathCommands, 0, limits.XmlMaxDepth, limits.MaxConnectionPointsPerShape))
                : [];
            parsed = { RootShapes: rootShapes, ShapesByID: IndexMasterShapes(rootShapes) };
            parsedPartCache.set(partKey, parsed);
        }
        const name = GetXmlAttribute(mEl, 'Name')?.trim() ?? '';
        masters.set(id, {
            ID: id, Name: name, NameU: GetXmlAttribute(mEl, 'NameU')?.trim() ?? name,
            BaseMasterID: GetXmlAttribute(mEl, 'BaseID')?.trim() || undefined,
            RootShapes: parsed.RootShapes, ShapesByID: parsed.ShapesByID,
        });
    }
    return masters;
}

function readDirectCells(container: StrictXmlElement | undefined): Map<string, string> {
    const map = new Map<string, string>();
    if (!container) return map;
    for (const c of FindXmlChildren(container, 'Cell', DRAWING_XML_NAMESPACE)) {
        const n = GetXmlAttribute(c, 'N')?.trim(), v = GetXmlAttribute(c, 'V');
        if (n && v !== undefined) map.set(n, v);
    }
    return map;
}

function parsePageLayers(
    pageSheet: StrictXmlElement | undefined,
    pageId: string,
    idAlloc: FormatIdAllocator,
    totalElements: { Count: number },
    limits: Readonly<DiagramFormatLimits>,
): { Layers: DiagramLayer[]; LayerByIx: Map<string, DiagramLayer>; LayerById: DiagramIdMap<DiagramLayer>; DefaultLayerID: string } {
    const out: DiagramLayer[] = [], layerByIx = new Map<string, DiagramLayer>(), layerById = new DiagramIdMap<DiagramLayer>();
    if (pageSheet) {
        for (const sec of FindXmlChildren(pageSheet, 'Section', DRAWING_XML_NAMESPACE)) {
            if (GetXmlAttribute(sec, 'N')?.trim() !== 'Layer') continue;
            for (const row of FindXmlChildren(sec, 'Row', DRAWING_XML_NAMESPACE)) {
                BumpImportedElements(totalElements, limits, 'vsdx', row.Location);
                const ix = GetXmlAttribute(row, 'IX')?.trim() ?? String(out.length);
                const rc = readDirectCells(row);
                const layerId = idAlloc.Allocate(`${pageId}-layer-${ix}`, `${pageId}-layer`);
                const layer: DiagramLayer = { ID: layerId, PageID: pageId, Name: rc.get('Name')?.trim() || `Layer ${out.length + 1}`, Order: out.length, Visible: rc.get('Visible') !== '0', Locked: rc.get('Lock') === '1' };
                layerByIx.set(ix, layer);
                layerById.Set(layerId, layer);
                out.push(layer);
            }
        }
    }
    if (out.length === 0) {
        const defaultId = idAlloc.Allocate(`${pageId}-layer-0`, `${pageId}-layer-0`);
        const defaultLayer: DiagramLayer = { ID: defaultId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false };
        layerByIx.set('0', defaultLayer);
        layerById.Set(defaultId, defaultLayer);
        out.push(defaultLayer);
    }
    return { Layers: out, LayerByIx: layerByIx, LayerById: layerById, DefaultLayerID: out[0]!.ID };
}

function extractPageContents(pageXml: StrictXmlElement, state: PageState): void {
    const connectsEl = FindXmlChild(pageXml, 'Connects', DRAWING_XML_NAMESPACE);
    const connects: ConnectRecord[] = connectsEl
        ? FindXmlChildren(connectsEl, 'Connect', DRAWING_XML_NAMESPACE)
              .map((el) => ({
                  FromSheet: GetXmlAttribute(el, 'FromSheet')?.trim() ?? '',
                  FromCell: GetXmlAttribute(el, 'FromCell')?.trim() ?? '',
                  ToSheet: GetXmlAttribute(el, 'ToSheet')?.trim() ?? '',
                  ToCell: GetXmlAttribute(el, 'ToCell')?.trim() ?? '',
              }))
              .filter((c) => c.FromSheet && c.FromCell && c.ToSheet)
        : [];
    const connectedFrom = new Set(connects.map((c) => c.FromSheet));
    const shapesEl = FindXmlChild(pageXml, 'Shapes', DRAWING_XML_NAMESPACE);
    if (shapesEl) {
        for (const sEl of FindXmlChildren(shapesEl, 'Shape', DRAWING_XML_NAMESPACE)) {
            AssertFormatNotAborted(state.Signal, 'vsdx');
            processShape(
                ParseDrawingShapeElement(sEl, state.Limits.MaxPathCommands, 0, state.Limits.XmlMaxDepth, state.Limits.MaxConnectionPointsPerShape),
                IDENTITY_DRAWING_TRANSFORM, undefined, undefined, connectedFrom, state,
            );
        }
    }
    buildConnectors(connects, state);
}

function processShape(
    rawShape: ParsedDrawingShape, parentTransform: Readonly<DrawingAffineTransform>, parentGroupId: string | undefined,
    parentLayerId: string | undefined, connectedFrom: ReadonlySet<string>, state: PageState, inheritedMasterId?: string,
): void {
    AssertFormatNotAborted(state.Signal, 'vsdx');
    if (rawShape.Deleted === true) return;
    const { Resolved: shape, MasterName: masterName } = ResolveShapeWithMaster(
        rawShape, state.Masters, state.Limits.MaxMasterInheritanceDepth, inheritedMasterId, state.ExpansionBudget,
    );
    if (shape.Deleted === true) return;
    if (shape.Type === 'Guide') return;
    if (shape.Type === 'Foreign') {
        state.Losses.push({ Code: 'VSDX_FOREIGN_OBJECT_OMITTED', Message: `Embedded foreign object shape '${shape.ID}' was omitted.`, PageID: state.PageID, ElementID: shape.ID });
        return;
    }
    const { LayerID: layerId, MultiLayerIndices: multiLayerIndices, LayerOverride: layerOverride } = resolveShapeLayerMembership(shape, parentLayerId, state);
    const classified = ClassifyDrawingShapeKind(shape, masterName);
    const classifiedKind = classified.Kind;
    const isGroupShape = shape.Type === 'Group' && (shape.Children.length > 0 || classifiedKind === 'group' || classifiedKind === 'swimlane');
    const isConn = !isGroupShape && (connectedFrom.has(shape.ID) || shape.Cells.get('ObjType') === '2' || (shape.Cells.has('BeginX') && shape.Cells.has('EndX')));
    BumpImportedElements(state.TotalElements, state.Limits, 'vsdx');
    if (isConn) {
        state.Connectors.push({
            Shape: shape, Transform: parentTransform, LayerID: layerId, ZIndex: state.NextZIndex++,
            MultiLayerIndices: multiLayerIndices, ...(layerOverride ? { LayerOverride: layerOverride } : {}),
        });
        return;
    }
    const localTransform = ComposeShapeLocalTransform(parentTransform, shape.Cells);
    const widthIn = Math.max(0.05, ReadDrawingNumericCell(shape.Cells, 'Width', 1.5));
    const heightIn = Math.max(0.05, ReadDrawingNumericCell(shape.Cells, 'Height', 0.75));
    const rect = ComputeShapeCanvasRect(localTransform, widthIn, heightIn, state.PageHeightInches);
    const elementId = state.IdAlloc.Allocate(`${state.PageID}-s-${shape.ID || String(state.TotalElements.Count)}`, `${state.PageID}-s`);
    const accent = ReadSafeDrawingColor(shape.Cells, 'LineColor') ?? ReadSafeDrawingColor(shape.Cells, 'FillForegnd');

    if (multiLayerIndices.length > 1) {
        state.Losses.push({
            Code: 'VSDX_MULTI_LAYER_MEMBERSHIP_LOST',
            Message: `Shape '${elementId}' belongs to multiple layers (${multiLayerIndices.join(';')}); assigned to single layer '${layerId}'.`,
            PageID: state.PageID,
            ElementID: elementId,
        });
    }
    reportGroupMemberLayerLoss(layerOverride, layerId, elementId, state);

    if (shape.HasApproximatedGeometry) state.Warnings.push({ Code: 'VSDX_APPROXIMATED_GEOMETRY', Message: `Shape '${elementId}' uses curved/NURBS geometry approximated to standard stencil bounds.`, PageID: state.PageID, ElementID: elementId });
    if (shape.HasUnsupportedEffect) state.Warnings.push({ Code: 'VSDX_UNSUPPORTED_EFFECT', Message: `Shape '${elementId}' shadow or gradient effect was omitted.`, PageID: state.PageID, ElementID: elementId });
    if ((shape.UnresolvedConnectionCount ?? 0) > 0) {
        state.Losses.push({
            Code: 'VSDX_UNRESOLVED_CONNECTION_POINT',
            Message: `Shape '${elementId}' has ${shape.UnresolvedConnectionCount} connection row(s) with unresolved X/Y coordinates after master merge.`,
            PageID: state.PageID,
            ElementID: elementId,
        });
    }
    if ((shape.UnresolvedGeometryCount ?? 0) > 0) {
        state.Losses.push({
            Code: 'VSDX_UNRESOLVED_GEOMETRY_ROW',
            Message: `Shape '${elementId}' has ${shape.UnresolvedGeometryCount} geometry row(s) with unresolved X/Y coordinates after master merge.`,
            PageID: state.PageID,
            ElementID: elementId,
        });
    }
    if (HasDrawingRotationOrFlip(localTransform)) {
        state.Warnings.push({
            Code: 'VSDX_SHAPE_TRANSFORM_APPROXIMATED',
            Message: `Rotation or flip transform on shape '${elementId}' was flattened to axis-aligned bounds.`,
            PageID: state.PageID,
            ElementID: elementId,
        });
    }

    if (isGroupShape) {
        const kind = classifiedKind === 'swimlane' ? 'swimlane' : 'group';
        const groupLabel = resolveDrawingShapeLabel(shape, 'Group', elementId, state);
        state.Groups.push({
            ID: elementId, PageID: state.PageID, LayerID: layerId, ZIndex: state.NextZIndex++, Kind: kind, Label: groupLabel,
            Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height },
            ...(parentGroupId ? { ParentGroupID: parentGroupId } : {}), ...(accent ? { AccentColor: accent } : {}),
        });
        for (const child of shape.Children) processShape(child, localTransform, elementId, layerId, connectedFrom, state, shape.MasterID);
        return;
    }

    let kind = classifiedKind;
    if (classified.Unsupported) {
        state.Losses.push({
            Code: 'VSDX_UNSUPPORTED_SHAPE',
            Message: `Unsupported drawing stencil '${classified.SourceStencil ?? 'unknown'}' on shape '${elementId}' fell back to 'process'.`,
            PageID: state.PageID,
            ElementID: elementId,
        });
    }
    if (kind === 'page-reference') {
        kind = 'process';
        state.Losses.push({ Code: 'VSDX_UNLINKED_PAGE_REFERENCE', Message: `Off-page shape '${elementId}' had no valid cross-page target and was imported as 'process'.`, PageID: state.PageID, ElementID: elementId });
    }
    const nodeLabel = resolveDrawingShapeLabel(shape, 'Shape', elementId, state);
    const node: DiagramNode = {
        ID: elementId, PageID: state.PageID, LayerID: layerId, ZIndex: state.NextZIndex++, Kind: kind,
        Label: nodeLabel, Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height },
        Ports: BuildPortsFromConnectionPoints(elementId, shape.ConnectionPoints, widthIn, heightIn, localTransform, state.PageHeightInches, rect),
        ...(parentGroupId ? { GroupID: parentGroupId } : {}), ...(accent ? { AccentColor: accent } : {}),
    };
    state.Nodes.push(node);
    if (shape.ID) state.NodeByShapeId.set(shape.ID, node);
}

function resolveShapeLayerMembership(
    shape: ParsedDrawingShape,
    parentLayerId: string | undefined,
    state: PageState,
): { LayerID: string; MultiLayerIndices: string[]; LayerOverride?: ShapeLayerOverride } {
    const raw = shape.Cells.get('LayerMember')?.trim();
    const uniqueIndices: string[] = [];
    if (raw) {
        const seen = new Set<string>();
        for (const part of raw.split(';')) {
            const ix = part.trim();
            if (ix && !seen.has(ix)) {
                seen.add(ix);
                uniqueIndices.push(ix);
            }
        }
    }
    let firstResolved: DiagramLayer | undefined;
    let firstVisible: DiagramLayer | undefined;
    for (const ix of uniqueIndices) {
        const layer = state.LayerByIx.get(ix);
        if (!layer) continue;
        if (!firstResolved) firstResolved = layer;
        if (layer.Visible && !firstVisible) {
            firstVisible = layer;
            break;
        }
    }
    const ownLayer = firstVisible ?? firstResolved ?? state.LayerById.Get(state.DefaultLayerID);
    const ownLayerId = ownLayer?.ID ?? state.DefaultLayerID;
    if (parentLayerId) {
        const layerOverride = ownLayer && !DiagramIdsEqual(ownLayerId, parentLayerId)
            ? { OwnLayer: ownLayer, AssignedLayer: state.LayerById.Get(parentLayerId) }
            : undefined;
        return {
            LayerID: parentLayerId,
            MultiLayerIndices: uniqueIndices,
            ...(layerOverride ? { LayerOverride: layerOverride } : {}),
        };
    }
    return {
        LayerID: ownLayerId,
        MultiLayerIndices: uniqueIndices,
    };
}

function reportGroupMemberLayerLoss(
    override: ShapeLayerOverride | undefined,
    assignedLayerId: string,
    elementId: string,
    state: PageState,
): void {
    if (!override) return;
    const ownVis = override.OwnLayer.Visible;
    const assignedVis = override.AssignedLayer ? override.AssignedLayer.Visible : true;
    const assignedName = override.AssignedLayer?.Name ?? assignedLayerId;
    const visibilityNote = ownVis !== assignedVis
        ? ` Visibility changed from ${ownVis ? 'visible' : 'hidden'} to ${assignedVis ? 'visible' : 'hidden'}.`
        : '';
    state.Losses.push({
        Code: 'VSDX_GROUP_MEMBER_LAYER_LOST',
        Message: `Group member '${elementId}' resolved to layer '${override.OwnLayer.Name}' (${override.OwnLayer.ID}) but was assigned to parent group's layer '${assignedName}' (${assignedLayerId}).${visibilityNote}`,
        PageID: state.PageID,
        ElementID: elementId,
    });
}

function resolveDrawingShapeLabel(shape: ParsedDrawingShape, fallbackDefault: string, elementId: string, state: PageState): string {
    if (shape.HasText) return shape.Text;
    const fallback = shape.Name || fallbackDefault;
    state.Warnings.push({
        Code: 'VSDX_MISSING_SHAPE_LABEL',
        Message: `Drawing shape '${elementId}' had no <Text> element; fell back to '${fallback}'.`,
        PageID: state.PageID,
        ElementID: elementId,
    });
    return fallback;
}

function buildConnectors(connects: readonly ConnectRecord[], state: PageState): void {
    const byFrom = new Map<string, ConnectRecord[]>();
    for (const c of connects) {
        const list = byFrom.get(c.FromSheet) ?? [];
        list.push(c);
        byFrom.set(c.FromSheet, list);
    }
    for (const item of state.Connectors) {
        const shape = item.Shape;
        const list = byFrom.get(shape.ID) ?? [];
        const beginConn = list.find((c) => c.FromCell === 'BeginX' || c.FromCell === 'BeginY');
        const endConn = list.find((c) => c.FromCell === 'EndX' || c.FromCell === 'EndY');
        const src = beginConn ? state.NodeByShapeId.get(beginConn.ToSheet) : undefined;
        const tgt = endConn ? state.NodeByShapeId.get(endConn.ToSheet) : undefined;
        if (!src || !tgt) {
            state.Losses.push({ Code: 'VSDX_UNGLUED_CONNECTOR', Message: `Connector '${shape.ID}' is missing a glued source or target node and was omitted.`, PageID: state.PageID, ElementID: shape.ID });
            continue;
        }
        const edgeId = state.IdAlloc.Allocate(`${state.PageID}-e-${shape.ID || String(state.TotalElements.Count)}`, `${state.PageID}-e`);
        if (item.MultiLayerIndices.length > 1) {
            state.Losses.push({
                Code: 'VSDX_MULTI_LAYER_MEMBERSHIP_LOST',
                Message: `Connector '${edgeId}' belongs to multiple layers (${item.MultiLayerIndices.join(';')}); assigned to single layer '${item.LayerID}'.`,
                PageID: state.PageID,
                ElementID: edgeId,
            });
        }
        reportGroupMemberLayerLoss(item.LayerOverride, item.LayerID, edgeId, state);
        if ((shape.UnresolvedGeometryCount ?? 0) > 0) {
            state.Losses.push({
                Code: 'VSDX_UNRESOLVED_GEOMETRY_ROW',
                Message: `Connector '${edgeId}' has ${shape.UnresolvedGeometryCount} geometry row(s) with unresolved X/Y coordinates after master merge.`,
                PageID: state.PageID,
                ElementID: edgeId,
            });
        }
        const sourcePortId = resolveGluedPortId(src, beginConn?.ToCell, state, edgeId);
        const targetPortId = resolveGluedPortId(tgt, endConn?.ToCell, state, edgeId);
        const waypoints = extractConnectorWaypoints(shape, item.Transform, state.PageHeightInches);
        const color = ReadSafeDrawingColor(shape.Cells, 'LineColor');
        const lineStyle = mapDrawingLinePattern(shape.Cells.get('LinePattern'));
        const lineWeightIn = ReadDrawingNumericCell(shape.Cells, 'LineWeight', 0);
        const strokeWidth = lineWeightIn > 0 ? RoundFormatPx(lineWeightIn * DRAWING_PX_PER_INCH) : undefined;
        const routing: DiagramEdgeRouting | undefined = shape.Cells.get('ShapeRouteStyle')?.trim() === '16' ? 'straight' : undefined;
        const startArrow = mapDrawingArrow(shape.Cells.get('BeginArrow'));
        const endArrow = mapDrawingArrow(shape.Cells.get('EndArrow'));
        if (startArrow.Unmapped) {
            state.Losses.push({
                Code: 'VSDX_UNSUPPORTED_ARROW',
                Message: `Connector '${edgeId}' BeginArrow value '${startArrow.RawValue}' is unsupported and was approximated as '${startArrow.Marker}'.`,
                PageID: state.PageID,
                ElementID: edgeId,
            });
        }
        if (endArrow.Unmapped) {
            state.Losses.push({
                Code: 'VSDX_UNSUPPORTED_ARROW',
                Message: `Connector '${edgeId}' EndArrow value '${endArrow.RawValue}' is unsupported and was approximated as '${endArrow.Marker}'.`,
                PageID: state.PageID,
                ElementID: edgeId,
            });
        }
        state.Edges.push({
            ID: edgeId, PageID: state.PageID, LayerID: item.LayerID, ZIndex: item.ZIndex, SourceNodeID: src.ID, TargetNodeID: tgt.ID,
            ...(sourcePortId ? { SourcePortID: sourcePortId } : {}), ...(targetPortId ? { TargetPortID: targetPortId } : {}),
            ...(shape.Text ? { Label: shape.Text } : {}), ...(routing ? { Routing: routing } : {}),
            ...(lineStyle ? { LineStyle: lineStyle } : {}), ...(strokeWidth ? { StrokeWidth: strokeWidth } : {}),
            ...(color ? { Color: color } : {}), ...(startArrow.Present ? { StartMarker: startArrow.Marker } : {}),
            EndMarker: endArrow.Marker,
            ...(startArrow.Cardinality ? { SourceCardinality: startArrow.Cardinality } : {}),
            ...(endArrow.Cardinality ? { TargetCardinality: endArrow.Cardinality } : {}),
            ...(waypoints.length > 0 ? { Waypoints: waypoints } : {}),
        });
    }
}

function resolveGluedPortId(node: DiagramNode, toCell: string | undefined, state: PageState, edgeId: string): string | undefined {
    const m = toCell ? /^Connections\.[XY](\d+)$/i.exec(toCell.trim()) : null;
    if (!m) return undefined;
    const cellIndex = Number.parseInt(m[1]!, 10);
    if (!Number.isFinite(cellIndex) || cellIndex < 1) return undefined;
    const rowIx = String(cellIndex - 1); // Visio Connections.Xi (1-based) maps to Connection Row IX = i - 1 (0-based)
    const candidateId = `${node.ID}-conn-${rowIx}`;
    if (node.Ports.some((p) => DiagramIdsEqual(p.ID, candidateId))) return candidateId;
    state.Losses.push({
        Code: 'VSDX_MISSING_GLUED_PORT',
        Message: `Connector '${edgeId}' references '${toCell}' (connection row IX=${rowIx}), which does not exist on node '${node.ID}'.`,
        PageID: state.PageID,
        ElementID: edgeId,
    });
    return undefined;
}

function extractConnectorWaypoints(shape: ParsedDrawingShape, parentTransform: Readonly<DrawingAffineTransform>, pageH: number): DiagramPoint[] {
    if (shape.GeometryRows.length <= 2) return [];
    const primarySection = shape.GeometryRows[0]!.SectionIx ?? '0';
    const sectionRows = shape.GeometryRows.filter((r) => (r.SectionIx ?? '0') === primarySection);
    if (sectionRows.length <= 2) return [];
    const { Transform: connectorTransform, Width: w, Height: h } = ComposeConnectorLocalTransform(parentTransform, shape.Cells);
    const out: DiagramPoint[] = [];
    for (const r of sectionRows.slice(1, -1)) {
        if (r.X === undefined || r.Y === undefined) continue;
        const localX = r.Relative ? r.X * w : r.X;
        const localY = r.Relative ? r.Y * h : r.Y;
        const pt = ApplyDrawingTransform(connectorTransform, localX, localY);
        out.push(DrawingInchesToCanvasPoint(pt.X, pt.Y, pageH));
    }
    return out;
}

function mapDrawingLinePattern(raw: string | undefined): DiagramEdgeLineStyle | undefined {
    const v = raw?.trim();
    return v === '2' || v === '4' || v === '9' ? 'dashed' : v === '3' || v === '10' ? 'dotted' : v === '1' ? 'solid' : undefined;
}

const DRAWING_ARROW_MAP: Record<string, { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality }> = {
    '0': { Marker: 'none' },
    '1': { Marker: 'arrow' },
    '2': { Marker: 'arrow' },
    '3': { Marker: 'open-arrow' },
    '4': { Marker: 'arrow' },
    '5': { Marker: 'triangle' },
    '10': { Marker: 'circle' },
    '11': { Marker: 'diamond' },
    '12': { Marker: 'open-arrow' },
    '13': { Marker: 'triangle' },
    '16': { Marker: 'open-triangle' },
    '22': { Marker: 'open-diamond' },
    '24': { Marker: 'one', Cardinality: 'one' },
    '25': { Marker: 'zero-or-one', Cardinality: 'zero-or-one' },
    '27': { Marker: 'crow-foot' },
    '28': { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    '29': { Marker: 'zero-or-many', Cardinality: 'zero-or-many' },
};

interface MappedDrawingArrow {
    Marker: DiagramMarkerKind;
    Cardinality?: DiagramCardinality;
    Present: boolean;
    Unmapped: boolean;
    RawValue?: string;
}

function mapDrawingArrow(raw: string | undefined): MappedDrawingArrow {
    const trimmed = raw?.trim();
    if (!trimmed) return { Marker: 'none', Present: false, Unmapped: false };
    if (Object.hasOwn(DRAWING_ARROW_MAP, trimmed)) {
        const entry = DRAWING_ARROW_MAP[trimmed]!;
        return {
            Marker: entry.Marker,
            ...(entry.Cardinality ? { Cardinality: entry.Cardinality } : {}),
            Present: true,
            Unmapped: false,
        };
    }
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric === 0) {
        return { Marker: 'none', Present: true, Unmapped: false };
    }
    return { Marker: 'arrow', Present: true, Unmapped: true, RawValue: trimmed };
}
