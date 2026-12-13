import { SafeJSONParse } from '@memberjunction/global';

/**
 * Strictly judge-visible concept fields used to fingerprint a Canon concept for `Rejected`
 * `Contradicts` edge freshness checks (Decision A67 / Findings 1214, 1230 & 1246).
 *
 * Unrelated metadata touches (such as `__mj_UpdatedAt`, `ParentID`, `Confidence`, or effective
 * dates not passed to the contradiction judge) are deliberately excluded so they never re-open
 * a human-rejected contradiction edge.
 */
export interface ContradictionConceptJudgeFields {
    readonly ID?: string;
    readonly Name?: string | null;
    readonly ConceptType?: string | null;
    readonly Synonyms?: readonly string[] | string | null;
    readonly Description?: string | null;
    readonly Specification?: string | null;
    readonly AuthorityTier?: string | null;
}

/**
 * Converts a `Date | string | null | undefined` to UTC epoch milliseconds, or `null` when absent/invalid.
 */
export function ParseContradictionConceptTimestampMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : null;
}

/**
 * Normalizes `Synonyms` from either a `string[]`, JSON-encoded array string, or comma-delimited string
 * into a sorted, trimmed, non-empty string array. Shared by both `MJGraphEdgeEntityServer` and
 * `CanonContradictionSweep` so both sides always produce identical fingerprints (Finding 1246).
 */
export function NormalizeContradictionConceptSynonyms(synonyms: readonly string[] | string | null | undefined): string[] {
    if (synonyms == null) return [];
    if (typeof synonyms !== 'string') {
        return [...synonyms]
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .sort();
    }
    const raw = synonyms.trim();
    if (raw.length === 0) return [];
    const parsed = SafeJSONParse<unknown>(raw);
    if (Array.isArray(parsed)) {
        return parsed
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .sort();
    }
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .sort();
}

/**
 * Builds the canonical deterministic JSON payload over strictly the judge-visible fields of a
 * Canon concept so both `MJGraphEdgeEntityServer` (at rejection time) and
 * `CanonContradictionSweep` (at sweep time) hash the exact same byte representation
 * (Decision A67 / Findings 1230 & 1246).
 */
export function BuildCanonicalContradictionConceptPayload(concept: ContradictionConceptJudgeFields): string {
    const canonical = {
        name: (concept.Name ?? '').trim(),
        conceptType: (concept.ConceptType ?? '').trim(),
        synonyms: NormalizeContradictionConceptSynonyms(concept.Synonyms),
        description: (concept.Description ?? '').trim(),
        specification: (concept.Specification ?? '').trim(),
        authorityTier: (concept.AuthorityTier ?? '').trim(),
    };
    return JSON.stringify(canonical);
}
