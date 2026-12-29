/**
 * ReDoS-safe Mermaid `erDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramDocument, type DiagramEdge, type DiagramLayoutDirection, type DiagramNode } from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements, EncodeDiagramUtf8,
    EnforceStrictExport, FailFormat, FormatIdAllocator, NormalizeImportedDocument, ResolveExportFileStem,
    SanitizeExportFileStem, TrimEdgeChar, type DiagramAbortSignalLike, type DiagramExportOptions,
    type DiagramExportResult, type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    ApplyBoundedMermaidLayout, AssertGeneratedMermaidSafe, CollectMermaidExportScope, EscapeMermaidLabel,
    MermaidSymbolTable, ResolveMermaidDirectionToken, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine,
} from './mermaid-lexer.js';

interface ErAttribute { Name: string; Type: string; PK?: boolean; FK?: boolean; }
const ER_TABLE_WIDTH = 220; // Default ER entity box width (px)
const ER_TABLE_BASE_HEIGHT = 72; // Minimum ER entity box height (px)
const ER_ROW_HEIGHT = 20; // Vertical allowance (px) per ER entity attribute

const CARD_TOKENS: Record<string, DiagramCardinality> = {
    '|o': 'zero-or-one', 'o|': 'zero-or-one', '||': 'one',
    '}o': 'zero-or-many', 'o{': 'zero-or-many', '}|': 'one-or-many', '|{': 'one-or-many',
};
const LEFT_CARD_OUT: Record<DiagramCardinality, string> = { 'zero-or-one': '|o', one: '||', 'zero-or-many': '}o', 'one-or-many': '}|' };
const RIGHT_CARD_OUT: Record<DiagramCardinality, string> = { 'zero-or-one': 'o|', one: '||', 'zero-or-many': 'o{', 'one-or-many': '|{' };

export function ImportMermaidErDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidErLines(Lines, Limits, options.FileName, options.Signal);
}

export function ParseMermaidErLines(
    lines: readonly MermaidSourceLine[],
    limits: Readonly<DiagramFormatLimits>,
    fileName?: string,
    signal?: DiagramAbortSignalLike,
): DiagramImportResult {
    AssertFormatNotAborted(signal, 'mermaid');
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'erDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'erDiagram' header.", 'mermaid', { File: fileName });
    }
    const nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [], edges: DiagramEdge[] = [];
    const entities: Record<string, ErAttribute[]> = {};
    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const counter = { Count: 0 };
    let direction: DiagramLayoutDirection = 'horizontal';
    let currentEntityId: string | null = null;

    const ensureEntity = (rawName: string, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        AssertSafeFormatIdentifier(rawName, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column }, 'MERMAID_FORBIDDEN_IDENTIFIER');
        const canonical = CanonicalDiagramKey(rawName);
        const existing = nodeById.Get(canonical);
        if (existing) {
            if (label !== undefined) existing.Label = label;
            return existing;
        }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: canonical, PageID: '', LayerID: '', Kind: 'table', Label: label ?? rawName,
            Position: { X: 0, Y: 0 }, Size: { Width: ER_TABLE_WIDTH, Height: ER_TABLE_BASE_HEIGHT }, Ports: [],
        };
        nodeById.Set(canonical, node);
        nodes.push(node);
        entities[canonical] = [];
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const line = lines[i]!, text = line.Text;
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (currentEntityId) {
            if (text === '}') { currentEntityId = null; continue; }
            entities[currentEntityId]!.push(parseErAttributeLine(text, loc, currentEntityId, losses));
            continue;
        }
        if (text.toLowerCase().startsWith('direction ') || text.toLowerCase().startsWith('direction\t')) {
            direction = ResolveMermaidDirectionToken(text.slice('direction'.length), 'ER diagram', loc, losses, 'horizontal');
            continue;
        }
        if (text.endsWith('{')) {
            const parsed = parseErEntityHeader(text.slice(0, -1).trim());
            if (!parsed) FailFormat('MERMAID_ER_INVALID_ENTITY', `Invalid entity block declaration '${text}'.`, 'mermaid', loc);
            currentEntityId = ensureEntity(parsed.ID, parsed.Label, line).ID;
            continue;
        }
        const rel = parseErRelationshipLine(text);
        if (rel) {
            const src = ensureEntity(rel.Left, undefined, line), tgt = ensureEntity(rel.Right, undefined, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            edges.push({
                ID: '', PageID: '', LayerID: '', SourceNodeID: src.ID, TargetNodeID: tgt.ID,
                ...(rel.Label ? { Label: rel.Label } : {}), LineStyle: rel.NonIdentifying ? 'dashed' : 'solid',
                StartMarker: rel.SourceCard, EndMarker: rel.TargetCard, SourceCardinality: rel.SourceCard, TargetCardinality: rel.TargetCard,
            });
            continue;
        }
        const standalone = parseErEntityHeader(text);
        if (standalone) { ensureEntity(standalone.ID, standalone.Label, line); continue; }
        FailFormat('MERMAID_ER_SYNTAX_ERROR', `Unrecognized erDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (currentEntityId) FailFormat('MERMAID_UNCLOSED_ENTITY', `Unclosed ER entity block '${currentEntityId}'.`, 'mermaid', { File: fileName });

    const idAlloc = new FormatIdAllocator();
    for (const n of nodes) idAlloc.Reserve(n.ID);
    const pageId = idAlloc.Allocate('page-1', 'page');
    const layerId = idAlloc.Allocate('layer-1', 'layer');
    for (const n of nodes) {
        n.PageID = pageId;
        n.LayerID = layerId;
        n.Size.Height = ER_TABLE_BASE_HEIGHT + (entities[n.ID]?.length ?? 0) * ER_ROW_HEIGHT;
    }
    for (const loss of losses) loss.PageID = pageId;
    for (let idx = 0; idx < edges.length; idx++) {
        const edge = edges[idx]!;
        edge.ID = idAlloc.Allocate(`er-rel-${idx + 1}`, 'er-rel');
        edge.PageID = pageId;
        edge.LayerID = layerId;
    }
    ApplyBoundedMermaidLayout(nodes, edges, direction, limits, warnings, signal);

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-er-${SanitizeExportFileStem(fileName, 'er')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid ER Diagram'), Direction: direction, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], SemanticModel: { Kind: 'er', Entities: entities },
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: warnings, Losses: losses };
}

function parseErEntityHeader(raw: string): { ID: string; Label?: string } | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const bIdx = trimmed.indexOf('[');
    if (bIdx > 0 && trimmed.endsWith(']')) {
        const id = trimmed.slice(0, bIdx).trim();
        if (!id || /\s/.test(id)) return null;
        let lbl = trimmed.slice(bIdx + 1, -1).trim();
        if (lbl.startsWith('"') && lbl.endsWith('"') && lbl.length >= 2) lbl = lbl.slice(1, -1);
        return { ID: id, Label: UnescapeMermaidLabel(lbl) };
    }
    return /\s/.test(trimmed) ? null : { ID: trimmed };
}

function parseErAttributeLine(
    text: string,
    loc: { File?: string; Line: number; Column: number },
    entityId: string,
    losses: DiagramFormatDiagnostic[],
): ErAttribute {
    const q = text.indexOf('"');
    let hasComment = false;
    if (q >= 0) {
        const closeQ = text.lastIndexOf('"');
        if (closeQ <= q) {
            FailFormat('MERMAID_UNTERMINATED_STRING', 'Unterminated quoted ER attribute comment.', 'mermaid', loc);
        }
        hasComment = true;
    }
    const parts = (q >= 0 ? text.slice(0, q) : text).trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) FailFormat('MERMAID_ER_INVALID_ATTRIBUTE', `ER attribute requires '<type> <name>', got '${text}'.`, 'mermaid', loc);
    const attrType = parts[0]!;
    const attrName = parts[1]!;
    const keys = parts.slice(2).join(',').split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
    for (const k of keys) {
        if (k !== 'PK' && k !== 'FK') {
            losses.push({
                Code: 'MERMAID_ER_ATTRIBUTE_KEY_OMITTED',
                Message: `ER attribute key '${k}' on '${entityId}.${attrName}' cannot be stored in the ER semantic model and was omitted.`,
                ElementID: entityId,
                Location: loc,
            });
        }
    }
    if (hasComment) {
        losses.push({
            Code: 'MERMAID_ER_ATTRIBUTE_COMMENT_OMITTED',
            Message: `ER attribute comment on '${entityId}.${attrName}' cannot be stored in the ER semantic model and was omitted.`,
            ElementID: entityId,
            Location: loc,
        });
    }
    return { Name: attrName, Type: attrType, ...(keys.includes('PK') ? { PK: true } : {}), ...(keys.includes('FK') ? { FK: true } : {}) };
}

function parseErRelationshipLine(text: string): { Left: string; Right: string; SourceCard: DiagramCardinality; TargetCard: DiagramCardinality; NonIdentifying: boolean; Label?: string } | null {
    const colon = text.indexOf(':');
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    let label = colon >= 0 ? text.slice(colon + 1).trim() : '';
    if (label.startsWith('"') && label.endsWith('"') && label.length >= 2) label = label.slice(1, -1);
    const parts = head.split(/\s+/);
    if (parts.length !== 3 || parts[1]!.length !== 6) return null;
    const [left, conn, right] = parts as [string, string, string];
    if (/[\[\]"{}]/.test(left) || /[\[\]"{}]/.test(right)) return null;
    const lineTok = conn.slice(2, 4);
    const srcCard = CARD_TOKENS[conn.slice(0, 2)], tgtCard = CARD_TOKENS[conn.slice(4, 6)];
    if ((lineTok !== '--' && lineTok !== '..') || !srcCard || !tgtCard) return null;
    return { Left: left, Right: right, SourceCard: srcCard, TargetCard: tgtCard, NonIdentifying: lineTok === '..', Label: UnescapeMermaidLabel(label) || undefined };
}

export function ExportMermaidErDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const scope = CollectMermaidExportScope(normalized, options, 'er', false, false);
    const { Nodes: pageNodes, Edges: pageEdges, Losses: losses } = scope;
    const sem = normalized.SemanticModel?.Kind === 'er' ? normalized.SemanticModel : undefined;
    const symbols = new MermaidSymbolTable();
    pageNodes.forEach((n, i) => symbols.Allocate(n.ID, 'E', i));

    const lines: string[] = ['erDiagram'];
    if (normalized.Direction === 'vertical') lines.push('    direction TB');
    for (const n of pageNodes) {
        const sid = symbols.Lookup(n.ID)!;
        const hasLabel = n.Label.trim().length > 0;
        if (!hasLabel) {
            losses.push({
                Code: 'MERMAID_EMPTY_LABEL_LOST',
                Message: `Blank label on ER entity '${n.ID}' cannot be represented in Mermaid erDiagram and falls back to '${sid}'.`,
                PageID: scope.PageID,
                ElementID: n.ID,
            });
        }
        const alias = hasLabel && n.Label !== sid ? `["${EscapeMermaidLabel(n.Label)}"]` : '';
        const attrs = sem?.Entities[CanonicalDiagramKey(n.ID)] ?? [];
        if (attrs.length === 0) {
            lines.push(`    ${sid}${alias}`);
            continue;
        }
        lines.push(`    ${sid}${alias} {`);
        for (const a of attrs) {
            const normType = normalizeErTypeToken(a.Type);
            const normName = normalizeErNameToken(a.Name);
            if (normType.Changed || normName.Changed) {
                losses.push({
                    Code: 'MERMAID_ER_ATTRIBUTE_NORMALIZED',
                    Message: `ER attribute '${a.Type} ${a.Name}' on '${n.ID}' was normalized to '${normType.Value} ${normName.Value}' for valid Mermaid ER syntax.`,
                    PageID: scope.PageID,
                    ElementID: n.ID,
                });
            }
            const keys = [a.PK ? 'PK' : '', a.FK ? 'FK' : ''].filter(Boolean);
            lines.push(`        ${normType.Value} ${normName.Value}${keys.length ? ` ${keys.join(',')}` : ''}`);
        }
        lines.push('    }');
    }
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        if (!e.SourceCardinality) {
            losses.push({ Code: 'MERMAID_ER_CARDINALITY_INVENTED', Message: `Edge '${e.ID}' lacked SourceCardinality and defaulted to 'one' in Mermaid erDiagram export.`, PageID: scope.PageID, ElementID: e.ID });
        }
        if (!e.TargetCardinality) {
            losses.push({ Code: 'MERMAID_ER_CARDINALITY_INVENTED', Message: `Edge '${e.ID}' lacked TargetCardinality and defaulted to 'zero-or-many' in Mermaid erDiagram export.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const effectiveSrc = e.SourceCardinality ?? 'one';
        const effectiveTgt = e.TargetCardinality ?? 'zero-or-many';
        if (
            e.LineStyle === 'dotted' ||
            (e.StartMarker && e.StartMarker !== effectiveSrc) ||
            (e.EndMarker && e.EndMarker !== effectiveTgt)
        ) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Edge '${e.ID}' markers or line style were flattened in Mermaid erDiagram export.`, PageID: scope.PageID, ElementID: e.ID });
        }
        if (!e.Label?.trim()) {
            losses.push({ Code: 'MERMAID_ER_LABEL_INVENTED', Message: `Unlabeled edge '${e.ID}' received placeholder label 'relates' in Mermaid erDiagram export.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const left = LEFT_CARD_OUT[effectiveSrc], right = RIGHT_CARD_OUT[effectiveTgt];
        const mid = e.LineStyle === 'dashed' || e.LineStyle === 'dotted' ? '..' : '--';
        lines.push(`    ${src} ${left}${mid}${right} ${tgt} : "${e.Label?.trim() ? EscapeMermaidLabel(e.Label.trim()) : 'relates'}"`);
    }
    const fileName = `${ResolveExportFileStem(options.FileName, normalized.Title, 'er')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}

function normalizeErTypeToken(raw: string): { Value: string; Changed: boolean } {
    if (/^[a-zA-Z_][a-zA-Z0-9_~[\]().-]*$/.test(raw)) return { Value: raw, Changed: false };
    const cleaned = TrimEdgeChar(raw.trim().replace(/[^a-zA-Z0-9_~[\]().-]+/g, '_'), 95);
    const withAlphaStart = cleaned ? (/^[a-zA-Z_]/.test(cleaned) ? cleaned : `t_${cleaned}`) : 'string';
    return { Value: withAlphaStart, Changed: withAlphaStart !== raw };
}

function normalizeErNameToken(raw: string): { Value: string; Changed: boolean } {
    if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(raw)) return { Value: raw, Changed: false };
    let cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_');
    let end = cleaned.length;
    while (end > 0 && cleaned.charCodeAt(end - 1) === 95) end--;
    cleaned = end === cleaned.length ? cleaned : cleaned.slice(0, end);
    const withAlphaStart = cleaned ? (/^[a-zA-Z_]/.test(cleaned) ? cleaned : `f_${cleaned}`) : 'field';
    return { Value: withAlphaStart, Changed: withAlphaStart !== raw };
}
