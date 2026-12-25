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

/** Shared scan options passed to every Stage-1 recognizer. */
export interface PIIRecognizerContext {
    IgnoreLoopbackAndPrivateIPs: boolean;
    EnabledEntityTypes: ReadonlySet<PIIEntityType>;
    /** Offset mapping from normalized text back to original text (used for Unicode dash checks). */
    NormalizedMapping?: NormalizedTextMapping;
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
