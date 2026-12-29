/**
 * ReDoS-safe Mermaid `flowchart` / `graph` reader and writer (§3.2, PR1-S14).
 */
import { DiagramIdMap, DiagramIdsEqual } from '../ids.js';
import { AutoSizeDiagramGroups, ComputeHierarchicalLayout } from '../layout.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramEdgeLineStyle,
    type DiagramGroup, type DiagramLayoutDirection, type DiagramMarkerKind, type DiagramNode, type DiagramShapeKind,
} from '../types.js';
import {
    BumpImportedElements, EncodeDiagramUtf8, FailFormat, SanitizeExportFileStem, SanitizeFormatId,
    type DiagramExportOptions, type DiagramExportResult, type DiagramFormatDiagnostic,
    type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    EscapeMermaidLabel, GuardMermaidProgress, MermaidSymbolTable, ScanMermaidLines,
    SplitMermaidStatements, UnescapeMermaidLabel, type MermaidSourceLine,
} from './mermaid-lexer.js';

const DEFAULT_NODE_W = 200; // Default width (px) for imported Mermaid flowchart nodes
const DEFAULT_NODE_H = 68; // Default height (px) for imported Mermaid flowchart nodes

interface ParsedEndpoint { ID: string; Label?: string; Kind?: DiagramShapeKind; }
interface ParsedConnector { LineStyle: DiagramEdgeLineStyle; StartMarker: DiagramMarkerKind; EndMarker: DiagramMarkerKind; Label?: string; NextIndex: number; }

const SHAPE_DELIMS: ReadonlyArray<{ Open: string; Close: string; Kind: DiagramShapeKind }> = [
    { Open: '([', Close: '])', Kind: 'start-end' }, { Open: '[(', Close: ')]', Kind: 'database' },
    { Open: '[[', Close: ']]', Kind: 'subprocess' }, { Open: '((', Close: '))', Kind: 'start-end' },
    { Open: '[/', Close: '/]', Kind: 'data' }, { Open: '[\\', Close: '\\]', Kind: 'manual-operation' },
    { Open: '{{', Close: '}}', Kind: 'decision' }, { Open: '[', Close: ']', Kind: 'process' },
    { Open: '{', Close: '}', Kind: 'decision' }, { Open: '(', Close: ')', Kind: 'start-end' },
    { Open: '>', Close: ']', Kind: 'note' },
];

const FLOW_CONNECTORS: ReadonlyArray<{ Token: string; LineStyle: DiagramEdgeLineStyle; Start: DiagramMarkerKind; End: DiagramMarkerKind }> = [
    { Token: '<-->', LineStyle: 'solid', Start: 'arrow', End: 'arrow' }, { Token: '<-.->', LineStyle: 'dashed', Start: 'arrow', End: 'arrow' },
    { Token: '-.->', LineStyle: 'dashed', Start: 'none', End: 'arrow' }, { Token: '-.-', LineStyle: 'dashed', Start: 'none', End: 'none' },
    { Token: '===>', LineStyle: 'solid', Start: 'none', End: 'arrow' }, { Token: '==>', LineStyle: 'solid', Start: 'none', End: 'arrow' },
    { Token: '===', LineStyle: 'solid', Start: 'none', End: 'none' }, { Token: '--->', LineStyle: 'solid', Start: 'none', End: 'arrow' },
    { Token: '-->', LineStyle: 'solid', Start: 'none', End: 'arrow' }, { Token: '--o', LineStyle: 'solid', Start: 'none', End: 'circle' },
    { Token: '--x', LineStyle: 'solid', Start: 'none', End: 'open-arrow' }, { Token: '---', LineStyle: 'solid', Start: 'none', End: 'none' },
];

export function ImportMermaidFlowchart(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidFlowchartLines(Lines, Limits, options.FileName);
}

export function ParseMermaidFlowchartLines(lines: readonly MermaidSourceLine[], limits: Readonly<DiagramFormatLimits>, fileName?: string): DiagramImportResult {
    if (lines.length === 0) FailFormat('MERMAID_EMPTY', 'Mermaid flowchart input is empty.', 'mermaid', { File: fileName });
    const headerParts = lines[0]!.Text.split(/\s+/);
    if (headerParts[0] !== 'flowchart' && headerParts[0] !== 'graph') {
        FailFormat('MERMAID_INVALID_HEADER', `Expected 'flowchart' or 'graph' header, got '${headerParts[0] ?? ''}'.`, 'mermaid', { File: fileName, Line: lines[0]!.Line, Column: lines[0]!.Column });
    }
    const rawDir = (headerParts[1] ?? 'TD').toUpperCase();
    const docDirection: DiagramLayoutDirection = rawDir === 'LR' || rawDir === 'RL' ? 'horizontal' : 'vertical';
    const pageId = 'page-1', layerId = 'layer-1';
    const nodes = new DiagramIdMap<DiagramNode>(), nodeOrder: DiagramNode[] = [], groups: DiagramGroup[] = [], edges: DiagramEdge[] = [];
    const subgraphDirections: Record<string, 'TB' | 'TD' | 'LR'> = {};
    const groupStack: string[] = [], warnings: DiagramFormatDiagnostic[] = [];
    const counter = { Count: 0 };
    let edgeSeq = 0;

    const ensureNode = (ep: ParsedEndpoint, line: MermaidSourceLine): DiagramNode => {
        const existing = nodes.Get(ep.ID);
        if (existing) {
            if (ep.Label !== undefined) existing.Label = ep.Label;
            if (ep.Kind !== undefined) existing.Kind = ep.Kind;
            if (!existing.GroupID && groupStack.length > 0) existing.GroupID = groupStack[groupStack.length - 1];
            return existing;
        }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const created: DiagramNode = {
            ID: ep.ID, PageID: pageId, LayerID: layerId, Kind: ep.Kind ?? 'process', Label: ep.Label ?? ep.ID,
            Position: { X: 0, Y: 0 }, Size: { Width: DEFAULT_NODE_W, Height: DEFAULT_NODE_H }, Ports: [],
            ...(groupStack.length > 0 ? { GroupID: groupStack[groupStack.length - 1] } : {}),
        };
        nodes.Set(created.ID, created);
        nodeOrder.push(created);
        return created;
    };

    for (let li = 1; li < lines.length; li++) {
        for (const stmt of SplitMermaidStatements(lines[li]!)) {
            const text = stmt.Text, lower = text.toLowerCase();
            const loc = { File: fileName, Line: stmt.Line, Column: stmt.Column };
            if (lower === 'end') {
                if (groupStack.length === 0) FailFormat('MERMAID_UNMATCHED_END', 'Unexpected "end" outside of any subgraph.', 'mermaid', loc);
                groupStack.pop();
                continue;
            }
            if (lower.startsWith('subgraph ') || lower.startsWith('subgraph\t')) {
                if (groupStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Subgraph nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                BumpImportedElements(counter, limits, 'mermaid', loc);
                const sub = parseSubgraphHeader(text.slice('subgraph'.length).trim(), groups.length + 1);
                const parentGroupId = groupStack[groupStack.length - 1];
                groups.push({ ID: sub.ID, PageID: pageId, LayerID: layerId, Kind: 'group', Label: sub.Label, Position: { X: 0, Y: 0 }, Size: { Width: 260, Height: 160 }, ...(parentGroupId ? { ParentGroupID: parentGroupId } : {}) });
                groupStack.push(sub.ID);
                continue;
            }
            if (lower.startsWith('direction ') || lower.startsWith('direction\t')) {
                const dirVal = text.slice('direction'.length).trim().toUpperCase();
                if (groupStack.length > 0 && (dirVal === 'TB' || dirVal === 'TD' || dirVal === 'LR')) subgraphDirections[groupStack[groupStack.length - 1]!] = dirVal;
                continue;
            }
            if (lower.startsWith('classdef ') || lower.startsWith('class ') || lower.startsWith('style ') || lower.startsWith('linkstyle ')) {
                warnings.push({ Code: 'MERMAID_STYLE_DIRECTIVE_SKIPPED', Message: `Styling statement on line ${stmt.Line} was skipped during structural import.`, Location: loc });
                continue;
            }
            parseFlowStatement(stmt, fileName, ensureNode, (srcId, tgtId, conn) => {
                BumpImportedElements(counter, limits, 'mermaid', loc);
                edges.push({ ID: `edge-${++edgeSeq}`, PageID: pageId, LayerID: layerId, SourceNodeID: srcId, TargetNodeID: tgtId, ...(conn.Label ? { Label: conn.Label } : {}), LineStyle: conn.LineStyle, StartMarker: conn.StartMarker, EndMarker: conn.EndMarker });
            });
        }
    }
    if (groupStack.length > 0) FailFormat('MERMAID_UNCLOSED_SUBGRAPH', `Unclosed subgraph '${groupStack[groupStack.length - 1]}' missing matching "end".`, 'mermaid', { File: fileName });

    const layout = ComputeHierarchicalLayout(nodeOrder, edges, { Direction: docDirection });
    for (const node of nodeOrder) { const p = layout.Positions.get(node.ID); if (p) node.Position = { X: p.X, Y: p.Y }; }
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-flow-${SanitizeExportFileStem(fileName, 'flowchart')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Flowchart'), Direction: docDirection, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodeOrder, Edges: edges, Groups: groups, SemanticModel: { Kind: 'flowchart', Directions: subgraphDirections },
    };
    if (groups.length > 0) rawDoc.Groups = AutoSizeDiagramGroups(rawDoc);
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: warnings, Losses: [] };
}

function parseSubgraphHeader(rest: string, index: number): { ID: string; Label: string } {
    const bIdx = rest.indexOf('[');
    if (bIdx > 0 && rest.endsWith(']')) {
        const id = SanitizeFormatId(rest.slice(0, bIdx).trim(), `subgraph-${index}`);
        return { ID: id, Label: UnescapeMermaidLabel(stripQuotes(rest.slice(bIdx + 1, -1).trim())) || id };
    }
    const cleaned = stripQuotes(rest);
    const id = SanitizeFormatId(cleaned, `subgraph-${index}`);
    return { ID: id, Label: UnescapeMermaidLabel(cleaned) || id };
}

function parseFlowStatement(
    stmt: MermaidSourceLine, fileName: string | undefined,
    ensureNode: (ep: ParsedEndpoint, line: MermaidSourceLine) => DiagramNode,
    addEdge: (srcId: string, tgtId: string, conn: ParsedConnector) => void,
): void {
    const text = stmt.Text;
    const first = readNodeSpec(text, 0, stmt, fileName);
    if (!first) FailFormat('MERMAID_SYNTAX_ERROR', `Unable to parse flowchart statement: '${text.slice(0, 60)}'.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column });
    let curNode = ensureNode(first.Endpoint, stmt), cursor = skipSpaces(text, first.NextIndex);
    while (cursor < text.length) {
        const prev = cursor;
        const conn = readFlowConnector(text, cursor, stmt, fileName);
        if (!conn) FailFormat('MERMAID_UNEXPECTED_TOKEN', `Unexpected token at column ${stmt.Column + cursor} in flowchart statement.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor, Offset: stmt.Offset + cursor });
        cursor = skipSpaces(text, conn.NextIndex);
        const nextSpec = readNodeSpec(text, cursor, stmt, fileName);
        if (!nextSpec) FailFormat('MERMAID_MISSING_TARGET', 'Expected target node after flowchart connector.', 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor, Offset: stmt.Offset + cursor });
        const nextNode = ensureNode(nextSpec.Endpoint, stmt);
        addEdge(curNode.ID, nextNode.ID, conn);
        curNode = nextNode;
        cursor = skipSpaces(text, nextSpec.NextIndex);
        GuardMermaidProgress(prev, cursor, { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
    }
}

function readNodeSpec(text: string, start: number, stmt: MermaidSourceLine, fileName?: string): { Endpoint: ParsedEndpoint; NextIndex: number } | null {
    const i = skipSpaces(text, start);
    let end = i;
    while (end < text.length && /[a-zA-Z0-9_-]/.test(text[end]!)) end++;
    if (end === i) return null;
    const id = text.slice(i, end), nextCh = text[end];
    if (!nextCh || ' \t-=<.'.includes(nextCh)) return { Endpoint: { ID: id }, NextIndex: end };
    for (const spec of SHAPE_DELIMS) {
        if (!text.startsWith(spec.Open, end)) continue;
        let p = end + spec.Open.length, inQ = false;
        while (p < text.length) {
            if (text[p] === '"' && text[p - 1] !== '\\') { inQ = !inQ; p++; continue; }
            if (!inQ && text.startsWith(spec.Close, p)) {
                return { Endpoint: { ID: id, Kind: spec.Kind, Label: UnescapeMermaidLabel(stripQuotes(text.slice(end + spec.Open.length, p).trim())) }, NextIndex: p + spec.Close.length };
            }
            p++;
        }
        FailFormat('MERMAID_UNCLOSED_SHAPE', `Unclosed shape delimiter '${spec.Open}' on line ${stmt.Line}.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + end });
    }
    return { Endpoint: { ID: id }, NextIndex: end };
}

function readFlowConnector(text: string, start: number, stmt: MermaidSourceLine, fileName?: string): ParsedConnector | null {
    const i = skipSpaces(text, start);
    if (i >= text.length) return null;
    if (text.startsWith('-- ', i) || text.startsWith('-. ', i)) {
        const dashed = text.startsWith('-. ', i), endTok = dashed ? ' .->' : ' -->', altTok = dashed ? ' .-' : ' ---';
        let endIdx = text.indexOf(endTok, i + 3), arrow = true, tokLen = endTok.length;
        if (endIdx < 0) { endIdx = text.indexOf(altTok, i + 3); arrow = false; tokLen = altTok.length; }
        if (endIdx > i + 3) {
            return { LineStyle: dashed ? 'dashed' : 'solid', StartMarker: 'none', EndMarker: arrow ? 'arrow' : 'none', Label: UnescapeMermaidLabel(stripQuotes(text.slice(i + 3, endIdx).trim())), NextIndex: endIdx + tokLen };
        }
    }
    for (const pat of FLOW_CONNECTORS) {
        if (!text.startsWith(pat.Token, i)) continue;
        let nextIdx = skipSpaces(text, i + pat.Token.length), label: string | undefined;
        if (text[nextIdx] === '|') {
            let close = -1, inQ = false;
            for (let p = nextIdx + 1; p < text.length; p++) {
                if (text[p] === '"' && text[p - 1] !== '\\') inQ = !inQ;
                else if (text[p] === '|' && !inQ) { close = p; break; }
            }
            if (close < 0) FailFormat('MERMAID_UNCLOSED_LABEL', 'Unclosed |label| on flowchart connector.', 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + nextIdx });
            label = UnescapeMermaidLabel(stripQuotes(text.slice(nextIdx + 1, close).trim()));
            nextIdx = close + 1;
        }
        return { LineStyle: pat.LineStyle, StartMarker: pat.Start, EndMarker: pat.End, Label: label, NextIndex: nextIdx };
    }
    return null;
}

export function ExportMermaidFlowchart(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const dir = normalized.Direction === 'vertical' ? 'TD' : 'LR';
    const subDirs = normalized.SemanticModel?.Kind === 'flowchart' ? normalized.SemanticModel.Directions : {};
    const pageId = options.PageID ?? normalized.Pages![0]!.ID;
    const visLayers = new Set((normalized.Layers ?? []).filter((l) => l.Visible && DiagramIdsEqual(l.PageID, pageId)).map((l) => l.ID));
    const pageNodes = normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, pageId) && visLayers.has(n.LayerID!));
    const pageGroups = normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, pageId) && visLayers.has(g.LayerID!));
    const pageEdges = normalized.Edges.filter((e) => DiagramIdsEqual(e.PageID, pageId) && visLayers.has(e.LayerID!));

    const symbols = new MermaidSymbolTable();
    pageNodes.forEach((n, i) => symbols.Allocate(n.ID, 'n', i));
    pageGroups.forEach((g, i) => symbols.Allocate(g.ID, 'g', i));
    const childGroups = new DiagramIdMap<DiagramGroup[]>(), memberNodes = new DiagramIdMap<DiagramNode[]>();
    const rootGroups: DiagramGroup[] = [], rootNodes: DiagramNode[] = [];
    for (const g of pageGroups) {
        if (g.ParentGroupID) { const l = childGroups.Get(g.ParentGroupID) ?? []; l.push(g); childGroups.Set(g.ParentGroupID, l); }
        else rootGroups.push(g);
    }
    for (const n of pageNodes) {
        if (n.GroupID) { const l = memberNodes.Get(n.GroupID) ?? []; l.push(n); memberNodes.Set(n.GroupID, l); }
        else rootNodes.push(n);
    }

    const lines: string[] = [`flowchart ${dir}`];
    const emitGroup = (g: DiagramGroup, indent: string): void => {
        lines.push(`${indent}subgraph ${symbols.Lookup(g.ID)!}["${EscapeMermaidLabel(g.Label)}"]`);
        if (subDirs[g.ID]) lines.push(`${indent}    direction ${subDirs[g.ID]}`);
        for (const sub of childGroups.Get(g.ID) ?? []) emitGroup(sub, `${indent}    `);
        for (const n of memberNodes.Get(g.ID) ?? []) lines.push(`${indent}    ${formatFlowNode(symbols.Lookup(n.ID)!, n)}`);
        lines.push(`${indent}end`);
    };
    for (const g of rootGroups) emitGroup(g, '    ');
    for (const n of rootNodes) lines.push(`    ${formatFlowNode(symbols.Lookup(n.ID)!, n)}`);
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        const conn = formatFlowConnector(e);
        lines.push(e.Label?.trim() ? `    ${src} ${conn}|"${EscapeMermaidLabel(e.Label.trim())}"| ${tgt}` : `    ${src} ${conn} ${tgt}`);
    }
    return {
        Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'diagram')}.mmd`,
        Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: [],
    };
}

function formatFlowNode(id: string, node: DiagramNode): string {
    const l = EscapeMermaidLabel(node.Label);
    const map: Partial<Record<DiagramShapeKind, string>> = {
        decision: `${id}{"${l}"}`, 'start-end': `${id}(["${l}"])`, database: `${id}[("${l}")]`,
        subprocess: `${id}[["${l}"]]`, data: `${id}[/"${l}"/]`, 'manual-operation': `${id}[\\"${l}"\\]`, note: `${id}>"${l}"]`,
    };
    return map[node.Kind] ?? `${id}["${l}"]`;
}

function formatFlowConnector(edge: DiagramEdge): string {
    const dashed = edge.LineStyle === 'dashed' || edge.LineStyle === 'dotted';
    if (edge.StartMarker === 'arrow' && (edge.EndMarker ?? 'arrow') === 'arrow') return dashed ? '<-.->' : '<-->';
    if (edge.EndMarker === 'none') return dashed ? '-.-' : '---';
    return edge.EndMarker === 'circle' ? '--o' : dashed ? '-.->' : '-->';
}

function skipSpaces(text: string, i: number): number { while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++; return i; }
function stripQuotes(raw: string): string { return raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw; }
