/**
 * ReDoS-safe Mermaid `classDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramClassMember, type DiagramDocument,
    type DiagramEdge, type DiagramLayoutDirection, type DiagramMarkerKind, type DiagramNode,
} from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements, EncodeDiagramUtf8,
    EnforceStrictExport, FailFormat, FormatIdAllocator, NormalizeImportedDocument, ResolveExportFileStem,
    SanitizeExportFileStem, type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramFormatLocation, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    ApplyBoundedMermaidLayout, AssertGeneratedMermaidSafe, CollectMermaidExportScope, EscapeMermaidLabel,
    MermaidSymbolTable, ResolveMermaidDirectionToken, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine,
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
    let direction: DiagramLayoutDirection = 'vertical';
    let currentClassId: string | null = null;
    const namespaceStack: string[] = [];

    const ensureClass = (rawId: string, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        AssertSafeFormatIdentifier(rawId, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column }, 'MERMAID_FORBIDDEN_IDENTIFIER');
        const canonical = CanonicalDiagramKey(rawId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label !== undefined) existing.Label = label; return existing; }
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
            applyClassBodyItem(currentClassId, text, loc, classes, losses);
            continue;
        }
        if (text === '}') {
            if (namespaceStack.length === 0) FailFormat('MERMAID_UNMATCHED_CLOSE_BRACE', 'Unexpected "}" outside class or namespace block.', 'mermaid', loc);
            namespaceStack.pop();
            continue;
        }
        const lower = text.toLowerCase();
        if (lower.startsWith('direction ') || lower.startsWith('direction\t')) {
            direction = ResolveMermaidDirectionToken(text.slice('direction'.length), 'Class diagram', loc, losses, 'vertical');
            continue;
        }
        if (lower.startsWith('namespace ') || lower.startsWith('namespace\t')) {
            const ns = parseClassNamespaceHeader(text.slice('namespace'.length).trim(), loc);
            losses.push({
                Code: 'MERMAID_CLASS_NAMESPACE_FLATTENED',
                Message: `Class namespace '${ns.Name}' cannot be stored in the class semantic model and was flattened.`,
                Location: loc,
            });
            if (ns.OpensBlock) {
                if (namespaceStack.length >= limits.MermaidMaxNestingDepth) {
                    FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Class namespace nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                }
                namespaceStack.push(ns.Name);
            } else if (ns.InlineBody) {
                for (const item of splitInlineClassBody(ns.InlineBody)) {
                    if (item === 'class' || item.startsWith('class ') || item.startsWith('class\t')) {
                        const parsed = parseClassHeader(item.slice(5).trim(), loc);
                        const node = ensureClass(parsed.ID, parsed.Label, line);
                        emitClassHeaderLosses(parsed, node.ID, loc, losses);
                        if (parsed.InlineBody !== undefined) {
                            for (const memberItem of splitInlineClassBody(parsed.InlineBody)) {
                                applyClassBodyItem(node.ID, memberItem, loc, classes, losses);
                            }
                        }
                    } else {
                        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unsupported inline namespace item '${item}' on line ${line.Line}.`, 'mermaid', loc);
                    }
                }
            }
            continue;
        }
        if (lower.startsWith('note ') || lower.startsWith('note\t')) {
            validateClassNoteStatement(text.slice(4).trim(), loc);
            losses.push({
                Code: 'MERMAID_CLASS_NOTE_OMITTED',
                Message: `Class diagram note on line ${line.Line} cannot be represented in the class semantic model and was omitted.`,
                Location: loc,
            });
            continue;
        }
        if (text.startsWith('<<')) {
            const close = text.indexOf('>>');
            if (close > 2) {
                const stereo = text.slice(0, close + 2);
                const targetName = text.slice(close + 2).trim();
                const validTarget = targetName ? readClassIdentifier(targetName, 0) : null;
                if (validTarget) {
                    const gen = readOptionalClassGeneric(targetName, validTarget.NextIndex);
                    const afterPos = gen ? gen.NextIndex : validTarget.NextIndex;
                    if (afterPos === targetName.length) {
                        const node = ensureClass(validTarget.Value, undefined, line);
                        if (gen) {
                            losses.push({
                                Code: 'MERMAID_CLASS_GENERIC_FLATTENED',
                                Message: `Generic type parameter '${gen.Generic}' on class '${node.ID}' cannot be stored in the class semantic model and was omitted.`,
                                ElementID: node.ID,
                                Location: loc,
                            });
                        }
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
        }
        if (text === 'class' || text.startsWith('class ') || text.startsWith('class\t')) {
            const parsed = parseClassHeader(text.slice(5).trim(), loc);
            const node = ensureClass(parsed.ID, parsed.Label, line);
            emitClassHeaderLosses(parsed, node.ID, loc, losses);
            if (parsed.InlineBody !== undefined) {
                for (const item of splitInlineClassBody(parsed.InlineBody)) {
                    applyClassBodyItem(node.ID, item, loc, classes, losses);
                }
            } else if (parsed.OpensBlock) {
                currentClassId = node.ID;
            }
            continue;
        }
        const rel = parseClassRelationship(text);
        if (rel) {
            const left = ensureClass(rel.Left, undefined, line), right = ensureClass(rel.Right, undefined, line);
            if (rel.LeftGeneric) {
                losses.push({
                    Code: 'MERMAID_CLASS_GENERIC_FLATTENED',
                    Message: `Generic type parameter '${rel.LeftGeneric}' on class '${left.ID}' cannot be stored in the class semantic model and was omitted.`,
                    ElementID: left.ID,
                    Location: loc,
                });
            }
            if (rel.RightGeneric) {
                losses.push({
                    Code: 'MERMAID_CLASS_GENERIC_FLATTENED',
                    Message: `Generic type parameter '${rel.RightGeneric}' on class '${right.ID}' cannot be stored in the class semantic model and was omitted.`,
                    ElementID: right.ID,
                    Location: loc,
                });
            }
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
        if (colon > 0 && text[colon + 1] !== ':') {
            const left = text.slice(0, colon).trim();
            const validId = readClassIdentifier(left, 0);
            if (validId) {
                const gen = readOptionalClassGeneric(left, validId.NextIndex);
                const afterPos = gen ? gen.NextIndex : validId.NextIndex;
                if (afterPos === left.length) {
                    const node = ensureClass(validId.Value, undefined, line);
                    if (gen) {
                        losses.push({
                            Code: 'MERMAID_CLASS_GENERIC_FLATTENED',
                            Message: `Generic type parameter '${gen.Generic}' on class '${node.ID}' cannot be stored in the class semantic model and was omitted.`,
                            ElementID: node.ID,
                            Location: loc,
                        });
                    }
                    const m = parseClassMemberLine(text.slice(colon + 1).trim());
                    if (m) classes[node.ID]!.push(m);
                    continue;
                }
            }
        }
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unrecognized classDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (currentClassId) FailFormat('MERMAID_UNCLOSED_CLASS', `Unclosed class block '${currentClassId}'.`, 'mermaid', { File: fileName });
    if (namespaceStack.length > 0) FailFormat('MERMAID_UNCLOSED_NAMESPACE', `Unclosed namespace block '${namespaceStack[namespaceStack.length - 1]}'.`, 'mermaid', { File: fileName });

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
    ApplyBoundedMermaidLayout(nodes, edges, direction, limits, warnings, signal);

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-class-${SanitizeExportFileStem(fileName, 'class')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Class Diagram'), Direction: direction, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], SemanticModel: { Kind: 'class', Classes: classes, Relationships: relationships },
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: warnings, Losses: losses };
}

interface ParsedClassHeader {
    ID: string;
    Generic?: string;
    Label?: string;
    Styles: string[];
    OpensBlock: boolean;
    InlineBody?: string;
}

function emitClassHeaderLosses(
    parsed: ParsedClassHeader,
    nodeId: string,
    loc: DiagramFormatLocation,
    losses: DiagramFormatDiagnostic[],
): void {
    if (parsed.Generic) {
        losses.push({
            Code: 'MERMAID_CLASS_GENERIC_FLATTENED',
            Message: `Generic type parameter '${parsed.Generic}' on class '${nodeId}' cannot be stored in the class semantic model and was omitted.`,
            ElementID: nodeId,
            Location: loc,
        });
    }
    for (const styleName of parsed.Styles) {
        losses.push({
            Code: 'MERMAID_CLASS_STYLE_OMITTED',
            Message: `Class style suffix ':::${styleName}' on '${nodeId}' cannot be represented and was omitted.`,
            ElementID: nodeId,
            Location: loc,
        });
    }
}

function parseClassNamespaceHeader(
    raw: string,
    loc: DiagramFormatLocation,
): { Name: string; OpensBlock: boolean; InlineBody?: string } {
    const braceIdx = raw.indexOf('{');
    if (braceIdx <= 0) {
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Expected '{' in namespace declaration 'namespace ${raw}'.`, 'mermaid', loc);
    }
    const name = raw.slice(0, braceIdx).trim();
    if (!name || !/^[\p{L}_][\p{L}\p{N}_.-]*$/u.test(name)) {
        FailFormat('MERMAID_INVALID_CLASS_ID', `Invalid namespace identifier '${name}'.`, 'mermaid', loc);
    }
    const afterBrace = raw.slice(braceIdx + 1).trim();
    if (!afterBrace) return { Name: name, OpensBlock: true };
    if (afterBrace.endsWith('}')) {
        return { Name: name, OpensBlock: false, InlineBody: afterBrace.slice(0, -1).trim() };
    }
    FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unexpected trailing text after '{' in namespace '${name}'.`, 'mermaid', loc);
}

function validateClassNoteStatement(rest: string, loc: DiagramFormatLocation): void {
    let cursor = 0;
    if (rest.toLowerCase().startsWith('for ') || rest.toLowerCase().startsWith('for\t')) {
        cursor = skipClassSpaces(rest, 3);
        const target = readClassIdentifier(rest, cursor);
        if (!target) FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Expected class identifier after 'note for' in 'note ${rest}'.`, 'mermaid', loc);
        cursor = target.NextIndex;
        const gen = readOptionalClassGeneric(rest, cursor);
        if (gen) cursor = gen.NextIndex;
        cursor = skipClassSpaces(rest, cursor);
    }
    if (rest[cursor] !== '"') {
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Expected quoted text in class note 'note ${rest}'.`, 'mermaid', loc);
    }
    const quoted = readClassQuoted(rest, cursor);
    if (!quoted) {
        FailFormat('MERMAID_UNTERMINATED_STRING', 'Unterminated quoted class note text.', 'mermaid', loc);
    }
    if (skipClassSpaces(rest, quoted.NextIndex) !== rest.length) {
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unexpected trailing text after class note 'note ${rest}'.`, 'mermaid', loc);
    }
}

function readOptionalClassGeneric(text: string, pos: number): { Generic: string; NextIndex: number } | null {
    if (text[pos] !== '~') return null;
    const close = text.indexOf('~', pos + 1);
    if (close <= pos + 1) return null;
    return { Generic: text.slice(pos, close + 1), NextIndex: close + 1 };
}

function applyClassBodyItem(
    classId: string,
    rawItem: string,
    loc: DiagramFormatLocation,
    classes: Record<string, DiagramClassMember[]>,
    losses: DiagramFormatDiagnostic[],
): void {
    const text = rawItem.trim();
    if (!text) return;
    if (text.startsWith('<<') && text.endsWith('>>')) {
        losses.push({
            Code: 'MERMAID_CLASS_STEREOTYPE_OMITTED',
            Message: `Class stereotype '${text}' on '${classId}' cannot be stored in the class semantic model and was omitted.`,
            ElementID: classId,
            Location: loc,
        });
        return;
    }
    const member = parseClassMemberLine(text);
    if (member) classes[classId]!.push(member);
}

function splitInlineClassBody(body: string): string[] {
    const items: string[] = [];
    let start = 0, inQ = false;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i]!;
        if (ch === '"') { inQ = !inQ; continue; }
        if (!inQ && ch === ';') {
            const slice = body.slice(start, i).trim();
            if (slice) items.push(slice);
            start = i + 1;
        }
    }
    const tail = body.slice(start).trim();
    if (tail) items.push(tail);
    return items;
}

function mapClassMultiplicityToCardinality(raw: string): DiagramCardinality | undefined {
    const clean = raw.trim().toLowerCase().replace(/\s+/g, '');
    if (clean === '1' || clean === '1..1') return 'one';
    if (clean === '0..1') return 'zero-or-one';
    if (clean === '*' || clean === '0..*' || clean === '0..n') return 'zero-or-many';
    if (clean === '1..*' || clean === '1..n') return 'one-or-many';
    return undefined;
}

function parseClassHeader(raw: string, loc: DiagramFormatLocation): ParsedClassHeader {
    const idMatch = readClassIdentifier(raw, 0);
    if (!idMatch) {
        FailFormat('MERMAID_INVALID_CLASS_ID', `Expected a valid class identifier in 'class ${raw}'.`, 'mermaid', loc);
    }
    AssertSafeFormatIdentifier(idMatch.Value, 'mermaid', loc, 'MERMAID_FORBIDDEN_IDENTIFIER');
    let pos = idMatch.NextIndex;
    const genericMatch = readOptionalClassGeneric(raw, pos);
    const generic = genericMatch?.Generic;
    if (genericMatch) pos = genericMatch.NextIndex;
    let label: string | undefined;
    const styles: string[] = [];

    const consumeStyles = (): void => {
        while (raw.startsWith(':::', pos)) {
            const styleId = readClassIdentifier(raw, pos + 3);
            if (!styleId) {
                FailFormat('MERMAID_INVALID_CLASS_SUFFIX', `Expected style class name after ':::' in 'class ${raw}'.`, 'mermaid', loc);
            }
            styles.push(styleId.Value);
            pos = styleId.NextIndex;
        }
    };

    consumeStyles();
    if (raw[pos] === '[') {
        let close = -1, inQ = false;
        for (let i = pos + 1; i < raw.length; i++) {
            const ch = raw[i]!;
            if (ch === '"') inQ = !inQ;
            else if (ch === ']' && !inQ) { close = i; break; }
        }
        if (close < 0) {
            FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unclosed label bracket in 'class ${raw}'.`, 'mermaid', loc);
        }
        let lbl = raw.slice(pos + 1, close).trim();
        if (lbl.startsWith('"') && lbl.endsWith('"') && lbl.length >= 2) lbl = lbl.slice(1, -1);
        label = UnescapeMermaidLabel(lbl);
        pos = close + 1;
        consumeStyles();
    }

    pos = skipClassSpaces(raw, pos);
    if (pos === raw.length) {
        return {
            ID: idMatch.Value,
            ...(generic ? { Generic: generic } : {}),
            ...(label !== undefined ? { Label: label } : {}),
            Styles: styles,
            OpensBlock: false,
        };
    }
    if (raw[pos] === '{') {
        const afterBrace = skipClassSpaces(raw, pos + 1);
        if (afterBrace === raw.length) {
            return {
                ID: idMatch.Value,
                ...(generic ? { Generic: generic } : {}),
                ...(label !== undefined ? { Label: label } : {}),
                Styles: styles,
                OpensBlock: true,
            };
        }
        if (raw.endsWith('}')) {
            const inlineBody = raw.slice(afterBrace, -1).trim();
            if (inlineBody.includes('{') || inlineBody.includes('}')) {
                FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Nested or stray braces inside single-line class body '${raw}'.`, 'mermaid', loc);
            }
            return {
                ID: idMatch.Value,
                ...(generic ? { Generic: generic } : {}),
                ...(label !== undefined ? { Label: label } : {}),
                Styles: styles,
                OpensBlock: false,
                InlineBody: inlineBody,
            };
        }
        FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unexpected trailing text after '{' in class header '${raw}'.`, 'mermaid', loc);
    }
    FailFormat('MERMAID_CLASS_SYNTAX_ERROR', `Unexpected trailing text '${raw.slice(pos)}' in class declaration.`, 'mermaid', loc);
}

function findMatchingCloseParen(text: string, openIdx: number): number {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function parseClassMemberLine(raw: string): DiagramClassMember | null {
    let text = raw.trim();
    if (!text) return null;
    let vis: '+' | '-' | '#' | '~' | undefined;
    if (text[0] === '+' || text[0] === '-' || text[0] === '#' || text[0] === '~') { vis = text[0]; text = text.slice(1).trim(); }
    if (!text) return null;
    const colon = text.indexOf(':');
    const open = text.indexOf('(');
    // UML `name : type` syntax (e.g. `amount : decimal(10,2)` or `id : Map:x`) takes precedence when `:` precedes `(`.
    if (colon > 0 && (open < 0 || colon < open)) {
        const type = text.slice(colon + 1).trim();
        return { Name: text.slice(0, colon).trim(), Method: false, ...(type ? { Type: type } : {}), ...(vis ? { Visibility: vis } : {}) };
    }
    const close = open >= 0 ? findMatchingCloseParen(text, open) : -1;
    if (open >= 0 && close > open) {
        const ret = text.slice(close + 1).replace(/^:\s*/, '').trim();
        return { Name: text.slice(0, close + 1).trim(), Method: true, ...(ret ? { Type: ret } : {}), ...(vis ? { Visibility: vis } : {}) };
    }
    const parts = text.split(/\s+/);
    return parts.length >= 2
        ? { Name: parts[parts.length - 1]!, Type: parts.slice(0, -1).join(' '), Method: false, ...(vis ? { Visibility: vis } : {}) }
        : { Name: text, Method: false, ...(vis ? { Visibility: vis } : {}) };
}

interface ParsedClassRelation {
    Left: string;
    LeftGeneric?: string;
    Right: string;
    RightGeneric?: string;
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

    let pos = leftId.NextIndex;
    const leftGen = readOptionalClassGeneric(head, pos);
    if (leftGen) pos = leftGen.NextIndex;
    const afterLeftPos = pos;
    pos = skipClassSpaces(head, pos);
    let hadBoundaryBeforeOp = pos > afterLeftPos || Boolean(leftGen);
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
    pos = rightId.NextIndex;
    const rightGen = readOptionalClassGeneric(head, pos);
    if (rightGen) pos = rightGen.NextIndex;
    pos = skipClassSpaces(head, pos);
    if (pos !== head.length) return null;

    return {
        Left: leftId.Value,
        ...(leftGen ? { LeftGeneric: leftGen.Generic } : {}),
        Right: rightId.Value,
        ...(rightGen ? { RightGeneric: rightGen.Generic } : {}),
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

function classIdCharLen(text: string, idx: number, allowDigit: boolean): number {
    const cp = text.codePointAt(idx);
    if (cp === undefined) return 0;
    if ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || cp === 95 || (allowDigit && cp >= 48 && cp <= 57)) return 1;
    if (cp < 128) return 0;
    const ch = String.fromCodePoint(cp);
    return (allowDigit ? /^[\p{L}\p{N}]$/u : /^[\p{L}]$/u).test(ch) ? ch.length : 0;
}

function readClassIdentifier(text: string, start: number): { Value: string; NextIndex: number } | null {
    if (start >= text.length) return null;
    const firstLen = classIdCharLen(text, start, false);
    if (firstLen === 0) return null;
    let end = start + firstLen;
    while (end < text.length) {
        const len = classIdCharLen(text, end, true);
        if (len > 0) {
            end += len;
            continue;
        }
        if (text.charCodeAt(end) === 45 && end + 1 < text.length && classIdCharLen(text, end + 1, true) > 0) {
            end++;
            continue;
        }
        break;
    }
    return { Value: text.slice(start, end), NextIndex: end };
}

function readClassQuoted(text: string, start: number): { Value: string; NextIndex: number } | null {
    if (text[start] !== '"') return null;
    for (let i = start + 1; i < text.length; i++) {
        if (text[i] === '"') {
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
        if (ch === '"') { inQuotes = !inQuotes; continue; }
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
    if (normalized.Direction === 'horizontal') lines.push('    direction LR');
    for (const n of pageNodes) {
        const cid = symbols.Lookup(n.ID)!, members = sem?.Classes[CanonicalDiagramKey(n.ID)] ?? [];
        const hasLabel = n.Label.trim().length > 0;
        if (!hasLabel) {
            losses.push({
                Code: 'MERMAID_EMPTY_LABEL_LOST',
                Message: `Blank label on class '${n.ID}' cannot be represented in Mermaid classDiagram and falls back to '${cid}'.`,
                PageID: scope.PageID,
                ElementID: n.ID,
            });
        }
        const labelSuffix = hasLabel && n.Label !== cid ? `["${EscapeMermaidLabel(n.Label)}"]` : '';
        if (members.length === 0) { lines.push(`    class ${cid}${labelSuffix}`); continue; }
        lines.push(`    class ${cid}${labelSuffix} {`);
        for (const m of members) {
            const vis = m.Visibility ?? '';
            const safeName = sanitizeClassMemberName(m.Name, m.Method === true);
            const safeType = m.Type !== undefined ? sanitizeClassMemberType(m.Type) : { Value: '', Changed: false };
            const emittedName = m.Method ? (safeName.Value.includes('(') ? safeName.Value : `${safeName.Value}()`) : safeName.Value;
            const useColonFieldForm = !m.Method && Boolean(safeType.Value) && /[():]/.test(safeType.Value);
            const memberBody = m.Method
                ? `${vis}${emittedName}${safeType.Value ? ` ${safeType.Value}` : ''}`
                : useColonFieldForm
                    ? `${vis}${emittedName} : ${safeType.Value}`
                    : `${vis}${safeType.Value ? `${safeType.Value} ` : ''}${emittedName}`;
            const reparsed = parseClassMemberLine(memberBody);
            const roundTripLost = !isSameClassMember(m, reparsed);
            if (safeName.Changed || safeType.Changed) {
                losses.push({
                    Code: 'MERMAID_CLASS_MEMBER_SANITIZED',
                    Message: `Class member '${m.Name}' on '${n.ID}' contained control or structural characters that were sanitized on export.`,
                    PageID: scope.PageID,
                    ElementID: n.ID,
                });
            } else if (roundTripLost) {
                losses.push({
                    Code: 'MERMAID_CLASS_MEMBER_ROUNDTRIP_LOST',
                    Message: `Class member '${m.Name}' on '${n.ID}' cannot round-trip losslessly in Mermaid classDiagram syntax.`,
                    PageID: scope.PageID,
                    ElementID: n.ID,
                });
            }
            lines.push(`        ${memberBody}`);
        }
        lines.push('    }');
    }
    for (const e of pageEdges) {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) continue;
        const explicitKind = sem?.Relationships[CanonicalDiagramKey(e.ID)];
        const effectiveStart: DiagramMarkerKind = e.StartMarker ?? 'none';
        const effectiveEnd: DiagramMarkerKind = e.EndMarker ?? 'arrow';
        const isStartAgg = (explicitKind === undefined || explicitKind === 'association') && effectiveStart === 'open-diamond';
        const isEndAgg = !isStartAgg && (explicitKind === undefined || explicitKind === 'association') && effectiveEnd === 'open-diamond';
        const kind = explicitKind ?? (effectiveEnd === 'open-triangle' || effectiveEnd === 'triangle' ? 'inheritance' : effectiveStart === 'diamond' || effectiveEnd === 'diamond' ? 'composition' : 'association');
        const dashed = e.LineStyle === 'dashed' || e.LineStyle === 'dotted';

        let op: string;
        let emittedStart: DiagramMarkerKind;
        let emittedEnd: DiagramMarkerKind;
        let reversesEndpoints = false;
        if (isStartAgg) {
            op = dashed ? 'o..' : 'o--';
            emittedStart = 'open-diamond';
            emittedEnd = 'none';
        } else if (isEndAgg) {
            op = dashed ? '..o' : '--o';
            emittedStart = 'none';
            emittedEnd = 'open-diamond';
            reversesEndpoints = true;
        } else if (kind === 'inheritance') {
            op = dashed ? '..|>' : '--|>';
            emittedStart = 'none';
            emittedEnd = 'open-triangle';
        } else if (kind === 'composition') {
            if (effectiveEnd === 'diamond' && effectiveStart !== 'diamond') {
                op = dashed ? '..*' : '--*';
                emittedStart = 'none';
                emittedEnd = 'diamond';
                reversesEndpoints = true;
            } else {
                op = dashed ? '*..' : '*--';
                emittedStart = 'diamond';
                emittedEnd = 'none';
            }
        } else if (effectiveEnd === 'none' && effectiveStart === 'none') {
            op = dashed ? '..' : '--';
            emittedStart = 'none';
            emittedEnd = 'none';
        } else {
            op = dashed ? '..>' : '-->';
            emittedStart = 'none';
            emittedEnd = 'arrow';
        }

        if (e.LineStyle === 'dotted' || reversesEndpoints || effectiveStart !== emittedStart || effectiveEnd !== emittedEnd) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Class relationship '${e.ID}' markers or line style were flattened.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const srcMult = e.SourceCardinality ? ` "${CARDINALITY_TO_CLASS_MULT[e.SourceCardinality]}"` : '';
        const tgtMult = e.TargetCardinality ? ` "${CARDINALITY_TO_CLASS_MULT[e.TargetCardinality]}"` : '';
        lines.push(`    ${src}${srcMult} ${op}${tgtMult} ${tgt}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim()).replace(/:/g, '#58;')}` : ''}`);
    }
    const fileName = `${ResolveExportFileStem(options.FileName, normalized.Title, 'class')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: scope.Warnings, Losses: losses,
        },
        options,
    );
}

function isSameClassMember(original: DiagramClassMember, reparsed: DiagramClassMember | null): boolean {
    if (!reparsed) return false;
    return (
        reparsed.Name === original.Name &&
        (reparsed.Type ?? '') === (original.Type ?? '') &&
        Boolean(reparsed.Method) === Boolean(original.Method) &&
        (reparsed.Visibility ?? '') === (original.Visibility ?? '')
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
