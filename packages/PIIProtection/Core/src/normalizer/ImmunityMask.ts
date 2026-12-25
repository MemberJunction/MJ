/**
 * Pre-scan immunity mask computing sorted, non-overlapping intervals that must not be redacted:
 * - RFC-4122 UUIDs (critical for preserving MJ `EntityID`, `RecordID`, `UserID`, `ConversationID`)
 * - Existing `[[PII:...]]` placeholders and `[REDACTED_...]` / `[HASH:...]` markers (strict idempotency)
 * - Case-insensitive allow-list literal terms/phrases matched on token boundaries
 */

import { STAGE1_ENTITY_TYPES, STAGE2_SEMANTIC_ENTITY_TYPES } from '../profiles.js';
import {
    ValidateCreditCardDigits,
    ValidateIBAN,
    ValidateUSABARouting,
    ValidateUSEIN,
    ValidateUSITIN,
    ValidateUSNPI,
    ValidateUSSSN,
} from '../recognizers/Checksums.js';
import { MAX_PLACEHOLDER_BODY_LENGTH, MAX_PLACEHOLDER_INDEX_DIGITS } from '../vault/PIIVault.js';
import { type CaseFoldedTextMapping, FoldCaseWithOffsetMap } from './OffsetMappedNormalizer.js';

/** Category of an immune text interval. */
export type ImmuneIntervalKind = 'UUID' | 'Placeholder' | 'RedactionMarker' | 'AllowList';

/** Inclusive-start, exclusive-end immune span in normalized text coordinates. */
export interface ImmuneInterval {
    Start: number;
    End: number;
    Kind: ImmuneIntervalKind;
}

const KNOWN_ENTITY_TYPES: ReadonlySet<string> = new Set([
    ...STAGE1_ENTITY_TYPES,
    ...STAGE2_SEMANTIC_ENTITY_TYPES,
]);

const MAX_PLACEHOLDER_LABEL_TAIL_LENGTH = MAX_PLACEHOLDER_BODY_LENGTH - MAX_PLACEHOLDER_INDEX_DIGITS - 2; // Remaining label chars after leading letter, '_', and index digits
const UUID_REGEX = /(?<![0-9a-fA-F])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F])/g;
const PLACEHOLDER_REGEX = new RegExp(
    `\\[\\[PII:([A-Z][A-Z0-9_]{0,${MAX_PLACEHOLDER_LABEL_TAIL_LENGTH}})_([1-9]\\d{0,${MAX_PLACEHOLDER_INDEX_DIGITS - 1}})\\]\\]`,
    'g'
);
const REDACTED_MARKER_REGEX = /\[REDACTED_([A-Za-z][A-Za-z0-9_:-]{0,127})\]/g;
const HASH_MARKER_REGEX = /\[HASH:([A-Za-z][A-Za-z0-9_:-]{0,127}):([0-9a-f]{4,64})\]/g;
const EMBEDDED_DIGIT_SEQ_REGEX = /\d(?:[\d-]{7,23}\d)/g;
const EMBEDDED_FORMATTED_SSN_REGEX = /\d{3}-\d{2}-\d{4}/g;
const EMBEDDED_FORMATTED_EIN_REGEX = /\d{2}-\d{7}/g;
const EMBEDDED_IBAN_REGEX = /[A-Za-z]{2}\d{2}[A-Za-z0-9]{11,30}/g;
const EMBEDDED_API_KEY_REGEX =
    /(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|mj_sk_[A-Za-z0-9_-]{12,})/;

/** Returns true if a UTF-16 code unit is an ASCII letter. */
function isAsciiLetterCode(code: number): boolean {
    return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** Returns true if a UTF-16 code unit is an ASCII alphanumeric character. */
function isWordCharCode(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        isAsciiLetterCode(code) ||
        code === 0x5f
    );
}

/**
 * Returns true if a marker label embeds a checksum-valid or structurally valid sensitive identifier
 * (credit card, SSN, ITIN, EIN, ABA routing, NPI, or IBAN) — preventing forged-marker immunity bypasses.
 */
function containsChecksumValidIdentifier(label: string): boolean {
    if (label.includes('-')) {
        EMBEDDED_FORMATTED_SSN_REGEX.lastIndex = 0;
        let ssnMatch = EMBEDDED_FORMATTED_SSN_REGEX.exec(label);
        while (ssnMatch !== null) {
            if (ValidateUSSSN(ssnMatch[0]) || ValidateUSITIN(ssnMatch[0])) {
                return true;
            }
            ssnMatch = EMBEDDED_FORMATTED_SSN_REGEX.exec(label);
        }
        EMBEDDED_FORMATTED_EIN_REGEX.lastIndex = 0;
        let einMatch = EMBEDDED_FORMATTED_EIN_REGEX.exec(label);
        while (einMatch !== null) {
            if (ValidateUSEIN(einMatch[0])) {
                return true;
            }
            einMatch = EMBEDDED_FORMATTED_EIN_REGEX.exec(label);
        }
    }

    EMBEDDED_DIGIT_SEQ_REGEX.lastIndex = 0;
    let digitMatch = EMBEDDED_DIGIT_SEQ_REGEX.exec(label);
    while (digitMatch !== null) {
        const raw = digitMatch[0];
        const digits = raw.includes('-') ? raw.replace(/-/g, '') : raw;
        if (digits.length >= 13 && digits.length <= 19 && ValidateCreditCardDigits(digits)) {
            return true;
        }
        if (digits.length === 10 && ValidateUSNPI(digits)) {
            return true;
        }
        if (
            digits.length === 9 &&
            (ValidateUSSSN(digits) || ValidateUSITIN(digits) || ValidateUSABARouting(digits) || ValidateUSEIN(digits))
        ) {
            return true;
        }
        digitMatch = EMBEDDED_DIGIT_SEQ_REGEX.exec(label);
    }

    EMBEDDED_IBAN_REGEX.lastIndex = 0;
    let ibanMatch = EMBEDDED_IBAN_REGEX.exec(label);
    while (ibanMatch !== null) {
        if (ValidateIBAN(ibanMatch[0])) {
            return true;
        }
        ibanMatch = EMBEDDED_IBAN_REGEX.exec(label);
    }
    return EMBEDDED_API_KEY_REGEX.test(label);
}

/** Validates whether a marker `<TYPE>` is a known entity type or a safe `CUSTOM:<label>` without embedded PII. */
function isValidMarkerEntityType(entityType: string): boolean {
    if (KNOWN_ENTITY_TYPES.has(entityType)) {
        return true;
    }
    if (!entityType.startsWith('CUSTOM:')) {
        return false;
    }
    const customLabel = entityType.slice('CUSTOM:'.length);
    if (customLabel.length === 0 || !isAsciiLetterCode(customLabel.charCodeAt(0))) {
        return false;
    }
    return !containsChecksumValidIdentifier(customLabel);
}

/** Collects all regex matches as immune intervals in a single linear pass. */
function collectRegexIntervals(text: string, regex: RegExp, kind: ImmuneIntervalKind, out: ImmuneInterval[]): void {
    regex.lastIndex = 0;
    let match = regex.exec(text);
    while (match !== null) {
        out.push({ Start: match.index, End: match.index + match[0].length, Kind: kind });
        match = regex.exec(text);
    }
}

/** Collects strictly valid `[[PII:<LABEL>_<N>]]` placeholder tokens that do not embed sensitive identifiers. */
function collectValidatedPlaceholders(text: string, out: ImmuneInterval[]): void {
    if (!text.includes('[[PII:')) {
        return;
    }
    PLACEHOLDER_REGEX.lastIndex = 0;
    let match = PLACEHOLDER_REGEX.exec(text);
    while (match !== null) {
        const label = match[1];
        const bodyLen = label.length + 1 + match[2].length;
        const labelSafe = KNOWN_ENTITY_TYPES.has(label) || !containsChecksumValidIdentifier(label);
        if (bodyLen <= MAX_PLACEHOLDER_BODY_LENGTH && labelSafe) {
            out.push({ Start: match.index, End: match.index + match[0].length, Kind: 'Placeholder' });
        }
        match = PLACEHOLDER_REGEX.exec(text);
    }
}

/** Collects strictly valid `[REDACTED_<TYPE>]` and `[HASH:<TYPE>:<hex>]` markers. */
function collectValidatedRedactionMarkers(text: string, out: ImmuneInterval[]): void {
    if (text.includes('[REDACTED_')) {
        REDACTED_MARKER_REGEX.lastIndex = 0;
        let match = REDACTED_MARKER_REGEX.exec(text);
        while (match !== null) {
            if (isValidMarkerEntityType(match[1])) {
                out.push({ Start: match.index, End: match.index + match[0].length, Kind: 'RedactionMarker' });
            }
            match = REDACTED_MARKER_REGEX.exec(text);
        }
    }
    if (text.includes('[HASH:')) {
        HASH_MARKER_REGEX.lastIndex = 0;
        let match = HASH_MARKER_REGEX.exec(text);
        while (match !== null) {
            const entityType = match[1];
            const hexDigest = match[2];
            if (isValidMarkerEntityType(entityType) && !ValidateCreditCardDigits(hexDigest)) {
                out.push({ Start: match.index, End: match.index + match[0].length, Kind: 'RedactionMarker' });
            }
            match = HASH_MARKER_REGEX.exec(text);
        }
    }
}

/**
 * Finds all case-insensitive literal occurrences of `term` on word boundaries using offset-mapped
 * case folding and linear `indexOf` (safe against length-changing Unicode chars like `İ` and zero ReDoS risk).
 */
function collectAllowListTermIntervals(folded: CaseFoldedTextMapping, term: string, out: ImmuneInterval[]): void {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
        return;
    }
    const lowerTerm = trimmed.toLowerCase();
    const foldedText = folded.FoldedText;
    const origText = folded.OriginalText;
    const startsWithWord = isWordCharCode(trimmed.charCodeAt(0));
    const endsWithWord = isWordCharCode(trimmed.charCodeAt(trimmed.length - 1));

    let searchFrom = 0;
    while (searchFrom <= foldedText.length - lowerTerm.length) {
        const idx = foldedText.indexOf(lowerTerm, searchFrom);
        if (idx < 0) {
            break;
        }
        const foldedEnd = idx + lowerTerm.length;
        if (folded.IsAlignedRange(idx, foldedEnd)) {
            const origRange = folded.MapRangeToOriginal(idx, foldedEnd);
            const leftOk = !startsWithWord || origRange.Start === 0 || !isWordCharCode(origText.charCodeAt(origRange.Start - 1));
            const rightOk = !endsWithWord || origRange.End === origText.length || !isWordCharCode(origText.charCodeAt(origRange.End));
            if (leftOk && rightOk) {
                out.push({ Start: origRange.Start, End: origRange.End, Kind: 'AllowList' });
            }
        }
        searchFrom = idx + 1;
    }
}

/**
 * Finds sorted, merged intervals of synthetic placeholders (`[[PII:...]]`) and redaction/hash markers
 * (`[REDACTED_...]`, `[HASH:...]`) in `text`. Used both by immunity masking and context-window exclusion.
 */
export function FindSyntheticMarkerIntervals(text: string): ImmuneInterval[] {
    if (text.length === 0) {
        return [];
    }
    const intervals: ImmuneInterval[] = [];
    collectValidatedPlaceholders(text, intervals);
    collectValidatedRedactionMarkers(text, intervals);
    return sortAndMergeIntervals(intervals);
}

/** Sorts intervals by `Start ASC, End DESC` and merges overlapping intervals. */
function sortAndMergeIntervals(intervals: ImmuneInterval[]): ImmuneInterval[] {
    if (intervals.length <= 1) {
        return intervals;
    }
    intervals.sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : b.End - a.End));
    const merged: ImmuneInterval[] = [intervals[0]];
    for (let i = 1; i < intervals.length; i++) {
        const current = intervals[i];
        const prev = merged[merged.length - 1];
        if (current.Start <= prev.End) {
            if (current.End > prev.End) {
                prev.End = current.End;
            }
        } else {
            merged.push(current);
        }
    }
    return merged;
}

/**
 * Computes a sorted, merged immunity mask for `normalizedText`.
 */
export function BuildImmunityMask(normalizedText: string, allowList?: readonly string[]): ImmuneInterval[] {
    if (normalizedText.length === 0) {
        return [];
    }
    const intervals: ImmuneInterval[] = [];
    collectRegexIntervals(normalizedText, UUID_REGEX, 'UUID', intervals);
    collectValidatedPlaceholders(normalizedText, intervals);
    collectValidatedRedactionMarkers(normalizedText, intervals);
    if (allowList && allowList.length > 0) {
        const folded = FoldCaseWithOffsetMap(normalizedText);
        for (const term of allowList) {
            collectAllowListTermIntervals(folded, term, intervals);
        }
    }
    return sortAndMergeIntervals(intervals);
}

/**
 * Returns `true` if `[start, end)` overlaps any sorted immune interval (`O(log k)` binary search).
 */
export function OverlapsImmuneInterval(intervals: readonly ImmuneInterval[], start: number, end: number): boolean {
    if (intervals.length === 0 || start >= end) {
        return false;
    }
    let lo = 0;
    let hi = intervals.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const interval = intervals[mid];
        if (interval.End <= start) {
            lo = mid + 1;
        } else if (interval.Start >= end) {
            hi = mid - 1;
        } else {
            return true;
        }
    }
    return false;
}

/** Returns true if the entire trimmed text is a single RFC-4122 UUID. */
export function IsExactUUID(value: string): boolean {
    const trimmed = value.trim();
    if (trimmed.length !== 36) {
        return false;
    }
    return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(trimmed);
}

/** Object-oriented facade over `BuildImmunityMask` and `OverlapsImmuneInterval`. */
export class ImmunityMask {
    private readonly intervals: readonly ImmuneInterval[];

    constructor(normalizedText: string, allowList?: readonly string[]) {
        this.intervals = BuildImmunityMask(normalizedText, allowList);
    }

    /** Returns the sorted, merged immune intervals. */
    public GetIntervals(): readonly ImmuneInterval[] {
        return this.intervals;
    }

    /** Returns `true` if `[start, end)` overlaps any immune interval. */
    public Overlaps(start: number, end: number): boolean {
        return OverlapsImmuneInterval(this.intervals, start, end);
    }
}
