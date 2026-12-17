import { MJFieldSuggestionEntity } from '@memberjunction/core-entities';

/**
 * Evidence provenance summary attached to a field suggestion (strictly by reference —
 * never stores or exposes quoted source text without a runtime read-permission check).
 */
export interface FieldSuggestionEvidenceRef {
    readonly SuggestionId: string;
    readonly Source: MJFieldSuggestionEntity['Source'];
    readonly Confidence: number | null;
    readonly EvidenceEntityID: string | null;
    readonly EvidenceRecordID: string | null;
    readonly EvidencePassageRef: string | null;
}

/**
 * One distinct proposed value for a field, stacking all pending suggestions that agree on
 * that exact value together with their combined evidence references.
 */
export interface CoalescedSuggestedValueOption {
    readonly NormalizedValueKey: string;
    readonly SuggestedValue: string | null;
    readonly PrimarySuggestion: MJFieldSuggestionEntity;
    readonly SupportingSuggestions: readonly MJFieldSuggestionEntity[];
    readonly EvidenceRefs: readonly FieldSuggestionEvidenceRef[];
    readonly HighestConfidence: number | null;
}

/**
 * Coalesced view of all pending (`Outcome === null`) suggestions targeting a single field.
 */
export interface CoalescedFieldSuggestionGroup {
    readonly FieldKey: string;
    readonly AnchorKey: string;
    readonly TotalPendingCount: number;
    readonly HasCompetingValues: boolean;
    readonly Options: readonly CoalescedSuggestedValueOption[];
}

const EMPTY_VALUE_KEY = '__MJ_CLEAR_VALUE__';

function normalizeSuggestedValueKey(value: string | null | undefined): string {
    if (value === null || value === undefined) {
        return EMPTY_VALUE_KEY;
    }
    const trimmed = value.trim();
    return trimmed.length === 0 ? EMPTY_VALUE_KEY : trimmed;
}

function finiteConfidenceOrNegInf(s: MJFieldSuggestionEntity): number {
    return typeof s.Confidence === 'number' && Number.isFinite(s.Confidence) ? s.Confidence : -1;
}

function createdTimeOrZero(s: MJFieldSuggestionEntity): number {
    const raw = (s as { __mj_CreatedAt?: Date | string | null }).__mj_CreatedAt;
    if (!raw) {
        return 0;
    }
    const ts = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
    return Number.isFinite(ts) ? ts : 0;
}

function compareSuggestionsByRank(a: MJFieldSuggestionEntity, b: MJFieldSuggestionEntity): number {
    const confDiff = finiteConfidenceOrNegInf(b) - finiteConfidenceOrNegInf(a);
    if (confDiff !== 0) {
        return confDiff;
    }
    return createdTimeOrZero(b) - createdTimeOrZero(a);
}

/**
 * Coalesces pending (`Outcome === null`) field suggestions per target field (`AnchorKey`):
 * - Suggestions proposing the exact same value are stacked into a single option with combined
 *   evidence references and the highest-confidence primary suggestion.
 * - Distinct proposed values on the same field produce competing options ordered by confidence
 *   descending so the UI can display a compact switcher or side-by-side comparison.
 */
export function CoalescePendingFieldSuggestions(
    suggestions: ReadonlyArray<MJFieldSuggestionEntity>
): Map<string, CoalescedFieldSuggestionGroup> {
    const byField = new Map<string, { anchorKey: string; items: MJFieldSuggestionEntity[] }>();

    for (const suggestion of suggestions) {
        if (suggestion.Outcome !== null && suggestion.Outcome !== undefined) {
            continue;
        }
        const rawAnchor = (suggestion.AnchorKey ?? '').trim();
        if (!rawAnchor) {
            continue;
        }
        const fieldKey = rawAnchor.toLowerCase();
        let bucket = byField.get(fieldKey);
        if (!bucket) {
            bucket = { anchorKey: rawAnchor, items: [] };
            byField.set(fieldKey, bucket);
        }
        bucket.items.push(suggestion);
    }

    const result = new Map<string, CoalescedFieldSuggestionGroup>();

    for (const [fieldKey, bucket] of byField.entries()) {
        const byValue = new Map<string, MJFieldSuggestionEntity[]>();
        for (const item of bucket.items) {
            const valKey = normalizeSuggestedValueKey(item.SuggestedValue);
            const list = byValue.get(valKey);
            if (list) {
                list.push(item);
            } else {
                byValue.set(valKey, [item]);
            }
        }

        const options: CoalescedSuggestedValueOption[] = [];
        for (const [valKey, list] of byValue.entries()) {
            const sorted = [...list].sort(compareSuggestionsByRank);
            const primary = sorted[0];
            let highestConfidence: number | null = null;
            const evidenceRefs: FieldSuggestionEvidenceRef[] = [];
            const seenEvidenceKeys = new Set<string>();

            for (const item of sorted) {
                if (typeof item.Confidence === 'number' && Number.isFinite(item.Confidence)) {
                    highestConfidence =
                        highestConfidence === null ? item.Confidence : Math.max(highestConfidence, item.Confidence);
                }
                const evKey = `${(item.EvidenceEntityID ?? '').toLowerCase()}::${(item.EvidenceRecordID ?? '').toLowerCase()}::${(item.EvidencePassageRef ?? '').trim()}::${item.ID}`;
                if (!seenEvidenceKeys.has(evKey)) {
                    seenEvidenceKeys.add(evKey);
                    evidenceRefs.push({
                        SuggestionId: item.ID,
                        Source: item.Source,
                        Confidence: item.Confidence ?? null,
                        EvidenceEntityID: item.EvidenceEntityID ?? null,
                        EvidenceRecordID: item.EvidenceRecordID ?? null,
                        EvidencePassageRef: item.EvidencePassageRef ?? null,
                    });
                }
            }

            options.push({
                NormalizedValueKey: valKey,
                SuggestedValue: primary.SuggestedValue ?? null,
                PrimarySuggestion: primary,
                SupportingSuggestions: sorted,
                EvidenceRefs: evidenceRefs,
                HighestConfidence: highestConfidence,
            });
        }

        options.sort((a, b) => compareSuggestionsByRank(a.PrimarySuggestion, b.PrimarySuggestion));

        result.set(fieldKey, {
            FieldKey: fieldKey,
            AnchorKey: bucket.anchorKey,
            TotalPendingCount: bucket.items.length,
            HasCompetingValues: options.length > 1,
            Options: options,
        });
    }

    return result;
}
