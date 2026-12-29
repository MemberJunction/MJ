/**
 * Standard Import version 1 (`.lucid`) reader and writer (§3.1–3.2, PR1-S13).
 */
import { DiagramIdMap, DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramGroup,
    type DiagramLayer, type DiagramNode, type DiagramPage, type DiagramPoint,
} from '../types.js';
import { ToDiagramArchiveLimits } from './archive-port.js';
import {
    AssertFormatNotAborted, BumpImportedElements, DecodeDiagramUtf8, EncodeDiagramUtf8, FailFormat,
    IsZipSignature, ParseBoundedJson, ResolveConcreteColorOrFallback, ResolveConcreteExportTheme,
    RoundFormatPx, SanitizeExportFileStem, SanitizeFormatId, type DiagramExportOptions,
    type DiagramExportResult, type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import {
    AssertNoExternalAssetUrl, ExtractStandardStyleColor, InferStandardEndpointSide,
    MapKindToStandardShapeType, MapMarkerToStandardEndpoint, MapStandardEndpointMarker,
    MapStandardLineRouting, MapStandardShapeTypeToKind, MapStandardStrokeStyle, SideToStandardPosition,
} from './standard-shapes.js';

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
type PlainRecord = Record<string, unknown>;
function asRecord(val: unknown): PlainRecord | undefined {
    return typeof val === 'object' && val !== null && !Array.isArray(val) ? (val as PlainRecord) : undefined;
}

export function ImportLucidDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    AssertFormatNotAborted(options.Signal, 'lucid');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const jsonText = extractDocumentJsonText(input, options, limits);
    const root = asRecord(ParseBoundedJson(jsonText, limits.StandardImportMaxDocumentBytes, limits.JsonMaxDepth, limits.JsonMaxTokens, 'document.json'));
    if (!root) FailFormat('LUCID_INVALID_SCHEMA', 'Standard Import root must be a JSON object.', 'lucid', { File: 'document.json' });
    if (root.version !== 1) FailFormat('LUCID_UNSUPPORTED_VERSION', `Standard Import version must be 1, got '${String(root.version)}'.`, 'lucid', { File: 'document.json' });
    const rawPages = Array.isArray(root.pages) ? root.pages : null;
    if (!rawPages || rawPages.length === 0) FailFormat('LUCID_MISSING_PAGES', 'Standard Import document requires a non-empty pages array.', 'lucid', { File: 'document.json' });

    const pages: DiagramPage[] = [], layers: DiagramLayer[] = [], allNodes: DiagramNode[] = [], allGroups: DiagramGroup[] = [], allEdges: DiagramEdge[] = [];
    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const totalElements = { Count: 0 };

    for (let idx = 0; idx < rawPages.length; idx++) {
        AssertFormatNotAborted(options.Signal, 'lucid');
        const pageObj = asRecord(rawPages[idx]);
        if (!pageObj) FailFormat('LUCID_INVALID_PAGE', `Page entry at index ${idx} must be an object.`, 'lucid', { File: 'document.json' });
        const rawPageId = typeof pageObj.id === 'string' && pageObj.id.trim() ? pageObj.id.trim() : String(idx + 1);
        const pageId = `page-${SanitizeFormatId(rawPageId, idx + 1)}`;
        const pageName = typeof pageObj.title === 'string' && pageObj.title.trim() ? pageObj.title.trim() : `Page ${idx + 1}`;
        pages.push({ ID: pageId, Name: pageName, Order: idx });
        importStandardPage(pageObj, pageId, limits, totalElements, layers, allNodes, allGroups, allEdges, warnings, losses);
    }

    const title = (typeof root.title === 'string' && root.title.trim()) || SanitizeExportFileStem(options.FileName, pages[0]?.Name ?? 'Imported Standard Diagram');
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `lucid-${SanitizeFormatId(title, 1)}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: pages, Layers: layers, Nodes: allNodes, Edges: allEdges, Groups: allGroups,
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'lucid', Warnings: warnings, Losses: losses };
}

function extractDocumentJsonText(input: string | Uint8Array, options: DiagramImportOptions, limits: Readonly<DiagramFormatLimits>): string {
    if (typeof input === 'string') return input;
    if (!IsZipSignature(input)) return DecodeDiagramUtf8(input, limits.StandardImportMaxDocumentBytes, options.FileName ?? 'document.json');
    if (!options.Archive) FailFormat('ARCHIVE_PORT_REQUIRED', 'Importing .lucid ZIP packages requires a DiagramArchivePort instance.', 'lucid', { File: options.FileName });
    const archiveLimits = ToDiagramArchiveLimits(limits, false);
    archiveLimits.MaxTotalUncompressedBytes = Math.min(archiveLimits.MaxTotalUncompressedBytes, limits.StandardImportMaxTotalBytes);
    let entries: Map<string, Uint8Array>;
    try { entries = options.Archive.ReadZip(input, archiveLimits); }
    catch (err) { FailFormat('LUCID_ARCHIVE_INVALID', err instanceof Error ? err.message : 'Failed to extract Standard Import ZIP archive.', 'lucid', { File: options.FileName }); }

    let totalBytes = 0, dataBytes = 0, imageBytes = 0;
    let documentEntry: Uint8Array | undefined;
    for (const [entryPath, entryData] of entries.entries()) {
        totalBytes += entryData.byteLength;
        if (totalBytes > limits.StandardImportMaxTotalBytes) FailFormat('LUCID_TOTAL_LIMIT_EXCEEDED', `Standard Import archive contents (${totalBytes} bytes) exceed limit (${limits.StandardImportMaxTotalBytes} bytes).`, 'lucid', { File: entryPath });
        if (entryPath === 'document.json') {
            if (entryData.byteLength > limits.StandardImportMaxDocumentBytes) FailFormat('LUCID_DOCUMENT_LIMIT_EXCEEDED', `document.json (${entryData.byteLength} bytes) exceeds limit (${limits.StandardImportMaxDocumentBytes} bytes).`, 'lucid', { File: entryPath });
            documentEntry = entryData;
        } else if (entryPath.startsWith('data/') || entryPath.endsWith('.csv') || entryPath.endsWith('.json')) {
            if ((dataBytes += entryData.byteLength) > limits.StandardImportMaxDataBytes) FailFormat('LUCID_DATA_LIMIT_EXCEEDED', `Standard Import data payload (${dataBytes} bytes) exceeds limit (${limits.StandardImportMaxDataBytes} bytes).`, 'lucid', { File: entryPath });
        } else if (entryPath.startsWith('images/') || IMAGE_EXT_RE.test(entryPath)) {
            if ((imageBytes += entryData.byteLength) > limits.StandardImportMaxImageBytes) FailFormat('LUCID_IMAGE_LIMIT_EXCEEDED', `Standard Import images (${imageBytes} bytes) exceed limit (${limits.StandardImportMaxImageBytes} bytes).`, 'lucid', { File: entryPath });
        }
    }
    if (!documentEntry) FailFormat('LUCID_MISSING_DOCUMENT_JSON', 'Standard Import archive does not contain root document.json.', 'lucid', { File: options.FileName });
    return DecodeDiagramUtf8(documentEntry, limits.StandardImportMaxDocumentBytes, 'document.json');
}

function importStandardPage(
    pageObj: PlainRecord, pageId: string, limits: Readonly<DiagramFormatLimits>, totalElements: { Count: number },
    layersOut: DiagramLayer[], nodesOut: DiagramNode[], groupsOut: DiagramGroup[], edgesOut: DiagramEdge[],
    warnings: DiagramFormatDiagnostic[], losses: DiagramFormatDiagnostic[],
): void {
    const itemLayerMap = new Map<string, string>();
    const pageLayers: DiagramLayer[] = [];
    for (const rawLayer of Array.isArray(pageObj.layers) ? pageObj.layers : []) {
        const lObj = asRecord(rawLayer);
        if (!lObj) continue;
        const rawLid = typeof lObj.id === 'string' && lObj.id.trim() ? lObj.id.trim() : String(pageLayers.length + 1);
        const layerId = `${pageId}-layer-${SanitizeFormatId(rawLid, pageLayers.length + 1)}`;
        pageLayers.push({
            ID: layerId, PageID: pageId, Name: typeof lObj.name === 'string' && lObj.name.trim() ? lObj.name.trim() : `Layer ${pageLayers.length + 1}`,
            Order: pageLayers.length, Visible: lObj.visible !== false, Locked: lObj.locked === true,
        });
        for (const itemId of Array.isArray(lObj.itemIds) ? lObj.itemIds : Array.isArray(lObj.items) ? lObj.items : []) {
            if (typeof itemId === 'string' && itemId.trim()) itemLayerMap.set(itemId.trim(), layerId);
        }
    }
    if (pageLayers.length === 0) pageLayers.push({ ID: `${pageId}-layer-1`, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false });
    layersOut.push(...pageLayers);
    const defaultLayerId = pageLayers[0]!.ID;

    const nodeByRawId = new Map<string, DiagramNode>(), shapeLayerByRawId = new Map<string, string>();
    for (const [i, rawShape] of (Array.isArray(pageObj.shapes) ? pageObj.shapes : []).entries()) {
        const sObj = asRecord(rawShape);
        if (!sObj) continue;
        BumpImportedElements(totalElements, limits, 'lucid');
        for (const field of ['imageUrl', 'url', 'src', 'assetUrl'] as const) AssertNoExternalAssetUrl(sObj[field], `pages.${pageId}.shapes[${i}].${field}`);
        const styleObj = asRecord(sObj.style);
        if (styleObj) {
            AssertNoExternalAssetUrl(styleObj.imageUrl, `pages.${pageId}.shapes[${i}].style.imageUrl`);
            AssertNoExternalAssetUrl(asRecord(styleObj.fill)?.url, `pages.${pageId}.shapes[${i}].style.fill.url`);
        }
        const rawId = typeof sObj.id === 'string' && sObj.id.trim() ? sObj.id.trim() : `shape-${i + 1}`;
        const nodeId = `${pageId}-s-${SanitizeFormatId(rawId, i + 1)}`;
        const rawType = typeof sObj.type === 'string' ? sObj.type : 'process';
        const { Kind, Unsupported } = MapStandardShapeTypeToKind(rawType);
        if (Unsupported) losses.push({ Code: 'LUCID_UNSUPPORTED_SHAPE', Message: `Standard Import shape type '${rawType}' on '${rawId}' mapped to fallback 'process'.`, PageID: pageId, ElementID: nodeId });
        const box = extractBoundingBox(sObj, pageId, rawId);
        if (box.Rotation !== 0) warnings.push({ Code: 'LUCID_SHAPE_ROTATION_APPROXIMATED', Message: `Rotation (${box.Rotation} rad) on shape '${rawId}' was flattened to axis-aligned bounds.`, PageID: pageId, ElementID: nodeId });
        const accent = ExtractStandardStyleColor(styleObj, 'stroke') ?? ExtractStandardStyleColor(styleObj, 'fill');
        const layerId = itemLayerMap.get(rawId) ?? defaultLayerId;
        shapeLayerByRawId.set(rawId, layerId);
        const node: DiagramNode = {
            ID: nodeId, PageID: pageId, LayerID: layerId, Kind, Label: extractStandardText(sObj.text) || rawId,
            Position: { X: box.X, Y: box.Y }, Size: { Width: box.Width, Height: box.Height }, Ports: [], ...(accent ? { AccentColor: accent } : {}),
        };
        nodesOut.push(node);
        nodeByRawId.set(rawId, node);
    }

    for (const [i, rawGroup] of (Array.isArray(pageObj.groups) ? pageObj.groups : []).entries()) {
        const gObj = asRecord(rawGroup);
        if (!gObj) continue;
        BumpImportedElements(totalElements, limits, 'lucid');
        const rawId = typeof gObj.id === 'string' && gObj.id.trim() ? gObj.id.trim() : `group-${i + 1}`;
        const memberRaw = Array.isArray(gObj.members) ? gObj.members : Array.isArray(gObj.itemIds) ? gObj.itemIds : [];
        const members = memberRaw.map((m) => (typeof m === 'string' ? nodeByRawId.get(m.trim()) : undefined)).filter((n): n is DiagramNode => Boolean(n));
        const groupId = `${pageId}-g-${SanitizeFormatId(rawId, i + 1)}`;
        const groupLayerId = itemLayerMap.get(rawId) ?? members[0]?.LayerID ?? defaultLayerId;
        const bounds = computeGroupBox(gObj, members);
        groupsOut.push({
            ID: groupId, PageID: pageId, LayerID: groupLayerId, Kind: gObj.type === 'swimlane' ? 'swimlane' : 'group',
            Label: extractStandardText(gObj.title) || extractStandardText(gObj.name) || extractStandardText(gObj.text) || `Group ${i + 1}`,
            Position: { X: bounds.X, Y: bounds.Y }, Size: { Width: bounds.Width, Height: bounds.Height },
        });
        for (const m of members) { m.LayerID = groupLayerId; m.GroupID = groupId; }
    }

    for (const [i, rawLine] of (Array.isArray(pageObj.lines) ? pageObj.lines : []).entries()) {
        const lObj = asRecord(rawLine);
        if (!lObj) continue;
        const rawId = typeof lObj.id === 'string' && lObj.id.trim() ? lObj.id.trim() : `line-${i + 1}`;
        const ep1 = asRecord(lObj.endpoint1), ep2 = asRecord(lObj.endpoint2);
        const t1 = typeof ep1?.type === 'string' ? ep1.type : '', t2 = typeof ep2?.type === 'string' ? ep2.type : '';
        if (t1 === 'lineEndpoint' || t2 === 'lineEndpoint') {
            losses.push({ Code: 'LUCID_LINE_TO_LINE_ATTACHMENT', Message: `Line '${rawId}' attaches to another line (lineEndpoint), which is unsupported and was omitted.`, PageID: pageId, ElementID: rawId });
            continue;
        }
        if (t1 !== 'shapeEndpoint' || t2 !== 'shapeEndpoint') {
            losses.push({ Code: 'LUCID_DETACHED_LINE_ENDPOINT', Message: `Line '${rawId}' has a detached non-shape endpoint (${t1 || 'missing'} -> ${t2 || 'missing'}) and was omitted.`, PageID: pageId, ElementID: rawId });
            continue;
        }
        const srcRaw = typeof ep1?.shapeId === 'string' ? ep1.shapeId.trim() : '', tgtRaw = typeof ep2?.shapeId === 'string' ? ep2.shapeId.trim() : '';
        const src = nodeByRawId.get(srcRaw), tgt = nodeByRawId.get(tgtRaw);
        if (!src || !tgt) {
            losses.push({ Code: 'LUCID_MISSING_ENDPOINT_SHAPE', Message: `Line '${rawId}' references unknown shape endpoint(s) and was omitted.`, PageID: pageId, ElementID: rawId });
            continue;
        }
        BumpImportedElements(totalElements, limits, 'lucid');
        const styleObj = asRecord(lObj.style), strokeObj = asRecord(styleObj?.stroke);
        const color = ExtractStandardStyleColor(styleObj, 'stroke');
        const sourceSide = InferStandardEndpointSide(asRecord(ep1?.position)), targetSide = InferStandardEndpointSide(asRecord(ep2?.position));
        const label = extractLineLabel(lObj), waypoints = extractLineWaypoints(lObj.waypoints);
        edgesOut.push({
            ID: `${pageId}-e-${SanitizeFormatId(rawId, i + 1)}`, PageID: pageId, LayerID: itemLayerMap.get(rawId) ?? shapeLayerByRawId.get(srcRaw) ?? defaultLayerId,
            SourceNodeID: src.ID, TargetNodeID: tgt.ID, ...(sourceSide ? { SourceSide: sourceSide } : {}), ...(targetSide ? { TargetSide: targetSide } : {}),
            ...(label ? { Label: label } : {}), Routing: MapStandardLineRouting(typeof lObj.lineType === 'string' ? lObj.lineType : undefined),
            LineStyle: MapStandardStrokeStyle(typeof strokeObj?.style === 'string' ? strokeObj.style : undefined),
            ...(color ? { Color: color } : {}),
            StartMarker: MapStandardEndpointMarker(typeof ep1?.style === 'string' ? ep1.style : 'none'),
            EndMarker: MapStandardEndpointMarker(typeof ep2?.style === 'string' ? ep2.style : 'arrow'),
            ...(waypoints.length > 0 ? { Waypoints: waypoints } : {}),
        });
    }
}

function extractBoundingBox(sObj: PlainRecord, pageId: string, rawId: string): { X: number; Y: number; Width: number; Height: number; Rotation: number } {
    const bb = asRecord(sObj.boundingBox);
    if (!bb) FailFormat('LUCID_MISSING_BOUNDING_BOX', `Shape '${rawId}' on page '${pageId}' is missing boundingBox.`, 'lucid', { File: 'document.json' });
    const x = typeof bb.x === 'number' && Number.isFinite(bb.x) ? bb.x : NaN;
    const y = typeof bb.y === 'number' && Number.isFinite(bb.y) ? bb.y : NaN;
    const w = typeof bb.w === 'number' && Number.isFinite(bb.w) && bb.w > 0 ? bb.w : NaN;
    const h = typeof bb.h === 'number' && Number.isFinite(bb.h) && bb.h > 0 ? bb.h : NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
        FailFormat('LUCID_INVALID_BOUNDING_BOX', `Shape '${rawId}' on page '${pageId}' has invalid boundingBox geometry.`, 'lucid', { File: 'document.json' });
    }
    return { X: RoundFormatPx(x), Y: RoundFormatPx(y), Width: RoundFormatPx(w), Height: RoundFormatPx(h), Rotation: typeof bb.rotation === 'number' && Number.isFinite(bb.rotation) ? bb.rotation : 0 };
}

function computeGroupBox(gObj: PlainRecord, members: readonly DiagramNode[]): { X: number; Y: number; Width: number; Height: number } {
    const bb = asRecord(gObj.boundingBox);
    if (bb && typeof bb.x === 'number' && typeof bb.y === 'number' && typeof bb.w === 'number' && typeof bb.h === 'number' && bb.w > 0 && bb.h > 0) {
        return { X: RoundFormatPx(bb.x), Y: RoundFormatPx(bb.y), Width: RoundFormatPx(bb.w), Height: RoundFormatPx(bb.h) };
    }
    if (members.length === 0) return { X: 0, Y: 0, Width: 240, Height: 140 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of members) {
        minX = Math.min(minX, m.Position.X); minY = Math.min(minY, m.Position.Y);
        maxX = Math.max(maxX, m.Position.X + m.Size.Width); maxY = Math.max(maxY, m.Position.Y + m.Size.Height);
    }
    return { X: RoundFormatPx(minX - 24), Y: RoundFormatPx(minY - 48), Width: Math.max(80, RoundFormatPx(maxX - minX + 48)), Height: Math.max(80, RoundFormatPx(maxY - minY + 72)) };
}

function extractStandardText(raw: unknown): string {
    if (typeof raw === 'string') return raw.trim();
    const rec = asRecord(raw);
    return rec && typeof rec.text === 'string' ? rec.text.trim() : '';
}

function extractLineLabel(lObj: PlainRecord): string {
    if (typeof lObj.text === 'string' && lObj.text.trim()) return lObj.text.trim();
    for (const entry of Array.isArray(lObj.text) ? lObj.text : []) {
        const t = extractStandardText(entry);
        if (t) return t;
    }
    return '';
}

function extractLineWaypoints(raw: unknown): DiagramPoint[] {
    if (!Array.isArray(raw)) return [];
    const out: DiagramPoint[] = [];
    for (const item of raw) {
        const rec = asRecord(item);
        if (rec && typeof rec.x === 'number' && typeof rec.y === 'number' && Number.isFinite(rec.x) && Number.isFinite(rec.y)) {
            out.push({ X: RoundFormatPx(rec.x), Y: RoundFormatPx(rec.y) });
        }
    }
    return out;
}

export function ExportLucidDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const theme = ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme);
    const losses: DiagramFormatDiagnostic[] = [];
    if (normalized.SemanticModel) losses.push({ Code: 'LUCID_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was exported as Standard Import shapes and lines.` });

    const pages = (normalized.Pages ?? []).map((page) => {
        const pageLayers = (normalized.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, page.ID));
        const pageNodes = normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, page.ID));
        const pageGroups = normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, page.ID));
        const pageEdges = normalized.Edges.filter((e) => DiagramIdsEqual(e.PageID, page.ID));
        const layerItems = new DiagramIdMap<string[]>();
        for (const l of pageLayers) layerItems.Set(l.ID, []);

        const shapes = pageNodes.map((n) => {
            if (n.Card) losses.push({ Code: 'LUCID_CARD_FLATTENED', Message: `Data card on node '${n.ID}' exported as standard shape.`, PageID: page.ID, ElementID: n.ID });
            layerItems.Get(n.LayerID)?.push(n.ID);
            return {
                id: n.ID, type: MapKindToStandardShapeType(n.Kind),
                boundingBox: { x: RoundFormatPx(n.Position.X), y: RoundFormatPx(n.Position.Y), w: RoundFormatPx(n.Size.Width), h: RoundFormatPx(n.Size.Height) },
                text: n.Label,
                style: { fill: { type: 'color', color: theme.Surface }, stroke: { color: ResolveConcreteColorOrFallback(n.AccentColor, theme.Accent), width: 2 } },
            };
        });
        const groups = pageGroups.map((g) => {
            layerItems.Get(g.LayerID)?.push(g.ID);
            return {
                id: g.ID, type: g.Kind, title: g.Label,
                boundingBox: { x: RoundFormatPx(g.Position.X), y: RoundFormatPx(g.Position.Y), w: RoundFormatPx(g.Size.Width), h: RoundFormatPx(g.Size.Height) },
                members: pageNodes.filter((n) => n.GroupID && DiagramIdsEqual(n.GroupID, g.ID)).map((n) => n.ID),
            };
        });
        const lines = pageEdges.map((e) => {
            layerItems.Get(e.LayerID)?.push(e.ID);
            return {
                id: e.ID, lineType: e.Routing ?? 'orthogonal',
                endpoint1: { type: 'shapeEndpoint', shapeId: e.SourceNodeID, position: SideToStandardPosition(e.SourceSide), style: MapMarkerToStandardEndpoint(e.SourceCardinality ?? e.StartMarker ?? 'none') },
                endpoint2: { type: 'shapeEndpoint', shapeId: e.TargetNodeID, position: SideToStandardPosition(e.TargetSide), style: MapMarkerToStandardEndpoint(e.TargetCardinality ?? e.EndMarker ?? 'arrow') },
                ...(e.Label ? { text: [{ text: e.Label, position: 0.5, side: 'middle' }] } : {}),
                ...(e.Waypoints?.length ? { waypoints: e.Waypoints.map((pt) => ({ x: RoundFormatPx(pt.X), y: RoundFormatPx(pt.Y) })) } : {}),
                style: { stroke: { color: ResolveConcreteColorOrFallback(e.Color, theme.EdgeStroke), width: e.StrokeWidth ?? 2, style: e.LineStyle ?? 'solid' } },
            };
        });
        const layers = pageLayers.map((l) => ({ id: l.ID, name: l.Name, visible: l.Visible, locked: l.Locked, itemIds: layerItems.Get(l.ID) ?? [] }));
        return { id: page.ID, title: page.Name, shapes, lines, groups, layers };
    });

    const jsonBytes = EncodeDiagramUtf8(JSON.stringify({ version: 1, title: normalized.Title ?? 'Diagram', pages }, null, 2));
    const stem = SanitizeExportFileStem(options.FileName ?? normalized.Title, 'diagram');
    if (options.Archive) {
        return { Format: 'lucid', MimeType: 'application/zip', FileName: `${stem}.lucid`, Bytes: options.Archive.WriteZip([{ Name: 'document.json', Data: jsonBytes }]), Warnings: [], Losses: losses };
    }
    return { Format: 'lucid', MimeType: 'application/json', FileName: `${stem}.lucid.json`, Bytes: jsonBytes, Warnings: [], Losses: losses };
}
