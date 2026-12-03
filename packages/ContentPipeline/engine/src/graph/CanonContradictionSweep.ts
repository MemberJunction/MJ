/**
 * @fileoverview Post-approval vector-neighbor contradiction sweep for Canon graphs (Slice 5.6, D37, D63).
 *
 * For each `Approved` concept in a graph:
 *   1. Retrieves its top-K nearest vector neighbors in Canon's D64 vector space via
 *      {@link ICanonContradictionNeighborFinder} (never `O(N^2)` all-pairs, never word matching).
 *   2. Filters to `Approved` neighbors in the same graph above `MinSimilarity` (default `0.40`).
 *   3. Canonicalizes unordered pairs by sorted lowercased UUID so `(A, B)` and `(B, A)` are evaluated
 *      at most once, skipping pairs with an active (`Approved`, `Provisional`, or `Proposed`) `Contradicts` edge.
 *   4. Judges each candidate pair via {@link ICanonContradictionJudge} (default
 *      {@link ManagedPromptCanonContradictionJudge} backed by `'Graph Contradiction Detection'`), with
 *      untrusted data block neutralization, transient retry, and cost-cap enforcement via {@link GraphExtractionCostTracker}.
 *   5. For each confirmed `'contradicts'` verdict, writes a `Proposed` `Contradicts` edge via
 *      {@link CanonicalizeUndirectedEdgeEndpoints}, records a `'Resolve Graph Contradiction'` ledger
 *      proposal (`SamplerStrategy: 'Contradiction Sweep'`), and raises a non-waking human review request.
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogError, RunInEntityTransaction, RunView, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import type { QueryResponse, ScoredRecord, SharedIndexFilterOptions } from '@memberjunction/ai-vectordb';
import {
    CanonicalizeUndirectedEdgeEndpoints,
    FormatNeutralProposalReviewRequestText,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEdgeTypeEntity,
    NormalizeGraphEdgeTypeName,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type ExistingGraphConceptSeed,
    type GraphExtractionSectionInput,
    GraphModelExtractionError,
    type ResolvedGraphOverlayConfig,
    type StageContext,
    TransientGraphModelExtractionError,
} from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { ExtractPromptRunCostUSD, IsTransientModelError, NeutralizeDataBlockMarkers } from '../ManagedPromptConceptSynthesizer.js';
import { AssertPipelineProposerStatus } from '../stages/EntityGraphProposalBridge.js';
import { CreateGraphExtractionCostTracker, type GraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';
import type { IGraphOverlayStore } from '../stages/GraphStage.js';
import type { ExtractionRunState } from '../stages/GraphStageRunState.js';
import { FilterReadableConcepts } from '../stages/GraphStageSectionPersister.js';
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

/** Managed prompt name in `MJ: AI Prompts` used to judge whether two approved concepts contradict each other. */
export const CONTRADICTION_DETECTION_PROMPT_NAME = 'Graph Contradiction Detection';

/** Default top-K nearest vector neighbors retrieved per approved concept (D63, avoids O(N^2) all-pairs). */
export const DEFAULT_CONTRADICTION_SWEEP_TOP_K = 8; // Top-K nearest vector neighbors per concept

/** Default minimum cosine similarity for contradiction candidate retrieval. */
export const DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY = 0.40; // Low enough so opposing policies on the same topic are reliably retrieved

/** Default USD spend ceiling per contradiction sweep invocation. */
export const DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD = 2.0; // Bounds worst-case judge spend on large graphs

/** Default overfetch multiplier so filtering to Approved same-graph neighbors still yields TopK. */
export const DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR = 2; // Compensates for self-match and non-Approved concepts in the index

const DEFAULT_CONTRADICTION_EDGE_WEIGHT = 0.9; // High-priority review signal weight for proposed Contradicts edges
const MAX_TRANSIENT_JUDGE_RETRIES = 2; // Bounded transient retry attempts per candidate pair
const CONCEPT_PAGE_SIZE = 500; // Bounded RunView page size when loading Approved concepts in a graph
const EDGE_PAGE_SIZE = 1000; // Bounded RunView page size when loading existing active Contradicts edges
const SELF_MATCH_TOP_K_OFFSET = 1; // Extra slot requested from vector search to account for self-match

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const CONTRADICTS_EDGE_TYPE_NAME = 'Contradicts';

const ACTIVE_CONTRADICTION_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set(['Approved', 'Provisional', 'Proposed']);

/** Allowed verdict values returned by the contradiction judge model. */
export type CanonContradictionVerdict = 'contradicts' | 'consistent' | 'unrelated';

const VALID_VERDICTS: ReadonlySet<string> = new Set<CanonContradictionVerdict>(['contradicts', 'consistent', 'unrelated']);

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
    PrepareForConcepts?(graphID: string, concepts: readonly CanonContradictionConceptSummary[], contextUser: UserInfo, provider: IMetadataProvider, signal?: AbortSignal): Promise<void>;
    FindNearestNeighbors(query: CanonContradictionNeighborQuery): Promise<readonly CanonContradictionNeighborHit[]>;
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

/** Strictly validated verdict returned by {@link ValidateCanonContradictionPayload}. */
export interface ValidatedCanonContradictionVerdict {
    readonly Verdict: CanonContradictionVerdict;
    readonly Confidence: number;
    readonly Reason: string;
    readonly HigherAuthorityNote?: string;
}

/** Result of {@link ValidateCanonContradictionPayload}. */
export interface CanonContradictionValidationResult {
    readonly Valid: boolean;
    readonly Verdict?: ValidatedCanonContradictionVerdict;
    readonly Error?: string;
}

/** Optional readability-filtering context delegating to {@link FilterReadableConcepts}. */
export interface CanonContradictionReadabilityContext {
    readonly Section: GraphExtractionSectionInput;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Run: ExtractionRunState;
    readonly Store: IGraphOverlayStore;
    readonly StageContext: StageContext;
}

/** Input parameters for {@link RunCanonContradictionSweep}. */
export interface CanonContradictionSweepParams {
    readonly GraphID: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly TopK?: number;
    readonly MinSimilarity?: number;
    readonly OverfetchFactor?: number;
    readonly MaxCostUSD?: number;
    readonly AIConfigurationID?: string | null;
    readonly RequestForUserID?: string | null;
    readonly CostTracker?: GraphExtractionCostTracker;
    readonly SpendKey?: string;
    readonly NeighborFinder?: ICanonContradictionNeighborFinder;
    readonly Judge?: ICanonContradictionJudge;
    readonly ReadabilityContext?: CanonContradictionReadabilityContext;
    readonly Signal?: AbortSignal;
}

/** One confirmed contradiction written by {@link RunCanonContradictionSweep}. */
export interface CanonContradictionMatch {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly Similarity: number;
    readonly Confidence: number;
    readonly Reason: string;
    readonly HigherAuthorityNote?: string;
    readonly EdgeID: string;
    readonly ProposalID: string;
    readonly ApprovalRequestID: string;
}

/** Structured summary returned by {@link RunCanonContradictionSweep}. */
export interface CanonContradictionSweepResult {
    readonly GraphID: string;
    readonly ApprovedConceptCount: number;
    readonly CandidatePairsEvaluated: number;
    readonly AllPairsCount: number;
    readonly SkippedExistingPairs: number;
    readonly ContradictionsFound: number;
    readonly Matches: readonly CanonContradictionMatch[];
    readonly TotalCostUSD: number;
    readonly StoppedByCostCap: boolean;
}

/** Canonical unordered pair key so `(A, B)` and `(B, A)` map identically regardless of UUID order or casing. */
export function BuildCanonicalConceptPairKey(conceptID1: string, conceptID2: string): string {
    const a = NormalizeUUID(conceptID1);
    const b = NormalizeUUID(conceptID2);
    return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Strictly validates untrusted JSON returned by `'Graph Contradiction Detection'`.
 * Enforces `verdict` ∈ `{ contradicts, consistent, unrelated }`, finite `confidence` ∈ `[0, 1]`,
 * non-empty `reason`, and optional string `higherAuthorityNote`.
 */
export function ValidateCanonContradictionPayload(rawPayload: ExtractionRawValue): CanonContradictionValidationResult {
    const parsed = parseRawJudgeObject(rawPayload);
    if (!parsed) return { Valid: false, Error: 'Contradiction judge returned empty or malformed JSON' };

    const verdictRaw = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
    if (!VALID_VERDICTS.has(verdictRaw)) {
        return { Valid: false, Error: `Contradiction judge verdict '${String(parsed.verdict ?? '')}' is invalid` };
    }
    const confidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence) ? parsed.confidence : NaN;
    if (Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
        return { Valid: false, Error: `Contradiction judge confidence must be a finite number in [0, 1], got '${String(parsed.confidence ?? '')}'` };
    }
    const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (reason.length === 0) return { Valid: false, Error: 'Contradiction judge reason must be a non-empty string' };

    let higherAuthorityNote: string | undefined;
    if (parsed.higherAuthorityNote !== undefined && parsed.higherAuthorityNote !== null) {
        if (typeof parsed.higherAuthorityNote !== 'string') {
            return { Valid: false, Error: 'Contradiction judge higherAuthorityNote must be a string when present' };
        }
        const trimmed = parsed.higherAuthorityNote.trim();
        if (trimmed.length > 0) higherAuthorityNote = trimmed;
    }

    return {
        Valid: true,
        Verdict: {
            Verdict: verdictRaw as CanonContradictionVerdict,
            Confidence: confidence,
            Reason: reason,
            ...(higherAuthorityNote ? { HigherAuthorityNote: higherAuthorityNote } : {}),
        },
    };
}

/**
 * Production {@link ICanonContradictionNeighborFinder} backed by Canon's D64 vector space
 * (`CanonVectorStore` + `CanonVectorSyncService`). Never falls back to word matching or all-pairs.
 */
export class CanonVectorContradictionNeighborFinder implements ICanonContradictionNeighborFinder {
    private resolvedConfig: CanonEmbeddingConfigResolved | null = null;
    private canonDoc: ResolvedCanonEntityDocument | null = null;
    private readonly cachedVectorsByConceptID = new UUIDMap<number[]>();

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
            const score = typeof match.score === 'number' && Number.isFinite(match.score) ? match.score : 0;
            if (score < query.MinSimilarity) continue;
            const conceptID = ExtractRecordIDFromVectorMatch(match);
            if (!conceptID || UUIDsEqual(conceptID, query.Concept.ID)) continue;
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

/** Production {@link ICanonContradictionJudge} backed by MJ's managed prompt `'Graph Contradiction Detection'`. */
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

        const params = this.BuildPromptParams(prompt, request);
        const runner = this.CreatePromptRunner();
        let runResult: AIPromptRunResult<ExtractionRawRecord>;
        try {
            runResult = await runner.ExecutePrompt<ExtractionRawRecord>(params);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new TransientGraphModelExtractionError(`Graph contradiction detection prompt threw: ${message}`, { PromptRunID: null });
        }
        if (typeof runner.FlushPendingSaves === 'function') await runner.FlushPendingSaves();
        const promptRunID = runResult.promptRun?.ID ?? null;

        if (!runResult.success) {
            const msg = runResult.errorMessage ?? 'Graph contradiction detection prompt execution failed';
            const spend = runResult.promptRun ? { CostUSD: ExtractPromptRunCostUSD(runResult.promptRun) } : {};
            const failure = `Graph contradiction detection failed: ${msg}`;
            if (IsTransientModelError(runResult.chatResult?.errorInfo?.errorType)) {
                throw new TransientGraphModelExtractionError(failure, { ...spend, PromptRunID: promptRunID });
            }
            throw new GraphModelExtractionError(failure, { ...spend, PromptRunID: promptRunID });
        }

        return {
            RawPayload: runResult.result ?? runResult.rawResult ?? null,
            CostUSD: ExtractPromptRunCostUSD(runResult.promptRun),
            PromptRunID: promptRunID,
            ModelID: runResult.modelInfo?.modelId ?? runResult.promptRun?.ModelID ?? null,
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

interface CandidateContradictionPair {
    readonly Key: string;
    readonly ConceptA: CanonContradictionConceptSummary;
    readonly ConceptB: CanonContradictionConceptSummary;
    readonly Similarity: number;
}

/**
 * Runs a vector-neighbor contradiction sweep across all `Approved` concepts in `params.GraphID`
 * (D37, D63, Frozen Test #8).
 */
export async function RunCanonContradictionSweep(params: CanonContradictionSweepParams): Promise<CanonContradictionSweepResult> {
    const topK = Math.max(1, Math.floor(params.TopK ?? DEFAULT_CONTRADICTION_SWEEP_TOP_K));
    const minSimilarity = params.MinSimilarity ?? DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY;
    const overfetchFactor = Math.max(1, Math.floor(params.OverfetchFactor ?? DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR));
    const maxCostUSD = params.MaxCostUSD ?? DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD;
    const costTracker = params.CostTracker ?? CreateGraphExtractionCostTracker();
    const spendKey = params.SpendKey ?? `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}`;
    const neighborFinder = params.NeighborFinder ?? new CanonVectorContradictionNeighborFinder();
    const judge = params.Judge ?? new ManagedPromptCanonContradictionJudge();

    let approvedConcepts = await loadApprovedGraphConcepts(params.GraphID, params.ContextUser, params.Provider);
    if (params.ReadabilityContext && approvedConcepts.length > 0) {
        approvedConcepts = await filterApprovedConceptsForCallerVisibility(approvedConcepts, params.ReadabilityContext);
    }

    const approvedCount = approvedConcepts.length;
    const allPairsCount = (approvedCount * (approvedCount - 1)) / 2;
    if (approvedCount < 2) {
        return { GraphID: params.GraphID, ApprovedConceptCount: approvedCount, CandidatePairsEvaluated: 0, AllPairsCount: allPairsCount, SkippedExistingPairs: 0, ContradictionsFound: 0, Matches: [], TotalCostUSD: 0, StoppedByCostCap: false };
    }

    const conceptEntityID = params.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID;
    if (!conceptEntityID) throw new Error(`RunCanonContradictionSweep requires '${GRAPH_CONCEPTS_ENTITY}' entity metadata.`);

    const contradictsEdgeTypeID = await resolveContradictsEdgeTypeID(params.GraphID, params.ContextUser, params.Provider);
    const existingPairs = await loadActiveContradictionPairKeys(params.GraphID, contradictsEdgeTypeID, conceptEntityID, params.ContextUser, params.Provider);

    if (typeof neighborFinder.PrepareForConcepts === 'function') {
        await neighborFinder.PrepareForConcepts(params.GraphID, approvedConcepts, params.ContextUser, params.Provider, params.Signal);
    }

    const { CandidatePairs: candidatePairs, SkippedExistingPairs: skippedExistingPairs } = await collectUniqueCandidatePairs({
        GraphID: params.GraphID,
        ApprovedConcepts: approvedConcepts,
        ExistingPairs: existingPairs,
        NeighborFinder: neighborFinder,
        TopK: topK,
        MinSimilarity: minSimilarity,
        OverfetchFactor: overfetchFactor,
        ContextUser: params.ContextUser,
        Provider: params.Provider,
        Signal: params.Signal,
    });

    const matches: CanonContradictionMatch[] = [];
    let evaluatedCount = 0;
    let totalCostUSD = 0;
    let stoppedByCostCap = false;

    for (const pair of candidatePairs) {
        if (params.Signal?.aborted) break;
        if (costTracker.IsCostUnknown?.(spendKey) || costTracker.GetSpend(spendKey) >= maxCostUSD) {
            stoppedByCostCap = true;
            break;
        }

        const outcome = await judgeCandidatePairWithRetry({
            GraphID: params.GraphID,
            Pair: pair,
            Judge: judge,
            AIConfigurationID: params.AIConfigurationID,
            CostTracker: costTracker,
            SpendKey: spendKey,
            MaxCostUSD: maxCostUSD,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
            Signal: params.Signal,
        });
        totalCostUSD = Number((totalCostUSD + outcome.SpendUSD).toFixed(6));

        if (outcome.StoppedByCostCap) {
            stoppedByCostCap = true;
            break;
        }
        if (!outcome.Verdict) continue;

        evaluatedCount++;
        if (outcome.Verdict.Verdict === 'contradicts') {
            matches.push(await persistProposedContradiction({
                GraphID: params.GraphID,
                ConceptEntityID: conceptEntityID,
                ContradictsEdgeTypeID: contradictsEdgeTypeID,
                Pair: pair,
                Verdict: outcome.Verdict,
                ProposingModelID: outcome.ModelID ?? null,
                RequestForUserID: params.RequestForUserID ?? null,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
            }));
        }

        if (costTracker.IsCostUnknown?.(spendKey) || costTracker.GetSpend(spendKey) >= maxCostUSD) {
            stoppedByCostCap = true;
            break;
        }
    }

    return {
        GraphID: params.GraphID,
        ApprovedConceptCount: approvedCount,
        CandidatePairsEvaluated: evaluatedCount,
        AllPairsCount: allPairsCount,
        SkippedExistingPairs: skippedExistingPairs,
        ContradictionsFound: matches.length,
        Matches: matches,
        TotalCostUSD: totalCostUSD,
        StoppedByCostCap: stoppedByCostCap,
    };
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

type ApprovedConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'ConceptType' | 'ConceptTypeID' | 'Description' | 'Specification' | 'AuthorityTier' | 'AuthorityTierID' | 'Synonyms' | 'Status'>;

async function loadApprovedGraphConcepts(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<CanonContradictionConceptSummary[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const results: CanonContradictionConceptSummary[] = [];
    const seen = new UUIDSet();
    for (let startRow = 0; ; startRow += CONCEPT_PAGE_SIZE) {
        const res = await rv.RunView<ApprovedConceptRow>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'ConceptType', 'ConceptTypeID', 'Description', 'Specification', 'AuthorityTier', 'AuthorityTierID', 'Synonyms', 'Status'],
                ExtraFilter: WhereEqual({ GraphID: graphID, Status: 'Approved' }),
                OrderBy: 'ID ASC',
                StartRow: startRow,
                MaxRows: CONCEPT_PAGE_SIZE,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `RunCanonContradictionSweep failed loading Approved concepts for graph '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const page = res.Results ?? [];
        for (const row of page) {
            if (row.Status !== 'Approved' || !UUIDsEqual(row.GraphID, graphID) || seen.Has(row.ID)) continue;
            seen.Add(row.ID);
            results.push({
                ID: row.ID,
                GraphID: row.GraphID,
                Name: row.Name,
                ConceptType: row.ConceptType ?? 'Term',
                ConceptTypeID: row.ConceptTypeID ?? null,
                Description: row.Description ?? null,
                Specification: row.Specification ?? null,
                AuthorityTier: row.AuthorityTier ?? null,
                AuthorityTierID: row.AuthorityTierID ?? null,
                Synonyms: parseSynonymsJson(row.Synonyms),
                Status: row.Status,
            });
        }
        if (page.length < CONCEPT_PAGE_SIZE) return results;
    }
}

async function filterApprovedConceptsForCallerVisibility(
    concepts: readonly CanonContradictionConceptSummary[],
    readability: CanonContradictionReadabilityContext,
): Promise<CanonContradictionConceptSummary[]> {
    const seeds: ExistingGraphConceptSeed[] = concepts.map((c) => ({
        ConceptID: c.ID,
        Name: c.Name,
        ConceptType: c.ConceptType,
        Synonyms: [...c.Synonyms],
        Description: c.Description,
        Specification: c.Specification,
        Status: c.Status,
    }));
    const readableSeeds = await FilterReadableConcepts(readability.Section, seeds, readability.OverlayConfig, readability.Run, readability.Store, readability.StageContext);
    const readableIDs = new UUIDSet(readableSeeds.map((s) => s.ConceptID));
    return concepts.filter((c) => readableIDs.Has(c.ID));
}

async function resolveContradictsEdgeTypeID(graphID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'GraphID' | 'AllowStored'>>(
        { EntityName: GRAPH_EDGE_TYPES_ENTITY, Fields: ['ID', 'Name', 'GraphID', 'AllowStored'], ResultType: 'simple' },
        contextUser,
    );
    if (!res.Success) {
        const msg = `RunCanonContradictionSweep failed loading '${GRAPH_EDGE_TYPES_ENTITY}': ${res.ErrorMessage}`;
        LogError(msg);
        throw new Error(msg);
    }
    const targetName = NormalizeGraphEdgeTypeName(CONTRADICTS_EDGE_TYPE_NAME);
    const matching = (res.Results ?? []).filter(
        (r) => r.AllowStored !== false && NormalizeGraphEdgeTypeName(r.Name) === targetName && (!r.GraphID || UUIDsEqual(r.GraphID, graphID)),
    );
    const resolved = matching.find((r) => Boolean(r.GraphID && UUIDsEqual(r.GraphID, graphID))) ?? matching[0];
    if (!resolved) throw new Error(`RunCanonContradictionSweep could not find stored edge type '${CONTRADICTS_EDGE_TYPE_NAME}'.`);
    return resolved.ID;
}

type ContradictionEdgeRow = Pick<MJGraphEdgeEntity, 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'>;

async function loadActiveContradictionPairKeys(
    graphID: string,
    contradictsEdgeTypeID: string,
    conceptEntityID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<string>> {
    const rv = RunView.FromMetadataProvider(provider);
    const pairKeys = new Set<string>();
    const filter = WhereEqual({ GraphID: graphID, EdgeTypeID: contradictsEdgeTypeID, SourceEntityID: conceptEntityID, TargetEntityID: conceptEntityID });
    for (let startRow = 0; ; startRow += EDGE_PAGE_SIZE) {
        const res = await rv.RunView<ContradictionEdgeRow>(
            { EntityName: GRAPH_EDGES_ENTITY, Fields: ['SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', 'Status'], ExtraFilter: filter, OrderBy: 'ID ASC', StartRow: startRow, MaxRows: EDGE_PAGE_SIZE, ResultType: 'simple', BypassCache: true },
            contextUser,
        );
        if (!res.Success) {
            const msg = `RunCanonContradictionSweep failed reading existing Contradicts edges for graph '${graphID}': ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const page = res.Results ?? [];
        for (const row of page) {
            if (!ACTIVE_CONTRADICTION_EDGE_STATUSES.has(row.Status)) continue;
            if (!UUIDsEqual(row.SourceEntityID, conceptEntityID) || !UUIDsEqual(row.TargetEntityID, conceptEntityID)) continue;
            if (row.SourceRecordID && row.TargetRecordID) {
                pairKeys.add(BuildCanonicalConceptPairKey(row.SourceRecordID, row.TargetRecordID));
            }
        }
        if (page.length < EDGE_PAGE_SIZE) return pairKeys;
    }
}

async function collectUniqueCandidatePairs(params: {
    readonly GraphID: string;
    readonly ApprovedConcepts: readonly CanonContradictionConceptSummary[];
    readonly ExistingPairs: ReadonlySet<string>;
    readonly NeighborFinder: ICanonContradictionNeighborFinder;
    readonly TopK: number;
    readonly MinSimilarity: number;
    readonly OverfetchFactor: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}): Promise<{ readonly CandidatePairs: CandidateContradictionPair[]; readonly SkippedExistingPairs: number }> {
    const approvedByID = new UUIDMap<CanonContradictionConceptSummary>(params.ApprovedConcepts.map((c) => [c.ID, c] as const));
    const pairByKey = new Map<string, CandidateContradictionPair>();
    const skippedExistingKeys = new Set<string>();

    for (const concept of params.ApprovedConcepts) {
        if (params.Signal?.aborted) break;
        const rawHits = await params.NeighborFinder.FindNearestNeighbors({
            GraphID: params.GraphID,
            Concept: concept,
            TopK: params.TopK,
            MinSimilarity: params.MinSimilarity,
            OverfetchFactor: params.OverfetchFactor,
            ContextUser: params.ContextUser,
            Provider: params.Provider,
            Signal: params.Signal,
        });

        let acceptedForConcept = 0;
        for (const hit of rawHits) {
            if (acceptedForConcept >= params.TopK) break;
            if (!Number.isFinite(hit.Similarity) || hit.Similarity < params.MinSimilarity || UUIDsEqual(hit.ConceptID, concept.ID)) continue;
            const neighbor = approvedByID.Get(hit.ConceptID);
            if (!neighbor) continue;
            acceptedForConcept++;

            const pairKey = BuildCanonicalConceptPairKey(concept.ID, neighbor.ID);
            if (params.ExistingPairs.has(pairKey)) {
                skippedExistingKeys.add(pairKey);
                continue;
            }
            const [first, second] = NormalizeUUID(concept.ID) <= NormalizeUUID(neighbor.ID) ? [concept, neighbor] : [neighbor, concept];
            const prev = pairByKey.get(pairKey);
            if (!prev || hit.Similarity > prev.Similarity) {
                pairByKey.set(pairKey, { Key: pairKey, ConceptA: first, ConceptB: second, Similarity: hit.Similarity });
            }
        }
    }

    const candidatePairs = Array.from(pairByKey.values()).sort((a, b) => b.Similarity - a.Similarity || a.Key.localeCompare(b.Key));
    return { CandidatePairs: candidatePairs, SkippedExistingPairs: skippedExistingKeys.size };
}

interface JudgePairOutcome {
    readonly Verdict: ValidatedCanonContradictionVerdict | null;
    readonly SpendUSD: number;
    readonly StoppedByCostCap: boolean;
    readonly ModelID?: string | null;
}

async function judgeCandidatePairWithRetry(params: {
    readonly GraphID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Judge: ICanonContradictionJudge;
    readonly AIConfigurationID?: string | null;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly MaxCostUSD: number;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal?: AbortSignal;
}): Promise<JudgePairOutcome> {
    let spendUSD = 0;
    for (let attempt = 0; attempt <= MAX_TRANSIENT_JUDGE_RETRIES; attempt++) {
        if (params.Signal?.aborted) return { Verdict: null, SpendUSD: spendUSD, StoppedByCostCap: false };
        if (params.CostTracker.IsCostUnknown?.(params.SpendKey) || params.CostTracker.GetSpend(params.SpendKey) >= params.MaxCostUSD) {
            return { Verdict: null, SpendUSD: spendUSD, StoppedByCostCap: true };
        }

        let response: CanonContradictionJudgeResponse;
        try {
            response = await params.Judge.JudgePair({
                GraphID: params.GraphID,
                ConceptA: params.Pair.ConceptA,
                ConceptB: params.Pair.ConceptB,
                Similarity: params.Pair.Similarity,
                AIConfigurationID: params.AIConfigurationID,
                ContextUser: params.ContextUser,
                Provider: params.Provider,
                Signal: params.Signal,
            });
        } catch (err) {
            if (err instanceof GraphModelExtractionError || err instanceof TransientGraphModelExtractionError) {
                if (err.CostUSD !== undefined || err.PromptRunID !== null) {
                    const recorded = recordJudgeSpend(err.CostUSD, params.CostTracker, params.SpendKey);
                    spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));
                    if (recorded.CostUnknown) return { Verdict: null, SpendUSD: spendUSD, StoppedByCostCap: true };
                }
            }
            if (err instanceof TransientGraphModelExtractionError && attempt < MAX_TRANSIENT_JUDGE_RETRIES) continue;
            throw err;
        }

        const recorded = recordJudgeSpend(response.CostUSD, params.CostTracker, params.SpendKey);
        spendUSD = Number((spendUSD + recorded.DeltaUSD).toFixed(6));

        const validated = ValidateCanonContradictionPayload(response.RawPayload);
        if (!validated.Valid || !validated.Verdict) {
            throw new GraphModelExtractionError(
                `Contradiction judge returned invalid payload for pair (${params.Pair.ConceptA.ID}, ${params.Pair.ConceptB.ID}): ${validated.Error ?? 'invalid JSON'}`,
                { PromptRunID: response.PromptRunID },
            );
        }
        return { Verdict: validated.Verdict, SpendUSD: spendUSD, StoppedByCostCap: recorded.CostUnknown, ModelID: response.ModelID ?? null };
    }
    return { Verdict: null, SpendUSD: spendUSD, StoppedByCostCap: false };
}

function recordJudgeSpend(
    costUSD: number | null | undefined,
    costTracker: GraphExtractionCostTracker,
    spendKey: string,
): { readonly DeltaUSD: number; readonly CostUnknown: boolean } {
    if (costUSD === null || costUSD === undefined || !Number.isFinite(costUSD) || costUSD < 0) {
        costTracker.MarkCostUnknown?.(spendKey);
        return { DeltaUSD: 0, CostUnknown: true };
    }
    costTracker.AddSpend(spendKey, costUSD);
    return { DeltaUSD: costUSD, CostUnknown: false };
}

async function persistProposedContradiction(params: {
    readonly GraphID: string;
    readonly ConceptEntityID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Verdict: ValidatedCanonContradictionVerdict;
    readonly ProposingModelID?: string | null;
    readonly RequestForUserID: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<CanonContradictionMatch> {
    if (!HasProposalLedgerEntity(params.Provider)) {
        throw new Error(`RunCanonContradictionSweep requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write an unlinked Contradicts edge.`);
    }

    const endpoints = CanonicalizeUndirectedEdgeEndpoints(params.ConceptEntityID, params.Pair.ConceptA.ID, params.ConceptEntityID, params.Pair.ConceptB.ID);
    const sourceConcept = UUIDsEqual(endpoints.SourceRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;
    const targetConcept = UUIDsEqual(endpoints.TargetRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;

    // Finding 756: contradiction-sweep proposals are model-authored and MUST carry a non-empty ProposingModelID
    // so D33/A7 model separation is always enforced on the review path.
    const proposingModelId = params.ProposingModelID?.trim() ?? '';
    if (proposingModelId.length === 0) {
        throw new Error(
            `RunCanonContradictionSweep: contradiction judge did not report ModelID for pair ('${sourceConcept.ID}', '${targetConcept.ID}'); refusing to record proposal without ProposingModelID (Finding 756).`,
        );
    }

    const similarityRounded = Number(params.Pair.Similarity.toFixed(4));
    const edgeStatus: MJGraphEdgeEntity['Status'] = 'Proposed';
    AssertPipelineProposerStatus(edgeStatus, 'RunCanonContradictionSweep');

    return RunInEntityTransaction(toTransactableProvider(params.Provider), async () => {
        const edge = await params.Provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, params.ContextUser);
        edge.NewRecord();
        edge.GraphID = params.GraphID;
        edge.EdgeTypeID = params.ContradictsEdgeTypeID;
        edge.SourceEntityID = endpoints.SourceEntityID;
        edge.SourceRecordID = endpoints.SourceRecordID;
        edge.TargetEntityID = endpoints.TargetEntityID;
        edge.TargetRecordID = endpoints.TargetRecordID;
        edge.Weight = DEFAULT_CONTRADICTION_EDGE_WEIGHT;
        edge.Confidence = params.Verdict.Confidence;
        edge.Origin = 'Inferred';
        edge.Status = edgeStatus;
        edge.Description = params.Verdict.Reason;
        edge.Attributes = JSON.stringify({
            similarity: similarityRounded,
            ...(params.Verdict.HigherAuthorityNote ? { higherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
        });

        if (!(await edge.Save())) {
            const msg = `RunCanonContradictionSweep failed saving Proposed Contradicts edge between '${sourceConcept.ID}' and '${targetConcept.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }

        const rationale = [
            `Vector-neighbor contradiction sweep detected a conflict between Approved concepts (similarity ${similarityRounded}, confidence ${params.Verdict.Confidence.toFixed(2)}).`,
            ...(params.Verdict.HigherAuthorityNote ? [`Authority note: ${params.Verdict.HigherAuthorityNote}`] : []),
        ].join(' ');

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Resolve Graph Contradiction',
                SamplerStrategy: 'Contradiction Sweep',
                GraphID: params.GraphID,
                Title: `Contradicts: ${sourceConcept.Name} <-> ${targetConcept.Name}`,
                Claim: params.Verdict.Reason,
                Rationale: rationale,
                ProblemKey: `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}:${NormalizeUUID(endpoints.SourceRecordID)}:${NormalizeUUID(endpoints.TargetRecordID)}`,
                SourceTrustCeiling: 'Approved Canon',
                ProposingModelID: proposingModelId,
                AppliedGraphEdgeID: edge.ID,
                ProposedPayload: {
                    proposalKind: 'ResolveGraphContradiction',
                    graphId: params.GraphID,
                    edgeId: edge.ID,
                    edgeTypeId: params.ContradictsEdgeTypeID,
                    edgeTypeName: CONTRADICTS_EDGE_TYPE_NAME,
                    sourceEntityId: endpoints.SourceEntityID,
                    sourceRecordId: endpoints.SourceRecordID,
                    targetEntityId: endpoints.TargetEntityID,
                    targetRecordId: endpoints.TargetRecordID,
                    weight: edge.Weight,
                    confidence: params.Verdict.Confidence,
                    similarity: similarityRounded,
                    description: params.Verdict.Reason,
                    ...(params.Verdict.HigherAuthorityNote ? { higherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
                },
                Sources: [
                    { Kind: 'GraphConcept', GraphConceptID: sourceConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                    { Kind: 'GraphConcept', GraphConceptID: targetConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Resolve Graph Contradiction', GraphID: params.GraphID, EdgeID: edge.ID }),
                    RequestForUserID: params.RequestForUserID,
                },
            },
            params.ContextUser,
            params.Provider,
        );

        if (!recorded.ApprovalRequestID) {
            throw new Error(`RunCanonContradictionSweep expected a human review request (ApprovalRequestID) for contradiction proposal '${recorded.ProposalID}'.`);
        }

        return {
            ConceptAID: sourceConcept.ID,
            ConceptBID: targetConcept.ID,
            Similarity: params.Pair.Similarity,
            Confidence: params.Verdict.Confidence,
            Reason: params.Verdict.Reason,
            ...(params.Verdict.HigherAuthorityNote ? { HigherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
            EdgeID: edge.ID,
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
        };
    });
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

function parseSynonymsJson(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) return [];
    const parsed = SafeJSONParse<string[]>(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()) : [];
}

function parseRawJudgeObject(raw: ExtractionRawValue): Record<string, ExtractionRawValue> | null {
    if (raw == null) return null;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length === 0) return null;
        let stripped = trimmed;
        if (stripped.startsWith('```')) {
            const firstNewline = stripped.indexOf('\n');
            stripped = (firstNewline >= 0 ? stripped.slice(firstNewline + 1) : stripped.slice(3)).trimStart();
        }
        if (stripped.endsWith('```')) stripped = stripped.slice(0, -3).trimEnd();
        const parsed = SafeJSONParse<Record<string, ExtractionRawValue>>(stripped);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, ExtractionRawValue>) : null;
}

function extractVectorMatches(data: QueryResponse | ScoredRecord[] | object | null | undefined): ScoredRecord[] {
    if (!data || typeof data !== 'object') return [];
    const resp = data as Partial<QueryResponse>;
    if (Array.isArray(resp.matches)) return resp.matches;
    return Array.isArray(data) ? (data as ScoredRecord[]) : [];
}
