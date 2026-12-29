/**
 * ReDoS-safe Mermaid `classDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { ComputeHierarchicalLayout } from '../layout.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramClassMember, type DiagramDocument, type DiagramEdge, type DiagramNode } from '../types.js';
import {
    BumpImportedElements, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, SanitizeExportFileStem,
    type DiagramExportOptions, type DiagramExportResult, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import { CollectMermaidExportScope, EscapeMermaidLabel, MermaidSymbolTable, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine } from './mermaid-lexer.js';

type ClassRelationKind = 'association' | 'inheritance' | 'composition';
const CLASS_WIDTH = 220; // Default class box width (px)
const CLASS_BASE_HEIGHT = 76; // Minimum class box height (px)
const CLASS_MEMBER_ROW_HEIGHT = 20; // Vertical allowance (px) per class member row

const CLASS_OPS: ReadonlyArray<{ Token: string; Kind: ClassRelationKind; Reversed: boolean; Dashed: boolean }> = [
    { Token: '<|--', Kind: 'inheritance', Reversed: true, Dashed: false }, { Token: '--|>', Kind: 'inheritance', Reversed: false, Dashed: false },
    { Token: '<|..', Kind: 'inheritance', Reversed: true, Dashed: true }, { Token: '..|>', Kind: 'inheritance', Reversed: false, Dashed: true },
    { Token: '*--', Kind: 'composition', Reversed: false, Dashed: false }, { Token: '--*', Kind: 'composition', Reversed: true, Dashed: false },
    { Token: 'o--', Kind: 'association', Reversed: false, Dashed: false }, { Token: '--o', Kind: 'association', Reversed: true, Dashed: false },
    { Token: '-->', Kind: 'association', Reversed: false, Dashed: false }, { Token: '<--', Kind: 'association', Reversed: true, Dashed: false },
    { Token: '..>', Kind: 'association', Reversed: false, Dashed: true }, { Token: '<..', Kind: 'association', Reversed: true, Dashed: true },
    { Token: '--', Kind: 'association', Reversed: false, Dashed: false }, { Token: '..', Kind: 'association', Reversed: false, Dashed: true },
];

export function ImportMermaidClassDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidClassLines(Lines, Limits, options.FileName);
}

export function ParseMermaidClassLines(lines: readonly MermaidSourceLine[], limits: Readonly<DiagramFormatLimits>, fileName?: string): DiagramImportResult {
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'classDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'classDiagram' header.", 'mermaid', { File: fileName });
    }
    const pageId = 'page-1', layerId = 'layer-1';
    const nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [], edges: DiagramEdge[] = [];
    const classes: Record<string, DiagramClassMember[]> = {}, relationships: Record<string, ClassRelationKind> = {};
    const counter = { Count: 0 };
    let currentClassId: string | null = null, edgeSeq = 0;

    const ensureClass = (rawId: string, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        const canonical = CanonicalDiagramKey(rawId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label) existing.Label = label; return existing; }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: canonical, PageID: pageId, LayerID: layerId, Kind: 'table', Label: label ?? rawId,
            Position: { X: 0, Y: 0 }, Size: { Width: CLASS_WIDTH, Height: CLASS_BASE_HEIGHT }, Ports: [],
        };
        nodeById.Set(canonical, node);
        nodes.push(node);
        classes[canonical] = [];
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i]!, text = line.Text;
        if (currentClassId) {
            if (text === '}') { currentClassId = null; continue; }
            if (!text.startsWith('<<')) { const m = parseClassMemberLine(text); if (m) classes[currentClassId]!.push(m); }
            continue;
        }
        if (text.toLowerCase().startsWith('direction ')) continue;
        if (text.startsWith('class ')) {
            const rest = text.slice(6).trim(), opens = rest.endsWith('{');
            const parsed = parseClassHeader((opens ? rest.slice(0, -1) : rest).trim());
            const node = ensureClass(parsed.ID, parsed.Label, line);
            if (opens) currentClassId = node.ID;
            continue;
        }
        const rel = parseClassRelationship(text);
        if (rel) {
            const left = ensureClass(rel.Left, undefined, line), right = ensureClass(rel.Right, undefined, line);
            BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
            const edgeId = `rel-${++edgeSeq}`;
            edges.push({
                ID: edgeId, PageID: pageId, LayerID: layerId, SourceNodeID: rel.Reversed ? right.ID : left.ID, TargetNodeID: rel.Reversed ? left.ID : right.ID,
                ...(rel.Label ? { Label: rel.Label } : {}), LineStyle: rel.Dashed ? 'dashed' : 'solid',
                StartMarker: rel.Kind === 'composition' ? 'diamond' : 'none', EndMarker: rel.Kind === 'inheritance' ? 'open-triangle' : rel.Kind === 'composition' ? 'none' : 'arrow',
            });
            relationships[edgeId] = rel.Kind;
            continue;
        }
        const colon = text.indexOf(':');
        if (colon > 0 && !text.slice(0, colon).trim().includes(' ')) {
            const node = ensureClass(text.slice(0, colon).trim(), undefined, line);
            const m = parseClassMemberLine(text.slice(colon + 1).trim());
            if (m) classes[node.ID]!.push(m);
            continue;
        }
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unrecognized classDiagram statement on line ${line.Line}.`, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
    }
    if (currentClassId) FailFormat('MERMAID_UNCLOSED_CLASS', `Unclosed class block '${currentClassId}'.`, 'mermaid', { File: fileName });
    for (const n of nodes) n.Size.Height = CLASS_BASE_HEIGHT + (classes[n.ID]?.length ?? 0) * CLASS_MEMBER_ROW_HEIGHT;
    const layout = ComputeHierarchicalLayout(nodes, edges, { Direction: 'vertical' });
    for (const n of nodes) { const p = layout.Positions.get(n.ID); if (p) n.Position = { X: p.X, Y: p.Y }; }

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-class-${SanitizeExportFileStem(fileName, 'class')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Class Diagram'), Direction: 'vertical', DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], SemanticModel: { Kind: 'class', Classes: classes, Relationships: relationships },
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: [], Losses: [] };
}

function parseClassHeader(raw: string): { ID: string; Label?: string } {
    const b = raw.indexOf('[');
    if (b > 0 && raw.endsWith(']')) {
        let lbl = raw.slice(b + 1, -1).trim();
        if (lbl.startsWith('"') && lbl.endsWith('"') && lbl.length >= 2) lbl = lbl.slice(1, -1);
        return { ID: raw.slice(0, b).trim(), Label: UnescapeMermaidLabel(lbl) };
    }
    return { ID: raw.split(/\s+/)[0] ?? raw };
}

function parseClassMemberLine(raw: string): DiagramClassMember | null {
    let text = raw.trim();
    if (!text) return null;
    let vis: '+' | '-' | '#' | '~' | undefined;
    if (text[0] === '+' || text[0] === '-' || text[0] === '#' || text[0] === '~') { vis = text[0]; text = text.slice(1).trim(); }
    if (!text) return null;
    const open = text.indexOf('('), close = open >= 0 ? text.indexOf(')', open) : -1;
    if (open >= 0 && close > open) {
        const ret = text.slice(close + 1).replace(/^:\s*/, '').trim();
        return { Name: text.slice(0, close + 1).trim(), Method: true, ...(ret ? { Type: ret } : {}), ...(vis ? { Visibility: vis } : {}) };
    }
    const colon = text.indexOf(':');
    if (colon > 0) {
        const type = text.slice(colon + 1).trim();
        return { Name: text.slice(0, colon).trim(), Method: false, ...(type ? { Type: type } : {}), ...(vis ? { Visibility: vis } : {}) };
    }
    const parts = text.split(/\s+/);
    return parts.length >= 2
        ? { Name: parts[parts.length - 1]!, Type: parts.slice(0, -1).join(' '), Method: false, ...(vis ? { Visibility: vis } : {}) }
        : { Name: text, Method: false, ...(vis ? { Visibility: vis } : {}) };
}

function parseClassRelationship(text: string): { Left: string; Right: string; Kind: ClassRelationKind; Reversed: boolean; Dashed: boolean; Label?: string } | null {
    const colon = text.indexOf(':');
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    const label = colon >= 0 ? UnescapeMermaidLabel(text.slice(colon + 1).trim()) : undefined;
    for (const op of CLASS_OPS) {
        const idx = head.indexOf(op.Token);
        if (idx <= 0) continue;
        let l = head.slice(0, idx).trim(), r = head.slice(idx + op.Token.length).trim();
        if (l.endsWith('"')) { const o = l.lastIndexOf('"', l.length - 2); if (o > 0) l = l.slice(0, o).trim(); }
        if (r.startsWith('"')) { const c = r.indexOf('"', 1); if (c > 0) r = r.slice(c + 1).trim(); }
        if (l && r && !l.includes(' ') && !r.includes(' ')) return { Left: l, Right: r, Kind: op.Kind, Reversed: op.Reversed, Dashed: op.Dashed, Label: label || undefined };
    }
    return null;
}

export function ExportMermaidClassDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const scope = CollectMermaidExportScope(normalized, options, 'class', false, false);
    const { Nodes: pageNodes, Edges: pageEdges, Losses: losses } = scope;
    const sem = normalized.SemanticModel?.Kind === 'class' ? normalized.SemanticModel : undefined;
    const symbols = new MermaidSymbolTable();
    pageNodes.forEach((n, i) => symbols.Allocate(n.ID, 'C', i));

    const lines: string[] = ['classDiagram'];
    for (const n of pageNodes) {
        const cid = symbols.Lookup(n.ID)!, members = sem?.Classes[CanonicalDiagramKey(n.ID)] ?? [];
        const labelSuffix = n.Label && n.Label !== cid ? `["${EscapeMermaidLabel(n.Label)}"]` : '';
        if (members.length === 0) { lines.push(`    class ${cid}${labelSuffix}`); continue; }
        lines.push(`    class ${cid}${labelSuffix} {`);
        for (const m of members) {
            const vis = m.Visibility ?? '';
            lines.push(m.Method ? `        ${vis}${m.Name.includes('(') ? m.Name : `${m.Name}()`}${m.Type ? ` ${m.Type}` : ''}` : `        ${vis}${m.Type ? `${m.Type} ` : ''}${m.Name}`);
        }
        lines.push('    }');
    }
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        const explicitKind = sem?.Relationships[CanonicalDiagramKey(e.ID)];
        const isAggregation = !explicitKind && (e.StartMarker === 'open-diamond' || e.EndMarker === 'open-diamond');
        const kind = explicitKind ?? (e.EndMarker === 'open-triangle' || e.EndMarker === 'triangle' ? 'inheritance' : e.StartMarker === 'diamond' || e.EndMarker === 'diamond' ? 'composition' : 'association');
        if (e.SourceCardinality || e.TargetCardinality || e.LineStyle === 'dotted' || e.EndMarker === 'circle' || e.EndMarker === 'crow-foot' || e.StartMarker === 'circle' || e.StartMarker === 'crow-foot') {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Class relationship '${e.ID}' markers or line style were flattened.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const dashed = e.LineStyle === 'dashed' || e.LineStyle === 'dotted';
        const op = isAggregation ? 'o--' : kind === 'inheritance' ? (dashed ? '..|>' : '--|>') : kind === 'composition' ? '*--' : dashed ? '..>' : '-->';
        lines.push(`    ${src} ${op} ${tgt}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim())}` : ''}`);
    }
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'class')}.mmd`,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}
