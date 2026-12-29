/**
 * @module @memberjunction/messaging-adapters
 * @description Cuts the text of an artifact to the start that a chat reply previews.
 */

import { TextPreview } from './types.js';

/** Characters a text preview keeps: about one screen of chat text, well under Slack's 3,000-character section limit. */
export const TEXT_PREVIEW_MAX_CHARS = 1_500;

/** Lines a code preview keeps: a short look at the code, not a full listing. */
const CODE_PREVIEW_MAX_LINES = 20;

/** Characters a code preview keeps from one line, so minified code cannot fill the reply. */
const CODE_LINE_MAX_CHARS = 200;

/** Characters kept free for the line that closes a code fence the cut leaves open ("\n```"). */
const FENCE_CLOSE_RESERVE = 4;

/** A Markdown fence line: three or more backticks or tildes at the start of a line. */
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;

/** The start of a text and whether the text continues after it. */
export interface TextStart {
    Text: string;
    Cut: boolean;
}

/**
 * The start of the text, at most `maxChars` characters, cut at the end of a paragraph. A first
 * paragraph longer than the limit is cut at the end of a word. A Markdown code fence that the cut
 * leaves open is closed.
 */
export function StartOfText(text: string, maxChars = TEXT_PREVIEW_MAX_CHARS): TextStart {
    const trimmed = text.trim();
    if (trimmed.length <= maxChars) {
        return { Text: trimmed, Cut: false };
    }
    const kept: string[] = [];
    let length = 0;
    for (const paragraph of trimmed.split(/\n[ \t]*\n/)) {
        const part = paragraph.trimEnd();
        const added = (kept.length > 0 ? 2 : 0) + part.length;
        if (length + added > maxChars - FENCE_CLOSE_RESERVE) {
            break;
        }
        kept.push(part);
        length += added;
    }
    const start = kept.length > 0 ? kept.join('\n\n') : cutAtWord(trimmed, maxChars - FENCE_CLOSE_RESERVE);
    return { Text: closeOpenFence(start), Cut: true };
}

/** A text preview of the start of a text, with `cutNote` as the note when the text continues. */
export function BuildTextStartPreview(title: string, text: string, format: 'markdown' | 'plain', cutNote: string): TextPreview | null {
    const start = StartOfText(text);
    if (!start.Text) {
        return null;
    }
    return { Kind: 'text', Title: title, Format: format, Language: null, Text: start.Text, Note: start.Cut ? cutNote : null };
}

/** A code preview of the first lines of the code, each line shortened to {@link CODE_LINE_MAX_CHARS}. */
export function BuildCodePreview(title: string, code: string, language: string): TextPreview | null {
    const lines = code.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd().split(/\r?\n/);
    if (lines.length === 1 && !lines[0]) {
        return null;
    }
    const shown = lines.slice(0, CODE_PREVIEW_MAX_LINES).map(shortenLine);
    return {
        Kind: 'text',
        Title: title,
        Format: 'code',
        Language: language,
        Text: shown.join('\n'),
        Note: lines.length > shown.length ? `First ${shown.length} of ${lines.length.toLocaleString('en-US')} lines.` : null,
    };
}

function shortenLine(line: string): string {
    return line.length > CODE_LINE_MAX_CHARS ? `${line.slice(0, CODE_LINE_MAX_CHARS - 1)}…` : line;
}

/** The text cut at the last word end before `maxChars`, with an ellipsis. */
function cutAtWord(text: string, maxChars: number): string {
    const slice = text.slice(0, maxChars - 1);
    const wordEnd = slice.search(/\s\S*$/);
    // Cut at a word end only when it keeps most of the text; one very long word is cut anywhere.
    const end = wordEnd > maxChars / 2 ? wordEnd : slice.length;
    return `${slice.slice(0, end).trimEnd()}…`;
}

/** The text with a closing fence line added when it opens a code fence and does not close it. */
function closeOpenFence(text: string): string {
    let openFence: string | null = null;
    for (const line of text.split('\n')) {
        const fence = FENCE_LINE.exec(line)?.[1];
        if (fence && (openFence === null || fence.startsWith(openFence))) {
            openFence = openFence === null ? fence : null;
        }
    }
    return openFence ? `${text}\n${openFence}` : text;
}
