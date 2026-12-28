import type { DocumentBlockSpec } from './document-blocks.js';

export interface DocumentCodeFence {
    Opening: string;
    Closing?: string;
    Language: string;
    Code: string;
}

export interface DocumentToken {
    Kind: 'markdown' | 'comment' | 'code' | 'mj-block';
    StartLine: number;
    EndLine: number;
    RawText: string;
    /** Content for editorial statistics, excluding inline comments, artwork and directives. */
    VisibleText: string;
    Fence?: DocumentCodeFence;
    BlockSpec?: DocumentBlockSpec;
}

const openingPattern = /^(\s*(?:`{3,}|~{3,})[ \t]*)(\S*)([^\n]*)$/;

/** Preserve the exact delimiter runs, indentation and metadata when editing fenced content. */
export function EditDocumentFence(fence: DocumentCodeFence, code: string, language?: string): string {
    const opening = language === undefined ? fence.Opening :
        fence.Opening.replace(openingPattern, (_line, prefix: string, _lang: string, suffix: string) => prefix + language + suffix);
    return [opening, code, ...(fence.Closing == null ? [] : [fence.Closing])].join('\n');
}

function readFence(lines: string[], start: number, opening: RegExpExecArray): DocumentToken {
    const delimiter = opening[1].trim();
    let end = start + 1;
    while (end < lines.length) {
        const line = lines[end].trim();
        if (line.startsWith(delimiter) && /^(`+|~+)$/.test(line)) break;
        end++;
    }
    const fence = {
        Opening: lines[start], Closing: lines[end], Language: opening[2],
        Code: lines.slice(start + 1, end).join('\n'),
    };
    const raw = lines.slice(start, end + 1).join('\n');
    return {
        Kind: 'code', StartLine: start + 1, EndLine: Math.min(end + 1, lines.length),
        RawText: raw, Fence: fence, VisibleText: fence.Language.toLowerCase() === 'svg' ? '' : fence.Code,
    };
}

function readDirective(lines: string[], start: number): DocumentToken {
    let end = start + 1;
    while (end < lines.length && lines[end].trim() !== ':::') end++;
    const raw = lines.slice(start, end + 1).join('\n');
    let block: DocumentBlockSpec | undefined;
    if (end < lines.length) {
        try {
            const candidate = JSON.parse(lines.slice(start + 1, end).join('\n')) as DocumentBlockSpec;
            if (candidate?.BlockID && candidate.Kind) block = candidate;
        } catch {
            // Malformed directives remain editable Markdown.
        }
    }
    return {
        Kind: block ? 'mj-block' : 'markdown', BlockSpec: block,
        StartLine: start + 1, EndLine: Math.min(end + 1, lines.length), RawText: raw, VisibleText: block ? '' : raw,
    };
}

/** Scan through the last inline or multiline comment on the current line. */
function readProse(lines: string[], start: number): DocumentToken {
    let end = start;
    let offset = 0;
    let visible = '';
    while (true) {
        const line = lines[end];
        const marker = line.indexOf('<!--', offset);
        if (marker < 0) {
            visible += line.slice(offset);
            break;
        }
        visible += line.slice(offset, marker);
        let close = line.indexOf('-->', marker + 4);
        while (close < 0 && end + 1 < lines.length) {
            close = lines[++end].indexOf('-->');
            visible += '\n';
        }
        if (close < 0) break;
        offset = close + 3;
    }
    const standalone = !visible.trim() && lines[start].includes('<!--');
    const raw = lines.slice(start, end + 1).join('\n');
    return {
        Kind: standalone ? 'comment' : 'markdown', StartLine: start + 1, EndLine: end + 1,
        RawText: standalone && end + 1 < lines.length ? raw + '\n' : raw, VisibleText: visible,
    };
}

/** Read each region once. Nothing inside code, comment spans or JSON can open another block. */
export function* TokenizeDocument(markdown: string): Generator<DocumentToken> {
    const lines = (markdown ?? '').split('\n');
    let index = 0;
    while (index < lines.length) {
        const line = lines[index];
        const opening = openingPattern.exec(line.trimEnd());
        const token = opening ? readFence(lines, index, opening) :
            /^\s*:::mj-block(?:\s|$)/.test(line) ? readDirective(lines, index) : readProse(lines, index);
        yield token;
        index = token.EndLine;
    }
}
