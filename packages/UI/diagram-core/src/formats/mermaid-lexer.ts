/**
 * Single-pass, O(n), ReDoS-safe Mermaid lexer, directive/callback sanitizer,
 * non-advancing token guard, and reversible symbol table (§3.1–3.2, PR1-S14).
 */
import { DiagramIdMap } from '../ids.js';
import {
    AssertFormatNotAborted, DecodeDiagramUtf8, FailFormat, MeasureUtf8ByteLength,
    type DiagramAbortSignalLike, type DiagramFormatLocation, type DiagramMermaidDialect,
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
            if (!trimmed.startsWith('%%')) lines.push({ Text: trimmed, Line: lineNum, Column: lead + 1, Offset: cursor + lead });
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
    for (const s of ACTIVE_SCHEMES) if (lower.includes(s)) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', `Active URI scheme '${s}' is forbidden in Mermaid input.`, 'mermaid', location);
    for (const t of ACTIVE_TAGS) if (lower.includes(t)) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', `Active HTML element '${t}>' is forbidden in Mermaid input.`, 'mermaid', location);
    if (hasInlineEventHandler(lower)) FailFormat('MERMAID_ACTIVE_CONTENT_FORBIDDEN', 'Inline HTML event handler attributes are forbidden in Mermaid input.', 'mermaid', location);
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

export function EscapeMermaidLabel(raw: string): string {
    return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r\n?|\n/g, '<br/>').replace(/\|/g, '#124;');
}

export function UnescapeMermaidLabel(raw: string): string {
    return raw.replace(/<br\s*\/?>/gi, '\n').replace(/#124;/g, '|').replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').trim();
}

export class MermaidSymbolTable {
    private readonly toSafe = new DiagramIdMap<string>();
    private readonly usedSafe = new Set<string>();

    public Allocate(canonicalId: string, prefix: string, fallbackIndex: number): string {
        const existing = this.toSafe.Get(canonicalId);
        if (existing) return existing;
        const cleaned = canonicalId.replace(/[^a-zA-Z0-9_]/g, '_');
        const c0 = cleaned.charCodeAt(0);
        const startsAlpha = cleaned.length > 0 && ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122));
        const reserved = MERMAID_RESERVED_WORDS.has(cleaned.toLowerCase());
        const base = startsAlpha && !reserved ? cleaned : `${prefix}_${reserved ? cleaned : `${fallbackIndex}_${cleaned}`}`;
        let candidate = base, suffix = 2;
        while (this.usedSafe.has(candidate)) candidate = `${base}_${suffix++}`;
        this.usedSafe.add(candidate);
        this.toSafe.Set(canonicalId, candidate);
        return candidate;
    }

    public Lookup(canonicalId: string): string | undefined { return this.toSafe.Get(canonicalId); }
}

export function SplitMermaidStatements(line: MermaidSourceLine): MermaidSourceLine[] {
    const out: MermaidSourceLine[] = [], text = line.Text;
    let inQuotes = false, start = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '"' && text[i - 1] !== '\\') inQuotes = !inQuotes;
        else if (text[i] === ';' && !inQuotes) {
            const slice = text.slice(start, i).trim();
            if (slice) out.push({ Text: slice, Line: line.Line, Column: line.Column + start, Offset: line.Offset + start });
            start = i + 1;
        }
    }
    const tail = text.slice(start).trim();
    if (tail) out.push({ Text: tail, Line: line.Line, Column: line.Column + start, Offset: line.Offset + start });
    return out;
}
