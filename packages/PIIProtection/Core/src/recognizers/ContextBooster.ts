/**
 * Windowed context-word score booster (Presidio-inspired).
 *
 * Extracts lowercased word tokens and phrase windows around each candidate span plus
 * caller-supplied context hints (e.g., JSON property or database column names) to boost
 * positive matches and penalize false-positive contexts (`order`, `invoice`, `ticket`, `zip`, `commit`, `build`, `port`).
 */

import { FindSyntheticMarkerIntervals } from '../normalizer/ImmunityMask.js';
import type { TextOffsetRange } from '../normalizer/OffsetMappedNormalizer.js';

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
const COMPILED_LIST_CACHE = new WeakMap<readonly string[], CompiledWordList>();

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

/** Compiles a recognizer's word/phrase list once and caches it via `WeakMap` tied to array lifetime. */
function getCompiledWordList(entries: readonly string[]): CompiledWordList {
    const cached = COMPILED_LIST_CACHE.get(entries);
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
            const list = singleMap.get(norm);
            if (list) {
                list.push(entry);
            } else {
                singleMap.set(norm, [entry]);
            }
            recordFirstCharBounds(minByChar, maxByChar, norm);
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
        }
    }

    const compiled: CompiledWordList = {
        SingleWordToOriginals: singleMap,
        PhrasesByFirstWord: phrasesByFirst,
        MinLenByFirstChar: minByChar,
        MaxLenByFirstChar: maxByChar,
    };
    COMPILED_LIST_CACHE.set(entries, compiled);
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
    return (
        (code >= 0x61 && code <= 0x7a) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x30 && code <= 0x39) ||
        code === 0x23
    );
}

/**
 * Single-pass ASCII token scanner collecting lowercased `[a-z0-9#]+` tokens over `[rangeStart, rangeEnd)`.
 */
function scanContextTokensRange(
    input: string,
    rangeStart: number,
    rangeEnd: number,
    tokens: Set<string>,
    wordsOut: string[]
): void {
    let tokenStart = -1;
    let needsLower = false;
    for (let i = rangeStart; i <= rangeEnd; i++) {
        const code = i < rangeEnd ? input.charCodeAt(i) : 0;
        const isUpper = code >= 0x41 && code <= 0x5a;
        if (isUpper || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39) || code === 0x23) {
            if (tokenStart < 0) {
                tokenStart = i;
                needsLower = isUpper;
            } else if (isUpper) {
                needsLower = true;
            }
        } else if (tokenStart >= 0) {
            const raw = input.slice(tokenStart, i);
            const word = needsLower ? raw.toLowerCase() : raw;
            tokens.add(word);
            wordsOut.push(word);
            tokenStart = -1;
            needsLower = false;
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
    const beforeStart = Math.max(0, start - lookbehind);
    const afterEnd = Math.min(normalizedText.length, end + lookahead);

    const tokens = new Set<string>();
    const words: string[] = [];

    if (options?.ExcludedIntervals !== undefined) {
        if (options.ExcludedIntervals.length === 0) {
            scanContextTokensRange(normalizedText, beforeStart, start, tokens, words);
            scanContextTokensRange(normalizedText, end, afterEnd, tokens, words);
        } else {
            const before = sliceExcludingIntervals(normalizedText, beforeStart, start, options.ExcludedIntervals);
            const after = sliceExcludingIntervals(normalizedText, end, afterEnd, options.ExcludedIntervals);
            scanContextTokensRange(before, 0, before.length, tokens, words);
            scanContextTokensRange(after, 0, after.length, tokens, words);
        }
    } else {
        const before = stripMarkersIfPresent(normalizedText.slice(beforeStart, start));
        const after = stripMarkersIfPresent(normalizedText.slice(end, afterEnd));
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

/** Verifies whether the remaining tokens of `phraseTokens` appear immediately after `afterFirstPos` in `input`. */
function matchesTrailingPhraseTokens(
    input: string,
    afterFirstPos: number,
    rangeEnd: number,
    phraseTokens: readonly string[]
): boolean {
    let pos = afterFirstPos;
    for (let k = 1; k < phraseTokens.length; k++) {
        while (pos < rangeEnd && !isContextTokenCode(input.charCodeAt(pos))) {
            pos++;
        }
        const expected = phraseTokens[k];
        if (pos + expected.length > rangeEnd) {
            return false;
        }
        const tokStart = pos;
        while (pos < rangeEnd && isContextTokenCode(input.charCodeAt(pos))) {
            pos++;
        }
        if (pos - tokStart !== expected.length) {
            return false;
        }
        for (let j = 0; j < expected.length; j++) {
            let c = input.charCodeAt(tokStart + j);
            if (c >= 0x41 && c <= 0x5a) {
                c += 32;
            }
            if (c !== expected.charCodeAt(j)) {
                return false;
            }
        }
    }
    return true;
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
            if (matchesTrailingPhraseTokens(input, afterTokenPos, rangeEnd, phrase.Tokens)) {
                const target = isPositive
                    ? (acc.PosMatches ??= new Set<string>())
                    : (acc.NegMatches ??= new Set<string>());
                target.add(phrase.Original);
            }
        }
    }
}

/**
 * Zero-allocation in-place matcher for hot Stage-1 candidate scoring.
 * Filters tokens by `(firstChar, minLen..maxLen)` before slicing a single substring.
 */
function matchWindowRangeAgainstSpecs(
    input: string,
    rangeStart: number,
    rangeEnd: number,
    posSpec: CompiledWordList | null,
    negSpec: CompiledWordList | null,
    acc: MatchAccumulator
): void {
    let tokenStart = -1;
    let firstLower = 0;
    let needsLower = false;

    for (let i = rangeStart; i <= rangeEnd; i++) {
        const code = i < rangeEnd ? input.charCodeAt(i) : 0;
        const isUpper = code >= 0x41 && code <= 0x5a;
        const isToken =
            isUpper || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39) || code === 0x23;
        if (isToken) {
            if (tokenStart < 0) {
                tokenStart = i;
                firstLower = isUpper ? code + 32 : code;
                needsLower = isUpper;
            } else if (isUpper) {
                needsLower = true;
            }
        } else if (tokenStart >= 0) {
            const tokLen = i - tokenStart;
            const checkPos =
                posSpec !== null &&
                tokLen >= posSpec.MinLenByFirstChar[firstLower] &&
                tokLen <= posSpec.MaxLenByFirstChar[firstLower];
            const checkNeg =
                negSpec !== null &&
                tokLen >= negSpec.MinLenByFirstChar[firstLower] &&
                tokLen <= negSpec.MaxLenByFirstChar[firstLower];
            if (checkPos || checkNeg) {
                const raw = input.slice(tokenStart, i);
                const word = needsLower ? raw.toLowerCase() : raw;
                if (checkPos && posSpec) {
                    recordSpecMatch(posSpec, word, input, i, rangeEnd, true, acc);
                }
                if (checkNeg && negSpec) {
                    recordSpecMatch(negSpec, word, input, i, rangeEnd, false, acc);
                }
            }
            tokenStart = -1;
            needsLower = false;
        }
    }
}

/** Rounds a score to 4 decimal places without string formatting overhead. */
function roundScore4(value: number): number {
    return Math.round(value * 10_000) / 10_000;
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

    const posSpec = canBoost ? getCompiledWordList(positiveWords) : null;
    const negSpec = canPenalize ? getCompiledWordList(negativeWords) : null;

    const lookbehind = options?.LookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
    const lookahead = options?.LookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;
    const beforeStart = Math.max(0, start - lookbehind);
    const afterEnd = Math.min(normalizedText.length, end + lookahead);
    const acc: MatchAccumulator = { PosMatches: null, NegMatches: null };

    if (options?.ExcludedIntervals !== undefined) {
        if (options.ExcludedIntervals.length === 0) {
            matchWindowRangeAgainstSpecs(normalizedText, beforeStart, start, posSpec, negSpec, acc);
            matchWindowRangeAgainstSpecs(normalizedText, end, afterEnd, posSpec, negSpec, acc);
        } else {
            const before = sliceExcludingIntervals(normalizedText, beforeStart, start, options.ExcludedIntervals);
            const after = sliceExcludingIntervals(normalizedText, end, afterEnd, options.ExcludedIntervals);
            matchWindowRangeAgainstSpecs(before, 0, before.length, posSpec, negSpec, acc);
            matchWindowRangeAgainstSpecs(after, 0, after.length, posSpec, negSpec, acc);
        }
    } else {
        const before = stripMarkersIfPresent(normalizedText.slice(beforeStart, start));
        const after = stripMarkersIfPresent(normalizedText.slice(end, afterEnd));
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
