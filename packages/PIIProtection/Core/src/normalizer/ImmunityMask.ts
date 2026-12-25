/**
 * Pre-scan immunity mask computing sorted, non-overlapping intervals that must not be redacted:
 * - RFC-4122 UUIDs (critical for preserving MJ `EntityID`, `RecordID`, `UserID`, `ConversationID`)
 * - Existing `[[PII:...]]` placeholders and `[REDACTED_...]` / `[HASH:...]` markers (strict idempotency)
 * - Case-insensitive allow-list literal terms/phrases matched on token boundaries
 */

/** Category of an immune text interval. */
export type ImmuneIntervalKind = 'UUID' | 'Placeholder' | 'RedactionMarker' | 'AllowList';

/** Inclusive-start, exclusive-end immune span in normalized text coordinates. */
export interface ImmuneInterval {
    Start: number;
    End: number;
    Kind: ImmuneIntervalKind;
}

const UUID_REGEX = /(?<![0-9a-fA-F])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F])/g;
const PLACEHOLDER_REGEX = /\[\[PII:[A-Z0-9_:]{1,48}\]\]/g;
const REDACTION_MARKER_REGEX = /\[(?:REDACTED_[A-Z0-9_:]{1,64}|HASH:[A-Z0-9_:]{1,64})\]/g;

/** Returns true if a UTF-16 code unit is an ASCII alphanumeric character. */
function isWordCharCode(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x5f
    );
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

/**
 * Finds all case-insensitive literal occurrences of `term` on word boundaries using linear `indexOf`.
 * Zero regex compilation means zero ReDoS risk even for adversarial caller-provided allow-lists.
 */
function collectAllowListTermIntervals(lowerText: string, term: string, out: ImmuneInterval[]): void {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
        return;
    }
    const lowerTerm = trimmed.toLowerCase();
    const startsWithWord = isWordCharCode(lowerTerm.charCodeAt(0));
    const endsWithWord = isWordCharCode(lowerTerm.charCodeAt(lowerTerm.length - 1));

    let searchFrom = 0;
    while (searchFrom <= lowerText.length - lowerTerm.length) {
        const idx = lowerText.indexOf(lowerTerm, searchFrom);
        if (idx < 0) {
            break;
        }
        const end = idx + lowerTerm.length;
        const leftOk = !startsWithWord || idx === 0 || !isWordCharCode(lowerText.charCodeAt(idx - 1));
        const rightOk = !endsWithWord || end === lowerText.length || !isWordCharCode(lowerText.charCodeAt(end));
        if (leftOk && rightOk) {
            out.push({ Start: idx, End: end, Kind: 'AllowList' });
        }
        searchFrom = idx + 1;
    }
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
    if (normalizedText.includes('[[PII:')) {
        collectRegexIntervals(normalizedText, PLACEHOLDER_REGEX, 'Placeholder', intervals);
    }
    if (normalizedText.includes('[REDACTED_') || normalizedText.includes('[HASH:')) {
        collectRegexIntervals(normalizedText, REDACTION_MARKER_REGEX, 'RedactionMarker', intervals);
    }
    if (allowList && allowList.length > 0) {
        const lowerText = normalizedText.toLowerCase();
        for (const term of allowList) {
            collectAllowListTermIntervals(lowerText, term, intervals);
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
