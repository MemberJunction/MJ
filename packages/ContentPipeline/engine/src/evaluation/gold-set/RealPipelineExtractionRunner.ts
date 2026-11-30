/**
 * @fileoverview End-to-End Real Content Pipeline Extraction Runner for Canon Gold-Set Evaluation (Slice 0.5).
 *
 * Runs raw Markdown documents through the REAL three-stage ContentPipeline chain:
 *   1. {@link SegmentStage} (`Structural` segmenter from `@memberjunction/ai-segmentation`)
 *   2. {@link TagStage} (`DeterministicMarkdownKeyword` classifier extending {@link BaseContentClassifier})
 *   3. {@link GraphStage} (model-backed `IGraphModelExtractor` over an in-memory {@link IGraphOverlayStore},
 *      or cleanly skipping via D58 when no model/AI configuration is provided)
 *
 * Unlike synthetic pre-chunked unit-test fixtures, this runner ingests actual repository Markdown
 * files with zero pre-chunking so Wave 1b+ extraction evaluations measure the real pipeline end-to-end.
 *
 * @module @memberjunction/content-pipeline
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { STRUCTURAL_TEXT_SEGMENTER_KEY } from '@memberjunction/ai-segmentation';
import {
    BaseContentClassifier,
    ClassifiedTag,
    ClassifyRequest,
    ClassifyResult,
    ExistingGraphConceptSeed,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    GraphTypeDescriptor,
    IGraphModelExtractor,
    SchemaGroundingTarget,
    StageContext,
    StageOutcomeStatus,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { KNOWN_GRAPH_EDGE_TYPES } from '../../ManagedPromptConceptSynthesizer.js';
import {
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    GraphStageUpsertStatus,
    IGraphOverlayStore,
} from '../../stages/GraphStage.js';
import { SegmentStage } from '../../stages/SegmentStage.js';
import { TagStage } from '../../stages/TagStage.js';
import type {
    CandidateDocumentExtraction,
    CandidateExtractionSet,
    ExtractedConcept,
    ExtractedEdge,
    GoldDocumentFixture,
    GoldSetCorpus,
} from './GoldSetTypes.js';
import { type ExtractionModelTier, ResolveExtractionTierConfig } from './ModelTierConfig.js';

/** Registered classifier key for deterministic offline Markdown heading/topic tagging. */
export const DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER = 'DeterministicMarkdownKeyword';

/** Maximum number of deterministic document-level topic tags emitted per document. */
const MAX_DETERMINISTIC_TAGS_PER_DOC = 3;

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
        const sample = `${request.Title ?? ''}\n${request.Text.slice(0, 4000)}`;
        const tags: ClassifiedTag[] = [];

        for (const rule of DOCUMENT_TOPIC_RULES) {
            if (rule.Pattern.test(sample)) {
                tags.push({
                    Name: rule.Tag,
                    Score: 0.85,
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
                Score: 0.75,
                Reasoning: 'Fallback broad document tag when no specific topic rule matched',
            });
        }

        return {
            Tags: tags,
            IsValidContent: true,
        };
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
 * on raw Markdown documents and converts the resulting `GraphStageExecutionSummary` into a
 * {@link CandidateExtractionSet} ready for {@link ScoreGoldSetExtraction}.
 */
export async function RunRealPipelineExtraction(
    corpus: RealPipelineGoldCorpus,
    options: RealPipelineRunOptions,
): Promise<CandidateExtractionSet> {
    // Ensure classifier registration is retained by bundlers
    void DeterministicMarkdownKeywordClassifier;

    const segmentStage = new SegmentStage();
    const tagStage = new TagStage();
    const graphStage = new GraphStage();

    const contextUser = options.ContextUser ?? createOfflineEvalUser();
    const provider = options.Provider ?? createOfflineEvalProvider();
    const resolvedTierConfig =
        !options.AIConfigurationID && options.ModelTier
            ? await ResolveExtractionTierConfig(options.ModelTier, contextUser, provider)
            : null;
    const effectiveOptions: RealPipelineRunOptions = resolvedTierConfig
        ? { ...options, AIConfigurationID: resolvedTierConfig.ConfigurationID }
        : options;
    const documents: CandidateDocumentExtraction[] = [];

    for (const doc of corpus.Documents) {
        const rawMarkdown = loadDocumentMarkdown(doc, effectiveOptions.RepoRoot);
        const extracted = await runThreeStagesForDocument(
            doc,
            rawMarkdown,
            segmentStage,
            tagStage,
            graphStage,
            contextUser,
            provider,
            effectiveOptions,
        );
        documents.push(extracted);
    }

    return {
        ExtractorName:
            effectiveOptions.ExtractorName ??
            (effectiveOptions.ModelExtractor
                ? 'Wave1b-ModelExtractor'
                : effectiveOptions.ModelTier
                  ? `Wave1b-${effectiveOptions.ModelTier}`
                  : effectiveOptions.AIConfigurationID
                    ? 'Wave1b-ManagedPrompt'
                    : 'Wave1b-UnconfiguredSkip'),
        Documents: documents,
        GlobalSameAsLinks: [],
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
): Promise<CandidateDocumentExtraction> {
    const store = new RealPipelineEvalOverlayStore(
        doc.ExistingConcepts ?? [],
        doc.GroundingTargets ?? [],
    );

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
            GraphOverlay: {
                EnableGraphOverlay: true,
                GraphID: 'canon-wave0-real-eval-graph',
                ConceptTaxonomyMode: 'propose-only',
                AuthorityTier: doc.AuthorityTier,
                GroundingMode: 'full-canon',
                ConceptMatchThreshold: 0.82,
                ...(options.AIConfigurationID ? { AIConfigurationID: options.AIConfigurationID } : {}),
            },
            GraphOverlayStore: store,
            ...(options.ModelExtractor ? { ModelExtractor: options.ModelExtractor } : {}),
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

    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    return convertGraphSummaryToCandidate(doc, summary, graphOutcome.Status, graphOutcome.Message);
}

function convertGraphSummaryToCandidate(
    doc: RealPipelineGoldDocument,
    summary: GraphStageExecutionSummary | undefined,
    graphStageStatus: StageOutcomeStatus,
    graphStageMessage: string | null,
): CandidateDocumentExtraction {
    if (!summary) {
        return {
            DocumentID: doc.DocumentID,
            Concepts: [],
            Edges: [],
            SameAsLinks: [],
            GraphStageStatus: graphStageStatus,
            GraphStageMessage: graphStageMessage,
        };
    }

    const targetNameByID = new Map<string, string>();
    for (const target of doc.GroundingTargets ?? []) {
        targetNameByID.set(target.RecordID, target.Name);
    }
    const existingNameByID = new Map<string, string>();
    for (const existing of doc.ExistingConcepts ?? []) {
        existingNameByID.set(existing.ConceptID, existing.Name);
    }
    const synthesizedNameByID = new Map<string, string>();
    for (const synth of summary.SynthesizedResults) {
        if (synth.ConceptID) {
            synthesizedNameByID.set(synth.ConceptID, synth.Concept.Name);
        }
    }

    const concepts: ExtractedConcept[] = [];
    const edges: ExtractedEdge[] = [];
    const promptRunIDSet = new Set<string>();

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
            edges.push({
                SourceName: resolveRecordIDToName(edge.SourceRecordID, targetNameByID, existingNameByID, synthesizedNameByID),
                EdgeTypeName: edge.EdgeTypeName,
                TargetName: resolveRecordIDToName(edge.TargetRecordID, targetNameByID, existingNameByID, synthesizedNameByID),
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
    targetNameByID: ReadonlyMap<string, string>,
    existingNameByID: ReadonlyMap<string, string>,
    synthesizedNameByID: ReadonlyMap<string, string>,
): string {
    if (recordID.startsWith('concept:')) {
        return recordID.slice('concept:'.length);
    }
    return (
        synthesizedNameByID.get(recordID) ??
        targetNameByID.get(recordID) ??
        existingNameByID.get(recordID) ??
        recordID
    );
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
