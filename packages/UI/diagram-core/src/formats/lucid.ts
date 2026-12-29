/**
 * Standard Import version 1 (`.lucid`) reader and writer (§3.1–3.2, PR1-S13).
 */
import { DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import { DiagramPaintComparator, NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge, type DiagramGroup,
    type DiagramLayer, type DiagramNode, type DiagramPage, type DiagramPoint,
} from '../types.js';
import { ToDiagramArchiveLimits } from './archive-port.js';
import {
    AssertBoundedJsonTokens, AssertFormatNotAborted, AssertProjectedImportNativeTokenBudget, BumpImportedElements,
    CollectUnemittedAnnotationFieldLosses, CollectUnemittedDocumentAndPageFieldLosses, CollectUnemittedEdgeFieldLosses,
    CollectUnemittedGroupFieldLosses, CollectUnemittedNodeFieldLosses, CollectUnemittedPortFieldLosses,
    DecodeDiagramUtf8, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, FormatIdAllocator,
    IsZipSignature, NormalizeImportedDocument, ParseBoundedJson, ResolveConcreteColorOrFallback,
    ResolveConcreteExportTheme, ResolveExportFileStem, RoundFormatPx, SanitizeExportFileStem, SanitizeFormatId,
    SanitizeImportedColor, type DiagramAbortSignalLike, type DiagramExportOptions,
    type DiagramExportResult, type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import {
    AssertNoExternalAssetUrl, ExtractStandardStyleColor, IsDocumentedStandardShapeKind, IsStandardMarkerLossy,
    LucidIdMapper, MapKindToStandardShapeType, MapMarkerToStandardEndpoint, MapRoutingToStandardLineType,
    MapStandardEndpointStyle, MapStandardLineRouting, MapStandardShapeTypeToKind,
    MapStandardStrokeStyle, PortOrSideToStandardPosition, ResolveStandardEndpointAttachment,
    type ResolvedStandardEndpoint,
} from './standard-shapes.js';

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const MEMBERSHIP_BUDGET_MULTIPLIER = 2; // Cap total group/layer membership entries at 2x MaxImportedElements to prevent membership flooding
const SI_CENTER_OFFSET_EPSILON = 0.001; // Tolerance treating near-0.5 perimeter offsets as centered side attachments
const DEFAULT_SWIMLANE_HEADER_HEIGHT = 36; // Standard swimlane title-bar height (px) when HeaderHeight is omitted
const MIN_PREDEFINED_SIDE_WIDTH = 8; // Minimum side-rail width (px) required on Standard Import predefinedProcess shapes
const MAX_PREDEFINED_SIDE_WIDTH = 20; // Maximum side-rail width (px) emitted on Standard Import predefinedProcess shapes
const GROUP_BOUNDS_EPSILON = 0.01; // Sub-pixel tolerance (px) comparing authored vs member-derived Standard Import group bounds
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
    const totalMemberships = { Count: 0 };
    const idAlloc = new FormatIdAllocator();
    const pageIdByRawId = new Map<string, string>();
    const seenPageRawIds = new Set<string>();
    const parsedPages: Array<{ Obj: PlainRecord; PageID: string }> = [];

    for (let idx = 0; idx < rawPages.length; idx++) {
        AssertFormatNotAborted(options.Signal, 'lucid');
        BumpImportedElements(totalElements, limits, 'lucid', { File: 'document.json' });
        const pageObj = asRecord(rawPages[idx]);
        if (!pageObj) FailFormat('LUCID_INVALID_PAGE', `Page entry at index ${idx} must be an object.`, 'lucid', { File: 'document.json' });
        const explicitPageId = typeof pageObj.id === 'string' && pageObj.id.trim() ? pageObj.id.trim() : undefined;
        if (explicitPageId) {
            if (seenPageRawIds.has(explicitPageId)) {
                FailFormat('LUCID_DUPLICATE_PAGE_ID', `Duplicate Standard Import page id '${explicitPageId}'.`, 'lucid', { File: 'document.json' });
            }
            seenPageRawIds.add(explicitPageId);
        }
        const rawPageId = explicitPageId ?? allocateAnonRawId('page', idx + 1, seenPageRawIds);
        const pageId = idAlloc.Allocate(`page-${SanitizeFormatId(rawPageId, idx + 1)}`, `page-${idx + 1}`);
        const pageName = typeof pageObj.title === 'string' && pageObj.title.trim() ? pageObj.title.trim() : `Page ${idx + 1}`;
        pageIdByRawId.set(rawPageId, pageId);
        pages.push({ ID: pageId, Name: pageName, Order: idx });
        parsedPages.push({ Obj: pageObj, PageID: pageId });
    }
    for (const { Obj: pageObj, PageID: pageId } of parsedPages) {
        AssertFormatNotAborted(options.Signal, 'lucid');
        importStandardPage(
            pageObj, pageId, pageIdByRawId, limits, options.Signal, idAlloc, totalElements, totalMemberships,
            layers, allNodes, allGroups, allEdges, warnings, losses,
        );
    }

    const title = (typeof root.title === 'string' && root.title.trim()) || SanitizeExportFileStem(options.FileName, pages[0]?.Name ?? 'Imported Standard Diagram');
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `lucid-${SanitizeFormatId(title, 1)}`, Title: title,
        Direction: 'horizontal', DefaultRouting: 'orthogonal', Pages: pages, Layers: layers, Nodes: allNodes, Edges: allEdges, Groups: allGroups,
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'lucid', options.FileName), Format: 'lucid', Warnings: warnings, Losses: losses };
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
    pageObj: PlainRecord, pageId: string, pageIdByRawId: ReadonlyMap<string, string>, limits: Readonly<DiagramFormatLimits>,
    signal: DiagramAbortSignalLike | undefined, idAlloc: FormatIdAllocator,
    totalElements: { Count: number }, totalMemberships: { Count: number },
    layersOut: DiagramLayer[], nodesOut: DiagramNode[], groupsOut: DiagramGroup[],
    edgesOut: DiagramEdge[], warnings: DiagramFormatDiagnostic[], losses: DiagramFormatDiagnostic[],
): void {
    const maxMemberships = limits.MaxImportedElements * MEMBERSHIP_BUDGET_MULTIPLIER;
    const bumpMembership = (): void => {
        if (++totalMemberships.Count > maxMemberships) {
            FailFormat('ELEMENT_LIMIT_EXCEEDED', `Standard Import membership count exceeded budget (${maxMemberships}).`, 'lucid', { File: 'document.json' });
        }
    };
    const itemLayerMap = new Map<string, string>();
    const rawItemsByLayerId = new DiagramIdMap<string[]>();
    const pageLayers: DiagramLayer[] = [];
    for (const rawLayer of Array.isArray(pageObj.layers) ? pageObj.layers : []) {
        AssertFormatNotAborted(signal, 'lucid');
        const lObj = asRecord(rawLayer);
        if (!lObj) continue;
        BumpImportedElements(totalElements, limits, 'lucid', { File: 'document.json' });
        const rawLid = typeof lObj.id === 'string' && lObj.id.trim() ? lObj.id.trim() : String(pageLayers.length + 1);
        const layerId = idAlloc.Allocate(`${pageId}-layer-${SanitizeFormatId(rawLid, pageLayers.length + 1)}`, `${pageId}-layer`);
        const layerTitle = extractFirstNonEmptyString(lObj.title, lObj.name) || `Layer ${pageLayers.length + 1}`;
        const order = typeof lObj.layerIndex === 'number' && Number.isFinite(lObj.layerIndex) ? lObj.layerIndex : pageLayers.length;
        pageLayers.push({
            ID: layerId, PageID: pageId, Name: layerTitle, Order: order, Visible: lObj.visible !== false, Locked: lObj.locked === true,
        });
        const layerItems = Array.isArray(lObj.items) ? lObj.items : Array.isArray(lObj.itemIds) ? lObj.itemIds : [];
        const recordedIds: string[] = [];
        for (const itemId of layerItems) {
            bumpMembership();
            if (typeof itemId === 'string' && itemId.trim()) {
                const trimmed = itemId.trim();
                itemLayerMap.set(trimmed, layerId);
                recordedIds.push(trimmed);
            }
        }
        rawItemsByLayerId.Set(layerId, recordedIds);
    }
    if (pageLayers.length === 0) pageLayers.push({ ID: idAlloc.Allocate(`${pageId}-layer-1`, `${pageId}-layer-1`), PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false });
    pageLayers.sort((a, b) => a.Order - b.Order);
    const layerRankById = new DiagramIdMap<number>();
    const layerItemOrder = new Map<string, number>();
    for (let li = 0; li < pageLayers.length; li++) {
        const layer = pageLayers[li]!;
        layersOut.push(layer);
        layerRankById.Set(layer.ID, li);
        const items = rawItemsByLayerId.Get(layer.ID) ?? [];
        for (let pos = 0; pos < items.length; pos++) {
            const key = `${layer.ID}\0${items[pos]!}`;
            if (!layerItemOrder.has(key)) layerItemOrder.set(key, pos);
        }
    }
    const defaultLayerId = pageLayers[0]!.ID;

    const pageNodes: Array<{ Node: DiagramNode; RawId: string; Index: number }> = [];
    const nodeByRawId = new Map<string, DiagramNode>(), shapeLayerByRawId = new Map<string, string>();
    const seenShapeRawIds = new Set<string>();
    const swimlaneShapeGroups: Array<{ RawId: string; Group: DiagramGroup }> = [];
    const expandedPorts = { Count: 0 };
    for (const [i, rawShape] of (Array.isArray(pageObj.shapes) ? pageObj.shapes : []).entries()) {
        AssertFormatNotAborted(signal, 'lucid');
        const sObj = asRecord(rawShape);
        if (!sObj) continue;
        BumpImportedElements(totalElements, limits, 'lucid');
        for (const field of ['imageUrl', 'url', 'src', 'assetUrl'] as const) AssertNoExternalAssetUrl(sObj[field], `pages.${pageId}.shapes[${i}].${field}`);
        const styleObj = asRecord(sObj.style);
        if (styleObj) {
            AssertNoExternalAssetUrl(styleObj.imageUrl, `pages.${pageId}.shapes[${i}].style.imageUrl`);
            AssertNoExternalAssetUrl(asRecord(styleObj.fill)?.url, `pages.${pageId}.shapes[${i}].style.fill.url`);
        }
        const explicitShapeId = typeof sObj.id === 'string' && sObj.id.trim() ? sObj.id.trim() : undefined;
        if (explicitShapeId) {
            if (seenShapeRawIds.has(explicitShapeId)) {
                FailFormat('LUCID_DUPLICATE_SHAPE_ID', `Duplicate Standard Import shape id '${explicitShapeId}' on page '${pageId}'.`, 'lucid', { File: 'document.json' });
            }
            seenShapeRawIds.add(explicitShapeId);
        }
        const rawId = explicitShapeId ?? allocateAnonRawId('shape', i + 1, seenShapeRawIds);
        const rawType = typeof sObj.type === 'string' ? sObj.type : 'process';
        const layerId = itemLayerMap.get(rawId) ?? defaultLayerId;
        shapeLayerByRawId.set(rawId, layerId);

        if (rawType.trim().toLowerCase() === 'swimlanes') {
            const box = extractBoundingBox(sObj, pageId, rawId);
            if (box.Rotation !== 0) warnings.push({ Code: 'LUCID_SHAPE_ROTATION_APPROXIMATED', Message: `Rotation (${box.Rotation} deg) on swimLanes '${rawId}' was flattened to axis-aligned bounds.`, PageID: pageId, ElementID: rawId });
            const parsedLanes = importStandardSwimLanesShape(sObj, rawId, box, pageId, layerId, idAlloc, totalElements, limits, signal);
            for (const g of parsedLanes) swimlaneShapeGroups.push({ RawId: rawId, Group: g });
            continue;
        }

        const nodeId = idAlloc.Allocate(`${pageId}-s-${SanitizeFormatId(rawId, i + 1)}`, `${pageId}-s`);
        const mapped = MapStandardShapeTypeToKind(rawType);
        let kind = mapped.Kind;
        if (mapped.Unsupported) losses.push({ Code: 'LUCID_UNSUPPORTED_SHAPE', Message: `Standard Import shape type '${rawType}' on '${rawId}' mapped to fallback 'process'.`, PageID: pageId, ElementID: nodeId });
        let targetPageId: string | undefined;
        if (kind === 'page-reference') {
            const rawTarget = extractStandardPageReferenceTarget(sObj);
            const resolvedTarget = rawTarget ? pageIdByRawId.get(rawTarget) : undefined;
            if (resolvedTarget && !DiagramIdsEqual(resolvedTarget, pageId)) {
                targetPageId = resolvedTarget;
            } else {
                kind = 'process';
                losses.push({ Code: 'LUCID_UNLINKED_PAGE_REFERENCE', Message: `Off-page shape '${rawId}' had no valid cross-page target and was imported as 'process'.`, PageID: pageId, ElementID: nodeId });
            }
        }
        const box = extractBoundingBox(sObj, pageId, rawId);
        if (box.Rotation !== 0) warnings.push({ Code: 'LUCID_SHAPE_ROTATION_APPROXIMATED', Message: `Rotation (${box.Rotation} deg) on shape '${rawId}' was flattened to axis-aligned bounds.`, PageID: pageId, ElementID: nodeId });
        const accent = ExtractStandardStyleColor(styleObj, 'stroke') ?? ExtractStandardStyleColor(styleObj, 'fill');
        const parsedLabel = extractStandardExplicitText(sObj.text);
        let label: string;
        if (parsedLabel.Present) {
            label = parsedLabel.Text;
        } else {
            label = rawId;
            warnings.push({
                Code: 'LUCID_MISSING_SHAPE_LABEL',
                Message: `Standard Import shape '${rawId}' had no text field; fell back to '${rawId}'.`,
                PageID: pageId,
                ElementID: nodeId,
            });
        }
        const node: DiagramNode = {
            ID: nodeId, PageID: pageId, LayerID: layerId, ZIndex: pageNodes.length, Kind: kind, Label: label,
            Position: { X: box.X, Y: box.Y }, Size: { Width: box.Width, Height: box.Height }, Ports: [],
            ...(targetPageId ? { TargetPageID: targetPageId } : {}), ...(accent ? { AccentColor: accent } : {}),
        };
        pageNodes.push({ Node: node, RawId: rawId, Index: pageNodes.length });
        nodesOut.push(node);
        nodeByRawId.set(rawId, node);
    }

    const rawGroups = (Array.isArray(pageObj.groups) ? pageObj.groups : [])
        .map((g, i) => ({ Obj: asRecord(g), Index: i }))
        .filter((g): g is { Obj: PlainRecord; Index: number } => Boolean(g.Obj));
    const groupByRawId = new Map<string, DiagramGroup>();
    const seenGroupRawIds = new Set<string>();
    const groupRecords: Array<{ RawId: string; Obj: PlainRecord; Group: DiagramGroup; MemberRawIds: string[]; ExplicitLayerId?: string }> = [];
    for (const { Obj: gObj, Index: i } of rawGroups) {
        AssertFormatNotAborted(signal, 'lucid');
        BumpImportedElements(totalElements, limits, 'lucid');
        const explicitGroupId = typeof gObj.id === 'string' && gObj.id.trim() ? gObj.id.trim() : undefined;
        if (explicitGroupId) {
            if (seenGroupRawIds.has(explicitGroupId)) {
                FailFormat('LUCID_DUPLICATE_GROUP_ID', `Duplicate Standard Import group id '${explicitGroupId}' on page '${pageId}'.`, 'lucid', { File: 'document.json' });
            }
            seenGroupRawIds.add(explicitGroupId);
        }
        const rawId = explicitGroupId ?? allocateAnonRawId('group', i + 1, seenGroupRawIds);
        const memberRaw = Array.isArray(gObj.items) ? gObj.items : Array.isArray(gObj.members) ? gObj.members : Array.isArray(gObj.itemIds) ? gObj.itemIds : [];
        const seenMembers = new Set<string>();
        const memberRawIds: string[] = [];
        for (const m of memberRaw) {
            bumpMembership();
            if (typeof m === 'string') {
                const trimmed = m.trim();
                if (trimmed && !seenMembers.has(trimmed)) {
                    seenMembers.add(trimmed);
                    memberRawIds.push(trimmed);
                }
            }
        }
        const groupId = idAlloc.Allocate(`${pageId}-g-${SanitizeFormatId(rawId, i + 1)}`, `${pageId}-g`);
        const explicitLayerId = itemLayerMap.get(rawId);
        const groupLabel = extractStandardGroupLabel(gObj, `Group ${i + 1}`, pageId, groupId, warnings);
        const group: DiagramGroup = {
            ID: groupId, PageID: pageId, LayerID: explicitLayerId ?? defaultLayerId, Kind: gObj.type === 'swimlane' ? 'swimlane' : 'group',
            Label: groupLabel,
            Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 140 },
        };
        groupByRawId.set(rawId, group);
        groupRecords.push({ RawId: rawId, Obj: gObj, Group: group, MemberRawIds: memberRawIds, ExplicitLayerId: explicitLayerId });
    }
    const groupMembersById = new DiagramIdMap<{ Nodes: DiagramNode[]; Groups: DiagramGroup[] }>();
    const ufParent = new DiagramIdMap<string>();
    const findGroupRoot = (groupId: string): string => {
        let root = groupId;
        while (true) {
            const p = ufParent.Get(root);
            if (!p || DiagramIdsEqual(p, root)) break;
            root = p;
        }
        let cur = groupId;
        while (!DiagramIdsEqual(cur, root)) {
            const next = ufParent.Get(cur)!;
            ufParent.Set(cur, root);
            cur = next;
        }
        return root;
    };
    for (const rec of groupRecords) {
        AssertFormatNotAborted(signal, 'lucid');
        const memberNodes: DiagramNode[] = [];
        const memberGroups: DiagramGroup[] = [];
        for (const mid of rec.MemberRawIds) {
            AssertFormatNotAborted(signal, 'lucid');
            const n = nodeByRawId.get(mid);
            if (n) {
                if (!n.GroupID) {
                    n.GroupID = rec.Group.ID;
                    memberNodes.push(n);
                }
                continue;
            }
            const childG = groupByRawId.get(mid);
            if (
                childG &&
                !childG.ParentGroupID &&
                !DiagramIdsEqual(childG.ID, rec.Group.ID) &&
                !DiagramIdsEqual(findGroupRoot(childG.ID), findGroupRoot(rec.Group.ID))
            ) {
                childG.ParentGroupID = rec.Group.ID;
                ufParent.Set(childG.ID, findGroupRoot(rec.Group.ID));
                memberGroups.push(childG);
            }
        }
        groupMembersById.Set(rec.Group.ID, { Nodes: memberNodes, Groups: memberGroups });
    }
    const recById = new DiagramIdMap<(typeof groupRecords)[number]>();
    for (const rec of groupRecords) recById.Set(rec.Group.ID, rec);
    resolveStandardGroupHierarchyLayers(groupRecords, recById, groupMembersById, defaultLayerId, pageId, warnings, signal);

    const computedBounds = new DiagramIdSet();
    for (const rootRec of groupRecords) {
        if (computedBounds.Has(rootRec.Group.ID)) continue;
        const stack: Array<{ Rec: (typeof groupRecords)[number]; Expanded: boolean }> = [{ Rec: rootRec, Expanded: false }];
        const active = new DiagramIdSet();
        while (stack.length > 0) {
            AssertFormatNotAborted(signal, 'lucid');
            const top = stack.pop()!;
            if (computedBounds.Has(top.Rec.Group.ID)) continue;
            const members = groupMembersById.Get(top.Rec.Group.ID);
            if (!top.Expanded) {
                active.Add(top.Rec.Group.ID);
                stack.push({ Rec: top.Rec, Expanded: true });
                for (const childG of members?.Groups ?? []) {
                    if (!computedBounds.Has(childG.ID) && !active.Has(childG.ID)) {
                        const childRec = recById.Get(childG.ID);
                        if (childRec) stack.push({ Rec: childRec, Expanded: false });
                    }
                }
            } else {
                const bounds = computeGroupBox(top.Rec.Obj, [...(members?.Nodes ?? []), ...(members?.Groups ?? [])]);
                top.Rec.Group.Position = { X: bounds.X, Y: bounds.Y };
                top.Rec.Group.Size = { Width: bounds.Width, Height: bounds.Height };
                computedBounds.Add(top.Rec.Group.ID);
            }
        }
    }
    for (let gIdx = 0; gIdx < groupRecords.length; gIdx++) {
        groupsOut.push(groupRecords[gIdx]!.Group);
    }
    for (const laneRec of swimlaneShapeGroups) {
        groupsOut.push(laneRec.Group);
    }
    if (swimlaneShapeGroups.length > 0) {
        assignNodesToSwimlaneShapes(pageNodes, swimlaneShapeGroups);
    }

    const pageEdges: Array<{ Edge: DiagramEdge; RawId: string; Index: number }> = [];
    for (const [i, rawLine] of (Array.isArray(pageObj.lines) ? pageObj.lines : []).entries()) {
        AssertFormatNotAborted(signal, 'lucid');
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
        const edgeId = idAlloc.Allocate(`${pageId}-e-${SanitizeFormatId(rawId, i + 1)}`, `${pageId}-e`);
        const styleObj = asRecord(lObj.style);
        const strokeObj = asRecord(lObj.stroke) ?? asRecord(styleObj?.stroke);
        const color = (typeof strokeObj?.color === 'string' ? SanitizeImportedColor(strokeObj.color) : undefined)
            ?? ExtractStandardStyleColor(styleObj, 'stroke');
        const strokeWidth = typeof strokeObj?.width === 'number' && Number.isFinite(strokeObj.width) && strokeObj.width > 0 ? strokeObj.width : undefined;
        const srcAttach = applyStandardEndpointToNode(src, ResolveStandardEndpointAttachment(asRecord(ep1?.position)), edgeId, 'source', pageId, limits, expandedPorts, idAlloc, warnings);
        const tgtAttach = applyStandardEndpointToNode(tgt, ResolveStandardEndpointAttachment(asRecord(ep2?.position)), edgeId, 'target', pageId, limits, expandedPorts, idAlloc, warnings);
        const ep1Style = MapStandardEndpointStyle(typeof ep1?.style === 'string' ? ep1.style : undefined, 'none');
        const ep2Style = MapStandardEndpointStyle(typeof ep2?.style === 'string' ? ep2.style : undefined, 'arrow');
        if (ep1Style.Unsupported) losses.push({ Code: 'LUCID_UNSUPPORTED_ENDPOINT_STYLE', Message: `Unsupported endpoint1 style '${String(ep1?.style)}' on line '${rawId}' fell back to 'arrow'.`, PageID: pageId, ElementID: edgeId });
        if (ep2Style.Unsupported) losses.push({ Code: 'LUCID_UNSUPPORTED_ENDPOINT_STYLE', Message: `Unsupported endpoint2 style '${String(ep2?.style)}' on line '${rawId}' fell back to 'arrow'.`, PageID: pageId, ElementID: edgeId });
        const label = extractLineLabel(lObj);
        const waypoints = extractLineWaypoints(lObj.elbowControlPoints ?? lObj.joints ?? lObj.waypoints);
        const edge: DiagramEdge = {
            ID: edgeId, PageID: pageId, LayerID: itemLayerMap.get(rawId) ?? src.LayerID ?? shapeLayerByRawId.get(srcRaw) ?? defaultLayerId,
            SourceNodeID: src.ID, TargetNodeID: tgt.ID,
            ...(srcAttach.PortID ? { SourcePortID: srcAttach.PortID } : {}),
            ...(srcAttach.Side ? { SourceSide: srcAttach.Side } : {}),
            ...(tgtAttach.PortID ? { TargetPortID: tgtAttach.PortID } : {}),
            ...(tgtAttach.Side ? { TargetSide: tgtAttach.Side } : {}),
            ...(label ? { Label: label } : {}), Routing: MapStandardLineRouting(typeof lObj.lineType === 'string' ? lObj.lineType : undefined),
            LineStyle: MapStandardStrokeStyle(typeof strokeObj?.style === 'string' ? strokeObj.style : undefined),
            ...(color ? { Color: color } : {}), ...(strokeWidth ? { StrokeWidth: strokeWidth } : {}),
            StartMarker: ep1Style.Marker, EndMarker: ep2Style.Marker,
            ...(ep1Style.Cardinality ? { SourceCardinality: ep1Style.Cardinality } : {}),
            ...(ep2Style.Cardinality ? { TargetCardinality: ep2Style.Cardinality } : {}),
            ...(waypoints.length > 0 ? { Waypoints: waypoints } : {}),
        };
        pageEdges.push({ Edge: edge, RawId: rawId, Index: pageEdges.length });
        edgesOut.push(edge);
    }

    const allGroupEntries: Array<{ RawId: string; Group: DiagramGroup }> = [
        ...swimlaneShapeGroups,
        ...groupRecords.map((r) => ({ RawId: r.RawId, Group: r.Group })),
    ];
    assignStandardPageZOrder(allGroupEntries, pageNodes, pageEdges, layerRankById, layerItemOrder);
}

function assignStandardPageZOrder(
    groupRecords: ReadonlyArray<{ RawId: string; Group: DiagramGroup }>,
    pageNodes: ReadonlyArray<{ Node: DiagramNode; RawId: string; Index: number }>,
    pageEdges: ReadonlyArray<{ Edge: DiagramEdge; RawId: string; Index: number }>,
    layerRankById: DiagramIdMap<number>,
    layerItemOrder: ReadonlyMap<string, number>,
): void {
    interface ZSortable {
        Item: { LayerID?: string; ZIndex?: number };
        LayerRank: number;
        Bucket: number;
        OrderInBucket: number;
    }
    const items: ZSortable[] = [];
    for (let i = 0; i < groupRecords.length; i++) {
        const rec = groupRecords[i]!;
        const explicit = layerItemOrder.get(`${rec.Group.LayerID}\0${rec.RawId}`);
        items.push({
            Item: rec.Group,
            LayerRank: layerRankById.Get(rec.Group.LayerID) ?? 0,
            Bucket: explicit !== undefined ? 1 : 0,
            OrderInBucket: explicit !== undefined ? explicit : i,
        });
    }
    for (const entry of pageNodes) {
        const explicit = layerItemOrder.get(`${entry.Node.LayerID}\0${entry.RawId}`);
        items.push({
            Item: entry.Node,
            LayerRank: layerRankById.Get(entry.Node.LayerID) ?? 0,
            Bucket: explicit !== undefined ? 1 : 2,
            OrderInBucket: explicit !== undefined ? explicit : entry.Index,
        });
    }
    for (const entry of pageEdges) {
        const explicit = layerItemOrder.get(`${entry.Edge.LayerID}\0${entry.RawId}`);
        items.push({
            Item: entry.Edge,
            LayerRank: layerRankById.Get(entry.Edge.LayerID) ?? 0,
            Bucket: explicit !== undefined ? 1 : 3,
            OrderInBucket: explicit !== undefined ? explicit : entry.Index,
        });
    }
    items.sort((a, b) => a.LayerRank - b.LayerRank || a.Bucket - b.Bucket || a.OrderInBucket - b.OrderInBucket);
    for (let z = 0; z < items.length; z++) {
        items[z]!.Item.ZIndex = z;
    }
}

function applyStandardEndpointToNode(
    node: DiagramNode,
    att: ResolvedStandardEndpoint,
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
            Code: 'LUCID_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Interior ${which} attachment coordinates on Standard Import line '${edgeId}' cannot be mapped to a perimeter side.`,
            PageID: pageId,
            ElementID: edgeId,
        });
        return {};
    }
    if (att.OffPerimeter) {
        warnings.push({
            Code: 'LUCID_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Off-perimeter ${which} attachment coordinates on Standard Import line '${edgeId}' were snapped to the nearest shape edge.`,
            PageID: pageId,
            ElementID: edgeId,
        });
    }
    if (!att.Side) return {};
    if (att.OffsetRatio !== undefined && Math.abs(att.OffsetRatio - 0.5) > SI_CENTER_OFFSET_EPSILON) {
        const existing = node.Ports.find((p) => p.Side === att.Side && Math.abs((p.OffsetRatio ?? 0.5) - att.OffsetRatio!) <= SI_CENTER_OFFSET_EPSILON);
        if (existing) return { Side: att.Side, PortID: existing.ID };
        if (node.Ports.length < limits.MaxConnectionPointsPerShape && expandedPorts.Count < limits.MaxExpandedPorts) {
            const portId = idAlloc.Allocate(`${node.ID}-port-${att.Side}`, `${node.ID}-port`);
            node.Ports.push({ ID: portId, Direction: 'both', Side: att.Side, OffsetRatio: att.OffsetRatio });
            expandedPorts.Count++;
            return { Side: att.Side, PortID: portId };
        }
        warnings.push({
            Code: 'LUCID_ENDPOINT_OFFSET_APPROXIMATED',
            Message: `Off-center ${which} offset (${att.OffsetRatio}) on Standard Import line '${edgeId}' exceeded port budget and fell back to side '${att.Side}'.`,
            PageID: pageId,
            ElementID: edgeId,
        });
    }
    return { Side: att.Side };
}

function resolveStandardGroupHierarchyLayers(
    groupRecords: readonly { Group: DiagramGroup; ExplicitLayerId?: string }[],
    recById: DiagramIdMap<{ Group: DiagramGroup; ExplicitLayerId?: string }>,
    groupMembersById: DiagramIdMap<{ Nodes: DiagramNode[]; Groups: DiagramGroup[] }>,
    defaultLayerId: string,
    pageId: string,
    warnings: DiagramFormatDiagnostic[],
    signal?: DiagramAbortSignalLike,
): void {
    for (const rootRec of groupRecords) {
        AssertFormatNotAborted(signal, 'lucid');
        if (rootRec.Group.ParentGroupID) continue;
        const resolvedLayerId = rootRec.ExplicitLayerId
            ?? findFirstDescendantLayer(rootRec.Group.ID, recById, groupMembersById, signal)
            ?? defaultLayerId;
        applyLayerToGroupSubtree(rootRec.Group.ID, resolvedLayerId, rootRec.Group.ID, recById, groupMembersById, pageId, warnings, signal);
    }
}

function findFirstDescendantLayer(
    rootGroupId: string,
    recById: DiagramIdMap<{ Group: DiagramGroup; ExplicitLayerId?: string }>,
    groupMembersById: DiagramIdMap<{ Nodes: DiagramNode[]; Groups: DiagramGroup[] }>,
    signal?: DiagramAbortSignalLike,
): string | undefined {
    const stack: string[] = [rootGroupId];
    const visited = new DiagramIdSet();
    let fallbackGroupLayer: string | undefined;
    while (stack.length > 0) {
        AssertFormatNotAborted(signal, 'lucid');
        const gid = stack.pop()!;
        if (visited.Has(gid)) continue;
        visited.Add(gid);
        const rec = recById.Get(gid);
        if (rec?.ExplicitLayerId && !fallbackGroupLayer) fallbackGroupLayer = rec.ExplicitLayerId;
        const members = groupMembersById.Get(gid);
        if (members && members.Nodes.length > 0) return members.Nodes[0]!.LayerID;
        const childGroups = members?.Groups ?? [];
        for (let i = childGroups.length - 1; i >= 0; i--) stack.push(childGroups[i]!.ID);
    }
    return fallbackGroupLayer;
}

function applyLayerToGroupSubtree(
    rootGroupId: string,
    targetLayerId: string,
    ownerGroupId: string,
    recById: DiagramIdMap<{ Group: DiagramGroup; ExplicitLayerId?: string }>,
    groupMembersById: DiagramIdMap<{ Nodes: DiagramNode[]; Groups: DiagramGroup[] }>,
    pageId: string,
    warnings: DiagramFormatDiagnostic[],
    signal?: DiagramAbortSignalLike,
): void {
    const stack: string[] = [rootGroupId];
    const visited = new DiagramIdSet();
    while (stack.length > 0) {
        AssertFormatNotAborted(signal, 'lucid');
        const gid = stack.pop()!;
        if (visited.Has(gid)) continue;
        visited.Add(gid);
        const rec = recById.Get(gid);
        if (rec) {
            if (!DiagramIdsEqual(gid, ownerGroupId) && rec.ExplicitLayerId && !DiagramIdsEqual(rec.ExplicitLayerId, targetLayerId)) {
                warnings.push({
                    Code: 'LUCID_GROUP_MEMBER_LAYER_NORMALIZED',
                    Message: `Nested group '${gid}' was moved to layer '${targetLayerId}' to match owning group '${ownerGroupId}'.`,
                    PageID: pageId,
                    ElementID: gid,
                });
            }
            rec.Group.LayerID = targetLayerId;
        }
        const members = groupMembersById.Get(gid);
        for (const node of members?.Nodes ?? []) {
            if (node.LayerID && !DiagramIdsEqual(node.LayerID, targetLayerId)) {
                warnings.push({
                    Code: 'LUCID_GROUP_MEMBER_LAYER_NORMALIZED',
                    Message: `Node '${node.ID}' was moved to layer '${targetLayerId}' to match owning group '${ownerGroupId}'.`,
                    PageID: pageId,
                    ElementID: node.ID,
                });
            }
            node.LayerID = targetLayerId;
        }
        const childGroups = members?.Groups ?? [];
        for (let i = childGroups.length - 1; i >= 0; i--) stack.push(childGroups[i]!.ID);
    }
}

function extractFirstNonEmptyString(...values: unknown[]): string {
    for (const v of values) {
        if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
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

function computeMemberDerivedGroupBox(
    members: readonly { Position: DiagramPoint; Size: { Width: number; Height: number } }[],
): { X: number; Y: number; Width: number; Height: number } {
    if (members.length === 0) return { X: 0, Y: 0, Width: 240, Height: 140 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const m of members) {
        minX = Math.min(minX, m.Position.X); minY = Math.min(minY, m.Position.Y);
        maxX = Math.max(maxX, m.Position.X + m.Size.Width); maxY = Math.max(maxY, m.Position.Y + m.Size.Height);
    }
    return { X: RoundFormatPx(minX - 24), Y: RoundFormatPx(minY - 48), Width: Math.max(80, RoundFormatPx(maxX - minX + 48)), Height: Math.max(80, RoundFormatPx(maxY - minY + 72)) };
}

function computeGroupBox(gObj: PlainRecord, members: readonly { Position: DiagramPoint; Size: { Width: number; Height: number } }[]): { X: number; Y: number; Width: number; Height: number } {
    const bb = asRecord(gObj.boundingBox);
    if (bb && typeof bb.x === 'number' && typeof bb.y === 'number' && typeof bb.w === 'number' && typeof bb.h === 'number' && bb.w > 0 && bb.h > 0) {
        return { X: RoundFormatPx(bb.x), Y: RoundFormatPx(bb.y), Width: RoundFormatPx(bb.w), Height: RoundFormatPx(bb.h) };
    }
    return computeMemberDerivedGroupBox(members);
}

function extractStandardExplicitText(raw: unknown): { Text: string; Present: boolean } {
    if (typeof raw === 'string') return { Text: raw.trim(), Present: true };
    const rec = asRecord(raw);
    if (rec && typeof rec.text === 'string') return { Text: rec.text.trim(), Present: true };
    return { Text: '', Present: false };
}

function extractStandardGroupLabel(
    gObj: PlainRecord,
    fallback: string,
    pageId: string,
    groupId: string,
    warnings: DiagramFormatDiagnostic[],
): string {
    for (const field of [gObj.title, gObj.name, gObj.note, gObj.text]) {
        const parsed = extractStandardExplicitText(field);
        if (parsed.Present) return parsed.Text;
    }
    warnings.push({
        Code: 'LUCID_MISSING_GROUP_LABEL',
        Message: `Standard Import group '${groupId}' had no title or note; fell back to '${fallback}'.`,
        PageID: pageId,
        ElementID: groupId,
    });
    return fallback;
}

function extractStandardPageReferenceTarget(sObj: PlainRecord): string {
    if (Array.isArray(sObj.actions)) {
        for (const entry of sObj.actions) {
            const act = asRecord(entry);
            if (act && typeof act.pageId === 'string' && act.pageId.trim()) return act.pageId.trim();
        }
    }
    return extractFirstNonEmptyString(sObj.targetPageId, asRecord(sObj.action)?.pageId, asRecord(sObj.link)?.pageId);
}

function allocateAnonRawId(prefix: string, index: number, used: Set<string>): string {
    let candidate = `${prefix}-${index}`;
    let suffix = 2;
    while (used.has(candidate)) {
        candidate = `${prefix}-${index}-${suffix++}`;
    }
    used.add(candidate);
    return candidate;
}

function importStandardSwimLanesShape(
    sObj: PlainRecord,
    rawId: string,
    box: { X: number; Y: number; Width: number; Height: number },
    pageId: string,
    layerId: string,
    idAlloc: FormatIdAllocator,
    totalElements: { Count: number },
    limits: Readonly<DiagramFormatLimits>,
    signal?: DiagramAbortSignalLike,
): DiagramGroup[] {
    AssertFormatNotAborted(signal, 'lucid');
    const isVertical = sObj.vertical === true;
    const rawLanes = Array.isArray(sObj.lanes) ? sObj.lanes.map(asRecord).filter((l): l is PlainRecord => Boolean(l)) : [];
    const styleStroke = ExtractStandardStyleColor(asRecord(sObj.style), 'stroke');
    const titleBar = asRecord(sObj.titleBar);
    const baseTitle = extractStandardExplicitText(titleBar?.text).Text || extractStandardExplicitText(sObj.text).Text;

    if (rawLanes.length <= 1) {
        const lane = rawLanes[0];
        const rawTitle = lane && typeof lane.title === 'string' ? lane.title.trim() : baseTitle;
        const headerFill = lane && typeof lane.headerFill === 'string' ? SanitizeImportedColor(lane.headerFill) : undefined;
        const accent = headerFill ?? styleStroke;
        const gid = idAlloc.Allocate(`${pageId}-g-${SanitizeFormatId(rawId, 1)}`, `${pageId}-g`);
        return [{
            ID: gid, PageID: pageId, LayerID: layerId, Kind: 'swimlane', Label: rawTitle,
            Position: { X: box.X, Y: box.Y }, Size: { Width: box.Width, Height: box.Height },
            ...(isVertical ? { Orientation: 'vertical' as const } : {}),
            ...(accent ? { AccentColor: accent } : {}),
        }];
    }

    const totalExtent = isVertical ? box.Width : box.Height;
    const rawWidths = rawLanes.map((l) => (typeof l.width === 'number' && Number.isFinite(l.width) && l.width > 0 ? l.width : 0));
    const positiveSum = rawWidths.reduce((sum, w) => sum + w, 0);
    const out: DiagramGroup[] = [];
    let cursor = 0;
    for (let idx = 0; idx < rawLanes.length; idx++) {
        AssertFormatNotAborted(signal, 'lucid');
        if (idx > 0) BumpImportedElements(totalElements, limits, 'lucid');
        const lane = rawLanes[idx]!;
        const span = positiveSum > 0
            ? (rawWidths[idx]! > 0 ? (rawWidths[idx]! / positiveSum) * totalExtent : totalExtent / rawLanes.length)
            : totalExtent / rawLanes.length;
        const rawTitle = typeof lane.title === 'string' ? lane.title.trim() : `Lane ${idx + 1}`;
        const headerFill = typeof lane.headerFill === 'string' ? SanitizeImportedColor(lane.headerFill) : undefined;
        const accent = headerFill ?? styleStroke;
        const gid = idAlloc.Allocate(`${pageId}-g-${SanitizeFormatId(rawId, idx + 1)}-${idx + 1}`, `${pageId}-g`);
        out.push({
            ID: gid, PageID: pageId, LayerID: layerId, Kind: 'swimlane', Label: rawTitle,
            Position: isVertical ? { X: RoundFormatPx(box.X + cursor), Y: box.Y } : { X: box.X, Y: RoundFormatPx(box.Y + cursor) },
            Size: isVertical ? { Width: Math.max(40, RoundFormatPx(span)), Height: box.Height } : { Width: box.Width, Height: Math.max(40, RoundFormatPx(span)) },
            ...(isVertical ? { Orientation: 'vertical' as const } : {}),
            ...(accent ? { AccentColor: accent } : {}),
        });
        cursor += span;
    }
    return out;
}

function isNodeCenterInsideGroup(node: DiagramNode, group: DiagramGroup): boolean {
    const cx = node.Position.X + node.Size.Width / 2;
    const cy = node.Position.Y + node.Size.Height / 2;
    return (
        cx >= group.Position.X &&
        cx <= group.Position.X + group.Size.Width &&
        cy >= group.Position.Y &&
        cy <= group.Position.Y + group.Size.Height
    );
}

function assignNodesToSwimlaneShapes(
    pageNodes: ReadonlyArray<{ Node: DiagramNode }>,
    swimlanes: ReadonlyArray<{ Group: DiagramGroup }>,
): void {
    for (const entry of pageNodes) {
        const node = entry.Node;
        if (node.GroupID) continue;
        let best: DiagramGroup | undefined;
        let bestArea = Infinity;
        for (const laneRec of swimlanes) {
            const g = laneRec.Group;
            if (!DiagramIdsEqual(g.LayerID, node.LayerID)) continue;
            if (!isNodeCenterInsideGroup(node, g)) continue;
            const area = g.Size.Width * g.Size.Height;
            if (area < bestArea) {
                best = g;
                bestArea = area;
            }
        }
        if (best) node.GroupID = best.ID;
    }
}

function extractStandardText(raw: unknown): string {
    return extractStandardExplicitText(raw).Text;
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
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const exportTotalElements =
        (normalized.Pages?.length ?? 0) +
        (normalized.Layers?.length ?? 0) +
        normalized.Nodes.length +
        normalized.Groups.length +
        normalized.Edges.length +
        (normalized.Annotations?.length ?? 0);
    if (exportTotalElements > limits.MaxImportedElements) {
        FailFormat(
            'ELEMENT_LIMIT_EXCEEDED',
            `Exported Standard Import element count (${exportTotalElements}) exceeds limit (${limits.MaxImportedElements}).`,
            'lucid',
            { File: 'document.json' },
        );
    }
    AssertProjectedImportNativeTokenBudget('lucid', limits, {
        PagesCount: normalized.Pages?.length ?? 0,
        LayersCount: normalized.Layers?.length ?? 0,
        Nodes: normalized.Nodes,
        Groups: normalized.Groups,
        Edges: normalized.Edges,
        Annotations: normalized.Annotations ?? [],
        NodeAlwaysHasAccent: true,
        GroupAlwaysHasAccent: false,
        SwimlaneGroupAlwaysHasAccent: true,
        PreserveNodeGroupId: true,
        PreserveNodeSubtitle: false,
        PreserveNodeTargetPageId: true,
        PreserveGroupParentId: true,
        PreservePageSize: false,
        AnnotationsBecomeNodes: true,
        EdgeAlwaysHasRouting: true,
        EdgeAlwaysHasLineStyle: true,
        EdgeAlwaysHasColor: true,
        EdgeAlwaysHasStrokeWidth: true,
    }, 'document.json');
    const theme = ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme);
    const losses: DiagramFormatDiagnostic[] = [];
    const idMap = new LucidIdMapper();
    if (normalized.SemanticModel) losses.push({ Code: 'LUCID_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was exported as Standard Import shapes and lines.` });
    CollectUnemittedDocumentAndPageFieldLosses(normalized, normalized.Pages ?? [], 'LUCID', losses);

    // Pre-allocate <=36-char page IDs so cross-page offPageLink actions resolve cleanly.
    for (const page of normalized.Pages ?? []) idMap.Map(page.ID, 'p');

    const pages = (normalized.Pages ?? []).map((page) => {
        const mappedPageId = idMap.Map(page.ID, 'p');
        const pageLayers = (normalized.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, page.ID));
        const paintCompare = DiagramPaintComparator(pageLayers);
        const pageNodes = normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, page.ID));
        const pageGroups = normalized.Groups
            .filter((g) => DiagramIdsEqual(g.PageID, page.ID))
            .sort((a, b) => paintCompare({ item: a, rank: 0 }, { item: b, rank: 0 }));
        const swimlaneGroups = pageGroups.filter((g) => g.Kind === 'swimlane');
        const plainGroups = pageGroups.filter((g) => g.Kind !== 'swimlane');
        const pageEdges = normalized.Edges
            .filter((e) => DiagramIdsEqual(e.PageID, page.ID))
            .sort((a, b) => paintCompare({ item: a, rank: 1 }, { item: b, rank: 1 }));
        const pageNotes = (normalized.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, page.ID));
        const nodeById = new DiagramIdMap<DiagramNode>();
        for (const n of pageNodes) {
            nodeById.Set(n.ID, n);
            idMap.Map(n.ID, 's');
        }
        for (const g of pageGroups) idMap.Map(g.ID, 'g');
        for (const a of pageNotes) idMap.Map(a.ID, 'a');
        for (const e of pageEdges) idMap.Map(e.ID, 'e');
        const layerItems = new DiagramIdMap<string[]>();
        for (const l of pageLayers) {
            idMap.Map(l.ID, 'l');
            layerItems.Set(l.ID, []);
        }

        const allPaintEntries: Array<{ item: { ID: string; LayerID?: string; ZIndex?: number }; rank: number }> = [
            ...pageGroups.map((g) => ({ item: g, rank: 0 })),
            ...pageEdges.map((e) => ({ item: e, rank: 1 })),
            ...pageNodes.map((n) => ({ item: n, rank: 2 })),
            ...pageNotes.map((a) => ({ item: a, rank: 3 })),
        ];
        allPaintEntries.sort(paintCompare);
        for (const entry of allPaintEntries) {
            layerItems.Get(entry.item.LayerID)?.push(idMap.Map(entry.item.ID, 'i'));
        }

        const orderedShapeEntries: Array<
            | { Kind: 'swimlane'; item: DiagramGroup; rank: number }
            | { Kind: 'node'; item: DiagramNode; rank: number }
            | { Kind: 'note'; item: DiagramAnnotation; rank: number }
        > = [
            ...swimlaneGroups.map((g) => ({ Kind: 'swimlane' as const, item: g, rank: 0 })),
            ...pageNodes.map((n) => ({ Kind: 'node' as const, item: n, rank: 2 })),
            ...pageNotes.map((a) => ({ Kind: 'note' as const, item: a, rank: 3 })),
        ];
        orderedShapeEntries.sort(paintCompare);

        const attachedPortsByNode = collectAttachedPortsByNode(pageEdges, nodeById);
        const shapes = orderedShapeEntries.map((entry) => {
            if (entry.Kind === 'swimlane') {
                return serializeLucidSwimlaneShape(entry.item, idMap.Map(entry.item.ID, 'g'), page.ID, pageNodes, pageGroups, theme, losses);
            }
            if (entry.Kind === 'node') {
                return serializeLucidNodeShape(entry.item, idMap, page.ID, theme, attachedPortsByNode.Get(entry.item.ID), losses);
            }
            const a = entry.item;
            losses.push({
                Code: 'LUCID_ANNOTATION_CONVERTED_TO_SHAPE',
                Message: `Annotation '${a.ID}' (kind '${a.Kind}') was exported as a Standard Import shape and will re-import as a node.`,
                PageID: page.ID,
                ElementID: a.ID,
            });
            if (a.Card) losses.push({ Code: 'LUCID_CARD_FLATTENED', Message: `Data card on annotation '${a.ID}' exported as standard shape.`, PageID: page.ID, ElementID: a.ID });
            if (a.Anchor) losses.push({ Code: 'LUCID_ANNOTATION_ANCHOR_FLATTENED', Message: `Annotation anchor on '${a.ID}' cannot be represented in Standard Import.`, PageID: page.ID, ElementID: a.ID });
            CollectUnemittedAnnotationFieldLosses(a, page.ID, 'LUCID', losses);
            return {
                id: idMap.Map(a.ID, 'a'), type: a.Kind === 'label' ? 'text' : 'stickyNote',
                boundingBox: { x: RoundFormatPx(a.Position.X), y: RoundFormatPx(a.Position.Y), w: RoundFormatPx(a.Size.Width), h: RoundFormatPx(a.Size.Height) },
                text: a.Text,
                style: { fill: { type: 'color', color: theme.Surface }, stroke: { color: theme.BorderStrong, width: 1 } },
            };
        });
        const rebuiltPlainGroupBoxes = computeRebuiltPlainGroupBoxes(plainGroups, pageNodes);
        const groups = plainGroups.map((g) => {
            CollectUnemittedGroupFieldLosses(g, page.ID, 'LUCID', losses, { IncludeAccentColor: true });
            const items = [
                ...pageNodes.filter((n) => n.GroupID && DiagramIdsEqual(n.GroupID, g.ID)).map((n) => idMap.Map(n.ID, 's')),
                ...pageGroups.filter((sg) => sg.ParentGroupID && DiagramIdsEqual(sg.ParentGroupID, g.ID)).map((sg) => idMap.Map(sg.ID, 'g')),
            ];
            if (items.length === 0) {
                losses.push({
                    Code: 'LUCID_EMPTY_GROUP_BOUNDS_LOST',
                    Message: `Empty group '${g.ID}' has no members; Standard Import groups do not carry explicit bounding boxes.`,
                    PageID: page.ID,
                    ElementID: g.ID,
                });
            } else {
                const rebuilt = rebuiltPlainGroupBoxes.Get(g.ID)!;
                const ax = RoundFormatPx(g.Position.X);
                const ay = RoundFormatPx(g.Position.Y);
                const aw = RoundFormatPx(g.Size.Width);
                const ah = RoundFormatPx(g.Size.Height);
                if (
                    Math.abs(ax - rebuilt.X) > GROUP_BOUNDS_EPSILON ||
                    Math.abs(ay - rebuilt.Y) > GROUP_BOUNDS_EPSILON ||
                    Math.abs(aw - rebuilt.Width) > GROUP_BOUNDS_EPSILON ||
                    Math.abs(ah - rebuilt.Height) > GROUP_BOUNDS_EPSILON
                ) {
                    losses.push({
                        Code: 'LUCID_GROUP_BOUNDS_LOST',
                        Message: `Group '${g.ID}' authored bounds (${ax},${ay} ${aw}x${ah}) differ from Standard Import member-derived bounds (${rebuilt.X},${rebuilt.Y} ${rebuilt.Width}x${rebuilt.Height}).`,
                        PageID: page.ID,
                        ElementID: g.ID,
                    });
                }
            }
            return {
                id: idMap.Map(g.ID, 'g'),
                items,
                note: g.Label,
            };
        });
        const lines = pageEdges.map((e) => {
            CollectUnemittedEdgeFieldLosses(e, page.ID, 'LUCID', losses);
            const effectiveRouting = e.Routing ?? normalized.DefaultRouting;
            const lineType = MapRoutingToStandardLineType(effectiveRouting);
            const srcPos = PortOrSideToStandardPosition(nodeById.Get(e.SourceNodeID), e.SourcePortID, e.SourceSide);
            const tgtPos = PortOrSideToStandardPosition(nodeById.Get(e.TargetNodeID), e.TargetPortID, e.TargetSide);
            if (srcPos.PortLost) losses.push({ Code: 'LUCID_PORT_ATTACHMENT_LOST', Message: `Source port '${e.SourcePortID}' on edge '${e.ID}' could not be mapped to Standard Import endpoint coordinates.`, PageID: page.ID, ElementID: e.ID });
            if (tgtPos.PortLost) losses.push({ Code: 'LUCID_PORT_ATTACHMENT_LOST', Message: `Target port '${e.TargetPortID}' on edge '${e.ID}' could not be mapped to Standard Import endpoint coordinates.`, PageID: page.ID, ElementID: e.ID });
            if (e.SourceCardinality && e.StartMarker && e.StartMarker !== 'none' && e.StartMarker !== 'arrow' && e.StartMarker !== e.SourceCardinality) {
                losses.push({ Code: 'LUCID_EDGE_MARKER_LOST', Message: `Source marker '${e.StartMarker}' on edge '${e.ID}' was superseded by cardinality '${e.SourceCardinality}' in Standard Import export.`, PageID: page.ID, ElementID: e.ID });
            }
            if (e.TargetCardinality && e.EndMarker && e.EndMarker !== 'none' && e.EndMarker !== 'arrow' && e.EndMarker !== e.TargetCardinality) {
                losses.push({ Code: 'LUCID_EDGE_MARKER_LOST', Message: `Target marker '${e.EndMarker}' on edge '${e.ID}' was superseded by cardinality '${e.TargetCardinality}' in Standard Import export.`, PageID: page.ID, ElementID: e.ID });
            }
            const srcMarker = e.SourceCardinality ?? e.StartMarker ?? 'none';
            const tgtMarker = e.TargetCardinality ?? e.EndMarker ?? 'arrow';
            if (IsStandardMarkerLossy(srcMarker)) {
                losses.push({ Code: 'LUCID_EDGE_MARKER_LOST', Message: `Source marker '${srcMarker}' on edge '${e.ID}' cannot be distinguished from 'open-triangle' in Standard Import export.`, PageID: page.ID, ElementID: e.ID });
            }
            if (IsStandardMarkerLossy(tgtMarker)) {
                losses.push({ Code: 'LUCID_EDGE_MARKER_LOST', Message: `Target marker '${tgtMarker}' on edge '${e.ID}' cannot be distinguished from 'open-triangle' in Standard Import export.`, PageID: page.ID, ElementID: e.ID });
            }
            const pts = e.Waypoints?.map((pt) => ({ x: RoundFormatPx(pt.X), y: RoundFormatPx(pt.Y) }));
            if (lineType === 'curved' && pts?.length) {
                losses.push({ Code: 'LUCID_CURVED_WAYPOINTS_APPROXIMATED', Message: `Curved edge '${e.ID}' waypoints exported as straight joints.`, PageID: page.ID, ElementID: e.ID });
            }
            return {
                id: idMap.Map(e.ID, 'e'), lineType,
                endpoint1: {
                    type: 'shapeEndpoint', shapeId: idMap.Map(e.SourceNodeID, 's'),
                    ...(srcPos.Position ? { position: srcPos.Position } : {}),
                    style: MapMarkerToStandardEndpoint(srcMarker),
                },
                endpoint2: {
                    type: 'shapeEndpoint', shapeId: idMap.Map(e.TargetNodeID, 's'),
                    ...(tgtPos.Position ? { position: tgtPos.Position } : {}),
                    style: MapMarkerToStandardEndpoint(tgtMarker),
                },
                ...(e.Label ? { text: [{ text: e.Label, position: 0.5, side: 'middle' }] } : {}),
                ...(pts?.length ? (lineType === 'elbow' ? { elbowControlPoints: pts } : { joints: pts }) : {}),
                stroke: { color: ResolveConcreteColorOrFallback(e.Color, theme.EdgeStroke), width: e.StrokeWidth ?? 2, style: e.LineStyle ?? 'solid' },
            };
        });
        const layers = pageLayers.map((l, idx) => {
            const droppedLayerFields: string[] = [];
            if (!l.Visible) droppedLayerFields.push('Visible');
            if (l.Locked) droppedLayerFields.push('Locked');
            if (droppedLayerFields.length > 0) {
                losses.push({
                    Code: 'LUCID_LAYER_METADATA_LOST',
                    Message: `Layer '${l.ID}' field(s) (${droppedLayerFields.join(', ')}) cannot be represented in Standard Import layers.`,
                    PageID: page.ID,
                    ElementID: l.ID,
                });
            }
            return { id: idMap.Map(l.ID, 'l'), title: l.Name, layerIndex: idx, items: layerItems.Get(l.ID) ?? [] };
        });
        return { id: mappedPageId, title: page.Name, shapes, lines, groups, layers };
    });

    let totalMemberships = 0;
    for (const p of pages) {
        for (const l of p.layers) totalMemberships += l.items.length;
        for (const g of p.groups) totalMemberships += g.items.length;
    }
    const maxMemberships = limits.MaxImportedElements * MEMBERSHIP_BUDGET_MULTIPLIER;
    if (totalMemberships > maxMemberships) {
        FailFormat(
            'ELEMENT_LIMIT_EXCEEDED',
            `Exported Standard Import membership count (${totalMemberships}) exceeds limit (${maxMemberships}).`,
            'lucid',
            { File: 'document.json' },
        );
    }
    const jsonText = JSON.stringify({ version: 1, title: normalized.Title ?? 'Diagram', pages }, null, options.PrettyJson ? 2 : undefined);
    const jsonBytes = EncodeDiagramUtf8(jsonText);
    const maxDocBytes = Math.min(limits.StandardImportMaxDocumentBytes, limits.StandardImportMaxTotalBytes);
    if (jsonBytes.byteLength > maxDocBytes) {
        FailFormat(
            'LUCID_DOCUMENT_LIMIT_EXCEEDED',
            `Exported Standard Import document.json (${jsonBytes.byteLength} bytes) exceeds limit (${maxDocBytes} bytes).`,
            'lucid',
            { File: 'document.json' },
        );
    }
    AssertBoundedJsonTokens(jsonText, limits.JsonMaxDepth, limits.JsonMaxTokens, 'lucid', 'document.json');
    const stem = ResolveExportFileStem(options.FileName, normalized.Title, 'diagram');
    const result: DiagramExportResult = options.Archive
        ? { Format: 'lucid', MimeType: 'application/zip', FileName: `${stem}.lucid`, Bytes: options.Archive.WriteZip([{ Name: 'document.json', Data: jsonBytes }]), Warnings: [], Losses: losses }
        : { Format: 'lucid', MimeType: 'application/json', FileName: `${stem}.lucid.json`, Bytes: jsonBytes, Warnings: [], Losses: losses };
    return EnforceStrictExport(result, options);
}

function collectAttachedPortsByNode(
    pageEdges: readonly DiagramEdge[],
    nodeById: DiagramIdMap<DiagramNode>,
): DiagramIdMap<DiagramIdSet> {
    const out = new DiagramIdMap<DiagramIdSet>();
    const mark = (nodeId: string, portId: string | undefined): void => {
        if (!portId) return;
        let set = out.Get(nodeId);
        if (!set) {
            set = new DiagramIdSet();
            out.Set(nodeId, set);
        }
        set.Add(portId);
    };
    for (const e of pageEdges) {
        if (!nodeById.Has(e.SourceNodeID) || !nodeById.Has(e.TargetNodeID)) continue;
        mark(e.SourceNodeID, e.SourcePortID);
        mark(e.TargetNodeID, e.TargetPortID);
    }
    return out;
}

function computeRebuiltPlainGroupBoxes(
    plainGroups: readonly DiagramGroup[],
    pageNodes: readonly DiagramNode[],
): DiagramIdMap<{ X: number; Y: number; Width: number; Height: number }> {
    const groupById = new DiagramIdMap<DiagramGroup>();
    const childPlainGroupsById = new DiagramIdMap<DiagramGroup[]>();
    const memberNodesById = new DiagramIdMap<DiagramNode[]>();
    for (const g of plainGroups) {
        groupById.Set(g.ID, g);
        childPlainGroupsById.Set(g.ID, []);
        memberNodesById.Set(g.ID, []);
    }
    for (const g of plainGroups) {
        if (g.ParentGroupID && groupById.Has(g.ParentGroupID)) {
            childPlainGroupsById.Get(g.ParentGroupID)!.push(g);
        }
    }
    for (const n of pageNodes) {
        if (n.GroupID && groupById.Has(n.GroupID)) {
            memberNodesById.Get(n.GroupID)!.push(n);
        }
    }
    const rebuilt = new DiagramIdMap<{ X: number; Y: number; Width: number; Height: number }>();
    for (const root of plainGroups) {
        if (rebuilt.Has(root.ID)) continue;
        const stack: Array<{ Group: DiagramGroup; Expanded: boolean }> = [{ Group: root, Expanded: false }];
        const active = new DiagramIdSet();
        while (stack.length > 0) {
            const top = stack.pop()!;
            if (rebuilt.Has(top.Group.ID)) continue;
            const childGroups = childPlainGroupsById.Get(top.Group.ID) ?? [];
            if (!top.Expanded) {
                active.Add(top.Group.ID);
                stack.push({ Group: top.Group, Expanded: true });
                for (const cg of childGroups) {
                    if (!rebuilt.Has(cg.ID) && !active.Has(cg.ID)) {
                        stack.push({ Group: cg, Expanded: false });
                    }
                }
            } else {
                const members: Array<{ Position: DiagramPoint; Size: { Width: number; Height: number } }> = [];
                for (const n of memberNodesById.Get(top.Group.ID) ?? []) {
                    members.push({
                        Position: { X: RoundFormatPx(n.Position.X), Y: RoundFormatPx(n.Position.Y) },
                        Size: { Width: RoundFormatPx(n.Size.Width), Height: RoundFormatPx(n.Size.Height) },
                    });
                }
                for (const cg of childGroups) {
                    const cb = rebuilt.Get(cg.ID);
                    if (cb) {
                        members.push({ Position: { X: cb.X, Y: cb.Y }, Size: { Width: cb.Width, Height: cb.Height } });
                    }
                }
                rebuilt.Set(top.Group.ID, computeMemberDerivedGroupBox(members));
            }
        }
    }
    return rebuilt;
}

function serializeLucidNodeShape(
    n: DiagramNode,
    idMap: LucidIdMapper,
    pageId: string,
    theme: ReturnType<typeof ResolveConcreteExportTheme>,
    attachedPorts: DiagramIdSet | undefined,
    losses: DiagramFormatDiagnostic[],
): Record<string, unknown> {
    if (n.Card) {
        losses.push({ Code: 'LUCID_CARD_FLATTENED', Message: `Data card on node '${n.ID}' exported as standard shape.`, PageID: pageId, ElementID: n.ID });
    } else if (!IsDocumentedStandardShapeKind(n.Kind) || (n.Kind === 'page-reference' && !n.TargetPageID)) {
        losses.push({ Code: 'LUCID_NODE_KIND_LOST', Message: `Node '${n.ID}' kind '${n.Kind}' is not in the documented Standard Import libraries and exported as 'process'.`, PageID: pageId, ElementID: n.ID });
    }
    CollectUnemittedNodeFieldLosses(n, pageId, 'LUCID', losses);
    for (const p of n.Ports) {
        if (!attachedPorts?.Has(p.ID)) {
            losses.push({
                Code: 'LUCID_UNATTACHED_PORT_LOST',
                Message: `Unattached port '${p.ID}' on node '${n.ID}' cannot be represented in Standard Import export without a connected line.`,
                PageID: pageId,
                ElementID: n.ID,
            });
        } else {
            const roundedOffset = RoundFormatPx(Math.max(0, Math.min(1, p.OffsetRatio ?? 0.5)));
            if (p.Side !== 'auto' && Math.abs(roundedOffset - 0.5) <= SI_CENTER_OFFSET_EPSILON) {
                losses.push({
                    Code: 'LUCID_PORT_IDENTITY_LOST',
                    Message: `Centered port '${p.ID}' on node '${n.ID}' (side '${p.Side}', offset ${roundedOffset}) exports as a plain side attachment and loses port identity on re-import.`,
                    PageID: pageId,
                    ElementID: n.ID,
                });
            }
            CollectUnemittedPortFieldLosses(n.ID, p, pageId, 'LUCID', losses, { SupportsLabel: false });
        }
    }
    const shapeType = n.Kind === 'page-reference' && !n.TargetPageID ? 'process' : MapKindToStandardShapeType(n.Kind);
    const mappedTargetPageId = n.TargetPageID ? idMap.Lookup(n.TargetPageID) ?? idMap.Map(n.TargetPageID, 'p') : undefined;
    const out: Record<string, unknown> = {
        id: idMap.Map(n.ID, 's'),
        type: shapeType,
        boundingBox: { x: RoundFormatPx(n.Position.X), y: RoundFormatPx(n.Position.Y), w: RoundFormatPx(n.Size.Width), h: RoundFormatPx(n.Size.Height) },
        text: n.Label,
        style: { fill: { type: 'color', color: theme.Surface }, stroke: { color: ResolveConcreteColorOrFallback(n.AccentColor, theme.Accent), width: 2 } },
    };
    if (shapeType === 'predefinedProcess') {
        const maxSide = RoundFormatPx(Math.max(1, n.Size.Width * 0.4));
        out.sideWidth = RoundFormatPx(Math.min(maxSide, Math.max(MIN_PREDEFINED_SIDE_WIDTH, Math.min(MAX_PREDEFINED_SIDE_WIDTH, n.Size.Width * 0.1))));
    }
    if (shapeType === 'offPageLink' && mappedTargetPageId) {
        out.actions = [{ type: 'gotoPage', pageId: mappedTargetPageId }];
    }
    return out;
}

function serializeLucidSwimlaneShape(
    g: DiagramGroup,
    mappedId: string,
    pageId: string,
    pageNodes: readonly DiagramNode[],
    pageGroups: readonly DiagramGroup[],
    theme: ReturnType<typeof ResolveConcreteExportTheme>,
    losses: DiagramFormatDiagnostic[],
): Record<string, unknown> {
    CollectUnemittedGroupFieldLosses(g, pageId, 'LUCID', losses, { SupportsVerticalOrientation: true });
    const swimlanesOnLayer = pageGroups.filter((sg) => sg.Kind === 'swimlane' && DiagramIdsEqual(sg.LayerID, g.LayerID));
    const hasChildGroups = pageGroups.some((sg) => sg.ParentGroupID && DiagramIdsEqual(sg.ParentGroupID, g.ID));
    const hasMemberMismatch = pageNodes.some((n) => {
        if (!n.GroupID || !DiagramIdsEqual(n.GroupID, g.ID)) return false;
        if (!isNodeCenterInsideGroup(n, g)) return true;
        const myArea = g.Size.Width * g.Size.Height;
        return swimlanesOnLayer.some(
            (other) => !DiagramIdsEqual(other.ID, g.ID) && isNodeCenterInsideGroup(n, other) && other.Size.Width * other.Size.Height < myArea,
        );
    });
    const hasForeignOverlap = pageNodes.some(
        (n) => !n.GroupID && DiagramIdsEqual(n.LayerID, g.LayerID) && isNodeCenterInsideGroup(n, g),
    );
    if (g.ParentGroupID || hasChildGroups || hasMemberMismatch || hasForeignOverlap) {
        losses.push({
            Code: 'LUCID_SWIMLANE_MEMBERSHIP_LOST',
            Message: `Swimlane '${g.ID}' nesting or non-geometric membership cannot be represented losslessly by Standard Import swimLanes bounds.`,
            PageID: pageId,
            ElementID: g.ID,
        });
    }
    const isVertical = g.Orientation === 'vertical';
    const laneMeasure = RoundFormatPx(isVertical ? g.Size.Width : g.Size.Height);
    const accent = g.AccentColor ? ResolveConcreteColorOrFallback(g.AccentColor, theme.Accent) : undefined;
    return {
        id: mappedId,
        type: 'swimLanes',
        boundingBox: { x: RoundFormatPx(g.Position.X), y: RoundFormatPx(g.Position.Y), w: RoundFormatPx(g.Size.Width), h: RoundFormatPx(g.Size.Height) },
        vertical: isVertical,
        magnetize: true,
        titleBar: { height: RoundFormatPx(g.HeaderHeight ?? DEFAULT_SWIMLANE_HEADER_HEIGHT), verticalText: !isVertical },
        lanes: [{ title: g.Label, width: laneMeasure, ...(accent ? { headerFill: accent } : {}) }],
    };
}
