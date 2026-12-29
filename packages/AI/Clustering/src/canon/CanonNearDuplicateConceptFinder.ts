/**
 * @fileoverview Canon Near-Duplicate Concept Finder backed by {@link ClusteringEngine}
 * (Wave 7 Slice 7.1 / Decisions D67 & A53).
 *
 * Groups caller-visible concepts in a graph into candidate near-duplicate clusters for human review
 * on the Canon scorecard. Strictly READ-ONLY: NEVER merges, deletes, deprecates, or mutates any
 * `MJ: Graph Concepts` row (`MergedCount` is always `0`).
 *
 * Supports both pre-computed semantic embedding vectors (when supplied by the caller or loaded from
 * Canon's embedding index) and deterministic lexical hashed-token + character-trigram TF vectors
 * (transparently surfaced via `VectorSourceMode` & `Parameters` just like A53).
 *
 * @module @memberjunction/clustering-engine
 */

import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import {
    type MJGraphConceptEntity,
    ReadKnowledgeHubSettingsWithSystemAuthority,
} from '@memberjunction/core-entities';
import { DecodeVectorBinary, ParseVectorJSON } from '@memberjunction/ai-vectors-memory';
import { EscapeSQLString, IsValidUUID, UUIDMap } from '@memberjunction/global';
import { ClusteringEngine } from '../ClusteringEngine';
import { InMemoryVectorSource } from '../adapters/InMemoryVectorSource';
import { type ClusterConfig, type ClusterInputVector, DefaultClusterConfig } from '../types';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const ENTITY_DOCUMENTS_ENTITY = 'MJ: Entity Documents';
const ENTITY_RECORD_DOCUMENTS_ENTITY = 'MJ: Entity Record Documents';
const CANON_CONCEPTS_ENTITY_DOCUMENT_NAME = 'Canon Graph Concepts';
const CANON_EMBEDDING_VECTOR_INDEX_SETTING_KEY = 'canon.embedding.vectorIndexId';
const CONCEPT_VECTOR_BATCH_SIZE = 100; // Bounds SQL IN clause size (<= 400 keys) across SQL Server and PostgreSQL when loading concept embeddings
const LEXICAL_VECTOR_DIMENSIONS = 512; // Non-negative hashed-feature dimension preventing unrelated bucket collisions
// SimpleVectorService 'cosine' metric normalizes raw cosine c to (c + 1) / 2 and DBSCAN uses
// 1 - epsilon as the score floor, so raw cosine >= 1 - 2*epsilon. 0.175 => raw cosine >= 0.65.
const DEFAULT_EPSILON = 0.175; // Normalized cosine distance threshold corresponding to raw cosine similarity >= 0.65
const DEFAULT_MIN_POINTS = 2; // Minimum group size: at least 2 concepts form a near-duplicate candidate group
const MAX_EPSILON_EXCLUSIVE = 0.9999; // Open upper bound inside (0, 1) because DBSCANClusterAsync throws when epsilon >= 1

/** Knowledge Hub `MJ: Application Settings` keys governing D67 near-duplicate clustering limits. */
export const CANON_NEAR_DUPLICATE_SETTING_KEYS = {
    MaxDirectDbscanConcepts: 'canon.nearDuplicate.maxDirectDbscanConcepts',
    MaxSharedTokenFrequencyRatio: 'canon.nearDuplicate.maxSharedTokenFrequencyRatio',
} as const;

/** Default eligible-concept threshold before token pre-blocking activates (overridable via `canon.nearDuplicate.maxDirectDbscanConcepts`). */
export const DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS = 1000; // Above this count, token-block into shared-token candidates before DBSCAN to avoid O(n^2) scans on 250k D38 graphs
/** Default maximum eligible-concept fraction for a pre-blocking token before it is skipped as ubiquitous (overridable via `canon.nearDuplicate.maxSharedTokenFrequencyRatio`). */
export const DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO = 0.05; // Skip ubiquitous stop-like domain tokens appearing in >5% of concepts during pre-blocking
const MIN_DIRECT_DBSCAN_CONCEPTS = 2; // Lower bound for canon.nearDuplicate.maxDirectDbscanConcepts (DBSCAN requires >= 2 concepts)
const MAX_SHARED_TOKEN_FREQUENCY_RATIO = 1; // Upper bound (100% of eligible concepts) for canon.nearDuplicate.maxSharedTokenFrequencyRatio
/** Fixed 50-concept floor on the shared-token skip bucket so lowering the pre-blocking threshold on mid-sized graphs never drops small candidate buckets. */
export const MIN_SHARED_TOKEN_SKIP_CONCEPTS = 50; // Preserves shared-token buckets with <= 50 concepts (Finding 1260)

const warnedInvalidNearDuplicateSettings = new Set<string>();

/** Resolved Knowledge Hub settings governing near-duplicate pre-blocking and ubiquitous-token skipping. */
export interface CanonNearDuplicateSettings {
    readonly MaxDirectDbscanConcepts: number;
    readonly MaxSharedTokenFrequencyRatio: number;
}

/**
 * Reads `canon.nearDuplicate.maxDirectDbscanConcepts` and
 * `canon.nearDuplicate.maxSharedTokenFrequencyRatio` from Knowledge Hub under server system-user
 * authority, logging invalid/out-of-range fallbacks to defaults.
 */
export async function ReadCanonNearDuplicateSettings(
    fallbackUser: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<CanonNearDuplicateSettings> {
    if (!provider) {
        return {
            MaxDirectDbscanConcepts: DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS,
            MaxSharedTokenFrequencyRatio: DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO,
        };
    }
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [
            CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts,
            CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio,
        ],
        fallbackUser,
        provider,
        'ReadCanonNearDuplicateSettings',
    );
    let maxDirectDbscanConcepts = DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS;
    const rawMaxDirect = map.get(CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts);
    if (typeof rawMaxDirect === 'string' && rawMaxDirect.trim().length > 0) {
        const trimmedMaxDirect = rawMaxDirect.trim();
        const parsed = Number(trimmedMaxDirect);
        if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= MIN_DIRECT_DBSCAN_CONCEPTS) {
            maxDirectDbscanConcepts = parsed;
        } else {
            // Deduplicate invalid-setting error logs per (key, rawValue) pair so repeated runs do not spam logs (Finding 1267).
            const warnKey = `${CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts}\0${trimmedMaxDirect}`;
            if (!warnedInvalidNearDuplicateSettings.has(warnKey)) {
                warnedInvalidNearDuplicateSettings.add(warnKey);
                LogError(
                    `ReadCanonNearDuplicateSettings: ignoring invalid '${CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts}' value '${trimmedMaxDirect}' (expected integer >= ${MIN_DIRECT_DBSCAN_CONCEPTS}); using default ${DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS}.`,
                );
            }
        }
    }

    let maxSharedTokenFrequencyRatio = DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO;
    const rawRatio = map.get(CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio);
    if (typeof rawRatio === 'string' && rawRatio.trim().length > 0) {
        const trimmedRatio = rawRatio.trim();
        const parsed = Number(trimmedRatio);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_SHARED_TOKEN_FREQUENCY_RATIO) {
            maxSharedTokenFrequencyRatio = parsed;
        } else {
            const warnKey = `${CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio}\0${trimmedRatio}`;
            if (!warnedInvalidNearDuplicateSettings.has(warnKey)) {
                warnedInvalidNearDuplicateSettings.add(warnKey);
                LogError(
                    `ReadCanonNearDuplicateSettings: ignoring invalid '${CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio}' value '${trimmedRatio}' (expected number in (0, 1]); using default ${DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO}.`,
                );
            }
        }
    }

    return {
        MaxDirectDbscanConcepts: maxDirectDbscanConcepts,
        MaxSharedTokenFrequencyRatio: maxSharedTokenFrequencyRatio,
    };
}

/** Input concept record evaluated by {@link FindNearDuplicateConcepts}. */
export interface NearDuplicateConceptInput {
    readonly ConceptID: string;
    readonly Name: string;
    readonly ConceptType?: string | null;
    readonly Status: MJGraphConceptEntity['Status'];
    readonly Synonyms?: readonly string[];
    readonly Description?: string | null;
    /** Optional pre-computed embedding vector (preferred when available). */
    readonly Vector?: readonly number[] | null;
}

/** Options controlling D67 near-duplicate concept clustering. */
export interface FindNearDuplicateConceptsOptions {
    /** Normalized cosine distance threshold for DBSCAN in `(0, 1)` (default `0.175` => raw cosine similarity >= `0.65`). */
    readonly Epsilon?: number;
    /** Minimum concepts required to form a candidate group (default `2`, minimum `2`). */
    readonly MinPoints?: number;
    /** Include `Proposed` concepts alongside `Approved`/`Provisional` (default `true`; excludes `Deprecated`/`Rejected`). */
    readonly IncludeProposed?: boolean;
    /** Optional tighter override for `canon.nearDuplicate.maxDirectDbscanConcepts` (may lower below the setting, never raise above it). */
    readonly MaxDirectDbscanConcepts?: number;
    /** Optional tighter override for `canon.nearDuplicate.maxSharedTokenFrequencyRatio` in `(0, 1]` (may lower below the setting, never raise above it). */
    readonly MaxSharedTokenFrequencyRatio?: number;
    /** Optional user context used with `Provider` when reading Knowledge Hub near-duplicate settings. */
    readonly ContextUser?: UserInfo;
    /** Optional metadata provider used to read Knowledge Hub near-duplicate settings when overrides are omitted. */
    readonly Provider?: IMetadataProvider;
}

/** One candidate group of near-duplicate concepts flagged for human review (never auto-merged). */
export interface NearDuplicateConceptGroup {
    readonly GroupIndex: number;
    readonly ConceptIDs: readonly string[];
    readonly Concepts: ReadonlyArray<{
        readonly ConceptID: string;
        readonly Name: string;
        readonly ConceptType: string | null;
        readonly Status: MJGraphConceptEntity['Status'];
        readonly Synonyms: readonly string[];
    }>;
    readonly MeanPairwiseSimilarity: number;
    readonly SuggestedReviewNote: string;
}

/** Complete read-only report of near-duplicate concept candidates for a graph (Slice 7.1 / D67). */
export interface NearDuplicateConceptReport {
    readonly GraphID: string;
    readonly VectorSourceMode: 'embedding' | 'lexical-hashed-ngrams';
    readonly Parameters: {
        readonly Algorithm: 'dbscan';
        readonly DistanceMetric: 'cosine';
        readonly Epsilon: number;
        readonly MinPoints: number;
        readonly LexicalFeatureDimensions: number | null;
        readonly MaxDirectDbscanConcepts: number;
        readonly MaxSharedTokenFrequencyRatio: number;
    };
    readonly EvaluatedConceptCount: number;
    readonly PreBlockedToSharedTokens: boolean;
    readonly PreBlockedCandidateCount: number;
    readonly SkippedHighFrequencyTokenCount: number;
    readonly SkippedHighFrequencyTokens: readonly string[];
    readonly CapsHit: readonly string[];
    readonly Groups: readonly NearDuplicateConceptGroup[];
    /** Always `0`: near-duplicate detection is strictly advisory and never merges concepts automatically (D67). */
    readonly MergedCount: 0;
}

function fnv1aHash(token: string): number {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function normalizeTextTokens(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2);
}

/**
 * Builds a normalized 512-dimensional lexical hashed feature vector combining word tokens (weight 2.5),
 * synonym tokens (weight 1.5), and character trigrams (weight 1.0) so spelling variants, pluralizations,
 * and shared terminology cluster cleanly under cosine distance.
 */
export function BuildConceptLexicalVector(concept: NearDuplicateConceptInput): number[] {
    const vec = new Array<number>(LEXICAL_VECTOR_DIMENSIONS).fill(0);
    const addFeature = (feature: string, weight: number): void => {
        const h = fnv1aHash(feature);
        const bucket = h % LEXICAL_VECTOR_DIMENSIONS;
        vec[bucket] += weight;
    };

    const nameTokens = normalizeTextTokens(concept.Name);
    for (const token of nameTokens) {
        addFeature(`w:${token}`, 2.5);
        // Simple singularization stem so singular/plural variants align strongly
        if (token.length > 3 && token.endsWith('s')) {
            addFeature(`w:${token.slice(0, -1)}`, 1.5);
        }
        const padded = `^${token}$`;
        for (let i = 0; i <= padded.length - 3; i++) {
            addFeature(`g:${padded.slice(i, i + 3)}`, 1.0);
        }
    }

    for (const syn of concept.Synonyms ?? []) {
        for (const token of normalizeTextTokens(syn)) {
            addFeature(`w:${token}`, 1.5);
        }
    }

    if (concept.ConceptType) {
        addFeature(`t:${concept.ConceptType.trim().toLowerCase()}`, 0.75);
    }

    let normSq = 0;
    for (const v of vec) {
        normSq += v * v;
    }
    const norm = Math.sqrt(normSq);
    if (norm > 0) {
        for (let i = 0; i < vec.length; i++) {
            vec[i] = vec[i] / norm;
        }
    }
    return vec;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
    const len = Math.min(a.length, b.length);
    if (len === 0) return 0;
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < len; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    return denom > 0 ? Math.max(-1, Math.min(1, dot / denom)) : 0;
}

function computeMeanPairwiseSimilarity(vectors: readonly (readonly number[])[]): number {
    if (vectors.length < 2) return 1;
    let sum = 0;
    let pairs = 0;
    for (let i = 0; i < vectors.length; i++) {
        for (let j = i + 1; j < vectors.length; j++) {
            sum += cosineSimilarity(vectors[i], vectors[j]);
            pairs += 1;
        }
    }
    return pairs > 0 ? Math.round((sum / pairs) * 10_000) / 10_000 : 0;
}

/**
 * Groups near-duplicate concepts using {@link ClusteringEngine} (DBSCAN + cosine distance).
 * Strictly read-only: merges ZERO concepts and returns candidate groups for human review (D67).
 */
export async function FindNearDuplicateConcepts(
    graphId: string,
    concepts: readonly NearDuplicateConceptInput[],
    options: FindNearDuplicateConceptsOptions = {},
): Promise<NearDuplicateConceptReport> {
    const includeProposed = options.IncludeProposed !== false;
    const epsilon =
        typeof options.Epsilon === 'number' && Number.isFinite(options.Epsilon) && options.Epsilon > 0
            ? Math.min(MAX_EPSILON_EXCLUSIVE, options.Epsilon)
            : DEFAULT_EPSILON;
    const minPoints =
        typeof options.MinPoints === 'number' && Number.isFinite(options.MinPoints) && options.MinPoints >= 2
            ? Math.floor(options.MinPoints)
            : DEFAULT_MIN_POINTS;

    const eligible = concepts.filter((c) => {
        if (c.Status === 'Deprecated' || c.Status === 'Rejected') {
            return false;
        }
        if (!includeProposed && c.Status === 'Proposed') {
            return false;
        }
        return c.Name.trim().length > 0;
    });

    const allHaveConsistentEmbeddings =
        eligible.length >= 2 &&
        eligible.every((c) => Array.isArray(c.Vector) && c.Vector.length > 0 && c.Vector.every((v) => typeof v === 'number' && Number.isFinite(v))) &&
        eligible.every((c) => c.Vector!.length === eligible[0].Vector!.length);

    const vectorSourceMode: 'embedding' | 'lexical-hashed-ngrams' = allHaveConsistentEmbeddings
        ? 'embedding'
        : 'lexical-hashed-ngrams';

    const hasExplicitMaxDirect =
        typeof options.MaxDirectDbscanConcepts === 'number' &&
        Number.isFinite(options.MaxDirectDbscanConcepts) &&
        options.MaxDirectDbscanConcepts >= MIN_DIRECT_DBSCAN_CONCEPTS;
    const hasExplicitRatio =
        typeof options.MaxSharedTokenFrequencyRatio === 'number' &&
        Number.isFinite(options.MaxSharedTokenFrequencyRatio) &&
        options.MaxSharedTokenFrequencyRatio > 0 &&
        options.MaxSharedTokenFrequencyRatio <= MAX_SHARED_TOKEN_FREQUENCY_RATIO;

    const configuredSettings = options.Provider
        ? await ReadCanonNearDuplicateSettings(options.ContextUser, options.Provider)
        : {
              MaxDirectDbscanConcepts: DEFAULT_MAX_DIRECT_DBSCAN_CONCEPTS,
              MaxSharedTokenFrequencyRatio: DEFAULT_MAX_SHARED_TOKEN_FREQUENCY_RATIO,
          };

    // Caller overrides may tighten a limit below the host setting/default, never raise it (Finding 1263).
    const maxDirectDbscanConcepts = hasExplicitMaxDirect
        ? Math.min(Math.floor(options.MaxDirectDbscanConcepts!), configuredSettings.MaxDirectDbscanConcepts)
        : configuredSettings.MaxDirectDbscanConcepts;
    const maxSharedTokenFrequencyRatio = hasExplicitRatio
        ? Math.min(options.MaxSharedTokenFrequencyRatio!, configuredSettings.MaxSharedTokenFrequencyRatio)
        : configuredSettings.MaxSharedTokenFrequencyRatio;

    const baseParameters = {
        Algorithm: 'dbscan' as const,
        DistanceMetric: 'cosine' as const,
        Epsilon: epsilon,
        MinPoints: minPoints,
        LexicalFeatureDimensions: vectorSourceMode === 'lexical-hashed-ngrams' ? LEXICAL_VECTOR_DIMENSIONS : null,
        MaxDirectDbscanConcepts: maxDirectDbscanConcepts,
        MaxSharedTokenFrequencyRatio: maxSharedTokenFrequencyRatio,
    };

    if (eligible.length < minPoints) {
        return {
            GraphID: graphId,
            VectorSourceMode: vectorSourceMode,
            Parameters: baseParameters,
            EvaluatedConceptCount: eligible.length,
            PreBlockedToSharedTokens: false,
            PreBlockedCandidateCount: eligible.length,
            SkippedHighFrequencyTokenCount: 0,
            SkippedHighFrequencyTokens: [],
            CapsHit: [],
            Groups: [],
            MergedCount: 0,
        };
    }

    // ADV-4: For large D38 graphs (> maxDirectDbscanConcepts), pre-block to concepts that share
    // at least one non-trivial name/synonym token with another concept so DBSCAN does not scan O(n^2)
    // across 250k unrelated concepts.
    let clusteringCandidates = eligible;
    let preBlockedToSharedTokens = false;
    const skippedHighFrequencyTokens: string[] = [];
    const capsHit: string[] = [];
    if (eligible.length > maxDirectDbscanConcepts) {
        preBlockedToSharedTokens = true;
        capsHit.push('maxDirectDbscanConcepts');
        const tokenCounts = new Map<string, number>();
        const tokensPerConcept: string[][] = eligible.map((c) => {
            const set = new Set<string>(normalizeTextTokens(c.Name));
            for (const syn of c.Synonyms ?? []) {
                for (const tok of normalizeTextTokens(syn)) {
                    set.add(tok);
                }
            }
            const list = Array.from(set);
            for (const tok of list) {
                tokenCounts.set(tok, (tokenCounts.get(tok) ?? 0) + 1);
            }
            return list;
        });
        // Preserve the 50-concept floor (alongside minPoints) so lowering maxDirectDbscanConcepts/ratio never drops small buckets (Finding 1260).
        const maxBucketSize = Math.max(
            minPoints,
            MIN_SHARED_TOKEN_SKIP_CONCEPTS,
            Math.floor(eligible.length * maxSharedTokenFrequencyRatio),
        );
        for (const [tok, count] of tokenCounts.entries()) {
            if (count > maxBucketSize) {
                skippedHighFrequencyTokens.push(tok);
            }
        }
        skippedHighFrequencyTokens.sort();
        if (skippedHighFrequencyTokens.length > 0) {
            capsHit.push('maxSharedTokenFrequencyRatio');
        }
        clusteringCandidates = eligible.filter((_c, idx) =>
            tokensPerConcept[idx].some((tok) => {
                const count = tokenCounts.get(tok) ?? 0;
                return count >= minPoints && count <= maxBucketSize;
            }),
        );
        if (clusteringCandidates.length < minPoints) {
            return {
                GraphID: graphId,
                VectorSourceMode: vectorSourceMode,
                Parameters: baseParameters,
                EvaluatedConceptCount: clusteringCandidates.length,
                PreBlockedToSharedTokens: preBlockedToSharedTokens,
                PreBlockedCandidateCount: clusteringCandidates.length,
                SkippedHighFrequencyTokenCount: skippedHighFrequencyTokens.length,
                SkippedHighFrequencyTokens: skippedHighFrequencyTokens,
                CapsHit: capsHit,
                Groups: [],
                MergedCount: 0,
            };
        }
    }

    const conceptById = new Map(clusteringCandidates.map((c) => [c.ConceptID, c]));
    const vectorById = new Map<string, number[]>();
    const inputVectors: ClusterInputVector[] = clusteringCandidates.map((c) => {
        const vector = allHaveConsistentEmbeddings
            ? Array.from(c.Vector!)
            : BuildConceptLexicalVector(c);
        vectorById.set(c.ConceptID, vector);
        return {
            Key: c.ConceptID,
            Vector: vector,
            Label: c.Name,
            Metadata: {
                ConceptType: c.ConceptType ?? '',
                Status: c.Status,
            },
        };
    });

    const config: ClusterConfig = {
        ...DefaultClusterConfig(),
        Algorithm: 'dbscan',
        DistanceMetric: 'cosine',
        Epsilon: epsilon,
        MinPoints: minPoints,
        SkipProjection: true,
        NameClusters: false,
    };

    const engine = new ClusteringEngine();
    const result = await engine.RunPipeline(config, new InMemoryVectorSource(inputVectors));

    const groups: NearDuplicateConceptGroup[] = [];
    for (const cluster of result.Clusters) {
        // Ignore DBSCAN noise cluster (Index < 0) and singleton clusters
        if (cluster.Index < 0 || cluster.MemberCount < minPoints) {
            continue;
        }
        const memberPoints = result.Points.filter((p) => p.ClusterIndex === cluster.Index);
        const members = memberPoints
            .map((p) => conceptById.get(p.Key))
            .filter((c): c is NearDuplicateConceptInput => Boolean(c))
            .sort((a, b) => a.Name.localeCompare(b.Name));

        if (members.length < minPoints) {
            continue;
        }

        const memberVectors = members
            .map((m) => vectorById.get(m.ConceptID))
            .filter((v): v is number[] => Boolean(v));
        const meanSim = computeMeanPairwiseSimilarity(memberVectors);
        const namesList = members.map((m) => `"${m.Name}"`).join(', ');

        groups.push({
            GroupIndex: groups.length,
            ConceptIDs: members.map((m) => m.ConceptID),
            Concepts: members.map((m) => ({
                ConceptID: m.ConceptID,
                Name: m.Name,
                ConceptType: m.ConceptType ?? null,
                Status: m.Status,
                Synonyms: m.Synonyms ?? [],
            })),
            MeanPairwiseSimilarity: meanSim,
            SuggestedReviewNote: `Near-duplicate candidates (${members.length} concepts, mean cosine similarity ${meanSim.toFixed(2)}): ${namesList}. Review manually to confirm whether to merge or add synonyms; no automatic merge was performed.`,
        });
    }

    groups.sort((a, b) => b.MeanPairwiseSimilarity - a.MeanPairwiseSimilarity);

    return {
        GraphID: graphId,
        VectorSourceMode: vectorSourceMode,
        Parameters: baseParameters,
        EvaluatedConceptCount: clusteringCandidates.length,
        PreBlockedToSharedTokens: preBlockedToSharedTokens,
        PreBlockedCandidateCount: clusteringCandidates.length,
        SkippedHighFrequencyTokenCount: skippedHighFrequencyTokens.length,
        SkippedHighFrequencyTokens: skippedHighFrequencyTokens,
        CapsHit: capsHit,
        Groups: groups.map((g, idx) => ({ ...g, GroupIndex: idx })),
        MergedCount: 0,
    };
}

/**
 * Loads stored embedding vectors for `conceptIds` from `MJ: Entity Record Documents` under the
 * active `Canon Graph Concepts` Entity Document (Decision D64). Returns an empty map when no
 * embedding index or stored vectors exist so callers fall back cleanly to lexical matching.
 */
async function loadConceptVectorsForGraph(
    conceptIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<number[]>> {
    const vectorsByConceptId = new UUIDMap<number[]>();
    if (
        conceptIds.length === 0 ||
        typeof provider.EntityByName !== 'function' ||
        !provider.EntityByName(ENTITY_DOCUMENTS_ENTITY) ||
        !provider.EntityByName(ENTITY_RECORD_DOCUMENTS_ENTITY)
    ) {
        return vectorsByConceptId;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [docRes, settingMap] = await Promise.all([
        rv.RunView<{ ID: string; VectorIndexID?: string | null }>(
            {
                EntityName: ENTITY_DOCUMENTS_ENTITY,
                ExtraFilter: `[Name] = '${EscapeSQLString(CANON_CONCEPTS_ENTITY_DOCUMENT_NAME)}' AND [Status] = 'Active'`,
                Fields: ['ID', 'VectorIndexID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        ),
        ReadKnowledgeHubSettingsWithSystemAuthority(
            [CANON_EMBEDDING_VECTOR_INDEX_SETTING_KEY],
            contextUser,
            provider,
            'FindNearDuplicateConceptsForGraph',
        ),
    ]);

    if (!docRes.Success || !Array.isArray(docRes.Results) || docRes.Results.length === 0) {
        return vectorsByConceptId;
    }
    const entityDoc = docRes.Results[0];
    const configuredIndexId = settingMap.get(CANON_EMBEDDING_VECTOR_INDEX_SETTING_KEY)?.trim() ?? '';
    const targetVectorIndexId =
        configuredIndexId && IsValidUUID(configuredIndexId)
            ? configuredIndexId
            : typeof entityDoc.VectorIndexID === 'string' && IsValidUUID(entityDoc.VectorIndexID.trim())
              ? entityDoc.VectorIndexID.trim()
              : null;

    const indexClause = targetVectorIndexId
        ? ` AND [VectorIndexID] = '${EscapeSQLString(targetVectorIndexId)}'`
        : '';

    for (let i = 0; i < conceptIds.length; i += CONCEPT_VECTOR_BATCH_SIZE) {
        const batch = conceptIds.slice(i, i + CONCEPT_VECTOR_BATCH_SIZE);
        const keySet = new Set<string>();
        for (const id of batch) {
            const trimmed = id.trim();
            if (!trimmed) {
                continue;
            }
            const lower = trimmed.toLowerCase();
            const upper = trimmed.toUpperCase();
            keySet.add(lower);
            keySet.add(upper);
            keySet.add(`ID|${lower}`);
            keySet.add(`ID|${upper}`);
        }
        if (keySet.size === 0) {
            continue;
        }
        const recordKeys = Array.from(keySet, (k) => `'${EscapeSQLString(k)}'`);
        const vecRes = await rv.RunView<{
            RecordID: string;
            VectorBinary?: string | null;
            VectorJSON?: string | null;
        }>(
            {
                EntityName: ENTITY_RECORD_DOCUMENTS_ENTITY,
                ExtraFilter:
                    `[EntityDocumentID] = '${EscapeSQLString(entityDoc.ID)}'${indexClause}` +
                    ` AND ([VectorBinary] IS NOT NULL OR [VectorJSON] IS NOT NULL)` +
                    ` AND [RecordID] IN (${recordKeys.join(', ')})`,
                Fields: ['RecordID', 'VectorBinary', 'VectorJSON'],
                IncludeBinaryFields: true,
                BypassCache: true,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!vecRes.Success) {
            LogError(
                `FindNearDuplicateConceptsForGraph: failed loading concept embeddings from ${ENTITY_RECORD_DOCUMENTS_ENTITY}; falling back to lexical matching: ${vecRes.ErrorMessage || 'unknown error'}`,
            );
            return new UUIDMap<number[]>();
        }
        for (const row of vecRes.Results ?? []) {
            const rawRecordId = typeof row.RecordID === 'string' ? row.RecordID.trim() : '';
            if (!rawRecordId) {
                continue;
            }
            const conceptId = rawRecordId.replace(/^ID\|/i, '');
            const binary = DecodeVectorBinary(row.VectorBinary ?? null);
            const vector = binary ? Array.from(binary) : ParseVectorJSON(row.VectorJSON ?? null);
            if (vector && vector.length > 0 && !vectorsByConceptId.Has(conceptId)) {
                vectorsByConceptId.Set(conceptId, vector);
            }
        }
    }

    return vectorsByConceptId;
}

/**
 * Loads caller-visible concepts for `graphId` via `RunView` (honoring per-graph permissions and
 * `GraphConceptReadSecurityHook`), attaches stored embedding vectors when the graph has an
 * embedding index (Decision D64), and runs {@link FindNearDuplicateConcepts}.
 */
export async function FindNearDuplicateConceptsForGraph(
    graphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: FindNearDuplicateConceptsOptions = {},
): Promise<NearDuplicateConceptReport> {
    const [res, settings] = await Promise.all([
        RunView.FromMetadataProvider(provider).RunView<{
            ID: string;
            Name: string;
            ConceptType: string | null;
            Status: MJGraphConceptEntity['Status'];
            Synonyms: string | null;
            Description: string | null;
        }>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] NOT IN ('Deprecated', 'Rejected')`,
                Fields: ['ID', 'Name', 'ConceptType', 'Status', 'Synonyms', 'Description'],
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        ),
        ReadCanonNearDuplicateSettings(contextUser, provider),
    ]);

    if (!res.Success) {
        throw new Error(
            `FindNearDuplicateConceptsForGraph failed reading ${GRAPH_CONCEPTS_ENTITY} for graph '${graphId}': ${res.ErrorMessage || 'unknown error'}`,
        );
    }

    const rows = Array.isArray(res.Results) ? res.Results : [];
    const vectorsByConceptId = await loadConceptVectorsForGraph(
        rows.map((r) => r.ID),
        contextUser,
        provider,
    );

    const concepts: NearDuplicateConceptInput[] = rows.map((r) => ({
        ConceptID: r.ID,
        Name: r.Name ?? '',
        ConceptType: r.ConceptType ?? null,
        Status: r.Status,
        Synonyms: parseSynonymsField(r.Synonyms),
        Description: r.Description ?? null,
        Vector: vectorsByConceptId.Get(r.ID) ?? null,
    }));

    const clampedMaxDirect =
        typeof options.MaxDirectDbscanConcepts === 'number' &&
        Number.isFinite(options.MaxDirectDbscanConcepts) &&
        options.MaxDirectDbscanConcepts >= MIN_DIRECT_DBSCAN_CONCEPTS
            ? Math.min(Math.floor(options.MaxDirectDbscanConcepts), settings.MaxDirectDbscanConcepts)
            : settings.MaxDirectDbscanConcepts;
    const clampedRatio =
        typeof options.MaxSharedTokenFrequencyRatio === 'number' &&
        Number.isFinite(options.MaxSharedTokenFrequencyRatio) &&
        options.MaxSharedTokenFrequencyRatio > 0 &&
        options.MaxSharedTokenFrequencyRatio <= MAX_SHARED_TOKEN_FREQUENCY_RATIO
            ? Math.min(options.MaxSharedTokenFrequencyRatio, settings.MaxSharedTokenFrequencyRatio)
            : settings.MaxSharedTokenFrequencyRatio;

    return FindNearDuplicateConcepts(graphId, concepts, {
        ...options,
        MaxDirectDbscanConcepts: clampedMaxDirect,
        MaxSharedTokenFrequencyRatio: clampedRatio,
        ContextUser: options.ContextUser ?? contextUser,
        Provider: options.Provider ?? provider,
    });
}

function parseSynonymsField(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (Array.isArray(parsed)) {
                return parsed
                    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                    .map((v) => v.trim());
            }
        } catch {
            // Fall through to comma-delimited split
        }
    }
    return trimmed
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}
