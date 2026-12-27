/**
 * Stage-2 decision helpers:
 * - Skyfall single-token binary logprob scoring (`ComputeBinaryLogprobDecision`)
 * - Chat-template delimiter sanitization (`SanitizeStage2Snippet`, `BuildVerificationSnippet`)
 * - Pure-TS verbatim string anchoring (`AnchorVerbatimSpans`) so LLM character indices are never trusted
 */

import { type CaseFoldedTextMapping, FoldCaseWithOffsetMap } from '../normalizer/OffsetMappedNormalizer.js';
import type { PIIEntityType, PIISpan } from '../types.js';

/** Default character window on each side of a target span when building Stage-2 snippets. */
export const DEFAULT_VERIFICATION_SNIPPET_WINDOW_CHARS = 80; // Balances local semantic context against prompt token cost

/** Default affirmative token strings recognized in binary logprob scoring. */
export const DEFAULT_YES_TOKENS: readonly string[] = ['yes', 'y', 'true', '1'];

/** Default negative token strings recognized in binary logprob scoring. */
export const DEFAULT_NO_TOKENS: readonly string[] = ['no', 'n', 'false', '0'];

const MISSING_CLASS_LOGPROB_FLOOR = -15; // Fallback log-probability floor when one binary class is absent from top-k
const MISSING_CLASS_MARGIN = 2; // Extra negative log-prob margin below the lowest observed top-k token
const DEFAULT_ANCHOR_SCORE = 0.85; // Fallback confidence when an extractor omits a per-item score
const DEFAULT_STAGE2_PRIORITY = 60; // Default priority for Stage-2 semantic spans (below checksummed Stage-1 hits)

/** One token + natural-log probability entry from an LLM `topLogProbs` response. */
export interface LogprobTokenEntry {
    Token: string;
    LogProb: number;
}

/** Result of Skyfall single-token binary logprob scoring. */
export interface BinaryLogprobDecisionResult {
    IsYes: boolean;
    /** Calibrated probability `P(yes) = sigmoid(LogOdds)` in `[0, 1]`. */
    Probability: number;
    /** `logSumExp(yes) - logSumExp(no)`. */
    LogOdds: number;
    YesLogProb: number;
    NoLogProb: number;
    MatchedYesTokens: number;
    MatchedNoTokens: number;
}

/** One verbatim entity extracted by a Stage-2 LLM (without relying on LLM character offsets). */
export interface VerbatimExtractedItem {
    EntityType: PIIEntityType;
    Value: string;
    Score?: number;
    Priority?: number;
    RecognizerName?: string;
}

/** Options controlling verbatim string anchoring. */
export interface AnchorVerbatimOptions {
    CaseInsensitiveFallback?: boolean;
    RequireWordBoundaries?: boolean;
    DefaultRecognizerName?: string;
}

const CONTROL_TAG_REGEX = /<\|[^|>]*\|?>|<\/?\|?turn\|?>/gi;
const DELIMITER_CHARS_REGEX = /[<>|]/g;

/** Numerically stable `log(sum(exp(x_i)))`. */
function logSumExp(values: readonly number[]): number {
    if (values.length === 0) {
        return Number.NEGATIVE_INFINITY;
    }
    let maxVal = values[0];
    for (let i = 1; i < values.length; i++) {
        if (values[i] > maxVal) {
            maxVal = values[i];
        }
    }
    if (!Number.isFinite(maxVal)) {
        return maxVal;
    }
    let sumExp = 0;
    for (let i = 0; i < values.length; i++) {
        sumExp += Math.exp(values[i] - maxVal);
    }
    return maxVal + Math.log(sumExp);
}

/** Numerically stable sigmoid `1 / (1 + exp(-x))`. */
function sigmoid(x: number): number {
    if (x >= 0) {
        const z = Math.exp(-x);
        return 1 / (1 + z);
    }
    const z = Math.exp(x);
    return z / (1 + z);
}

function isAsciiLowerAlnum(code: number): boolean {
    return (code >= 0x30 && code <= 0x39) || (code >= 0x61 && code <= 0x7a);
}

/** Normalizes a BPE/SentencePiece token string for yes/no matching. */
function normalizeLogprobToken(token: string): string {
    const lowered = token.trim().toLowerCase();
    let start = 0;
    let end = lowered.length;
    while (start < end && !isAsciiLowerAlnum(lowered.charCodeAt(start))) {
        start++;
    }
    while (end > start && !isAsciiLowerAlnum(lowered.charCodeAt(end - 1))) {
        end--;
    }
    return lowered.slice(start, end);
}

/**
 * Computes Skyfall single-token binary logprob decision:
 * `LogOdds = logSumExp(yes) - logSumExp(no)` and `Probability = sigmoid(LogOdds)`.
 */
export function ComputeBinaryLogprobDecision(
    topLogProbs: readonly LogprobTokenEntry[],
    yesTokens: readonly string[] = DEFAULT_YES_TOKENS,
    noTokens: readonly string[] = DEFAULT_NO_TOKENS
): BinaryLogprobDecisionResult {
    const yesSet = new Set(yesTokens.map((t) => t.trim().toLowerCase()));
    const noSet = new Set(noTokens.map((t) => t.trim().toLowerCase()));

    const yesValues: number[] = [];
    const noValues: number[] = [];
    let minObserved = MISSING_CLASS_LOGPROB_FLOOR;

    for (const entry of topLogProbs) {
        if (!Number.isFinite(entry.LogProb)) {
            continue;
        }
        if (entry.LogProb < minObserved) {
            minObserved = entry.LogProb;
        }
        const normalized = normalizeLogprobToken(entry.Token);
        if (normalized.length === 0) {
            continue;
        }
        if (yesSet.has(normalized)) {
            yesValues.push(entry.LogProb);
        } else if (noSet.has(normalized)) {
            noValues.push(entry.LogProb);
        }
    }

    if (yesValues.length === 0 && noValues.length === 0) {
        return {
            IsYes: false,
            Probability: 0.5,
            LogOdds: 0,
            YesLogProb: Number.NEGATIVE_INFINITY,
            NoLogProb: Number.NEGATIVE_INFINITY,
            MatchedYesTokens: 0,
            MatchedNoTokens: 0,
        };
    }

    const fallbackFloor = minObserved - MISSING_CLASS_MARGIN;
    const yesLogProb = yesValues.length > 0 ? logSumExp(yesValues) : fallbackFloor;
    const noLogProb = noValues.length > 0 ? logSumExp(noValues) : fallbackFloor;
    const logOdds = yesLogProb - noLogProb;
    const probability = sigmoid(logOdds);

    return {
        IsYes: logOdds > 0,
        Probability: probability,
        LogOdds: logOdds,
        YesLogProb: yesLogProb,
        NoLogProb: noLogProb,
        MatchedYesTokens: yesValues.length,
        MatchedNoTokens: noValues.length,
    };
}

/**
 * Strips chat-template control tokens (`<|turn>`, `<turn|>`, `<|...|>`), `<`, `>`, and `|`
 * from a Stage-2 prompt snippet to block delimiter injection.
 */
export function SanitizeStage2Snippet(snippet: string): string {
    return snippet
        .replace(CONTROL_TAG_REGEX, ' ')
        .replace(DELIMITER_CHARS_REGEX, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Builds a sanitized ±window snippet around `[start, end)` with the candidate wrapped in `[[TARGET]]...[[/TARGET]]`.
 */
export function BuildVerificationSnippet(
    text: string,
    start: number,
    end: number,
    windowChars: number = DEFAULT_VERIFICATION_SNIPPET_WINDOW_CHARS
): string {
    const clampedStart = Math.max(0, Math.min(start, text.length));
    const clampedEnd = Math.max(clampedStart, Math.min(end, text.length));
    const before = SanitizeStage2Snippet(text.slice(Math.max(0, clampedStart - windowChars), clampedStart));
    const target = SanitizeStage2Snippet(text.slice(clampedStart, clampedEnd));
    const after = SanitizeStage2Snippet(text.slice(clampedEnd, Math.min(text.length, clampedEnd + windowChars)));

    const parts: string[] = [];
    if (before.length > 0) {
        parts.push(before);
    }
    parts.push(`[[TARGET]]${target}[[/TARGET]]`);
    if (after.length > 0) {
        parts.push(after);
    }
    return parts.join(' ');
}

function isWordCode(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x5f
    );
}

function passesBoundaryCheck(text: string, start: number, end: number, requireBoundaries: boolean): boolean {
    if (!requireBoundaries) {
        return true;
    }
    const startsWord = isWordCode(text.charCodeAt(start));
    const endsWord = isWordCode(text.charCodeAt(end - 1));
    const leftOk = !startsWord || start === 0 || !isWordCode(text.charCodeAt(start - 1));
    const rightOk = !endsWord || end === text.length || !isWordCode(text.charCodeAt(end));
    return leftOk && rightOk;
}

/** Finds all non-overlapping exact occurrences of `needle` inside `text` honoring optional word boundaries. */
function findExactOccurrences(
    text: string,
    needle: string,
    requireBoundaries: boolean
): Array<{ Start: number; End: number }> {
    const matches: Array<{ Start: number; End: number }> = [];
    let searchFrom = 0;
    while (searchFrom <= text.length - needle.length) {
        const idx = text.indexOf(needle, searchFrom);
        if (idx < 0) {
            break;
        }
        const end = idx + needle.length;
        if (passesBoundaryCheck(text, idx, end, requireBoundaries)) {
            matches.push({ Start: idx, End: end });
            searchFrom = end;
        } else {
            searchFrom = idx + 1;
        }
    }
    return matches;
}

/**
 * Finds all non-overlapping case-folded occurrences mapped back to exact UTF-16 offsets in
 * `folded.OriginalText`, safely handling length-expanding Unicode chars such as `İ`.
 */
function findCaseFoldedOccurrences(
    folded: CaseFoldedTextMapping,
    needle: string,
    requireBoundaries: boolean
): Array<{ Start: number; End: number }> {
    const matches: Array<{ Start: number; End: number }> = [];
    const lowerNeedle = needle.toLowerCase();
    const haystack = folded.FoldedText;
    const origText = folded.OriginalText;

    let searchFrom = 0;
    while (searchFrom <= haystack.length - lowerNeedle.length) {
        const idx = haystack.indexOf(lowerNeedle, searchFrom);
        if (idx < 0) {
            break;
        }
        const foldedEnd = idx + lowerNeedle.length;
        if (folded.IsAlignedRange(idx, foldedEnd)) {
            const origRange = folded.MapRangeToOriginal(idx, foldedEnd);
            if (passesBoundaryCheck(origText, origRange.Start, origRange.End, requireBoundaries)) {
                matches.push(origRange);
                searchFrom = foldedEnd;
                continue;
            }
        }
        searchFrom = idx + 1;
    }
    return matches;
}

/**
 * Anchors Stage-2 extracted verbatim strings back to exact UTF-16 `[Start, End)` offsets
 * in `originalText` (exact match first, optional offset-mapped case-folded fallback).
 */
export function AnchorVerbatimSpans(
    originalText: string,
    extractedItems: readonly VerbatimExtractedItem[],
    options?: AnchorVerbatimOptions
): PIISpan[] {
    if (originalText.length === 0 || extractedItems.length === 0) {
        return [];
    }
    const caseInsensitiveFallback = options?.CaseInsensitiveFallback ?? true;
    const requireWordBoundaries = options?.RequireWordBoundaries ?? true;
    const defaultRecognizer = options?.DefaultRecognizerName ?? 'Stage2VerbatimAnchor';

    let foldedOriginal: CaseFoldedTextMapping | null = null;
    const seen = new Set<string>();
    const spans: PIISpan[] = [];

    for (const item of extractedItems) {
        const value = item.Value.trim();
        if (value.length === 0) {
            continue;
        }
        let positions = findExactOccurrences(originalText, value, requireWordBoundaries);
        if (positions.length === 0 && caseInsensitiveFallback) {
            if (foldedOriginal === null) {
                foldedOriginal = FoldCaseWithOffsetMap(originalText);
            }
            positions = findCaseFoldedOccurrences(foldedOriginal, value, requireWordBoundaries);
        }

        const score = Math.max(0, Math.min(1, item.Score ?? DEFAULT_ANCHOR_SCORE));
        const priority = item.Priority ?? DEFAULT_STAGE2_PRIORITY;
        const recognizerName = item.RecognizerName ?? defaultRecognizer;

        for (const pos of positions) {
            const key = `${pos.Start}:${pos.End}:${item.EntityType}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            spans.push({
                Start: pos.Start,
                End: pos.End,
                EntityType: item.EntityType,
                Score: score,
                Priority: priority,
                Trace: {
                    RecognizerName: recognizerName,
                    Stage: 2,
                    BaseScore: score,
                    ContextBoost: 0,
                    MatchedContextWords: [],
                    Stage2Verdict: 'Extracted',
                },
            });
        }
    }

    spans.sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : a.End - b.End));
    return spans;
}
