/**
 * ReDoS-safe Mermaid `sequenceDiagram` reader and writer (§3.2, PR1-S15).
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import { DIAGRAM_SCHEMA_VERSION, type DiagramAnnotation, type DiagramDocument, type DiagramEdge, type DiagramNode, type DiagramSequenceEvent } from '../types.js';
import {
    AssertFormatNotAborted, AssertSafeFormatIdentifier, BumpImportedElements,
    CollectUnemittedAnnotationFieldLosses, EncodeDiagramUtf8, EnforceStrictExport, FailFormat,
    FormatIdAllocator, NormalizeImportedDocument, ResolveExportFileStem, SanitizeExportFileStem,
    type DiagramAbortSignalLike, type DiagramExportOptions, type DiagramExportResult,
    type DiagramFormatDiagnostic, type DiagramFormatLocation, type DiagramImportOptions,
    type DiagramImportResult,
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

const MSG_OPS: ReadonlyArray<{ Token: string; Kind: 'call' | 'return'; Dashed: boolean; Open: boolean; Flattened: boolean }> = [
    { Token: '-->>', Kind: 'return', Dashed: true, Open: false, Flattened: false },
    { Token: '->>', Kind: 'call', Dashed: false, Open: false, Flattened: false },
    { Token: '-->', Kind: 'return', Dashed: true, Open: true, Flattened: false },
    { Token: '--x', Kind: 'return', Dashed: true, Open: true, Flattened: true },
    { Token: '--)', Kind: 'return', Dashed: true, Open: true, Flattened: true },
    { Token: '->', Kind: 'call', Dashed: false, Open: true, Flattened: false },
    { Token: '-x', Kind: 'call', Dashed: false, Open: true, Flattened: true },
    { Token: '-)', Kind: 'call', Dashed: false, Open: true, Flattened: true },
];

export function ImportMermaidSequenceDiagram(input: string | Uint8Array, options: DiagramImportOptions = {}): DiagramImportResult {
    const { Lines, Limits } = ScanMermaidLines(input, { FileName: options.FileName, Limits: options.Limits, Signal: options.Signal });
    return ParseMermaidSequenceLines(Lines, Limits, options.FileName, options.Signal);
}

type OpenFragmentKind = 'loop' | 'alt' | 'opt' | 'par' | 'phase';
type SequenceFragmentFrame = OpenFragmentKind | 'critical' | 'break';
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
    const pendingEvents: PendingSeqEvent[] = [], fragmentStack: SequenceFragmentFrame[] = [];
    const warnings: DiagramFormatDiagnostic[] = [], losses: DiagramFormatDiagnostic[] = [];
    const counter = { Count: 0 };
    let explicitTitle: string | undefined;

    const ensureParticipant = (rawId: string, label: string | undefined, isActor: boolean, line: MermaidSourceLine): DiagramNode => {
        const loc: DiagramFormatLocation = { File: fileName, Line: line.Line, Column: line.Column };
        const validId = assertValidSequenceParticipantId(rawId, loc);
        const canonical = CanonicalDiagramKey(validId);
        const existing = nodeById.Get(canonical);
        if (existing) { if (label !== undefined) existing.Label = label; if (isActor) existing.Kind = 'actor'; return existing; }
        BumpImportedElements(counter, limits, 'mermaid', loc);
        const node: DiagramNode = {
            ID: canonical, PageID: '', LayerID: '', Kind: isActor ? 'actor' : 'lifeline', Label: label ?? validId,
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
        const loc: DiagramFormatLocation = { File: fileName, Line: line.Line, Column: line.Column };
        if (lower.startsWith('title:') || lower.startsWith('title ') || lower.startsWith('title\t')) {
            const rawTitle = text.slice(5).replace(/^\s*:\s*/, '').trim();
            if (rawTitle) explicitTitle = UnescapeMermaidLabel(rawTitle);
            continue;
        }
        if (lower.startsWith('participant ') || lower.startsWith('actor ')) {
            const isActor = lower.startsWith('actor '), rest = text.slice(isActor ? 6 : 12).trim();
            const parsedDecl = splitSequenceParticipantAlias(rest);
            ensureParticipant(parsedDecl.RawId, parsedDecl.Label, isActor, line);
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
            } else if (frag.Keyword === 'option') {
                if (fragmentStack.length === 0) FailFormat('MERMAID_UNMATCHED_ELSE', 'Unexpected "option" outside "critical" control fragment.', 'mermaid', loc);
                if (fragmentStack[fragmentStack.length - 1] !== 'critical') {
                    FailFormat('MERMAID_INVALID_FRAGMENT_DIVIDER', `Sequence "option" divider is only valid inside "critical", not "${fragmentStack[fragmentStack.length - 1]}".`, 'mermaid', loc);
                }
                losses.push({
                    Code: 'MERMAID_SEQUENCE_FRAGMENT_FLATTENED',
                    Message: `Sequence 'option' branch on line ${line.Line} was flattened to 'else' inside 'alt'.`,
                    Location: loc,
                });
            } else {
                if (fragmentStack.length >= limits.MermaidMaxNestingDepth) FailFormat('MERMAID_NESTING_LIMIT_EXCEEDED', `Control fragment nesting exceeded limit (${limits.MermaidMaxNestingDepth}).`, 'mermaid', loc);
                const frame: SequenceFragmentFrame = frag.Keyword === 'critical' ? 'critical' : frag.Keyword === 'break' ? 'break' : (frag.Event.Kind as OpenFragmentKind);
                fragmentStack.push(frame);
                if (frag.Keyword === 'critical' || frag.Keyword === 'break') {
                    losses.push({
                        Code: 'MERMAID_SEQUENCE_FRAGMENT_FLATTENED',
                        Message: `Sequence '${frag.Keyword}' fragment on line ${line.Line} was flattened to '${frag.Event.Kind}'.`,
                        Location: loc,
                    });
                }
            }
            pendingEvents.push(frag.Event);
            continue;
        }
        if (lower.startsWith('note ')) {
            const colon = text.indexOf(':');
            if (colon < 0) FailFormat('MERMAID_INVALID_NOTE', 'Sequence Note requires ": <text>".', 'mermaid', loc);
            const parsedNote = parseSequenceNoteClause(text.slice(5, colon).trim(), loc);
            if (parsedNote.Placement !== 'right of') {
                losses.push({
                    Code: 'MERMAID_SEQUENCE_NOTE_PLACEMENT_FLATTENED',
                    Message: `Sequence Note placement '${parsedNote.Placement}' on line ${line.Line} was flattened during import.`,
                    Location: loc,
                });
            }
            const target = parsedNote.ParticipantIDs.length > 0 ? ensureParticipant(parsedNote.ParticipantIDs[0]!, undefined, false, line) : nodes[0];
            if (parsedNote.ParticipantIDs.length > 1) {
                for (let k = 1; k < parsedNote.ParticipantIDs.length; k++) {
                    ensureParticipant(parsedNote.ParticipantIDs[k]!, undefined, false, line);
                }
                losses.push({
                    Code: 'MERMAID_SEQUENCE_NOTE_SPAN_FLATTENED',
                    Message: `Sequence Note spanning (${parsedNote.ParticipantIDs.join(', ')}) on line ${line.Line} was anchored only to '${parsedNote.ParticipantIDs[0]}'.`,
                    Location: loc,
                });
            }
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
        if (lower.startsWith('activate ') || lower.startsWith('deactivate ')) {
            const keyword = lower.startsWith('activate ') ? 'activate' : 'deactivate';
            const targetId = assertValidSequenceParticipantId(text.slice(keyword.length).trim(), loc);
            losses.push({
                Code: 'MERMAID_SEQUENCE_ACTIVATION_OMITTED',
                Message: `Sequence '${keyword} ${targetId}' lifeline activation bar on line ${line.Line} cannot be represented and was omitted.`,
                Location: loc,
            });
            continue;
        }
        if (lower === 'autonumber' || lower.startsWith('autonumber ') || lower.startsWith('autonumber\t')) {
            losses.push({
                Code: 'MERMAID_SEQUENCE_AUTONUMBER_OMITTED',
                Message: `Sequence '${text}' directive on line ${line.Line} cannot be represented and was omitted.`,
                Location: loc,
            });
            continue;
        }
        const msg = parseSequenceMessage(text, loc);
        if (msg) {
            const src = ensureParticipant(msg.From, undefined, false, line), tgt = ensureParticipant(msg.To, undefined, false, line);
            BumpImportedElements(counter, limits, 'mermaid', loc);
            if (msg.FlattenedArrow) {
                losses.push({
                    Code: 'MERMAID_SEQUENCE_MARKER_FLATTENED',
                    Message: `Sequence arrow '${msg.Token}' on line ${line.Line} was flattened to 'open-arrow'.`,
                    Location: loc,
                });
            }
            if (msg.HasActivationShorthand) {
                losses.push({
                    Code: 'MERMAID_SEQUENCE_ACTIVATION_OMITTED',
                    Message: `Sequence activation shorthand on message to '${msg.To}' (line ${line.Line}) was omitted.`,
                    Location: loc,
                });
            }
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
    for (const loss of losses) loss.PageID = pageId;
    for (const warn of warnings) warn.PageID = pageId;
    const events: DiagramSequenceEvent[] = pendingEvents.map((pe) => {
        if ('Edge' in pe) return { Kind: pe.Kind, EdgeID: pe.Edge.ID };
        if ('Annotation' in pe) return { Kind: 'note', AnnotationID: pe.Annotation.ID };
        return pe;
    });

    const rawDoc: DiagramDocument = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: `mermaid-seq-${SanitizeExportFileStem(fileName, 'sequence')}`,
        Title: explicitTitle ?? SanitizeExportFileStem(fileName, 'Mermaid Sequence Diagram'), Direction: 'horizontal', DefaultRouting: 'straight',
        Pages: [{ ID: pageId, Name: 'Page 1', Order: 0 }], Layers: [{ ID: layerId, PageID: pageId, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
        Nodes: nodes, Edges: edges, Groups: [], ...(annotations.length ? { Annotations: annotations } : {}),
        SemanticModel: { Kind: 'sequence', Participants: participants, Events: events },
    };
    return { Document: NormalizeImportedDocument(rawDoc, 'mermaid', fileName), Format: 'mermaid', Warnings: warnings, Losses: losses };
}

function isValidSequenceParticipantId(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('--') || trimmed.endsWith('-')) return false;
    return /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(trimmed);
}

function assertValidSequenceParticipantId(raw: string, loc: DiagramFormatLocation): string {
    const trimmed = raw.trim();
    if (!isValidSequenceParticipantId(trimmed)) {
        FailFormat('MERMAID_INVALID_PARTICIPANT_ID', `Invalid sequence participant identifier '${raw}'.`, 'mermaid', loc);
    }
    return AssertSafeFormatIdentifier(trimmed, 'mermaid', loc, 'MERMAID_FORBIDDEN_IDENTIFIER');
}

function parseFragmentStart(text: string, lower: string): { Event: { Kind: OpenFragmentKind | 'else'; Label?: string }; Keyword: string } | null {
    const map: ReadonlyArray<[string, OpenFragmentKind | 'else']> = [
        ['loop', 'loop'], ['alt', 'alt'], ['else', 'else'], ['opt', 'opt'],
        ['par', 'par'], ['and', 'else'], ['rect', 'phase'],
        ['critical', 'alt'], ['option', 'else'], ['break', 'opt'],
    ];
    for (const [prefix, kind] of map) {
        if (lower === prefix || lower.startsWith(`${prefix} `) || lower.startsWith(`${prefix}\t`)) {
            const label = UnescapeMermaidLabel(text.slice(prefix.length).trim());
            return { Event: label ? { Kind: kind, Label: label } : { Kind: kind }, Keyword: prefix };
        }
    }
    return null;
}

function parseSequenceNoteClause(
    clause: string,
    loc: DiagramFormatLocation,
): { Placement: 'right of' | 'left of' | 'over'; ParticipantIDs: string[] } {
    const m = /^(right of|left of|over)\s+(.+)$/i.exec(clause);
    if (!m) {
        FailFormat('MERMAID_INVALID_NOTE', `Invalid sequence Note placement clause '${clause}'.`, 'mermaid', loc);
    }
    const placement = m[1]!.toLowerCase() as 'right of' | 'left of' | 'over';
    const rawIds = m[2]!.split(',').map((s) => s.trim()).filter(Boolean);
    if (rawIds.length === 0) {
        FailFormat('MERMAID_INVALID_NOTE', `Sequence Note '${clause}' must reference at least one participant.`, 'mermaid', loc);
    }
    const ids = rawIds.map((pid) => assertValidSequenceParticipantId(pid, loc));
    return { Placement: placement, ParticipantIDs: ids };
}

interface ParsedSequenceMessage {
    From: string;
    To: string;
    Label: string;
    Kind: 'call' | 'return';
    Dashed: boolean;
    Open: boolean;
    Token: string;
    FlattenedArrow: boolean;
    HasActivationShorthand: boolean;
}

function isAsciiSpaceCode(code: number): boolean {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function isParticipantStartCharAt(text: string, idx: number): number {
    const cp = text.codePointAt(idx);
    if (cp === undefined) return 0;
    if ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || (cp >= 48 && cp <= 57) || cp === 95) return 1;
    if (cp < 128) return 0;
    const ch = String.fromCodePoint(cp);
    return /^[\p{L}\p{N}]$/u.test(ch) ? ch.length : 0;
}

function isParticipantBodyCharAt(text: string, idx: number): number {
    const startLen = isParticipantStartCharAt(text, idx);
    if (startLen > 0) return startLen;
    const code = text.charCodeAt(idx);
    return code === 46 || code === 45 || code === 32 || code === 9 ? 1 : 0;
}

function isParticipantBodyCharEndingAt(text: string, end: number): number {
    const prevCode = text.charCodeAt(end - 1);
    if (
        (prevCode >= 65 && prevCode <= 90) || (prevCode >= 97 && prevCode <= 122) ||
        (prevCode >= 48 && prevCode <= 57) || prevCode === 95 ||
        prevCode === 46 || prevCode === 45 || prevCode === 32 || prevCode === 9
    ) {
        return 1;
    }
    if (prevCode < 128) return 0;
    const start = prevCode >= 0xdc00 && prevCode <= 0xdfff && end >= 2 ? end - 2 : end - 1;
    const ch = text.slice(start, end);
    return /^[\p{L}\p{N}]$/u.test(ch) ? end - start : 0;
}

/** Splits `<id> as <label>` in a single O(n) pass without regex backtracking on long whitespace runs. */
function splitSequenceParticipantAlias(rest: string): { RawId: string; Label?: string } {
    let i = 0;
    while (i < rest.length) {
        while (i < rest.length && !isAsciiSpaceCode(rest.charCodeAt(i))) i++;
        if (i >= rest.length) break;
        const wsStart = i;
        while (i < rest.length && isAsciiSpaceCode(rest.charCodeAt(i))) i++;
        if (
            i + 2 < rest.length &&
            (rest.charCodeAt(i) === 97 || rest.charCodeAt(i) === 65) &&
            (rest.charCodeAt(i + 1) === 115 || rest.charCodeAt(i + 1) === 83) &&
            isAsciiSpaceCode(rest.charCodeAt(i + 2))
        ) {
            return {
                RawId: rest.slice(0, wsStart).trim(),
                Label: UnescapeMermaidLabel(rest.slice(i + 2).trim()),
            };
        }
    }
    return { RawId: rest };
}

function matchSequenceMessageOp(head: string, idx: number): (typeof MSG_OPS)[number] | undefined {
    if (head.charCodeAt(idx) !== 45) return undefined;
    for (const op of MSG_OPS) {
        if (head.startsWith(op.Token, idx)) return op;
    }
    return undefined;
}

function parseSequenceMessage(text: string, loc: DiagramFormatLocation): ParsedSequenceMessage | null {
    const colon = text.indexOf(':');
    const head = (colon >= 0 ? text.slice(0, colon) : text).trim();
    const label = colon >= 0 ? UnescapeMermaidLabel(text.slice(colon + 1).trim()) : '';
    if (head.length < 3) return null;

    // Single forward pass: maximal prefix of valid participant body chars (including spaces) without '--'.
    let fromPrefixEnd = 0;
    const startCharLen = isParticipantStartCharAt(head, 0);
    if (startCharLen > 0) {
        fromPrefixEnd = startCharLen;
        while (fromPrefixEnd < head.length) {
            const step = isParticipantBodyCharAt(head, fromPrefixEnd);
            if (step === 0) break;
            if (step === 1 && head.charCodeAt(fromPrefixEnd) === 45 && head.charCodeAt(fromPrefixEnd - 1) === 45) {
                fromPrefixEnd--;
                break;
            }
            fromPrefixEnd += step;
        }
    }

    // Single backward pass: earliest index from which head.slice(toStart) has only valid participant chars and no '--'.
    let minValidToStart = head.length;
    if (head.charCodeAt(head.length - 1) !== 45) {
        while (minValidToStart > 0) {
            const step = isParticipantBodyCharEndingAt(head, minValidToStart);
            if (step === 0) break;
            const prevIdx = minValidToStart - step;
            if (step === 1 && head.charCodeAt(prevIdx) === 45 && minValidToStart < head.length && head.charCodeAt(minValidToStart) === 45) break;
            minValidToStart = prevIdx;
        }
    }

    // Single forward scan over candidate operators with O(1) endpoint validation; stop at the first valid operator.
    let sawOperator = false;
    const maxCandidateIdx = Math.min(fromPrefixEnd, head.length - 2);
    for (let idx = 1; idx <= maxCandidateIdx; idx++) {
        const op = matchSequenceMessageOp(head, idx);
        if (!op) continue;
        sawOperator = true;
        let fromEnd = idx;
        while (fromEnd > 0 && isAsciiSpaceCode(head.charCodeAt(fromEnd - 1))) fromEnd--;
        const fromValid = fromEnd > 0 && startCharLen > 0 && head.charCodeAt(fromEnd - 1) !== 45;
        if (!fromValid) continue;

        let afterOp = idx + op.Token.length;
        while (afterOp < head.length && isAsciiSpaceCode(head.charCodeAt(afterOp))) afterOp++;
        const firstAfter = afterOp < head.length ? head.charCodeAt(afterOp) : 0;
        const hasActivation = firstAfter === 43 || firstAfter === 45;
        let toStart = hasActivation ? afterOp + 1 : afterOp;
        if (hasActivation) {
            while (toStart < head.length && isAsciiSpaceCode(head.charCodeAt(toStart))) toStart++;
        }
        const toValid =
            toStart >= minValidToStart &&
            toStart < head.length &&
            isParticipantStartCharAt(head, toStart) > 0 &&
            head.charCodeAt(head.length - 1) !== 45;
        if (toValid) {
            return {
                From: head.slice(0, fromEnd),
                To: head.slice(toStart),
                Label: label,
                Kind: op.Kind,
                Dashed: op.Dashed,
                Open: op.Open,
                Token: op.Token,
                FlattenedArrow: op.Flattened,
                HasActivationShorthand: hasActivation,
            };
        }
    }

    if (!sawOperator) {
        for (let idx = Math.max(1, maxCandidateIdx + 1); idx < head.length - 1; idx++) {
            if (matchSequenceMessageOp(head, idx)) {
                sawOperator = true;
                break;
            }
        }
    }
    if (sawOperator) {
        FailFormat('MERMAID_INVALID_PARTICIPANT_ID', `Invalid participant identifier in sequence message '${head}'.`, 'mermaid', loc);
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
        if (!n.Label.trim()) {
            losses.push({
                Code: 'MERMAID_EMPTY_LABEL_LOST',
                Message: `Blank label on sequence participant '${n.ID}' cannot be represented in Mermaid sequenceDiagram and falls back to '${sid}'.`,
                PageID: scope.PageID,
                ElementID: n.ID,
            });
            lines.push(`    ${role} ${sid}`);
        } else {
            lines.push(n.Label !== sid ? `    ${role} ${sid} as ${EscapeMermaidLabel(n.Label)}` : `    ${role} ${sid}`);
        }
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
            e.LineStyle === 'dotted' ||
            (kind === 'return' && e.LineStyle === 'solid') ||
            (kind === 'call' && e.LineStyle === 'dashed') ||
            e.SourceCardinality || e.TargetCardinality ||
            (e.StartMarker && e.StartMarker !== 'none') ||
            (e.EndMarker && e.EndMarker !== 'arrow' && e.EndMarker !== 'open-arrow')
        ) {
            losses.push({ Code: 'MERMAID_RELATION_FLATTENED', Message: `Sequence message '${e.ID}' markers, line style, or cardinalities were flattened.`, PageID: scope.PageID, ElementID: e.ID });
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
                if (note.Kind !== 'sticky') {
                    losses.push({ Code: 'MERMAID_ANNOTATION_KIND_LOST', Message: `Annotation '${note.ID}' kind '${note.Kind}' becomes 'sticky' in Mermaid sequence export.`, PageID: scope.PageID, ElementID: note.ID });
                }
                CollectUnemittedAnnotationFieldLosses(note, scope.PageID, 'MERMAID', losses);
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
    const fileName = `${ResolveExportFileStem(options.FileName, normalized.Title, 'sequence')}.mmd`;
    AssertGeneratedMermaidSafe(lines, fileName);
    return EnforceStrictExport(
        {
            Format: 'mermaid', MimeType: 'text/vnd.mermaid', FileName: fileName,
            Bytes: EncodeDiagramUtf8(lines.join('\n')), Warnings: scope.Warnings, Losses: losses,
        },
        options,
    );
}
