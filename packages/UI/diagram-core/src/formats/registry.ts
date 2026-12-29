/**
 * Unified diagram formats registry, format detection, and Node vs browser capability matrix
 * for `@memberjunction/diagram-core/formats` (§3.1–3.3, PR1-S16).
 */
import { ExportDiagramToJson, ExportDiagramToSvg, ImportDiagramFromJson } from '../export.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import type { DiagramDocument } from '../types.js';
import { ToDiagramArchiveLimits, type DiagramArchivePort } from './archive-port.js';
import {
    AssertFormatNotAborted, DecodeDiagramUtf8, DetectUnsupportedBinaryFormat, EncodeDiagramUtf8, FailFormat,
    IsZipSignature, ResolveConcreteExportTheme, SanitizeExportFileStem, type DiagramExportOptions,
    type DiagramExportResult, type DiagramFormatCapability, type DiagramFormatId, type DiagramImportOptions,
    type DiagramImportResult, type DiagramMermaidDialect,
} from './contract.js';
import { ExportDrawioDiagram, ImportDrawioDiagram } from './drawio.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits } from './limits.js';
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

export function DetectDiagramFormat(input: string | Uint8Array, fileName?: string, archive?: DiagramArchivePort): DiagramFormatId | null {
    const ext = fileName && fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).trim().toLowerCase() : '';
    if (ext === 'png' || ext === 'pdf') FailFormat('UNSUPPORTED_IMPORT_FORMAT', `Importing '.${ext}' files is not supported.`, undefined, fileName ? { File: fileName } : undefined);
    if (input instanceof Uint8Array) {
        const unsupported = DetectUnsupportedBinaryFormat(input);
        if (unsupported) FailFormat('UNSUPPORTED_IMPORT_FORMAT', `Importing '${unsupported.toUpperCase()}' binary files is not supported.`, undefined, fileName ? { File: fileName } : undefined);
        if (IsZipSignature(input)) {
            if (archive) {
                try {
                    const entries = archive.ReadZip(input, ToDiagramArchiveLimits(DEFAULT_DIAGRAM_FORMAT_LIMITS, false));
                    if (entries.has('document.json')) return 'lucid';
                    if (entries.has('visio/document.xml') || entries.has('[Content_Types].xml')) return 'vsdx';
                } catch { /* fall through to extension */ }
            }
            return ext === 'lucid' ? 'lucid' : 'vsdx';
        }
    }
    const preview = (typeof input === 'string' ? input.slice(0, 4096) : DecodeDiagramUtf8(input.subarray(0, Math.min(input.byteLength, 4096)))).trimStart();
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
    if (dialect === 'flowchart') return ParseMermaidFlowchartLines(Lines, Limits, options.FileName);
    if (dialect === 'state') return ParseMermaidStateLines(Lines, Limits, options.FileName);
    if (dialect === 'sequence') return ParseMermaidSequenceLines(Lines, Limits, options.FileName);
    if (dialect === 'class') return ParseMermaidClassLines(Lines, Limits, options.FileName);
    if (dialect === 'er') return ParseMermaidErLines(Lines, Limits, options.FileName);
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
    const format = options.Format ?? DetectDiagramFormat(input, options.FileName, options.Archive);
    if (!format) FailFormat('UNKNOWN_DIAGRAM_FORMAT', 'Unable to detect a supported diagram format from input.', undefined, options.FileName ? { File: options.FileName } : undefined);
    if (format === 'vsdx') return ImportVsdxDiagram(typeof input === 'string' ? EncodeDiagramUtf8(input) : input, options);
    if (format === 'drawio') return ImportDrawioDiagram(input, options);
    if (format === 'lucid') return ImportLucidDiagram(input, options);
    if (format === 'mermaid') return ImportMermaidDiagram(input, options);
    if (format === 'svg') return ImportSvgDiagram(input, options);
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const rawText = typeof input === 'string' ? input : DecodeDiagramUtf8(input, limits.ZipMaxSingleEntryBytes, options.FileName);
    return { Document: ImportDiagramFromJson(rawText, limits.JsonMaxTokens), Format: 'json', Warnings: [], Losses: [] };
}

export function ExportDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    if (options.Format === 'vsdx') return ExportVsdxDiagram(doc, options);
    if (options.Format === 'drawio') return ExportDrawioDiagram(doc, options);
    if (options.Format === 'lucid') return ExportLucidDiagram(doc, options);
    if (options.Format === 'mermaid') return ExportMermaidDiagram(doc, options);
    if (options.Format === 'svg') {
        const normalized = NormalizeDiagramDocument(doc, { wire: true });
        const svg = ExportDiagramToSvg(normalized, { PageID: options.PageID, UseSemanticTokens: false, Theme: ResolveConcreteExportTheme(normalized.Theme?.Tokens, options.Theme) });
        if (/\bvar\s*\(|\bcurrentcolor\b/i.test(svg)) FailFormat('UNRESOLVED_SVG_STYLE', 'Standalone SVG export contains unresolved CSS variables or currentColor.', 'svg');
        return { Format: 'svg', MimeType: DIAGRAM_FORMAT_CAPABILITIES.svg.MimeType, FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'diagram')}.svg`, Bytes: EncodeDiagramUtf8(svg), Warnings: [], Losses: [] };
    }
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const json = ExportDiagramToJson(doc, options.PrettyJson ?? true, undefined, limits.JsonMaxTokens);
    return { Format: 'json', MimeType: DIAGRAM_FORMAT_CAPABILITIES.json.MimeType, FileName: `${SanitizeExportFileStem(options.FileName ?? doc.Title, 'diagram')}.json`, Bytes: EncodeDiagramUtf8(json), Warnings: [], Losses: [] };
}
