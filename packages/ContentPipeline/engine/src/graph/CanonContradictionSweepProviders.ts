/**
 * @fileoverview Default vector-neighbor finder and managed-prompt judge implementations
 * for {@link RunCanonContradictionSweep} (Wave 5 Slice 5.6 / D37 / D57 / D63 / D64 / Findings 603–605, 613).
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogWarning, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import type { QueryResponse, ScoredRecord, SharedIndexFilterOptions } from '@memberjunction/ai-vectordb';
import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    GraphModelExtractionError,
    TransientGraphModelExtractionError,
} from '@memberjunction/content-pipeline-base';
import { ExtractPromptRunCostUSD, IsNoModelConfiguredError, IsTransientModelError, NeutralizeDataBlockMarkers } from '../ManagedPromptConceptSynthesizer.js';
import { CanonEmbeddingConfigResolver, IsCanonEmbeddingConfigResolved, type CanonEmbeddingConfigResolved } from './CanonEmbeddingConfig.js';
import {
    BuildEntityDocumentVectorID,
    EmbedSingleTextForCanon,
    ExtractRecordIDFromVectorMatch,
    FetchStoredVectors,
    LookupFetchedVector,
    RenderCanonConceptRecordText,
    ResolveCanonConceptsEntityDocument,
    type ResolvedCanonEntityDocument,
} from './CanonVectorStore.js';
import { EnsureCanonConceptsIndexedForGraph } from './CanonVectorSyncService.js';
import type { ExtractionRawRecord, ExtractionRawValue } from './ModelExtractionOutputValidator.js';
import { DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME } from './CanonContradictionSweepHelpers.js';

/** Managed prompt name in `MJ: AI Prompts` used to judge whether two approved concepts contradict each other. */
export const CONTRADICTION_DETECTION_PROMPT_NAME = 'Graph Contradiction Detection';

const SELF_MATCH_TOP_K_OFFSET = 1; // Extra slot requested from vector search to account for self-match

/** Minimal Approved concept view used by contradiction neighbor search and judging. */
export interface CanonContradictionConceptSummary {
    readonly ID: string;
    readonly GraphID: string;
    readonly Name: string;
    readonly ConceptType: string;
    readonly ConceptTypeID: string | null;
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly AuthorityTier: string | null;
    readonly AuthorityTierID: string | null;
    readonly Synonyms: readonly string[];
    readonly Status: MJGraphConceptEntity['Status'];
    readonly EffectiveFrom?: Date | string | null;
    readonly EffectiveTo?: Date | string | null;
    readonly UpdatedAt?: Date | string | null;
}

/** One vector-neighbor candidate hit returned by {@link ICanonContradictionNeighborFinder}. */
export interface CanonContradictionNeighborHit {
    readonly ConceptID: string;
    readonly Similarity: number;
}

/** Input passed to {@link ICanonContradictionNeighborFinder.FindNearestNeighbors}. */
export interface CanonContradictionNeighborQuery {
    readonly GraphID: string;
    readonly Concept: CanonContradictionConceptSummary;
    readonly TopK: number;
    readonly MinSimilarity: number;
    readonly OverfetchFactor: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}

/** Vector-neighbor finder contract for D63 contradiction candidate selection (never all-pairs). */
export interface ICanonContradictionNeighborFinder {
    PrepareForConcepts?(
        graphID: string,
        concepts: readonly CanonContradictionConceptSummary[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        signal?: AbortSignal,
    ): Promise<void>;
    FindNearestNeighbors(query: CanonContradictionNeighborQuery): Promise<readonly CanonContradictionNeighborHit[]>;
    /** Optional counter of raw hits discarded below `MinSimilarity` during the most recent query (Finding 603). */
    ConsumeLastDroppedBySimilarityCount?(): number;
}

/** Input passed to {@link ICanonContradictionJudge.JudgePair}. */
export interface CanonContradictionJudgeRequest {
    readonly GraphID: string;
    readonly ConceptA: CanonContradictionConceptSummary;
    readonly ConceptB: CanonContradictionConceptSummary;
    readonly Similarity: number;
    readonly AIConfigurationID?: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}

/** Raw response returned by {@link ICanonContradictionJudge.JudgePair} prior to strict validation. */
export interface CanonContradictionJudgeResponse {
    readonly RawPayload: ExtractionRawValue;
    readonly CostUSD: number | null | undefined;
    readonly PromptRunID: string | null;
    /** Optional AI Model ID that produced this verdict, stamped as `ProposingModelID` on the ledger proposal (Finding 730). */
    readonly ModelID?: string | null;
}

/** Judge model contract for pairwise contradiction detection; defaults to {@link ManagedPromptCanonContradictionJudge}. */
export interface ICanonContradictionJudge {
    JudgePair(request: CanonContradictionJudgeRequest): Promise<CanonContradictionJudgeResponse>;
}

/**
 * Production {@link ICanonContradictionNeighborFinder} backed by Canon's D64 vector space
 * (`CanonVectorStore` + `CanonVectorSyncService`). Never falls back to word matching or all-pairs.
 */
export class CanonVectorContradictionNeighborFinder implements ICanonContradictionNeighborFinder {
    private resolvedConfig: CanonEmbeddingConfigResolved | null = null;
    private canonDoc: ResolvedCanonEntityDocument | null = null;
    private readonly cachedVectorsByConceptID = new UUIDMap<number[]>();
    private lastDroppedBySimilarityCount = 0;

    public ConsumeLastDroppedBySimilarityCount(): number {
        const count = this.lastDroppedBySimilarityCount;
        this.lastDroppedBySimilarityCount = 0;
        return count;
    }

    public async PrepareForConcepts(
        graphID: string,
        concepts: readonly CanonContradictionConceptSummary[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        signal?: AbortSignal,
    ): Promise<void> {
        const { config, doc } = await this.ensureVectorContext(contextUser, provider);
        if (concepts.length === 0) return;
        await EnsureCanonConceptsIndexedForGraph(graphID, config, contextUser, provider, signal);

        const vectorIDByConceptID = new UUIDMap<string>();
        const vectorIDs: string[] = [];
        for (const concept of concepts) {
            if (!this.cachedVectorsByConceptID.Has(concept.ID)) {
                const vectorID = BuildEntityDocumentVectorID(doc.ID, concept.ID, doc.VectorIdStrategy);
                vectorIDByConceptID.Set(concept.ID, vectorID);
                vectorIDs.push(vectorID);
            }
        }
        if (vectorIDs.length === 0) return;

        const fetched = await FetchStoredVectors(config.VectorDB, config.IndexName, vectorIDs, config.ProviderConfig);
        for (const [conceptID, vectorID] of vectorIDByConceptID) {
            const vec = LookupFetchedVector(fetched, vectorID);
            if (vec && vec.length > 0) this.cachedVectorsByConceptID.Set(conceptID, vec);
        }
    }

    public async FindNearestNeighbors(query: CanonContradictionNeighborQuery): Promise<readonly CanonContradictionNeighborHit[]> {
        this.lastDroppedBySimilarityCount = 0;
        if (query.TopK <= 0) return [];
        const { config, doc } = await this.ensureVectorContext(query.ContextUser, query.Provider);
        const vector = await this.resolveConceptVector(query.Concept, config, doc, query.ContextUser, query.Provider, query.Signal);
        if (vector.length === 0) return [];

        const requestTopK = Math.max(query.TopK + SELF_MATCH_TOP_K_OFFSET, query.TopK * Math.max(1, query.OverfetchFactor));
        const filter: SharedIndexFilterOptions = {
            EntityDocumentIDs: [doc.ID],
            ExtraConditions: [{ Field: 'GraphID', Operator: 'eq', Value: NormalizeUUID(query.GraphID) }],
        };
        const response = await config.VectorDB.MetadataFilteredQuery(
            { id: config.IndexName, vector: [...vector], topK: requestTopK, includeMetadata: true, includeValues: false, metadataFilter: filter, providerConfig: config.ProviderConfig },
            query.ContextUser,
        );
        if (!response.success) {
            throw new Error(`CanonVectorContradictionNeighborFinder query failed on index '${config.IndexName}': ${response.message || 'vector query failed'}`);
        }

        const scoreByConceptID = new UUIDMap<number>();
        for (const match of extractVectorMatches(response.data)) {
            const conceptID = ExtractRecordIDFromVectorMatch(match);
            if (!conceptID || UUIDsEqual(conceptID, query.Concept.ID)) continue;
            const score = typeof match.score === 'number' && Number.isFinite(match.score) ? match.score : 0;
            if (score < query.MinSimilarity) {
                this.lastDroppedBySimilarityCount++;
                continue;
            }
            const prev = scoreByConceptID.Get(conceptID);
            if (prev === undefined || score > prev) scoreByConceptID.Set(conceptID, score);
        }

        return Array.from(scoreByConceptID)
            .map(([conceptID, similarity]): CanonContradictionNeighborHit => ({ ConceptID: conceptID, Similarity: similarity }))
            .sort((a, b) => b.Similarity - a.Similarity || NormalizeUUID(a.ConceptID).localeCompare(NormalizeUUID(b.ConceptID)))
            .slice(0, query.TopK);
    }

    private async ensureVectorContext(
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{ config: CanonEmbeddingConfigResolved; doc: ResolvedCanonEntityDocument }> {
        if (!this.resolvedConfig) {
            const resolved = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
            if (!IsCanonEmbeddingConfigResolved(resolved)) {
                throw new Error(`Canon contradiction sweep requires a configured Canon vector index: ${resolved.UserMessage}`);
            }
            this.resolvedConfig = resolved;
        }
        if (!this.canonDoc) {
            const doc = await ResolveCanonConceptsEntityDocument(contextUser, provider);
            if (!doc) throw new Error("Canon contradiction sweep requires an active 'Canon Graph Concepts' Entity Document.");
            this.canonDoc = doc;
        }
        return { config: this.resolvedConfig, doc: this.canonDoc };
    }

    private async resolveConceptVector(
        concept: CanonContradictionConceptSummary,
        config: CanonEmbeddingConfigResolved,
        doc: ResolvedCanonEntityDocument,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        signal?: AbortSignal,
    ): Promise<number[]> {
        const cached = this.cachedVectorsByConceptID.Get(concept.ID);
        if (cached && cached.length > 0) return cached;
        const vectorID = BuildEntityDocumentVectorID(doc.ID, concept.ID, doc.VectorIdStrategy);
        const fetched = await FetchStoredVectors(config.VectorDB, config.IndexName, [vectorID], config.ProviderConfig);
        const stored = LookupFetchedVector(fetched, vectorID);
        if (stored && stored.length > 0) {
            this.cachedVectorsByConceptID.Set(concept.ID, stored);
            return stored;
        }
        const text = await RenderCanonConceptRecordText(
            { Name: concept.Name, ConceptType: concept.ConceptType, ConceptTypeID: concept.ConceptTypeID, Synonyms: concept.Synonyms, Description: concept.Description, Specification: concept.Specification },
            contextUser,
            provider,
        );
        const embedded = await EmbedSingleTextForCanon(text, config, contextUser, provider, signal);
        this.cachedVectorsByConceptID.Set(concept.ID, embedded.Vector);
        return embedded.Vector;
    }
}

/**
 * Finding 1253 explicit failover cost policy:
 * - Pre-call `NoCredentials` skips only (`success === false`, zero tokens used, and every recorded
 *   error / failover error is `NoCredentials` or missing credentials) issued zero network requests,
 *   so spend is known to be `$0` (`0`) rather than aborting the entire sweep as `UnknownCost`; the
 *   pair is isolated in `FailedPairs` with its `PromptRunID`.
 * - Any run where a remote candidate actually executed (including when a keyed primary provider
 *   errored and failover then skipped/hit an unkeyed vendor, or when any run returned `Cost == null`
 *   without pure pre-call `NoCredentials`) returns `null` so the sweep fails closed as `UnknownCost`
 *   with a `StoppingDiagnostic` pointing at the stopping pair and `PromptRunID`.
 */
export const FAILOVER_UNKEYED_VENDOR_COST_POLICY =
    'FailClosedAfterRemoteCall_ZeroOnlyOnPurePreCallNoCredentials' as const;

const NO_CREDENTIALS_MESSAGE_RE = /^No API credentials configured/i;

/** Resolves authoritative USD cost for one judge prompt run under {@link FAILOVER_UNKEYED_VENDOR_COST_POLICY}. */
export function ResolveJudgeRunCostUSD(
    runResult: Pick<AIPromptRunResult<ExtractionRawRecord>, 'success' | 'errorMessage' | 'chatResult' | 'promptRun'>,
): number | null {
    const directCost = ExtractPromptRunCostUSD(runResult.promptRun);
    if (directCost !== null) {
        return directCost;
    }
    if (!runResult.success && isPurePreCallNoCredentialsFailure(runResult)) {
        return 0;
    }
    return null;
}

function isPurePreCallNoCredentialsFailure(
    runResult: Pick<AIPromptRunResult<ExtractionRawRecord>, 'errorMessage' | 'chatResult' | 'promptRun'>,
): boolean {
    const pr = runResult.promptRun;
    if (pr) {
        const tokensUsed = (pr.TokensUsed ?? 0) + (pr.TokensPrompt ?? 0) + (pr.TokensCompletion ?? 0);
        if (tokensUsed > 0) {
            return false;
        }
        const rawFailover = pr.FailoverErrors;
        if (typeof rawFailover === 'string' && rawFailover.trim().length > 0) {
            const parsed = SafeJSONParse<Array<{ errorType?: unknown }>>(rawFailover);
            if (!Array.isArray(parsed) || parsed.some((entry) => entry?.errorType !== 'NoCredentials')) {
                return false;
            }
        }
    }
    const errType = runResult.chatResult?.errorInfo?.errorType;
    if (errType === 'NoCredentials') {
        return true;
    }
    const msg = (runResult.errorMessage ?? '').trim();
    return IsNoModelConfiguredError(msg) || NO_CREDENTIALS_MESSAGE_RE.test(msg);
}

/**
 * Resolves the effective `MJ: AI Configurations` ID used by the contradiction judge (Finding 1342):
 * returns normalized `explicitAIConfigurationID` when provided, otherwise resolves
 * {@link DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME} (`'Canon Extraction Strong'`) from `AIEngine`.
 * Throws loudly when AI metadata is loaded/configured in `provider` and loading `AIEngine` fails.
 */
export async function ResolveContradictionJudgeAIConfigurationID(
    explicitAIConfigurationID: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const trimmed = typeof explicitAIConfigurationID === 'string' ? explicitAIConfigurationID.trim() : '';
    if (trimmed.length > 0) {
        return trimmed;
    }
    const hasAIConfigMetadata = Boolean(
        provider.EntityByName?.('MJ: AI Configurations') ?? provider.EntityByName?.('AI Configurations'),
    );
    try {
        await AIEngine.Instance.Config(false, contextUser, provider);
    } catch (err: unknown) {
        if (hasAIConfigMetadata) {
            throw err;
        }
        LogWarning(
            `CanonContradictionSweep: AIEngine.Config unavailable while resolving default AI configuration on minimal provider: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
    const matched = AIEngine.Instance.Configurations?.find(
        (c) => (c.Name ?? '').trim().toLowerCase() === DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME.toLowerCase(),
    );
    const matchedId = typeof matched?.ID === 'string' ? matched.ID.trim() : '';
    return matchedId.length > 0 ? matchedId : null;
}

/**
 * Production {@link ICanonContradictionJudge} backed by MJ's managed prompt
 * `'Graph Contradiction Detection'`. Defaults to `'Canon Extraction Strong'` (Priority 1,
 * Gemini 4 Neon) when `request.AIConfigurationID` is omitted (D57 / Finding 613).
 */
export class ManagedPromptCanonContradictionJudge implements ICanonContradictionJudge {
    protected CreatePromptRunner(): AIPromptRunner {
        return new AIPromptRunner();
    }

    public async JudgePair(request: CanonContradictionJudgeRequest): Promise<CanonContradictionJudgeResponse> {
        const engine = AIEngine.Instance;
        await engine.Config(false, request.ContextUser, request.Provider);
        const target = CONTRADICTION_DETECTION_PROMPT_NAME.toLowerCase();
        const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target && p.Status === 'Active');
        if (!prompt) {
            throw new GraphModelExtractionError(`Managed prompt '${CONTRADICTION_DETECTION_PROMPT_NAME}' is not available or inactive`);
        }

        const effectiveConfigID = await ResolveContradictionJudgeAIConfigurationID(
            request.AIConfigurationID,
            request.ContextUser,
            request.Provider,
        );
        let createdPromptRunId: string | null = null;
        const params = this.BuildPromptParams(prompt, { ...request, AIConfigurationID: effectiveConfigID });
        params.onPromptRunCreated = (id: string) => {
            if (typeof id === 'string' && id.trim().length > 0) {
                createdPromptRunId = id;
            }
        };
        const runner = this.CreatePromptRunner();
        let runResult: AIPromptRunResult<ExtractionRawRecord>;
        try {
            runResult = await runner.ExecutePrompt<ExtractionRawRecord>(params);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new TransientGraphModelExtractionError(`Graph contradiction detection prompt threw: ${message}`, {
                PromptRunID: createdPromptRunId,
            });
        }
        if (typeof runner.FlushPendingSaves === 'function') await runner.FlushPendingSaves();
        const promptRunID = runResult.promptRun?.ID ?? createdPromptRunId;
        const resolvedCost = ResolveJudgeRunCostUSD(runResult);

        if (!runResult.success) {
            const msg = runResult.errorMessage ?? 'Graph contradiction detection prompt execution failed';
            const failure = `Graph contradiction detection failed: ${msg}`;
            if (IsTransientModelError(runResult.chatResult?.errorInfo?.errorType)) {
                throw new TransientGraphModelExtractionError(failure, { CostUSD: resolvedCost, PromptRunID: promptRunID });
            }
            throw new GraphModelExtractionError(failure, { CostUSD: resolvedCost, PromptRunID: promptRunID });
        }

        return {
            RawPayload: runResult.result ?? runResult.rawResult ?? null,
            CostUSD: resolvedCost,
            PromptRunID: promptRunID,
            // Opus R15-M8: Prefer actual responding promptRun.ModelID over initially selected model after failover.
            ModelID: runResult.promptRun?.ModelID ?? runResult.modelInfo?.modelId ?? null,
        };
    }

    /** Builds untrusted-data-neutralized {@link AIPromptParams} (Finding 88, D50). */
    public BuildPromptParams(prompt: MJAIPromptEntityExtended, request: CanonContradictionJudgeRequest): AIPromptParams {
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.provider = request.Provider;
        params.contextUser = request.ContextUser;
        if (request.AIConfigurationID) params.configurationId = request.AIConfigurationID;
        params.attemptJSONRepair = true;
        params.skipValidation = false;
        params.templateAutoescape = false;
        if (request.Signal) params.cancellationToken = request.Signal;

        const formatConcept = (c: CanonContradictionConceptSummary): string =>
            NeutralizeDataBlockMarkers(JSON.stringify({
                id: c.ID,
                name: c.Name,
                conceptType: c.ConceptType,
                synonyms: c.Synonyms,
                description: c.Description ?? '',
                specification: c.Specification ?? '',
                authorityTier: c.AuthorityTier ?? 'Unranked',
            }));

        params.data = {
            ConceptAJson: formatConcept(request.ConceptA),
            ConceptBJson: formatConcept(request.ConceptB),
            SimilarityScore: Number(request.Similarity.toFixed(4)),
        };
        return params;
    }
}

function extractVectorMatches(data: QueryResponse | ScoredRecord[] | object | null | undefined): ScoredRecord[] {
    if (!data || typeof data !== 'object') return [];
    const resp = data as Partial<QueryResponse>;
    if (Array.isArray(resp.matches)) return resp.matches;
    return Array.isArray(data) ? (data as ScoredRecord[]) : [];
}
