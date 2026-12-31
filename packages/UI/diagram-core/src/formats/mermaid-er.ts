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
const ER_WORD_CARD_TOKENS: Readonly<Record<string, DiagramCardinality>> = Object.freeze({
    'zero or one': 'zero-or-one', 'one or zero': 'zero-or-one', '0 or 1': 'zero-or-one',
    '1 or 0': 'zero-or-one', optional: 'zero-or-one', '0..1': 'zero-or-one',
    'only one': 'one', one: 'one', '1': 'one',
    'zero or more': 'zero-or-many', 'zero or many': 'zero-or-many', 'many(0)': 'zero-or-many',
    '0+': 'zero-or-many', many: 'zero-or-many',
    'one or more': 'one-or-many', 'one or many': 'one-or-many', 'many(1)': 'one-or-many', '1+': 'one-or-many',
});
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

function readErEntityToken(raw: string, start: number): { Name: string; NextIndex: number } | null {
    let pos = start;
    while (pos < raw.length && (raw[pos] === ' ' || raw[pos] === '\t')) pos++;
    if (pos >= raw.length) return null;
    if (raw[pos] === '"') {
        const close = raw.indexOf('"', pos + 1);
        if (close <= pos + 1) return null;
        const name = UnescapeMermaidLabel(raw.slice(pos + 1, close));
        return name ? { Name: name, NextIndex: close + 1 } : null;
    }
    let end = pos;
    while (end < raw.length && !/[\s[\]"{}:]/.test(raw[end]!)) end++;
    if (end === pos) return null;
    return { Name: raw.slice(pos, end), NextIndex: end };
}

function parseErEntityHeader(raw: string): { ID: string; Label?: string } | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const tok = readErEntityToken(trimmed, 0);
    if (!tok) return null;
    let pos = tok.NextIndex;
    while (pos < trimmed.length && (trimmed[pos] === ' ' || trimmed[pos] === '\t')) pos++;
    if (pos === trimmed.length) return { ID: tok.Name };
    if (trimmed[pos] === '[' && trimmed.endsWith(']')) {
        let lbl = trimmed.slice(pos + 1, -1).trim();
        if (lbl.startsWith('"') && lbl.endsWith('"') && lbl.length >= 2) lbl = lbl.slice(1, -1);
        return { ID: tok.Name, Label: UnescapeMermaidLabel(lbl) };
    }
    return null;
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

function findUnquotedErColon(text: string): number {
    let inQ = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === '"') { inQ = !inQ; continue; }
        if (!inQ && ch === ':') return i;
    }
    return -1;
}

function parseExactErEntityName(raw: string): string | null {
    const trimmed = raw.trim();
    const tok = readErEntityToken(trimmed, 0);
    return tok && tok.NextIndex === trimmed.length ? tok.Name : null;
}

function readTrailingErEntityToken(raw: string): { Name: string; StartIndex: number } | null {
    let end = raw.length;
    while (end > 0 && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end--;
    if (end === 0) return null;
    if (raw[end - 1] === '"') {
        const open = raw.lastIndexOf('"', end - 2);
        if (open < 0 || open + 1 >= end - 1) return null;
        const name = UnescapeMermaidLabel(raw.slice(open + 1, end - 1));
        return name ? { Name: name, StartIndex: open } : null;
    }
    let start = end;
    while (start > 0 && !/[\s[\]"{}:]/.test(raw[start - 1]!)) start--;
    return start < end ? { Name: raw.slice(start, end), StartIndex: start } : null;
}

function parseErRelationshipLine(text: string): { Left: string; Right: string; SourceCard: DiagramCardinality; TargetCard: DiagramCardinality; NonIdentifying: boolean; Label?: string } | null {
    const colon = findUnquotedErColon(text);
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    let label = colon >= 0 ? text.slice(colon + 1).trim() : '';
    if (label.startsWith('"') && label.endsWith('"') && label.length >= 2) label = label.slice(1, -1);
    const parsedLabel = UnescapeMermaidLabel(label) || undefined;

    // 1. Scan for symbolic 6-char ER operators (`||--o{`, `}o..||`, etc.) with or without surrounding spaces.
    let inQ = false;
    for (let mid = 0; mid <= head.length - 4; mid++) {
        const ch = head[mid]!;
        if (ch === '"') { inQ = !inQ; continue; }
        if (inQ || mid < 2) continue;
        const isSolid = ch === '-' && head[mid + 1] === '-';
        const isDashed = ch === '.' && head[mid + 1] === '.';
        if (!isSolid && !isDashed) continue;
        const srcCard = CARD_TOKENS[head.slice(mid - 2, mid)];
        const tgtCard = CARD_TOKENS[head.slice(mid + 2, mid + 4)];
        if (!srcCard || !tgtCard) continue;
        const leftName = parseExactErEntityName(head.slice(0, mid - 2));
        const rightName = parseExactErEntityName(head.slice(mid + 4));
        if (leftName && rightName) {
            return { Left: leftName, Right: rightName, SourceCard: srcCard, TargetCard: tgtCard, NonIdentifying: isDashed, Label: parsedLabel };
        }
    }

    // 2. Scan for Mermaid 11 word-based ER operators (`one to many`, `only one optionally to zero or more`, etc.).
    const leftTok = readErEntityToken(head, 0);
    const rightTok = readTrailingErEntityToken(head);
    if (!leftTok || !rightTok || leftTok.NextIndex >= rightTok.StartIndex) return null;
    if (!/\s/.test(head[leftTok.NextIndex] ?? '') || !/\s/.test(head[rightTok.StartIndex - 1] ?? '')) return null;
    const midPhrase = head.slice(leftTok.NextIndex, rightTok.StartIndex).trim().toLowerCase().replace(/\s+/g, ' ');
    let connIdx = midPhrase.indexOf(' optionally to ');
    let connLen = ' optionally to '.length;
    let nonIdentifying = true;
    if (connIdx < 0) {
        connIdx = midPhrase.indexOf(' to ');
        connLen = ' to '.length;
        nonIdentifying = false;
    }
    if (connIdx <= 0) return null;
    const leftCard = ER_WORD_CARD_TOKENS[midPhrase.slice(0, connIdx).trim()];
    const rightCard = ER_WORD_CARD_TOKENS[midPhrase.slice(connIdx + connLen).trim()];
    if (!leftCard || !rightCard) return null;
    return { Left: leftTok.Name, Right: rightTok.Name, SourceCard: leftCard, TargetCard: rightCard, NonIdentifying: nonIdentifying, Label: parsedLabel };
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
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: scope.Warnings, Losses: losses,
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
