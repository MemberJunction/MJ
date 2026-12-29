/**
 * ReDoS-safe Mermaid `sequenceDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge, type DiagramNode, type DiagramSequenceEvent } from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements, EncodeDiagramUtf8,
    EnforceStrictExport, FailFormat, FormatIdAllocator, NormalizeImportedDocument, SanitizeExportFileStem,
    type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import {
    AssertGeneratedMermaidSafe, CollectMermaidExportScope, EscapeMermaidLabel, MermaidSymbolTable,
    ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine,
} from './mermaid-lexer.js';

const LIFELINE_SPACING_X = 240; // Horizontal spacing (px) between sequence lifelines
const LIFELINE_WIDTH = 160; // Default lifeline header width (px)
const LIFELINE_HEIGHT = 360; // Default lifeline column height (px)
const NOTE_WIDTH = 180; // Default sequence note width (px)
const NOTE_HEIGHT = 60; // Default sequence note height (px)
const EVENT_STEP_Y = 56; // Vertical spacing (px) per sequence event row

const MSG_OPS: ReadonlyArray<{ Token: string; Kind: 'call' | 'return'; Dashed: boolean; Open: boolean }> = [
    { Token: '-->>', Kind: 'return', Dashed: true, Open: false }, { Token: '->>', Kind: 'call', Dashed: false, Open: false },
    { Token: '-->', Kind: 'return', Dashed: true, Open: true }, { Token: '--x', Kind: 'return', Dashed: true, Open: true },
    { Token: '--)', Kind: 'return', Dashed: true, Open: true }, { Token: '->', Kind: 'call', Dashed: false, Open: true },
    { Token: '-x', Kind: 'call', Dashed: false, Open: true }, { Token: '-)', Kind: 'call', Dashed: false, Open: true },
];

export function ImportMermaidSequenceDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidSequenceLines(Lines, Limits, options.FileName, options.Signal);
}

type OpenFragmentKind = 'loop' | 'alt' | 'opt' | 'par' | 'phase';
type PendingSeqEvent =
    | { Kind: 'call' | 'return'; Edge: DiagramEdge }
    | { Kind: 'note'; Annotation: DiagramAnnotation }
    | { Kind: OpenFragmentKind | 'else' | 'end'; Label?: string };

export function ParseMermaidSequenceLines(
    lines: readonly MermaidSourceLine[],
    limits: Readonly<DiagramFormatLimits>,
    fileName?: string,
    signal?: DiagramAbortSignalLike,
): DiagramImportResult {
    AssertFormatNotAborted(signal, 'mermaid');
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'sequenceDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'sequenceDiagram' header.", 'mermaid', { File: fileName });
    }
    const participants: string[] = [], nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [], edges: DiagramEdge[] = [], annotations: DiagramAnnotation[] = [];
    const pendingEvents: PendingSeqEvent[] = [], fragmentStack: OpenFragmentKind[] = [];
    const counter = { Count: 0 };

    const ensureParticipant = (rawId: string, label: string | undefined, isActor: boolean, line: MermaidSourceLine): DiagramNode => {
        AssertSafeFormatIdentifier(rawId, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column }, 'MERMAID_FORBIDDEN_IDENTIFIER');
        const canonical = CanonicalDiagramKey(rawId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label) existing.Label = label; if (isActor) existing.Kind = 'actor'; return existing; }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: canonical, PageID: '', LayerID: '', Kind: isActor ? 'actor' : 'lifeline', Label: label ?? rawId,
            Position: { X: 40 + participants.length * LIFELINE_SPACING_X, Y: 40 }, Size: { Width: LIFELINE_WIDTH, Height: LIFELINE_HEIGHT }, Ports: [],
        };
        nodeById.Set(canonical, node);
        nodes.push(node);
        participants.push(canonical);
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
        AssertFormatNotAborted(signal, 'mermaid');
        const line = lines[i]!, text = line.Text, lower = text.toLowerCase();
        const loc = { File: fileName, Line: line.Line, Column: line.Column };
        if (lower.startsWith('participant ') || lower.startsWith('actor ')) {
            const isActor = lower.startsWith('actor '), rest = text.slice(isActor ? 6 : 12).trim(), asIdx = rest.indexOf(' as ');
            ensureParticipant((asIdx >= 0 ? rest.slice(0, asIdx) : rest).trim(), asIdx >= 0 ? UnescapeMermaidLabel(rest.slice(asIdx + 4).trim()) : undefined, isActor, line);
            continue;
        }
        if (lower === 'end') {
            if (fragmentStack.length === 0) FailFormat('MERMAID_UNMATCHED_END', 'Unexpected "end" outside sequence control fragment.', 'mermaid', loc);
            fragmentStack.pop();
            pendingEvents.push({ Kind: 'end' });
            continue;
        }
        const frag = parseFragmentStart(text, lower);
        if (frag) {
            if (frag.Keyword === 'and') {
                if (fragmentStack.length === 0) FailFormat('MERMAID_UNMATCHED_ELSE', 'Unexpected "and" outside "par" control fragment.', 'mermaid', loc);
                if (fragmentStack[fragmentStack.length - 1] !== 'par') {
                    FailFormat('MERMAID_INVALID_FRAGMENT_DIVIDER', `Sequence "and" divider is only valid inside "par", not "${fragmentStack[fragmentStack.length - 1]}".`, 'mermaid', loc);
                }
            } else if (frag.Keyword === 'else') {
                if (fragmentStack.length === 0) FailFormat('MERMAID_UNMATCHED_ELSE', 'Unexpected "else" outside "alt" control fragment.', 'mermaid', loc);
                if (fragmentStack[fragmentStack.length - 1] !== 'alt') {
                    FailFormat('MERMAID_INVALID_FRAGMENT_DIVIDER', `Sequence "else" divider is only valid inside "alt", not "${fragmentStack[fragmentStack.length - 1]}".`, 'mermaid', loc);
                }
            } else {
                if (fragmentStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Control fragment nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                fragmentStack.push(frag.Event.Kind as OpenFragmentKind);
            }
            pendingEvents.push(frag.Event);
            continue;
        }
        if (lower.startsWith('note ')) {
            const colon = text.indexOf(':');
            if (colon < 0) FailFormat('MERMAID_INVALID_NOTE', 'Sequence Note requires ": <text>".', 'mermaid', loc);
            const anchorId = extractNoteParticipant(text.slice(5, colon).trim());
            const target = anchorId ? ensureParticipant(anchorId, undefined, false, line) : nodes[0];
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const ann: DiagramAnnotation = {
                ID: '', PageID: '', LayerID: '', Kind: 'sticky', Text: UnescapeMermaidLabel(text.slice(colon + 1).trim()),
                Position: { X: (target?.Position.X ?? 40) + 20, Y: 110 + pendingEvents.length * EVENT_STEP_Y }, Size: { Width: NOTE_WIDTH, Height: NOTE_HEIGHT },
                ...(target ? { Anchor: { Kind: 'node', PageID: '', ElementID: target.ID } } : {}),
            };
            annotations.push(ann);
            pendingEvents.push({ Kind: 'note', Annotation: ann });
            continue;
        }
        if (lower.startsWith('activate ') || lower.startsWith('deactivate ') || lower === 'autonumber') continue;
        const msg = parseSequenceMessage(text);
        if (msg) {
            const src = ensureParticipant(msg.From, undefined, false, line), tgt = ensureParticipant(msg.To, undefined, false, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const edge: DiagramEdge = {
                ID: '', PageID: '', LayerID: '', SourceNodeID: src.ID, TargetNodeID: tgt.ID,
                ...(msg.Label ? { Label: msg.Label } : {}), LineStyle: msg.Dashed ? 'dashed' : 'solid', EndMarker: msg.Open ? 'open-arrow' : 'arrow',
            };
            edges.push(edge);
            pendingEvents.push({ Kind: msg.Kind, Edge: edge });
            continue;
        }
        FailFormat('MERMAID_SEQUENCE_SYNTAX_ERROR', `Unrecognized sequenceDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (fragmentStack.length > 0) FailFormat('MERMAID_UNCLOSED_FRAGMENT', `Unclosed sequence fragment '${fragmentStack[fragmentStack.length - 1]}'.`, 'mermaid', { File: fileName });

    const idAlloc = new FormatIdAllocator();
    for (const n of nodes) idAlloc.Reserve(n.ID);
    const pageId = idAlloc.Allocate('page-1', 'page');
    const layerId = idAlloc.Allocate('layer-1', 'layer');
    const h = Math.max(LIFELINE_HEIGHT, 160 + pendingEvents.length * EVENT_STEP_Y);
    for (const n of nodes) { n.PageID = pageId; n.LayerID = layerId; n.Size.Height = h; }
    for (let idx = 0; idx < annotations.length; idx++) {
        const ann = annotations[idx]!;
        ann.ID = idAlloc.Allocate(`note-${idx + 1}`, 'note');
        ann.PageID = pageId;
        ann.LayerID = layerId;
        if (ann.Anchor) ann.Anchor.PageID = pageId;
    }
    for (let idx = 0; idx < edges.length; idx++) {
        const edge = edges[idx]!;
        edge.ID = idAlloc.Allocate(`msg-${idx + 1}`, 'msg');
        edge.PageID = pageId;
        edge.LayerID = layerId;
    }
    const events: DiagramSequenceEvent[] = pendingEvents.map((pe) => {
        if ('Edge' in pe) return { Kind: pe.Kind, EdgeID: pe.Edge.ID };
        if ('Annotation' in pe) return { Kind: 'note', AnnotationID: pe.Annotation.ID };
        return pe;
    });

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-seq-${SanitizeExportFileStem(fileName, 'sequence')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Sequence Diagram'), Direction: 'horizontal', DefaultRouting: 'straight',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], ...(annotations.length ? { Annotations: annotations } : {}),
        SemanticModel: { Kind: 'sequence', Participants: participants, Events: events },
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: [], Losses: [] };
}

function parseFragmentStart(text: string, lower: string): { Event: { Kind: OpenFragmentKind | 'else'; Label?: string }; Keyword: string } | null {
    const map: ReadonlyArray<[string, OpenFragmentKind | 'else']> = [
        ['loop', 'loop'], ['alt', 'alt'], ['else', 'else'], ['opt', 'opt'], ['par', 'par'], ['and', 'else'], ['rect', 'phase'],
    ];
    for (const [prefix, kind] of map) {
        if (lower === prefix || lower.startsWith(`${prefix} `) || lower.startsWith(`${prefix}\t`)) {
            const label = UnescapeMermaidLabel(text.slice(prefix.length).trim());
            return { Event: label ? { Kind: kind, Label: label } : { Kind: kind }, Keyword: prefix };
        }
    }
    return null;
}

function extractNoteParticipant(clause: string): string | undefined {
    const rest = clause.replace(/^(?:right of|left of|over)\s+/i, '').trim();
    return rest.split(',')[0]?.trim() || undefined;
}

function parseSequenceMessage(text: string): { From: string; To: string; Label: string; Kind: 'call' | 'return'; Dashed: boolean; Open: boolean } | null {
    const colon = text.indexOf(':');
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    const label = colon >= 0 ? UnescapeMermaidLabel(text.slice(colon + 1).trim()) : '';
    for (const op of MSG_OPS) {
        const idx = head.indexOf(op.Token);
        if (idx <= 0) continue;
        const from = head.slice(0, idx).trim();
        let to = head.slice(idx + op.Token.length).trim();
        if (to.startsWith('+') || to.startsWith('-')) to = to.slice(1).trim();
        if (from && to) return { From: from, To: to, Label: label, Kind: op.Kind, Dashed: op.Dashed, Open: op.Open };
    }
    return null;
}

export function ExportMermaidSequenceDiagram(doc: DiagramDocument, options: DiagramExportOptions): DiagramExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const scope = CollectMermaidExportScope(normalized, options, 'sequence', false, true);
    const { Nodes: pageNodes, Edges: pageEdges, Annotations: pageNotes, Losses: losses } = scope;
    const nodeById = new DiagramIdMap<DiagramNode>(), edgeById = new DiagramIdMap<DiagramEdge>(), noteById = new DiagramIdMap<DiagramAnnotation>();
    for (const n of pageNodes) nodeById.Set(n.ID, n);
    for (const e of pageEdges) edgeById.Set(e.ID, e);
    for (const a of pageNotes) noteById.Set(a.ID, a);

    const sem = normalized.SemanticModel?.Kind === 'sequence' ? normalized.SemanticModel : undefined;
    const orderedIds: string[] = [];
    const seenParticipants = new DiagramIdSet();
    for (const id of sem ? sem.Participants : []) {
        if (nodeById.Has(id) && !seenParticipants.Has(id)) {
            orderedIds.push(id);
            seenParticipants.Add(id);
        }
    }
    for (const n of pageNodes) {
        if (!seenParticipants.Has(n.ID)) {
            orderedIds.push(n.ID);
            seenParticipants.Add(n.ID);
        }
    }
    const symbols = new MermaidSymbolTable();
    orderedIds.forEach((id, i) => symbols.Allocate(id, 'p', i));

    const lines: string[] = ['sequenceDiagram'];
    for (const id of orderedIds) {
        const n = nodeById.Get(id);
        if (!n) continue;
        const sid = symbols.Lookup(id)!, role = n.Kind === 'actor' ? 'actor' : 'participant';
        lines.push(n.Label && n.Label !== sid ? `    ${role} ${sid} as ${EscapeMermaidLabel(n.Label)}` : `    ${role} ${sid}`);
    }
    let indentLevel = 1;
    const indent = (): string => '    '.repeat(indentLevel);
    const openFragments: OpenFragmentKind[] = [];
    const events: DiagramSequenceEvent[] = sem?.Events ?? [];
    const emittedNotes = new DiagramIdSet();
    const emittedEdges = new DiagramIdSet();

    const emitSequenceEdge = (e: DiagramEdge, kind: 'call' | 'return', prefix: string): void => {
        const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
        if (!src || !tgt) {
            losses.push({
                Code: 'MERMAID_SEQUENCE_EVENT_OMITTED',
                Message: `Sequence message '${e.ID}' was omitted because one or both endpoint participants are not on the exported page.`,
                PageID: scope.PageID,
                ElementID: e.ID,
            });
            return;
        }
        emittedEdges.Add(e.ID);
        if (
            e.SourceCardinality || e.TargetCardinality ||
            (e.StartMarker && e.StartMarker !== 'none') ||
            (e.EndMarker && e.EndMarker !== 'arrow' && e.EndMarker !== 'open-arrow')
        ) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Sequence message '${e.ID}' markers or cardinalities were flattened.`, PageID: scope.PageID, ElementID: e.ID });
        }
        const op = kind === 'return' || e.LineStyle === 'dashed' ? (e.EndMarker === 'open-arrow' ? '-->' : '-->>') : e.EndMarker === 'open-arrow' ? '->' : '->>';
        lines.push(`${prefix}${src}${op}${tgt}: ${EscapeMermaidLabel(e.Label ?? '')}`);
    };

    for (const ev of events) {
        if ('EdgeID' in ev) {
            const e = edgeById.Get(ev.EdgeID);
            if (!e) {
                losses.push({
                    Code: 'MERMAID_SEQUENCE_EVENT_OMITTED',
                    Message: `Sequence event for edge '${ev.EdgeID}' was omitted because the edge is not visible on the exported page.`,
                    PageID: scope.PageID,
                    ElementID: ev.EdgeID,
                });
                continue;
            }
            emitSequenceEdge(e, ev.Kind, indent());
        } else if ('AnnotationID' in ev) {
            const note = noteById.Get(ev.AnnotationID);
            const anchorId = note ? (note.Anchor?.Kind === 'node' ? symbols.Lookup(note.Anchor.ElementID) : symbols.Lookup(orderedIds[0] ?? '')) : undefined;
            if (note && anchorId) {
                emittedNotes.Add(note.ID);
                if (note.Card) losses.push({ Code: 'MERMAID_CARD_OMITTED', Message: `Data card on annotation '${note.ID}' cannot be represented in Mermaid sequence export.`, PageID: scope.PageID, ElementID: note.ID });
                lines.push(`${indent()}Note right of ${anchorId}: ${EscapeMermaidLabel(note.Text)}`);
            } else {
                losses.push({
                    Code: 'MERMAID_SEQUENCE_EVENT_OMITTED',
                    Message: `Sequence note event '${ev.AnnotationID}' could not be emitted because its annotation or anchor participant is unavailable.`,
                    PageID: scope.PageID,
                    ElementID: ev.AnnotationID,
                });
            }
        } else if (ev.Kind === 'end') {
            if (openFragments.length === 0) {
                losses.push({ Code: 'MERMAID_UNMATCHED_END', Message: 'Unmatched sequence "end" event omitted on export.', PageID: scope.PageID });
                continue;
            }
            openFragments.pop();
            indentLevel = Math.max(1, indentLevel - 1);
            lines.push(`${indent()}end`);
        } else if (ev.Kind === 'else') {
            const innermost = openFragments[openFragments.length - 1];
            if (innermost === 'par') {
                lines.push(`${'    '.repeat(Math.max(1, indentLevel - 1))}and${ev.Label ? ` ${EscapeMermaidLabel(ev.Label)}` : ''}`);
            } else if (innermost === 'alt') {
                lines.push(`${'    '.repeat(Math.max(1, indentLevel - 1))}else${ev.Label ? ` ${EscapeMermaidLabel(ev.Label)}` : ''}`);
            } else {
                losses.push({
                    Code: 'MERMAID_INVALID_FRAGMENT_DIVIDER',
                    Message: `Sequence branch divider inside '${innermost ?? 'root'}' cannot be emitted in Mermaid sequenceDiagram.`,
                    PageID: scope.PageID,
                });
            }
        } else {
            openFragments.push(ev.Kind);
            lines.push(`${indent()}${ev.Kind === 'phase' ? 'rect' : ev.Kind}${ev.Label ? ` ${EscapeMermaidLabel(ev.Label)}` : ''}`);
            indentLevel++;
        }
    }
    while (openFragments.length > 0) {
        const unclosed = openFragments.pop()!;
        indentLevel = Math.max(1, indentLevel - 1);
        lines.push(`${indent()}end`);
        losses.push({ Code: 'MERMAID_UNCLOSED_FRAGMENT', Message: `Unclosed sequence fragment '${unclosed}' was auto-closed on export.`, PageID: scope.PageID });
    }
    for (const e of pageEdges) {
        if (!emittedEdges.Has(e.ID)) {
            emitSequenceEdge(e, e.LineStyle === 'dashed' ? 'return' : 'call', '    ');
        }
    }
    for (const a of pageNotes) {
        if (!emittedNotes.Has(a.ID)) {
            losses.push({ Code: 'MERMAID_ANNOTATION_OMITTED', Message: `Annotation '${a.ID}' was omitted in Mermaid sequence export.`, PageID: scope.PageID, ElementID: a.ID });
        }
    }
    const fileName = `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'sequence')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}
