/**
 * @fileoverview Test-only deterministic zero-network embedder, real-DB `ICanonVectorPipelineAdapter`
 * harness, and `RecordProcessorRegistry` vector-adapter injector shared by the Wave 1b integration
 * check files (`canon-wave1b-extraction*.ts`, `canon-wave1b-vectors.checks.ts`, and
 * `canon-wave1b-per-source-graphs.checks.ts`).
 */

import { RunView } from '@memberjunction/core';
import { MJContentItemChunkEntity, MJGraphConceptEntity } from '@memberjunction/core-entities';
import { ExistingGraphConceptSeed, StageContext } from '@memberjunction/content-pipeline-base';
import {
    CosineSimilarity,
    DEFAULT_CANON_VECTOR_SETTINGS,
    DefaultStorageFactories,
    EntityGraphOverlayStore,
    PIPELINE_STAGE_WORK_TYPE,
    PipelineProcessor,
    PipelineProcessRunTracker,
    RegisterPipelineWorkType,
    RenderConceptEmbeddingText,
    type CanonVectorSettings,
    type ConceptResolutionModelRequest,
    type ConceptResolutionModelResponse,
    type GroundingCandidateRef,
    type ICanonVectorPipelineAdapter,
    type IConceptResolutionModel,
    type PipelineRecordProcessConfiguration,
    type ScoredConceptCandidate,
} from '@memberjunction/content-pipeline';
import { RecordProcessorRegistry } from '@memberjunction/record-set-processor-base';
import { EscapeSQLString, NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet } from '@memberjunction/global';
import { Assert } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';

/** Compact 64-dimensional vector space for fast deterministic in-memory hashing in integration tests. */
export const DEFAULT_TEST_EMBEDDING_DIMENSIONS = 64; // 64 dims separates test synonym buckets with negligible memory/CPU
export const DESCRIBED_ENTITY_NAME = 'MJ: Content Items';

export interface SemanticSynonymBucket {
    readonly Key: string;
    readonly Phrases: readonly string[];
}

export const DEFAULT_TEST_SYNONYM_BUCKETS: readonly SemanticSynonymBucket[] = [
    {
        Key: 'bucket:grace-period',
        Phrases: [
            'dues grace period',
            'grace period',
            'late payment suspension window',
            'delinquency suspension window',
            'renewal grace window',
        ],
    },
    {
        Key: 'bucket:net-retention',
        Phrases: [
            'net dollar retention',
            'net retention rate',
            'cohort recurring revenue expansion',
        ],
    },
    {
        Key: 'bucket:refund-policy',
        Phrases: [
            'refund window',
            'cancellation reimbursement rule',
            'dues refund eligibility',
        ],
    },
];

function fnv1a(input: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

function normalizeL2(vector: number[]): number[] {
    let normSq = 0;
    for (const v of vector) {
        normSq += v * v;
    }
    if (normSq <= 0) {
        const fallback = new Array<number>(vector.length).fill(0);
        if (fallback.length > 0) {
            fallback[0] = 1;
        }
        return fallback;
    }
    const invNorm = 1 / Math.sqrt(normSq);
    return vector.map((v) => v * invNorm);
}

/** Deterministic, zero-network L2-normalized text embedder for integration checks. */
export class DeterministicHashEmbedding {
    private readonly dimensions: number;
    private readonly buckets: readonly SemanticSynonymBucket[];

    public constructor(
        dimensions: number = DEFAULT_TEST_EMBEDDING_DIMENSIONS,
        buckets: readonly SemanticSynonymBucket[] = DEFAULT_TEST_SYNONYM_BUCKETS,
    ) {
        this.dimensions = dimensions;
        this.buckets = buckets;
    }

    public EmbedTextSync(text: string): number[] {
        const vector = new Array<number>(this.dimensions).fill(0);
        const normalized = text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (normalized.length === 0) {
            vector[0] = 1;
            return vector;
        }

        for (const bucket of this.buckets) {
            if (bucket.Phrases.some((phrase) => normalized.includes(phrase.toLowerCase()))) {
                for (let copy = 0; copy < 4; copy++) {
                    const slot = fnv1a(`${bucket.Key}#${copy}`) % this.dimensions;
                    const sign = (fnv1a(`${bucket.Key}#sign#${copy}`) & 1) === 0 ? 1 : -1;
                    vector[slot] += sign * 6.0;
                }
            }
        }

        const tokens = normalized.split(' ').filter((t) => t.length >= 2);
        for (const token of tokens) {
            const slot = fnv1a(`tok:${token}`) % this.dimensions;
            const sign = (fnv1a(`toks:${token}`) & 1) === 0 ? 1 : -1;
            vector[slot] += sign * 1.0;

            if (token.length >= 3) {
                for (let i = 0; i <= token.length - 3; i++) {
                    const tri = token.slice(i, i + 3);
                    const triSlot = fnv1a(`tri:${tri}`) % this.dimensions;
                    const triSign = (fnv1a(`tris:${tri}`) & 1) === 0 ? 1 : -1;
                    vector[triSlot] += triSign * 0.2;
                }
            }
        }

        return normalizeL2(vector);
    }
}

export interface DeterministicDbVectorAdapterOptions {
    /**
     * When true, lazily embeds all concepts in the queried graph once on first query so pre-seeded
     * concepts in W1B_6..10 are searchable without manual vector registration. Set false when
     * verifying zero whole-graph loads or supplying explicit vector entries.
     */
    readonly AutoIndexGraphConcepts?: boolean;
    /** Pre-registered chunk vectors keyed by `VectorRecordID` (falls back to DB chunk lookup if missing). */
    readonly ChunkVectors?: ReadonlyMap<string, number[]>;
    /** Pre-registered concept vectors keyed by `(graphID, conceptID)`. */
    readonly ConceptVectors?: ReadonlyArray<{ GraphID: string; ConceptID: string; Vector: number[]; ForcedScore?: number }>;
    /** Extra grounding candidate refs offered to `FilterGroundingTargetsReadableByEveryContentReader`. */
    readonly ExtraGroundingCandidates?: readonly GroundingCandidateRef[];
    /** When true, omits the default `DESCRIBED_ENTITY_NAME` grounding candidate unless supplied via `ExtraGroundingCandidates`. */
    readonly OmitDefaultDescribedEntity?: boolean;
    /** Custom matcher verdict resolver (defaults to `distinct` with `CostUSD: 0`). */
    readonly ResolveConceptVerdict?: (req: ConceptResolutionModelRequest) => ConceptResolutionModelResponse | Promise<ConceptResolutionModelResponse>;
    /** Optional overrides to `DEFAULT_CANON_VECTOR_SETTINGS`. */
    readonly SettingsOverrides?: Partial<CanonVectorSettings>;
    /** Optional provider override (defaults to `ctx.Provider`). */
    readonly Provider?: IntegrationCheckContext['Provider'];
}

export interface DeterministicDbVectorHarness {
    readonly Embedder: DeterministicHashEmbedding;
    readonly ChunkVectors: Map<string, number[]>;
    readonly ConceptIndex: Map<string, { GraphID: string; ConceptID: string; Vector: number[]; ForcedScore?: number }>;
    readonly FetchCalls: string[][];
    readonly EmbeddedTexts: string[];
    readonly SyncedConceptIDs: string[];
    readonly MatcherRequests: ConceptResolutionModelRequest[];
    readonly Adapter: ICanonVectorPipelineAdapter;
}

/**
 * Builds a deterministic in-memory `ICanonVectorPipelineAdapter` backed by the REAL
 * `EntityGraphOverlayStore` DB reads (`LoadConceptsByIDs`, `FilterGroundingTargetsReadableByEveryContentReader`)
 * and `DeterministicHashEmbedding`.
 */
export function BuildDeterministicDbVectorAdapter(
    ctx: IntegrationCheckContext,
    store: EntityGraphOverlayStore,
    options: DeterministicDbVectorAdapterOptions = {},
): DeterministicDbVectorHarness {
    const provider = options.Provider ?? ctx.Provider;
    const embedder = new DeterministicHashEmbedding();
    const chunkVectors = new Map<string, number[]>();
    if (options.ChunkVectors) {
        for (const [k, v] of options.ChunkVectors.entries()) {
            chunkVectors.set(k, v);
            chunkVectors.set(k.toLowerCase(), v);
        }
    }

    const conceptIndex = new Map<string, { GraphID: string; ConceptID: string; Vector: number[]; ForcedScore?: number }>();
    for (const entry of options.ConceptVectors ?? []) {
        conceptIndex.set(`${NormalizeUUID(entry.GraphID)}::${NormalizeUUID(entry.ConceptID)}`, {
            GraphID: entry.GraphID,
            ConceptID: entry.ConceptID,
            Vector: entry.Vector,
            ...(entry.ForcedScore !== undefined ? { ForcedScore: entry.ForcedScore } : {}),
        });
    }

    const autoIndexedGraphs = new UUIDSet();
    const fetchCalls: string[][] = [];
    const embeddedTexts: string[] = [];
    const syncedConceptIDs: string[] = [];
    const matcherRequests: ConceptResolutionModelRequest[] = [];

    const settings: CanonVectorSettings = {
        ...DEFAULT_CANON_VECTOR_SETTINGS,
        ...(options.SettingsOverrides ?? {}),
    };

    const resolutionModel: IConceptResolutionModel = {
        ResolveConcept: async (req) => {
            matcherRequests.push(req);
            if (options.ResolveConceptVerdict) {
                return options.ResolveConceptVerdict(req);
            }
            return {
                RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct in deterministic fixture' },
                CostUSD: 0,
                PromptRunID: null,
            };
        },
    };

    const ensureGraphAutoIndexed = async (graphID: string): Promise<void> => {
        if (!options.AutoIndexGraphConcepts || autoIndexedGraphs.Has(graphID)) {
            return;
        }
        autoIndexedGraphs.Add(graphID);
        const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphConceptEntity>(
            { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(graphID)}'`, ResultType: 'simple' },
            ctx.User,
        );
        Assert(res.Success, `RunView MJ: Graph Concepts failed: ${res.ErrorMessage}`);
        for (const row of res.Results ?? []) {
            const key = `${NormalizeUUID(graphID)}::${NormalizeUUID(row.ID)}`;
            if (conceptIndex.has(key)) {
                continue;
            }
            const synonyms = row.Synonyms ? (SafeJSONParse<string[]>(row.Synonyms) ?? []) : [];
            const text = RenderConceptEmbeddingText({
                Name: row.Name,
                ConceptType: row.ConceptType ?? 'Term',
                Synonyms: Array.isArray(synonyms) ? synonyms : [],
                Description: row.Description,
                Specification: row.Specification,
            });
            conceptIndex.set(key, {
                GraphID: graphID,
                ConceptID: row.ID,
                Vector: embedder.EmbedTextSync(text),
            });
        }
    };

    const adapter: ICanonVectorPipelineAdapter = {
        Settings: settings,
        ResolutionModel: resolutionModel,
        FetchChunkVectors: async (vectorRecordIDs) => {
            fetchCalls.push([...vectorRecordIDs]);
            const out = new Map<string, number[]>();
            const missing: string[] = [];
            for (const rawId of vectorRecordIDs) {
                const id = rawId.trim();
                const existing = chunkVectors.get(id) ?? chunkVectors.get(id.toLowerCase());
                if (existing) {
                    out.set(id, existing);
                    out.set(id.toLowerCase(), existing);
                } else if (id.length > 0) {
                    missing.push(id);
                }
            }
            if (missing.length > 0) {
                const filter = missing.map((id) => `VectorRecordID = '${EscapeSQLString(id)}'`).join(' OR ');
                const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJContentItemChunkEntity, 'VectorRecordID' | 'Text'>>(
                    {
                        EntityName: 'MJ: Content Item Chunks',
                        Fields: ['VectorRecordID', 'Text'],
                        ExtraFilter: filter,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                if (res.Success && Array.isArray(res.Results)) {
                    for (const row of res.Results) {
                        if (row.VectorRecordID && row.Text) {
                            const vec = embedder.EmbedTextSync(row.Text);
                            chunkVectors.set(row.VectorRecordID, vec);
                            chunkVectors.set(row.VectorRecordID.toLowerCase(), vec);
                            out.set(row.VectorRecordID, vec);
                            out.set(row.VectorRecordID.toLowerCase(), vec);
                        }
                    }
                }
            }
            return out;
        },
        QueryConceptCandidates: async (graphID, queryVector, topK, overfetchFactor, minScore, inRunConceptVectors) => {
            await ensureGraphAutoIndexed(graphID);
            const overfetchK = Math.max(topK, topK * Math.max(1, overfetchFactor));
            const scoreByID = new UUIDMap<{ Score: number; FromInRun: boolean }>();
            const targetGraphNorm = NormalizeUUID(graphID);

            for (const entry of conceptIndex.values()) {
                if (NormalizeUUID(entry.GraphID) !== targetGraphNorm) {
                    continue;
                }
                const score = entry.ForcedScore ?? CosineSimilarity(queryVector, entry.Vector);
                if (score >= minScore) {
                    const prev = scoreByID.Get(entry.ConceptID);
                    if (!prev || score > prev.Score) {
                        scoreByID.Set(entry.ConceptID, { Score: score, FromInRun: false });
                    }
                }
            }

            for (const entry of inRunConceptVectors.values()) {
                const score = CosineSimilarity(queryVector, entry.Vector);
                if (score >= minScore) {
                    const prev = scoreByID.Get(entry.Seed.ConceptID);
                    if (!prev || score >= prev.Score) {
                        scoreByID.Set(entry.Seed.ConceptID, { Score: score, FromInRun: true });
                    }
                }
            }

            const ranked = Array.from(scoreByID)
                .sort((a, b) => b[1].Score - a[1].Score || a[0].localeCompare(b[0]))
                .slice(0, overfetchK);

            const dbIDs = ranked
                .filter(([id, meta]) => !meta.FromInRun && !inRunConceptVectors.has(NormalizeUUID(id)))
                .map(([id]) => id);

            const hydrated = dbIDs.length > 0 ? await store.LoadConceptsByIDs(graphID, dbIDs, ctx.User, provider) : [];
            const hydratedMap = new UUIDMap<ExistingGraphConceptSeed>(hydrated.map((c) => [c.ConceptID, c] as const));

            const results: ScoredConceptCandidate[] = [];
            for (const [id, meta] of ranked) {
                const inRun = inRunConceptVectors.get(NormalizeUUID(id));
                const seed = inRun?.Seed ?? hydratedMap.Get(id);
                if (seed) {
                    results.push({ Seed: seed, Score: meta.Score, FromInRun: inRun !== undefined });
                }
            }
            return results;
        },
        QueryGroundingCandidates: async (_chunkVector, groundingMode, topK) => {
            if (groundingMode === 'none' || topK <= 0) {
                return { Selected: [], DroppedCount: 0 };
            }
            const refs: GroundingCandidateRef[] = [...(options.ExtraGroundingCandidates ?? [])];
            if (!options.OmitDefaultDescribedEntity) {
                const describedEntity = provider.EntityByName(DESCRIBED_ENTITY_NAME);
                if (describedEntity) {
                    refs.push({ EntityName: 'MJ: Entities', RecordID: describedEntity.ID, Score: 0.92 });
                }
            }
            if (refs.length === 0) {
                return { Selected: [], DroppedCount: 0 };
            }
            const readable = await store.FilterGroundingTargetsReadableByEveryContentReader(
                refs,
                groundingMode,
                ctx.User,
                provider,
            );
            const selected = readable.slice(0, topK);
            return { Selected: selected, DroppedCount: Math.max(0, readable.length - selected.length) };
        },
        EmbedConceptText: async (text) => {
            embeddedTexts.push(text);
            return embedder.EmbedTextSync(text);
        },
        SyncConceptVector: async (graphID, concept, _status, existingVector, inRunConceptVectors) => {
            const vector =
                existingVector && existingVector.length > 0
                    ? [...existingVector]
                    : embedder.EmbedTextSync(RenderConceptEmbeddingText(concept));
            syncedConceptIDs.push(concept.ConceptID);
            conceptIndex.set(`${NormalizeUUID(graphID)}::${NormalizeUUID(concept.ConceptID)}`, {
                GraphID: graphID,
                ConceptID: concept.ConceptID,
                Vector: vector,
            });
            inRunConceptVectors.set(NormalizeUUID(concept.ConceptID), { Seed: concept, Vector: vector });
            return vector;
        },
    };

    return {
        Embedder: embedder,
        ChunkVectors: chunkVectors,
        ConceptIndex: conceptIndex,
        FetchCalls: fetchCalls,
        EmbeddedTexts: embeddedTexts,
        SyncedConceptIDs: syncedConceptIDs,
        MatcherRequests: matcherRequests,
        Adapter: adapter,
    };
}

/**
 * Runs a callback with `RecordProcessorRegistry`'s `'Pipeline Stage'` factory temporarily injecting
 * `adapter` (and any `extraStageConfig`) into `PipelineProcessor`'s `StageContext.Configuration`,
 * then restores the production `RegisterPipelineWorkType()` binding in `finally`.
 */
export async function WithRecordProcessVectorAdapter<T>(
    adapter: ICanonVectorPipelineAdapter,
    fn: () => Promise<T>,
    extraStageConfig: StageContext['Configuration'] = {},
): Promise<T> {
    RegisterPipelineWorkType();
    RecordProcessorRegistry.Instance.Register(PIPELINE_STAGE_WORK_TYPE, (context) => {
        const reporter = context.Tracker instanceof PipelineProcessRunTracker ? context.Tracker : undefined;
        const parsed = context.Configuration ? SafeJSONParse<PipelineRecordProcessConfiguration>(context.Configuration) : undefined;
        Assert(parsed != null && Array.isArray(parsed.Stages) && parsed.Stages.length > 0, 'Pipeline Record Process Configuration must have Stages');
        return new PipelineProcessor(
            {
                Stages: parsed!.Stages,
                IsTest: parsed!.IsTest === true || context.DryRun === true,
                Configuration: {
                    ...(parsed!.Options ?? {}),
                    CanonVectorAdapter: adapter,
                    ...extraStageConfig,
                },
                StageBudgetMs: parsed!.StageBudgetMs,
            },
            DefaultStorageFactories,
            reporter,
        );
    });
    try {
        return await fn();
    } finally {
        RegisterPipelineWorkType();
    }
}
