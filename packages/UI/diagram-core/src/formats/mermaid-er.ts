/**
 * ReDoS-safe Mermaid `erDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { ComputeHierarchicalLayout } from '../layout.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramDocument, type DiagramEdge, type DiagramNode } from '../types.js';
import {
    BumpImportedElements, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, FormatIdAllocator,
    SanitizeExportFileStem, type DiagramExportOptions, type DiagramExportResult,
    type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import { CollectMermaidExportScope, EscapeMermaidLabel, MermaidSymbolTable, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine } from './mermaid-lexer.js';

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
    return ParseMermaidErLines(Lines, Limits, options.FileName);
}

export function ParseMermaidErLines(lines: readonly MermaidSourceLine[], limits: Readonly<DiagramFormatLimits>, fileName?: string): DiagramImportResult {
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'erDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'erDiagram' header.", 'mermaid', { File: fileName });
    }
    const nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [], edges: DiagramEdge[] = [];
    const entities: Record<string, ErAttribute[]> = {};
    const counter = { Count: 0 };
    let currentEntityId: string | null = null;

    const ensureEntity = (rawName: string, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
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
        const line = lines[i]!, text = line.Text;
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (currentEntityId) {
            if (text === '}') { currentEntityId = null; continue; }
            entities[currentEntityId]!.push(parseErAttributeLine(text, loc));
            continue;
        }
        if (text.toLowerCase().startsWith('direction ')) continue;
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
    for (let idx = 0; idx < edges.length; idx++) {
        const edge = edges[idx]!;
        edge.ID = idAlloc.Allocate(`er-rel-${idx + 1}`, 'er-rel');
        edge.PageID = pageId;
        edge.LayerID = layerId;
    }
    const layout = ComputeHierarchicalLayout(nodes, edges, { Direction: 'horizontal' });
    for (const n of nodes) { const p = layout.Positions.get(n.ID); if (p) n.Position = { X: p.X, Y: p.Y }; }

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-er-${SanitizeExportFileStem(fileName, 'er')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid ER Diagram'), Direction: 'horizontal', DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], SemanticModel: { Kind: 'er', Entities: entities },
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: [], Losses: [] };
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

function parseErAttributeLine(text: string, loc: { File?: string; Line: number; Column: number }): ErAttribute {
    const q = text.indexOf('"');
    const parts = (q >= 0 ? text.slice(0, q) : text).trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) FailFormat('MERMAID_ER_INVALID_ATTRIBUTE', `ER attribute requires '<type> <name>', got '${text}'.`, 'mermaid', loc);
    const keys = parts.slice(2).join(',').split(',').map((t) => t.trim().toUpperCase());
    return { Name: parts[1]!, Type: parts[0]!, ...(keys.includes('PK') ? { PK: true } : {}), ...(keys.includes('FK') ? { FK: true } : {}) };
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
    for (const n of pageNodes) {
        const sid = symbols.Lookup(n.ID)!;
        const alias = n.Label && n.Label !== sid ? `["${EscapeMermaidLabel(n.Label)}"]` : '';
        const attrs = sem?.Entities[CanonicalDiagramKey(n.ID)] ?? [];
        if (attrs.length === 0) {
            lines.push(`    ${sid}${alias}`);
            continue;
        }
        lines.push(`    ${sid}${alias} {`);
        for (const a of attrs) {
            const keys = [a.PK ? 'PK' : '', a.FK ? 'FK' : ''].filter(Boolean);
            lines.push(`        ${a.Type} ${a.Name}${keys.length ? ` ${keys.join(',')}` : ''}`);
        }
        lines.push('    }');
    }
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        if (!e.SourceCardinality && !e.TargetCardinality && (
            (e.StartMarker && e.StartMarker !== 'none' && e.StartMarker !== 'one') ||
            (e.EndMarker && e.EndMarker !== 'arrow' && e.EndMarker !== 'zero-or-many')
        )) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Edge '${e.ID}' non-ER markers were flattened to default ER cardinalities.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const left = LEFT_CARD_OUT[e.SourceCardinality ?? 'one'], right = RIGHT_CARD_OUT[e.TargetCardinality ?? 'zero-or-many'];
        const mid = e.LineStyle === 'dashed' || e.LineStyle === 'dotted' ? '..' : '--';
        lines.push(`    ${src} ${left}${mid}${right} ${tgt} : "${e.Label?.trim() ? EscapeMermaidLabel(e.Label.trim()) : 'relates'}"`);
    }
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'er')}.mmd`,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}
