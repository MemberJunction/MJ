/**
 * @fileoverview Pure, dependency-free scanner for markdown code-protected ranges and
 * `[[EntityName|RecordID|DisplayName]]` / `[[EntityName|RecordID]]` wiki-citation tokens.
 *
 * Part of MJ's single source of truth for in-app link tokens (see `InAppLinkTokens.ts`).
 * Zero UI and zero MJ-runtime dependencies so every surface (Angular, React Native, server,
 * search indexing, notifications) can consume it. Moved here from `@memberjunction/ai-core-plus`.
 *
 * @module @memberjunction/global
 */

import { IsSafeInAppLinkIdentifier } from './LinkSafety';

export interface TextRange {
    Start: number;
    End: number;
}

export interface RawWikiCitationMatch {
    StartIndex: number;
    EndIndex: number;
    RawToken: string;
    EntityName: string;
    RecordID: string;
    DisplayName: string;
    HasExplicitDisplayName: boolean;
    Keys: Record<string, string | number>;
}

interface InlineJsonScanState {
    CachedLineEnd: number;
    FailedLineEnd: number;
    CachedCloseBraces: Map<number, number> | null;
    readonly Stack: number[];
}

/**
 * Returns true when `text` immediately after `openBrace` (`{`) begins like a strict or relaxed
 * JSON object key (`"key":` or `key:`) rather than arbitrary prose/code wrapped in `@{ ... }`.
 */
function startsLikeJsonObjectKey(text: string, openBrace: number, lineEnd: number): boolean {
    let k = openBrace + 1;
    while (k < lineEnd) {
        const ch = text.charCodeAt(k);
        if (ch !== 32 /* space */ && ch !== 9 /* tab */) {
            break;
        }
        k++;
    }
    if (k >= lineEnd) {
        return false;
    }
    const first = text.charCodeAt(k);
    if (first === 34 /* " */) {
        // Strict JSON property key: `"..."` followed by optional whitespace and `:`
        k++;
        while (k < lineEnd) {
            const ch = text.charCodeAt(k);
            if (ch === 92 /* \\ */) {
                k += 2;
                continue;
            }
            if (ch === 34 /* " */) {
                k++;
                break;
            }
            k++;
        }
    } else if (
        (first >= 65 && first <= 90) || // A-Z
        (first >= 97 && first <= 122) || // a-z
        first === 95 || // _
        first === 36 // $
    ) {
        // Relaxed JSON property key: identifier followed by optional whitespace and `:`
        k++;
        while (k < lineEnd) {
            const ch = text.charCodeAt(k);
            if (
                (ch >= 65 && ch <= 90) ||
                (ch >= 97 && ch <= 122) ||
                (ch >= 48 && ch <= 57) ||
                ch === 95 ||
                ch === 36
            ) {
                k++;
            } else {
                break;
            }
        }
    } else {
        return false;
    }

    while (k < lineEnd) {
        const ch = text.charCodeAt(k);
        if (ch !== 32 /* space */ && ch !== 9 /* tab */) {
            return ch === 58 /* : */;
        }
        k++;
    }
    return false;
}

/**
 * Matches a balanced single-line `@{...}` JSON object starting at `openBrace` (`text[openBrace] === '{'`)
 * in amortized O(N): balanced tokens stop at their own closing `}`, line ends are cached across
 * tokens on the same line, non-JSON wrappers (e.g. ``@{ `code` }``) return `-1` immediately, and
 * an unclosed prefix scans its line at most once.
 */
function matchSingleLineJsonTokenEnd(text: string, openBrace: number, state: InlineJsonScanState): number {
    if (openBrace < state.FailedLineEnd) {
        return state.CachedCloseBraces?.get(openBrace) ?? -1;
    }

    const len = text.length;
    if (openBrace >= state.CachedLineEnd) {
        const nlIdx = text.indexOf('\n', openBrace);
        state.CachedLineEnd = nlIdx === -1 ? len : nlIdx;
    }
    const lineEnd = state.CachedLineEnd;
    if (!startsLikeJsonObjectKey(text, openBrace, lineEnd)) {
        return -1;
    }

    const stack = state.Stack;
    stack.length = 0;
    stack.push(openBrace);

    let localMatches: Map<number, number> | null = null;
    let inStr = false;
    for (let j = openBrace + 1; j < lineEnd; j++) {
        const ch = text.charCodeAt(j);
        if (inStr) {
            if (ch === 92 /* \\ */) {
                j++;
                continue;
            }
            if (ch === 34 /* " */) {
                inStr = false;
            }
            continue;
        }
        if (ch === 34 /* " */) {
            inStr = true;
            continue;
        }
        if (ch === 96 /* ` */) {
            // Unquoted backticks are never valid JSON syntax; let the Markdown inline-code scanner handle them
            return -1;
        }
        if (ch === 123 /* { */) {
            stack.push(j);
        } else if (ch === 125 /* } */) {
            const matchedOpen = stack.pop()!;
            if (stack.length === 0) {
                return j;
            }
            if (!localMatches) {
                localMatches = new Map<number, number>();
            }
            localMatches.set(matchedOpen, j);
        }
    }

    state.FailedLineEnd = lineEnd;
    state.CachedCloseBraces = localMatches;
    return -1;
}

/**
 * Finds all character ranges `[Start, End)` inside fenced code blocks (``` / ~~~)
 * and inline backtick code spans so citation parsers never touch code examples.
 *
 * Also skips balanced single-line `@{...}` JSON tokens encountered outside code spans so
 * literal backticks inside valid JSON string values (e.g. `@{type:"app", params:{"q":"a`b"}}`)
 * cannot pair with later Markdown backticks and corrupt code-range detection.
 */
export function FindMarkdownCodeRanges(text: string): TextRange[] {
    if (!text) return [];

    const ranges: TextRange[] = [];
    const len = text.length;
    const hasBackticks = text.includes('`');
    const jsonScanState: InlineJsonScanState | null =
        hasBackticks && text.includes('@{')
            ? { CachedLineEnd: -1, FailedLineEnd: -1, CachedCloseBraces: null, Stack: [] }
            : null;
    let i = 0;

    while (i < len) {
        // Check for fenced code block at start of text or immediately after a newline
        // (including inside CommonMark blockquotes such as `> ```json`).
        const atLineStart = i === 0 || text[i - 1] === '\n';
        if (atLineStart) {
            let lineCursor = i;
            let blockquoteDepth = 0;
            while (lineCursor < len) {
                let probe = lineCursor;
                let spaces = 0;
                while (probe < len && text[probe] === ' ' && spaces < 3) {
                    probe++;
                    spaces++;
                }
                if (probe < len && text[probe] === '>') {
                    blockquoteDepth++;
                    probe++;
                    if (probe < len && (text[probe] === ' ' || text[probe] === '\t')) {
                        probe++;
                    }
                    lineCursor = probe;
                } else {
                    break;
                }
            }
            let leadingSpaces = 0;
            while (lineCursor < len && text[lineCursor] === ' ' && leadingSpaces < 3) {
                lineCursor++;
                leadingSpaces++;
            }
            const fenceChar = text[lineCursor];
            if (fenceChar === '`' || fenceChar === '~') {
                let fenceLen = 0;
                while (lineCursor + fenceLen < len && text[lineCursor + fenceLen] === fenceChar) {
                    fenceLen++;
                }
                if (fenceLen >= 3) {
                    // Info string for backtick fences must not contain backticks (CommonMark)
                    const lineEnd = text.indexOf('\n', lineCursor + fenceLen);
                    const infoStr = lineEnd === -1
                        ? text.slice(lineCursor + fenceLen)
                        : text.slice(lineCursor + fenceLen, lineEnd);
                    if (fenceChar === '~' || !infoStr.includes('`')) {
                        const blockStart = i;
                        let scanPos = lineEnd === -1 ? len : lineEnd + 1;
                        let blockEnd = len;

                        while (scanPos < len) {
                            const nextNl = text.indexOf('\n', scanPos);
                            const rowEnd = nextNl === -1 ? len : nextNl;
                            const row = text.slice(scanPos, rowEnd).replace(/\r$/, '');

                            let innerRow = row;
                            if (blockquoteDepth > 0) {
                                let rowDepth = 0;
                                let rowCursor = 0;
                                while (rowDepth < blockquoteDepth && rowCursor < row.length) {
                                    let p = rowCursor;
                                    let sp = 0;
                                    while (p < row.length && row[p] === ' ' && sp < 3) {
                                        p++;
                                        sp++;
                                    }
                                    if (p < row.length && row[p] === '>') {
                                        rowDepth++;
                                        p++;
                                        if (p < row.length && (row[p] === ' ' || row[p] === '\t')) {
                                            p++;
                                        }
                                        rowCursor = p;
                                    } else {
                                        break;
                                    }
                                }
                                if (rowDepth < blockquoteDepth) {
                                    // Leaving the blockquote closes the quoted fenced code block
                                    blockEnd = scanPos;
                                    break;
                                }
                                innerRow = row.slice(rowCursor);
                            }

                            const closeMatch = innerRow.match(
                                fenceChar === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/
                            );
                            if (closeMatch && closeMatch[1].length >= fenceLen) {
                                blockEnd = nextNl === -1 ? len : nextNl + 1;
                                break;
                            }
                            scanPos = nextNl === -1 ? len : nextNl + 1;
                        }

                        ranges.push({ Start: blockStart, End: blockEnd });
                        i = blockEnd;
                        continue;
                    }
                }
            }
        }

        // Skip balanced single-line `@{...}` JSON tokens outside code spans so literal backticks
        // inside a JSON string value cannot start a phantom inline code span.
        if (jsonScanState && text[i] === '@' && i + 1 < len && text[i + 1] === '{') {
            const closeBrace = matchSingleLineJsonTokenEnd(text, i + 1, jsonScanState);
            if (closeBrace !== -1) {
                i = closeBrace + 1;
                continue;
            }
        }

        // Check for inline code span (run of N backticks closed by an exact run of N backticks)
        if (text[i] === '`') {
            const spanStart = i;
            let tickCount = 0;
            while (i < len && text[i] === '`') {
                tickCount++;
                i++;
            }

            let search = i;
            let matchedEnd = -1;
            while (search < len) {
                if (text[search] === '`') {
                    let closeCount = 0;
                    while (search + closeCount < len && text[search + closeCount] === '`') {
                        closeCount++;
                    }
                    if (closeCount === tickCount) {
                        matchedEnd = search + closeCount;
                        break;
                    }
                    search += closeCount;
                } else {
                    search++;
                }
            }

            if (matchedEnd !== -1) {
                ranges.push({ Start: spanStart, End: matchedEnd });
                i = matchedEnd;
            }
            continue;
        }

        i++;
    }

    return ranges;
}

/**
 * Returns true if character offset `pos` lies within any protected code range.
 * Uses binary search (`O(log K)`) over the sorted, non-overlapping ranges emitted
 * by {@link FindMarkdownCodeRanges}.
 */
export function IsIndexInCodeRange(pos: number, codeRanges: readonly TextRange[]): boolean {
    let low = 0;
    let high = codeRanges.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const range = codeRanges[mid];
        if (pos < range.Start) {
            high = mid - 1;
        } else if (pos >= range.End) {
            low = mid + 1;
        } else {
            return true;
        }
    }
    return false;
}

/**
 * Parses the RecordID segment of a wiki citation into a primary-key map.
 * Supports single primary keys (e.g. UUID or numeric ID -> `{ ID: recordId }`)
 * as well as composite keys (`Key1=Val1;Key2=Val2` -> `{ Key1: 'Val1', Key2: 'Val2' }`).
 */
export function ParseWikiCitationKeys(recordId: string): Record<string, string | number> {
    const trimmed = recordId.trim();
    if (!trimmed) {
        return {};
    }

    if (trimmed.includes('=')) {
        const parsed: Record<string, string | number> = {};
        const segments = trimmed.split(';');
        for (const segment of segments) {
            const eqIdx = segment.indexOf('=');
            if (eqIdx <= 0) continue;
            const key = segment.slice(0, eqIdx).trim();
            const val = segment.slice(eqIdx + 1).trim();
            if (key && val) {
                parsed[key] = val;
            }
        }
        if (Object.keys(parsed).length > 0) {
            return parsed;
        }
    }

    return { ID: trimmed };
}

/**
 * Scans `text` for valid `[[EntityName|RecordID|DisplayName]]` and `[[EntityName|RecordID]]`
 * wiki-citation tokens outside fenced code blocks and inline code spans.
 */
export function ScanWikiCitationTokens(
    text: string,
    precomputedCodeRanges?: readonly TextRange[]
): RawWikiCitationMatch[] {
    if (!text || !text.includes('[[')) {
        return [];
    }

    const codeRanges = precomputedCodeRanges ?? FindMarkdownCodeRanges(text);
    const matches: RawWikiCitationMatch[] = [];
    const regex = /\[\[([^\]\[\r\n]+)\]\]/g;

    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        const startIndex = match.index;
        const rawToken = match[0];
        const endIndex = startIndex + rawToken.length;

        if (IsIndexInCodeRange(startIndex, codeRanges)) {
            continue;
        }

        const inner = match[1];
        const parts = inner.split('|');
        if (parts.length < 2) {
            continue;
        }

        const entityName = parts[0].trim();
        const recordId = parts[1].trim();
        // Skip [[app:...]] direct app-navigation chips so they are never treated as entity record citations.
        // Same identifier policy as every other in-app link surface (no control chars / unsafe schemes).
        if (!entityName || !recordId || /^app\s*:/i.test(entityName) || !IsSafeInAppLinkIdentifier(entityName)) {
            continue;
        }

        const rawDisplayName = parts.length >= 3 ? parts.slice(2).join('|').trim() : '';
        const hasExplicitDisplayName = rawDisplayName.length > 0;
        const displayName = hasExplicitDisplayName ? rawDisplayName : entityName;
        const keys = ParseWikiCitationKeys(recordId);

        matches.push({
            StartIndex: startIndex,
            EndIndex: endIndex,
            RawToken: rawToken,
            EntityName: entityName,
            RecordID: recordId,
            DisplayName: displayName,
            HasExplicitDisplayName: hasExplicitDisplayName,
            Keys: keys,
        });
    }

    return matches;
}

/**
 * Replaces `[[EntityName|RecordID|DisplayName]]` and `[[EntityName|RecordID]]` tokens
 * outside markdown code blocks/spans with their plain-text display name.
 */
export function ReplaceWikiCitationsWithPlainText(text: string): string {
    const matches = ScanWikiCitationTokens(text);
    if (matches.length === 0) {
        return text;
    }

    const parts: string[] = [];
    let cursor = 0;
    for (const m of matches) {
        if (m.StartIndex > cursor) {
            parts.push(text.slice(cursor, m.StartIndex));
        }
        parts.push(m.DisplayName);
        cursor = m.EndIndex;
    }
    if (cursor < text.length) {
        parts.push(text.slice(cursor));
    }
    return parts.join('');
}
