import { LogError, LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJGraphConceptEntity, MJGraphEntity } from '../generated/entity_subclasses';
import { ApplicationSettingEngine } from '../engines/ApplicationSettingEngine';
import { FormatGraphNodeKey, type GraphNodeRef } from './BaseGraphEdgeProvider';
import { IsConceptEffectiveAsOf, ResolveEffectiveAsOfDate } from './EffectiveDateFilter';
import { GraphEngine } from './GraphEngine';
import type { ConceptMatch, ConceptResolution } from '../engines/CanonGraphEngine';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const SEMANTIC_SEARCH_PROVIDER_STORE_KEY = '___MJ_CANON_SEMANTIC_CONCEPT_SEARCH_PROVIDER';

/** Dedicated `MJ: Application Settings` keys for question-time Canon semantic concept resolution (Finding 147). */
export const CANON_SEARCH_SETTING_KEYS = {
    TopK: 'canon.search.topK',
    MinScore: 'canon.search.minScore',
    AmbiguousWeight: 'canon.search.ambiguousWeight',
} as const;

/** Default partial-credit multiplier for `Ambiguous` terms in D44 coverage scoring (overridable via `canon.search.ambiguousWeight`). */
export const DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT = 0.5; // Half credit when a term matches multiple visible concepts equally
/** Default top-K candidate count requested from {@link ISemanticConceptSearchProvider} (overridable via `canon.search.topK`). */
export const DEFAULT_SEMANTIC_CONCEPT_TOP_K = 15; // Bounds vector retrieval fan-out before post-search visibility filtering
/** Default minimum cosine similarity floor passed to {@link ISemanticConceptSearchProvider} (overridable via `canon.search.minScore`). */
export const DEFAULT_SEMANTIC_CONCEPT_MIN_SCORE = 0.35; // Drops unrelated low-similarity tail hits while admitting paraphrases

/** Resolved question-time Canon semantic concept search settings (`canon.search.*`). */
export interface CanonSearchSettings {
    readonly TopK: number;
    readonly MinScore: number;
    readonly AmbiguousWeight: number;
}

/** Single source of truth for shipped `canon.search.*` defaults (Finding 147). */
export const DEFAULT_CANON_SEARCH_SETTINGS: CanonSearchSettings = {
    TopK: DEFAULT_SEMANTIC_CONCEPT_TOP_K,
    MinScore: DEFAULT_SEMANTIC_CONCEPT_MIN_SCORE,
    AmbiguousWeight: DEFAULT_COVERAGE_AMBIGUOUS_WEIGHT,
};

/** One semantic vector hit returned by {@link ISemanticConceptSearchProvider}. */
export interface SemanticConceptSearchHit {
    ConceptID: string;
    GraphID: string;
    Score: number;
}

/**
 * Server-internal telemetry descriptor emitted when a vector-matched concept is dropped by
 * visibility rules (`Hidden` or `Redacted`). Never surfaced in `ConceptResolution` or prompts
 * (Frozen Test #7).
 */
export interface SemanticWithheldConceptHit {
    readonly ConceptID: string;
    readonly GraphID: string;
    readonly Score: number;
    readonly Outcome: 'Hidden' | 'Redacted';
}

/** Result of a semantic concept search call. When `Ok` is `false`, callers must fail closed without lexical fallback. */
export interface SemanticConceptSearchResult {
    Ok: boolean;
    Hits: SemanticConceptSearchHit[];
    UnavailableReason?: string;
    /** Optional computed query embedding returned so progressive widening retries reuse it without re-embedding (Finding 346). */
    QueryVector?: readonly number[];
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
        /** Optional precomputed query embedding from an earlier attempt in the same widening loop (Finding 346). */
        QueryVector?: readonly number[];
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
    /** Point-in-time date for filtering concepts by `[EffectiveFrom, EffectiveTo]` (D16; default today). */
    AsOfDate?: Date | string;
    /**
     * Optional server-internal callback notified whenever a vector hit is withheld (`Hidden` or
     * `Redacted`) by visibility rules, enabling `CanonContextResolver` to record `'Withheld'`
     * telemetry rows without ever leaking hidden concepts into `ConceptResolution` (Frozen Test #7).
     */
    OnWithheldHit?: (hit: SemanticWithheldConceptHit) => void;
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

    const configured = await readSemanticSearchSettings(input.ContextUser, input.Provider);
    const topK = input.Options?.TopK ?? configured.TopK;
    const minScore = input.Options?.MinScore ?? configured.MinScore;
    const includeProposed = input.Options?.IncludeProposed === true;
    const ambiguousWeight = input.Options?.AmbiguousWeight ?? configured.AmbiguousWeight;
    // Finding 249: resolve "now" ONCE for the entire semantic resolution call.
    const effectiveAsOf = ResolveEffectiveAsOfDate(input.Options?.AsOfDate);

    // Findings 254 & 314: when readable graphs contain concepts outside the effective window at
    // effectiveAsOf, widen the vector fetch budget progressively so expired/future concepts cannot
    // crowd out topK in-effect concepts past 200, and log loudly if the safety ceiling is hit.
    const allowedGraphIds = new UUIDSet(input.ReadableGraphs.map((g) => g.ID));
    await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
        input.ReadableGraphs.map((g) => g.ID),
        input.ContextUser,
        input.Provider,
    );
    const providerConcepts =
        typeof GraphEngine.Instance.GetConceptsForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsForProvider(input.Provider)
            : GraphEngine.Instance.Concepts;
    let ineffectiveInScope = 0;
    for (const c of providerConcepts) {
        if (
            allowedGraphIds.Has(c.GraphID) &&
            (c.EffectiveFrom != null || c.EffectiveTo != null) &&
            !IsConceptEffectiveAsOf(c.EffectiveFrom, c.EffectiveTo, effectiveAsOf)
        ) {
            ineffectiveInScope++;
        }
    }
    const INITIAL_OVERFETCH_TOP_K = 200; // Initial vector over-fetch window before progressive widening
    const MAX_OVERFETCH_TOP_K = 2000; // Safety ceiling for progressive vector widening when hundreds of expired concepts share the index
    const desiredBudget = ineffectiveInScope > 0 ? topK + ineffectiveInScope : topK;
    const maxBudget = Math.min(Math.max(topK, desiredBudget), Math.max(topK, MAX_OVERFETCH_TOP_K));
    let currentTopK =
        ineffectiveInScope > 0 ? Math.min(Math.max(topK, INITIAL_OVERFETCH_TOP_K), maxBudget) : topK;

    const conceptEntity = input.Provider.EntityByName(CONCEPT_ENTITY);
    if (!conceptEntity) {
        return { Status: 'NoMatch', Matches: [], Candidates: [], CoverageScore: 0 };
    }

    const activeGraphsById = IndexByUUID(input.ReadableGraphs);
    const cachedConceptsById =
        typeof GraphEngine.Instance.GetConceptsByIDForProvider === 'function'
            ? GraphEngine.Instance.GetConceptsByIDForProvider(input.Provider)
            : GraphEngine.Instance.ConceptsByID;
    const reportedWithheld = new UUIDSet();
    let visibleMatches: ConceptMatch[] = [];
    let cachedQueryVector: readonly number[] | undefined;
    let ceilingReached = false;

    while (true) {
        let searchResult: SemanticConceptSearchResult;
        try {
            searchResult = await input.SearchProvider.SearchConcepts({
                QueryText: query,
                GraphIDs: input.ReadableGraphs.map((g) => g.ID),
                TopK: currentTopK,
                MinScore: minScore,
                ContextUser: input.ContextUser,
                Provider: input.Provider,
                ...(cachedQueryVector ? { QueryVector: cachedQueryVector } : {}),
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

        if (!cachedQueryVector && searchResult.QueryVector && searchResult.QueryVector.length > 0) {
            cachedQueryVector = searchResult.QueryVector;
        }

        const dedupedHits = deduplicateScopedHits(searchResult.Hits, allowedGraphIds, minScore);
        if (dedupedHits.length === 0) {
            visibleMatches = [];
            break;
        }

        const refs: GraphNodeRef[] = dedupedHits.map((h) => ({ EntityName: CONCEPT_ENTITY, RecordID: h.ConceptID }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(
            refs,
            input.ContextUser,
            input.Options?.AudienceReaders,
            {
                IncludeProposed: includeProposed,
                Provider: input.Provider,
                AsOfDate: effectiveAsOf,
            },
        );

        visibleMatches = [];
        for (const hit of dedupedHits) {
            const nodeKey = FormatGraphNodeKey(conceptEntity.ID, hit.ConceptID);
            const view = visible.get(nodeKey);
            // Finding 392: drop Redacted concepts matched by semantic meaning so searching hidden text cannot confirm them.
            if (!view || view.IsRedacted) {
                if (input.Options?.OnWithheldHit && !reportedWithheld.Has(hit.ConceptID)) {
                    reportedWithheld.Add(hit.ConceptID);
                    input.Options.OnWithheldHit({
                        ConceptID: hit.ConceptID,
                        GraphID: hit.GraphID,
                        Score: ClampCoverageScore(hit.Score),
                        Outcome: view?.IsRedacted ? 'Redacted' : 'Hidden',
                    });
                }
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
            if (visibleMatches.length >= topK) {
                break;
            }
        }

        const providerExhausted = searchResult.Hits.length < currentTopK;
        if (visibleMatches.length >= topK || providerExhausted) {
            break;
        }
        if (currentTopK >= maxBudget) {
            if (desiredBudget > maxBudget && visibleMatches.length < topK) {
                ceilingReached = true;
                LogStatus(
                    `CanonSemanticSearch: vector candidate fetch reached the ${maxBudget}-hit ceiling ` +
                        `with ${visibleMatches.length}/${topK} visible in-effect concepts ` +
                        `(${ineffectiveInScope} ineffective concepts in scope); results may be truncated.`,
                );
            }
            break;
        }
        currentTopK = Math.min(maxBudget, currentTopK * 2);
    }

    if (visibleMatches.length === 0) {
        return {
            Status: 'NoMatch',
            Matches: [],
            Candidates: [],
            CoverageScore: 0,
            ...(ceilingReached ? { CeilingReached: true } : {}),
        };
    }

    const classified = input.ClassifyMatches(visibleMatches);
    const coverageScore = ComputeConceptCoverageScore(classified, ambiguousWeight);
    return {
        ...classified,
        CoverageScore: coverageScore,
        ...(ceilingReached ? { CeilingReached: true } : {}),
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

async function readSemanticSearchSettings(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonSearchSettings> {
    const defaults = DEFAULT_CANON_SEARCH_SETTINGS;
    const apps = provider.Applications ?? [];
    const khAppId = apps.find((a) => a.Name?.trim().toLowerCase() === KNOWLEDGE_HUB_APP_NAME.toLowerCase())?.ID;
    if (!khAppId) {
        return defaults;
    }
    try {
        await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
    } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
        LogError(`CanonSemanticSearch: failed to load Knowledge Hub application settings: ${detail}`);
        throw error instanceof Error ? error : new Error(detail);
    }
    const readNumber = (key: string, fallback: number, min: number, max?: number): number => {
        const raw = ApplicationSettingEngine.Instance.GetSetting(key, khAppId);
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            return fallback;
        }
        const parsed = Number(raw.trim());
        if (!Number.isFinite(parsed) || parsed < min || (max !== undefined && parsed > max)) {
            return fallback;
        }
        return parsed;
    };
    return {
        TopK: Math.floor(readNumber(CANON_SEARCH_SETTING_KEYS.TopK, defaults.TopK, 1)),
        MinScore: readNumber(CANON_SEARCH_SETTING_KEYS.MinScore, defaults.MinScore, 0, 1),
        AmbiguousWeight: readNumber(CANON_SEARCH_SETTING_KEYS.AmbiguousWeight, defaults.AmbiguousWeight, 0, 1),
    };
}
