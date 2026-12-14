/**
 * @fileoverview Search result fusion using Reciprocal Rank Fusion (RRF).
 *
 * Two fusion layers:
 *   1. **Per-scope / per-source fusion** — `Fuse()` takes labeled lists from a single scope's
 *      providers (vector, full-text, entity, storage) and produces a single ranked list for
 *      that scope. Per-provider fusion weights are honored when supplied.
 *   2. **Cross-scope fusion** — `CrossScopeFusion()` takes an already-per-scope-fused map
 *      (`scopeID → results`) and combines them into a single ranked list across all scopes.
 *
 * Both layers use the shared `ComputeRRF()` from `@memberjunction/core`. Deduplication is
 * handled separately via `Deduplicate()` so callers can control ordering of dedup vs.
 * re-ranking vs. permission safety net.
 *
 * @module @memberjunction/search-engine
 */

import { ComputeRRF, ScoredCandidate } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    SearchResultItem,
    SearchSource,
    SearchScoreBreakdown,
    FusionWeightsByProvider,
    SearchResultScopeAttribution,
} from './search.types';

/** The RRF smoothing constant: a result at rank r in a list contributes weight / (RRF_K + r). */
export const RRF_K = 60;

/**
 * Apply `MinScore` to one lane's results, before fusion.
 *
 * Only the semantic (vector) lane gets a numeric floor: its score is a similarity, so "below X"
 * means "not similar enough". Keyword, full-text, tag and storage hits have no floor — a hit
 * there already means the text matched, and their scores (a match-breadth heuristic, a rank) say
 * nothing a threshold could use. Fused RRF scores are rank-based and never compared to MinScore.
 *
 * @param source - The lane the results came from.
 * @param results - That lane's results, as the provider returned them.
 * @param minScore - The caller's MinScore (0 or unset = no floor).
 * @returns The results that pass, order unchanged.
 */
export function ApplySemanticFloor(source: SearchSource, results: SearchResultItem[], minScore: number | undefined): SearchResultItem[] {
    if (source !== 'vector' || !minScore || minScore <= 0) return results;
    // Falling back to `Score` is valid HERE only: this runs before fusion, on the vector
    // provider's own items, where `Score` is still the provider's raw similarity. The client-side
    // counterpart (ng-search `PassesSemanticFloor`) sees fused results, where `Score` is
    // rank-based, so it deliberately does NOT fall back. Keep the two as they are.
    return results.filter(r => (r.ScoreBreakdown?.Vector ?? r.Score) >= minScore);
}

/**
 * A labeled list of search results from a single source.
 */
export interface LabeledResultList {
    /** Which search source produced these results */
    Source: SearchSource;
    /** The results, sorted by descending relevance */
    Results: SearchResultItem[];
}

/**
 * Return a shallow copy of `item` with originating scope attribution stamped onto it.
 * If `item` already carries scope attribution, the new scope is appended to `OriginatingScopes`
 * (deduplicated case-insensitively via `UUIDsEqual`) while keeping the existing primary scope.
 */
export function StampOriginatingScope(
    item: SearchResultItem,
    scopeID: string,
    scopeName?: string,
): SearchResultItem {
    const trimmedID = scopeID.trim();
    if (trimmedID.length === 0) return item;
    const entry = buildScopeAttribution(trimmedID, scopeName);
    const existing = CollectScopeAttributions(item);
    if (existing.length === 0) {
        return {
            ...item,
            OriginatingScopeID: entry.ScopeID,
            ...(entry.ScopeName !== undefined ? { OriginatingScopeName: entry.ScopeName } : {}),
            OriginatingScopes: [entry],
        };
    }
    const merged = mergeAttributionLists(existing, [entry]);
    return applyScopeAttribution(item, merged);
}

/**
 * Collect the deduplicated originating scope attributions already carried on `item`
 * (combining `OriginatingScopeID`/`OriginatingScopeName` and `OriginatingScopes`, primary first).
 */
export function CollectScopeAttributions(item: SearchResultItem): SearchResultScopeAttribution[] {
    const collected: SearchResultScopeAttribution[] = [];
    if (item.OriginatingScopeID && item.OriginatingScopeID.trim().length > 0) {
        addUniqueAttribution(collected, buildScopeAttribution(item.OriginatingScopeID.trim(), item.OriginatingScopeName));
    }
    for (const entry of item.OriginatingScopes ?? []) {
        if (entry && typeof entry.ScopeID === 'string' && entry.ScopeID.trim().length > 0) {
            addUniqueAttribution(collected, buildScopeAttribution(entry.ScopeID.trim(), entry.ScopeName));
        }
    }
    return collected;
}

/**
 * Combine scope attributions from a `primary` item (whose primary scope wins) and a `secondary`
 * item. Returns `{}` when neither item carries scope attribution so unscoped items stay clean.
 */
export function MergeScopeAttributions(
    primary: SearchResultItem,
    secondary: SearchResultItem,
): Partial<Pick<SearchResultItem, 'OriginatingScopeID' | 'OriginatingScopeName' | 'OriginatingScopes'>> {
    const primaryList = CollectScopeAttributions(primary);
    const secondaryList = CollectScopeAttributions(secondary);
    const combined = mergeAttributionLists(primaryList, secondaryList);
    if (combined.length === 0) return {};
    const head = combined[0];
    return {
        OriginatingScopeID: head.ScopeID,
        ...(head.ScopeName !== undefined ? { OriginatingScopeName: head.ScopeName } : {}),
        OriginatingScopes: combined,
    };
}

function buildScopeAttribution(scopeID: string, scopeName?: string): SearchResultScopeAttribution {
    const trimmedName = typeof scopeName === 'string' && scopeName.trim().length > 0 ? scopeName.trim() : undefined;
    return trimmedName !== undefined ? { ScopeID: scopeID, ScopeName: trimmedName } : { ScopeID: scopeID };
}

function addUniqueAttribution(target: SearchResultScopeAttribution[], candidate: SearchResultScopeAttribution): void {
    const existing = target.find(entry => UUIDsEqual(entry.ScopeID, candidate.ScopeID));
    if (!existing) {
        target.push(candidate);
        return;
    }
    if (existing.ScopeName === undefined && candidate.ScopeName !== undefined) {
        existing.ScopeName = candidate.ScopeName;
    }
}

function mergeAttributionLists(
    first: SearchResultScopeAttribution[],
    second: SearchResultScopeAttribution[],
): SearchResultScopeAttribution[] {
    const merged: SearchResultScopeAttribution[] = [];
    for (const entry of first) {
        addUniqueAttribution(merged, { ...entry });
    }
    for (const entry of second) {
        addUniqueAttribution(merged, { ...entry });
    }
    return merged;
}

function applyScopeAttribution(item: SearchResultItem, attributions: SearchResultScopeAttribution[]): SearchResultItem {
    if (attributions.length === 0) return item;
    const head = attributions[0];
    return {
        ...item,
        OriginatingScopeID: head.ScopeID,
        ...(head.ScopeName !== undefined ? { OriginatingScopeName: head.ScopeName } : {}),
        OriginatingScopes: attributions,
    };
}

/**
 * Handles fusion and deduplication of multi-source search results
 * using Reciprocal Rank Fusion.
 */
export class SearchFusion {
    /**
     * Fuse multiple ranked result lists using RRF, deduplicate, and return
     * the top results up to maxResults.
     *
     * `Score` on every returned item is the RRF score divided by its maximum (see
     * `normalizeByRRFMax`), in [0, 1], including when only one source has results.
     * Each provider's raw score stays in `ScoreBreakdown`.
     *
     * @param lists - Labeled result lists from each search source
     * @param maxResults - Maximum number of results to return
     * @param fusionWeights - Optional per-provider weights applied during RRF.
     *                       Keys match `SearchSource` values (plus any custom source types).
     *                       Missing keys default to 1.0. Only applied when there are 2+ sources.
     * @returns Fused, deduplicated, and ranked results
     */
    public Fuse(
        lists: LabeledResultList[],
        maxResults: number,
        fusionWeights?: FusionWeightsByProvider
    ): SearchResultItem[] {
        // Defensive sanitation: reject items with non-finite Score or empty
        // RecordID before fusion. A custom 3rd-party provider that returns
        // `Score: NaN`, `Score: undefined`, or `RecordID: ''` would otherwise
        // poison the RRF sort (NaN comparisons are always false → unstable
        // ordering) or short-circuit dedup (empty key collisions). Filter
        // here once rather than in three downstream places.
        const sanitized: LabeledResultList[] = lists.map(l => ({
            Source: l.Source,
            Results: l.Results.filter(r =>
                r != null
                && typeof r.RecordID === 'string'
                && r.RecordID.length > 0
                && Number.isFinite(r.Score)
            ),
        }));

        // Collect only lists that have (sanitized) results. A provider list carrying FusionLane
        // tags is first split into one ranked list per lane (see splitByFusionLane).
        const nonEmpty = sanitized.flatMap(l => this.splitByFusionLane(l)).filter(l => l.Results.length > 0);
        if (nonEmpty.length === 0) return [];

        // Single source: RRF over one list is just its rank order, so Score = 1/(k+r) divided by
        // its maximum 1/(k+1), i.e. (k+1)/(k+r). The same scale as the multi-source path, so a
        // MinScore-free client sees one meaning of Score; the raw score stays in ScoreBreakdown.
        if (nonEmpty.length === 1) {
            return nonEmpty[0].Results.slice(0, maxResults).map((r, i) => ({
                ...r,
                Score: (RRF_K + 1) / (RRF_K + i + 1),
            }));
        }

        // Multiple sources: apply RRF with optional weights
        return this.applyRRF(nonEmpty, maxResults, fusionWeights);
    }

    /**
     * Fuse already-per-scope-fused result lists into a single cross-scope ranking.
     *
     * Each entry in `scopeResults` is a per-scope ranked list (already internally fused
     * across its providers via `Fuse()`). Cross-scope RRF treats each scope's ranking as
     * one input list to a new RRF computation, so records that appear in multiple scopes
     * get boosted.
     *
     * @param scopeResults - Map of `scopeID → per-scope results`.
     * @param maxResults - Maximum number of results to return.
     * @param fusionWeights - Optional per-scope weights keyed by scope ID. Missing keys
     *                       default to 1.0.
     * @returns Fused, cross-scope-ranked results (not yet deduplicated).
     */
    public CrossScopeFusion(
        scopeResults: Map<string, SearchResultItem[]>,
        maxResults: number,
        fusionWeights?: Record<string, number>
    ): SearchResultItem[] {
        // Filter empty scopes
        const entries = Array.from(scopeResults.entries()).filter(([, list]) => list.length > 0);
        if (entries.length === 0) return [];
        if (entries.length === 1) {
            const [onlyScopeID, onlyList] = entries[0];
            return onlyList.slice(0, maxResults).map(r => ensureScopeAttribution(r, onlyScopeID));
        }

        // Build per-scope ScoredCandidate lists (by-record-identity keyed on EntityName::RecordID
        // so the same logical record across scopes merges properly). `Rank` is included as
        // an excess property so test doubles that key off of it work while real ComputeRRF
        // (which keys off array position) continues to behave correctly.
        const rankedLists: ScoredCandidate[][] = entries.map(([, list]) =>
            list.map((r, i) => ({
                ID: `${r.EntityName}::${r.RecordID}`,
                Score: r.Score,
                Rank: i + 1
            } as ScoredCandidate))
        );
        const weights = entries.map(([scopeID]) => fusionWeights?.[scopeID] ?? 1);

        const fused = this.computeWeightedRRF(rankedLists, weights);
        const resultMap = this.mergeCrossScopeContributors(entries, weights);

        const ranked = fused.slice(0, maxResults).map(candidate => {
            const item = resultMap.get(candidate.ID);
            if (item) return { ...item, Score: candidate.Score };
            return this.createFallbackItem(candidate);
        });
        return this.normalizeByRRFMax(ranked, weights);
    }

    /**
     * Merge per-scope items for each `EntityName::RecordID`, choosing the highest-contributing
     * scope (by RRF contribution `weight / (k + rank)`, breaking ties by item score then scope
     * order) as the primary item & `OriginatingScopeID`, while retaining all contributing scopes
     * in `OriginatingScopes` and combining `ScoreBreakdown` + `Tags`.
     */
    private mergeCrossScopeContributors(
        entries: Array<[string, SearchResultItem[]]>,
        weights: number[],
    ): Map<string, SearchResultItem> {
        const contributorsByKey = new Map<string, Array<{ Item: SearchResultItem; Contribution: number; ScopeOrder: number }>>();
        entries.forEach(([scopeID, list], scopeIdx) => {
            const weight = weights[scopeIdx] ?? 1;
            list.forEach((raw, rankIdx) => {
                const item = ensureScopeAttribution(raw, scopeID);
                const key = `${item.EntityName}::${item.RecordID}`;
                const contribution = weight / (RRF_K + rankIdx + 1);
                const group = contributorsByKey.get(key) ?? [];
                group.push({ Item: item, Contribution: contribution, ScopeOrder: scopeIdx });
                contributorsByKey.set(key, group);
            });
        });

        const resultMap = new Map<string, SearchResultItem>();
        for (const [key, contributors] of contributorsByKey.entries()) {
            contributors.sort((a, b) =>
                b.Contribution - a.Contribution || b.Item.Score - a.Item.Score || a.ScopeOrder - b.ScopeOrder
            );
            let combined = contributors[0].Item;
            for (let i = 1; i < contributors.length; i++) {
                combined = mergeCrossScopePair(combined, contributors[i].Item);
            }
            resultMap.set(key, combined);
        }
        return resultMap;
    }

    /**
     * Deduplicate results by EntityName+RecordID.
     * When the same record appears from multiple sources (e.g., vector + entity),
     * prefer entity results (they have richer metadata like snippets and field data)
     * and merge the score breakdowns. The final score is the maximum across sources.
     */
    public Deduplicate(results: SearchResultItem[]): SearchResultItem[] {
        const seen = new Map<string, SearchResultItem>();
        for (const result of results) {
            const key = `${result.EntityName}::${result.RecordID}`;
            const existing = seen.get(key);
            if (!existing) {
                seen.set(key, result);
            } else {
                // Merge: keep the better result, combine score breakdowns
                const mergedBreakdown = { ...existing.ScoreBreakdown, ...result.ScoreBreakdown };
                const maxScore = Math.max(existing.Score, result.Score);

                // Prefer 'entity' source type (richer data) over 'vector'
                const preferred = existing.SourceType === 'entity' ? existing :
                                  result.SourceType === 'entity' ? result :
                                  result.Score > existing.Score ? result : existing;

                const mergedTags = Array.from(new Set([...(existing.Tags ?? []), ...(result.Tags ?? [])]));
                const matchedFields = UnionMatchedFields(existing.MatchedFields, result.MatchedFields);

                const other = preferred === existing ? result : existing;
                let snippet = preferred.Snippet;
                const isGeneric = (s: string | undefined) => !s || s === 'Matched record' || s.startsWith('Matched in ');
                if (isGeneric(snippet) && !isGeneric(other.Snippet)) {
                    snippet = other.Snippet;
                }

                // Preserve scope attribution from the higher-ranked/higher-scored occurrence as primary,
                // while combining all originating scopes across deduplicated matches.
                const scopePrimary = existing.Score >= result.Score ? existing : result;
                const scopeSecondary = scopePrimary === existing ? result : existing;

                seen.set(key, {
                    ...preferred,
                    Snippet: snippet,
                    Score: maxScore,
                    ScoreBreakdown: mergedBreakdown,
                    Tags: mergedTags,
                    MatchedFields: matchedFields,
                    ...MergeScopeAttributions(scopePrimary, scopeSecondary),
                });
            }
        }
        // Score is the RANKING score: RRF divided by its maximum (`normalizeByRRFMax`) or
        // a reranker's relevance. It is deliberately NOT raised to the max ScoreBreakdown value:
        // breakdowns are raw, per-provider scores on different scales (cosine ~0.8 vs the keyword
        // scorer's ~0.6), and sorting by them threw the fused order away, so an exact keyword
        // match ranked below every semantic near-miss. A stable sort keeps tied RRF positions in
        // fused order.
        return Array.from(seen.values()).sort((a, b) => b.Score - a.Score);
    }

    /**
     * Apply RRF across multiple result lists.
     * Maps results to ScoredCandidate[], runs ComputeRRF (optionally weighted), then maps back.
     */
    private applyRRF(
        lists: LabeledResultList[],
        maxResults: number,
        fusionWeights?: FusionWeightsByProvider
    ): SearchResultItem[] {
        // A result's identity is EntityName + RecordID: record IDs alone collide across entities
        // (integer keys, e.g. Accounts:1 vs Contacts:1). And each lane counts a record ONCE, at its
        // first (best) position: ComputeRRF adds every occurrence, so a duplicate within one lane
        // would score above the [0, 1] maximum. `Rank` is carried as an excess property for test
        // doubles that key off it; production ComputeRRF ranks by array position.
        const keyOf = (r: SearchResultItem) => `${r.EntityName}::${r.RecordID}`;
        const dedupedLists: SearchResultItem[][] = lists.map(list => {
            const seen = new Set<string>();
            return list.Results.filter(r => {
                const key = keyOf(r);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
        });
        const rankedLists: ScoredCandidate[][] = dedupedLists.map(list =>
            list.map((r, i) => ({
                ID: keyOf(r),
                Score: r.Score,
                Rank: i + 1
            } as ScoredCandidate))
        );

        const weights = lists.map(l => {
            if (l.Source === 'SemanticGraph') {
                return fusionWeights?.['SemanticGraph'] ?? fusionWeights?.['graph'] ?? 1;
            }
            if (l.Source === 'graph') {
                return fusionWeights?.['graph'] ?? fusionWeights?.['SemanticGraph'] ?? 1;
            }
            return fusionWeights?.[l.Source] ?? 1;
        });
        const fused = this.computeWeightedRRF(rankedLists, weights);

        // Build a lookup from the result key to the full item. When the same record appears in
        // several provider lists, merge their `ScoreBreakdown`s so the multi-provider evidence
        // isn't lost.
        const resultMap = new Map<string, SearchResultItem>();
        for (const list of dedupedLists) {
            for (const r of list) {
                const key = keyOf(r);
                const existing = resultMap.get(key);
                if (!existing) {
                    resultMap.set(key, r);
                } else {
                    resultMap.set(key, {
                        ...existing,
                        ScoreBreakdown: { ...existing.ScoreBreakdown, ...r.ScoreBreakdown },
                        MatchedFields: UnionMatchedFields(existing.MatchedFields, r.MatchedFields),
                        ...MergeScopeAttributions(existing, r),
                    });
                }
            }
        }

        // Map fused candidates back to full result items
        const ranked = fused.slice(0, maxResults).map(candidate => {
            const item = resultMap.get(candidate.ID);
            if (item) {
                return { ...item, Score: candidate.Score };
            }
            // Fallback (shouldn't happen in practice)
            return this.createFallbackItem(candidate);
        });
        return this.normalizeByRRFMax(ranked, weights);
    }

    /**
     * RRF with optional per-list weights. Delegates to the canonical `ComputeRRF()`
     * from `@memberjunction/core`, which accepts an optional `weights` argument
     * aligned by index with `rankedLists`.
     *
     * Kept as a thin wrapper so callers within SearchFusion can pass weights as a
     * required positional argument (clearer intent at the call sites) while the
     * canonical function keeps `weights` optional for backwards-compatible behavior.
     */
    private computeWeightedRRF(
        rankedLists: ScoredCandidate[][],
        weights: number[],
        k: number = RRF_K
    ): ScoredCandidate[] {
        return ComputeRRF(rankedLists, k, weights);
    }

    /**
     * Split a provider's list into one ranked list per `FusionLane`, keeping each lane's order.
     *
     * A provider can return results from sources whose scores aren't comparable (the vector
     * provider: one embedding model per lane). Fusing them as separate RRF lists merges them by
     * rank instead of by score. Each sub-list keeps the provider's `Source`, so it gets that
     * source's fusion weight. A list with no lane tags is returned unchanged. Providers should
     * tag all results or none; in a partly tagged list the untagged remainder forms its own lane
     * (key `''`), so it is still merged by rank, never by score.
     */
    private splitByFusionLane(list: LabeledResultList): LabeledResultList[] {
        if (!list.Results.some(r => r.FusionLane)) return [list];
        const lanes = new Map<string, SearchResultItem[]>();
        for (const r of list.Results) {
            const key = r.FusionLane ?? '';
            const lane = lanes.get(key);
            if (lane) lane.push(r); else lanes.set(key, [r]);
        }
        return Array.from(lanes.values()).map(results => ({ Source: list.Source, Results: results }));
    }

    /**
     * Divide each fused RRF score by the largest RRF score possible for these lists.
     *
     * A result ranked #1 by every list scores Σ weight / (k + 1); that is the maximum, so the
     * normalized Score is in [0, 1] and 1.0 means "every list that returned results ranked it
     * first". The mapping is a constant divisor, so order (and ties) are unchanged, it uses ranks
     * only (no provider's raw scale leaks in), and it means the same thing on every query. RRF is
     * not a calibrated relevance or confidence, so this is not either; thresholds belong on a
     * lane's own score before fusion (see `SearchEngine` MinScore).
     *
     * @param ranked - Results in fused order, `Score` holding the raw RRF value.
     * @param weights - The per-list weights passed to RRF; zero-weight lists can't contribute.
     */
    private normalizeByRRFMax(ranked: SearchResultItem[], weights: number[]): SearchResultItem[] {
        const maxPossible = weights.filter(w => w > 0).reduce((sum, w) => sum + w, 0) / (RRF_K + 1);
        if (maxPossible <= 0) return ranked;
        return ranked.map(r => ({ ...r, Score: r.Score / maxPossible }));
    }

    /**
     * Create a fallback SearchResultItem for a fused candidate that has
     * no matching full result item (defensive).
     */
    private createFallbackItem(candidate: ScoredCandidate): SearchResultItem {
        // If the ID is a compound key (EntityName::RecordID) used by CrossScopeFusion,
        // split it back out for readability.
        let entityName = 'Unknown';
        let recordID = candidate.ID;
        const sep = candidate.ID.indexOf('::');
        if (sep > 0) {
            entityName = candidate.ID.substring(0, sep);
            recordID = candidate.ID.substring(sep + 2);
        }
        return {
            ID: recordID,
            EntityName: entityName,
            RecordID: recordID,
            SourceType: 'fused',
            ResultType: 'entity-record',
            Title: 'Unknown',
            Snippet: '',
            Score: candidate.Score,
            ScoreBreakdown: {} as SearchScoreBreakdown,
            Tags: [],
            MatchedAt: new Date()
        };
    }
}

/**
 * The union of two results' matched field names, in first-seen order; undefined when neither has any,
 * so a result no text lane matched keeps no `MatchedFields`.
 */
export function UnionMatchedFields(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
    if (!a?.length && !b?.length) return undefined;
    return Array.from(new Set([...(a ?? []), ...(b ?? [])]));
}

function ensureScopeAttribution(item: SearchResultItem, scopeID: string): SearchResultItem {
    const existing = CollectScopeAttributions(item);
    if (existing.length > 0) {
        return item.OriginatingScopes && item.OriginatingScopeID ? item : applyScopeAttribution(item, existing);
    }
    return StampOriginatingScope(item, scopeID);
}

function mergeCrossScopePair(winner: SearchResultItem, loser: SearchResultItem): SearchResultItem {
    const mergedTags = Array.from(new Set([...(winner.Tags ?? []), ...(loser.Tags ?? [])]));
    return {
        ...winner,
        ScoreBreakdown: { ...loser.ScoreBreakdown, ...winner.ScoreBreakdown },
        Tags: mergedTags,
        MatchedFields: UnionMatchedFields(winner.MatchedFields, loser.MatchedFields),
        ...MergeScopeAttributions(winner, loser),
    };
}
