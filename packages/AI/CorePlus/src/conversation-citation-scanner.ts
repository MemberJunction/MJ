/**
 * Pure, dependency-free scanner for markdown code-protected ranges and
 * `[[EntityName|RecordID|DisplayName]]` / `[[EntityName|RecordID]]` wiki-citation tokens.
 *
 * Kept separate from `conversation-citations.ts` so `ConversationUtility.ToPlainText` can
 * strip wiki citations without introducing a circular dependency with `conversation-citations.ts`.
 */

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
    let failedJsonLineEnd = -1;
    let cachedLineCloseBraces: Map<number, number> | null = null;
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
        // inside a JSON string value cannot start a phantom inline code span. Amortized O(N):
        // each token stops at its own closing `}`, and an unclosed prefix scans its line at most once.
        if (hasBackticks && text[i] === '@' && i + 1 < len && text[i + 1] === '{') {
            const openBrace = i + 1;
            let closeBrace = -1;
            if (openBrace < failedJsonLineEnd) {
                closeBrace = cachedLineCloseBraces?.get(openBrace) ?? -1;
            } else {
                const nlIdx = text.indexOf('\n', openBrace);
                const lineEnd = nlIdx === -1 ? len : nlIdx;
                const localStack: number[] = [openBrace];
                const localMatches = new Map<number, number>();
                let inStr = false;
                for (let j = openBrace + 1; j < lineEnd; j++) {
                    const ch = text[j];
                    if (inStr) {
                        if (ch === '\\') {
                            j++;
                            continue;
                        }
                        if (ch === '"') {
                            inStr = false;
                        }
                        continue;
                    }
                    if (ch === '"') {
                        inStr = true;
                        continue;
                    }
                    if (ch === '{') {
                        localStack.push(j);
                    } else if (ch === '}') {
                        const matchedOpen = localStack.pop()!;
                        if (localStack.length === 0) {
                            closeBrace = j;
                            break;
                        }
                        localMatches.set(matchedOpen, j);
                    }
                }
                if (closeBrace === -1) {
                    failedJsonLineEnd = lineEnd;
                    cachedLineCloseBraces = localMatches;
                }
            }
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
        if (!entityName || !recordId || /^app\s*:/i.test(entityName)) {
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
