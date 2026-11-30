import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJGraphConceptEntity, MJGraphEntity } from '../generated/entity_subclasses';
import { FormatGraphNodeKey, type GraphNodeRef } from './BaseGraphEdgeProvider';
import { GraphEngine } from './GraphEngine';
import type { ConceptMatch, ConceptResolution } from '../engines/CanonGraphEngine';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const SEMANTIC_SEARCH_PROVIDER_STORE_KEY = '___MJ_CANON_SEMANTIC_CONCEPT_SEARCH_PROVIDER';

/** Default partial-credit multiplier for `Ambiguous` terms in D44 coverage scoring. */
export const DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT = 0.5;
/** Default top-K candidate count requested from {@link ISemanticConceptSearchProvider}. */
export const DEFAULT_SEMANTIC_CONCEPT_TOP_K = 15;
/** Default minimum cosine similarity floor passed to {@link ISemanticConceptSearchProvider}. */
export const DEFAULT_SEMANTIC_CONCEPT_MIN_SCORE = 0.35;

/** One semantic vector hit returned by {@link ISemanticConceptSearchProvider}. */
export interface SemanticConceptSearchHit {
    ConceptID: string;
    GraphID: string;
    Score: number;
}

/** Result of a semantic concept search call. When `Ok` is `false`, callers must fail closed without lexical fallback. */
export interface SemanticConceptSearchResult {
    Ok: boolean;
    Hits: SemanticConceptSearchHit[];
    UnavailableReason?: string;
}

/**
 * Pluggable server-side semantic concept search provider registered onto {@link CanonGraphEngine}.
 * Keeps `@memberjunction/core-entities` browser-safe with zero dependency on embedding or vector DB packages.
 */
export interface ISemanticConceptSearchProvider {
    SearchConcepts(params: {
        QueryText: string;
        GraphIDs: readonly string[];
        TopK: number;
        MinScore: number;
        ContextUser: UserInfo;
        Provider: IMetadataProvider;
    }): Promise<SemanticConceptSearchResult>;
}

/** Options for {@link CanonGraphEngine.ResolveConceptsSemantic}. */
export interface ResolveConceptsSemanticOptions {
    /** Optional single graph name or ID to search; combined with `GraphNames` when both are given. */
    GraphName?: string;
    /** Graphs to search; the active canon graphs when omitted. */
    GraphNames?: readonly string[];
    /** Readers besides the caller who must also be able to see each concept. */
    AudienceReaders?: readonly UserInfo[];
    /** When `true`, `Proposed` concepts match alongside `Approved` ones (`false` by default). */
    IncludeProposed?: boolean;
    /** Maximum vector hits requested from the semantic provider (default {@link DEFAULT_SEMANTIC_CONCEPT_TOP_K}). */
    TopK?: number;
    /** Minimum vector similarity score passed to the semantic provider (default {@link DEFAULT_SEMANTIC_CONCEPT_MIN_SCORE}). */
    MinScore?: number;
    /** Weight applied to `Ambiguous` resolutions in {@link ComputeConceptCoverageScore} (default {@link DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT}). */
    AmbiguousWeight?: number;
}

/** Register (or clear with `null`) the process-wide semantic concept search provider in the MJ Global Object Store. */
export function RegisterCanonSemanticSearchProvider(provider: ISemanticConceptSearchProvider | null): void {
    const store = GetGlobalObjectStore();
    store[SEMANTIC_SEARCH_PROVIDER_STORE_KEY] = provider;
}

/** Retrieve the registered semantic concept search provider, or `null` when none is registered. */
export function GetCanonSemanticSearchProvider(): ISemanticConceptSearchProvider | null {
    const store = GetGlobalObjectStore();
    const candidate = store[SEMANTIC_SEARCH_PROVIDER_STORE_KEY] as ISemanticConceptSearchProvider | null | undefined;
    return candidate ?? null;
}

/** Clamp a numeric score into `[0, 1]`, treating non-finite values as `0`. */
export function ClampCoverageScore(value: number): number {
    if (!Number.isFinite(value) || value <= 0) {
        return 0;
    }
    if (value >= 1) {
        return 1;
    }
    return value;
}

/**
 * Compute the D44 semantic coverage score in `[0, 1]` for a single {@link ConceptResolution}:
 * - `NoMatch` (including when all hits were hidden from caller/audience) → `0`.
 * - `Matched` → `clamp01(Matches[0].Score)`.
 * - `Ambiguous` → `clamp01(Matches[0].Score * ambiguousWeight)`.
 */
export function ComputeConceptCoverageScore(
    resolution: ConceptResolution,
    ambiguousWeight: number = DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT,
): number {
    if (resolution.Status === 'NoMatch' || resolution.Matches.length === 0) {
        return 0;
    }
    const topScore = ClampCoverageScore(resolution.Matches[0].Score);
    if (resolution.Status === 'Ambiguous') {
        const weight = ClampCoverageScore(ambiguousWeight);
        return ClampCoverageScore(topScore * weight);
    }
    return topScore;
}

/**
 * Compute the multi-term D44 coverage score in `[0, 1]` as the arithmetic mean of
 * {@link ComputeConceptCoverageScore} across all term resolutions. Returns `0` when empty.
 */
export function ComputeTermCoverageScore(
    resolutions: readonly ConceptResolution[],
    ambiguousWeight: number = DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT,
): number {
    if (resolutions.length === 0) {
        return 0;
    }
    let total = 0;
    for (const resolution of resolutions) {
        total += ComputeConceptCoverageScore(resolution, ambiguousWeight);
    }
    return ClampCoverageScore(total / resolutions.length);
}

/** Inputs for {@link ExecuteSemanticConceptResolution}. */
export interface SemanticConceptResolutionInput {
    Text: string;
    ContextUser: UserInfo;
    Provider: IMetadataProvider;
    ReadableGraphs: readonly MJGraphEntity[];
    SearchProvider: ISemanticConceptSearchProvider | null;
    Options?: ResolveConceptsSemanticOptions;
    ClassifyMatches: (matches: readonly ConceptMatch[]) => ConceptResolution;
}

/**
 * Execute semantic concept resolution via the registered {@link ISemanticConceptSearchProvider},
 * enforcing fail-closed behavior (zero lexical fallback) and post-search visibility filtering
 * BEFORE classification and D44 coverage-score computation (D44 / D52 zero-leak).
 */
export async function ExecuteSemanticConceptResolution(
    input: SemanticConceptResolutionInput,
): Promise<ConceptResolution> {
    const query = input.Text?.trim();
    if (!query || !input.ContextUser) {
        return { Status: 'NoMatch', Matches: [], Candidates: [], CoverageScore: 0 };
    }
    if (!input.SearchProvider) {
        return {
            Status: 'NoMatch',
            Matches: [],
            Candidates: [],
            CoverageScore: 0,
            UnavailableReason: 'Semantic concept search provider is not configured.',
        };
    }
    if (input.ReadableGraphs.length === 0) {
        return { Status: 'NoMatch', Matches: [], Candidates: [], CoverageScore: 0 };
    }

    const topK = input.Options?.TopK ?? DEFAULT_SEMANTIC_CONCEPT_TOP_K;
    const minScore = input.Options?.MinScore ?? DEFAULT_SEMANTIC_CONCEPT_MIN_SCORE;
    const includeProposed = input.Options?.IncludeProposed === true;
    const ambiguousWeight = input.Options?.AmbiguousWeight ?? DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT;

    let searchResult: SemanticConceptSearchResult;
    try {
        searchResult = await input.SearchProvider.SearchConcepts({
            QueryText: query,
            GraphIDs: input.ReadableGraphs.map((g) => g.ID),
            TopK: topK,
            MinScore: minScore,
            ContextUser: input.ContextUser,
            Provider: input.Provider,
        });
    } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
            Status: 'NoMatch',
            Matches: [],
            Candidates: [],
            CoverageScore: 0,
            UnavailableReason: reason || 'Semantic concept search failed.',
        };
    }

    if (!searchResult.Ok) {
        return {
            Status: 'NoMatch',
            Matches: [],
            Candidates: [],
            CoverageScore: 0,
            UnavailableReason: searchResult.UnavailableReason ?? 'Semantic concept search is unavailable.',
        };
    }

    const allowedGraphIds = new UUIDSet(input.ReadableGraphs.map((g) => g.ID));
    const dedupedHits = deduplicateScopedHits(searchResult.Hits, allowedGraphIds, minScore);
    if (dedupedHits.length === 0) {
        return { Status: 'NoMatch', Matches: [], Candidates: [], CoverageScore: 0 };
    }

    const conceptEntity = input.Provider.EntityByName(CONCEPT_ENTITY);
    if (!conceptEntity) {
        return { Status: 'NoMatch', Matches: [], Candidates: [], CoverageScore: 0 };
    }

    const refs: GraphNodeRef[] = dedupedHits.map((h) => ({ EntityName: CONCEPT_ENTITY, RecordID: h.ConceptID }));
    const visible = await GraphEngine.Instance.FilterNodesForUser(
        refs,
        input.ContextUser,
        input.Options?.AudienceReaders,
        {
            IncludeProposed: includeProposed,
            Provider: input.Provider,
        },
    );

    const activeGraphsById = IndexByUUID(input.ReadableGraphs);
    const cachedConceptsById = IndexByUUID<MJGraphConceptEntity>(GraphEngine.Instance.Concepts);
    const visibleMatches: ConceptMatch[] = [];
    for (const hit of dedupedHits) {
        const nodeKey = FormatGraphNodeKey(conceptEntity.ID, hit.ConceptID);
        const view = visible.get(nodeKey);
        if (!view) {
            continue;
        }
        const owningGraph = activeGraphsById.Get(hit.GraphID);
        const cached = cachedConceptsById.Get(hit.ConceptID);
        visibleMatches.push({
            Node: view,
            Score: ClampCoverageScore(hit.Score),
            Kind: 'Semantic',
            ...(cached ? { Status: cached.Status } : {}),
            ...(owningGraph ? { GraphName: owningGraph.Name, GraphID: owningGraph.ID } : { GraphID: hit.GraphID }),
        });
    }

    const classified = input.ClassifyMatches(visibleMatches);
    const coverageScore = ComputeConceptCoverageScore(classified, ambiguousWeight);
    return {
        ...classified,
        CoverageScore: coverageScore,
    };
}

function deduplicateScopedHits(
    hits: readonly SemanticConceptSearchHit[],
    allowedGraphIds: UUIDSet,
    minScore: number,
): SemanticConceptSearchHit[] {
    const byConceptId = new UUIDMap<SemanticConceptSearchHit>();
    for (const hit of hits) {
        if (!hit.ConceptID || !hit.GraphID || !allowedGraphIds.Has(hit.GraphID)) {
            continue;
        }
        if (!Number.isFinite(hit.Score) || hit.Score < minScore) {
            continue;
        }
        const existing = byConceptId.Get(hit.ConceptID);
        if (!existing || hit.Score > existing.Score) {
            byConceptId.Set(hit.ConceptID, hit);
        }
    }
    return Array.from(byConceptId.Values()).sort(
        (a, b) => b.Score - a.Score || (a.ConceptID < b.ConceptID ? -1 : a.ConceptID > b.ConceptID ? 1 : 0),
    );
}
