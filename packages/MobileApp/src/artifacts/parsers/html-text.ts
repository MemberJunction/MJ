/** Plain text for native display only. Decoded text can contain literal angle brackets. */
const entities: Readonly<Record<string, string>> = {
    amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ',
};

const blockEnds = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'li', 'tr', 'blockquote', 'section', 'article', 'header']);

function afterComment(input: string, start: number): number {
    for (let i = start + '<!--'.length; i < input.length; i++) {
        if (input.startsWith('-->', i)) return i + '-->'.length;
        if (input.startsWith('--!>', i)) return i + '--!>'.length;
    }
    return input.length;
}

/** Only consume arrow-like terminators inside a comment, preserving Mermaid edges. */
export function StripHtmlComments(input: string): string {
    if (!input.includes('<!--')) return input;
    const parts: string[] = [];
    let pos = 0;
    for (let start = input.indexOf('<!--'); start >= 0; start = input.indexOf('<!--', pos)) {
        parts.push(input.slice(pos, start));
        pos = afterComment(input, start);
    }
    parts.push(input.slice(pos));
    return parts.join('');
}

function findTagEnd(input: string, start: number): number {
    let quote = '';
    for (let i = start; i < input.length; i++) {
        const ch = input[i];
        if (quote) {
            if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '>') {
            return i;
        }
    }
    return -1;
}

function isNameEnd(ch: string): boolean {
    return ch === '>' || ch === '/' || ch.trim() === '';
}

// Script and style bodies can contain literal '<' characters that don't open tags.
function skipRawText(input: string, pos: number, name: string): number {
    const close = '</' + name;
    for (let i = pos; i + close.length < input.length; i++) {
        if (input[i] !== '<' || input.slice(i, i + close.length).toLowerCase() !== close) continue;
        if (!isNameEnd(input[i + close.length])) continue;
        const end = findTagEnd(input, i + close.length);
        return end < 0 ? input.length : end + 1;
    }
    return input.length;
}

export function ExtractHtmlText(input: string, mode: 'preview' | 'document'): string {
    const parts: string[] = [];
    const space = mode === 'preview' ? ' ' : '';
    let pos = 0;
    while (pos < input.length) {
        const start = input.indexOf('<', pos);
        if (start < 0) break;
        parts.push(input.slice(pos, start));
        if (input.startsWith('<!--', start)) {
            parts.push(space);
            pos = afterComment(input, start);
            continue;
        }
        const end = findTagEnd(input, start + 1);
        if (end < 0) {
            pos = start;
            break;
        }
        const closing = input[start + 1] === '/';
        const nameStart = start + (closing ? 2 : 1);
        let nameEnd = nameStart;
        while (nameEnd < end && !isNameEnd(input[nameEnd])) nameEnd++;
        const name = input.slice(nameStart, nameEnd).toLowerCase();
        pos = end + 1;
        if (!closing && (name === 'script' || name === 'style')) {
            pos = skipRawText(input, pos, name);
        }
        const br = !closing && name === 'br';
        if (mode === 'preview' && (br || (closing && blockEnds.has(name)))) {
            parts.push(' · ');
        } else {
            parts.push(br ? '\n' : space);
        }
    }
    parts.push(input.slice(pos));
    return parts.join('')
        .replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/gi, (_, name: string) => entities[name.toLowerCase()])
        .trim();
}
