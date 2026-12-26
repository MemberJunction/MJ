/**
 * Recognizer interface and candidate types for Stage-1 deterministic PII detection.
 */

import type { NormalizedTextMapping } from '../normalizer/OffsetMappedNormalizer.js';
import type { PIIEntityType } from '../types.js';

/** Unresolved candidate span emitted by a Stage-1 recognizer in normalized-text coordinates. */
export interface PIIRawCandidate {
    Start: number;
    End: number;
    EntityType: PIIEntityType;
    BaseScore: number;
    Priority: number;
    RecognizerName: string;
    ChecksumValidated?: boolean;
    PositiveContextWords?: readonly string[];
    NegativeContextWords?: readonly string[];
    ContextBoostDelta?: number;
    NegativeContextPenalty?: number;
    /** When true (e.g., PEM private keys), candidate is not discarded by embedded immune intervals. */
    SupersedesImmunity?: boolean;
}

/**
 * Precomputed single-pass index of maximal contiguous ASCII digit runs grouped by exact length
 * (`9`, `10`, `11`), shared across all digit-run recognizers scanning the same normalized document.
 */
export interface DocumentDigitRunIndex {
    /** Normalized text snapshot this index was computed for (prevents stale reuse across different texts). */
    readonly Text: string;
    /** Start offsets of all maximal 9-digit ASCII runs (`US_SSN`, `US_ITIN`, `US_EIN`, `US_ABA_ROUTING`). */
    readonly Starts9: readonly number[];
    /** Start offsets of all maximal 10-digit ASCII runs (`US_NPI`, bare 10-digit `PHONE_NUMBER`). */
    readonly Starts10: readonly number[];
    /** Start offsets of all maximal 11-digit ASCII runs (bare 11-digit `PHONE_NUMBER`). */
    readonly Starts11: readonly number[];
    /** 26-bit mask of ASCII letters (`a` = bit 0 .. `z` = bit 25) present anywhere in the document text. */
    readonly AsciiLetterMask: number;
}

/** Shared scan options passed to every Stage-1 recognizer. */
export interface PIIRecognizerContext {
    IgnoreLoopbackAndPrivateIPs: boolean;
    EnabledEntityTypes: ReadonlySet<PIIEntityType>;
    /** Offset mapping from normalized text back to original text (used for Unicode dash checks). */
    NormalizedMapping?: NormalizedTextMapping;
    /** Precomputed once per document: `true` if `NormalizedText` contains any ASCII backslash (`\`). */
    HasBackslash?: boolean;
    /** Lazily populated single-pass digit-run and ASCII-letter index shared across recognizers for this document. */
    DigitRunIndex?: DocumentDigitRunIndex;
    /**
     * Minimum final score required for a candidate from the active recognizer to either meet threshold
     * or enter Stage-2 verification. Recognizers may skip constructing candidates that cannot reach it.
     */
    MinSurvivingScore?: number;
    /**
     * Fast document-level pre-check returning `false` only when NONE of `positiveWords` can possibly
     * match anywhere in the normalized document or caller context hints.
     */
    CanMatchPositiveContext?: (positiveWords: readonly string[]) => boolean;
}

/** Contract implemented by all built-in and custom Stage-1 PII recognizers. */
export interface IPIIRecognizer {
    readonly Name: string;
    readonly EntityType: PIIEntityType;
    readonly Priority: number;
    readonly PositiveContextWords: readonly string[];
    readonly NegativeContextWords: readonly string[];
    readonly ContextBoostDelta: number;
    readonly NegativeContextPenalty: number;
    readonly SupersedesImmunity?: boolean;

    /**
     * Scans `normalizedText` in linear `O(n)` time and returns raw candidate spans.
     */
    Detect(normalizedText: string, context: PIIRecognizerContext): PIIRawCandidate[];
}
