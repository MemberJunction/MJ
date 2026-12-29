/**
 * ReDoS-safe Mermaid `classDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramClassMember, type DiagramDocument,
    type DiagramEdge, type DiagramMarkerKind, type DiagramNode,
} from '../types.js';
import {
    AssertFormatNotAborted, BumpImportedElements, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, FormatIdAllocator,
    SanitizeExportFileStem, type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    ApplyBoundedMermaidLayout, AssertGeneratedMermaidSafe, CollectMermaidExportScope, EscapeMermaidLabel,
    MermaidSymbolTable, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine,
} from './mermaid-lexer.js';

type ClassRelationKind = 'association' | 'inheritance' | 'composition';
const CLASS_WIDTH = 220; // Default class box width (px)
const CLASS_BASE_HEIGHT = 76; // Minimum class box height (px)
const CLASS_MEMBER_ROW_HEIGHT = 20; // Vertical allowance (px) per class member row

interface ClassOpDef {
    Token: string;
    Kind: ClassRelationKind;
    Reversed: boolean;
    Dashed: boolean;
    Aggregation?: boolean;
    Undirected?: boolean;
    StartsWithO?: boolean;
    EndsWithO?: boolean;
}

const CLASS_OPS: ReadonlyArray<ClassOpDef> = [
    { Token: '<|--', Kind: 'inheritance', Reversed: true, Dashed: false },
    { Token: '--|>', Kind: 'inheritance', Reversed: false, Dashed: false },
    { Token: '<|..', Kind: 'inheritance', Reversed: true, Dashed: true },
    { Token: '..|>', Kind: 'inheritance', Reversed: false, Dashed: true },
    { Token: '*--', Kind: 'composition', Reversed: false, Dashed: false },
    { Token: '--*', Kind: 'composition', Reversed: true, Dashed: false },
    { Token: '*..', Kind: 'composition', Reversed: false, Dashed: true },
    { Token: '..*', Kind: 'composition', Reversed: true, Dashed: true },
    { Token: 'o--', Kind: 'association', Reversed: false, Dashed: false, Aggregation: true, StartsWithO: true },
    { Token: '--o', Kind: 'association', Reversed: true, Dashed: false, Aggregation: true, EndsWithO: true },
    { Token: 'o..', Kind: 'association', Reversed: false, Dashed: true, Aggregation: true, StartsWithO: true },
    { Token: '..o', Kind: 'association', Reversed: true, Dashed: true, Aggregation: true, EndsWithO: true },
    { Token: '-->', Kind: 'association', Reversed: false, Dashed: false },
    { Token: '<--', Kind: 'association', Reversed: true, Dashed: false },
    { Token: '..>', Kind: 'association', Reversed: false, Dashed: true },
    { Token: '<..', Kind: 'association', Reversed: true, Dashed: true },
    { Token: '--', Kind: 'association', Reversed: false, Dashed: false, Undirected: true },
    { Token: '..', Kind: 'association', Reversed: false, Dashed: true, Undirected: true },
];

const CARDINALITY_TO_CLASS_MULT: Record<DiagramCardinality, string> = {
    one: '1',
    'zero-or-one': '0..1',
    'zero-or-many': '0..*',
    'one-or-many': '1..*',
};

export function ImportMermaidClassDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidClassLines(Lines, Limits, options.FileName, options.Signal);
}

export function ParseMermaidClassLines(
    lines: readonly MermaidSourceLine[],
    limits: Readonly<DiagramFormatLimits>,
    fileName?: string,
    signal?: DiagramAbortSignalLike,
): DiagramImportResult {
    AssertFormatNotAborted(signal, 'mermaid');
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'classDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'classDiagram' header.", 'mermaid', { File: fileName });
    }
    const nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [];
    const pendingEdges: Array<{ Edge: DiagramEdge; Kind: ClassRelationKind; MultiplicityLosses: Array<{ Raw: string; Loc: { File?: string; Line: number; Column: number } }> }> = [];
    const classes: Record<string, DiagramClassMember[]> = {}, relationships: Record<string, ClassRelationKind> = {};
    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const counter = { Count: 0 };
    let currentClassId: string | null = null;

    const ensureClass = (rawId: string, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        const canonical = CanonicalDiagramKey(rawId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label) existing.Label = label; return existing; }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: canonical, PageID: '', LayerID: '', Kind: 'table', Label: label ?? rawId,
            Position: { X: 0, Y: 0 }, Size: { Width: CLASS_WIDTH, Height: CLASS_BASE_HEIGHT }, Ports: [],
        };
        nodeById.Set(canonical, node);
        nodes.push(node);
        classes[canonical] = [];
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const line = lines[i]!, text = line.Text;
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (currentClassId) {
            if (text === '}') { currentClassId = null; continue; }
            if (text.startsWith('<<') && text.endsWith('>>')) {
                losses.push({
                    Code: 'MERMAID_CLASS_STEREOTYPE_OMITTED',
                    Message: `Class stereotype '${text}' on '${currentClassId}' cannot be stored in the class semantic model and was omitted.`,
                    ElementID: currentClassId,
                    Location: loc,
                });
                continue;
            }
            const m = parseClassMemberLine(text);
            if (m) classes[currentClassId]!.push(m);
            continue;
        }
        if (text.toLowerCase().startsWith('direction ')) continue;
        if (text.startsWith('<<')) {
            const close = text.indexOf('>>');
            if (close > 2) {
                const stereo = text.slice(0, close + 2);
                const targetName = text.slice(close + 2).trim();
                const validTarget = targetName ? readClassIdentifier(targetName, 0) : null;
                if (validTarget && validTarget.NextIndex === targetName.length) {
                    const node = ensureClass(validTarget.Value, undefined, line);
                    losses.push({
                        Code: 'MERMAID_CLASS_STEREOTYPE_OMITTED',
                        Message: `Class stereotype '${stereo}' on '${node.ID}' cannot be stored in the class semantic model and was omitted.`,
                        ElementID: node.ID,
                        Location: loc,
                    });
                    continue;
                }
            }
        }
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
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const rawSrcMult = rel.Reversed ? rel.RightMultiplicity : rel.LeftMultiplicity;
            const rawTgtMult = rel.Reversed ? rel.LeftMultiplicity : rel.RightMultiplicity;
            const srcCard = rawSrcMult !== undefined ? mapClassMultiplicityToCardinality(rawSrcMult) : undefined;
            const tgtCard = rawTgtMult !== undefined ? mapClassMultiplicityToCardinality(rawTgtMult) : undefined;
            const multLosses: Array<{ Raw: string; Loc: { File?: string; Line: number; Column: number } }> = [];
            if (rawSrcMult !== undefined && !srcCard) multLosses.push({ Raw: rawSrcMult, Loc: loc });
            if (rawTgtMult !== undefined && !tgtCard) multLosses.push({ Raw: rawTgtMult, Loc: loc });
            const startMarker: DiagramMarkerKind = rel.Aggregation ? 'open-diamond' : rel.Kind === 'composition' ? 'diamond' : 'none';
            const endMarker: DiagramMarkerKind = rel.Kind === 'inheritance'
                ? 'open-triangle'
                : rel.Kind === 'composition' || rel.Aggregation || rel.Undirected
                    ? 'none'
                    : 'arrow';
            const edge: DiagramEdge = {
                ID: '', PageID: '', LayerID: '', SourceNodeID: rel.Reversed ? right.ID : left.ID, TargetNodeID: rel.Reversed ? left.ID : right.ID,
                ...(rel.Label ? { Label: rel.Label } : {}), LineStyle: rel.Dashed ? 'dashed' : 'solid',
                StartMarker: startMarker, EndMarker: endMarker,
                ...(srcCard ? { SourceCardinality: srcCard } : {}),
                ...(tgtCard ? { TargetCardinality: tgtCard } : {}),
            };
            pendingEdges.push({ Edge: edge, Kind: rel.Kind, MultiplicityLosses: multLosses });
            continue;
        }
        const colon = text.indexOf(':');
        if (colon > 0 && !text.slice(0, colon).trim().includes(' ')) {
            const node = ensureClass(text.slice(0, colon).trim(), undefined, line);
            const m = parseClassMemberLine(text.slice(colon + 1).trim());
            if (m) classes[node.ID]!.push(m);
            continue;
        }
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unrecognized classDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (currentClassId) FailFormat('MERMAID_UNCLOSED_CLASS', `Unclosed class block '${currentClassId}'.`, 'mermaid', { File: fileName });

    const idAlloc = new FormatIdAllocator();
    for (const n of nodes) idAlloc.Reserve(n.ID);
    const pageId = idAlloc.Allocate('page-1', 'page');
    const layerId = idAlloc.Allocate('layer-1', 'layer');
    for (const n of nodes) {
        n.PageID = pageId;
        n.LayerID = layerId;
        n.Size.Height = CLASS_BASE_HEIGHT + (classes[n.ID]?.length ?? 0) * CLASS_MEMBER_ROW_HEIGHT;
    }
    for (const loss of losses) loss.PageID = pageId;
    const edges: DiagramEdge[] = pendingEdges.map((pe, idx) => {
        const edgeId = idAlloc.Allocate(`rel-${idx + 1}`, 'rel');
        pe.Edge.ID = edgeId;
        pe.Edge.PageID = pageId;
        pe.Edge.LayerID = layerId;
        relationships[edgeId] = pe.Kind;
        for (const ml of pe.MultiplicityLosses) {
            losses.push({
                Code: 'MERMAID_CLASS_MULTIPLICITY_DROPPED',
                Message: `Class multiplicity '${ml.Raw}' on '${edgeId}' cannot be mapped to a standard cardinality and was omitted.`,
                PageID: pageId,
                ElementID: edgeId,
                Location: ml.Loc,
            });
        }
        return pe.Edge;
    });
    ApplyBoundedMermaidLayout(nodes, edges, 'vertical', limits, warnings, signal);

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-class-${SanitizeExportFileStem(fileName, 'class')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Class Diagram'), Direction: 'vertical', DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], SemanticModel: { Kind: 'class', Classes: classes, Relationships: relationships },
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: warnings, Losses: losses };
}

function mapClassMultiplicityToCardinality(raw: string): DiagramCardinality | undefined {
    const clean = raw.trim().toLowerCase().replace(/\s+/g, '');
    if (clean === '1' || clean === '1..1') return 'one';
    if (clean === '0..1') return 'zero-or-one';
    if (clean === '*' || clean === '0..*' || clean === '0..n') return 'zero-or-many';
    if (clean === '1..*' || clean === '1..n') return 'one-or-many';
    return undefined;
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

interface ParsedClassRelation {
    Left: string;
    Right: string;
    Kind: ClassRelationKind;
    Reversed: boolean;
    Dashed: boolean;
    Aggregation: boolean;
    Undirected: boolean;
    LeftMultiplicity?: string;
    RightMultiplicity?: string;
    Label?: string;
}

function parseClassRelationship(text: string): ParsedClassRelation | null {
    const colon = findUnquotedChar(text, ':');
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    const label = colon >= 0 ? UnescapeMermaidLabel(text.slice(colon + 1).trim()) : undefined;
    const leftId = readClassIdentifier(head, 0);
    if (!leftId) return null;

    let pos = skipClassSpaces(head, leftId.NextIndex);
    let hadBoundaryBeforeOp = pos > leftId.NextIndex;
    let leftMultiplicity: string | undefined;
    if (head[pos] === '"') {
        const q = readClassQuoted(head, pos);
        if (!q) return null;
        leftMultiplicity = q.Value;
        pos = skipClassSpaces(head, q.NextIndex);
        hadBoundaryBeforeOp = true;
    }

    let matchedOp: ClassOpDef | null = null;
    for (const op of CLASS_OPS) {
        if (!head.startsWith(op.Token, pos)) continue;
        if (op.StartsWithO && !hadBoundaryBeforeOp) continue;
        if (op.EndsWithO) {
            const after = head[pos + op.Token.length];
            if (after !== undefined && after !== ' ' && after !== '\t' && after !== '"') continue;
        }
        matchedOp = op;
        break;
    }
    if (!matchedOp) return null;
    pos = skipClassSpaces(head, pos + matchedOp.Token.length);

    let rightMultiplicity: string | undefined;
    if (head[pos] === '"') {
        const q = readClassQuoted(head, pos);
        if (!q) return null;
        rightMultiplicity = q.Value;
        pos = skipClassSpaces(head, q.NextIndex);
    }

    const rightId = readClassIdentifier(head, pos);
    if (!rightId) return null;
    pos = skipClassSpaces(head, rightId.NextIndex);
    if (pos !== head.length) return null;

    return {
        Left: leftId.Value,
        Right: rightId.Value,
        Kind: matchedOp.Kind,
        Reversed: matchedOp.Reversed,
        Dashed: matchedOp.Dashed,
        Aggregation: matchedOp.Aggregation === true,
        Undirected: matchedOp.Undirected === true,
        ...(leftMultiplicity !== undefined ? { LeftMultiplicity: leftMultiplicity } : {}),
        ...(rightMultiplicity !== undefined ? { RightMultiplicity: rightMultiplicity } : {}),
        ...(label ? { Label: label } : {}),
    };
}

function readClassIdentifier(text: string, start: number): { Value: string; NextIndex: number } | null {
    if (start >= text.length) return null;
    const first = text.charCodeAt(start);
    const isStart = (first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95;
    if (!isStart) return null;
    let end = start + 1;
    while (end < text.length) {
        const c = text.charCodeAt(end);
        if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95) {
            end++;
            continue;
        }
        if (c === 45 && end + 1 < text.length) {
            const next = text.charCodeAt(end + 1);
            if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122) || (next >= 48 && next <= 57) || next === 95) {
                end++;
                continue;
            }
        }
        break;
    }
    return { Value: text.slice(start, end), NextIndex: end };
}

function readClassQuoted(text: string, start: number): { Value: string; NextIndex: number } | null {
    if (text[start] !== '"') return null;
    for (let i = start + 1; i < text.length; i++) {
        if (text[i] === '"' && text[i - 1] !== '\\') {
            return { Value: text.slice(start + 1, i), NextIndex: i + 1 };
        }
    }
    return null;
}

function skipClassSpaces(text: string, pos: number): number {
    while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++;
    return pos;
}

function findUnquotedChar(text: string, target: string): number {
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === '"' && text[i - 1] !== '\\') { inQuotes = !inQuotes; continue; }
        if (!inQuotes && ch === target) return i;
    }
    return -1;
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
            const safeName = sanitizeClassMemberName(m.Name, m.Method === true);
            const safeType = m.Type !== undefined ? sanitizeClassMemberType(m.Type) : { Value: '', Changed: false };
            if (safeName.Changed || safeType.Changed) {
                losses.push({
                    Code: 'MERMAID_CLASS_MEMBER_SANITIZED',
                    Message: `Class member on '${n.ID}' contained control or structural characters that were sanitized on export.`,
                    PageID: scope.PageID,
                    ElementID: n.ID,
                });
            }
            const emittedName = m.Method ? (safeName.Value.includes('(') ? safeName.Value : `${safeName.Value}()`) : safeName.Value;
            lines.push(m.Method
                ? `        ${vis}${emittedName}${safeType.Value ? ` ${safeType.Value}` : ''}`
                : `        ${vis}${safeType.Value ? `${safeType.Value} ` : ''}${emittedName}`);
        }
        lines.push('    }');
    }
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        const explicitKind = sem?.Relationships[CanonicalDiagramKey(e.ID)];
        const isStartAgg = (explicitKind === undefined || explicitKind === 'association') && e.StartMarker === 'open-diamond';
        const isEndAgg = !isStartAgg && (explicitKind === undefined || explicitKind === 'association') && e.EndMarker === 'open-diamond';
        const kind = explicitKind ?? (e.EndMarker === 'open-triangle' || e.EndMarker === 'triangle' ? 'inheritance' : e.StartMarker === 'diamond' || e.EndMarker === 'diamond' ? 'composition' : 'association');
        if (e.LineStyle === 'dotted' || e.EndMarker === 'circle' || e.EndMarker === 'crow-foot' || e.StartMarker === 'circle' || e.StartMarker === 'crow-foot') {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Class relationship '${e.ID}' markers or line style were flattened.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const dashed = e.LineStyle === 'dashed' || e.LineStyle === 'dotted';
        const op = isStartAgg
            ? (dashed ? 'o..' : 'o--')
            : isEndAgg
                ? (dashed ? '..o' : '--o')
                : kind === 'inheritance'
                    ? (dashed ? '..|>' : '--|>')
                    : kind === 'composition'
                        ? (e.EndMarker === 'diamond' && e.StartMarker !== 'diamond' ? (dashed ? '..*' : '--*') : (dashed ? '*..' : '*--'))
                        : e.EndMarker === 'none' && (!e.StartMarker || e.StartMarker === 'none')
                            ? (dashed ? '..' : '--')
                            : dashed ? '..>' : '-->';
        const srcMult = e.SourceCardinality ? ` "${CARDINALITY_TO_CLASS_MULT[e.SourceCardinality]}"` : '';
        const tgtMult = e.TargetCardinality ? ` "${CARDINALITY_TO_CLASS_MULT[e.TargetCardinality]}"` : '';
        lines.push(`    ${src}${srcMult} ${op}${tgtMult} ${tgt}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim())}` : ''}`);
    }
    const fileName = `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'class')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}

function sanitizeClassMemberType(raw: string): { Value: string; Changed: boolean } {
    const cleaned = raw
        .replace(/[\x00-\x1f\x7f{}<>"'`;%|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return { Value: cleaned, Changed: cleaned !== raw };
}

function sanitizeClassMemberName(raw: string, isMethod: boolean): { Value: string; Changed: boolean } {
    const stripped = raw
        .replace(/[\x00-\x1f\x7f{}<>"'`;%|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const cleaned = isMethod ? stripped : stripped.replace(/[\s()]+/g, '_');
    const finalVal = cleaned || 'member';
    return { Value: finalVal, Changed: finalVal !== raw };
}
