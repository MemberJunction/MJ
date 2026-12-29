/**
 * ReDoS-safe Mermaid `sequenceDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge, type DiagramNode, type DiagramSequenceEvent } from '../types.js';
import {
    BumpImportedElements, EncodeDiagramUtf8, EnforceStrictExport, FailFormat, SanitizeExportFileStem,
    type DiagramExportOptions, type DiagramExportResult, type DiagramImportOptions, type DiagramImportResult,
} from './contract.js';
import type { DiagramFormatLimits } from './limits.js';
import { CollectMermaidExportScope, EscapeMermaidLabel, MermaidSymbolTable, ScanMermaidLines, UnescapeMermaidLabel, type MermaidSourceLine } from './mermaid-lexer.js';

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
    return ParseMermaidSequenceLines(Lines, Limits, options.FileName);
}

export function ParseMermaidSequenceLines(lines: readonly MermaidSourceLine[], limits: Readonly<DiagramFormatLimits>, fileName?: string): DiagramImportResult {
    if (lines.length === 0 || lines[0]!.Text.split(/\s+/)[0] !== 'sequenceDiagram') {
        FailFormat('MERMAID_INVALID_HEADER', "Expected 'sequenceDiagram' header.", 'mermaid', { File: fileName });
    }
    const pageId = 'page-1', layerId = 'layer-1';
    const participants: string[] = [], nodeById = new DiagramIdMap<DiagramNode>(), nodes: DiagramNode[] = [], edges: DiagramEdge[] = [], annotations: DiagramAnnotation[] = [];
    const events: DiagramSequenceEvent[] = [], fragmentStack: string[] = [];
    const counter = { Count: 0 };
    let msgSeq = 0, noteSeq = 0;

    const ensureParticipant = (rawId: string, label: string | undefined, isActor: boolean, line: MermaidSourceLine): DiagramNode => {
        const canonical = CanonicalDiagramKey(rawId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label) existing.Label = label; if (isActor) existing.Kind = 'actor'; return existing; }
        BumpImportedElements(counter, limits, 'mermaid', { File: fileName, Line: line.Line, Column: line.Column });
        const node: DiagramNode = {
            ID: canonical, PageID: pageId, LayerID: layerId, Kind: isActor ? 'actor' : 'lifeline', Label: label ?? rawId,
            Position: { X: 40 + participants.length * LIFELINE_SPACING_X, Y: 40 }, Size: { Width: LIFELINE_WIDTH, Height: LIFELINE_HEIGHT }, Ports: [],
        };
        nodeById.Set(canonical, node);
        nodes.push(node);
        participants.push(canonical);
        return node;
    };

    for (let i = 1; i < lines.length; i++) {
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
            events.push({ Kind: 'end' });
            continue;
        }
        const frag = parseFragmentStart(text, lower);
        if (frag) {
            if (frag.Kind === 'else') {
                if (fragmentStack.length === 0) FailFormat('MERMAID_UNMATCHED_ELSE', 'Unexpected "else"/"and" outside control fragment.', 'mermaid', loc);
            } else {
                if (fragmentStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Control fragment nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                fragmentStack.push(frag.Kind);
            }
            events.push(frag);
            continue;
        }
        if (lower.startsWith('note ')) {
            const colon = text.indexOf(':');
            if (colon < 0) FailFormat('MERMAID_INVALID_NOTE', 'Sequence Note requires ": <text>".', 'mermaid', loc);
            const anchorId = extractNoteParticipant(text.slice(5, colon).trim());
            const target = anchorId ? ensureParticipant(anchorId, undefined, false, line) : nodes[0];
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const annId = `note-${++noteSeq}`;
            annotations.push({
                ID: annId, PageID: pageId, LayerID: layerId, Kind: 'sticky', Text: UnescapeMermaidLabel(text.slice(colon + 1).trim()),
                Position: { X: (target?.Position.X ?? 40) + 20, Y: 110 + events.length * EVENT_STEP_Y }, Size: { Width: NOTE_WIDTH, Height: NOTE_HEIGHT },
                ...(target ? { Anchor: { Kind: 'node', PageID: pageId, ElementID: target.ID } } : {}),
            });
            events.push({ Kind: 'note', AnnotationID: annId });
            continue;
        }
        if (lower.startsWith('activate ') || lower.startsWith('deactivate ') || lower === 'autonumber') continue;
        const msg = parseSequenceMessage(text);
        if (msg) {
            const src = ensureParticipant(msg.From, undefined, false, line), tgt = ensureParticipant(msg.To, undefined, false, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            const edgeId = `msg-${++msgSeq}`;
            edges.push({ ID: edgeId, PageID: pageId, LayerID: layerId, SourceNodeID: src.ID, TargetNodeID: tgt.ID, ...(msg.Label ? { Label: msg.Label } : {}), LineStyle: msg.Dashed ? 'dashed' : 'solid', EndMarker: msg.Open ? 'open-arrow' : 'arrow' });
            events.push({ Kind: msg.Kind, EdgeID: edgeId });
            continue;
        }
        FailFormat('MERMAID_SEQUENCE_SYNTAX_ERROR', `Unrecognized sequenceDiagram statement on line ${line.Line}.`, 'mermaid', loc);
    }
    if (fragmentStack.length > 0) FailFormat('MERMAID_UNCLOSED_FRAGMENT', `Unclosed sequence fragment '${fragmentStack[fragmentStack.length - 1]}'.`, 'mermaid', { File: fileName });
    const h = Math.max(LIFELINE_HEIGHT, 160 + events.length * EVENT_STEP_Y);
    for (const n of nodes) n.Size.Height = h;

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-seq-${SanitizeExportFileStem(fileName, 'sequence')}`,
        Title: SanitizeExportFileStem(fileName, 'Mermaid Sequence Diagram'), Direction: 'horizontal', DefaultRouting: 'straight',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], ...(annotations.length ? { Annotations: annotations } : {}),
        SemanticModel: { Kind: 'sequence', Participants: participants, Events: events },
    };
    return { Document: NormalizeDiagramDocument(rawDoc, { wire: true }), Format: 'mermaid', Warnings: [], Losses: [] };
}

function parseFragmentStart(text: string, lower: string): DiagramSequenceEvent | null {
    const map: ReadonlyArray<[string, 'loop' | 'alt' | 'else' | 'opt' | 'par' | 'phase']> = [
        ['loop', 'loop'], ['alt', 'alt'], ['else', 'else'], ['opt', 'opt'], ['par', 'par'], ['and', 'else'], ['rect', 'phase'],
    ];
    for (const [prefix, kind] of map) {
        if (lower === prefix || lower.startsWith(`${prefix} `) || lower.startsWith(`${prefix}\t`)) {
            const label = UnescapeMermaidLabel(text.slice(prefix.length).trim());
            return label ? { Kind: kind, Label: label } : { Kind: kind };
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
    const orderedIds = (sem ? sem.Participants : pageNodes.map((n) => n.ID)).filter((id) => nodeById.Has(id));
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
    const events: DiagramSequenceEvent[] = sem?.Events ?? pageEdges.map((e) => ({ Kind: e.LineStyle === 'dashed' ? 'return' : 'call', EdgeID: e.ID }));
    const emittedNotes = new DiagramIdSet();

    for (const ev of events) {
        if ('EdgeID' in ev) {
            const e = edgeById.Get(ev.EdgeID);
            if (!e) continue;
            const src = symbols.Lookup(e.SourceNodeID), tgt = symbols.Lookup(e.TargetNodeID);
            if (!src || !tgt) continue;
            if (
                e.SourceCardinality || e.TargetCardinality ||
                (e.StartMarker && e.StartMarker !== 'none') ||
                (e.EndMarker && e.EndMarker !== 'arrow' && e.EndMarker !== 'open-arrow')
            ) {
                losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Sequence message '${e.ID}' markers or cardinalities were flattened.`, PageID: scope.PageID, ElementID: e.ID });
            }
            const op = ev.Kind === 'return' || e.LineStyle === 'dashed' ? (e.EndMarker === 'open-arrow' ? '-->' : '-->>') : e.EndMarker === 'open-arrow' ? '->' : '->>';
            lines.push(`${indent()}${src}${op}${tgt}: ${EscapeMermaidLabel(e.Label ?? '')}`);
        } else if ('AnnotationID' in ev) {
            const note = noteById.Get(ev.AnnotationID);
            const anchorId = note ? (note.Anchor?.Kind === 'node' ? symbols.Lookup(note.Anchor.ElementID) : symbols.Lookup(orderedIds[0] ?? '')) : undefined;
            if (note && anchorId) {
                emittedNotes.Add(note.ID);
                if (note.Card) losses.push({ Code: 'MERMAID_CARD_OMITTED', Message: `Data card on annotation '${note.ID}' cannot be represented in Mermaid sequence export.`, PageID: scope.PageID, ElementID: note.ID });
                lines.push(`${indent()}Note right of ${anchorId}: ${EscapeMermaidLabel(note.Text)}`);
            }
        } else if (ev.Kind === 'end') {
            indentLevel = Math.max(1, indentLevel - 1);
            lines.push(`${indent()}end`);
        } else if (ev.Kind === 'else') {
            lines.push(`${'    '.repeat(Math.max(1, indentLevel - 1))}else${ev.Label ? ` ${EscapeMermaidLabel(ev.Label)}` : ''}`);
        } else {
            lines.push(`${indent()}${ev.Kind === 'phase' ? 'rect' : ev.Kind}${ev.Label ? ` ${EscapeMermaidLabel(ev.Label)}` : ''}`);
            indentLevel++;
        }
    }
    for (const a of pageNotes) {
        if (!emittedNotes.Has(a.ID)) {
            losses.push({ Code: 'MERMAID_ANNOTATION_OMITTED', Message: `Annotation '${a.ID}' was omitted in Mermaid sequence export.`, PageID: scope.PageID, ElementID: a.ID });
        }
    }
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: `${SanitizeExportFileStem(options.FileName ?? normalized.Title, 'sequence')}.mmd`,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: [], Losses: losses,
        },
        options,
    );
}
