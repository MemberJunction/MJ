/**
 * ReDoS-safe Mermaid `stateDiagram` reader and writer (§3.2, PR1-S14).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { ComputeHierarchicalLayout } from '../layout.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramLayoutDirection, type DiagramNode } from '../types.js';
import {
    BumpImportedElements, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, SanitizeExportFileStem,
    type DiagramExportOptions, type DiagramExportResult, type DiagramFormatDiagnostic,
    type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import { CollectMermaidExportScope, EscapeMermaidLabel, MermaidSymbolTable, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine } from './mermaid-lexer.js';

type StateKind = 'state' | 'start' | 'end' | 'choice' | 'composite';
const DEFAULT_STATE_W = 190; // Default width (px) for imported state nodes
const DEFAULT_STATE_H = 64; // Default height (px) for imported state nodes
const PSEUDO_STATE_SIZE = 44; // Default square size (px) for start/end/choice pseudostates

export function ImportMermaidStateDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidStateLines(Lines, Limits, options.FileName);
}

export function ParseMermaidStateLines(lines: readonly MermaidSourceLine[], limits: Readonly<DiagramFormatLimits>, fileName?: string): DiagramImportResult {
    if (lines.length === 0) FailFormat('MERMAID_EMPTY', 'Mermaid stateDiagram input is empty.', 'mermaid', { File: fileName });
    const header = lines[0]!.Text.split(/\s+/)[0] ?? '';
    if (header !== 'stateDiagram' && !(header.startsWith('stateDiagram-') && header.endsWith('2'))) {
        FailFormat('MERMAID_INVALID_HEADER', `Expected 'stateDiagram' header, got '${header}'.`, 'mermaid', { File: fileName, Line: lines[0]!.Line, Column: lines[0]!.Column });
    }

    const pageId = 'page-1', layerId = 'layer-1';
    const nodes = new DiagramIdMap<DiagramNode>(), nodeOrder: DiagramNode[] = [], edges: DiagramEdge[] = [];
    const semanticStates: Record<string, { Kind: StateKind; ParentID?: string }> = {};
    const transitions: string[] = [], compositeStack: string[] = [], warnings: DiagramFormatDiagnostic[] = [];
    let direction: DiagramLayoutDirection = 'vertical', startSeq = 0, endSeq = 0, edgeSeq = 0;
    const counter = { Count: 0 };

    const ensureState = (id: string, kind: StateKind, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        const canonical = CanonicalDiagramKey(id);
        const existing = nodes.Get(canonical);
        const parentId = compositeStack[compositeStack.length - 1];
        if (existing) {
            if (label !== undefined) existing.Label = label;
            if (kind === 'choice') existing.Kind = 'decision';
            if (kind === 'start' || kind === 'end') existing.Kind = 'start-end';
            const sem = semanticStates[canonical];
            if (sem) {
                if (kind !== 'state') sem.Kind = kind;
                if (!sem.ParentID && parentId && parentId !== canonical) sem.ParentID = parentId;
            }
            return existing;
        }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const pseudo = kind === 'start' || kind === 'end' || kind === 'choice';
        const node: DiagramNode = {
            ID: canonical, PageID: pageId, LayerID: layerId,
            Kind: kind === 'choice' ? 'decision' : kind === 'start' || kind === 'end' ? 'start-end' : 'process',
            Label: label ?? (kind === 'start' ? 'Start' : kind === 'end' ? 'End' : canonical),
            Position: { X: 0, Y: 0 }, Size: { Width: pseudo ? PSEUDO_STATE_SIZE : DEFAULT_STATE_W, Height: pseudo ? PSEUDO_STATE_SIZE : DEFAULT_STATE_H }, Ports: [],
        };
        nodes.Set(canonical, node);
        nodeOrder.push(node);
        semanticStates[canonical] = { Kind: kind, ...(parentId && parentId !== canonical ? { ParentID: parentId } : {}) };
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i]!, text = line.Text, lower = text.toLowerCase();
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (text === '}') {
            if (compositeStack.length === 0) FailFormat('MERMAID_UNMATCHED_CLOSE_BRACE', 'Unexpected "}" outside composite state.', 'mermaid', loc);
            compositeStack.pop();
            continue;
        }
        if (lower.startsWith('direction ')) {
            const d = text.slice(10).trim().toUpperCase();
            direction = d === 'LR' || d === 'RL' ? 'horizontal' : 'vertical';
            continue;
        }
        if (lower.startsWith('note ')) {
            warnings.push({ Code: 'MERMAID_STATE_NOTE_SKIPPED', Message: `State note on line ${line.Line} was omitted.`, Location: loc });
            if (!text.includes(':')) {
                let closed = false;
                while (i + 1 < lines.length) {
                    i++;
                    if (/^end\s+note$/i.test(lines[i]!.Text)) {
                        closed = true;
                        break;
                    }
                }
                if (!closed) {
                    FailFormat('MERMAID_UNCLOSED_NOTE', `Unclosed multi-line state note starting on line ${line.Line}.`, 'mermaid', loc);
                }
            }
            continue;
        }
        if (lower.startsWith('state ')) {
            const rest = text.slice(6).trim();
            if (rest.endsWith('{')) {
                if (compositeStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Composite state nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                const parsed = parseStateAlias(rest.slice(0, -1).trim());
                compositeStack.push(ensureState(parsed.ID, 'composite', parsed.Label, line).ID);
                continue;
            }
            if (rest.includes('<<choice>>')) {
                const parsed = parseStateAlias(rest.replace('<<choice>>', '').trim());
                ensureState(parsed.ID, 'choice', parsed.Label, line);
                continue;
            }
            const parsed = parseStateAlias(rest);
            ensureState(parsed.ID, 'state', parsed.Label, line);
            continue;
        }
        const arrowIdx = text.indexOf('-->');
        if (arrowIdx > 0) {
            const left = text.slice(0, arrowIdx).trim(), after = text.slice(arrowIdx + 3).trim();
            const colon = after.indexOf(':');
            const right = (colon >= 0 ? after.slice(0, colon) : after).trim();
            const label = colon >= 0 ? UnescapeMermaidLabel(after.slice(colon + 1).trim()) : undefined;
            const src = left === '[*]' ? ensureState(`start-${++startSeq}`, 'start', 'Start', line) : ensureState(left, 'state', undefined, line);
            const tgt = right === '[*]' ? ensureState(`end-${++endSeq}`, 'end', 'End', line) : ensureState(right, 'state', undefined, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const edgeId = `transition-${++edgeSeq}`;
            edges.push({ ID: edgeId, PageID: pageId, LayerID: layerId, SourceNodeID: src.ID, TargetNodeID: tgt.ID, ...(label ? { Label: label } : {}), EndMarker: 'arrow' });
            transitions.push(edgeId);
            continue;
        }
        const descColon = text.indexOf(':');
        if (descColon > 0 && !text.slice(0, descColon).trim().includes(' ')) {
            ensureState(text.slice(0, descColon).trim(), 'state', UnescapeMermaidLabel(text.slice(descColon + 1).trim()), line);
            continue;
        }
        FailFormat('MERMAID_STATE_SYNTAX_ERROR', `Unrecognized stateDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (compositeStack.length > 0) FailFormat('MERMAID_UNCLOSED_COMPOSITE_STATE', `Unclosed composite state '${compositeStack[compositeStack.length - 1]}'.`, 'mermaid', { File: fileName });

    const layout = ComputeHierarchicalLayout(nodeOrder, edges, { Direction: direction });
    for (const node of nodeOrder) { const p = layout.Positions.get(node.ID); if (p) node.Position = { X: p.X, Y: p.Y }; }
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-state-${SanitizeExportFileStem(fileName, 'state')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid State Diagram'), Direction: direction, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodeOrder, Edges: edges, Groups: [], SemanticModel: { Kind: 'state', States: semanticStates, Transitions: transitions },
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: warnings, Losses: [] };
}

function parseStateAlias(body: string): { ID: string; Label: string } {
    if (body.startsWith('"')) {
        const close = body.indexOf('"', 1);
        if (close > 0) {
            const label = UnescapeMermaidLabel(body.slice(1, close)), rest = body.slice(close + 1).trim();
            return rest.toLowerCase().startsWith('as ') ? { ID: rest.slice(3).trim(), Label: label } : { ID: label.replace(/[^a-zA-Z0-9_-]/g, '_'), Label: label };
        }
    }
    return { ID: body, Label: body };
}

export function ExportMermaidStateDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const scope = CollectMermaidExportScope(normalized, options, 'state', false, false);
    const { Nodes: pageNodes, Edges: pageEdges, Losses: losses } = scope;
    const stateSem = normalized.SemanticModel?.Kind === 'state' ? normalized.SemanticModel : undefined;
    const symbols = new MermaidSymbolTable(), kindById = new DiagramIdMap<StateKind>(), parentById = new DiagramIdMap<string>(), childrenByParent = new DiagramIdMap<DiagramNode[]>();

    pageNodes.forEach((node, i) => {
        const sem = stateSem?.States[CanonicalDiagramKey(node.ID)];
        const kind: StateKind = sem?.Kind ?? (node.Kind === 'decision' ? 'choice' : node.Kind === 'start-end' ? 'start' : 'state');
        kindById.Set(node.ID, kind);
        if (kind !== 'start' && kind !== 'end') symbols.Allocate(node.ID, 's', i);
        if (sem?.ParentID) {
            parentById.Set(node.ID, sem.ParentID);
            const list = childrenByParent.Get(sem.ParentID) ?? [];
            list.push(node);
            childrenByParent.Set(sem.ParentID, list);
        }
    });

    for (const e of pageEdges) {
        if (
            e.LineStyle === 'dashed' || e.LineStyle === 'dotted' ||
            e.SourceCardinality || e.TargetCardinality ||
            (e.StartMarker && e.StartMarker !== 'none') ||
            (e.EndMarker && e.EndMarker !== 'arrow')
        ) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Transition '${e.ID}' styling or markers were flattened to a plain state transition.`, PageID: scope.PageID, ElementID: e.ID });
        }
    }

    const lines: string[] = ['stateDiagram'];
    if (normalized.Direction === 'horizontal') lines.push('    direction LR');
    const emittedEdges = new Set<string>();
    const ref = (id: string): string => (kindById.Get(id) === 'start' || kindById.Get(id) === 'end' ? '[*]' : symbols.Lookup(id) ?? id);

    const emitScope = (scopeParentId: string | undefined, indent: string): void => {
        const scopeNodes = scopeParentId ? childrenByParent.Get(scopeParentId) ?? [] : pageNodes.filter((n) => !parentById.Has(n.ID));
        const scopeIds = new Set(scopeNodes.map((n) => CanonicalDiagramKey(n.ID)));
        for (const node of scopeNodes) {
            const k = kindById.Get(node.ID);
            if (k === 'start' || k === 'end') continue;
            const sid = symbols.Lookup(node.ID)!;
            if (k === 'composite') {
                lines.push(node.Label && node.Label !== sid ? `${indent}state "${EscapeMermaidLabel(node.Label)}" as ${sid} {` : `${indent}state ${sid} {`);
                emitScope(node.ID, `${indent}    `);
                lines.push(`${indent}}`);
            } else if (k === 'choice') lines.push(`${indent}state ${sid} <<choice>>`);
            else if (node.Label && node.Label !== sid) lines.push(`${indent}state "${EscapeMermaidLabel(node.Label)}" as ${sid}`);
        }
        for (const e of pageEdges) {
            if (emittedEdges.has(e.ID)) continue;
            const inScope = scopeParentId
                ? scopeIds.has(CanonicalDiagramKey(e.SourceNodeID)) && scopeIds.has(CanonicalDiagramKey(e.TargetNodeID))
                : !parentById.Has(e.SourceNodeID) && !parentById.Has(e.TargetNodeID);
            if (!inScope) continue;
            emittedEdges.add(e.ID);
            lines.push(`${indent}${ref(e.SourceNodeID)} --> ${ref(e.TargetNodeID)}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim())}` : ''}`);
        }
    };
    emitScope(undefined, '    ');
    for (const e of pageEdges) {
        if (!emittedEdges.has(e.ID)) lines.push(`    ${ref(e.SourceNodeID)} --> ${ref(e.TargetNodeID)}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim())}` : ''}`);
    }
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'state')}.mmd`,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}
