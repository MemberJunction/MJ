/**
 * Windowed context-word score booster (Presidio-inspired).
 *
 * Extracts lowercased word tokens and phrase windows around each candidate span plus
 * caller-supplied context hints (e.g., JSON property or database column names) to boost
 * positive matches and penalize false-positive contexts (`order`, `invoice`, `ticket`, `zip`, `commit`, `build`, `port`).
 */

import { FindSyntheticMarkerIntervals } from '../normalizer/ImmunityMask.js';
import type { TextOffsetRange } from '../normalizer/OffsetMappedNormalizer.js';
import { GetJsonEscapeLengthAt } from './TokenBoundaries.js';

/** Default lookbehind character window before a candidate span for context extraction. */
export const DEFAULT_CONTEXT_LOOKBEHIND_CHARS = 80; // Captures preceding labels/sentences without pulling unrelated paragraphs

/** Default lookahead character window after a candidate span for context extraction. */
export const DEFAULT_CONTEXT_LOOKAHEAD_CHARS = 40; // Captures trailing qualifiers (e.g., "(SSN)") tightly adjacent to the span

/** Default negative context words that penalize ambiguous numeric candidates. */
export const DEFAULT_NEGATIVE_CONTEXT_WORDS: readonly string[] = [
    'order',
    'invoice',
    'ticket',
    'zip',
    'zipcode',
    'postal',
    'commit',
    'build',
    'port',
    'version',
    'release',
    'issue',
    'pr',
    'sha',
];

/** Options controlling context-window extraction. */
export interface ContextBoosterOptions {
    LookbehindChars?: number;
    LookaheadChars?: number;
    CallerContextWords?: readonly string[];
    /**
     * Sorted non-overlapping intervals (e.g., synthetic placeholders and redaction markers)
     * excluded from the context window so prior redaction labels cannot boost adjacent values.
     */
    ExcludedIntervals?: readonly TextOffsetRange[];
}

/** Result of evaluating context words around a single candidate span. */
export interface ContextBoostResult {
    FinalScore: number;
    ContextBoost: number;
    MatchedPositiveWords: string[];
    MatchedNegativeWords: string[];
}

interface CompiledPhraseEntry {
    Original: string;
    Tokens: readonly string[];
}

interface CompiledWordList {
    SingleWordToOriginals: ReadonlyMap<string, readonly string[]>;
    PhrasesByFirstWord: ReadonlyMap<string, readonly CompiledPhraseEntry[]>;
    MinLenByFirstChar: Uint8Array;
    MaxLenByFirstChar: Uint8Array;
}

const ASCII_TABLE_SIZE = 128; // Lookup table covering all ASCII token-start characters (`0-9`, `a-z`, `#`)
const UNSET_MIN_LEN = 255; // Sentinel meaning no compiled context word starts with that ASCII character
const ALL_ASCII_LETTERS_MASK = 0x03ff_ffff; // Bitmask with all 26 ASCII letter bits (`a`..`z`) set
const MAX_CLIPPED_JSON_ESCAPE_LOOKBACK = 5; // Earliest backslash offset before rangeStart for a 6-char \uXXXX escape to extend past rangeStart
const COMPILED_LIST_CACHE = new WeakMap<readonly string[], CompiledWordList>();
const COMPILED_PLURAL_LIST_CACHE = new WeakMap<readonly string[], CompiledWordList>();
const LETTER_MASKS_CACHE = new WeakMap<readonly string[], readonly number[]>();

// ASCII token lookup table: 0 = non-token, 1 = lowercase/digit, 2 = uppercase letter, 3 = '#' (trailing suffix)
const TOKEN_CHAR_CLASS = new Uint8Array(ASCII_TABLE_SIZE);
for (let c = 0x30; c <= 0x39; c++) {
    TOKEN_CHAR_CLASS[c] = 1;
}
for (let c = 0x41; c <= 0x5a; c++) {
    TOKEN_CHAR_CLASS[c] = 2;
}
for (let c = 0x61; c <= 0x7a; c++) {
    TOKEN_CHAR_CLASS[c] = 1;
}
TOKEN_CHAR_CLASS[0x23] = 3; // '#'

/** Returns the exclusive end offset of `[tokenStart, tokenEnd)` with any trailing `#` characters stripped. */
function trimTrailingHashesEnd(input: string, tokenStart: number, tokenEnd: number): number {
    let end = tokenEnd;
    while (end > tokenStart && input.charCodeAt(end - 1) === 0x23) {
        end--;
    }
    return end;
}

/** Advances `pos` across a single context token starting at `pos`, terminating inclusively on a trailing `#`. */
function advanceSingleContextToken(input: string, start: number, rangeEnd: number): number {
    let pos = start;
    while (pos < rangeEnd) {
        const code = input.charCodeAt(pos);
        const cls = code < ASCII_TABLE_SIZE ? TOKEN_CHAR_CLASS[code] : 0;
        if (cls === 0) {
            break;
        }
        pos++;
        if (cls === 3 && pos > start + 1) {
            break;
        }
    }
    return pos;
}

function matchesSpecLengthBounds(
    spec: CompiledWordList | null,
    firstLower: number,
    tokLen: number,
    hasStripped: boolean,
    strippedLen: number
): number {
    if (spec === null) {
        return 0;
    }
    const minLen = spec.MinLenByFirstChar[firstLower];
    const maxLen = spec.MaxLenByFirstChar[firstLower];
    let flags = 0;
    if (tokLen >= minLen && tokLen <= maxLen) {
        flags |= 1;
    }
    if (hasStripped && strippedLen >= minLen && strippedLen <= maxLen) {
        flags |= 2;
    }
    return flags;
}

/** Normalizes a phrase into space-collapsed lowercase text for boundary-safe matching. */
function normalizeWindowText(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
}

function recordFirstCharBounds(minByChar: Uint8Array, maxByChar: Uint8Array, word: string): void {
    const code = word.charCodeAt(0);
    if (code >= ASCII_TABLE_SIZE) {
        return;
    }
    const len = Math.min(254, word.length);
    if (len < minByChar[code]) {
        minByChar[code] = len;
    }
    if (len > maxByChar[code]) {
        maxByChar[code] = len;
    }
}

/**
 * Computes a 26-bit mask of ASCII letters (`a` = bit 0 .. `z` = bit 25) present anywhere in `text`.
 * Exits early once all 26 letter bits are set.
 */
export function ComputeAsciiLetterMask(text: string): number {
    let mask = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0x61 && code <= 0x7a) {
            mask |= 1 << (code - 0x61);
            if (mask === ALL_ASCII_LETTERS_MASK) {
                return mask;
            }
        } else if (code >= 0x41 && code <= 0x5a) {
            mask |= 1 << (code - 0x41);
            if (mask === ALL_ASCII_LETTERS_MASK) {
                return mask;
            }
        }
    }
    return mask;
}

/**
 * Returns `true` if `docLetterMask` contains every required ASCII letter for at least one entry in `entries`.
 * When `false`, no entry in `entries` can mathematically match anywhere in the document or caller context.
 */
export function HasRequiredLettersForAnyWord(docLetterMask: number, entries: readonly string[]): boolean {
    if (entries.length === 0) {
        return false;
    }
    let masks = LETTER_MASKS_CACHE.get(entries);
    if (!masks) {
        const computed: number[] = [];
        for (const entry of entries) {
            computed.push(ComputeAsciiLetterMask(entry));
        }
        masks = computed;
        LETTER_MASKS_CACHE.set(entries, masks);
    }
    for (let i = 0; i < masks.length; i++) {
        const req = masks[i];
        if ((docLetterMask & req) === req) {
            return true;
        }
    }
    return false;
}

/**
 * Derives the simple English plural form of a normalized lowercase single-word context label
 * (e.g., `ssn` -> `ssns`, `ein` -> `eins`, `phone` -> `phones`, `address` -> `addresses`),
 * returning `null` for tokens that should not be pluralized (single-char, `#`-suffixed, or already ending in `s` except `ss`).
 */
function simplePluralForm(norm: string): string | null {
    if (norm.length < 2 || norm.includes('#')) {
        return null;
    }
    if (norm.endsWith('ss') || norm.endsWith('sh') || norm.endsWith('ch') || norm.endsWith('x') || norm.endsWith('z')) {
        return norm + 'es';
    }
    if (norm.endsWith('s')) {
        return null;
    }
    return norm + 's';
}

function addSingleWordMapping(
    singleMap: Map<string, string[]>,
    minByChar: Uint8Array,
    maxByChar: Uint8Array,
    key: string,
    original: string
): void {
    const list = singleMap.get(key);
    if (list) {
        if (!list.includes(original)) {
            list.push(original);
        }
    } else {
        singleMap.set(key, [original]);
    }
    recordFirstCharBounds(minByChar, maxByChar, key);
}

/** Compiles a recognizer's word/phrase list once and caches it via `WeakMap` tied to array lifetime. */
function getCompiledWordList(entries: readonly string[], allowSimplePlurals: boolean = false): CompiledWordList {
    const cache = allowSimplePlurals ? COMPILED_PLURAL_LIST_CACHE : COMPILED_LIST_CACHE;
    const cached = cache.get(entries);
    if (cached) {
        return cached;
    }

    const singleMap = new Map<string, string[]>();
    const phrasesByFirst = new Map<string, CompiledPhraseEntry[]>();
    const minByChar = new Uint8Array(ASCII_TABLE_SIZE).fill(UNSET_MIN_LEN);
    const maxByChar = new Uint8Array(ASCII_TABLE_SIZE);

    for (const entry of entries) {
        const norm = normalizeWindowText(entry);
        if (norm.length === 0) {
            continue;
        }
        if (!norm.includes(' ')) {
            addSingleWordMapping(singleMap, minByChar, maxByChar, norm, entry);
            if (allowSimplePlurals) {
                const plural = simplePluralForm(norm);
                if (plural) {
                    addSingleWordMapping(singleMap, minByChar, maxByChar, plural, entry);
                }
            }
        } else {
            const parts = norm.split(' ');
            const first = parts[0];
            const list = phrasesByFirst.get(first);
            if (list) {
                list.push({ Original: entry, Tokens: parts });
            } else {
                phrasesByFirst.set(first, [{ Original: entry, Tokens: parts }]);
            }
            recordFirstCharBounds(minByChar, maxByChar, first);
            if (allowSimplePlurals) {
                const lastIdx = parts.length - 1;
                const pluralLast = simplePluralForm(parts[lastIdx]);
                if (pluralLast) {
                    const pluralParts = parts.slice();
                    pluralParts[lastIdx] = pluralLast;
                    phrasesByFirst.get(first)!.push({ Original: entry, Tokens: pluralParts });
                }
            }
        }
    }

    const compiled: CompiledWordList = {
        SingleWordToOriginals: singleMap,
        PhrasesByFirstWord: phrasesByFirst,
        MinLenByFirstChar: minByChar,
        MaxLenByFirstChar: maxByChar,
    };
    cache.set(entries, compiled);
    return compiled;
}

/** Extracts `text.slice(sliceStart, sliceEnd)` with any overlapping sorted `excluded` intervals blanked out. */
function sliceExcludingIntervals(
    text: string,
    sliceStart: number,
    sliceEnd: number,
    excluded: readonly TextOffsetRange[]
): string {
    if (sliceStart >= sliceEnd) {
        return '';
    }
    if (excluded.length === 0) {
        return text.slice(sliceStart, sliceEnd);
    }

    let lo = 0;
    let hi = excluded.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (excluded[mid].End <= sliceStart) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    if (lo >= excluded.length || excluded[lo].Start >= sliceEnd) {
        return text.slice(sliceStart, sliceEnd);
    }

    let out = '';
    let cursor = sliceStart;
    for (let i = lo; i < excluded.length && excluded[i].Start < sliceEnd; i++) {
        const interval = excluded[i];
        if (interval.Start > cursor) {
            out += text.slice(cursor, interval.Start);
        }
        out += ' ';
        cursor = Math.max(cursor, Math.min(interval.End, sliceEnd));
    }
    if (cursor < sliceEnd) {
        out += text.slice(cursor, sliceEnd);
    }
    return out;
}

/** Strips synthetic placeholder/redaction markers from a raw slice when no precomputed mask was passed. */
function stripMarkersIfPresent(slice: string): string {
    if (!slice.includes('[[PII:') && !slice.includes('[REDACTED_') && !slice.includes('[HASH:')) {
        return slice;
    }
    const markers = FindSyntheticMarkerIntervals(slice);
    return sliceExcludingIntervals(slice, 0, slice.length, markers);
}

function isContextTokenCode(code: number): boolean {
    return code < ASCII_TABLE_SIZE && TOKEN_CHAR_CLASS[code] !== 0;
}

function pushScannedToken(
    input: string,
    tokenStart: number,
    tokenEnd: number,
    needsLower: boolean,
    tokens: Set<string>,
    wordsOut: string[]
): void {
    const raw = input.slice(tokenStart, tokenEnd);
    const word = needsLower ? raw.toLowerCase() : raw;
    tokens.add(word);
    const strippedEnd = input.charCodeAt(tokenEnd - 1) === 0x23 ? trimTrailingHashesEnd(input, tokenStart, tokenEnd) : tokenEnd;
    if (strippedEnd < tokenEnd && strippedEnd > tokenStart) {
        const stripped = word.slice(0, strippedEnd - tokenStart);
        tokens.add(stripped);
        wordsOut.push(stripped);
    } else {
        wordsOut.push(word);
    }
}

/**
 * Advances `rangeStart` past the trailing fragment of a JSON escape (`\n`, `\r`, `\t`, `\b`, `\f`,
 * or `\uXXXX`) whose backslash begins strictly before `rangeStart` and extends past `rangeStart`.
 * Escapes starting at or after `rangeStart` are left untouched for the normal token scanner.
 */
function skipLeadingClippedJsonEscape(input: string, rangeStart: number, rangeEnd: number): number {
    if (rangeStart <= 0 || rangeStart >= rangeEnd) {
        return rangeStart;
    }
    const minEscStart = Math.max(0, rangeStart - MAX_CLIPPED_JSON_ESCAPE_LOOKBACK);
    for (let escStart = rangeStart - 1; escStart >= minEscStart; escStart--) {
        const escLen = GetJsonEscapeLengthAt(input, escStart);
        if (escLen > 0 && escStart + escLen > rangeStart) {
            return Math.min(escStart + escLen, rangeEnd);
        }
    }
    return rangeStart;
}

/**
 * Single-pass ASCII token scanner collecting lowercased `[a-z0-9#]+` tokens over `[rangeStart, rangeEnd)`.
 * Tokens ending in `#` (e.g., `SSN#`, `License#`) terminate at `#` and emit both raw and stripped forms.
 * JSON string escapes (`\n`, `\r`, `\t`, `\b`, `\f`, `\uXXXX`) act as separators rather than word prefixes.
 */
function scanContextTokensRange(
    input: string,
    rangeStart: number,
    rangeEnd: number,
    tokens: Set<string>,
    wordsOut: string[]
): void {
    const startIdx = skipLeadingClippedJsonEscape(input, rangeStart, rangeEnd);
    let tokenStart = -1;
    let needsLower = false;
    for (let i = startIdx; i <= rangeEnd; i++) {
        const code = i < rangeEnd ? input.charCodeAt(i) : 0;
        const cls = code < ASCII_TABLE_SIZE ? TOKEN_CHAR_CLASS[code] : 0;
        if (cls === 3 && tokenStart >= 0) {
            pushScannedToken(input, tokenStart, i + 1, needsLower, tokens, wordsOut);
            tokenStart = -1;
            needsLower = false;
        } else if (cls !== 0) {
            if (tokenStart < 0) {
                tokenStart = i;
                needsLower = cls === 2;
            } else if (cls === 2) {
                needsLower = true;
            }
        } else {
            if (tokenStart >= 0) {
                pushScannedToken(input, tokenStart, i, needsLower, tokens, wordsOut);
                tokenStart = -1;
                needsLower = false;
            }
            if (code === 0x5c) {
                const escLen = GetJsonEscapeLengthAt(input, i);
                if (escLen > 0) {
                    i += escLen - 1;
                }
            }
        }
    }
}

/** Extracts the lowercased window surrounding `[start, end)` plus caller-supplied context words. */
export function ExtractContextWindow(
    normalizedText: string,
    start: number,
    end: number,
    options?: ContextBoosterOptions
): { NormalizedWindow: string; Tokens: Set<string> } {
    const lookbehind = options?.LookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
    const lookahead = options?.LookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;
    const beforeStart = skipLeadingClippedJsonEscape(normalizedText, Math.max(0, start - lookbehind), start);
    const afterEnd = Math.min(normalizedText.length, end + lookahead);
    const afterStart = skipLeadingClippedJsonEscape(normalizedText, end, afterEnd);

    const tokens = new Set<string>();
    const words: string[] = [];

    if (options?.ExcludedIntervals !== undefined) {
        if (options.ExcludedIntervals.length === 0) {
            scanContextTokensRange(normalizedText, beforeStart, start, tokens, words);
            scanContextTokensRange(normalizedText, afterStart, afterEnd, tokens, words);
        } else {
            const before = sliceExcludingIntervals(normalizedText, beforeStart, start, options.ExcludedIntervals);
            const after = sliceExcludingIntervals(normalizedText, afterStart, afterEnd, options.ExcludedIntervals);
            scanContextTokensRange(before, 0, before.length, tokens, words);
            scanContextTokensRange(after, 0, after.length, tokens, words);
        }
    } else {
        const before = stripMarkersIfPresent(normalizedText.slice(beforeStart, start));
        const after = stripMarkersIfPresent(normalizedText.slice(afterStart, afterEnd));
        scanContextTokensRange(before, 0, before.length, tokens, words);
        scanContextTokensRange(after, 0, after.length, tokens, words);
    }

    if (options?.CallerContextWords && options.CallerContextWords.length > 0) {
        for (const cw of options.CallerContextWords) {
            scanContextTokensRange(cw, 0, cw.length, tokens, words);
        }
    }
    return { NormalizedWindow: words.join(' '), Tokens: tokens };
}

/**
 * Verifies whether the remaining tokens of `phraseTokens` appear immediately after `afterFirstPos` in `input`,
 * returning the exclusive end offset of the matched phrase (or `-1` if not matched).
 */
function findTrailingPhraseEnd(
    input: string,
    afterFirstPos: number,
    rangeEnd: number,
    phraseTokens: readonly string[]
): number {
    let pos = afterFirstPos;
    let lastTokEnd = afterFirstPos;
    for (let k = 1; k < phraseTokens.length; k++) {
        while (pos < rangeEnd) {
            const code = input.charCodeAt(pos);
            if (code === 0x5c) {
                const escLen = GetJsonEscapeLengthAt(input, pos);
                if (escLen > 0) {
                    pos += escLen;
                    continue;
                }
            }
            if (isContextTokenCode(code)) {
                break;
            }
            pos++;
        }
        const expected = phraseTokens[k];
        if (pos + expected.length > rangeEnd) {
            return -1;
        }
        const tokStart = pos;
        pos = advanceSingleContextToken(input, tokStart, rangeEnd);
        const tokEnd = pos;
        let matchLen = tokEnd - tokStart;
        if (matchLen !== expected.length) {
            const strippedEnd =
                tokEnd > tokStart && input.charCodeAt(tokEnd - 1) === 0x23
                    ? trimTrailingHashesEnd(input, tokStart, tokEnd)
                    : tokEnd;
            if (strippedEnd - tokStart !== expected.length) {
                return -1;
            }
            matchLen = expected.length;
        }
        for (let j = 0; j < matchLen; j++) {
            let c = input.charCodeAt(tokStart + j);
            if (c >= 0x41 && c <= 0x5a) {
                c += 32;
            }
            if (c !== expected.charCodeAt(j)) {
                return -1;
            }
        }
        lastTokEnd = tokEnd;
    }
    return lastTokEnd;
}

interface MatchAccumulator {
    PosMatches: Set<string> | null;
    NegMatches: Set<string> | null;
}

function recordSpecMatch(
    spec: CompiledWordList,
    word: string,
    input: string,
    afterTokenPos: number,
    rangeEnd: number,
    isPositive: boolean,
    acc: MatchAccumulator
): void {
    const originals = spec.SingleWordToOriginals.get(word);
    if (originals) {
        const target = isPositive ? (acc.PosMatches ??= new Set<string>()) : (acc.NegMatches ??= new Set<string>());
        for (const orig of originals) {
            target.add(orig);
        }
    }
    const phrases = spec.PhrasesByFirstWord.get(word);
    if (phrases) {
        for (const phrase of phrases) {
            if (findTrailingPhraseEnd(input, afterTokenPos, rangeEnd, phrase.Tokens) >= 0) {
                const target = isPositive
                    ? (acc.PosMatches ??= new Set<string>())
                    : (acc.NegMatches ??= new Set<string>());
                target.add(phrase.Original);
            }
        }
    }
}

function dispatchTokenMatch(
    input: string,
    tokenStart: number,
    tokenEnd: number,
    firstLower: number,
    needsLower: boolean,
    rangeEnd: number,
    posSpec: CompiledWordList | null,
    negSpec: CompiledWordList | null,
    acc: MatchAccumulator
): void {
    const tokLen = tokenEnd - tokenStart;
    const strippedEnd =
        input.charCodeAt(tokenEnd - 1) === 0x23 ? trimTrailingHashesEnd(input, tokenStart, tokenEnd) : tokenEnd;
    const hasStripped = strippedEnd < tokenEnd && strippedEnd > tokenStart;
    const strippedLen = strippedEnd - tokenStart;

    const posFlags = matchesSpecLengthBounds(posSpec, firstLower, tokLen, hasStripped, strippedLen);
    const negFlags = matchesSpecLengthBounds(negSpec, firstLower, tokLen, hasStripped, strippedLen);
    if ((posFlags | negFlags) === 0) {
        return;
    }

    const raw = input.slice(tokenStart, tokenEnd);
    const word = needsLower ? raw.toLowerCase() : raw;
    const strippedWord = hasStripped && ((posFlags & 2) !== 0 || (negFlags & 2) !== 0) ? word.slice(0, strippedLen) : '';
    if (posSpec) {
        if ((posFlags & 1) !== 0) {
            recordSpecMatch(posSpec, word, input, tokenEnd, rangeEnd, true, acc);
        }
        if ((posFlags & 2) !== 0) {
            recordSpecMatch(posSpec, strippedWord, input, tokenEnd, rangeEnd, true, acc);
        }
    }
    if (negSpec) {
        if ((negFlags & 1) !== 0) {
            recordSpecMatch(negSpec, word, input, tokenEnd, rangeEnd, false, acc);
        }
        if ((negFlags & 2) !== 0) {
            recordSpecMatch(negSpec, strippedWord, input, tokenEnd, rangeEnd, false, acc);
        }
    }
}

/**
 * Zero-allocation in-place matcher for hot Stage-1 candidate scoring.
 * Filters tokens (both raw and trailing-`#`-stripped lengths) by `(firstChar, minLen..maxLen)`
 * before slicing a single substring.
 */
function matchWindowRangeAgainstSpecs(
    input: string,
    rangeStart: number,
    rangeEnd: number,
    posSpec: CompiledWordList | null,
    negSpec: CompiledWordList | null,
    acc: MatchAccumulator
): void {
    const startIdx = skipLeadingClippedJsonEscape(input, rangeStart, rangeEnd);
    let tokenStart = -1;
    let firstLower = 0;
    let needsLower = false;

    for (let i = startIdx; i <= rangeEnd; i++) {
        const code = i < rangeEnd ? input.charCodeAt(i) : 0;
        const cls = code < ASCII_TABLE_SIZE ? TOKEN_CHAR_CLASS[code] : 0;
        if (cls === 3 && tokenStart >= 0) {
            dispatchTokenMatch(input, tokenStart, i + 1, firstLower, needsLower, rangeEnd, posSpec, negSpec, acc);
            tokenStart = -1;
            needsLower = false;
        } else if (cls !== 0) {
            if (tokenStart < 0) {
                tokenStart = i;
                firstLower = cls === 2 ? code + 32 : code;
                needsLower = cls === 2;
            } else if (cls === 2) {
                needsLower = true;
            }
        } else {
            if (tokenStart >= 0) {
                dispatchTokenMatch(input, tokenStart, i, firstLower, needsLower, rangeEnd, posSpec, negSpec, acc);
                tokenStart = -1;
                needsLower = false;
            }
            if (code === 0x5c) {
                const escLen = GetJsonEscapeLengthAt(input, i);
                if (escLen > 0) {
                    i += escLen - 1;
                }
            }
        }
    }
}

/** Rounds a score to 4 decimal places without string formatting overhead. */
function roundScore4(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

interface IndexedContextHit {
    Start: number;
    End: number;
    Originals: readonly string[];
}

function collectHitsForWord(
    spec: CompiledWordList,
    word: string,
    input: string,
    tokenStart: number,
    tokenEnd: number,
    out: IndexedContextHit[]
): void {
    const originals = spec.SingleWordToOriginals.get(word);
    if (originals) {
        out.push({ Start: tokenStart, End: tokenEnd, Originals: originals });
    }
    const phrases = spec.PhrasesByFirstWord.get(word);
    if (phrases) {
        for (const phrase of phrases) {
            const phraseEnd = findTrailingPhraseEnd(input, tokenEnd, input.length, phrase.Tokens);
            if (phraseEnd >= 0) {
                out.push({ Start: tokenStart, End: phraseEnd, Originals: [phrase.Original] });
            }
        }
    }
}

function dispatchDocumentToken(
    input: string,
    tokenStart: number,
    tokenEnd: number,
    firstLower: number,
    needsLower: boolean,
    posSpec: CompiledWordList | null,
    negSpec: CompiledWordList | null,
    posHits: IndexedContextHit[],
    negHits: IndexedContextHit[]
): void {
    const tokLen = tokenEnd - tokenStart;
    const strippedEnd =
        input.charCodeAt(tokenEnd - 1) === 0x23 ? trimTrailingHashesEnd(input, tokenStart, tokenEnd) : tokenEnd;
    const hasStripped = strippedEnd < tokenEnd && strippedEnd > tokenStart;
    const strippedLen = strippedEnd - tokenStart;

    const posFlags = matchesSpecLengthBounds(posSpec, firstLower, tokLen, hasStripped, strippedLen);
    const negFlags = matchesSpecLengthBounds(negSpec, firstLower, tokLen, hasStripped, strippedLen);
    if ((posFlags | negFlags) === 0) {
        return;
    }

    const raw = input.slice(tokenStart, tokenEnd);
    const word = needsLower ? raw.toLowerCase() : raw;
    const strippedWord = hasStripped && ((posFlags & 2) !== 0 || (negFlags & 2) !== 0) ? word.slice(0, strippedLen) : '';
    if (posSpec) {
        if ((posFlags & 1) !== 0) {
            collectHitsForWord(posSpec, word, input, tokenStart, tokenEnd, posHits);
        }
        if ((posFlags & 2) !== 0) {
            collectHitsForWord(posSpec, strippedWord, input, tokenStart, tokenEnd, posHits);
        }
    }
    if (negSpec) {
        if ((negFlags & 1) !== 0) {
            collectHitsForWord(negSpec, word, input, tokenStart, tokenEnd, negHits);
        }
        if ((negFlags & 2) !== 0) {
            collectHitsForWord(negSpec, strippedWord, input, tokenStart, tokenEnd, negHits);
        }
    }
}

function scanDocumentHits(
    input: string,
    posSpec: CompiledWordList | null,
    negSpec: CompiledWordList | null,
    posHits: IndexedContextHit[],
    negHits: IndexedContextHit[]
): void {
    let tokenStart = -1;
    let firstLower = 0;
    let needsLower = false;
    const len = input.length;

    for (let i = 0; i <= len; i++) {
        const code = i < len ? input.charCodeAt(i) : 0;
        const cls = code < ASCII_TABLE_SIZE ? TOKEN_CHAR_CLASS[code] : 0;
        if (cls === 3 && tokenStart >= 0) {
            dispatchDocumentToken(input, tokenStart, i + 1, firstLower, needsLower, posSpec, negSpec, posHits, negHits);
            tokenStart = -1;
            needsLower = false;
        } else if (cls !== 0) {
            if (tokenStart < 0) {
                tokenStart = i;
                firstLower = cls === 2 ? code + 32 : code;
                needsLower = cls === 2;
            } else if (cls === 2) {
                needsLower = true;
            }
        } else {
            if (tokenStart >= 0) {
                dispatchDocumentToken(input, tokenStart, i, firstLower, needsLower, posSpec, negSpec, posHits, negHits);
                tokenStart = -1;
                needsLower = false;
            }
            if (code === 0x5c) {
                const escLen = GetJsonEscapeLengthAt(input, i);
                if (escLen > 0) {
                    i += escLen - 1;
                }
            }
        }
    }
}

function collectHitsInRange(
    hits: readonly IndexedContextHit[],
    windowStart: number,
    windowEnd: number,
    out: Set<string> | null
): Set<string> | null {
    if (hits.length === 0 || windowStart >= windowEnd) {
        return out;
    }
    let lo = 0;
    let hi = hits.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (hits[mid].Start < windowStart) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let target = out;
    for (let i = lo; i < hits.length && hits[i].Start < windowEnd; i++) {
        if (hits[i].End <= windowEnd) {
            target ??= new Set<string>();
            for (const orig of hits[i].Originals) {
                target.add(orig);
            }
        }
    }
    return target;
}

/**
 * Single-pass document-level context index amortizing context-word scanning across
 * match-dense inputs (scanning the document once instead of re-scanning overlapping windows per span).
 */
export class DocumentContextIndex {
    private readonly textLength: number;
    private readonly lookbehindChars: number;
    private readonly lookaheadChars: number;
    private readonly posHits: readonly IndexedContextHit[];
    private readonly negHits: readonly IndexedContextHit[];
    private readonly callerPos: readonly string[];
    private readonly callerNeg: readonly string[];
    private readonly hasAnySignal: boolean;

    constructor(
        normalizedText: string,
        positiveWords: readonly string[],
        negativeWords: readonly string[],
        options?: Omit<ContextBoosterOptions, 'ExcludedIntervals'>
    ) {
        this.textLength = normalizedText.length;
        this.lookbehindChars = options?.LookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
        this.lookaheadChars = options?.LookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;
        const posSpec = positiveWords.length > 0 ? getCompiledWordList(positiveWords, true) : null;
        const negSpec = negativeWords.length > 0 ? getCompiledWordList(negativeWords, false) : null;

        const posHits: IndexedContextHit[] = [];
        const negHits: IndexedContextHit[] = [];
        if (posSpec !== null || negSpec !== null) {
            scanDocumentHits(normalizedText, posSpec, negSpec, posHits, negHits);
        }
        this.posHits = posHits;
        this.negHits = negHits;

        const callerAcc: MatchAccumulator = { PosMatches: null, NegMatches: null };
        if (options?.CallerContextWords && options.CallerContextWords.length > 0 && (posSpec || negSpec)) {
            const callerText = options.CallerContextWords.join(' ');
            matchWindowRangeAgainstSpecs(callerText, 0, callerText.length, posSpec, negSpec, callerAcc);
        }
        this.callerPos = callerAcc.PosMatches ? Array.from(callerAcc.PosMatches) : [];
        this.callerNeg = callerAcc.NegMatches ? Array.from(callerAcc.NegMatches) : [];
        this.hasAnySignal =
            this.posHits.length > 0 ||
            this.negHits.length > 0 ||
            this.callerPos.length > 0 ||
            this.callerNeg.length > 0;
    }

    /** Returns true when at least one positive or negative context word exists anywhere in the document or caller hints. */
    public get HasAnySignal(): boolean {
        return this.hasAnySignal;
    }

    /** Evaluates positive/negative context around `[start, end)` using the pre-scanned document index. */
    public Evaluate(
        start: number,
        end: number,
        baseScore: number,
        boostDelta: number,
        negativePenalty: number
    ): ContextBoostResult {
        if (!this.hasAnySignal || (boostDelta <= 0 && negativePenalty <= 0)) {
            const clamped = Math.max(0, Math.min(1, roundScore4(baseScore)));
            return {
                FinalScore: clamped,
                ContextBoost: 0,
                MatchedPositiveWords: [],
                MatchedNegativeWords: [],
            };
        }

        const beforeStart = Math.max(0, start - this.lookbehindChars);
        const afterEnd = Math.min(this.textLength, end + this.lookaheadChars);

        let posMatches: Set<string> | null = this.callerPos.length > 0 ? new Set(this.callerPos) : null;
        if (boostDelta > 0 && this.posHits.length > 0) {
            posMatches = collectHitsInRange(this.posHits, beforeStart, start, posMatches);
            posMatches = collectHitsInRange(this.posHits, end, afterEnd, posMatches);
        }

        let negMatches: Set<string> | null = this.callerNeg.length > 0 ? new Set(this.callerNeg) : null;
        if (negativePenalty > 0 && this.negHits.length > 0) {
            negMatches = collectHitsInRange(this.negHits, beforeStart, start, negMatches);
            negMatches = collectHitsInRange(this.negHits, end, afterEnd, negMatches);
        }

        let delta = 0;
        if (posMatches && posMatches.size > 0 && boostDelta > 0) {
            delta = boostDelta;
        } else if (negMatches && negMatches.size > 0 && negativePenalty > 0) {
            delta = -negativePenalty;
        }

        const clamped = Math.max(0, Math.min(1, roundScore4(baseScore + delta)));
        return {
            FinalScore: clamped,
            ContextBoost: roundScore4(clamped - baseScore),
            MatchedPositiveWords: posMatches ? Array.from(posMatches) : [],
            MatchedNegativeWords: negMatches ? Array.from(negMatches) : [],
        };
    }
}

/**
 * Evaluates positive and negative context words around a candidate span and computes the adjusted score in `[0, 1]`.
 */
export function ApplyContextBoost(
    normalizedText: string,
    start: number,
    end: number,
    baseScore: number,
    positiveWords: readonly string[],
    negativeWords: readonly string[],
    boostDelta: number,
    negativePenalty: number,
    options?: ContextBoosterOptions
): ContextBoostResult {
    const canBoost = positiveWords.length > 0 && boostDelta > 0;
    const canPenalize = negativeWords.length > 0 && negativePenalty > 0;
    if (!canBoost && !canPenalize) {
        const clamped = Math.max(0, Math.min(1, roundScore4(baseScore)));
        return {
            FinalScore: clamped,
            ContextBoost: 0,
            MatchedPositiveWords: [],
            MatchedNegativeWords: [],
        };
    }

    const posSpec = canBoost ? getCompiledWordList(positiveWords, true) : null;
    const negSpec = canPenalize ? getCompiledWordList(negativeWords, false) : null;

    const lookbehind = options?.LookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
    const lookahead = options?.LookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;
    const beforeStart = skipLeadingClippedJsonEscape(normalizedText, Math.max(0, start - lookbehind), start);
    const afterEnd = Math.min(normalizedText.length, end + lookahead);
    const afterStart = skipLeadingClippedJsonEscape(normalizedText, end, afterEnd);
    const acc: MatchAccumulator = { PosMatches: null, NegMatches: null };

    if (options?.ExcludedIntervals !== undefined) {
        if (options.ExcludedIntervals.length === 0) {
            matchWindowRangeAgainstSpecs(normalizedText, beforeStart, start, posSpec, negSpec, acc);
            matchWindowRangeAgainstSpecs(normalizedText, afterStart, afterEnd, posSpec, negSpec, acc);
        } else {
            const before = sliceExcludingIntervals(normalizedText, beforeStart, start, options.ExcludedIntervals);
            const after = sliceExcludingIntervals(normalizedText, afterStart, afterEnd, options.ExcludedIntervals);
            matchWindowRangeAgainstSpecs(before, 0, before.length, posSpec, negSpec, acc);
            matchWindowRangeAgainstSpecs(after, 0, after.length, posSpec, negSpec, acc);
        }
    } else {
        const before = stripMarkersIfPresent(normalizedText.slice(beforeStart, start));
        const after = stripMarkersIfPresent(normalizedText.slice(afterStart, afterEnd));
        matchWindowRangeAgainstSpecs(before, 0, before.length, posSpec, negSpec, acc);
        matchWindowRangeAgainstSpecs(after, 0, after.length, posSpec, negSpec, acc);
    }

    if (options?.CallerContextWords && options.CallerContextWords.length > 0) {
        const callerText = options.CallerContextWords.join(' ');
        matchWindowRangeAgainstSpecs(callerText, 0, callerText.length, posSpec, negSpec, acc);
    }

    let delta = 0;
    if (acc.PosMatches && acc.PosMatches.size > 0) {
        delta = boostDelta;
    } else if (acc.NegMatches && acc.NegMatches.size > 0) {
        delta = -negativePenalty;
    }

    const clamped = Math.max(0, Math.min(1, roundScore4(baseScore + delta)));
    return {
        FinalScore: clamped,
        ContextBoost: roundScore4(clamped - baseScore),
        MatchedPositiveWords: acc.PosMatches ? Array.from(acc.PosMatches) : [],
        MatchedNegativeWords: acc.NegMatches ? Array.from(acc.NegMatches) : [],
    };
}
