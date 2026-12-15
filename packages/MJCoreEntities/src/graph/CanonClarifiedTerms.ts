/**
 * @fileoverview Conversation-scoped Canon term disambiguation memory (`ClarifiedTerms`).
 *
 * Pure, browser-safe, JSON-serializable map helpers shared by Betty, Skip, and any MJ agent host
 * so ambiguous terms settled in a conversation (e.g., `"Pipe"` -> `Pipe (Plumbing Standard)` or
 * `"Active Member"` -> chosen concept + `"exclude EDPs"`) persist cleanly across follow-up turns
 * without hijacking `CanonContextResolverParams.Seeds` (U5 Rule 4) and without leaking across
 * conversations, users, or tenants.
 *
 * Security invariants:
 * - Entries stay strictly in-session/in-conversation unless explicitly promoted via
 *   `CanonProposalLedger.RecordCanonProposal`.
 * - Every clarified `ConceptID` is re-verified per turn by `CanonContextResolver` against
 *   `usableGraphIds` (Decision A36 `Use` permission), `FilterNodesForUser` (`ContextUser` +
 *   `AudienceReaders`), FLS (`Name`), `IncludeProposed`, and `AsOfDate`.
 * - `PolicyHint` is length-bounded untrusted session text returned structurally; it never
 *   bypasses RLS, entity permissions, or approved Canon Constraints.
 * - Prototype-polluting keys (`__proto__`, `constructor`, `prototype`) and malformed/null entries
 *   are rejected safely without throwing or mutating object prototypes.
 *
 * @module @memberjunction/core-entities
 */

/** Maximum character length retained for a session-scoped `PolicyHint` (bounds untrusted user text in state and prompts). */
export const MAX_CLARIFIED_POLICY_HINT_LENGTH = 500;
/** Maximum character length retained for a clarified surface `Term` (bounds untrusted user text echoed in `AppliedClarifiedTerms`). */
export const MAX_CLARIFIED_TERM_LENGTH = 200;
/** Maximum entries retained per conversation map in {@link SetClarifiedTerm} (bounds serialized conversation state; oldest `ClarifiedAt` entry is evicted on overflow). */
export const MAX_CLARIFIED_TERMS_ENTRIES = 50;
/** Maximum question/clause length scanned by {@link FindClarifiedTermsInText} (matches `CanonQuestionTerms` 2,000-char bound). */
const MAX_CLARIFIED_TEXT_SCAN_LENGTH = 2_000;
/** Lowest printable ASCII character code (`0x20` space); control chars below this are normalized to spaces. */
const ASCII_SPACE_CODE = 32;
/** ASCII DEL control character code (`0x7F`); stripped from sanitized text. */
const ASCII_DEL_CODE = 127;
/** Start of UTF-16 high-surrogate code unit range (`0xD800`) to prevent splitting surrogate pairs on truncation. */
const HIGH_SURROGATE_MIN = 0xd800;
/** End of UTF-16 high-surrogate code unit range (`0xDBFF`) to prevent splitting surrogate pairs on truncation. */
const HIGH_SURROGATE_MAX = 0xdbff;
/** Start of UTF-16 low-surrogate code unit range (`0xDC00`) to pair with preceding high surrogates. */
const LOW_SURROGATE_MIN = 0xdc00;
/** End of UTF-16 low-surrogate code unit range (`0xDFFF`) to pair with preceding high surrogates. */
const LOW_SURROGATE_MAX = 0xdfff;

const UNSAFE_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** One conversation-scoped disambiguation decision made by a user. */
export interface CanonClarifiedTermEntry {
    /** Original surface term that was ambiguous (e.g., `"Pipe"`, `"Active Member"`). */
    readonly Term: string;
    /** Chosen `MJ: Graph Concepts.ID` selected by the user. */
    readonly ConceptID: string;
    /**
     * Optional owning `MJ: Graphs.ID` of the chosen concept (recommended for multi-graph orgs
     * and 5d cross-graph disambiguation; verified against `usableGraphIds` on every turn).
     */
    readonly GraphID?: string | null;
    /** Optional UI display hint (never trusted over the live FLS-projected concept `Name`). */
    readonly ConceptName?: string | null;
    /**
     * Optional session-scoped policy/filter hint attached to this clarification
     * (e.g., Skip: `"exclude EDPs"`; Betty: `"apply to associate members only"`).
     * Surfaced structurally on `CanonContextResult` / `SkipCanonContextPayload` — never bypasses RLS or Constraints.
     */
    readonly PolicyHint?: string | null;
    /** ISO-8601 timestamp when the user made this clarification. */
    readonly ClarifiedAt: string;
    /** Optional user ID who recorded this clarification (audit/debugging; visibility still checked per active caller + audience). */
    readonly ClarifiedByUserID?: string | null;
}

/**
 * Plain JSON-serializable map keyed by {@link NormalizeClarifiedTermKey}.
 * Each host stores this in its own conversation/session boundary (zero shared process-wide cache).
 */
export type CanonClarifiedTermsMap = Readonly<Record<string, CanonClarifiedTermEntry>>;

function isSafeMapKey(key: string): boolean {
    return key.length > 0 && !UNSAFE_MAP_KEYS.has(key);
}

function defineOwnEntry(target: Record<string, CanonClarifiedTermEntry>, key: string, value: CanonClarifiedTermEntry): void {
    if (!isSafeMapKey(key)) {
        return;
    }
    Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    });
}

function isUnicodeWhitespaceCode(code: number): boolean {
    return (
        code <= ASCII_SPACE_CODE ||
        code === 0x00a0 || // NBSP
        code === 0x1680 ||
        (code >= 0x2000 && code <= 0x200a) ||
        code === 0x2028 ||
        code === 0x2029 ||
        code === 0x202f ||
        code === 0x205f ||
        code === 0x3000 ||
        code === 0xfeff
    );
}

/** Runtime guard validating an untrusted/JSON-parsed clarified term entry without throwing on null/malformed fields. */
export function IsValidClarifiedTermEntry(entry: unknown): entry is CanonClarifiedTermEntry {
    if (!entry || typeof entry !== 'object') {
        return false;
    }
    const candidate = entry as Partial<CanonClarifiedTermEntry>;
    return (
        typeof candidate.Term === 'string' &&
        typeof candidate.ConceptID === 'string' &&
        candidate.ConceptID.trim().length > 0
    );
}

/**
 * Sanitizes and bounds an untrusted string in O(n) time without splitting UTF-16 surrogate pairs:
 * strips DEL (`0x7F`), collapses ASCII control chars and Unicode whitespace to single spaces,
 * trims ends, and caps total UTF-16 length at `maxLength`.
 */
function sanitizeBoundedText(text: string | null | undefined, maxLength: number): string | null {
    if (typeof text !== 'string') {
        return null;
    }
    const chars: string[] = [];
    let inWhitespace = true;
    for (let i = 0; i < text.length && chars.length < maxLength; i++) {
        const code = text.charCodeAt(i);
        if (code === ASCII_DEL_CODE) {
            continue;
        }
        if (isUnicodeWhitespaceCode(code)) {
            if (!inWhitespace) {
                chars.push(' ');
                inWhitespace = true;
            }
            continue;
        }
        // Preserve surrogate pairs atomically: never emit an orphaned high surrogate at maxLength - 1.
        if (code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX) {
            const nextCode = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (nextCode >= LOW_SURROGATE_MIN && nextCode <= LOW_SURROGATE_MAX) {
                if (chars.length + 2 > maxLength) {
                    break;
                }
                chars.push(text[i], text[i + 1]);
                i++;
                inWhitespace = false;
            }
            continue;
        }
        // Skip stray unpaired low surrogates.
        if (code >= LOW_SURROGATE_MIN && code <= LOW_SURROGATE_MAX) {
            continue;
        }
        chars.push(text[i]);
        inWhitespace = false;
    }
    while (chars.length > 0 && chars[chars.length - 1] === ' ') {
        chars.pop();
    }
    return chars.length > 0 ? chars.join('') : null;
}

/**
 * Normalizes a clarified term key in strict O(n) time (no backtracking regex):
 * trims leading/trailing whitespace, collapses ASCII and Unicode whitespace (incl. NBSP) to single spaces,
 * and lowercases.
 */
export function NormalizeClarifiedTermKey(term: string | null | undefined): string {
    if (typeof term !== 'string' || term.length === 0) {
        return '';
    }
    const parts: string[] = [];
    let inWhitespace = true;
    for (let i = 0; i < term.length; i++) {
        const code = term.charCodeAt(i);
        if (code === ASCII_DEL_CODE) {
            continue;
        }
        if (isUnicodeWhitespaceCode(code)) {
            if (!inWhitespace) {
                parts.push(' ');
                inWhitespace = true;
            }
        } else {
            parts.push(term[i].toLowerCase());
            inWhitespace = false;
        }
    }
    if (parts.length > 0 && parts[parts.length - 1] === ' ') {
        parts.pop();
    }
    return parts.join('');
}

/**
 * Sanitizes and bounds a clarified surface `Term` in O(n) time (control-char stripping,
 * Unicode whitespace collapse, surrogate-pair-safe cap at {@link MAX_CLARIFIED_TERM_LENGTH}).
 */
export function SanitizeClarifiedTerm(term: string | null | undefined): string | null {
    return sanitizeBoundedText(term, MAX_CLARIFIED_TERM_LENGTH);
}

/**
 * Sanitizes and bounds an optional session `PolicyHint` in O(n) time:
 * replaces control characters and Unicode whitespace with single spaces, trims, and caps at
 * {@link MAX_CLARIFIED_POLICY_HINT_LENGTH} without splitting UTF-16 surrogate pairs. Returns `null` when empty.
 */
export function SanitizeClarifiedPolicyHint(hint: string | null | undefined): string | null {
    return sanitizeBoundedText(hint, MAX_CLARIFIED_POLICY_HINT_LENGTH);
}

function copySafeMapEntries(current: CanonClarifiedTermsMap | undefined): Record<string, CanonClarifiedTermEntry> {
    const next: Record<string, CanonClarifiedTermEntry> = {};
    if (!current || typeof current !== 'object') {
        return next;
    }
    for (const [k, v] of Object.entries(current)) {
        if (!isSafeMapKey(k) || !IsValidClarifiedTermEntry(v)) {
            continue;
        }
        defineOwnEntry(next, k, v);
    }
    return next;
}

/**
 * Returns a new {@link CanonClarifiedTermsMap} with `entry` stored under its normalized term key.
 * Overwrites any prior entry for the same normalized term (supporting mid-conversation switches).
 * Rejects prototype-polluting keys (`__proto__`, `constructor`, `prototype`) and malformed entries.
 */
export function SetClarifiedTerm(
    current: CanonClarifiedTermsMap | undefined,
    entry: CanonClarifiedTermEntry,
): CanonClarifiedTermsMap {
    const next = copySafeMapEntries(current);
    if (!IsValidClarifiedTermEntry(entry)) {
        return next;
    }
    const sanitizedTerm = SanitizeClarifiedTerm(entry.Term);
    const key = NormalizeClarifiedTermKey(sanitizedTerm);
    const conceptId = entry.ConceptID.trim();
    if (!sanitizedTerm || !isSafeMapKey(key) || !conceptId) {
        return next;
    }
    const normalized: CanonClarifiedTermEntry = {
        Term: sanitizedTerm,
        ConceptID: conceptId,
        GraphID: typeof entry.GraphID === 'string' && entry.GraphID.trim() ? entry.GraphID.trim() : null,
        ConceptName: typeof entry.ConceptName === 'string' && entry.ConceptName.trim() ? entry.ConceptName.trim() : null,
        PolicyHint: SanitizeClarifiedPolicyHint(entry.PolicyHint),
        ClarifiedAt: typeof entry.ClarifiedAt === 'string' ? entry.ClarifiedAt : '',
        ClarifiedByUserID:
            typeof entry.ClarifiedByUserID === 'string' && entry.ClarifiedByUserID.trim() ? entry.ClarifiedByUserID.trim() : null,
    };
    defineOwnEntry(next, key, normalized);
    const keys = Object.keys(next);
    if (keys.length > MAX_CLARIFIED_TERMS_ENTRIES) {
        // Evict oldest entries by ClarifiedAt (preserving the newly set key) so conversation state stays bounded.
        const evictable = keys
            .filter((k) => k !== key)
            .sort((a, b) => (next[a].ClarifiedAt || '').localeCompare(next[b].ClarifiedAt || '') || a.localeCompare(b));
        const toRemove = keys.length - MAX_CLARIFIED_TERMS_ENTRIES;
        for (let i = 0; i < toRemove && i < evictable.length; i++) {
            delete next[evictable[i]];
        }
    }
    return next;
}

/**
 * Returns a new {@link CanonClarifiedTermsMap} with `term` removed (case/whitespace-insensitive).
 * Strips unsafe prototype-polluting keys and malformed/null entries safely.
 */
export function ClearClarifiedTerm(
    current: CanonClarifiedTermsMap | undefined,
    term: string,
): CanonClarifiedTermsMap {
    if (!current || typeof current !== 'object') {
        return {};
    }
    const targetKey = NormalizeClarifiedTermKey(term);
    const next: Record<string, CanonClarifiedTermEntry> = {};
    for (const [k, v] of Object.entries(current)) {
        if (!isSafeMapKey(k) || !IsValidClarifiedTermEntry(v)) {
            continue;
        }
        if (targetKey && (NormalizeClarifiedTermKey(k) === targetKey || NormalizeClarifiedTermKey(v.Term) === targetKey)) {
            continue;
        }
        defineOwnEntry(next, k, v);
    }
    return next;
}

/**
 * Looks up a clarified term by normalized key (tolerating non-normalized caller-built maps while
 * safely ignoring prototype-polluting keys and null/malformed entries).
 */
export function LookupClarifiedTerm(
    current: CanonClarifiedTermsMap | undefined,
    term: string | null | undefined,
): CanonClarifiedTermEntry | undefined {
    if (!current || typeof current !== 'object') {
        return undefined;
    }
    const targetKey = NormalizeClarifiedTermKey(term);
    if (!isSafeMapKey(targetKey)) {
        return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(current, targetKey)) {
        const direct = current[targetKey];
        if (IsValidClarifiedTermEntry(direct)) {
            return direct;
        }
    }
    for (const [k, v] of Object.entries(current)) {
        if (!isSafeMapKey(k) || !IsValidClarifiedTermEntry(v)) {
            continue;
        }
        if (NormalizeClarifiedTermKey(k) === targetKey || NormalizeClarifiedTermKey(v.Term) === targetKey) {
            return v;
        }
    }
    return undefined;
}

/** True when `ch` is an ASCII letter or digit (used for O(1) word-boundary checks). */
function isAsciiWordChar(ch: string | undefined): boolean {
    if (!ch) {
        return false;
    }
    const code = ch.charCodeAt(0);
    return (
        (code >= 48 && code <= 57) || // 0-9
        (code >= 65 && code <= 90) || // A-Z
        (code >= 97 && code <= 122) || // a-z
        code === 95 // _
    );
}

/** True when `needle` (already normalized) occurs in `haystack` (already normalized) at ASCII word boundaries. */
export function ContainsTermAtWordBoundary(haystack: string, needle: string): boolean {
    if (!needle || needle.length > haystack.length) {
        return false;
    }
    let searchFrom = 0;
    while (searchFrom <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, searchFrom);
        if (idx === -1) {
            return false;
        }
        const before = idx > 0 ? haystack[idx - 1] : undefined;
        const after = idx + needle.length < haystack.length ? haystack[idx + needle.length] : undefined;
        const leftOk = !isAsciiWordChar(needle[0]) || !isAsciiWordChar(before);
        const rightOk = !isAsciiWordChar(needle[needle.length - 1]) || !isAsciiWordChar(after);
        if (leftOk && rightOk) {
            return true;
        }
        searchFrom = idx + 1;
    }
    return false;
}

/**
 * Returns every clarified entry in `current` whose normalized `Term` appears at word boundaries
 * inside `text` (longest terms first, deduplicated by normalized key).
 *
 * Uses O(n) whitespace normalization + `indexOf` boundary checks so it handles multi-word clauses
 * from `ExtractQuestionTerms` (e.g., `"2026 renewal rules for Pipe"`) with zero regex backtracking.
 */
export function FindClarifiedTermsInText(
    current: CanonClarifiedTermsMap | undefined,
    text: string | null | undefined,
): readonly CanonClarifiedTermEntry[] {
    if (!current || typeof current !== 'object' || typeof text !== 'string' || text.length === 0) {
        return [];
    }
    const normalizedText = NormalizeClarifiedTermKey(text.slice(0, MAX_CLARIFIED_TEXT_SCAN_LENGTH));
    if (!normalizedText) {
        return [];
    }
    const entries: Array<{ readonly Key: string; readonly Entry: CanonClarifiedTermEntry }> = [];
    const seenKeys = new Set<string>();
    for (const [rawKey, entry] of Object.entries(current)) {
        if (!isSafeMapKey(rawKey) || !IsValidClarifiedTermEntry(entry)) {
            continue;
        }
        const key = NormalizeClarifiedTermKey(entry.Term || rawKey);
        if (!isSafeMapKey(key) || seenKeys.has(key)) {
            continue;
        }
        seenKeys.add(key);
        entries.push({ Key: key, Entry: entry });
    }
    entries.sort((a, b) => b.Key.length - a.Key.length || a.Key.localeCompare(b.Key));

    const matched: CanonClarifiedTermEntry[] = [];
    for (const item of entries) {
        if (ContainsTermAtWordBoundary(normalizedText, item.Key)) {
            matched.push(item.Entry);
        }
    }
    return matched;
}
