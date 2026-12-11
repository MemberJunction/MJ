/**
 * @fileoverview End-to-End Real Content Pipeline Extraction Runner for Canon Gold-Set Evaluation (Slice 0.5).
 *
 * Runs raw Markdown documents through the REAL three-stage ContentPipeline chain:
 *   1. {@link SegmentStage} (`Structural` segmenter from `@memberjunction/ai-segmentation`)
 *   2. {@link TagStage} (`DeterministicMarkdownKeyword` classifier extending {@link BaseContentClassifier})
 *   3. {@link GraphStage} (model-backed `IGraphModelExtractor` over an in-memory {@link IGraphOverlayStore},
 *      or cleanly skipping via D58 when no model/AI configuration is provided)
 *
 * Wraps the active `IGraphModelExtractor` in a non-invasive recorder so every section's `PromptRunID`
 * (including sections returning 0 concepts) and raw pre-conversion section outputs are captured in
 * {@link CandidateExtractionSet.RawModelOutputs} strictly separate from converted
 * {@link CandidateExtractionSet.Documents} (Findings 129 & 132).
 *
 * @module @memberjunction/content-pipeline
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJGraphExtractionEvaluationRunEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { NormalizeUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { STRUCTURAL_TEXT_SEGMENTER_KEY } from '@memberjunction/ai-segmentation';
import {
    BaseContentClassifier,
    ClassifiedTag,
    ClassifyRequest,
    ClassifyResult,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphTypeDescriptor,
    IGraphModelExtractor,
    ModelResolutionCheckResult,
    SchemaGroundingTarget,
    StageContext,
    StageOutcomeStatus,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    KNOWN_GRAPH_EDGE_TYPES,
    ManagedPromptConceptSynthesizer,
} from '../../ManagedPromptConceptSynthesizer.js';
import {
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    GraphStageUpsertStatus,
    IGraphOverlayStore,
} from '../../stages/GraphStage.js';
import { MAX_GRAPH_SECTION_CONCURRENCY } from '../../stages/GraphStageSectionExecutor.js';
import { MAX_GRAPH_DOC_CONCURRENCY, RunWithBoundedConcurrency } from '../../BoundedConcurrency.js';
import { SegmentStage } from '../../stages/SegmentStage.js';
import { TagStage } from '../../stages/TagStage.js';
import type {
    CandidateDocumentExtraction,
    CandidateExtractionSet,
    ExtractedConcept,
    ExtractedEdge,
    GoldDocumentFixture,
    GoldSetCorpus,
    GoldSetScorerOptions,
    PersistedExtractionEvaluationSummary,
    RawDocumentExtractionOutput,
    RawSectionExtractionOutput,
} from './GoldSetTypes.js';
import { ScoreGoldSetExtraction } from './GoldSetScorer.js';
import {
    ComputeActiveDbPromptHash,
    PersistExtractionEvaluationRun,
} from './ExtractionEvaluationPersistence.js';
import {
    EPHEMERAL_CONCEPT_ID_PREFIX,
    GRAPH_EXTRACTION_PROMPT_NAME,
    type ExtractionModelTier,
    type ResolvedExtractionTierConfig,
    ResolveExtractionTierConfig,
} from './ModelTierConfig.js';

/** Registered classifier key for deterministic offline Markdown heading/topic tagging. */
export const DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER = 'DeterministicMarkdownKeyword';

const MAX_DETERMINISTIC_TAGS_PER_DOC = 3; // Caps heuristic document tags to top 3 broad domain rules
const CLASSIFIER_SAMPLE_CHAR_LIMIT = 4000; // Inspects title + opening ~4KB of Markdown for topic tagging
const RULE_MATCH_TAG_SCORE = 0.85; // Deterministic score assigned when a regex topic rule matches
const FALLBACK_TAG_SCORE = 0.75; // Lower score assigned to generic fallback 'Documentation' tag
const DEFAULT_CONCEPT_MATCH_THRESHOLD = 0.82; // Standard Canon concept match threshold for evaluation runs
const EVAL_GRAPH_ID = 'canon-wave0-real-eval-graph';
// ResourceGuard: Overlaps Segment/Tag/Graph execution across gold-set documents without rate-limiting stalls.
const DEFAULT_EVAL_DOCUMENT_CONCURRENCY = 4;
// ResourceGuard: Parallelizes GraphStage LLM calls within long documents (e.g. 95-chunk guide).
const DEFAULT_EVAL_SECTION_CONCURRENCY = 8;
// ResourceGuard: Caps concurrent ExtractSection LLM calls across all documents to prevent vendor throttling.
const DEFAULT_EVAL_MAX_CONCURRENT_MODEL_CALLS = 16;

// ResourceGuard: Caps concurrent model calls across evaluation documents when configured higher than defaults.
export const MAX_EVAL_CONCURRENT_MODEL_CALLS = 64; // Bounds simultaneous vendor calls during gold-set eval

export type AsyncSlotRunner = <T>(work: () => Promise<T>) => Promise<T>;

/**
 * Creates a FIFO bounded-concurrency semaphore that transfers active slot ownership directly on
 * waiter handoff so concurrent bursts never overshoot `maxConcurrent`.
 */
export function CreateAsyncSemaphore(maxConcurrent: number): AsyncSlotRunner {
    if (
        typeof maxConcurrent !== 'number' ||
        !Number.isFinite(maxConcurrent) ||
        !Number.isInteger(maxConcurrent) ||
        maxConcurrent < 1
    ) {
        throw new Error(`Invalid MaxConcurrentModelCalls '${String(maxConcurrent)}': must be an integer >= 1.`);
    }
    const limit = maxConcurrent;
    let active = 0;
    const waiters: Array<() => void> = [];
    return async <T>(work: () => Promise<T>): Promise<T> => {
        if (active < limit) {
            active++;
        } else {
            await new Promise<void>((resolve) => {
                waiters.push(resolve);
            });
            // Slot ownership is handed off directly by the departing caller with `active` unchanged.
        }
        try {
            return await work();
        } finally {
            const next = waiters.shift();
            if (next) {
                next();
            } else {
                active--;
            }
        }
    };
}

function resolvePositiveIntOption(name: string, raw: number | undefined, fallback: number, max?: number): number {
    if (raw === undefined) {
        return fallback;
    }
    if (
        typeof raw !== 'number' ||
        !Number.isFinite(raw) ||
        !Number.isInteger(raw) ||
        raw < 1 ||
        (max !== undefined && raw > max)
    ) {
        const bound = max !== undefined ? `between 1 and ${max}` : '>= 1';
        throw new Error(`Invalid ${name} '${String(raw)}': must be an integer ${bound}.`);
    }
    return raw;
}

/** Broad domain topic keywords used by {@link DeterministicMarkdownKeywordClassifier} to assign document-level tags. */
const DOCUMENT_TOPIC_RULES: ReadonlyArray<{ readonly Tag: string; readonly Pattern: RegExp }> = [
    { Tag: 'Governance', Pattern: /\b(?:governance|policy|compliance|invariants?|sandbox|permission|rbac|rls)\b/i },
    { Tag: 'Agents', Pattern: /\b(?:agent|baseagentid|skills?|plan mode|memory|handoff)\b/i },
    { Tag: 'Semantic Graphs', Pattern: /\b(?:semantic graph|canon|graphstage|concept|ontology)\b/i },
    { Tag: 'Data & Views', Pattern: /\b(?:view|entity|baseentity|sql|query|schema|cost|analytics)\b/i },
    { Tag: 'Content Pipeline', Pattern: /\b(?:content pipeline|workingrecord|segment|chunk|autotag)\b/i },
];

/** Seeded Canon graph type used when running offline evaluation against real documents. */
const REAL_PIPELINE_CANON_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'canon-eval-graph-type',
    Name: 'Canon',
    IsCanon: true,
    Rank: 10,
    DefaultAuthorityTierID: 'gat-sop',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'full-canon',
};

const REAL_PIPELINE_CONCEPT_TYPES: readonly GraphConceptTypeDescriptor[] = [
    { ID: 'gct-policy', Name: 'Policy', Rank: 10 },
    { ID: 'gct-metric', Name: 'Metric', Rank: 20 },
    { ID: 'gct-process', Name: 'Process', Rank: 30 },
    { ID: 'gct-role', Name: 'Role', Rank: 40 },
    { ID: 'gct-domain', Name: 'Domain', Rank: 50 },
    { ID: 'gct-term', Name: 'Term', Rank: 60 },
];

const REAL_PIPELINE_AUTHORITY_TIERS: readonly GraphAuthorityTierDescriptor[] = [
    { ID: 'gat-bylaws', Name: 'Bylaws', Rank: 100 },
    { ID: 'gat-board', Name: 'BoardPolicy', Rank: 80 },
    { ID: 'gat-sop', Name: 'ExecutiveSOP', Rank: 60 },
    { ID: 'gat-dept', Name: 'DepartmentPractice', Rank: 40 },
    { ID: 'gat-ref', Name: 'Reference', Rank: 20 },
    { ID: 'gat-inferred', Name: 'Inferred', Rank: 10 },
];

/**
 * Real document fixture referencing an actual repository Markdown file (or inline raw Markdown)
 * so {@link RunRealPipelineExtraction} runs `SegmentStage` -> `TagStage` -> `GraphStage` on real text.
 */
export interface RealPipelineGoldDocument extends GoldDocumentFixture {
    /** Path relative to the MJ repository root (e.g., `guides/AGENT_MEMORY_GUIDE.md`). */
    readonly RepoRelativePath: string;
    /** Optional inline raw Markdown used instead of reading from disk (primarily for unit tests). */
    readonly RawMarkdown?: string;
}

/** Real-document corpus evaluated end-to-end through the ContentPipeline stages. */
export interface RealPipelineGoldCorpus extends GoldSetCorpus {
    readonly Documents: readonly RealPipelineGoldDocument[];
}

/** Options for {@link RunRealPipelineExtraction}. */
export interface RealPipelineRunOptions {
    /** Absolute path to the MJ repository root containing `guides/*.md`. */
    readonly RepoRoot: string;
    /** Optional metadata provider forwarded into StageContext (offline read-only stub used if omitted). */
    readonly Provider?: IMetadataProvider;
    /** Optional context user forwarded into StageContext. */
    readonly ContextUser?: UserInfo;
    /** Optional model-backed or deterministic replay extractor injected into `GraphStage`. */
    readonly ModelExtractor?: IGraphModelExtractor;
    /** Optional `MJ: AI Configurations` ID forwarded into `GraphOverlay.AIConfigurationID`. */
    readonly AIConfigurationID?: string | null;
    /** Optional Canon tier (`'STRONG'` | `'DRAFT'`) resolved dynamically via MJ AI Configuration metadata (D57). */
    readonly ModelTier?: ExtractionModelTier;
    /** Optional extractor label stamped on the returned {@link CandidateExtractionSet}. */
    readonly ExtractorName?: string;
    /** Optional per-document cost cap (USD) forwarded to `GraphOverlay.MaxCostPerRunUSD` (defaults to stage default). */
    readonly MaxCostPerRunUSD?: number;
    /** Optional bound on concurrent documents processed in parallel (defaults to 4 when no cost cap is set, else 1). */
    readonly MaxDocumentConcurrency?: number;
    /** Optional bound on concurrent sections extracted per document (defaults to 8 when no cost cap is set, else 1). */
    readonly MaxSectionConcurrency?: number;
    /** Optional global cap on simultaneous `ExtractSection` calls across all documents (defaults to 16). */
    readonly MaxConcurrentModelCalls?: number;
    /**
     * Whether to persist the scored run into `MJ: Graph Extraction Evaluation Runs` and
     * `MJ: Graph Extraction Evaluation Items` via {@link PersistExtractionEvaluationRun} (A68).
     * Defaults to `true` for real Database-provider runs with a resolved model tier/configuration
     * (and no custom `ModelExtractor`), and `false` for offline/mocked runs unless explicitly enabled.
     */
    readonly PersistEvaluationRun?: boolean;
    /** Optional `GraphID` to associate with the persisted evaluation run (`null` for corpus-wide runs). */
    readonly GraphID?: string | null;
    /** Optional `ScheduledJobRunID` recorded on the persisted evaluation run. */
    readonly ScheduledJobRunID?: string | null;
    /** Optional `AuditRequestID` recorded on the persisted evaluation run. */
    readonly AuditRequestID?: string | null;
    /** Optional scorer options used when scoring before persistence (defaults to excluding provenance edges). */
    readonly ScorerOptions?: GoldSetScorerOptions;
    /** Optional explicit `PromptHash` used ONLY for offline/mocked runs when no DB prompt template exists. */
    readonly PromptHash?: string;
}

/**
 * Deterministic {@link BaseContentClassifier} for offline Markdown classification in `TagStage`.
 * Assigns broad document-level topic tags from title/body keyword frequency without LLM calls
 * or document-specific rules.
 */
@RegisterClass(BaseContentClassifier, DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER)
export class DeterministicMarkdownKeywordClassifier extends BaseContentClassifier {
    public readonly Key = DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER;

    public async Classify(request: ClassifyRequest): Promise<ClassifyResult> {
        const sample = `${request.Title ?? ''}\n${request.Text.slice(0, CLASSIFIER_SAMPLE_CHAR_LIMIT)}`;
        const tags: ClassifiedTag[] = [];

        for (const rule of DOCUMENT_TOPIC_RULES) {
            if (rule.Pattern.test(sample)) {
                tags.push({
                    Name: rule.Tag,
                    Score: RULE_MATCH_TAG_SCORE,
                    Reasoning: `Document matched broad topic rule '${rule.Tag}'`,
                });
                if (tags.length >= MAX_DETERMINISTIC_TAGS_PER_DOC) {
                    break;
                }
            }
        }

        if (tags.length === 0) {
            tags.push({
                Name: 'Documentation',
                Score: FALLBACK_TAG_SCORE,
                Reasoning: 'Fallback broad document tag when no specific topic rule matched',
            });
        }

        return {
            Tags: tags,
            IsValidContent: true,
        };
    }
}

/**
 * Non-invasive observing wrapper around `IGraphModelExtractor` that captures EVERY section's
 * `PromptRunID` (including sections yielding 0 concepts) and raw pre-conversion outputs without
 * altering `GraphStage` behavior (Findings 129 & 132).
 */
class RecordingGraphModelExtractor implements IGraphModelExtractor {
    private readonly inner: IGraphModelExtractor;
    private readonly runWithSlot: AsyncSlotRunner;
    private readonly entries: Array<{ readonly Sequence: number; readonly Section: RawSectionExtractionOutput }> = [];

    public constructor(inner: IGraphModelExtractor, runWithSlot: AsyncSlotRunner) {
        this.inner = inner;
        this.runWithSlot = runWithSlot;
    }

    public async CanResolveModel(
        request: Pick<ExtractSectionConceptsRequest, 'OverlayConfig' | 'ContextUser' | 'Provider'>,
    ): Promise<ModelResolutionCheckResult> {
        return this.inner.CanResolveModel(request);
    }

    public async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        const result = await this.runWithSlot(() => this.inner.ExtractSection(request));
        const promptRunID = result.PromptRunID ?? null;
        this.entries.push({
            Sequence: request.Section.Sequence,
            Section: {
                SectionID: request.Section.SectionID,
                PromptRunID: promptRunID,
                CostUSD: result.CostUSD ?? null,
                ModelResolved: result.ModelResolved,
                Concepts: result.Concepts,
                Edges: result.Edges,
                ...(result.RejectedEntryCount !== undefined ? { RejectedEntryCount: result.RejectedEntryCount } : {}),
                ...(result.RejectionReasons && result.RejectionReasons.length > 0
                    ? { RejectionReasons: [...result.RejectionReasons] }
                    : {}),
                ...(result.ExtractionFailed !== undefined ? { ExtractionFailed: result.ExtractionFailed } : {}),
            },
        });
        return result;
    }

    public GetOrderedSections(): RawSectionExtractionOutput[] {
        return [...this.entries]
            .sort((a, b) => a.Sequence - b.Sequence)
            .map((e) => e.Section);
    }

    public GetOrderedPromptRunIDs(): string[] {
        const ids: string[] = [];
        for (const section of this.GetOrderedSections()) {
            if (section.PromptRunID && !ids.includes(section.PromptRunID)) {
                ids.push(section.PromptRunID);
            }
        }
        return ids;
    }
}

class RealPipelineEvalOverlayStore implements IGraphOverlayStore {
    public readonly ExistingConcepts: readonly ExistingGraphConceptSeed[];
    public readonly GroundingTargets: readonly SchemaGroundingTarget[];

    public constructor(
        existingConcepts: readonly ExistingGraphConceptSeed[],
        groundingTargets: readonly SchemaGroundingTarget[],
    ) {
        this.ExistingConcepts = existingConcepts;
        this.GroundingTargets = groundingTargets;
    }

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return [...this.ExistingConcepts];
    }

    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        // Offline single-corpus evaluation store has no restricted readers, so all seeded concepts are visible.
        return [...concepts];
    }

    public async LoadEdgeTypeRules(): Promise<GraphExtractionEdgeTypeRule[]> {
        return [...KNOWN_GRAPH_EDGE_TYPES];
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return [...REAL_PIPELINE_CONCEPT_TYPES];
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return [...REAL_PIPELINE_AUTHORITY_TIERS];
    }

    public async LoadGraphType(): Promise<GraphTypeDescriptor | null> {
        return REAL_PIPELINE_CANON_GRAPH_TYPE;
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return [...this.GroundingTargets];
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }

    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
        return this.ExistingConcepts.filter(
            (c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
    }

    public async UpsertConcept(
        _graphID: string,
        concept: SynthesizedGraphConcept,
        _status: GraphStageUpsertStatus,
    ): Promise<string> {
        return concept.ExistingConceptID ?? `eval-concept:${concept.Name}`;
    }

    public async UpsertEdges(
        _graphID: string,
        _conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        _status: GraphStageUpsertStatus,
    ): Promise<number> {
        return edges.length;
    }
}

/**
 * Executes the REAL three-stage ContentPipeline (`SegmentStage` -> `TagStage` -> `GraphStage`)
 * on raw Markdown documents and returns both converted {@link CandidateExtractionSet.Documents}
 * (guaranteed free of `ephemeral-concept:` IDs) and raw per-section {@link CandidateExtractionSet.RawModelOutputs}.
 */
export async function RunRealPipelineExtraction(
    corpus: RealPipelineGoldCorpus,
    options: RealPipelineRunOptions,
): Promise<CandidateExtractionSet> {
    // Ensure classifier registration is retained by bundlers
    void DeterministicMarkdownKeywordClassifier;

    const startedAt = new Date();
    const segmentStage = new SegmentStage();
    const tagStage = new TagStage();
    const graphStage = new GraphStage();

    const contextUser = options.ContextUser ?? createOfflineEvalUser();
    const provider = options.Provider ?? createOfflineEvalProvider();
    const isDatabaseProvider = provider.ProviderType === 'Database';
    const shouldPersist =
        options.PersistEvaluationRun === true ||
        (options.PersistEvaluationRun !== false &&
            isDatabaseProvider &&
            !options.ModelExtractor &&
            Boolean(options.ModelTier || options.AIConfigurationID));

    const resolvedTierConfig: ResolvedExtractionTierConfig | null = options.ModelTier
        ? !options.AIConfigurationID || shouldPersist
            ? await ResolveExtractionTierConfig(options.ModelTier, contextUser, provider)
            : null
        : null;
    const effectiveConfigID = options.AIConfigurationID ?? resolvedTierConfig?.ConfigurationID ?? null;
    const effectiveOptions: RealPipelineRunOptions = effectiveConfigID
        ? { ...options, AIConfigurationID: effectiveConfigID }
        : options;
    const hasCostCap = typeof effectiveOptions.MaxCostPerRunUSD === 'number';
    const docConcurrency = resolvePositiveIntOption(
        'MaxDocumentConcurrency',
        effectiveOptions.MaxDocumentConcurrency,
        hasCostCap ? 1 : DEFAULT_EVAL_DOCUMENT_CONCURRENCY,
        MAX_GRAPH_DOC_CONCURRENCY,
    );
    const sectionConcurrency = resolvePositiveIntOption(
        'MaxSectionConcurrency',
        effectiveOptions.MaxSectionConcurrency,
        hasCostCap ? 1 : DEFAULT_EVAL_SECTION_CONCURRENCY,
        MAX_GRAPH_SECTION_CONCURRENCY,
    );
    const maxConcurrentModelCalls = resolvePositiveIntOption(
        'MaxConcurrentModelCalls',
        effectiveOptions.MaxConcurrentModelCalls,
        DEFAULT_EVAL_MAX_CONCURRENT_MODEL_CALLS,
        MAX_EVAL_CONCURRENT_MODEL_CALLS,
    );
    const runWithSlot = CreateAsyncSemaphore(maxConcurrentModelCalls);
    const sharedModelExtractor: IGraphModelExtractor =
        effectiveOptions.ModelExtractor ?? new ManagedPromptConceptSynthesizer();

    const documents = new Array<CandidateDocumentExtraction>(corpus.Documents.length);
    const rawModelOutputs = new Array<RawDocumentExtractionOutput>(corpus.Documents.length);
    await RunWithBoundedConcurrency(corpus.Documents, docConcurrency, async (doc, docIdx) => {
        const rawMarkdown = loadDocumentMarkdown(doc, effectiveOptions.RepoRoot);
        const { Candidate, RawOutput } = await runThreeStagesForDocument(
            doc,
            rawMarkdown,
            segmentStage,
            tagStage,
            graphStage,
            contextUser,
            provider,
            effectiveOptions,
            sharedModelExtractor,
            runWithSlot,
            sectionConcurrency,
        );
        documents[docIdx] = Candidate;
        rawModelOutputs[docIdx] = RawOutput;
    });

    const completedAt = new Date();
    const extractorName =
        effectiveOptions.ExtractorName ??
        (effectiveOptions.ModelExtractor
            ? 'Wave1b-ModelExtractor'
            : effectiveOptions.ModelTier
              ? `Wave1b-${effectiveOptions.ModelTier}`
              : effectiveOptions.AIConfigurationID
                ? 'Wave1b-ManagedPrompt'
                : 'Wave1b-UnconfiguredSkip');

    const candidateSet: CandidateExtractionSet = {
        ExtractorName: extractorName,
        Documents: documents,
        GlobalSameAsLinks: [],
        RawModelOutputs: rawModelOutputs,
    };

    if (!shouldPersist) {
        return candidateSet;
    }

    const allSkipped = candidateSet.Documents.length > 0 && candidateSet.Documents.every((d) => d.GraphStageStatus === 'Skipped');
    let configResolved = Boolean(resolvedTierConfig) || !effectiveConfigID;
    if (!configResolved && isDatabaseProvider && effectiveConfigID) {
        await AIEngine.Instance.Config(false, contextUser, provider);
        const targetCfg = NormalizeUUID(effectiveConfigID);
        configResolved =
            AIEngine.Instance.Configurations.some((c) => NormalizeUUID(c.ID) === targetCfg) ||
            AIEngine.Instance.PromptModels.some((pm) => Boolean(pm.ConfigurationID && NormalizeUUID(pm.ConfigurationID) === targetCfg));
    }
    if (allSkipped || !configResolved) {
        if (options.PersistEvaluationRun === true) {
            throw new Error(
                `RunRealPipelineExtraction: PersistEvaluationRun=true cannot persist when ${
                    allSkipped ? 'all documents were skipped' : `AI configuration '${effectiveConfigID}' does not resolve in AIEngine`
                }.`,
            );
        }
        return candidateSet;
    }

    const persistedSummary = await persistRealPipelineEvaluationRun({
        Corpus: corpus,
        CandidateSet: candidateSet,
        Options: effectiveOptions,
        ResolvedTierConfig: resolvedTierConfig,
        StartedAt: startedAt,
        CompletedAt: completedAt,
        ContextUser: contextUser,
        Provider: provider,
    });

    return {
        ...candidateSet,
        PersistedEvaluation: persistedSummary,
    };
}

async function resolveExtractionPromptMetadata(params: {
    readonly ResolvedTierConfig: ResolvedExtractionTierConfig | null;
    readonly AIConfigurationID: string | null;
    readonly ExplicitPromptHash: string | undefined;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{
    readonly PromptID: string | null;
    readonly AIConfigurationID: string | null;
    readonly EffortLevel: number | null;
    readonly PromptHash: string;
}> {
    const {
        ResolvedTierConfig: tierCfg,
        AIConfigurationID: explicitConfigId,
        ExplicitPromptHash: explicitHash,
        ContextUser: contextUser,
        Provider: provider,
    } = params;

    if (tierCfg) {
        const promptHash = await ComputeActiveDbPromptHash(tierCfg.PromptID, contextUser, provider);
        return {
            PromptID: tierCfg.PromptID,
            AIConfigurationID: explicitConfigId ?? tierCfg.ConfigurationID,
            EffortLevel: tierCfg.PrimaryBinding.EffortLevel,
            PromptHash: promptHash,
        };
    }

    if (provider.ProviderType === 'Database') {
        await AIEngine.Instance.Config(false, contextUser, provider);
        const targetPromptName = GRAPH_EXTRACTION_PROMPT_NAME.toLowerCase();
        const prompt = AIEngine.Instance.Prompts.find(
            (p) => p.Name.trim().toLowerCase() === targetPromptName && p.Status === 'Active',
        );
        if (prompt) {
            const promptModels =
                AIEngine.Instance.PromptModelsByPromptID.get(NormalizeUUID(prompt.ID)) ??
                AIEngine.Instance.PromptModelsByPromptID.get(prompt.ID) ??
                [];
            const matching = promptModels
                .filter(
                    (pm) =>
                        pm.Status === 'Active' &&
                        (explicitConfigId
                            ? Boolean(pm.ConfigurationID && UUIDsEqual(pm.ConfigurationID, explicitConfigId))
                            : pm.ConfigurationID == null),
                )
                .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
            const primary = matching[0];
            const promptHash = await ComputeActiveDbPromptHash(prompt.ID, contextUser, provider);
            return {
                PromptID: prompt.ID,
                AIConfigurationID: explicitConfigId ?? primary?.ConfigurationID ?? null,
                EffortLevel: primary?.EffortLevel ?? null,
                PromptHash: promptHash,
            };
        }
    }

    return {
        PromptID: null,
        AIConfigurationID: explicitConfigId,
        EffortLevel: null,
        PromptHash: explicitHash ?? '',
    };
}

async function persistRealPipelineEvaluationRun(params: {
    readonly Corpus: RealPipelineGoldCorpus;
    readonly CandidateSet: CandidateExtractionSet;
    readonly Options: RealPipelineRunOptions;
    readonly ResolvedTierConfig: ResolvedExtractionTierConfig | null;
    readonly StartedAt: Date;
    readonly CompletedAt: Date;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<PersistedExtractionEvaluationSummary> {
    const {
        Corpus: corpus,
        CandidateSet: candidateSet,
        Options: options,
        ResolvedTierConfig: tierCfg,
        StartedAt: startedAt,
        CompletedAt: completedAt,
        ContextUser: contextUser,
        Provider: provider,
    } = params;

    const promptMeta = await resolveExtractionPromptMetadata({
        ResolvedTierConfig: tierCfg,
        AIConfigurationID: options.AIConfigurationID ?? null,
        ExplicitPromptHash: options.PromptHash,
        ContextUser: contextUser,
        Provider: provider,
    });

    const allPromptRunIDs: string[] = [];
    const seenPromptRunIDs = new Set<string>();
    const promptRunIDsByDocument = new Map<string, string[]>();

    const registerPromptRunId = (docId: string, rawId: string | null | undefined): void => {
        const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
        if (!trimmed) {
            return;
        }
        const key = trimmed.toLowerCase();
        if (!seenPromptRunIDs.has(key)) {
            seenPromptRunIDs.add(key);
            allPromptRunIDs.push(trimmed);
        }
        let docList = promptRunIDsByDocument.get(docId);
        if (!docList) {
            docList = [];
            promptRunIDsByDocument.set(docId, docList);
        }
        if (!docList.some((existing) => existing.toLowerCase() === key)) {
            docList.push(trimmed);
        }
    };

    for (const doc of candidateSet.Documents) {
        for (const id of doc.PromptRunIDs ?? []) {
            registerPromptRunId(doc.DocumentID, id);
        }
    }
    for (const rawDoc of candidateSet.RawModelOutputs ?? []) {
        for (const section of rawDoc.Sections) {
            registerPromptRunId(rawDoc.DocumentID, section.PromptRunID);
        }
    }

    const scorerOptions: GoldSetScorerOptions = options.ScorerOptions ?? {
        ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
    };
    const scoreReport = ScoreGoldSetExtraction(corpus, candidateSet, scorerOptions);
    const tier: MJGraphExtractionEvaluationRunEntity['Tier'] =
        options.ModelTier === 'STRONG'
            ? 'Strong'
            : options.ModelTier === 'DRAFT'
              ? 'Draft'
              : options.ModelExtractor
                ? 'Replay'
                : 'Draft';

    const persisted = await PersistExtractionEvaluationRun(
        {
            ScoreReport: scoreReport,
            Corpus: corpus,
            Tier: tier,
            GraphID: options.GraphID ?? null,
            AIConfigurationID: promptMeta.AIConfigurationID,
            PromptID: promptMeta.PromptID,
            PromptHash: promptMeta.PromptHash,
            EffortLevel: promptMeta.EffortLevel,
            ScheduledJobRunID: options.ScheduledJobRunID ?? null,
            AuditRequestID: options.AuditRequestID ?? null,
            StartedAt: startedAt,
            CompletedAt: completedAt,
            PromptRunIDs: allPromptRunIDs,
            PromptRunIDsByDocument: promptRunIDsByDocument,
            AdditionalDetails: {
                extractorName: candidateSet.ExtractorName,
                modelTier: options.ModelTier ?? null,
                scorerOptions,
            },
        },
        contextUser,
        provider,
    );

    return {
        EvaluationRunID: persisted.EvaluationRunID,
        ItemCount: persisted.ItemCount,
        Tier: tier,
        PromptID: promptMeta.PromptID,
        AIConfigurationID: promptMeta.AIConfigurationID,
        EffortLevel: promptMeta.EffortLevel,
        PromptHash: promptMeta.PromptHash,
        ModelCallCount: persisted.Totals.ModelCallCount,
        TotalCostUSD: persisted.Totals.TotalCostUSD,
        CostUnknown: persisted.Totals.CostUnknown,
        PromptRunIDs: persisted.Totals.PromptRunIDs,
    };
}

function loadDocumentMarkdown(doc: RealPipelineGoldDocument, repoRoot: string): string {
    if (doc.RawMarkdown !== undefined) {
        return doc.RawMarkdown;
    }
    const targetPath = isAbsolute(doc.RepoRelativePath)
        ? doc.RepoRelativePath
        : resolve(repoRoot, doc.RepoRelativePath);
    return readFileSync(targetPath, 'utf8');
}

async function runThreeStagesForDocument(
    doc: RealPipelineGoldDocument,
    rawMarkdown: string,
    segmentStage: SegmentStage,
    tagStage: TagStage,
    graphStage: GraphStage,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: RealPipelineRunOptions,
    sharedModelExtractor: IGraphModelExtractor,
    runWithSlot: AsyncSlotRunner,
    sectionConcurrency: number,
): Promise<{ readonly Candidate: CandidateDocumentExtraction; readonly RawOutput: RawDocumentExtractionOutput }> {
    const store = new RealPipelineEvalOverlayStore(
        doc.ExistingConcepts ?? [],
        doc.GroundingTargets ?? [],
    );
    const recorder = new RecordingGraphModelExtractor(sharedModelExtractor, runWithSlot);

    const record = new WorkingRecord(
        new WorkingRecordIdentity('Content Item', `canon-eval://${doc.DocumentID}`, doc.DocumentID),
    );
    record.Propose('Title', doc.Title, 1.0, 'RealPipelineEval');
    record.Propose('Text', rawMarkdown, 1.0, 'RealPipelineEval');
    record.Propose('Decorator', doc.Title, 1.0, 'RealPipelineEval');
    record.Propose('FileType', 'markdown', 1.0, 'RealPipelineEval');
    record.SetExtension('Pipeline', 'mimeType', 'text/markdown');

    const baseContext: StageContext = {
        ContextUser: contextUser,
        Provider: provider,
        Configuration: {
            SegmenterKey: STRUCTURAL_TEXT_SEGMENTER_KEY,
            ClassifierKey: DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
            GraphMaxSectionConcurrency: sectionConcurrency,
            GraphOverlay: {
                Enabled: true,
                GraphID: EVAL_GRAPH_ID,
                ConceptTaxonomyMode: 'propose-only',
                AuthorityTier: doc.AuthorityTier,
                GroundingMode: 'full-canon',
                ConceptMatchThreshold: DEFAULT_CONCEPT_MATCH_THRESHOLD,
                ...(options.AIConfigurationID ? { AIConfigurationID: options.AIConfigurationID } : {}),
                ...(typeof options.MaxCostPerRunUSD === 'number' ? { MaxCostPerRunUSD: options.MaxCostPerRunUSD } : {}),
            },
            GraphOverlayStore: store,
            ModelExtractor: recorder,
        },
        IsTest: true,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const segOutcome = await segmentStage.Run(record, baseContext);
    if (segOutcome.Status === 'Failed') {
        throw new Error(`SegmentStage failed for '${doc.DocumentID}': ${segOutcome.Message ?? 'unknown error'}`);
    }
    if (record.Children.length === 0) {
        throw new Error(`SegmentStage produced zero chunks for '${doc.DocumentID}'`);
    }

    const tagOutcome = await tagStage.Run(record, baseContext);
    if (tagOutcome.Status === 'Failed') {
        throw new Error(`TagStage failed for '${doc.DocumentID}': ${tagOutcome.Message ?? 'unknown error'}`);
    }

    const graphOutcome = await graphStage.Run(record, baseContext);
    if (graphOutcome.Status === 'Failed') {
        throw new Error(`GraphStage failed for '${doc.DocumentID}': ${graphOutcome.Message ?? 'unknown error'}`);
    }

    const orderedRawSections = recorder.GetOrderedSections();
    const orderedPromptRunIDs = recorder.GetOrderedPromptRunIDs();
    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    const candidate = convertGraphSummaryToCandidate(
        doc,
        summary,
        graphOutcome.Status,
        graphOutcome.Message,
        orderedRawSections,
        orderedPromptRunIDs,
    );
    return {
        Candidate: candidate,
        RawOutput: {
            DocumentID: doc.DocumentID,
            Sections: orderedRawSections,
        },
    };
}

function buildEphemeralConceptID(graphID: string, conceptName: string): string {
    return `${EPHEMERAL_CONCEPT_ID_PREFIX}${graphID}:${conceptName.toLowerCase().replace(/\s+/g, '-')}`;
}

function convertGraphSummaryToCandidate(
    doc: RealPipelineGoldDocument,
    summary: GraphStageExecutionSummary | undefined,
    graphStageStatus: StageOutcomeStatus,
    graphStageMessage: string | null,
    rawSections: readonly RawSectionExtractionOutput[],
    recordedPromptRunIDs: readonly string[],
): CandidateDocumentExtraction {
    if (!summary) {
        return {
            DocumentID: doc.DocumentID,
            Concepts: [],
            Edges: [],
            SameAsLinks: [],
            GraphStageStatus: graphStageStatus,
            GraphStageMessage: graphStageMessage,
            ...(recordedPromptRunIDs.length > 0 ? { PromptRunIDs: [...recordedPromptRunIDs] } : {}),
        };
    }

    const graphID = summary.GraphID || EVAL_GRAPH_ID;
    const nameByNormalizedID = new Map<string, string>();
    const registerID = (id: string, name: string): void => {
        if (!id) return;
        nameByNormalizedID.set(id, name);
        nameByNormalizedID.set(id.trim().toLowerCase(), name);
    };

    for (const target of doc.GroundingTargets ?? []) {
        registerID(target.RecordID, target.Name);
    }
    for (const existing of doc.ExistingConcepts ?? []) {
        registerID(existing.ConceptID, existing.Name);
        registerID(buildEphemeralConceptID(graphID, existing.Name), existing.Name);
    }
    for (const rawSection of rawSections) {
        for (const concept of rawSection.Concepts) {
            if (concept.ExistingConceptID) {
                registerID(concept.ExistingConceptID, concept.Name);
            }
            registerID(buildEphemeralConceptID(graphID, concept.Name), concept.Name);
        }
    }
    for (const synth of summary.SynthesizedResults) {
        if (synth.ConceptID) {
            registerID(synth.ConceptID, synth.Concept.Name);
        }
        registerID(buildEphemeralConceptID(graphID, synth.Concept.Name), synth.Concept.Name);
    }

    const concepts: ExtractedConcept[] = [];
    const edges: ExtractedEdge[] = [];
    const promptRunIDSet = new Set<string>(recordedPromptRunIDs);

    for (const synth of summary.SynthesizedResults) {
        if (synth.PromptRunID) {
            promptRunIDSet.add(synth.PromptRunID);
        }
        concepts.push({
            Name: synth.Concept.Name,
            ConceptType: synth.Concept.ConceptType,
            Synonyms: synth.Concept.Synonyms,
            Status: synth.Status,
            Origin: 'Inferred',
        });
        for (const edge of synth.Edges) {
            const sourceName = resolveRecordIDToName(edge.SourceRecordID, nameByNormalizedID, doc.DocumentID, 'SourceName');
            const targetName = resolveRecordIDToName(edge.TargetRecordID, nameByNormalizedID, doc.DocumentID, 'TargetName');
            edges.push({
                SourceName: sourceName,
                EdgeTypeName: edge.EdgeTypeName,
                TargetName: targetName,
                Status: synth.EdgeStatus,
                Origin: edge.Origin ?? 'Inferred',
            });
        }
    }

    return {
        DocumentID: doc.DocumentID,
        Concepts: concepts,
        Edges: edges,
        SameAsLinks: [],
        GraphStageStatus: graphStageStatus,
        GraphStageMessage: graphStageMessage,
        ModelCallCount: summary.ModelCallCount,
        AccumulatedCostUSD: summary.AccumulatedCostUSD,
        CostUnknown: summary.CostUnknown,
        PromptRunIDs: [...promptRunIDSet],
    };
}

function resolveRecordIDToName(
    recordID: string,
    nameByNormalizedID: ReadonlyMap<string, string>,
    documentID: string,
    fieldLabel: 'SourceName' | 'TargetName',
): string {
    if (recordID.startsWith('concept:')) {
        return recordID.slice('concept:'.length);
    }
    const resolved =
        nameByNormalizedID.get(recordID) ??
        nameByNormalizedID.get(recordID.trim().toLowerCase()) ??
        recordID;
    if (resolved.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
        throw new Error(
            `RealPipelineExtractionRunner failed to resolve ${fieldLabel} '${recordID}' to a concept Name in document '${documentID}' (Finding 129).`,
        );
    }
    return resolved;
}

function createOfflineEvalUser(): UserInfo {
    const user = new UserInfo();
    user.ID = '00000000-0000-0000-0000-000000000001';
    user.Name = 'CanonEvalOfflineUser';
    user.Email = 'canon-eval@memberjunction.org';
    return user;
}

function createOfflineEvalProvider(): IMetadataProvider {
    const offlineProvider: Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> = {
        Entities: [],
        Applications: [],
        CurrentUser: createOfflineEvalUser(),
    };
    return offlineProvider as IMetadataProvider;
}
