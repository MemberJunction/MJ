/**
 * ReDoS-safe Mermaid `stateDiagram` reader and writer (§3.2, PR1-S14).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramLayoutDirection, type DiagramNode } from '../types.js';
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

type StateKind = 'state' | 'start' | 'end' | 'choice' | 'composite';
const DEFAULT_STATE_W = 190; // Default width (px) for imported state nodes
const DEFAULT_STATE_H = 64; // Default height (px) for imported state nodes
const PSEUDO_STATE_SIZE = 44; // Default square size (px) for start/end/choice pseudostates
const STATE_RESERVED_BARE_KEYWORDS: ReadonlySet<string> = new Set([
    'end', 'state', 'direction', 'note', 'classdef', 'class', 'style', 'click', 'href', 'call',
]);

export function ImportMermaidStateDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidStateLines(Lines, Limits, options.FileName, options.Signal);
}

export function ParseMermaidStateLines(
    lines: readonly MermaidSourceLine[],
    limits: Readonly<DiagramFormatLimits>,
    fileName?: string,
    signal?: DiagramAbortSignalLike,
): DiagramImportResult {
    AssertFormatNotAborted(signal, 'mermaid');
    if (lines.length === 0) FailFormat('MERMAID_EMPTY', 'Mermaid stateDiagram input is empty.', 'mermaid', { File: fileName });
    const header = lines[0]!.Text.split(/\s+/)[0] ?? '';
    if (header !== 'stateDiagram' && !(header.startsWith('stateDiagram-') && header.endsWith('2'))) {
        FailFormat('MERMAID_INVALID_HEADER', `Expected 'stateDiagram' header, got '${header}'.`, 'mermaid', { File: fileName, Line: lines[0]!.Line, Column: lines[0]!.Column });
    }

    const authoredNodes = new DiagramIdMap<DiagramNode>(), nodeOrder: DiagramNode[] = [];
    const semByNode = new Map<DiagramNode, { Kind: StateKind; ParentNode?: DiagramNode }>();
    const pseudoEntries: Array<{ Node: DiagramNode; Kind: 'start' | 'end' }> = [];
    const pseudoByScopeAndKind = new Map<string, DiagramNode>();
    const pendingTransitions: Array<{ Src: DiagramNode; Tgt: DiagramNode; Label?: string }> = [];
    const compositeStack: DiagramNode[] = [], warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    let direction: DiagramLayoutDirection = 'vertical';
    const counter = { Count: 0 };

    const ensureState = (id: string, kind: StateKind, label: string | undefined, line: MermaidSourceLine): DiagramNode => {
        const canonical = CanonicalDiagramKey(id);
        const existing = authoredNodes.Get(canonical);
        const parentNode = compositeStack[compositeStack.length - 1];
        if (existing) {
            if (label !== undefined) existing.Label = label;
            if (kind === 'choice') existing.Kind = 'decision';
            const sem = semByNode.get(existing);
            if (sem) {
                if (kind !== 'state') sem.Kind = kind;
                if (!sem.ParentNode && parentNode && parentNode !== existing) sem.ParentNode = parentNode;
            }
            return existing;
        }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const pseudo = kind === 'choice';
        const node: DiagramNode = {
            ID: canonical, PageID: '', LayerID: '',
            Kind: kind === 'choice' ? 'decision' : 'process',
            Label: label ?? canonical,
            Position: { X: 0, Y: 0 }, Size: { Width: pseudo ? PSEUDO_STATE_SIZE : DEFAULT_STATE_W, Height: pseudo ? PSEUDO_STATE_SIZE : DEFAULT_STATE_H }, Ports: [],
        };
        authoredNodes.Set(canonical, node);
        nodeOrder.push(node);
        semByNode.set(node, { Kind: kind, ...(parentNode && parentNode !== node ? { ParentNode: parentNode } : {}) });
        return node;
    };

    const createPseudoState = (kind: 'start' | 'end', line: MermaidSourceLine): DiagramNode => {
        const parentNode = compositeStack[compositeStack.length - 1];
        const scopeKey = `${parentNode ? CanonicalDiagramKey(parentNode.ID) : ''}\0${kind}`;
        const existing = pseudoByScopeAndKind.get(scopeKey);
        if (existing) return existing;
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: '', PageID: '', LayerID: '', Kind: 'start-end', Label: kind === 'start' ? 'Start' : 'End',
            Position: { X: 0, Y: 0 }, Size: { Width: PSEUDO_STATE_SIZE, Height: PSEUDO_STATE_SIZE }, Ports: [],
        };
        nodeOrder.push(node);
        pseudoEntries.push({ Node: node, Kind: kind });
        pseudoByScopeAndKind.set(scopeKey, node);
        semByNode.set(node, { Kind: kind, ...(parentNode ? { ParentNode: parentNode } : {}) });
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const line = lines[i]!, text = line.Text, lower = text.toLowerCase();
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (text === '}') {
            if (compositeStack.length === 0) FailFormat('MERMAID_UNMATCHED_CLOSE_BRACE', 'Unexpected "}" outside composite state.', 'mermaid', loc);
            compositeStack.pop();
            continue;
        }
        if (lower.startsWith('direction ') || lower.startsWith('direction\t')) {
            const rawDir = text.slice('direction'.length).trim();
            if (compositeStack.length > 0) {
                losses.push({
                    Code: 'MERMAID_DIRECTION_FLATTENED',
                    Message: `Composite state direction '${rawDir}' inside '${compositeStack[compositeStack.length - 1]!.ID}' cannot be scoped separately and was flattened.`,
                    ElementID: compositeStack[compositeStack.length - 1]!.ID,
                    Location: loc,
                });
            } else {
                direction = ResolveMermaidDirectionToken(rawDir, 'State diagram', loc, losses, 'vertical');
            }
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
        if (
            lower.startsWith('classdef ') || lower.startsWith('classdef\t') ||
            lower.startsWith('class ') || lower.startsWith('class\t') ||
            lower.startsWith('style ') || lower.startsWith('style\t')
        ) {
            losses.push({
                Code: 'MERMAID_STATE_STYLE_OMITTED',
                Message: `State styling directive on line ${line.Line} cannot be stored in the state semantic model and was omitted.`,
                Location: loc,
            });
            continue;
        }
        if (lower.startsWith('state ')) {
            const rest = text.slice(6).trim();
            if (rest.endsWith('{')) {
                if (compositeStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Composite state nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                const parsed = parseStateDeclaration(rest.slice(0, -1).trim(), loc);
                if (parsed.Stereotype) FailFormat('MERMAID_UNKNOWN_STATE_STEREOTYPE', `Composite state '${parsed.ID}' cannot carry stereotype '<<${parsed.Stereotype}>>'.`, 'mermaid', loc);
                compositeStack.push(ensureState(parsed.ID, 'composite', parsed.Label, line));
                continue;
            }
            if (!rest.startsWith('"')) {
                const stateDescColon = findStateDescriptionColon(rest);
                if (stateDescColon > 0) {
                    const leftId = assertValidStateId(rest.slice(0, stateDescColon).trim(), loc);
                    ensureState(leftId, 'state', UnescapeMermaidLabel(rest.slice(stateDescColon + 1).trim()), line);
                    continue;
                }
            }
            const parsed = parseStateDeclaration(rest, loc);
            if (parsed.Stereotype === 'choice') {
                ensureState(parsed.ID, 'choice', parsed.Label, line);
            } else if (parsed.Stereotype === 'fork' || parsed.Stereotype === 'join') {
                const node = ensureState(parsed.ID, 'state', parsed.Label, line);
                losses.push({
                    Code: 'MERMAID_STATE_STEREOTYPE_FLATTENED',
                    Message: `State stereotype '<<${parsed.Stereotype}>>' on '${parsed.ID}' was imported as a plain state.`,
                    ElementID: node.ID,
                    Location: loc,
                });
            } else if (parsed.Stereotype) {
                FailFormat('MERMAID_UNKNOWN_STATE_STEREOTYPE', `Unsupported state stereotype '<<${parsed.Stereotype}>>' on line ${line.Line}.`, 'mermaid', loc);
            } else {
                ensureState(parsed.ID, 'state', parsed.Label, line);
            }
            continue;
        }
        const arrowIdx = text.indexOf('-->');
        if (arrowIdx > 0) {
            const left = text.slice(0, arrowIdx).trim(), after = text.slice(arrowIdx + 3).trim();
            const colon = after.indexOf(':');
            const right = (colon >= 0 ? after.slice(0, colon) : after).trim();
            const label = colon >= 0 ? UnescapeMermaidLabel(after.slice(colon + 1).trim()) : undefined;
            const src = left === '[*]' ? createPseudoState('start', line) : ensureState(assertValidStateId(left, loc), 'state', undefined, line);
            const tgt = right === '[*]' ? createPseudoState('end', line) : ensureState(assertValidStateId(right, loc), 'state', undefined, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            pendingTransitions.push({ Src: src, Tgt: tgt, Label: label });
            continue;
        }
        const descColon = findStateDescriptionColon(text);
        if (descColon > 0 && !text.slice(0, descColon).trim().includes(' ')) {
            const stateId = assertValidStateId(text.slice(0, descColon).trim(), loc);
            ensureState(stateId, 'state', UnescapeMermaidLabel(text.slice(descColon + 1).trim()), line);
            continue;
        }
        const bare = parseBareStateLine(text, loc, losses);
        if (bare) {
            ensureState(bare, 'state', undefined, line);
            continue;
        }
        FailFormat('MERMAID_STATE_SYNTAX_ERROR', `Unrecognized stateDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (compositeStack.length > 0) FailFormat('MERMAID_UNCLOSED_COMPOSITE_STATE', `Unclosed composite state '${compositeStack[compositeStack.length - 1]!.ID}'.`, 'mermaid', { File: fileName });

    const idAlloc = new FormatIdAllocator();
    for (const node of authoredNodes.Values()) idAlloc.Reserve(node.ID);
    let startSeq = 0, endSeq = 0;
    for (const pseudo of pseudoEntries) {
        pseudo.Node.ID = pseudo.Kind === 'start'
            ? idAlloc.Allocate(`start-${++startSeq}`, 'start')
            : idAlloc.Allocate(`end-${++endSeq}`, 'end');
    }
    const pageId = idAlloc.Allocate('page-1', 'page');
    const layerId = idAlloc.Allocate('layer-1', 'layer');
    const semanticStates: Record<string, { Kind: StateKind; ParentID?: string }> = {};
    for (const node of nodeOrder) {
        node.PageID = pageId;
        node.LayerID = layerId;
        const sem = semByNode.get(node)!;
        semanticStates[node.ID] = { Kind: sem.Kind, ...(sem.ParentNode ? { ParentID: sem.ParentNode.ID } : {}) };
    }
    for (const loss of losses) loss.PageID = pageId;
    const transitions: string[] = [];
    const edges: DiagramEdge[] = pendingTransitions.map((tr, idx) => {
        const edgeId = idAlloc.Allocate(`transition-${idx + 1}`, 'transition');
        transitions.push(edgeId);
        return {
            ID: edgeId, PageID: pageId, LayerID: layerId, SourceNodeID: tr.Src.ID, TargetNodeID: tr.Tgt.ID,
            ...(tr.Label ? { Label: tr.Label } : {}), EndMarker: 'arrow',
        };
    });

    ApplyBoundedMermaidLayout(nodeOrder, edges, direction, limits, warnings, signal);
    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-state-${SanitizeExportFileStem(fileName, 'state')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid State Diagram'), Direction: direction, DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodeOrder, Edges: edges, Groups: [], SemanticModel: { Kind: 'state', States: semanticStates, Transitions: transitions },
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: warnings, Losses: losses };
}

function findStateDescriptionColon(text: string): number {
    for (let i = 0; i < text.length; i++) {
        if (text[i] === ':') {
            if (text.startsWith(':::', i)) { i += 2; continue; }
            return i;
        }
    }
    return -1;
}

function parseBareStateLine(
    text: string,
    loc: DiagramFormatLocation,
    losses: DiagramFormatDiagnostic[],
): string | null {
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith('-') || trimmed.includes('-->')) return null;
    const styleIdx = trimmed.indexOf(':::');
    const idPart = styleIdx > 0 ? trimmed.slice(0, styleIdx) : trimmed;
    if (!idPart || STATE_RESERVED_BARE_KEYWORDS.has(idPart.toLowerCase())) return null;
    if (/[\s<>[\]{}":;\\/]/.test(idPart)) return null;
    if (styleIdx > 0) {
        const styleName = trimmed.slice(styleIdx + 3);
        if (!styleName || /[\s<>[\]{}":;\\/]/.test(styleName)) return null;
        const validId = assertValidStateId(idPart, loc);
        losses.push({
            Code: 'MERMAID_STATE_STYLE_OMITTED',
            Message: `State class suffix ':::${styleName}' on '${validId}' cannot be stored in the state semantic model and was omitted.`,
            ElementID: validId,
            Location: loc,
        });
        return validId;
    }
    return assertValidStateId(idPart, loc);
}

function assertValidStateId(rawId: string, loc: DiagramFormatLocation): string {
    const trimmed = rawId.trim();
    if (!trimmed || /[\s<>[\]{}":;\\/]/.test(trimmed)) {
        FailFormat('MERMAID_INVALID_STATE_ID', `Invalid state identifier '${rawId}'.`, 'mermaid', loc);
    }
    return AssertSafeFormatIdentifier(trimmed, 'mermaid', loc, 'MERMAID_FORBIDDEN_IDENTIFIER');
}

function parseStateDeclaration(body: string, loc: DiagramFormatLocation): { ID: string; Label?: string; Stereotype?: string } {
    if (body.startsWith('"')) {
        const close = findClosingQuote(body, 1);
        if (close < 0) FailFormat('MERMAID_UNTERMINATED_STRING', 'Unterminated quoted state label.', 'mermaid', loc);
        const label = UnescapeMermaidLabel(body.slice(1, close));
        const after = body.slice(close + 1).trim();
        if (!after) {
            const derived = label.replace(/[^a-zA-Z0-9_-]/g, '_');
            return { ID: assertValidStateId(derived, loc), Label: label };
        }
        if (!after.toLowerCase().startsWith('as ')) {
            FailFormat('MERMAID_STATE_SYNTAX_ERROR', `Expected 'as <id>' after quoted state label, got '${after}'.`, 'mermaid', loc);
        }
        const tail = splitStateStereotype(after.slice(3).trim(), loc);
        return { ID: assertValidStateId(tail.IdPart, loc), Label: label, ...(tail.Stereotype ? { Stereotype: tail.Stereotype } : {}) };
    }
    const tail = splitStateStereotype(body, loc);
    const id = assertValidStateId(tail.IdPart, loc);
    return { ID: id, ...(tail.Stereotype ? { Stereotype: tail.Stereotype } : {}) };
}

function findClosingQuote(text: string, from: number): number {
    for (let i = from; i < text.length; i++) {
        if (text[i] === '"') return i;
    }
    return -1;
}

function splitStateStereotype(raw: string, loc: DiagramFormatLocation): { IdPart: string; Stereotype?: string } {
    const stereoStart = raw.indexOf('<<');
    if (stereoStart < 0) return { IdPart: raw.trim() };
    const idPart = raw.slice(0, stereoStart).trim();
    const stereoText = raw.slice(stereoStart).trim();
    const match = /^<<([^<>]+)>>$/.exec(stereoText);
    if (!match) FailFormat('MERMAID_UNKNOWN_STATE_STEREOTYPE', `Malformed state stereotype '${stereoText}'.`, 'mermaid', loc);
    const stereotype = match[1]!.trim().toLowerCase();
    if (!stereotype) FailFormat('MERMAID_UNKNOWN_STATE_STEREOTYPE', 'Empty state stereotype "<<>>" is invalid.', 'mermaid', loc);
    return { IdPart: idPart, Stereotype: stereotype };
}

export function ExportMermaidStateDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const scope = CollectMermaidExportScope(normalized, options, 'state', false, false);
    const { Nodes: pageNodes, Edges: pageEdges, Losses: losses } = scope;
    const stateSem = normalized.SemanticModel?.Kind === 'state' ? normalized.SemanticModel : undefined;
    const symbols = new MermaidSymbolTable(), kindById = new DiagramIdMap<StateKind>(), parentById = new DiagramIdMap<string>(), childrenByParent = new DiagramIdMap<DiagramNode[]>();

    const incomingCount = new DiagramIdMap<number>(), outgoingCount = new DiagramIdMap<number>();
    for (const e of pageEdges) {
        outgoingCount.Set(e.SourceNodeID, (outgoingCount.Get(e.SourceNodeID) ?? 0) + 1);
        incomingCount.Set(e.TargetNodeID, (incomingCount.Get(e.TargetNodeID) ?? 0) + 1);
    }

    const visibleNodeIds = new DiagramIdSet(pageNodes.map((n) => n.ID));
    pageNodes.forEach((node, i) => {
        const sem = stateSem?.States[CanonicalDiagramKey(node.ID)];
        const inferredPseudo: StateKind = (incomingCount.Get(node.ID) ?? 0) > 0 && (outgoingCount.Get(node.ID) ?? 0) === 0 ? 'end' : 'start';
        const kind: StateKind = sem?.Kind ?? (node.Kind === 'decision' ? 'choice' : node.Kind === 'start-end' ? inferredPseudo : 'state');
        kindById.Set(node.ID, kind);
        if (kind !== 'start' && kind !== 'end') symbols.Allocate(node.ID, 's', i);
    });
    for (const node of pageNodes) {
        const sem = stateSem?.States[CanonicalDiagramKey(node.ID)];
        if (!sem?.ParentID) continue;
        if (visibleNodeIds.Has(sem.ParentID) && kindById.Get(sem.ParentID) === 'composite') {
            parentById.Set(node.ID, sem.ParentID);
            const list = childrenByParent.Get(sem.ParentID) ?? [];
            list.push(node);
            childrenByParent.Set(sem.ParentID, list);
        } else {
            losses.push({
                Code: 'MERMAID_STATE_PARENT_LOST',
                Message: `State '${node.ID}' lost composite parent '${sem.ParentID}' (not in exported scope) and was emitted at root.`,
                PageID: scope.PageID,
                ElementID: node.ID,
            });
        }
    }

    const connectedNodeIds = new DiagramIdSet();
    for (const e of pageEdges) {
        connectedNodeIds.Add(e.SourceNodeID);
        connectedNodeIds.Add(e.TargetNodeID);
        if (
            e.LineStyle === 'dashed' || e.LineStyle === 'dotted' ||
            e.SourceCardinality || e.TargetCardinality ||
            (e.StartMarker && e.StartMarker !== 'none') ||
            (e.EndMarker && e.EndMarker !== 'arrow')
        ) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Transition '${e.ID}' styling or markers were flattened to a plain state transition.`, PageID: scope.PageID, ElementID: e.ID });
        }
    }

    const seenPseudoPerScope = new Map<string, string>();
    for (const node of pageNodes) {
        const k = kindById.Get(node.ID);
        const expectedNodeKind = k === 'choice' ? 'decision' : k === 'start' || k === 'end' ? 'start-end' : 'process';
        if ((node.Kind === 'process' || node.Kind === 'decision' || node.Kind === 'start-end') && node.Kind !== expectedNodeKind) {
            losses.push({
                Code: 'MERMAID_NODE_KIND_LOST',
                Message: `State '${node.ID}' node kind '${node.Kind}' does not match emitted state kind '${k}' and will re-import as '${expectedNodeKind}'.`,
                PageID: scope.PageID,
                ElementID: node.ID,
            });
        }
        if (k === 'start' || k === 'end') {
            if (!connectedNodeIds.Has(node.ID)) {
                losses.push({
                    Code: 'MERMAID_ISOLATED_PSEUDOSTATE_OMITTED',
                    Message: `Isolated ${k} pseudostate '${node.ID}' cannot be represented in Mermaid stateDiagram without a transition.`,
                    PageID: scope.PageID,
                    ElementID: node.ID,
                });
            } else {
                const parentId = parentById.Get(node.ID);
                const scopeKey = `${parentId ? CanonicalDiagramKey(parentId) : ''}\0${k}`;
                const priorId = seenPseudoPerScope.get(scopeKey);
                if (priorId) {
                    losses.push({
                        Code: 'MERMAID_PSEUDOSTATE_MERGED',
                        Message: `Multiple ${k} pseudostates ('${priorId}', '${node.ID}') in the same scope merge into a single '[*]' in Mermaid stateDiagram.`,
                        PageID: scope.PageID,
                        ElementID: node.ID,
                    });
                } else {
                    seenPseudoPerScope.set(scopeKey, node.ID);
                }
                if ((k === 'start' && (incomingCount.Get(node.ID) ?? 0) > 0) || (k === 'end' && (outgoingCount.Get(node.ID) ?? 0) > 0)) {
                    losses.push({
                        Code: 'MERMAID_PSEUDOSTATE_ROLE_LOST',
                        Message: `Pseudostate '${node.ID}' (${k}) has reversed transition direction and changes role under Mermaid '[*]' syntax.`,
                        PageID: scope.PageID,
                        ElementID: node.ID,
                    });
                }
                const lbl = node.Label.trim();
                const defaultLbl = k === 'start' ? 'Start' : 'End';
                if (!lbl) {
                    losses.push({
                        Code: 'MERMAID_EMPTY_LABEL_LOST',
                        Message: `Blank label on ${k} pseudostate '${node.ID}' becomes '${defaultLbl}' in Mermaid stateDiagram.`,
                        PageID: scope.PageID,
                        ElementID: node.ID,
                    });
                } else if (lbl !== defaultLbl && lbl !== '[*]') {
                    losses.push({
                        Code: 'MERMAID_PSEUDOSTATE_LABEL_OMITTED',
                        Message: `Label '${node.Label}' on ${k} pseudostate '${node.ID}' becomes '[*]' in Mermaid stateDiagram.`,
                        PageID: scope.PageID,
                        ElementID: node.ID,
                    });
                }
            }
        } else if (k === 'choice') {
            const sid = symbols.Lookup(node.ID)!;
            if (node.Label !== sid) {
                losses.push({
                    Code: !node.Label.trim() ? 'MERMAID_EMPTY_LABEL_LOST' : 'MERMAID_STATE_LABEL_OMITTED',
                    Message: `Label '${node.Label}' on choice state '${node.ID}' cannot be represented on 'state ${sid} <<choice>>'.`,
                    PageID: scope.PageID,
                    ElementID: node.ID,
                });
            }
        } else if (!node.Label.trim()) {
            const sid = symbols.Lookup(node.ID)!;
            losses.push({
                Code: 'MERMAID_EMPTY_LABEL_LOST',
                Message: `Blank label on state '${node.ID}' cannot be represented in Mermaid stateDiagram and falls back to '${sid}'.`,
                PageID: scope.PageID,
                ElementID: node.ID,
            });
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
            const hasLabel = node.Label.trim().length > 0;
            if (k === 'composite') {
                lines.push(hasLabel && node.Label !== sid ? `${indent}state "${EscapeMermaidLabel(node.Label)}" as ${sid} {` : `${indent}state ${sid} {`);
                emitScope(node.ID, `${indent}    `);
                lines.push(`${indent}}`);
            } else if (k === 'choice') {
                lines.push(`${indent}state ${sid} <<choice>>`);
            } else if (hasLabel && node.Label !== sid) {
                lines.push(`${indent}state "${EscapeMermaidLabel(node.Label)}" as ${sid}`);
            } else {
                lines.push(`${indent}state ${sid}`);
            }
        }
        for (const e of pageEdges) {
            if (emittedEdges.has(e.ID)) continue;
            const inScope = scopeParentId
                ? scopeIds.has(CanonicalDiagramKey(e.SourceNodeID)) && scopeIds.has(CanonicalDiagramKey(e.TargetNodeID))
                : !parentById.Has(e.SourceNodeID) && !parentById.Has(e.TargetNodeID);
            if (!inScope) continue;
            emittedEdges.add(e.ID);
            lines.push(`${indent}${ref(e.SourceNodeID)} --> ${ref(e.TargetNodeID)}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim()).replace(/:/g, '#58;')}` : ''}`);
        }
    };
    emitScope(undefined, '    ');
    const reportedPseudoScopeLost = new DiagramIdSet();
    const recordCrossScopePseudoLoss = (nodeId: string, edgeId: string): void => {
        const k = kindById.Get(nodeId);
        const parentId = parentById.Get(nodeId);
        if ((k === 'start' || k === 'end') && parentId && !reportedPseudoScopeLost.Has(nodeId)) {
            reportedPseudoScopeLost.Add(nodeId);
            losses.push({
                Code: 'MERMAID_PSEUDOSTATE_SCOPE_LOST',
                Message: `Nested ${k} pseudostate '${nodeId}' (in composite '${parentId}') is referenced by cross-scope transition '${edgeId}' emitted at root, losing its composite scope.`,
                PageID: scope.PageID,
                ElementID: nodeId,
            });
        }
    };
    for (const e of pageEdges) {
        if (!emittedEdges.has(e.ID)) {
            recordCrossScopePseudoLoss(e.SourceNodeID, e.ID);
            recordCrossScopePseudoLoss(e.TargetNodeID, e.ID);
            lines.push(`    ${ref(e.SourceNodeID)} --> ${ref(e.TargetNodeID)}${e.Label?.trim() ? ` : ${EscapeMermaidLabel(e.Label.trim()).replace(/:/g, '#58;')}` : ''}`);
        }
    }
    const fileName = `${ResolveExportFileStem(options.FileName, normalized.Title, 'state')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: scope.Warnings, Losses: losses,
        },
        options,
    );
}
