/**
 * Shared linear-time token left-boundary helpers for Stage-1 recognizers, context extraction,
 * and immunity masking.
 *
 * Recognizes both:
 * - Zero-width characters stripped during offset-mapped normalization (`U+200B..U+200D`, `U+FEFF`)
 * - JSON string escape sequences (`\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX` preceded by an odd number
 *   of backslashes) so serialized JSON payloads redact PII cleanly without corrupting JSON syntax.
 */

import type { PIIRecognizerContext } from './IPIIRecognizer.js';

const CHAR_BACKSLASH = 0x5c; // '\'

/** Returns `true` if `code` is an ASCII hexadecimal digit (`0-9`, `A-F`, `a-f`). */
export function IsAsciiHexDigitCode(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x46) ||
        (code >= 0x61 && code <= 0x66)
    );
}

/** Returns `true` if `code` is an ASCII word character (`0-9`, `A-Z`, `a-z`, `_`). */
export function IsAsciiWordCode(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x5f
    );
}

/** Returns `true` if `code` is one of the 2-character alphanumeric JSON escape letters (`n`, `r`, `t`, `b`, `f`). */
function isShortJsonEscapeLetter(code: number): boolean {
    return (
        code === 0x6e || // 'n'
        code === 0x72 || // 'r'
        code === 0x74 || // 't'
        code === 0x62 || // 'b'
        code === 0x66 // 'f'
    );
}

/** Returns `true` if an odd number of consecutive backslashes immediately precede `index`. */
function hasOddPrecedingBackslashes(text: string, index: number): boolean {
    let count = 0;
    let i = index - 1;
    while (i >= 0 && text.charCodeAt(i) === CHAR_BACKSLASH) {
        count++;
        i--;
    }
    return (count & 1) === 1;
}

/**
 * Returns `true` if a JSON escape sequence (`\n`, `\r`, `\t`, `\b`, `\f`, or `\uXXXX`
 * preceded by an odd number of backslashes) ends immediately before `pos`.
 */
export function HasJsonEscapeBefore(text: string, pos: number): boolean {
    if (pos < 2 || pos > text.length) {
        return false;
    }
    if (
        isShortJsonEscapeLetter(text.charCodeAt(pos - 1)) &&
        text.charCodeAt(pos - 2) === CHAR_BACKSLASH &&
        hasOddPrecedingBackslashes(text, pos - 1)
    ) {
        return true;
    }
    return (
        pos >= 6 &&
        text.charCodeAt(pos - 5) === 0x75 && // 'u'
        text.charCodeAt(pos - 6) === CHAR_BACKSLASH &&
        IsAsciiHexDigitCode(text.charCodeAt(pos - 4)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos - 3)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos - 2)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos - 1)) &&
        hasOddPrecedingBackslashes(text, pos - 5)
    );
}

/**
 * Returns the character length (`2` for `\n`/`\r`/`\t`/`\b`/`\f`, `6` for `\uXXXX`, or `0` otherwise)
 * of a JSON escape starting at `pos` when `text[pos]` is an unescaped backslash (preceded by an
 * even number of backslashes). Checks `text[pos + 1]` before counting backslashes to guarantee `O(n)`
 * behavior even on long consecutive backslash runs.
 */
export function GetJsonEscapeLengthAt(text: string, pos: number): number {
    if (pos < 0 || pos + 1 >= text.length || text.charCodeAt(pos) !== CHAR_BACKSLASH) {
        return 0;
    }
    const next = text.charCodeAt(pos + 1);
    if (isShortJsonEscapeLetter(next)) {
        return hasOddPrecedingBackslashes(text, pos + 1) ? 2 : 0;
    }
    if (
        next === 0x75 && // 'u'
        pos + 6 <= text.length &&
        IsAsciiHexDigitCode(text.charCodeAt(pos + 2)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos + 3)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos + 4)) &&
        IsAsciiHexDigitCode(text.charCodeAt(pos + 5))
    ) {
        return hasOddPrecedingBackslashes(text, pos + 1) ? 6 : 0;
    }
    return 0;
}

/**
 * Returns `true` if at least one zero-width character (`U+200B..U+200D`, `U+FEFF`) was stripped
 * immediately before normalized position `pos`, acting as a legitimate word-break boundary.
 */
export function HasStrippedZeroWidthBefore(pos: number, context?: PIIRecognizerContext): boolean {
    const mapping = context?.NormalizedMapping;
    if (!mapping || mapping.IsIdentity || !mapping.OriginalIndexMap) {
        return false;
    }
    if (pos <= 0 || pos >= mapping.NormalizedText.length) {
        return false;
    }
    const prevOrigEnd = mapping.OriginalCharEndMap
        ? mapping.OriginalCharEndMap[pos - 1]
        : mapping.MapRangeToOriginal(pos - 1, pos).End;
    const currOrigStart = mapping.OriginalIndexMap[pos];
    if (currOrigStart <= prevOrigEnd) {
        return false;
    }
    for (let k = prevOrigEnd; k < currOrigStart; k++) {
        const code = mapping.OriginalText.charCodeAt(k);
        if (code === 0x200b || code === 0x200c || code === 0x200d || code === 0xfeff) {
            return true;
        }
    }
    return false;
}

/**
 * Shared left-boundary helper returning `true` when either a stripped zero-width separator or
 * a JSON string escape (`\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX`) terminates immediately before `pos`.
 */
export function HasSyntheticLeftBoundary(
    text: string,
    pos: number,
    context?: PIIRecognizerContext
): boolean {
    return HasStrippedZeroWidthBefore(pos, context) || HasJsonEscapeBefore(text, pos);
}

/**
 * Returns the first offset inside `(start, Math.min(start + maxLookahead, end))` immediately
 * following a JSON escape (e.g., when a regex greedily consumes hex digits of `\u0020` before an
 * IPv4 octet or numeric ID), or `-1` if none exists.
 */
export function FindJsonEscapeRetryOffset(
    text: string,
    start: number,
    end: number,
    maxLookahead: number = 4
): number {
    const limit = Math.min(start + maxLookahead, end - 1);
    for (let retry = start + 1; retry <= limit; retry++) {
        if (HasJsonEscapeBefore(text, retry)) {
            return retry;
        }
    }
    return -1;
}
