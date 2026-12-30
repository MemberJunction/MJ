/**
 * Unified diagram formats registry, format detection, and Node vs browser capability matrix
 * for `@memberjunction/diagram-core/formats` (§3.1–3.3, PR1-S16).
 */
import { ExportDiagramToJson, ExportDiagramToSvg, ImportDiagramFromJson } from '../export.js';
import { DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import type { DiagramDocument } from '../types.js';
import { ToDiagramArchiveLimits, type DiagramArchivePort } from './archive-port.js';
import {
    AssertFormatNotAborted, AssertProjectedImportNativeTokenBudget, CollectUnemittedAnnotationFieldLosses,
    CollectUnemittedDocumentAndPageFieldLosses, CollectUnemittedEdgeFieldLosses, CollectUnemittedGroupFieldLosses,
    CollectUnemittedNodeFieldLosses, CountSerializedXmlEvents, DecodeDiagramUtf8, DetectUnsupportedBinaryFormat,
    EncodeDiagramUtf8, EnforceStrictExport, EnsureDiagramFormatError, FailFormat, IsZipSignature,
    ResolveConcreteExportTheme, ResolveExportFileStem, SliceUtf8Prefix, type DiagramExportOptions,
    type DiagramExportResult, type DiagramFormatCapability, type DiagramFormatDiagnostic, type DiagramFormatId,
    type DiagramImportOptions, type DiagramImportResult, type DiagramMermaidDialect,
} from './contract.js';
import { ExportDrawioDiagram, ImportDrawioDiagram } from './drawio.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';
import { ExportLucidDiagram, ImportLucidDiagram } from './lucid.js';
import { ExportMermaidClassDiagram, ParseMermaidClassLines } from './mermaid-class.js';
import { ExportMermaidErDiagram, ParseMermaidErLines } from './mermaid-er.js';
import { ExportMermaidFlowchart, ParseMermaidFlowchartLines } from './mermaid-flow.js';
import { DetectMermaidDialectFromLines, ScanMermaidLines } from './mermaid-lexer.js';
import { ExportMermaidSequenceDiagram, ParseMermaidSequenceLines } from './mermaid-sequence.js';
import { ExportMermaidStateDiagram, ParseMermaidStateLines } from './mermaid-state.js';
import { ImportSvgDiagram } from './svg-reader.js';
import { ImportVsdxDiagram } from './vsdx-reader.js';
import { ExportVsdxDiagram } from './vsdx-writer.js';

export interface DiagramRuntimeCapabilityEntry {
    Format: DiagramFormatId | 'png' | 'pdf';
    CanImport: boolean;
    CanExport: boolean;
    RequiresArchiveForZip: boolean;
    Note?: string;
}

export const DIAGRAM_FORMAT_CAPABILITIES: Readonly<Record<DiagramFormatId, Readonly<DiagramFormatCapability>>> = Object.freeze({
    vsdx: Object.freeze({ Format: 'vsdx', Extensions: Object.freeze(['.vsdx']), MimeType: 'application/vnd.ms-visio.drawing.main+xml', CanImport: true, CanExport: true, RequiresArchiveForZip: true, SupportedInNode: true, SupportedInBrowser: true }),
    drawio: Object.freeze({ Format: 'drawio', Extensions: Object.freeze(['.drawio', '.xml']), MimeType: 'application/vnd.jgraph.mxfile', CanImport: true, CanExport: true, RequiresArchiveForZip: false, SupportedInNode: true, SupportedInBrowser: true }),
    lucid: Object.freeze({ Format: 'lucid', Extensions: Object.freeze(['.lucid']), MimeType: 'application/zip', CanImport: true, CanExport: true, RequiresArchiveForZip: false, SupportedInNode: true, SupportedInBrowser: true }),
    mermaid: Object.freeze({ Format: 'mermaid', Extensions: Object.freeze(['.mmd', '.mermaid']), MimeType: 'text/vnd.mermaid', CanImport: true, CanExport: true, RequiresArchiveForZip: false, SupportedInNode: true, SupportedInBrowser: true }),
    svg: Object.freeze({ Format: 'svg', Extensions: Object.freeze(['.svg']), MimeType: 'image/svg+xml', CanImport: true, CanExport: true, RequiresArchiveForZip: false, SupportedInNode: true, SupportedInBrowser: true }),
    json: Object.freeze({ Format: 'json', Extensions: Object.freeze(['.json']), MimeType: 'application/vnd.mj.diagram+json', CanImport: true, CanExport: true, RequiresArchiveForZip: false, SupportedInNode: true, SupportedInBrowser: true }),
});

export function GetDiagramFormatCapability(format: DiagramFormatId): Readonly<DiagramFormatCapability> { return DIAGRAM_FORMAT_CAPABILITIES[format]; }
export function ListDiagramFormatCapabilities(): ReadonlyArray<Readonly<DiagramFormatCapability>> { return Object.values(DIAGRAM_FORMAT_CAPABILITIES); }

export function GetDiagramEnvironmentCapabilityMatrix(runtime: 'node' | 'browser'): ReadonlyArray<DiagramRuntimeCapabilityEntry> {
    const base: DiagramRuntimeCapabilityEntry[] = ListDiagramFormatCapabilities().map((c) => ({
        Format: c.Format, CanImport: c.CanImport, CanExport: c.CanExport, RequiresArchiveForZip: c.RequiresArchiveForZip,
    }));
    base.push(
        { Format: 'pdf', CanImport: false, CanExport: true, RequiresArchiveForZip: false, Note: 'Vector PDF export is L0-capable; PDF import is unsupported.' },
        { Format: 'png', CanImport: false, CanExport: runtime === 'browser', RequiresArchiveForZip: false, Note: runtime === 'browser' ? 'PNG raster export runs via browser Canvas 2D (L1).' : 'PNG_BROWSER_ONLY: use browser Studio for PNG export.' },
    );
    return Object.freeze(base);
}

const DETECT_PREVIEW_BYTES = 4096; // 4 KiB UTF-8 prefix scanned for text format detection
const ZIP_CD_SIG = 0x02014b50; // PKZIP central directory header signature
const ZIP_EOCD_SIG = 0x06054b50; // PKZIP end-of-central-directory signature
const MAX_EOCD_SCAN_BYTES = 65_557; // 22-byte EOCD + 65,535-byte max ZIP comment

export function DetectDiagramFormat(
    input: string | Uint8Array,
    fileName?: string,
    archive?: DiagramArchivePort,
    limits?: Partial<DiagramFormatLimits>,
): DiagramFormatId | null {
    const ext = fileName && fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).trim().toLowerCase() : '';
    if (ext === 'png' || ext === 'pdf') FailFormat('UNSUPPORTED_IMPORT_FORMAT', `Importing '.${ext}' files is not supported.`, undefined, fileName ? { File: fileName } : undefined);
    const resolvedLimits = ResolveDiagramFormatLimits(limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    if (input instanceof Uint8Array) {
        const unsupported = DetectUnsupportedBinaryFormat(input);
        if (unsupported) FailFormat('UNSUPPORTED_IMPORT_FORMAT', `Importing '${unsupported.toUpperCase()}' binary files is not supported.`, undefined, fileName ? { File: fileName } : undefined);
        if (IsZipSignature(input)) {
            const detected = detectZipFormatFromHeaders(input, resolvedLimits, fileName);
            if (detected) return detected;
            if (archive && !hasZipEocd(input)) {
                const entries = archive.ReadZip(input, ToDiagramArchiveLimits(resolvedLimits, false));
                if (entries.has('document.json')) return 'lucid';
                if (entries.has('visio/document.xml') || entries.has('[Content_Types].xml')) return 'vsdx';
            }
            return ext === 'lucid' ? 'lucid' : 'vsdx';
        }
    }
    const preview = (typeof input === 'string'
        ? input.slice(0, DETECT_PREVIEW_BYTES)
        : DecodeDiagramUtf8(SliceUtf8Prefix(input, DETECT_PREVIEW_BYTES), undefined, fileName)).trimStart();
    if (preview.startsWith('{')) return /"version"\s*:\s*1\b/.test(preview) && /"pages"\s*:/.test(preview) ? 'lucid' : 'json';
    if (preview.startsWith('<')) {
        const lower = preview.toLowerCase();
        if (lower.includes('<mxfile') || lower.includes('<mxgraphmodel')) return 'drawio';
        if (lower.includes('<svg')) return 'svg';
    }
    if (looksLikeMermaid(preview)) return 'mermaid';
    const extMap: Record<string, DiagramFormatId> = { vsdx: 'vsdx', drawio: 'drawio', lucid: 'lucid', mmd: 'mermaid', mermaid: 'mermaid', svg: 'svg', json: 'json' };
    return extMap[ext] ?? null;
}

function hasZipEocd(bytes: Uint8Array): boolean {
    return locateZipEocdOffset(bytes) >= 0;
}

function locateZipEocdOffset(bytes: Uint8Array): number {
    if (bytes.byteLength < 22) return -1;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = Math.max(0, bytes.byteLength - MAX_EOCD_SCAN_BYTES);
    for (let i = bytes.byteLength - 22; i >= start; i--) {
        if (view.getUint32(i, true) === ZIP_EOCD_SIG) return i;
    }
    return -1;
}

/** Classifies a PKZIP payload by scanning Central Directory entry names with zero decompression while enforcing caller limits. */
function detectZipFormatFromHeaders(bytes: Uint8Array, limits: Readonly<DiagramFormatLimits>, fileName?: string): 'lucid' | 'vsdx' | null {
    if (bytes.byteLength > limits.ZipMaxCompressedBytes) {
        FailFormat('BYTE_LIMIT_EXCEEDED', `ZIP archive size (${bytes.byteLength} bytes) exceeds limit (${limits.ZipMaxCompressedBytes} bytes).`, undefined, fileName ? { File: fileName } : undefined);
    }
    const eocdOffset = locateZipEocdOffset(bytes);
    if (eocdOffset < 0) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    if (totalEntries > limits.ZipMaxEntries) {
        FailFormat('ZIP_ENTRY_LIMIT_EXCEEDED', `ZIP archive contains ${totalEntries} entries, exceeding limit (${limits.ZipMaxEntries}).`, undefined, fileName ? { File: fileName } : undefined);
    }
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    let totalDeclared = 0;
    let hasDocumentJson = false;
    let hasVsdxPart = false;
    for (let i = 0; i < totalEntries; i++) {
        if (cdOffset + 46 > bytes.byteLength || view.getUint32(cdOffset, true) !== ZIP_CD_SIG) return null;
        const uncompSize = view.getUint32(cdOffset + 24, true);
        if (uncompSize > limits.ZipMaxSingleEntryBytes) {
            FailFormat('ZIP_ENTRY_SIZE_LIMIT_EXCEEDED', `ZIP entry declared size (${uncompSize} bytes) exceeds limit (${limits.ZipMaxSingleEntryBytes} bytes).`, undefined, fileName ? { File: fileName } : undefined);
        }
        totalDeclared += uncompSize;
        if (totalDeclared > limits.ZipMaxTotalUncompressedBytes) {
            FailFormat('ZIP_TOTAL_SIZE_LIMIT_EXCEEDED', `ZIP aggregate declared size (${totalDeclared} bytes) exceeds limit (${limits.ZipMaxTotalUncompressedBytes} bytes).`, undefined, fileName ? { File: fileName } : undefined);
        }
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        if (cdOffset + 46 + nameLen + extraLen + commentLen > bytes.byteLength) return null;
        try {
            const rawName = DecodeDiagramUtf8(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
            const clean = rawName.replace(/\\/g, '/').replace(/^\.\//, '').trim();
            const lower = clean.toLowerCase();
            if (clean === 'document.json') hasDocumentJson = true;
            if (lower === 'visio/document.xml' || lower === '[content_types].xml') hasVsdxPart = true;
        } catch { /* let format reader report invalid UTF-8 entry name */ }
        cdOffset += 46 + nameLen + extraLen + commentLen;
    }
    if (hasDocumentJson) return 'lucid';
    if (hasVsdxPart) return 'vsdx';
    return null;
}

function looksLikeMermaid(preview: string): boolean {
    for (const raw of preview.split(/\r?\n/)) {
        const t = raw.trim();
        if (!t || (t.startsWith('%%') && !t.startsWith('%%{'))) continue;
        if (t.startsWith('%%{')) return true;
        const head = t.split(/\s+/)[0] ?? '';
        return head === 'flowchart' || head === 'graph' || head === 'sequenceDiagram' || head === 'classDiagram' || head === 'erDiagram' || head === 'stateDiagram' || (head.startsWith('stateDiagram-') && head.endsWith('2'));
    }
    return false;
}

export function ImportMermaidDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    const dialect = DetectMermaidDialectFromLines(Lines);
    if (dialect === 'flowchart') return ParseMermaidFlowchartLines(Lines, Limits, options.FileName, options.Signal);
    if (dialect === 'state') return ParseMermaidStateLines(Lines, Limits, options.FileName, options.Signal);
    if (dialect === 'sequence') return ParseMermaidSequenceLines(Lines, Limits, options.FileName, options.Signal);
    if (dialect === 'class') return ParseMermaidClassLines(Lines, Limits, options.FileName, options.Signal);
    if (dialect === 'er') return ParseMermaidErLines(Lines, Limits, options.FileName, options.Signal);
    FailFormat('MERMAID_UNSUPPORTED_DIALECT', 'Unrecognized or unsupported Mermaid diagram header.', 'mermaid', Lines[0] ? { File: options.FileName, Line: Lines[0].Line, Column: Lines[0].Column } : { File: options.FileName });
}

export function ExportMermaidDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const dialect: DiagramMermaidDialect = options.MermaidDialect ?? doc.SemanticModel?.Kind ?? 'flowchart';
    if (dialect === 'state') return ExportMermaidStateDiagram(doc, options);
    if (dialect === 'sequence') return ExportMermaidSequenceDiagram(doc, options);
    if (dialect === 'class') return ExportMermaidClassDiagram(doc, options);
    if (dialect === 'er') return ExportMermaidErDiagram(doc, options);
    return ExportMermaidFlowchart(doc, options);
}

export function ImportDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    AssertFormatNotAborted(options.Signal, options.Format);
    const format = options.Format ?? DetectDiagramFormat(input, options.FileName, options.Archive, options.Limits);
    if (!format) FailFormat('UNKNOWN_DIAGRAM_FORMAT', 'Unable to detect a supported diagram format from input.', undefined, options.FileName ? { File: options.FileName } : undefined);
    try {
        if (format === 'vsdx') return ImportVsdxDiagram(typeof input === 'string' ? EncodeDiagramUtf8(input) : input, options);
        if (format === 'drawio') return ImportDrawioDiagram(input, options);
        if (format === 'lucid') return ImportLucidDiagram(input, options);
        if (format === 'mermaid') return ImportMermaidDiagram(input, options);
        if (format === 'svg') return ImportSvgDiagram(input, options);
        const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        const rawText = typeof input === 'string' ? input : DecodeDiagramUtf8(input, limits.ZipMaxSingleEntryBytes, options.FileName);
        return { Document: ImportDiagramFromJson(rawText, limits.JsonMaxTokens), Format: 'json', Warnings: [], Losses: [] };
    } catch (error) {
        throw EnsureDiagramFormatError(error, format, options.FileName);
    }
}

export function ExportDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    if (options.Format === 'vsdx') return ExportVsdxDiagram(doc, options);
    if (options.Format === 'drawio') return ExportDrawioDiagram(doc, options);
    if (options.Format === 'lucid') return ExportLucidDiagram(doc, options);
    if (options.Format === 'mermaid') return ExportMermaidDiagram(doc, options);
    if (options.Format === 'svg') {
        const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        const normalized = NormalizeDiagramDocument(doc, { wire: true });
        const pageId = options.PageID ?? normalized.Pages![0]!.ID;
        const svgScope = collectSvgExportScopeAndLosses(normalized, pageId, limits);
        let svg: string;
        try {
            svg = ExportDiagramToSvg(normalized, { PageID: options.PageID, UseSemanticTokens: false, Theme: ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme) });
        } catch (error) {
            if (error instanceof Error && error.message.includes('XML 1.0')) {
                FailFormat('SVG_INVALID_XML_CHARACTER', error.message, 'svg');
            }
            throw EnsureDiagramFormatError(error, 'svg', options.FileName);
        }
        if (/\bvar\s*\(|\bcurrentcolor\b/i.test(svg)) FailFormat('UNRESOLVED_SVG_STYLE', 'Standalone SVG export contains unresolved CSS variables or currentColor.', 'svg');
        const svgBytes = EncodeDiagramUtf8(svg);
        if (svgBytes.byteLength > limits.SvgMaxInputBytes) {
            FailFormat('SVG_BYTE_LIMIT_EXCEEDED', `Exported SVG size (${svgBytes.byteLength} bytes) exceeds limit (${limits.SvgMaxInputBytes} bytes).`, 'svg');
        }
        const xmlEvents = CountSerializedXmlEvents(svg);
        if (xmlEvents > limits.XmlMaxEvents) {
            FailFormat('XML_EVENT_LIMIT_EXCEEDED', `Exported SVG XML event count (${xmlEvents}) exceeds limit (${limits.XmlMaxEvents}).`, 'svg');
        }
        return EnforceStrictExport(
            { Format: 'svg', MimeType: DIAGRAM_FORMAT_CAPABILITIES.svg.MimeType, FileName: `${ResolveExportFileStem(options.FileName, normalized.Title, 'diagram')}.svg`, Bytes: svgBytes, Warnings: [], Losses: svgScope.Losses },
            options,
        );
    }
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const json = ExportDiagramToJson(doc, options.PrettyJson ?? true, undefined, limits.JsonMaxTokens);
    return EnforceStrictExport(
        { Format: 'json', MimeType: DIAGRAM_FORMAT_CAPABILITIES.json.MimeType, FileName: `${ResolveExportFileStem(options.FileName, doc.Title, 'diagram')}.json`, Bytes: EncodeDiagramUtf8(json), Warnings: [], Losses: [] },
        options,
    );
}

const SVG_ROUNDTRIP_NODE_KINDS: ReadonlySet<string> = new Set([
    'process', 'decision', 'start-end', 'database', 'note', 'subprocess', 'data',
    'document', 'actor', 'manual-operation', 'sticky', 'callout', 'lifeline', 'table',
]);

function collectSvgExportScopeAndLosses(
    doc: DiagramDocument,
    pageId: string,
    limits: Readonly<DiagramFormatLimits>,
): { Losses: DiagramFormatDiagnostic[] } {
    const losses: DiagramFormatDiagnostic[] = [];
    const selectedPage = (doc.Pages ?? []).find((p) => DiagramIdsEqual(p.ID, pageId));
    CollectUnemittedDocumentAndPageFieldLosses(doc, selectedPage ? [selectedPage] : [], 'SVG', losses);
    for (const p of doc.Pages ?? []) {
        if (!DiagramIdsEqual(p.ID, pageId)) {
            losses.push({ Code: 'SVG_PAGE_OMITTED', Message: `Page '${p.Name}' was omitted because standalone SVG exports a single page.`, PageID: p.ID });
        }
    }
    const visibleLayers = new DiagramIdSet();
    for (const l of doc.Layers ?? []) {
        if (!DiagramIdsEqual(l.PageID, pageId)) continue;
        if (!l.Visible) {
            losses.push({ Code: 'SVG_HIDDEN_LAYER_OMITTED', Message: `Hidden layer '${l.Name}' was omitted from standalone SVG export.`, PageID: pageId, ElementID: l.ID });
        } else {
            visibleLayers.Add(l.ID);
        }
    }
    const visibleGroups = doc.Groups.filter((g) => DiagramIdsEqual(g.PageID, pageId) && visibleLayers.Has(g.LayerID));
    const visibleNodes = doc.Nodes.filter((n) => DiagramIdsEqual(n.PageID, pageId) && visibleLayers.Has(n.LayerID));
    const visibleNodeIds = new DiagramIdSet(visibleNodes.map((n) => n.ID));
    const visibleEdges = doc.Edges.filter((e) => DiagramIdsEqual(e.PageID, pageId) && visibleLayers.Has(e.LayerID));
    const emittedEdges = visibleEdges.filter((e) => visibleNodeIds.Has(e.SourceNodeID) && visibleNodeIds.Has(e.TargetNodeID));
    const visibleAnnotations = (doc.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, pageId) && visibleLayers.Has(a.LayerID));

    const totalSvgElements = visibleGroups.length + visibleNodes.length + emittedEdges.length + visibleAnnotations.length;
    if (totalSvgElements > limits.MaxImportedElements) {
        FailFormat('ELEMENT_LIMIT_EXCEEDED', `Exported SVG element count (${totalSvgElements}) exceeds limit (${limits.MaxImportedElements}).`, 'svg');
    }
    AssertProjectedImportNativeTokenBudget('svg', limits, {
        PagesCount: 1,
        LayersCount: 1,
        Nodes: visibleNodes,
        Groups: visibleGroups,
        Edges: emittedEdges,
        Annotations: visibleAnnotations,
        NodeAlwaysHasAccent: true,
        GroupAlwaysHasAccent: false,
        PreserveNodeGroupId: false,
        PreserveNodeSubtitle: true,
        PreserveNodeTargetPageId: false,
        PreserveGroupParentId: false,
        PreservePageSize: false,
        AnnotationsBecomeNodes: false,
        EdgeAlwaysHasRouting: true,
        EdgeAlwaysHasLineStyle: true,
        EdgeAlwaysHasColor: true,
        EdgeAlwaysHasStrokeWidth: true,
    });

    if (doc.SemanticModel) {
        losses.push({ Code: 'SVG_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${doc.SemanticModel.Kind}' was exported as static vector SVG artwork.`, PageID: pageId });
    }
    for (const g of visibleGroups) {
        CollectUnemittedGroupFieldLosses(g, pageId, 'SVG', losses, { IncludeAccentColor: true });
        if (g.ParentGroupID) {
            losses.push({ Code: 'SVG_GROUP_MEMBERSHIP_LOST', Message: `Nested group membership ('${g.ID}' -> '${g.ParentGroupID}') cannot be preserved in standalone SVG export.`, PageID: pageId, ElementID: g.ID });
        }
    }
    for (const n of visibleNodes) {
        if (n.Card) {
            losses.push({ Code: 'SVG_CARD_FLATTENED', Message: `Data card on node '${n.ID}' was exported as static vector artwork.`, PageID: pageId, ElementID: n.ID });
        } else if (!SVG_ROUNDTRIP_NODE_KINDS.has(n.Kind)) {
            losses.push({ Code: 'SVG_NODE_KIND_LOST', Message: `Node '${n.ID}' kind '${n.Kind}' cannot be preserved in standalone SVG round trip and imports as 'process'.`, PageID: pageId, ElementID: n.ID });
        }
        if (n.Kind === 'note' && n.AccentColor?.trim()) {
            losses.push({ Code: 'SVG_NODE_ACCENT_LOST', Message: `AccentColor '${n.AccentColor}' on note node '${n.ID}' is not rendered in standalone SVG export.`, PageID: pageId, ElementID: n.ID });
        }
        if (n.GroupID) {
            losses.push({ Code: 'SVG_GROUP_MEMBERSHIP_LOST', Message: `Group membership ('${n.ID}' -> '${n.GroupID}') cannot be preserved in standalone SVG export.`, PageID: pageId, ElementID: n.ID });
        }
        if (n.Ports.length > 0) {
            losses.push({ Code: 'SVG_PORT_ATTACHMENT_LOST', Message: `Ports on node '${n.ID}' cannot be represented in standalone SVG export.`, PageID: pageId, ElementID: n.ID });
        }
        CollectUnemittedNodeFieldLosses(n, pageId, 'SVG', losses, { IncludeTargetPage: true, ExcludeSubtitle: true });
    }
    for (const e of visibleEdges) {
        if (!visibleNodeIds.Has(e.SourceNodeID) || !visibleNodeIds.Has(e.TargetNodeID)) {
            losses.push({ Code: 'SVG_CONNECTOR_ATTACHMENT_LOST', Message: `Connector '${e.ID}' references a node on a hidden layer and is omitted from standalone SVG export.`, PageID: pageId, ElementID: e.ID });
            continue;
        }
        CollectUnemittedEdgeFieldLosses(e, pageId, 'SVG', losses);
        const effectiveRouting = e.Routing ?? doc.DefaultRouting ?? 'orthogonal';
        if (effectiveRouting === 'curved' && e.Waypoints && e.Waypoints.length > 0) {
            losses.push({ Code: 'SVG_EDGE_WAYPOINTS_LOST', Message: `Waypoints on curved edge '${e.ID}' are not rendered by curved SVG routing and will be lost on re-import.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.SourcePortID || e.TargetPortID || (e.SourceSide && e.SourceSide !== 'auto') || (e.TargetSide && e.TargetSide !== 'auto')) {
            losses.push({ Code: 'SVG_PORT_ATTACHMENT_LOST', Message: `Port or side attachment on edge '${e.ID}' cannot be preserved in standalone SVG export.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.SourceCardinality && e.StartMarker && e.StartMarker !== 'none' && e.StartMarker !== 'arrow' && e.StartMarker !== e.SourceCardinality) {
            losses.push({ Code: 'SVG_EDGE_MARKER_LOST', Message: `Source cardinality '${e.SourceCardinality}' on edge '${e.ID}' conflicts with StartMarker '${e.StartMarker}' in standalone SVG export.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.TargetCardinality && e.EndMarker && e.EndMarker !== 'none' && e.EndMarker !== 'arrow' && e.EndMarker !== e.TargetCardinality) {
            losses.push({ Code: 'SVG_EDGE_MARKER_LOST', Message: `Target cardinality '${e.TargetCardinality}' on edge '${e.ID}' conflicts with EndMarker '${e.EndMarker}' in standalone SVG export.`, PageID: pageId, ElementID: e.ID });
        }
    }
    for (const a of visibleAnnotations) {
        if (a.Card) {
            losses.push({ Code: 'SVG_CARD_FLATTENED', Message: `Data card on annotation '${a.ID}' was exported as static vector artwork.`, PageID: pageId, ElementID: a.ID });
        }
        if (a.Anchor) {
            losses.push({ Code: 'SVG_ANNOTATION_ANCHOR_LOST', Message: `Annotation anchor on '${a.ID}' cannot be preserved in standalone SVG export.`, PageID: pageId, ElementID: a.ID });
        }
        CollectUnemittedAnnotationFieldLosses(a, pageId, 'SVG', losses);
    }
    return { Losses: losses };
}
