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
import { EXACT_LEXICAL_MATCH_THRESHOLD, IsExactLexicalMatch } from './UserEntityAffinity';

/** The RRF smoothing constant: a result at rank r in a list contributes weight / (RRF_K + r). */
export const RRF_K = 25; // Tuned from 60 to 25 for meaningful score spread across top search results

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
    /** Ceiling for non-exact items when an exact lexical match (>= 0.95) is present in the fused set. */
    private static readonly NON_EXACT_CEILING_WHEN_EXACT_PRESENT = 0.84; // Ensures even +10% affinity boost (0.84 * 1.10 = 0.924) never beats an exact match

    /** Tie-break bonus when an exact lexical match is also corroborated by another search lane. */
    private static readonly EXACT_MULTI_LANE_CORROBORATION_BONUS = 0.02; // Keeps multi-lane corroborated exact hits slightly ahead of single-lane exact hits up to 1.00

    /**
     * Fuse multiple ranked result lists using RRF, deduplicate, and return
     * the top results up to maxResults.
     *
     * `Score` on every returned item is normalized into `[0, 1]` using the highest observed
     * RRF score across the fused set (so disjoint single-lane winners are not artificially
     * capped at 50%), with exact lexical matches (`>= 0.95`) promoted to `#1` at `0.95–1.00`.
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
        // its maximum 1/(k+1), i.e. (k+1)/(k+r). Exact lexical matches still take precedence.
        if (nonEmpty.length === 1) {
            const singleScored = nonEmpty[0].Results.map((r, i) => ({
                ...r,
                Score: (RRF_K + 1) / (RRF_K + i + 1),
            }));
            return this.promoteExactLexicalMatches(singleScored).slice(0, maxResults);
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

        const ranked = fused.map(candidate => {
            const item = resultMap.get(candidate.ID);
            if (item) return { ...item, Score: candidate.Score };
            return this.createFallbackItem(candidate);
        });
        const normalized = this.normalizeByRRFMax(ranked, weights);
        return this.promoteExactLexicalMatches(normalized).slice(0, maxResults);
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
            if (weight <= 0) return;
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

        // Build a lookup from the result key to the full item. Skip zero-weight lists so a
        // caller-disabled lane (FusionWeightsOverride = 0) never leaks ScoreBreakdown evidence
        // or triggers exact-match promotion on items surfaced by active lanes.
        const resultMap = new Map<string, SearchResultItem>();
        dedupedLists.forEach((list, listIdx) => {
            if ((weights[listIdx] ?? 1) <= 0) return;
            for (const r of list) {
                const key = keyOf(r);
                const existing = resultMap.get(key);
                if (!existing) {
                    resultMap.set(key, r);
                } else {
                    resultMap.set(key, {
                        ...existing,
                        ScoreBreakdown: { ...existing.ScoreBreakdown, ...r.ScoreBreakdown },
                        ...MergeScopeAttributions(existing, r),
                    });
                }
            }
        });

        // Map fused candidates back to full result items, normalize, and promote exact lexical
        // matches BEFORE truncating to maxResults so an exact match is never cut off by noisy lanes.
        const ranked = fused.map(candidate => {
            const item = resultMap.get(candidate.ID);
            if (item) {
                return { ...item, Score: candidate.Score };
            }
            // Fallback (shouldn't happen in practice)
            return this.createFallbackItem(candidate);
        });
        const normalized = this.normalizeByRRFMax(ranked, weights);
        return this.promoteExactLexicalMatches(normalized).slice(0, maxResults);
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
     * Normalize fused RRF scores into `[0, 1]` using the highest RRF score actually achieved
     * across the fused results (floored by the single strongest lane's rank-1 score).
     *
     * Dividing by the theoretical all-lanes sum (`Σ weight / (k + 1)`) previously hard-capped
     * single-lane winners at `1 / N_lanes` (e.g. `50%` for 2 lanes) whenever lanes covered
     * disjoint entity sets (e.g. unvectorized `People` in Database lane vs vectorized `AI Models`
     * in Semantic lane). Normalizing by the observed maximum preserves:
     *  - exact RRF ordering, ties, and weighted ratios (constant positive divisor)
     *  - `[0, 1]` bounds on every item
     *  - multi-lane corroboration superiority (`both` = 1.0, single-lane #1 = 0.5 when overlap exists)
     *  - unpenalized `[0, 1]` range when lanes are disjoint (single-lane #1 = 1.0, never squashed to 50%)
     *
     * @param ranked - Results in fused order, `Score` holding the raw RRF value.
     * @param weights - The per-list weights passed to RRF; zero-weight lists can't contribute.
     */
    private normalizeByRRFMax(ranked: SearchResultItem[], weights: number[]): SearchResultItem[] {
        if (ranked.length === 0) return ranked;
        const positiveWeights = weights.filter(w => w > 0);
        if (positiveWeights.length === 0) return ranked;

        let maxObserved = 0;
        for (const item of ranked) {
            if (item.Score > maxObserved) {
                maxObserved = item.Score;
            }
        }
        const maxSingleLane = Math.max(...positiveWeights) / (RRF_K + 1);
        const normalizer = Math.max(maxObserved, maxSingleLane);
        if (normalizer <= 0) return ranked;
        return ranked.map(r => ({ ...r, Score: Math.min(1, r.Score / normalizer) }));
    }

    /**
     * Promote exact entity lexical matches (`ScoreBreakdown.Entity >= 0.95`) so they always rank
     * `#1` with `0.95–1.00` relevance and are never squashed to 50% or outranked by partial
     * multi-lane or semantic hits.
     *
     * When no exact lexical match is present, returns `ranked` unchanged.
     */
    private promoteExactLexicalMatches(ranked: SearchResultItem[]): SearchResultItem[] {
        if (ranked.length === 0 || !ranked.some(r => IsExactLexicalMatch(r))) {
            return ranked;
        }

        const promoted = ranked.map((item, index) => {
            if (IsExactLexicalMatch(item)) {
                const lexicalScore = item.ScoreBreakdown?.Entity ?? 0;
                const corroborated = this.countEvidenceLanes(item.ScoreBreakdown) > 1;
                const bonus = corroborated ? SearchFusion.EXACT_MULTI_LANE_CORROBORATION_BONUS : 0;
                const exactScore = Math.min(1, Math.max(EXACT_LEXICAL_MATCH_THRESHOLD, lexicalScore) + bonus);
                return { item: { ...item, Score: exactScore }, index };
            }
            const scaledScore = Math.min(
                SearchFusion.NON_EXACT_CEILING_WHEN_EXACT_PRESENT,
                item.Score * SearchFusion.NON_EXACT_CEILING_WHEN_EXACT_PRESENT
            );
            return { item: { ...item, Score: scaledScore }, index };
        });

        promoted.sort((a, b) => (b.item.Score - a.item.Score) || (a.index - b.index));
        return promoted.map(entry => entry.item);
    }

    /** Count how many distinct search lanes recorded positive evidence in a score breakdown. */
    private countEvidenceLanes(breakdown: SearchScoreBreakdown | undefined): number {
        if (!breakdown) return 0;
        let count = 0;
        if (typeof breakdown.Vector === 'number' && breakdown.Vector > 0) count++;
        if (typeof breakdown.FullText === 'number' && breakdown.FullText > 0) count++;
        if (typeof breakdown.Entity === 'number' && breakdown.Entity > 0) count++;
        if (typeof breakdown.Storage === 'number' && breakdown.Storage > 0) count++;
        if (typeof breakdown.Tag === 'number' && breakdown.Tag > 0) count++;
        if (typeof breakdown.Graph === 'number' && breakdown.Graph > 0) count++;
        return count;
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
        ...MergeScopeAttributions(winner, loser),
    };
}
