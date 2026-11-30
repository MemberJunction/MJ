/**
 * @fileoverview Committed Canon Wave 1b Slice 6.1 Controlled A/B Semantic Matching Eval Rig (Finding 143).
 *
 * Replays ONE identical section-level extraction (`RawModelOutputs` from the committed tier baseline,
 * or one live extraction with `--live-extract`) through `GraphStage` twice:
 *   - Condition A (`BeforeMatchingOff`): `CanonVectorAdapter: undefined` (exact-name persistence only)
 *   - Condition B (`AfterMatchingOn`): LIVE Canon embedding model + LIVE `Graph Concept Resolution` matcher
 *
 * Scores both conditions with identical `ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions']`,
 * stores full D49 judged precision snapshots (verdicts, 20% human audit indices, concept/edge split)
 * for BOTH conditions, and verifies `0`-call cached Run 2 + uncached Run 2 semantic deduplication.
 *
 * Usage:
 *   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-slice61-eval.ts [--tier=DRAFT|STRONG] [--live-extract]
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import { STRUCTURAL_TEXT_SEGMENTER_KEY } from '@memberjunction/ai-segmentation';
import {
    WorkingRecord, WorkingRecordIdentity,
    type ExistingGraphConceptSeed, type ExtractSectionConceptsRequest, type ExtractSectionConceptsResult,
    type GraphAuthorityTierDescriptor, type GraphConceptTypeDescriptor, type GraphExtractionEdgeTypeRule,
    type GraphTypeDescriptor, type IGraphModelExtractor, type ModelResolutionCheckResult,
    type SchemaGroundingTarget, type StageContext, type SynthesizedGraphConcept, type SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import {
    AssertNoEphemeralConceptIDsInDocuments, CosineSimilarity, DEFAULT_CANON_VECTOR_SETTINGS,
    DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER, DeterministicMarkdownKeywordClassifier, EPHEMERAL_CONCEPT_ID_PREFIX,
    EvaluateExtractionPrecisionWithJudge, GRAPH_STAGE, GraphStage, KNOWN_GRAPH_EDGE_TYPES,
    ManagedPromptConceptResolutionModel, PROPOSED_SYNONYM_ATTRIBUTE_KEY, REAL_DOCS_GOLD_CORPUS,
    RenderConceptEmbeddingText, ResolveCanonEvalTargets, ResolveExtractionJudgeConfig, ResolveExtractionTierConfig,
    RoundEvaluationMetric, RunRealPipelineExtraction, ScoreGoldSetExtraction, SegmentStage, TagStage,
    VerifyJudgedPrecisionSnapshot,
    type CandidateDocumentExtraction, type CandidateExtractionSet, type ConceptResolutionModelRequest,
    type ConceptResolutionModelResponse, type ExtractedConcept, type ExtractedEdge, type ExtractionModelTier,
    type GoldSetScorerOptions, type GraphStageExecutionSummary, type GraphStageUpsertStatus,
    type ICanonVectorPipelineAdapter, type IConceptResolutionModel, type IGraphOverlayStore,
    type ModelTierBaselineSnapshot, type RawDocumentExtractionOutput, type RawSectionExtractionOutput,
    type RealPipelineGoldDocument, type ScoredConceptCandidate,
} from '@memberjunction/content-pipeline';
import { BootstrapAI } from './lib/ai-bootstrap';

interface CliOptions {
    readonly Tier: ExtractionModelTier;
    readonly LiveExtract: boolean;
    readonly MaxConceptsPerDoc: number;
    readonly MaxEdgesPerDoc: number;
    readonly SampleSeed: string | undefined;
}

interface StoredConceptRow {
    Seed: ExistingGraphConceptSeed;
    Vector: number[];
}

interface StoredEdgeRow {
    readonly SourceID: string;
    readonly EdgeTypeName: string;
    readonly TargetID: string;
    readonly Status: GraphStageUpsertStatus;
    readonly Origin: NonNullable<SynthesizedGraphEdge['Origin']>;
    readonly Attributes?: SynthesizedGraphEdge['Attributes'];
}

interface MatcherTelemetry {
    Calls: number;
    SameCount: number;
    BroaderCount: number;
    NarrowerCount: number;
    DistinctCount: number;
    ConflictsCount: number;
    ProposedSynonymCount: number;
}

interface DocConditionResult {
    readonly Candidate: CandidateDocumentExtraction;
    readonly RawSynthesizedCount: number;
    readonly UniquePersistedConceptCount: number;
    readonly EmbeddingCallCount: number;
    readonly Matcher: MatcherTelemetry;
}

interface ParsedMatcherPayload {
    readonly decision?: string;
}

const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root
const DOC_CONCURRENCY = 5; // Bounded concurrency across gold-set documents during live matching
const DEFAULT_MAX_CONCEPTS_PER_DOC = 5; // 5 concepts * 10 docs = 50 sampled concepts for D49 judge
const DEFAULT_MAX_EDGES_PER_DOC = 5; // 5 semantic edges * 10 docs = 50 sampled edges for D49 judge
const DEFAULT_PRIORITY_FALLBACK = 999; // Sort fallback placing unprioritized prompt-model rows last
const COST_ROUNDING_SCALE = 1_000_000; // 6 decimal places for sub-cent LLM spend accounting
const IDEMPOTENCY_DOC_ID = 'real-doc-03-ai-usage-cost-analytics'; // Concise gold guide with concepts and edges
const EVAL_SCORER_OPTIONS: GoldSetScorerOptions = { ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'] };
const SLICE61_GRAPH_ID = 'canon-slice61-controlled-ab-graph';

const EVAL_CANON_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'canon-eval-graph-type',
    Name: 'Canon',
    IsCanon: true,
    Rank: 10, // Primary Canon graph rank
    DefaultAuthorityTierID: 'gat-sop',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'full-canon',
};

const EVAL_CONCEPT_TYPES: readonly GraphConceptTypeDescriptor[] = [
    { ID: 'gct-policy', Name: 'Policy', Rank: 10 }, // Rank 1: Policy
    { ID: 'gct-metric', Name: 'Metric', Rank: 20 }, // Rank 2: Metric
    { ID: 'gct-process', Name: 'Process', Rank: 30 }, // Rank 3: Process
    { ID: 'gct-role', Name: 'Role', Rank: 40 }, // Rank 4: Role
    { ID: 'gct-domain', Name: 'Domain', Rank: 50 }, // Rank 5: Domain
    { ID: 'gct-term', Name: 'Term', Rank: 60 }, // Rank 6: Term (default)
];

const EVAL_AUTHORITY_TIERS: readonly GraphAuthorityTierDescriptor[] = [
    { ID: 'gat-bylaws', Name: 'Bylaws', Rank: 100 }, // Highest organizational authority
    { ID: 'gat-board', Name: 'BoardPolicy', Rank: 80 }, // Board-level authority
    { ID: 'gat-sop', Name: 'ExecutiveSOP', Rank: 60 }, // Executive SOP authority
    { ID: 'gat-dept', Name: 'DepartmentPractice', Rank: 40 }, // Department practice authority
    { ID: 'gat-ref', Name: 'Reference', Rank: 20 }, // Reference documentation authority
    { ID: 'gat-inferred', Name: 'Inferred', Rank: 10 }, // Lowest inferred authority
];

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'RealDocsGoldCorpus.ts');
    for (let i = 0; i < MAX_REPO_SEARCH_DEPTH; i++) {
        if (existsSync(join(dir, sentinel))) return dir;
        dir = resolve(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

/** TOCTOU-free UTF-8 file read returning `null` only on `ENOENT` (CodeQL file-race fix). */
function tryReadFileUtf8(filePath: string): string | null {
    try {
        return readFileSync(filePath, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw err;
    }
}

/** Deterministic uppercase RFC-4122-shaped UUID derived from a stable key. */
function deterministicUuidFromKey(key: string): string {
    const hex = createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32).toUpperCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function parseNonNegativeInt(raw: string, flagName: string): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid integer value '${raw}' for ${flagName}`);
    return parsed;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
    let tier: ExtractionModelTier = 'DRAFT';
    let liveExtract = false;
    let maxConceptsPerDoc = DEFAULT_MAX_CONCEPTS_PER_DOC;
    let maxEdgesPerDoc = DEFAULT_MAX_EDGES_PER_DOC;
    let sampleSeed: string | undefined;

    for (const arg of argv) {
        if (arg === '--live-extract') {
            liveExtract = true;
        } else if (arg.startsWith('--tier=')) {
            const val = arg.slice('--tier='.length).toUpperCase();
            if (val !== 'DRAFT' && val !== 'STRONG') throw new Error(`Unsupported --tier='${val}'. Expected DRAFT or STRONG.`);
            tier = val;
        } else if (arg.startsWith('--max-concepts-per-doc=')) {
            maxConceptsPerDoc = parseNonNegativeInt(arg.slice('--max-concepts-per-doc='.length), '--max-concepts-per-doc');
        } else if (arg.startsWith('--max-edges-per-doc=')) {
            maxEdgesPerDoc = parseNonNegativeInt(arg.slice('--max-edges-per-doc='.length), '--max-edges-per-doc');
        } else if (arg.startsWith('--sample-seed=')) {
            sampleSeed = arg.slice('--sample-seed='.length);
        } else {
            throw new Error(`Unrecognized argument '${arg}'`);
        }
    }
    return { Tier: tier, LiveExtract: liveExtract, MaxConceptsPerDoc: maxConceptsPerDoc, MaxEdgesPerDoc: maxEdgesPerDoc, SampleSeed: sampleSeed };
}

function roundUsd(value: number): number {
    return Math.round(value * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE;
}

function emptyMatcherTelemetry(): MatcherTelemetry {
    return { Calls: 0, SameCount: 0, BroaderCount: 0, NarrowerCount: 0, DistinctCount: 0, ConflictsCount: 0, ProposedSynonymCount: 0 };
}

class InMemoryVectorOverlayStore implements IGraphOverlayStore {
    public readonly ConceptsByID = new UUIDMap<StoredConceptRow>();
    public readonly Edges: StoredEdgeRow[] = [];
    public readonly GroundingTargets: readonly SchemaGroundingTarget[];
    public readonly GroundingVectors = new Map<string, number[]>();
    public SectionHashes: Record<string, string> = {};

    public constructor(groundingTargets: readonly SchemaGroundingTarget[]) {
        this.GroundingTargets = groundingTargets;
    }

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> { return [...this.ConceptsByID.Values()].map((r) => r.Seed); }
    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> { return [...this.GroundingTargets]; }
    public async LoadEdgeTypeRules(): Promise<GraphExtractionEdgeTypeRule[]> { return [...KNOWN_GRAPH_EDGE_TYPES]; }
    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> { return [...EVAL_CONCEPT_TYPES]; }
    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> { return [...EVAL_AUTHORITY_TIERS]; }
    public async LoadGraphType(): Promise<GraphTypeDescriptor | null> { return EVAL_CANON_GRAPH_TYPE; }
    public async LoadExtractionSectionHashes(): Promise<Record<string, string>> { return { ...this.SectionHashes }; }
    public async SaveExtractionSectionHashes(_i: string, _g: string, hashes: Readonly<Record<string, string>>): Promise<void> { this.SectionHashes = { ...hashes }; }
    public async FilterConceptsReadableByItemReaders(_g: string, _c: boolean, _i: string, concepts: readonly ExistingGraphConceptSeed[]): Promise<ExistingGraphConceptSeed[]> { return [...concepts]; }

    public async LoadConceptsByIDs(_graphID: string, conceptIDs: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new UUIDSet(conceptIDs);
        return [...this.ConceptsByID.Values()].filter((r) => wanted.Has(r.Seed.ConceptID)).map((r) => r.Seed);
    }

    public async LookupConceptsByNames(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()));
        return [...this.ConceptsByID.Values()].filter((r) => wanted.has(r.Seed.Name.trim().toLowerCase())).map((r) => r.Seed);
    }

    public async UpsertConcept(_graphID: string, concept: SynthesizedGraphConcept, status: GraphStageUpsertStatus): Promise<string> {
        if (concept.ExistingConceptID) return concept.ExistingConceptID;
        const normalizedName = concept.Name.trim().toLowerCase();
        for (const row of this.ConceptsByID.Values()) {
            if (row.Seed.Name.trim().toLowerCase() === normalizedName) return row.Seed.ConceptID;
        }
        const id = randomUUID().toUpperCase();
        const seed: ExistingGraphConceptSeed = {
            ConceptID: id,
            Name: concept.Name,
            ConceptType: concept.ConceptType,
            ConceptTypeID: concept.ConceptTypeID,
            Status: status,
            Synonyms: [...concept.Synonyms],
            AuthorityTier: concept.AuthorityTier ?? undefined,
            AuthorityTierID: concept.AuthorityTierID,
            Description: concept.Description,
            Specification: concept.Specification,
        };
        this.ConceptsByID.Set(id, { Seed: seed, Vector: [] });
        return id;
    }

    public async UpsertEdges(
        _graphID: string,
        _conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
    ): Promise<number> {
        for (const e of edges) {
            this.Edges.push({
                SourceID: e.SourceRecordID,
                EdgeTypeName: e.EdgeTypeName,
                TargetID: e.TargetRecordID,
                Status: status,
                Origin: e.Origin ?? 'Inferred',
                ...(e.Attributes ? { Attributes: e.Attributes } : {}),
            });
        }
        return edges.length;
    }
}

class CountingConceptResolutionModel implements IConceptResolutionModel {
    private readonly inner = new ManagedPromptConceptResolutionModel();
    public readonly Telemetry: MatcherTelemetry = emptyMatcherTelemetry();

    public async ResolveConcept(request: ConceptResolutionModelRequest): Promise<ConceptResolutionModelResponse> {
        this.Telemetry.Calls++;
        const res = await this.inner.ResolveConcept(request);
        const parsed =
            typeof res.RawPayload === 'string'
                ? SafeJSONParse<ParsedMatcherPayload>(res.RawPayload)
                : (res.RawPayload as ParsedMatcherPayload | null);
        const decision = typeof parsed?.decision === 'string' ? parsed.decision.trim().toLowerCase() : '';
        if (decision === 'same') this.Telemetry.SameCount++;
        else if (decision === 'broader') this.Telemetry.BroaderCount++;
        else if (decision === 'narrower') this.Telemetry.NarrowerCount++;
        else if (decision === 'distinct') this.Telemetry.DistinctCount++;
        else if (decision === 'conflicts') this.Telemetry.ConflictsCount++;
        return res;
    }
}

/**
 * Replays ONE recorded document extraction (`RawDocumentExtractionOutput`) identically into both
 * Condition A (`MatchingOff`) and Condition B (`MatchingOn`), stripping previously-bound
 * `ExistingConceptID`s and rewriting provenance/ephemeral endpoints so both conditions resolve freshly.
 */
class ReplayRecordedSectionsExtractor implements IGraphModelExtractor {
    private readonly sectionsByID: ReadonlyMap<string, RawSectionExtractionOutput>;
    private readonly sectionsByIndex: readonly RawSectionExtractionOutput[];
    private readonly ephemeralNameByLowerID: ReadonlyMap<string, string>;

    public constructor(doc: RealPipelineGoldDocument, rawDoc: RawDocumentExtractionOutput) {
        this.sectionsByIndex = rawDoc.Sections;
        this.sectionsByID = new Map(rawDoc.Sections.map((s) => [s.SectionID, s]));
        const ephemeralMap = new Map<string, string>();
        const registerName = (name: string): void => {
            ephemeralMap.set(name.toLowerCase().replace(/\s+/g, '-'), name);
        };
        for (const existing of doc.ExistingConcepts ?? []) registerName(existing.Name);
        for (const sec of rawDoc.Sections) {
            for (const c of sec.Concepts) {
                registerName(c.Name);
                if (c.ExistingConceptID?.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                    ephemeralMap.set(c.ExistingConceptID.toLowerCase(), c.Name);
                }
            }
        }
        this.ephemeralNameByLowerID = ephemeralMap;
    }

    public async CanResolveModel(): Promise<ModelResolutionCheckResult> {
        return { Resolved: true };
    }

    public async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        const rawSec = this.sectionsByID.get(request.Section.SectionID) ?? this.sectionsByIndex[request.Section.Sequence];
        if (!rawSec) {
            throw new Error(`ReplayRecordedSectionsExtractor missing section '${request.Section.SectionID}' (seq=${request.Section.Sequence})`);
        }
        const strippedConcepts: SynthesizedGraphConcept[] = rawSec.Concepts.map((c) => {
            const { ExistingConceptID: _id, ExistingStatus: _st, ...rest } = c;
            return { ...rest };
        });
        const rewriteEndpointID = (entityName: string, recordID: string): string => {
            const lowerEntity = entityName.trim().toLowerCase();
            if (lowerEntity === 'mj: content items') return request.Section.ContentItemID;
            if (lowerEntity === 'mj: content item chunks') return request.Section.SectionID;
            if (lowerEntity === 'mj: graph concepts' && recordID.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                const exact = this.ephemeralNameByLowerID.get(recordID.toLowerCase());
                if (exact) return `concept:${exact}`;
                const lastColon = recordID.lastIndexOf(':');
                const fromSlug = lastColon >= 0 ? this.ephemeralNameByLowerID.get(recordID.slice(lastColon + 1).toLowerCase()) : undefined;
                if (fromSlug) return `concept:${fromSlug}`;
            }
            return recordID;
        };
        const rewrittenEdges: SynthesizedGraphEdge[] = rawSec.Edges.map((e) => ({
            ...e,
            SourceRecordID: rewriteEndpointID(e.SourceEntityName, e.SourceRecordID),
            TargetRecordID: rewriteEndpointID(e.TargetEntityName, e.TargetRecordID),
        }));
        return {
            Concepts: strippedConcepts,
            Edges: rewrittenEdges,
            PromptRunID: rawSec.PromptRunID,
            CostUSD: rawSec.CostUSD,
            ModelResolved: rawSec.ModelResolved,
            ...(rawSec.RejectedEntryCount !== undefined ? { RejectedEntryCount: rawSec.RejectedEntryCount } : {}),
            ...(rawSec.RejectionReasons ? { RejectionReasons: [...rawSec.RejectionReasons] } : {}),
            ...(rawSec.ExtractionFailed !== undefined ? { ExtractionFailed: rawSec.ExtractionFailed } : {}),
        };
    }
}

async function resolveCanonEmbeddingModelID(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ModelID: string; readonly ModelName: string; readonly PromptName: string }> {
    await AIEngine.Instance.Config(false, user, provider);
    const promptName = DEFAULT_CANON_VECTOR_SETTINGS.EmbeddingPromptName;
    const prompt = AIEngine.Instance.Prompts.find((p) => p.Name.trim().toLowerCase() === promptName.toLowerCase() && p.Status === 'Active');
    if (!prompt) throw new Error(`Canon embedding prompt '${promptName}' not found or inactive`);
    const promptModels = AIEngine.Instance.PromptModels.filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active');
    promptModels.sort((a, b) => (a.Priority ?? DEFAULT_PRIORITY_FALLBACK) - (b.Priority ?? DEFAULT_PRIORITY_FALLBACK));
    if (promptModels.length === 0) throw new Error(`Canon embedding prompt '${promptName}' has no active AI Prompt Models`);
    const modelID = promptModels[0].ModelID;
    const model = AIEngine.Instance.Models.find((m) => UUIDsEqual(m.ID, modelID));
    return { ModelID: modelID, ModelName: model?.Name ?? modelID, PromptName: prompt.Name };
}

async function embedTextsLive(texts: readonly string[], modelID: string, user: UserInfo, provider: IMetadataProvider): Promise<number[][]> {
    if (texts.length === 0) return [];
    const res = await new AIEmbeddingRunner().RunEmbedding({ Texts: [...texts], ModelID: modelID, ContextUser: user, Provider: provider });
    if (!res.Success || res.Vectors.length !== texts.length) {
        throw new Error(`Live Canon embedding failed: ${res.ErrorMessage ?? `got ${res.Vectors.length} vectors for ${texts.length} texts`}`);
    }
    return res.Vectors;
}

function buildVectorAdapter(
    store: InMemoryVectorOverlayStore,
    chunkVectors: ReadonlyMap<string, number[]>,
    matcherModel: CountingConceptResolutionModel,
    embeddingModelID: string,
    user: UserInfo,
    provider: IMetadataProvider,
    onEmbeddingCall: () => void,
): ICanonVectorPipelineAdapter {
    return {
        Settings: DEFAULT_CANON_VECTOR_SETTINGS,
        ResolutionModel: matcherModel,
        FetchChunkVectors: async (ids) => {
            const map = new Map<string, number[]>();
            for (const id of ids) {
                const v = chunkVectors.get(id);
                if (v) map.set(id, v);
            }
            return map;
        },
        QueryConceptCandidates: async (_graphID, vector, topK, overfetchFactor, minScore, inRunConceptVectors) => {
            const byID = new UUIDMap<ScoredConceptCandidate>();
            for (const row of store.ConceptsByID.Values()) {
                if (row.Vector.length === 0) continue;
                const score = CosineSimilarity(vector, row.Vector);
                if (score >= minScore) byID.Set(row.Seed.ConceptID, { Seed: row.Seed, Score: score, FromInRun: false });
            }
            for (const entry of inRunConceptVectors.values()) {
                const score = CosineSimilarity(vector, entry.Vector);
                if (score >= minScore) {
                    const prev = byID.Get(entry.Seed.ConceptID);
                    if (!prev || score > prev.Score) byID.Set(entry.Seed.ConceptID, { Seed: entry.Seed, Score: score, FromInRun: true });
                }
            }
            return [...byID.Values()].sort((a, b) => b.Score - a.Score).slice(0, topK * overfetchFactor);
        },
        QueryGroundingCandidates: async (chunkVector, _mode, topK, _overfetchFactor, minScore) => {
            const scored: Array<{ Target: SchemaGroundingTarget; Score: number }> = [];
            for (const t of store.GroundingTargets) {
                const v = store.GroundingVectors.get(t.RecordID);
                if (!v) continue;
                const score = CosineSimilarity(chunkVector, v);
                if (score >= minScore) scored.push({ Target: t, Score: score });
            }
            scored.sort((a, b) => b.Score - a.Score);
            const selected = scored.slice(0, topK).map((s) => s.Target);
            return { Selected: selected, DroppedCount: Math.max(0, scored.length - selected.length) };
        },
        EmbedConceptText: async (text) => {
            onEmbeddingCall();
            const [vec] = await embedTextsLive([text], embeddingModelID, user, provider);
            return vec;
        },
        SyncConceptVector: async (_graphID, concept, _status, existingVector, inRunConceptVectors) => {
            let vec: number[];
            if (existingVector && existingVector.length > 0) {
                vec = [...existingVector];
            } else {
                onEmbeddingCall();
                [vec] = await embedTextsLive([RenderConceptEmbeddingText(concept)], embeddingModelID, user, provider);
            }
            const existingRow = store.ConceptsByID.Get(concept.ConceptID);
            if (existingRow) existingRow.Vector = vec;
            else store.ConceptsByID.Set(concept.ConceptID, { Seed: concept, Vector: vec });
            inRunConceptVectors.set(NormalizeUUID(concept.ConceptID), { Seed: concept, Vector: vec });
            return vec;
        },
        LoadRejectedConceptIDs: async () => new UUIDSet(),
    };
}

async function runSingleDocCondition(params: {
    readonly Doc: RealPipelineGoldDocument;
    readonly RepoRoot: string;
    readonly AIConfigurationID: string;
    readonly EmbeddingModelID: string;
    readonly MatchingEnabled: boolean;
    readonly ModelExtractor?: IGraphModelExtractor;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly ReuseStore?: InMemoryVectorOverlayStore;
    readonly ReuseChunkVectors?: Map<string, number[]>;
    readonly ClearSectionHashes?: boolean;
}): Promise<{ readonly Result: DocConditionResult; readonly Store: InMemoryVectorOverlayStore; readonly ChunkVectors: Map<string, number[]> }> {
    void DeterministicMarkdownKeywordClassifier;
    const { Doc: doc, RepoRoot: repoRoot, AIConfigurationID: aiConfigID, EmbeddingModelID: embeddingModelID, User: user, Provider: provider } = params;
    const rawMarkdown = doc.RawMarkdown ?? tryReadFileUtf8(join(repoRoot, doc.RepoRelativePath));
    if (rawMarkdown === null) throw new Error(`Gold document markdown not found at '${join(repoRoot, doc.RepoRelativePath)}'`);

    const store = params.ReuseStore ?? new InMemoryVectorOverlayStore(doc.GroundingTargets ?? []);
    if (params.ClearSectionHashes) store.SectionHashes = {};

    let embeddingCallCount = 0;
    const chunkVectors = params.ReuseChunkVectors ?? new Map<string, number[]>();

    if (!params.ReuseStore) {
        const existing = doc.ExistingConcepts ?? [];
        if (existing.length > 0) {
            const vecs = params.MatchingEnabled
                ? await embedTextsLive(existing.map((c) => RenderConceptEmbeddingText(c)), embeddingModelID, user, provider)
                : existing.map(() => []);
            if (params.MatchingEnabled) embeddingCallCount++;
            for (let i = 0; i < existing.length; i++) store.ConceptsByID.Set(existing[i].ConceptID, { Seed: existing[i], Vector: vecs[i] });
        }
        const targets = doc.GroundingTargets ?? [];
        if (params.MatchingEnabled && targets.length > 0) {
            const vecs = await embedTextsLive(
                targets.map((t) => `${t.Name} (${t.EntityName})${t.Description ? ': ' + t.Description : ''}`),
                embeddingModelID,
                user,
                provider,
            );
            embeddingCallCount++;
            for (let i = 0; i < targets.length; i++) store.GroundingVectors.set(targets[i].RecordID, vecs[i]);
        }
    }

    // Deterministic valid UUID RecordID activates GraphStage section-hash persistence so CachedRun2ModelCallCount === 0.
    const stableDocUUID = deterministicUuidFromKey(`canon-slice61-doc:${doc.DocumentID}`);
    const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon-eval://${doc.DocumentID}`, stableDocUUID));
    record.Propose('Title', doc.Title, 1.0, 'Slice61Eval');
    record.Propose('Text', rawMarkdown, 1.0, 'Slice61Eval');
    record.Propose('Decorator', doc.Title, 1.0, 'Slice61Eval');
    record.Propose('FileType', 'markdown', 1.0, 'Slice61Eval');
    record.SetExtension('Pipeline', 'mimeType', 'text/markdown');

    const matcherModel = new CountingConceptResolutionModel();
    const adapter = params.MatchingEnabled
        ? buildVectorAdapter(store, chunkVectors, matcherModel, embeddingModelID, user, provider, () => {
              embeddingCallCount++;
          })
        : undefined;

    const stageCtx: StageContext = {
        ContextUser: user,
        Provider: provider,
        Configuration: {
            SegmenterKey: STRUCTURAL_TEXT_SEGMENTER_KEY,
            ClassifierKey: DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
            GraphOverlay: {
                Enabled: true,
                GraphID: SLICE61_GRAPH_ID,
                ConceptTaxonomyMode: 'propose-only',
                AuthorityTier: doc.AuthorityTier,
                GroundingMode: 'full-canon',
                AIConfigurationID: aiConfigID,
            },
            GraphOverlayStore: store,
            ...(adapter ? { CanonVectorAdapter: adapter } : { AllowLegacyInMemoryWithoutVectors: true }),
            ...(params.ModelExtractor ? { ModelExtractor: params.ModelExtractor } : {}),
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const segOut = await new SegmentStage().Run(record, stageCtx);
    if (segOut.Status === 'Failed' || record.Children.length === 0) {
        throw new Error(`SegmentStage failed for ${doc.DocumentID}: ${segOut.Message ?? 'no chunks'}`);
    }

    if (params.MatchingEnabled) {
        const chunkTexts: string[] = [];
        const chunkVecIDs: string[] = [];
        for (let i = 0; i < record.Children.length; i++) {
            const child = record.Children[i];
            const vecID = `chunk-vec:${doc.DocumentID}:${i}`;
            child.SetExtension('Pipeline', 'vectorRecordID', vecID);
            if (!chunkVectors.has(vecID)) {
                const rawText = child.GetField('Text')?.Value;
                chunkTexts.push(typeof rawText === 'string' ? rawText : '');
                chunkVecIDs.push(vecID);
            }
        }
        if (chunkTexts.length > 0) {
            embeddingCallCount++;
            const vecs = await embedTextsLive(chunkTexts, embeddingModelID, user, provider);
            for (let i = 0; i < chunkVecIDs.length; i++) chunkVectors.set(chunkVecIDs[i], vecs[i]);
        }
    }

    const tagOut = await new TagStage().Run(record, stageCtx);
    if (tagOut.Status === 'Failed') throw new Error(`TagStage failed for ${doc.DocumentID}: ${tagOut.Message ?? 'unknown'}`);

    const graphOut = await new GraphStage().Run(record, stageCtx);
    if (graphOut.Status === 'Failed') throw new Error(`GraphStage failed for ${doc.DocumentID}: ${graphOut.Message ?? 'unknown'}`);

    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    if (!summary) throw new Error(`No GraphStage summary for ${doc.DocumentID}`);

    const nameByID = new Map<string, string>();
    for (const t of doc.GroundingTargets ?? []) nameByID.set(t.RecordID, t.Name);
    for (const row of store.ConceptsByID.Values()) {
        nameByID.set(row.Seed.ConceptID, row.Seed.Name);
        nameByID.set(NormalizeUUID(row.Seed.ConceptID), row.Seed.Name);
    }

    const proposedSynonymsByConceptID = new UUIDMap<Set<string>>();
    for (const edge of store.Edges) {
        const syn = edge.Attributes?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY];
        if (typeof syn === 'string' && syn.trim().length > 0) {
            matcherModel.Telemetry.ProposedSynonymCount++;
            for (const endID of [edge.SourceID, edge.TargetID]) {
                if (store.ConceptsByID.Has(endID)) {
                    const set = proposedSynonymsByConceptID.Get(endID) ?? new Set<string>();
                    set.add(syn.trim());
                    proposedSynonymsByConceptID.Set(endID, set);
                }
            }
        }
    }

    const concepts: ExtractedConcept[] = [...store.ConceptsByID.Values()].map((row) => ({
        Name: row.Seed.Name,
        ConceptType: row.Seed.ConceptType,
        Synonyms: [...new Set([...(row.Seed.Synonyms ?? []), ...(proposedSynonymsByConceptID.Get(row.Seed.ConceptID) ?? [])])],
        Status: row.Seed.Status ?? 'Proposed',
        Origin: 'Inferred',
    }));

    const resolveName = (id: string): string =>
        id.startsWith('concept:') ? id.slice('concept:'.length) : (nameByID.get(id) ?? nameByID.get(NormalizeUUID(id)) ?? id);

    const edges: ExtractedEdge[] = store.Edges.map((e) => ({
        SourceName: resolveName(e.SourceID),
        EdgeTypeName: e.EdgeTypeName,
        TargetName: resolveName(e.TargetID),
        Status: e.Status,
        Origin: e.Origin,
    }));

    const promptRunIDs = [...new Set(summary.SynthesizedResults.map((r) => r.PromptRunID).filter((x): x is string => Boolean(x)))];
    return {
        Result: {
            Candidate: {
                DocumentID: doc.DocumentID,
                Concepts: concepts,
                Edges: edges,
                SameAsLinks: [],
                GraphStageStatus: graphOut.Status,
                GraphStageMessage: graphOut.Message,
                ModelCallCount: summary.ModelCallCount,
                AccumulatedCostUSD: summary.AccumulatedCostUSD,
                CostUnknown: summary.CostUnknown,
                PromptRunIDs: promptRunIDs,
            },
            RawSynthesizedCount: summary.SynthesizedResults.length,
            UniquePersistedConceptCount: store.ConceptsByID.Size,
            EmbeddingCallCount: embeddingCallCount,
            Matcher: matcherModel.Telemetry,
        },
        Store: store,
        ChunkVectors: chunkVectors,
    };
}

async function runConditionAcrossCorpus(params: {
    readonly Docs: readonly RealPipelineGoldDocument[];
    readonly RawOutputsByDocID: ReadonlyMap<string, RawDocumentExtractionOutput>;
    readonly RepoRoot: string;
    readonly AIConfigurationID: string;
    readonly EmbeddingModelID: string;
    readonly MatchingEnabled: boolean;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Label: string;
}): Promise<DocConditionResult[]> {
    const results: DocConditionResult[] = new Array(params.Docs.length);
    let cursor = 0;

    async function worker(): Promise<void> {
        while (true) {
            const idx = cursor++;
            if (idx >= params.Docs.length) return;
            const doc = params.Docs[idx];
            const rawDoc = params.RawOutputsByDocID.get(doc.DocumentID);
            if (!rawDoc) throw new Error(`Missing RawModelOutputs for document '${doc.DocumentID}'`);
            const t0 = Date.now();
            const { Result } = await runSingleDocCondition({
                Doc: doc,
                RepoRoot: params.RepoRoot,
                AIConfigurationID: params.AIConfigurationID,
                EmbeddingModelID: params.EmbeddingModelID,
                MatchingEnabled: params.MatchingEnabled,
                ModelExtractor: new ReplayRecordedSectionsExtractor(doc, rawDoc),
                User: params.User,
                Provider: params.Provider,
            });
            if (Result.Candidate.GraphStageStatus !== 'Complete') {
                throw new Error(`[${params.Label}] '${doc.DocumentID}' incomplete: ${Result.Candidate.GraphStageMessage ?? Result.Candidate.GraphStageStatus}`);
            }
            console.log(
                `  [${params.Label}] (${idx + 1}/${params.Docs.length}) ${doc.DocumentID}: concepts=${Result.UniquePersistedConceptCount} edges=${Result.Candidate.Edges.length} embedCalls=${Result.EmbeddingCallCount} matcher=${Result.Matcher.Calls} (same=${Result.Matcher.SameCount}, narrow=${Result.Matcher.NarrowerCount}, distinct=${Result.Matcher.DistinctCount}, propSyn=${Result.Matcher.ProposedSynonymCount}) (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
            );
            results[idx] = Result;
        }
    }

    await Promise.all(Array.from({ length: Math.min(DOC_CONCURRENCY, params.Docs.length) }, () => worker()));
    return results;
}

function aggregateMatcherTelemetry(results: readonly DocConditionResult[]): MatcherTelemetry {
    return results.reduce<MatcherTelemetry>(
        (acc, r) => ({
            Calls: acc.Calls + r.Matcher.Calls,
            SameCount: acc.SameCount + r.Matcher.SameCount,
            BroaderCount: acc.BroaderCount + r.Matcher.BroaderCount,
            NarrowerCount: acc.NarrowerCount + r.Matcher.NarrowerCount,
            DistinctCount: acc.DistinctCount + r.Matcher.DistinctCount,
            ConflictsCount: acc.ConflictsCount + r.Matcher.ConflictsCount,
            ProposedSynonymCount: acc.ProposedSynonymCount + r.Matcher.ProposedSynonymCount,
        }),
        emptyMatcherTelemetry(),
    );
}

async function main(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldDir = join(repoRoot, 'packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set');
    const cli = parseCliArgs(process.argv.slice(2));

    console.log(`=== Slice 6.1 Controlled A/B Semantic Matching Eval (tier=${cli.Tier}, liveExtract=${cli.LiveExtract}) ===`);
    const { provider, user } = await BootstrapAI();

    const emb = await resolveCanonEmbeddingModelID(user, provider);
    const tierCfg = await ResolveExtractionTierConfig(cli.Tier, user, provider);
    const evalTargets = await ResolveCanonEvalTargets(user, provider);
    const extractorVendorNames = tierCfg.AllBindings.map((b) => b.VendorName);
    const judgeCfg = await ResolveExtractionJudgeConfig(undefined, user, provider, undefined, extractorVendorNames);

    console.log(`Embedding: ${emb.PromptName} -> ${emb.ModelName} | Tier: ${tierCfg.PrimaryBinding.ModelName} | Judge: ${judgeCfg.PrimaryBinding.ModelName} (${judgeCfg.PrimaryBinding.VendorName})`);

    // 0. Obtain ONE shared RawModelOutputs extraction fed identically into both A and B
    const baselineFileName = cli.Tier === 'STRONG' ? 'wave1b-model-baseline-strong.json' : 'wave1b-model-baseline-draft.json';
    let sourceLabel: string;
    let rawOutputs: readonly RawDocumentExtractionOutput[];
    let liveExtractionSpendUSD = 0;

    if (cli.LiveExtract) {
        console.log('\n[0/5] Running ONE live extraction across 10 gold-set docs for controlled A/B replay...');
        const liveRun = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
            RepoRoot: repoRoot,
            Provider: provider,
            ContextUser: user,
            ModelTier: cli.Tier,
            AIConfigurationID: tierCfg.ConfigurationID,
        });
        rawOutputs = liveRun.RawModelOutputs ?? [];
        liveExtractionSpendUSD = liveRun.Documents.reduce((acc, d) => acc + (d.AccumulatedCostUSD ?? 0), 0);
        sourceLabel = `live-single-extraction:${cli.Tier}`;
    } else {
        const baselinePath = join(goldDir, baselineFileName);
        const baselineRaw = tryReadFileUtf8(baselinePath);
        if (baselineRaw === null) throw new Error(`Committed baseline '${baselinePath}' not found.`);
        const baselineSnapshot = JSON.parse(baselineRaw) as ModelTierBaselineSnapshot;
        if (!baselineSnapshot.RawModelOutputs || baselineSnapshot.RawModelOutputs.length !== REAL_DOCS_GOLD_CORPUS.Documents.length) {
            throw new Error(`Committed baseline '${baselineFileName}' is missing complete RawModelOutputs.`);
        }
        rawOutputs = baselineSnapshot.RawModelOutputs;
        sourceLabel = `committed-baseline:${baselineFileName}`;
    }

    const rawByDocID = new Map(rawOutputs.map((r) => [r.DocumentID, r]));
    const docs = REAL_DOCS_GOLD_CORPUS.Documents;

    // 1. Condition A: MatchingOff (CanonVectorAdapter: undefined)
    console.log('\n[1/5] Running Condition A (MatchingOff) on shared extraction...');
    const offResults = await runConditionAcrossCorpus({
        Docs: docs,
        RawOutputsByDocID: rawByDocID,
        RepoRoot: repoRoot,
        AIConfigurationID: tierCfg.ConfigurationID,
        EmbeddingModelID: emb.ModelID,
        MatchingEnabled: false,
        User: user,
        Provider: provider,
        Label: `A-MatchingOff-${cli.Tier}`,
    });
    const offCandidateSet: CandidateExtractionSet = {
        ExtractorName: `Wave1b-Slice61-MatchingOff-${cli.Tier}`,
        Documents: offResults.map((r) => r.Candidate),
        GlobalSameAsLinks: [],
    };
    AssertNoEphemeralConceptIDsInDocuments(offCandidateSet.Documents, 'Slice61-ConditionA-MatchingOff');
    const offScore = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, offCandidateSet, EVAL_SCORER_OPTIONS);

    // 2. Condition B: MatchingOn (LIVE embeddings + LIVE Graph Concept Resolution)
    console.log('\n[2/5] Running Condition B (MatchingOn) on identical shared extraction...');
    const onResults = await runConditionAcrossCorpus({
        Docs: docs,
        RawOutputsByDocID: rawByDocID,
        RepoRoot: repoRoot,
        AIConfigurationID: tierCfg.ConfigurationID,
        EmbeddingModelID: emb.ModelID,
        MatchingEnabled: true,
        User: user,
        Provider: provider,
        Label: `B-MatchingOn-${cli.Tier}`,
    });
    const onCandidateSet: CandidateExtractionSet = {
        ExtractorName: `Wave1b-Slice61-MatchingOn-${cli.Tier}`,
        Documents: onResults.map((r) => r.Candidate),
        GlobalSameAsLinks: [],
    };
    AssertNoEphemeralConceptIDsInDocuments(onCandidateSet.Documents, 'Slice61-ConditionB-MatchingOn');
    const onScore = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, onCandidateSet, EVAL_SCORER_OPTIONS);

    const aggMatcherOn = aggregateMatcherTelemetry(onResults);
    const onModelCalls = onResults.reduce((acc, r) => acc + (r.Candidate.ModelCallCount ?? 0), 0);
    const onEmbeddingCalls = onResults.reduce((acc, r) => acc + r.EmbeddingCallCount, 0);
    const onExtractionAndMatcherCost = roundUsd(onResults.reduce((acc, r) => acc + (r.Candidate.AccumulatedCostUSD ?? 0), 0));

    // 3. Double-run idempotency proof (stable UUID -> 0 calls on cached Run 2; semantic dedup on uncached Run 2)
    console.log('\n[3/5] Running double-run idempotency proof...');
    const idempDoc = REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.DocumentID === IDEMPOTENCY_DOC_ID);
    if (!idempDoc) throw new Error(`Idempotency document '${IDEMPOTENCY_DOC_ID}' not found`);
    const run1 = await runSingleDocCondition({
        Doc: idempDoc,
        RepoRoot: repoRoot,
        AIConfigurationID: tierCfg.ConfigurationID,
        EmbeddingModelID: emb.ModelID,
        MatchingEnabled: true,
        User: user,
        Provider: provider,
    });
    const run1Names = [...run1.Store.ConceptsByID.Values()].map((r) => r.Seed.Name).sort();
    const run1Count = run1.Store.ConceptsByID.Size;

    const run2Cached = await runSingleDocCondition({
        Doc: idempDoc,
        RepoRoot: repoRoot,
        AIConfigurationID: tierCfg.ConfigurationID,
        EmbeddingModelID: emb.ModelID,
        MatchingEnabled: true,
        User: user,
        Provider: provider,
        ReuseStore: run1.Store,
        ReuseChunkVectors: run1.ChunkVectors,
        ClearSectionHashes: false,
    });
    const cachedRun2Calls = run2Cached.Result.Candidate.ModelCallCount ?? 0;
    if (cachedRun2Calls !== 0) {
        throw new Error(`Double-run idempotency failure: unchanged cached Run 2 made ${cachedRun2Calls} calls instead of 0`);
    }

    const run2Uncached = await runSingleDocCondition({
        Doc: idempDoc,
        RepoRoot: repoRoot,
        AIConfigurationID: tierCfg.ConfigurationID,
        EmbeddingModelID: emb.ModelID,
        MatchingEnabled: true,
        User: user,
        Provider: provider,
        ReuseStore: run1.Store,
        ReuseChunkVectors: run1.ChunkVectors,
        ClearSectionHashes: true,
    });
    const run2Names = [...run2Uncached.Store.ConceptsByID.Values()].map((r) => r.Seed.Name).sort();
    const run2Count = run2Uncached.Store.ConceptsByID.Size;
    const addedNames = run2Names.filter((n) => !run1Names.includes(n));

    // 4 & 5. Full D49 Cross-Vendor Judged Precision for BOTH Condition A and Condition B
    const sampleSeed = cli.SampleSeed ?? `${REAL_DOCS_GOLD_CORPUS.CorpusName}:${REAL_DOCS_GOLD_CORPUS.Version}:slice61-ab-${cli.Tier.toLowerCase()}`;
    console.log('\n[4/5] Running D49 Cross-Vendor Judge on Condition A (MatchingOff)...');
    const judgedOff = await EvaluateExtractionPrecisionWithJudge(REAL_DOCS_GOLD_CORPUS, offCandidateSet.Documents, {
        RepoRoot: repoRoot,
        ContextUser: user,
        Provider: provider,
        ExtractorTier: cli.Tier,
        ExtractorModelName: tierCfg.PrimaryBinding.ModelName,
        ExtractorVendorNames: extractorVendorNames,
        MaxConceptsPerDocument: cli.MaxConceptsPerDoc,
        MaxEdgesPerDocument: cli.MaxEdgesPerDoc,
        SampleSeed: `${sampleSeed}::off`,
    });
    VerifyJudgedPrecisionSnapshot(judgedOff);

    console.log('\n[5/5] Running D49 Cross-Vendor Judge on Condition B (MatchingOn)...');
    const judgedOn = await EvaluateExtractionPrecisionWithJudge(REAL_DOCS_GOLD_CORPUS, onCandidateSet.Documents, {
        RepoRoot: repoRoot,
        ContextUser: user,
        Provider: provider,
        ExtractorTier: cli.Tier,
        ExtractorModelName: tierCfg.PrimaryBinding.ModelName,
        ExtractorVendorNames: extractorVendorNames,
        MaxConceptsPerDocument: cli.MaxConceptsPerDoc,
        MaxEdgesPerDocument: cli.MaxEdgesPerDoc,
        SampleSeed: `${sampleSeed}::on`,
    });
    VerifyJudgedPrecisionSnapshot(judgedOn);

    const doubleRunCost = roundUsd(
        (run1.Result.Candidate.AccumulatedCostUSD ?? 0) +
            (run2Cached.Result.Candidate.AccumulatedCostUSD ?? 0) +
            (run2Uncached.Result.Candidate.AccumulatedCostUSD ?? 0),
    );
    const totalSpendUSD = roundUsd(
        liveExtractionSpendUSD + onExtractionAndMatcherCost + doubleRunCost + judgedOff.TotalJudgeCostUSD + judgedOn.TotalJudgeCostUSD,
    );

    const report = {
        SchemaVersion: 'canon-wave1b-slice61-eval/v2',
        EvaluatedAt: new Date().toISOString(),
        ExperimentDesign: 'controlled-ab-single-extraction-replay',
        SharedExtractionSource: sourceLabel,
        ScorerOptions: EVAL_SCORER_OPTIONS,
        CorpusName: REAL_DOCS_GOLD_CORPUS.CorpusName,
        CorpusVersion: REAL_DOCS_GOLD_CORPUS.Version,
        Tier: cli.Tier,
        ExtractionConfigurationName: tierCfg.ConfigurationName,
        ExtractionModelName: tierCfg.PrimaryBinding.ModelName,
        ExtractionVendorName: tierCfg.PrimaryBinding.VendorName,
        EmbeddingPromptName: emb.PromptName,
        EmbeddingModelName: emb.ModelName,
        D50Targets: {
            ConceptRecallTarget: evalTargets.TargetConceptRecall,
            EdgeRecallTarget: evalTargets.TargetEdgeRecall,
            JudgedPrecisionTarget: evalTargets.TargetJudgedPrecision,
        },
        BeforeMatchingOff: {
            Condition: 'MatchingOff (CanonVectorAdapter: undefined)',
            ConceptMetrics: offScore.MicroConceptMetrics,
            EdgeMetrics: offScore.MicroEdgeMetrics,
            JudgedPrecision: judgedOff,
            ScoreReport: offScore,
            PredictedDocuments: offCandidateSet.Documents,
        },
        AfterMatchingOn: {
            Condition: 'MatchingOn (LIVE embeddings + LIVE Graph Concept Resolution)',
            ConceptMetrics: onScore.MicroConceptMetrics,
            EdgeMetrics: onScore.MicroEdgeMetrics,
            MatcherTelemetry: aggMatcherOn,
            ModelCallCount: onModelCalls,
            EmbeddingCallCount: onEmbeddingCalls,
            ExtractionAndMatcherCostUSD: onExtractionAndMatcherCost,
            JudgedPrecision: judgedOn,
            ScoreReport: onScore,
            PredictedDocuments: onCandidateSet.Documents,
        },
        Deltas: {
            ConceptRecallDelta: RoundEvaluationMetric(onScore.MicroConceptMetrics.Recall - offScore.MicroConceptMetrics.Recall),
            ConceptPrecisionDelta: RoundEvaluationMetric(onScore.MicroConceptMetrics.Precision - offScore.MicroConceptMetrics.Precision),
            ConceptF1Delta: RoundEvaluationMetric(onScore.MicroConceptMetrics.F1 - offScore.MicroConceptMetrics.F1),
            PredictedConceptCountDelta: onScore.MicroConceptMetrics.PredictedCount - offScore.MicroConceptMetrics.PredictedCount,
            EdgeRecallDelta: RoundEvaluationMetric(onScore.MicroEdgeMetrics.Recall - offScore.MicroEdgeMetrics.Recall),
            EdgePrecisionDelta: RoundEvaluationMetric(onScore.MicroEdgeMetrics.Precision - offScore.MicroEdgeMetrics.Precision),
            EdgeF1Delta: RoundEvaluationMetric(onScore.MicroEdgeMetrics.F1 - offScore.MicroEdgeMetrics.F1),
            PredictedEdgeCountDelta: onScore.MicroEdgeMetrics.PredictedCount - offScore.MicroEdgeMetrics.PredictedCount,
            JudgedPrecisionDelta: RoundEvaluationMetric(judgedOn.JudgedPrecision - judgedOff.JudgedPrecision),
            ConceptJudgedPrecisionDelta:
                judgedOn.ConceptJudgedPrecision != null && judgedOff.ConceptJudgedPrecision != null
                    ? RoundEvaluationMetric(judgedOn.ConceptJudgedPrecision - judgedOff.ConceptJudgedPrecision)
                    : null,
            EdgeJudgedPrecisionDelta:
                judgedOn.EdgeJudgedPrecision != null && judgedOff.EdgeJudgedPrecision != null
                    ? RoundEvaluationMetric(judgedOn.EdgeJudgedPrecision - judgedOff.EdgeJudgedPrecision)
                    : null,
        },
        DoubleRunIdempotency: {
            DocumentID: idempDoc.DocumentID,
            Run1ConceptCount: run1Count,
            CachedRun2ModelCallCount: cachedRun2Calls,
            UncachedRun2ModelCallCount: run2Uncached.Result.Candidate.ModelCallCount ?? 0,
            UncachedRun2MatcherSameCount: run2Uncached.Result.Matcher.SameCount,
            Run2TotalConceptCount: run2Count,
            AddedConceptCountOnUncachedRun2: addedNames.length,
            AddedConceptNames: addedNames,
            CostUSD: doubleRunCost,
        },
        TotalEvalSpendUSD: totalSpendUSD,
    };

    const outPath = join(goldDir, 'wave1b-slice61-semantic-matching-eval.json');
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`\n=== SLICE 6.1 CONTROLLED A/B EVAL COMPLETE! Wrote ${outPath} | Total Spend: $${totalSpendUSD} ===`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('SLICE 6.1 EVAL FAILED:', err);
        process.exit(1);
    });
