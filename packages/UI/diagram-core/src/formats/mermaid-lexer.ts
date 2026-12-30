/**
 * Single-pass, O(n), ReDoS-safe Mermaid lexer, directive/callback sanitizer,
 * non-advancing token guard, and reversible symbol table (§3.1–3.2, PR1-S14).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from '../ids.js';
import { ComputeHierarchicalLayout } from '../layout.js';
import type {
    DiagramAnnotation, DiagramDocument, DiagramEdge, DiagramEdgeRouting, DiagramGroup,
    DiagramLayoutDirection, DiagramNode, DiagramShapeKind,
} from '../types.js';
import {
    AssertFormatNotAborted, CollectUnemittedDocumentAndPageFieldLosses, CollectUnemittedEdgeFieldLosses,
    CollectUnemittedGroupFieldLosses, CollectUnemittedNodeFieldLosses, DecodeDiagramUtf8, FailFormat,
    MeasureUtf8ByteLength, type DiagramAbortSignalLike, type DiagramExportOptions,
    type DiagramFormatDiagnostic, type DiagramFormatLocation, type DiagramMermaidDialect,
} from './contract.js';
import { DEFAULT_DIAGRAM_FORMAT_LIMITS, ResolveDiagramFormatLimits, type DiagramFormatLimits } from './limits.js';

export interface MermaidSourceLine { Text: string; Line: number; Column: number; Offset: number; }
export interface MermaidToken { Kind: 'word' | 'string' | 'punct' | 'operator'; Value: string; Location: DiagramFormatLocation; }

export const MERMAID_RESERVED_WORDS: ReadonlySet<string> = new Set([
    'end', 'graph', 'subgraph', 'flowchart', 'direction', 'style', 'class', 'classdef',
    'click', 'linkstyle', 'interpolate', 'default', 'call', 'href', 'acctitle', 'accdescr',
    '_self', '_blank', '_parent', '_top', 'lr', 'rl', 'tb', 'bt', 'td', 'br', 'v', 'o', 'x',
    'state', 'note', 'loop', 'alt', 'else', 'opt', 'par', 'and', 'rect', 'participant', 'actor',
]);

const ACTIVE_SCHEMES = ['javascript:', 'vbscript:', 'data:text/html'] as const;
const ACTIVE_TAGS = ['<script', '<iframe', '<foreignobject', '<object', '<embed'] as const;
const BENIGN_SCHEME_FOLLOWERS = ' \t"\'])}|;,'; // Delimiters that end prose/label text after 'JavaScript:' rather than starting an executable URI payload
const MERMAID_DIALECT_NODE_KINDS: Readonly<Record<DiagramMermaidDialect, ReadonlySet<DiagramShapeKind>>> = Object.freeze({
    flowchart: new Set<DiagramShapeKind>(['process', 'decision', 'start-end', 'database', 'subprocess', 'data', 'manual-operation', 'note']),
    state: new Set<DiagramShapeKind>(['process', 'decision', 'start-end']),
    sequence: new Set<DiagramShapeKind>(['actor', 'lifeline']),
    class: new Set<DiagramShapeKind>(['table']),
    er: new Set<DiagramShapeKind>(['table']),
});
const MERMAID_FALLBACK_GRID_GAP_X = 64; // Horizontal gutter (px) in linear fallback grid placement
const MERMAID_FALLBACK_GRID_GAP_Y = 56; // Vertical gutter (px) in linear fallback grid placement
const MERMAID_FALLBACK_ORIGIN_PX = 40; // Outer canvas margin (px) for linear fallback grid placement
const MERMAID_ABORT_CHECK_STEP = 4096; // Check abort signal every 4,096 graph steps during fallback layout
export const MERMAID_STATEMENT_BUDGET_MULTIPLIER = 4; // Allow up to 4x MaxImportedElements Mermaid statements to bound statement-flooding DoS

/** Maps a Mermaid direction token (LR/TB/TD/RL/BT) to layout direction, reporting a located loss when RL/BT or an unknown direction is flattened. */
export function ResolveMermaidDirectionToken(
    rawDir: string,
    dialectLabel: string,
    location: DiagramFormatLocation,
    losses: DiagramFormatDiagnostic[],
    defaultDirection: DiagramLayoutDirection,
): DiagramLayoutDirection {
    const d = rawDir.trim().toUpperCase();
    if (d === 'LR') return 'horizontal';
    if (d === 'TB' || d === 'TD') return 'vertical';
    if (d === 'RL' || d === 'BT') {
        const mapped: DiagramLayoutDirection = d === 'RL' ? 'horizontal' : 'vertical';
        losses.push({
            Code: 'MERMAID_DIRECTION_FLATTENED',
            Message: `${dialectLabel} direction '${d}' was flattened to '${mapped}' (${d === 'RL' ? 'LR' : 'TB'}) during import.`,
            Location: location,
        });
        return mapped;
    }
    losses.push({
        Code: 'MERMAID_DIRECTION_FLATTENED',
        Message: `Unsupported ${dialectLabel} direction '${rawDir.trim()}' fell back to '${defaultDirection}' during import.`,
        Location: location,
    });
    return defaultDirection;
}

export function GuardMermaidProgress(previousIndex: number, nextIndex: number, location?: DiagramFormatLocation): void {
    if (nextIndex <= previousIndex) FailFormat('MERMAID_NON_ADVANCING_TOKEN', 'Mermaid parser encountered a non-advancing token.', 'mermaid', location);
}

export function ScanMermaidLines(
    input: string | Uint8Array,
    options: { FileName?: string; Limits?: Partial<DiagramFormatLimits>; Signal?: DiagramAbortSignalLike } = {},
): { Lines: MermaidSourceLine[]; Limits: Readonly<DiagramFormatLimits> } {
    AssertFormatNotAborted(options.Signal, 'mermaid');
    const limits = ResolveDiagramFormatLimits(options.Limits, DEFAULT_DIAGRAM_FORMAT_LIMITS);
    const source = typeof input === 'string'
        ? checkMermaidBytes(input, limits.MermaidMaxInputBytes, options.FileName)
        : DecodeDiagramUtf8(input, limits.MermaidMaxInputBytes, options.FileName);

    const lines: MermaidSourceLine[] = [];
    const maxLines = limits.MaxImportedElements * MERMAID_STATEMENT_BUDGET_MULTIPLIER;
    let cursor = 0, lineNum = 1;
    while (cursor < source.length) {
        AssertFormatNotAborted(options.Signal, 'mermaid');
        const prevCursor = cursor;
        let lineEnd = cursor;
        while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') lineEnd++;
        const rawLine = source.slice(cursor, lineEnd);
        const nextCursor = lineEnd < source.length ? (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n' ? lineEnd + 2 : lineEnd + 1) : lineEnd;
        GuardMermaidProgress(prevCursor, nextCursor, { File: options.FileName, Line: lineNum, Column: 1, Offset: cursor });

        let lead = 0;
        while (lead < rawLine.length && (rawLine[lead] === ' ' || rawLine[lead] === '\t')) lead++;
        const trimmed = rawLine.slice(lead).trimEnd();
        const loc: DiagramFormatLocation = { File: options.FileName, Line: lineNum, Column: lead + 1, Offset: cursor + lead };
        if (trimmed.length > 0) {
            ValidateMermaidLineSafety(trimmed, loc);
            if (!trimmed.startsWith('%%')) {
                if (lines.length >= maxLines) {
                    FailFormat('MERMAID_STATEMENT_LIMIT_EXCEEDED', `Mermaid line count exceeded budget (${maxLines}).`, 'mermaid', loc);
                }
                lines.push({ Text: trimmed, Line: lineNum, Column: lead + 1, Offset: cursor + lead });
            }
        }
        cursor = nextCursor;
        lineNum++;
    }
    return { Lines: lines, Limits: limits };
}

function checkMermaidBytes(raw: string, maxBytes: number, file?: string): string {
    const bytes = MeasureUtf8ByteLength(raw);
    if (bytes > maxBytes) FailFormat('MERMAID_BYTE_LIMIT_EXCEEDED', `Mermaid input (${bytes} bytes) exceeds limit (${maxBytes} bytes).`, 'mermaid', { File: file });
    return raw;
}

/** Rejects Mermaid directives (`%%{`), click/call/href callbacks, and inline active HTML/JS. */
export function ValidateMermaidLineSafety(trimmedLine: string, location: DiagramFormatLocation): void {
    if (trimmedLine.includes('%%{')) FailFormat('MERMAID_DIRECTIVE_FORBIDDEN', 'Mermaid %%{...}%% init directives are forbidden.', 'mermaid', location);
    const lower = trimmedLine.toLowerCase();
    if (lower === 'click' || lower.startsWith('click ') || lower.startsWith('click\t') || lower.startsWith('href ') || lower.startsWith('call ')) {
        FailFormat('MERMAID_CALLBACK_FORBIDDEN', 'Mermaid click/callback/href directives are forbidden.', 'mermaid', location);
    }
    const forbiddenScheme = findForbiddenActiveScheme(lower);
    if (forbiddenScheme) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', `Active URI scheme '${forbiddenScheme}' is forbidden in Mermaid input.`, 'mermaid', location);
    for (const t of ACTIVE_TAGS) if (lower.includes(t)) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', `Active HTML element '${t}>' is forbidden in Mermaid input.`, 'mermaid', location);
    if (hasInlineEventHandler(lower)) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', 'Inline HTML event handler attributes are forbidden in Mermaid input.', 'mermaid', location);
}

function findForbiddenActiveScheme(lower: string): string | null {
    for (const scheme of ACTIVE_SCHEMES) {
        let pos = 0;
        let tagCursor = 0;
        let inTag = false;
        while (pos < lower.length) {
            const idx = lower.indexOf(scheme, pos);
            if (idx < 0) break;
            pos = idx + scheme.length;
            if (scheme === 'data:text/html') return scheme;
            while (tagCursor < idx) {
                const ch = lower[tagCursor]!;
                if (ch === '<') {
                    const next = lower[tagCursor + 1];
                    if (next && ((next >= 'a' && next <= 'z') || next === '/' || next === '!')) inTag = true;
                } else if (ch === '>') {
                    inTag = false;
                }
                tagCursor++;
            }
            if (inTag || isSchemeInUrlContext(lower, idx, pos)) return scheme;
        }
    }
    return null;
}

function isSchemeInUrlContext(lower: string, startIdx: number, endIdx: number): boolean {
    let prev = startIdx - 1;
    while (prev >= 0 && (lower[prev] === ' ' || lower[prev] === '\t' || lower[prev] === '"' || lower[prev] === "'")) prev--;
    if (prev >= 0 && (lower[prev] === '=' || lower[prev] === '(' || lower[prev] === '@')) return true;
    if (endIdx < lower.length && !BENIGN_SCHEME_FOLLOWERS.includes(lower[endIdx]!)) return true;
    return false;
}

function hasInlineEventHandler(lower: string): boolean {
    let inTag = false;
    for (let i = 0; i < lower.length; i++) {
        const ch = lower[i]!;
        if (ch === '<') { inTag = true; continue; }
        if (ch === '>') { inTag = false; continue; }
        if (!inTag) continue;
        if (ch === 'o' && lower[i + 1] === 'n' && (i === 0 || ' \t/<'.includes(lower[i - 1]!))) {
            let j = i + 2;
            while (j < lower.length && lower.charCodeAt(j) >= 97 && lower.charCodeAt(j) <= 122) j++;
            if (j > i + 2) {
                while (j < lower.length && (lower[j] === ' ' || lower[j] === '\t')) j++;
                if (lower[j] === '=') return true;
            }
        }
    }
    return false;
}

/** Verifies every generated physical line in an exported Mermaid diagram satisfies safety policy. */
export function AssertGeneratedMermaidSafe(lines: readonly string[], fileName?: string): void {
    let lineNum = 0;
    for (const entry of lines) {
        const physicalLines = entry.split(/\r\n?|\n/);
        for (const physical of physicalLines) {
            lineNum++;
            const trimmed = physical.trim();
            if (trimmed.length > 0) {
                ValidateMermaidLineSafety(trimmed, { File: fileName, Line: lineNum, Column: 1 });
            }
        }
    }
}

/**
 * Applies bounded hierarchical layout to an imported Mermaid graph, falling back to deterministic
 * O(V + E) topological grid placement with a warning when complexity exceeds budget or Dagre fails.
 */
export function ApplyBoundedMermaidLayout(
    nodes: DiagramNode[],
    edges: readonly DiagramEdge[],
    direction: DiagramLayoutDirection,
    limits: Readonly<DiagramFormatLimits>,
    warnings: DiagramFormatDiagnostic[],
    signal?: DiagramAbortSignalLike,
): void {
    AssertFormatNotAborted(signal, 'mermaid');
    if (nodes.length === 0) return;
    const exceedsBudget =
        nodes.length > limits.MermaidMaxHierarchicalLayoutNodes ||
        edges.length > limits.MermaidMaxHierarchicalLayoutEdges ||
        nodes.length * edges.length > limits.MermaidMaxHierarchicalLayoutComplexity;
    if (!exceedsBudget) {
        try {
            const layout = ComputeHierarchicalLayout(nodes, edges, { Direction: direction });
            for (const node of nodes) {
                const pos = layout.Positions.get(node.ID);
                if (pos) node.Position = { X: pos.X, Y: pos.Y };
            }
            return;
        } catch {
            // Fall back to linear placement so Dagre stack overflows or internal errors never leak untyped exceptions.
        }
    }
    placeMermaidNodesLinearGrid(nodes, edges, direction, signal);
    warnings.push({
        Code: 'MERMAID_LAYOUT_SIMPLIFIED',
        Message: `Mermaid graph (${nodes.length} nodes, ${edges.length} edges) exceeded hierarchical layout budget; deterministic linear grid placement was used.`,
    });
}

function placeMermaidNodesLinearGrid(
    nodes: DiagramNode[],
    edges: readonly DiagramEdge[],
    direction: DiagramLayoutDirection,
    signal?: DiagramAbortSignalLike,
): void {
    const ordered = computeTopologicalNodeOrder(nodes, edges, signal);
    let maxW = 160;
    let maxH = 60;
    for (const n of ordered) {
        if (n.Size.Width > maxW) maxW = n.Size.Width;
        if (n.Size.Height > maxH) maxH = n.Size.Height;
    }
    const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
    const stepX = maxW + MERMAID_FALLBACK_GRID_GAP_X;
    const stepY = maxH + MERMAID_FALLBACK_GRID_GAP_Y;
    for (let i = 0; i < ordered.length; i++) {
        if ((i & (MERMAID_ABORT_CHECK_STEP - 1)) === 0) AssertFormatNotAborted(signal, 'mermaid');
        const col = direction === 'horizontal' ? Math.floor(i / cols) : i % cols;
        const row = direction === 'horizontal' ? i % cols : Math.floor(i / cols);
        ordered[i]!.Position = {
            X: MERMAID_FALLBACK_ORIGIN_PX + col * stepX,
            Y: MERMAID_FALLBACK_ORIGIN_PX + row * stepY,
        };
    }
}

function computeTopologicalNodeOrder(
    nodes: readonly DiagramNode[],
    edges: readonly DiagramEdge[],
    signal?: DiagramAbortSignalLike,
): DiagramNode[] {
    const indexByKey = new Map<string, number>();
    const inDegree = new Int32Array(nodes.length);
    const outgoing: number[][] = Array.from({ length: nodes.length }, () => []);
    for (let i = 0; i < nodes.length; i++) indexByKey.set(CanonicalDiagramKey(nodes[i]!.ID), i);
    for (let i = 0; i < edges.length; i++) {
        if ((i & (MERMAID_ABORT_CHECK_STEP - 1)) === 0) AssertFormatNotAborted(signal, 'mermaid');
        const src = indexByKey.get(CanonicalDiagramKey(edges[i]!.SourceNodeID));
        const tgt = indexByKey.get(CanonicalDiagramKey(edges[i]!.TargetNodeID));
        if (src === undefined || tgt === undefined || src === tgt) continue;
        outgoing[src]!.push(tgt);
        inDegree[tgt] = inDegree[tgt]! + 1;
    }
    const queue: number[] = [];
    for (let i = 0; i < nodes.length; i++) {
        if (inDegree[i] === 0) queue.push(i);
    }
    const visited = new Uint8Array(nodes.length);
    const ordered: DiagramNode[] = [];
    let head = 0;
    while (head < queue.length) {
        if ((head & (MERMAID_ABORT_CHECK_STEP - 1)) === 0) AssertFormatNotAborted(signal, 'mermaid');
        const u = queue[head++]!;
        if (visited[u]) continue;
        visited[u] = 1;
        ordered.push(nodes[u]!);
        for (const v of outgoing[u]!) {
            const nextDeg = inDegree[v]! - 1;
            inDegree[v] = nextDeg;
            if (nextDeg === 0) queue.push(v);
        }
    }
    for (let i = 0; i < nodes.length; i++) {
        if (!visited[i]) ordered.push(nodes[i]!);
    }
    return ordered;
}

export function DetectMermaidDialectFromLines(lines: readonly MermaidSourceLine[]): DiagramMermaidDialect | null {
    if (lines.length === 0) return null;
    const w = lines[0]!.Text.split(/[\s;]/)[0] ?? '';
    if (w === 'flowchart' || w === 'graph') return 'flowchart';
    if (w === 'sequenceDiagram') return 'sequence';
    if (w === 'classDiagram') return 'class';
    if (w === 'erDiagram') return 'er';
    if (w === 'stateDiagram' || (w.startsWith('stateDiagram-') && w.length === 15 && w.endsWith('2'))) return 'state';
    return null;
}

export function TokenizeMermaidLine(line: MermaidSourceLine, file?: string): MermaidToken[] {
    const tokens: MermaidToken[] = [], text = line.Text;
    let i = 0;
    while (i < text.length) {
        const prev = i;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        if (i >= text.length) break;
        const start = i;
        const loc: DiagramFormatLocation = { File: file, Line: line.Line, Column: line.Column + start, Offset: line.Offset + start };
        const ch = text[i]!;
        if (ch === '"') {
            i++;
            let val = '';
            while (i < text.length && text[i] !== '"') {
                if (text[i] === '\\' && i + 1 < text.length) { val += text[i + 1]!; i += 2; }
                else val += text[i++]!;
            }
            if (text[i] !== '"') FailFormat('MERMAID_UNTERMINATED_STRING', 'Unterminated quoted string.', 'mermaid', loc);
            i++;
            tokens.push({ Kind: 'string', Value: val, Location: loc });
        } else if (isWordChar(ch, false)) {
            while (i < text.length && isWordChar(text[i]!, true)) i++;
            tokens.push({ Kind: 'word', Value: text.slice(start, i), Location: loc });
        } else if ('-=.<>*|'.includes(ch)) {
            while (i < text.length && '-=.><|ox*{}'.includes(text[i]!)) i++;
            tokens.push({ Kind: 'operator', Value: text.slice(start, i), Location: loc });
        } else {
            tokens.push({ Kind: 'punct', Value: text[i++]!, Location: loc });
        }
        GuardMermaidProgress(prev, i, loc);
    }
    return tokens;
}

function isWordChar(ch: string, allowDash: boolean): boolean {
    const c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || ch === '_' || (allowDash && ch === '-');
}

const MERMAID_ESCAPE_MAP: Record<string, string> = {
    '#': '#35;',
    ';': '#59;',
    '&': '#38;',
    '<': '#60;',
    '>': '#62;',
    '"': '#34;',
    '|': '#124;',
    '\\': '#92;',
};

const MERMAID_UNESCAPE_MAP: Record<string, string> = {
    '#35;': '#', '#58;': ':', '#59;': ';', '#38;': '&', '#60;': '<', '#62;': '>', '#34;': '"', '#92;': '\\', '#124;': '|',
    '#quot;': '"', '#amp;': '&', '#lt;': '<', '#gt;': '>', '#semi;': ';', '#hash;': '#',
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'",
};

/** Escapes special characters using Mermaid's `#code;` syntax so labels stay valid across all five dialects. */
export function EscapeMermaidLabel(raw: string): string {
    return raw
        .replace(/[#;&<>"|\\]/g, (ch) => MERMAID_ESCAPE_MAP[ch]!)
        .replace(/\r\n?|\n/g, '<br/>');
}

/** Reverses Mermaid `#code;` and legacy HTML entity escapes in a single pass. */
export function UnescapeMermaidLabel(raw: string): string {
    return raw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/#(?:35|58|59|38|60|62|34|92|124|quot|amp|lt|gt|semi|hash);|&(?:amp|lt|gt|quot|apos|#39);/g, (tok) => MERMAID_UNESCAPE_MAP[tok] ?? tok)
        .trim();
}

export class MermaidSymbolTable {
    private readonly toSafe = new DiagramIdMap<string>();
    private readonly usedSafe = new Set<string>();
    private readonly nextSuffix = new Map<string, number>();

    public Allocate(canonicalId: string, prefix: string, fallbackIndex: number): string {
        const existing = this.toSafe.Get(canonicalId);
        if (existing) return existing;
        const cleaned = canonicalId.replace(/[^a-zA-Z0-9_]/g, '_');
        const c0 = cleaned.charCodeAt(0);
        const startsAlpha = cleaned.length > 0 && ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122));
        const reserved = MERMAID_RESERVED_WORDS.has(cleaned.toLowerCase());
        const base = startsAlpha && !reserved ? cleaned : `${prefix}_${reserved ? cleaned : `${fallbackIndex}_${cleaned}`}`;
        if (!this.usedSafe.has(base)) {
            this.usedSafe.add(base);
            this.toSafe.Set(canonicalId, base);
            return base;
        }
        let suffix = this.nextSuffix.get(base) ?? 2;
        while (this.usedSafe.has(`${base}_${suffix}`)) suffix++;
        const candidate = `${base}_${suffix}`;
        this.nextSuffix.set(base, suffix + 1);
        this.usedSafe.add(candidate);
        this.toSafe.Set(canonicalId, candidate);
        return candidate;
    }

    public Lookup(canonicalId: string): string | undefined { return this.toSafe.Get(canonicalId); }
}

export interface MermaidExportScope {
    PageID: string;
    Nodes: DiagramNode[];
    Edges: DiagramEdge[];
    Groups: DiagramGroup[];
    Annotations: DiagramAnnotation[];
    Warnings: DiagramFormatDiagnostic[];
    Losses: DiagramFormatDiagnostic[];
}

/**
 * Filters a document to one visible page for Mermaid export and records honest losses for omitted
 * semantic, structural, or style fields. Mermaid is a declarative auto-layout format that never
 * serializes element positions, sizes, group bounds, or z-index stacking order; `Strict` mode
 * permits automatic layout and surfaces it once per non-empty document via the
 * `MERMAID_LAYOUT_NOT_PRESERVED` warning.
 */
export function CollectMermaidExportScope(
    normalized: DiagramDocument,
    options: DiagramExportOptions,
    dialect: DiagramMermaidDialect,
    supportsGroups: boolean,
    supportsAnnotations: boolean,
): MermaidExportScope {
    const pages = normalized.Pages ?? [];
    const pageId = options.PageID ?? pages[0]!.ID;
    const selectedPage = pages.find((p) => DiagramIdsEqual(p.ID, pageId));
    if (!selectedPage) {
        FailFormat('MERMAID_UNKNOWN_PAGE', `Requested page '${pageId}' does not exist in diagram.`, 'mermaid');
    }
    const warnings: DiagramFormatDiagnostic[] = [];
    const losses: DiagramFormatDiagnostic[] = [];
    CollectUnemittedDocumentAndPageFieldLosses(normalized, [selectedPage], 'MERMAID', losses, {
        SupportsDirection: dialect !== 'sequence',
    });
    for (const p of pages) {
        if (!DiagramIdsEqual(p.ID, pageId)) {
            losses.push({ Code: 'MERMAID_PAGE_OMITTED', Message: `Page '${p.Name}' was omitted because Mermaid exports a single page.`, PageID: p.ID });
        }
    }
    const visLayers = new DiagramIdSet();
    for (const l of normalized.Layers ?? []) {
        if (!DiagramIdsEqual(l.PageID, pageId)) continue;
        if (l.Visible) visLayers.Add(l.ID);
        else losses.push({ Code: 'MERMAID_HIDDEN_LAYER_OMITTED', Message: `Hidden layer '${l.Name}' was omitted from Mermaid '${dialect}' export.`, PageID: pageId, ElementID: l.ID });
    }
    const nodes = normalized.Nodes.filter((n) => DiagramIdsEqual(n.PageID, pageId) && visLayers.Has(n.LayerID));
    const groups = normalized.Groups.filter((g) => DiagramIdsEqual(g.PageID, pageId) && visLayers.Has(g.LayerID));
    const visibleNodeIds = new DiagramIdSet(nodes.map((n) => n.ID));
    const edges = normalized.Edges.filter(
        (e) => DiagramIdsEqual(e.PageID, pageId) && visLayers.Has(e.LayerID) && visibleNodeIds.Has(e.SourceNodeID) && visibleNodeIds.Has(e.TargetNodeID),
    );
    const annotations = (normalized.Annotations ?? []).filter((a) => DiagramIdsEqual(a.PageID, pageId) && visLayers.Has(a.LayerID));

    if (normalized.SemanticModel && normalized.SemanticModel.Kind !== dialect) {
        losses.push({ Code: 'MERMAID_SEMANTIC_MODEL_FLATTENED', Message: `Semantic model '${normalized.SemanticModel.Kind}' was flattened for Mermaid '${dialect}' export.`, PageID: pageId });
    }
    const supportedNodeKinds = MERMAID_DIALECT_NODE_KINDS[dialect];
    const dialectDefaultRouting: DiagramEdgeRouting = dialect === 'sequence' ? 'straight' : 'orthogonal';
    for (const n of nodes) {
        if (n.Card) losses.push({ Code: 'MERMAID_CARD_OMITTED', Message: `Data card on node '${n.ID}' cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: n.ID });
        if (!supportedNodeKinds.has(n.Kind)) {
            losses.push({ Code: 'MERMAID_NODE_KIND_LOST', Message: `Node '${n.ID}' kind '${n.Kind}' cannot be preserved in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: n.ID });
        }
        if (n.Ports.length > 0) {
            losses.push({ Code: 'MERMAID_NODE_PORTS_LOST', Message: `Ports on node '${n.ID}' cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: n.ID });
        }
        CollectUnemittedNodeFieldLosses(n, pageId, 'MERMAID', losses, { IncludeTargetPage: true, IncludeAccentColor: true });
    }
    if (supportsGroups) {
        for (const g of groups) {
            if (g.Kind !== 'group') {
                losses.push({ Code: 'MERMAID_GROUP_KIND_LOST', Message: `Group '${g.ID}' kind '${g.Kind}' becomes a plain subgraph group in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: g.ID });
            }
            CollectUnemittedGroupFieldLosses(g, pageId, 'MERMAID', losses, { IncludeAccentColor: true });
        }
    } else {
        for (const g of groups) {
            losses.push({ Code: 'MERMAID_GROUP_OMITTED', Message: `Group '${g.Label}' was omitted in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: g.ID });
        }
    }
    for (const e of edges) {
        CollectUnemittedEdgeFieldLosses(e, pageId, 'MERMAID', losses);
        if (e.Color?.trim() || e.StrokeWidth !== undefined) {
            losses.push({ Code: 'MERMAID_EDGE_STYLE_LOST', Message: `Edge '${e.ID}' color or stroke width cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.Waypoints && e.Waypoints.length > 0) {
            losses.push({ Code: 'MERMAID_EDGE_WAYPOINTS_LOST', Message: `Edge '${e.ID}' waypoints cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.Routing === 'curved' || (e.Routing !== undefined && e.Routing !== dialectDefaultRouting)) {
            losses.push({ Code: 'MERMAID_EDGE_ROUTING_LOST', Message: `Edge '${e.ID}' routing '${e.Routing}' cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: e.ID });
        }
        if (e.SourcePortID || e.TargetPortID || (e.SourceSide && e.SourceSide !== 'auto') || (e.TargetSide && e.TargetSide !== 'auto')) {
            losses.push({ Code: 'MERMAID_EDGE_ATTACHMENT_LOST', Message: `Edge '${e.ID}' port or side attachment cannot be represented in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: e.ID });
        }
    }
    if (!supportsAnnotations) {
        for (const a of annotations) {
            losses.push({ Code: 'MERMAID_ANNOTATION_OMITTED', Message: `Annotation '${a.ID}' was omitted in Mermaid '${dialect}' export.`, PageID: pageId, ElementID: a.ID });
        }
    }
    if (nodes.length > 0 || groups.length > 0 || annotations.length > 0) {
        warnings.push({
            Code: 'MERMAID_LAYOUT_NOT_PRESERVED',
            Message: `Mermaid '${dialect}' export uses automatic layout; authored element positions, sizes, group bounds, and z-index stacking order are not preserved.`,
            PageID: pageId,
        });
    }
    return { PageID: pageId, Nodes: nodes, Edges: edges, Groups: groups, Annotations: annotations, Warnings: warnings, Losses: losses };
}

export function SplitMermaidStatements(
    line: MermaidSourceLine,
    maxStatements?: number,
    fileName?: string,
): MermaidSourceLine[] {
    const out: MermaidSourceLine[] = [], text = line.Text;
    let inQuotes = false, bracketDepth = 0, parenDepth = 0, braceDepth = 0, start = 0;
    const pushSlice = (sliceStart: number, sliceEnd: number): void => {
        const slice = text.slice(sliceStart, sliceEnd).trim();
        if (!slice) return;
        if (maxStatements !== undefined && out.length >= maxStatements) {
            FailFormat(
                'MERMAID_STATEMENT_LIMIT_EXCEEDED',
                `Mermaid statement count exceeded budget (${maxStatements}).`,
                'mermaid',
                { File: fileName, Line: line.Line, Column: line.Column + sliceStart, Offset: line.Offset + sliceStart },
            );
        }
        out.push({ Text: slice, Line: line.Line, Column: line.Column + sliceStart, Offset: line.Offset + sliceStart });
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === '"') { inQuotes = !inQuotes; continue; }
        if (inQuotes) continue;
        if (ch === '[') bracketDepth++;
        else if (ch === ']' && bracketDepth > 0) bracketDepth--;
        else if (ch === '(') parenDepth++;
        else if (ch === ')' && parenDepth > 0) parenDepth--;
        else if (ch === '{') braceDepth++;
        else if (ch === '}' && braceDepth > 0) braceDepth--;
        else if (ch === ';' && bracketDepth === 0 && parenDepth === 0 && braceDepth === 0 && !endsMermaidEntity(text, i)) {
            pushSlice(start, i);
            start = i + 1;
        }
    }
    pushSlice(start, text.length);
    return out;
}

function endsMermaidEntity(text: string, semiIdx: number): boolean {
    let j = semiIdx - 1;
    while (j >= 0 && /[a-zA-Z0-9]/.test(text[j]!)) j--;
    return j >= 0 && j < semiIdx - 1 && (text[j] === '#' || text[j] === '&');
}
