/**
 * ReDoS-safe Mermaid `flowchart` / `graph` reader and writer (§3.2, PR1-S14).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { AutoSizeDiagramGroups } from '../layout.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramEdgeLineStyle,
    type DiagramGroup, type DiagramLayoutDirection, type DiagramMarkerKind, type DiagramNode, type DiagramShapeKind,
} from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements, EncodeDiagramUtf8,
    EnforceStrictExport, FailFormat, FormatIdAllocator, NormalizeImportedDocument, SanitizeExportFileStem,
    SanitizeFormatId, type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramFormatLocation, type DiagramImportOptions,
    type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    ApplyBoundedMermaidLayout, AssertGeneratedMermaidSafe, CollectMermaidExportScope, EscapeMermaidLabel,
    GuardMermaidProgress, MERMAID_STATEMENT_BUDGET_MULTIPLIER, MermaidSymbolTable, ScanMermaidLines,
    SplitMermaidStatements, UnescapeMermaidLabel, type MermaidSourceLine,
} from './mermaid-lexer.js';

const DEFAULT_NODE_W = 200; // Default width (px) for imported Mermaid flowchart nodes
const DEFAULT_NODE_H = 68; // Default height (px) for imported Mermaid flowchart nodes
const MAX_SUBGRAPH_EDGE_LOSSES = 250; // Cap per-import distinct subgraph-edge omission diagnostics to bound diagnostic memory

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
    return ParseMermaidFlowchartLines(Lines, Limits, options.FileName, options.Signal);
}

export function ParseMermaidFlowchartLines(
    lines: readonly MermaidSourceLine[],
    limits: Readonly<DiagramFormatLimits>,
    fileName?: string,
    signal?: DiagramAbortSignalLike,
): DiagramImportResult {
    AssertFormatNotAborted(signal, 'mermaid');
    if (lines.length === 0) FailFormat('MERMAID_EMPTY', 'Mermaid flowchart input is empty.', 'mermaid', { File: fileName });
    const maxStatements = limits.MaxImportedElements * MERMAID_STATEMENT_BUDGET_MULTIPLIER;
    const firstLineStmts = SplitMermaidStatements(lines[0]!, maxStatements, fileName);
    if (firstLineStmts.length === 0) FailFormat('MERMAID_EMPTY', 'Mermaid flowchart input is empty.', 'mermaid', { File: fileName });
    const headerParts = firstLineStmts[0]!.Text.split(/\s+/);
    if (headerParts[0] !== 'flowchart' && headerParts[0] !== 'graph') {
        FailFormat('MERMAID_INVALID_HEADER', `Expected 'flowchart' or 'graph' header, got '${headerParts[0] ?? ''}'.`, 'mermaid', { File: fileName, Line: lines[0]!.Line, Column: lines[0]!.Column });
    }
    const rawDir = (headerParts[1] ?? 'TD').toUpperCase();
    const docDirection: DiagramLayoutDirection = rawDir === 'LR' || rawDir === 'RL' ? 'horizontal' : 'vertical';
    const idAlloc = new FormatIdAllocator();
    const nodes = new DiagramIdMap<DiagramNode>(), nodeOrder: DiagramNode[] = [], groups: DiagramGroup[] = [];
    const pendingEdges: Array<{ SourceNodeID: string; TargetNodeID: string; Conn: ParsedConnector }> = [];
    const subgraphDirections: Record<string, 'TB' | 'TD' | 'LR'> = {};
    const groupStack: string[] = [], warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const seenSubgraphEdgeLosses = new Set<string>();
    const counter = { Count: 0 };

    const allStatements: MermaidSourceLine[] = [];
    for (let s = 1; s < firstLineStmts.length; s++) allStatements.push(firstLineStmts[s]!);
    for (let li = 1; li < lines.length; li++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const remaining = maxStatements - allStatements.length;
        if (remaining <= 0) {
            FailFormat(
                'MERMAID_STATEMENT_LIMIT_EXCEEDED',
                `Mermaid flowchart statement count exceeded budget (${maxStatements}).`,
                'mermaid',
                { File: fileName, Line: lines[li]!.Line, Column: lines[li]!.Column, Offset: lines[li]!.Offset },
            );
        }
        const split = SplitMermaidStatements(lines[li]!, remaining, fileName);
        for (const stmt of split) allStatements.push(stmt);
    }

    const subgraphAuthoredIds = new DiagramIdSet();
    const subgraphByStmtIdx = new Map<number, { ID: string; Label: string }>();
    let subgraphCount = 0;
    for (let idx = 0; idx < allStatements.length; idx++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const stmt = allStatements[idx]!;
        const text = stmt.Text, lower = text.toLowerCase();
        if (lower.startsWith('subgraph ') || lower.startsWith('subgraph\t')) {
            subgraphCount++;
            const rawSub = parseSubgraphHeader(text.slice('subgraph'.length).trim(), subgraphCount);
            AssertSafeFormatIdentifier(rawSub.ID, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column }, 'MERMAID_FORBIDDEN_IDENTIFIER');
            subgraphAuthoredIds.Add(rawSub.ID);
            const uniqueGroupId = idAlloc.Allocate(rawSub.ID, `subgraph-${subgraphCount}`);
            subgraphByStmtIdx.set(idx, { ID: uniqueGroupId, Label: rawSub.Label });
        }
    }

    const resolveEndpoint = (ep: ParsedEndpoint, line: MermaidSourceLine): { IsSubgraph: boolean; ID: string } => {
        AssertSafeFormatIdentifier(ep.ID, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column }, 'MERMAID_FORBIDDEN_IDENTIFIER');
        if (subgraphAuthoredIds.Has(ep.ID)) return { IsSubgraph: true, ID: ep.ID };
        const existing = nodes.Get(ep.ID);
        if (existing) {
            if (ep.Label !== undefined) existing.Label = ep.Label;
            if (ep.Kind !== undefined) existing.Kind = ep.Kind;
            if (!existing.GroupID && groupStack.length > 0) existing.GroupID = groupStack[groupStack.length - 1];
            return { IsSubgraph: false, ID: existing.ID };
        }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const created: DiagramNode = {
            ID: ep.ID, PageID: '', LayerID: '', Kind: ep.Kind ?? 'process', Label: ep.Label ?? ep.ID,
            Position: { X: 0, Y: 0 }, Size: { Width: DEFAULT_NODE_W, Height: DEFAULT_NODE_H }, Ports: [],
            ...(groupStack.length > 0 ? { GroupID: groupStack[groupStack.length - 1] } : {}),
        };
        idAlloc.Reserve(created.ID);
        nodes.Set(created.ID, created);
        nodeOrder.push(created);
        return { IsSubgraph: false, ID: created.ID };
    };

    const ensureEdgePairBudget = (pairCount: number, loc: DiagramFormatLocation): void => {
        if (pairCount > limits.MaxImportedElements - counter.Count) {
            FailFormat('ELEMENT_LIMIT_EXCEEDED', `Imported diagram exceeded maximum element limit (${limits.MaxImportedElements}).`, 'mermaid', loc);
        }
    };

    for (let idx = 0; idx < allStatements.length; idx++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const stmt = allStatements[idx]!;
        const text = stmt.Text, lower = text.toLowerCase();
        const loc = { File: fileName, Line: stmt.Line, Column: stmt.Column };
        if (lower === 'end') {
            if (groupStack.length === 0) FailFormat('MERMAID_UNMATCHED_END', 'Unexpected "end" outside of any subgraph.', 'mermaid', loc);
            groupStack.pop();
            continue;
        }
        const sub = subgraphByStmtIdx.get(idx);
        if (sub) {
            if (groupStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Subgraph nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const parentGroupId = groupStack[groupStack.length - 1];
            groups.push({ ID: sub.ID, PageID: '', LayerID: '', Kind: 'group', Label: sub.Label, Position: { X: 0, Y: 0 }, Size: { Width: 260, Height: 160 }, ...(parentGroupId ? { ParentGroupID: parentGroupId } : {}) });
            groupStack.push(sub.ID);
            continue;
        }
        if (lower.startsWith('direction ') || lower.startsWith('direction\t')) {
            const dirVal = text.slice('direction'.length).trim().toUpperCase();
            if (groupStack.length > 0 && (dirVal === 'TB' || dirVal === 'TD' || dirVal === 'LR')) {
                subgraphDirections[CanonicalDiagramKey(groupStack[groupStack.length - 1]!)] = dirVal;
            }
            continue;
        }
        if (lower.startsWith('classdef ') || lower.startsWith('class ') || lower.startsWith('style ') || lower.startsWith('linkstyle ')) {
            warnings.push({ Code: 'MERMAID_STYLE_DIRECTIVE_SKIPPED', Message: `Styling statement on line ${stmt.Line} was skipped during structural import.`, Location: loc });
            continue;
        }
        parseFlowStatement(stmt, fileName, limits, signal, resolveEndpoint, ensureEdgePairBudget, (src, tgt, conn) => {
            BumpImportedElements(counter, limits, 'mermaid', loc);
            if (src.IsSubgraph || tgt.IsSubgraph) {
                const lossKey = `${CanonicalDiagramKey(src.ID)}->${CanonicalDiagramKey(tgt.ID)}`;
                if (!seenSubgraphEdgeLosses.has(lossKey) && seenSubgraphEdgeLosses.size < MAX_SUBGRAPH_EDGE_LOSSES) {
                    seenSubgraphEdgeLosses.add(lossKey);
                    losses.push({
                        Code: 'MERMAID_SUBGRAPH_EDGE_OMITTED',
                        Message: `Edge '${src.ID} -> ${tgt.ID}' targets subgraph '${src.IsSubgraph ? src.ID : tgt.ID}' and was omitted because edges must connect nodes.`,
                        Location: loc,
                    });
                }
                return;
            }
            pendingEdges.push({ SourceNodeID: src.ID, TargetNodeID: tgt.ID, Conn: conn });
        });
    }
    if (groupStack.length > 0) FailFormat('MERMAID_UNCLOSED_SUBGRAPH', `Unclosed subgraph '${groupStack[groupStack.length - 1]}' missing matching "end".`, 'mermaid', { File: fileName });

    const pageId = idAlloc.Allocate('page-1', 'page');
    const layerId = idAlloc.Allocate('layer-1', 'layer');
    for (const node of nodeOrder) { node.PageID = pageId; node.LayerID = layerId; }
    for (const group of groups) { group.PageID = pageId; group.LayerID = layerId; }
    const edges: DiagramEdge[] = pendingEdges.map((pe, i) => ({
        ID: idAlloc.Allocate(`edge-${i + 1}`, 'edge'), PageID: pageId, LayerID: layerId,
        SourceNodeID: pe.SourceNodeID, TargetNodeID: pe.TargetNodeID,
        ...(pe.Conn.Label ? { Label: pe.Conn.Label } : {}),
        LineStyle: pe.Conn.LineStyle, StartMarker: pe.Conn.StartMarker, EndMarker: pe.Conn.EndMarker,
    }));

    ApplyBoundedMermaidLayout(nodeOrder, edges, docDirection, limits, warnings, signal);
    AssertFormatNotAborted(signal, 'mermaid');
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-flow-${SanitizeExportFileStem(fileName, 'flowchart')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Flowchart'), Direction: docDirection, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodeOrder, Edges: edges, Groups: groups, SemanticModel: { Kind: 'flowchart', Directions: subgraphDirections },
    };
    if (groups.length > 0) rawDoc.Groups = AutoSizeDiagramGroups(rawDoc);
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: warnings, Losses: losses };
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
    limits: Readonly<DiagramFormatLimits>, signal: DiagramAbortSignalLike | undefined,
    resolveEndpoint: (ep: ParsedEndpoint, line: MermaidSourceLine) => { IsSubgraph: boolean; ID: string },
    ensureEdgePairBudget: (pairCount: number, loc: DiagramFormatLocation) => void,
    addEdge: (src: { IsSubgraph: boolean; ID: string }, tgt: { IsSubgraph: boolean; ID: string }, conn: ParsedConnector) => void,
): void {
    const text = stmt.Text;
    const first = readNodeGroup(text, 0, stmt, limits, signal, fileName);
    if (!first) FailFormat('MERMAID_SYNTAX_ERROR', `Unable to parse flowchart statement: '${text.slice(0, 60)}'.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column });
    let curEndpoints = first.Endpoints.map((ep) => resolveEndpoint(ep, stmt));
    let cursor = skipSpaces(text, first.NextIndex);
    while (cursor < text.length) {
        AssertFormatNotAborted(signal, 'mermaid');
        const prev = cursor;
        const conn = readFlowConnector(text, cursor, stmt, fileName);
        if (!conn) FailFormat('MERMAID_UNEXPECTED_TOKEN', `Unexpected token at column ${stmt.Column + cursor} in flowchart statement.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor, Offset: stmt.Offset + cursor });
        cursor = skipSpaces(text, conn.NextIndex);
        const nextGroup = readNodeGroup(text, cursor, stmt, limits, signal, fileName);
        if (!nextGroup) FailFormat('MERMAID_MISSING_TARGET', 'Expected target node after flowchart connector.', 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor, Offset: stmt.Offset + cursor });
        const nextEndpoints = nextGroup.Endpoints.map((ep) => resolveEndpoint(ep, stmt));
        ensureEdgePairBudget(curEndpoints.length * nextEndpoints.length, { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
        for (const srcEp of curEndpoints) {
            for (const tgtEp of nextEndpoints) {
                addEdge(srcEp, tgtEp, conn);
            }
        }
        curEndpoints = nextEndpoints;
        cursor = skipSpaces(text, nextGroup.NextIndex);
        GuardMermaidProgress(prev, cursor, { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
    }
}

function readNodeGroup(
    text: string,
    start: number,
    stmt: MermaidSourceLine,
    limits: Readonly<DiagramFormatLimits>,
    signal: DiagramAbortSignalLike | undefined,
    fileName?: string,
): { Endpoints: ParsedEndpoint[]; NextIndex: number } | null {
    const first = readNodeSpec(text, start, stmt, fileName);
    if (!first) return null;
    const endpoints: ParsedEndpoint[] = [first.Endpoint];
    let cursor = skipSpaces(text, first.NextIndex);
    while (cursor < text.length && text[cursor] === '&') {
        AssertFormatNotAborted(signal, 'mermaid');
        const prev = cursor;
        cursor = skipSpaces(text, cursor + 1);
        const next = readNodeSpec(text, cursor, stmt, fileName);
        if (!next) FailFormat('MERMAID_MISSING_TARGET', 'Expected node after "&" combinator.', 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
        if (endpoints.length >= limits.MaxImportedElements) {
            FailFormat('ELEMENT_LIMIT_EXCEEDED', `Flowchart "&" combinator exceeded element limit (${limits.MaxImportedElements}).`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
        }
        endpoints.push(next.Endpoint);
        cursor = skipSpaces(text, next.NextIndex);
        GuardMermaidProgress(prev, cursor, { File: fileName, Line: stmt.Line, Column: stmt.Column + cursor });
    }
    return { Endpoints: endpoints, NextIndex: cursor };
}

function readNodeSpec(text: string, start: number, stmt: MermaidSourceLine, fileName?: string): { Endpoint: ParsedEndpoint; NextIndex: number } | null {
    const i = skipSpaces(text, start);
    let end = i;
    while (end < text.length) {
        const ch = text[end]!;
        if (/[a-zA-Z0-9_]/.test(ch)) { end++; continue; }
        // Allow single '-' inside an identifier only when followed by an ID character (never starting a connector like '--' or '-.')
        if (ch === '-' && end > i && end + 1 < text.length && /[a-zA-Z0-9_]/.test(text[end + 1]!)) {
            end++;
            continue;
        }
        break;
    }
    if (end === i) return null;
    const id = text.slice(i, end);
    let endpoint: ParsedEndpoint = { ID: id };
    let nextIdx = end;
    const nextCh = text[end];
    if (nextCh && !' \t-=<.&:'.includes(nextCh)) {
        for (const spec of SHAPE_DELIMS) {
            if (!text.startsWith(spec.Open, end)) continue;
            let p = end + spec.Open.length, inQ = false;
            let matched = false;
            while (p < text.length) {
                if (text[p] === '"') { inQ = !inQ; p++; continue; }
                if (!inQ && text.startsWith(spec.Close, p)) {
                    endpoint = { ID: id, Kind: spec.Kind, Label: UnescapeMermaidLabel(stripQuotes(text.slice(end + spec.Open.length, p).trim())) };
                    nextIdx = p + spec.Close.length;
                    matched = true;
                    break;
                }
                p++;
            }
            if (!matched) {
                FailFormat('MERMAID_UNCLOSED_SHAPE', `Unclosed shape delimiter '${spec.Open}' on line ${stmt.Line}.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + end });
            }
            break;
        }
    }
    // Consume optional Mermaid class attachment suffix `:::className` (hyphen allowed only before an ID char, never starting `--`/`-.`)
    while (text.startsWith(':::', nextIdx)) {
        let clsEnd = nextIdx + 3;
        while (clsEnd < text.length) {
            const ch = text[clsEnd]!;
            if (/[a-zA-Z0-9_]/.test(ch)) { clsEnd++; continue; }
            if (ch === '-' && clsEnd > nextIdx + 3 && clsEnd + 1 < text.length && /[a-zA-Z0-9_]/.test(text[clsEnd + 1]!)) {
                clsEnd++;
                continue;
            }
            break;
        }
        if (clsEnd === nextIdx + 3) {
            FailFormat('MERMAID_INVALID_CLASS_SUFFIX', `Expected class name after ':::' on line ${stmt.Line}.`, 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + nextIdx });
        }
        nextIdx = clsEnd;
    }
    return { Endpoint: endpoint, NextIndex: nextIdx };
}

function readFlowConnector(text: string, start: number, stmt: MermaidSourceLine, fileName?: string): ParsedConnector | null {
    const i = skipSpaces(text, start);
    if (i >= text.length) return null;

    // 1. Check standard exact connector tokens first (guarding --o / --x so `--ok-->` stays inline text)
    for (const pat of FLOW_CONNECTORS) {
        if (!text.startsWith(pat.Token, i)) continue;
        if (pat.Token === '--o' || pat.Token === '--x') {
            const after = text[i + pat.Token.length];
            if (after !== undefined && !' \t|'.includes(after)) continue;
        }
        let nextIdx = skipSpaces(text, i + pat.Token.length), label: string | undefined;
        if (text[nextIdx] === '|') {
            let close = -1, inQ = false;
            for (let p = nextIdx + 1; p < text.length; p++) {
                if (text[p] === '"') inQ = !inQ;
                else if (text[p] === '|' && !inQ) { close = p; break; }
            }
            if (close < 0) FailFormat('MERMAID_UNCLOSED_LABEL', 'Unclosed |label| on flowchart connector.', 'mermaid', { File: fileName, Line: stmt.Line, Column: stmt.Column + nextIdx });
            label = UnescapeMermaidLabel(stripQuotes(text.slice(nextIdx + 1, close).trim()));
            nextIdx = close + 1;
        }
        return { LineStyle: pat.LineStyle, StartMarker: pat.Start, EndMarker: pat.End, Label: label, NextIndex: nextIdx };
    }

    // 2. Inline-label connectors: `--text-->`, `-- text -->`, `-.text.->`, `==text==>` (and undirected variants)
    const inlineDefs: ReadonlyArray<{ Start: string; ArrowEnd: string; PlainEnd: string; LineStyle: DiagramEdgeLineStyle }> = [
        { Start: '--', ArrowEnd: '-->', PlainEnd: '---', LineStyle: 'solid' },
        { Start: '-.', ArrowEnd: '.->', PlainEnd: '.-', LineStyle: 'dashed' },
        { Start: '==', ArrowEnd: '==>', PlainEnd: '===', LineStyle: 'solid' },
    ];
    for (const def of inlineDefs) {
        if (!text.startsWith(def.Start, i)) continue;
        const match = findInlineConnectorClose(text, i + def.Start.length, def.ArrowEnd, def.PlainEnd);
        if (match) {
            return {
                LineStyle: def.LineStyle, StartMarker: 'none', EndMarker: match.Arrow ? 'arrow' : 'none',
                Label: UnescapeMermaidLabel(stripQuotes(text.slice(i + def.Start.length, match.Index).trim())),
                NextIndex: match.Index + match.TokenLen,
            };
        }
    }
    return null;
}

function findInlineConnectorClose(text: string, from: number, arrowEnd: string, plainEnd: string): { Index: number; TokenLen: number; Arrow: boolean } | null {
    let inQ = false;
    for (let p = from; p < text.length; p++) {
        if (text[p] === '"') { inQ = !inQ; continue; }
        if (inQ) continue;
        if (text.startsWith(arrowEnd, p) && p > from) return { Index: p, TokenLen: arrowEnd.length, Arrow: true };
        if (text.startsWith(plainEnd, p) && p > from) return { Index: p, TokenLen: plainEnd.length, Arrow: false };
    }
    return null;
}

export function ExportMermaidFlowchart(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const dir = normalized.Direction === 'vertical' ? 'TD' : 'LR';
    const subDirs = normalized.SemanticModel?.Kind === 'flowchart' ? normalized.SemanticModel.Directions : {};
    const scope = CollectMermaidExportScope(normalized, options, 'flowchart', true, false);
    const { Nodes: pageNodes, Groups: pageGroups, Edges: pageEdges, Losses: losses } = scope;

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
        const resolved = resolveFlowConnector(e);
        if (resolved.HasLoss) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Edge '${e.ID}' markers, line style, or cardinalities were flattened in Mermaid flowchart export.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const fromId = resolved.Reversed ? tgt : src;
        const toId = resolved.Reversed ? src : tgt;
        lines.push(e.Label?.trim() ? `    ${fromId} ${resolved.Connector}|"${EscapeMermaidLabel(e.Label.trim())}"| ${toId}` : `    ${fromId} ${resolved.Connector} ${toId}`);
    }
    const fileName = `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'diagram')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}

function resolveFlowConnector(edge: DiagramEdge): { Connector: string; Reversed: boolean; HasLoss: boolean } {
    const start: DiagramMarkerKind = edge.StartMarker ?? 'none';
    const end: DiagramMarkerKind = edge.EndMarker ?? 'arrow';
    const dashed = edge.LineStyle === 'dashed' || edge.LineStyle === 'dotted';
    const baseLoss = Boolean(edge.SourceCardinality || edge.TargetCardinality) || edge.LineStyle === 'dotted';
    if (start === 'none' && end === 'none') return { Connector: dashed ? '-.-' : '---', Reversed: false, HasLoss: baseLoss };
    if (start === 'none' && end === 'arrow') return { Connector: dashed ? '-.->' : '-->', Reversed: false, HasLoss: baseLoss };
    if (start === 'arrow' && end === 'none') return { Connector: dashed ? '-.->' : '-->', Reversed: true, HasLoss: baseLoss };
    if (start === 'arrow' && end === 'arrow') return { Connector: dashed ? '<-.->' : '<-->', Reversed: false, HasLoss: baseLoss };
    if (start === 'none' && end === 'circle') return { Connector: '--o', Reversed: false, HasLoss: dashed || baseLoss };
    if (start === 'none' && end === 'open-arrow') return { Connector: '--x', Reversed: false, HasLoss: dashed || baseLoss };
    const fallback = end === 'circle' ? '--o' : end === 'none' ? (dashed ? '-.-' : '---') : dashed ? '-.->' : '-->';
    return { Connector: fallback, Reversed: false, HasLoss: true };
}

function formatFlowNode(id: string, node: DiagramNode): string {
    const l = EscapeMermaidLabel(node.Label);
    const map: Partial<Record<DiagramShapeKind, string>> = {
        decision: `${id}{"${l}"}`, 'start-end': `${id}(["${l}"])`, database: `${id}[("${l}")]`,
        subprocess: `${id}[["${l}"]]`, data: `${id}[/"${l}"/]`, 'manual-operation': `${id}[\\"${l}"\\]`, note: `${id}>"${l}"]`,
    };
    return map[node.Kind] ?? `${id}["${l}"]`;
}

function skipSpaces(text: string, i: number): number { while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++; return i; }
function stripQuotes(raw: string): string { return raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw; }
