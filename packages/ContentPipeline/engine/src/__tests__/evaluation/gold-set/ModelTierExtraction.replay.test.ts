import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    BasePipelineStage,
    type ClassifiedTag,
    type ContentChunkSeedInput,
    type ExistingGraphConceptSeed,
    type ExtractSectionConceptsRequest,
    type ExtractSectionConceptsResult,
    type GraphExtractionEdgeTypeRule,
    type IGraphModelExtractor,
    type SchemaGroundingTarget,
    type StageContext,
    type SynthesizedGraphConcept,
    type SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    ValidateModelExtractionOutput,
} from '../../../graph/ModelExtractionOutputValidator.js';
import { KNOWN_GRAPH_EDGE_TYPES } from '../../../ManagedPromptConceptSynthesizer.js';
import {
    GRAPH_STAGE,
    GraphStage,
    type GraphStageExecutionSummary,
    type GraphStageUpsertStatus,
    type IGraphOverlayStore,
} from '../../../stages/GraphStage.js';
import { MAX_GRAPH_SECTION_CONCURRENCY } from '../../../stages/GraphStageSectionExecutor.js';
import { MAX_GRAPH_DOC_CONCURRENCY } from '../../../BoundedConcurrency.js';
import { TAG_STAGE } from '../../../stages/TagStage.js';
import {
    BuildDraftTierVarianceReport,
    BuildModelTierBaselineSnapshot,
    CANON_DRAFT_AI_CONFIGURATION_NAME,
    CANON_STRONG_AI_CONFIGURATION_NAME,
    CreateAsyncSemaphore,
    GRAPH_EXTRACTION_PROMPT_NAME,
    MAX_EVAL_CONCURRENT_MODEL_CALLS,
    PRE_D72_ARCHIVE_FILENAME,
    REAL_DOCS_GOLD_CORPUS,
    RunRealPipelineExtraction,
    VerifyD73ScorerRescoreArtifact,
    VerifyDraftTierVarianceReport,
    VerifyModelTierBaselineSnapshot,
    type CandidateExtractionSet,
    type D73ScorerRescoreArtifact,
    type DraftTierVarianceReport,
    type ModelTierBaselineSnapshot,
    type PreD72PredictionsArchive,
    type RealPipelineGoldCorpus,
    type ResolvedExtractionTierConfig,
} from '../../../evaluation/gold-set/index.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');
const GOLD_SET_DIR = resolve(__dirname, '../../../evaluation/gold-set');
const SG5_REPLAY_FIXTURE_PATH = resolve(
    REPO_ROOT,
    'packages/TestingFramework/integration-test-suite/src/checks/fixtures/sg5-gemini4-hydrogen-replay.json',
);

interface RecordedSg5Fixture {
    readonly model: string;
    readonly effortLevel: string;
    readonly sections: Readonly<Record<string, { readonly rawText: string; readonly costUSD?: number }>>;
}

class InMemoryReplayOverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public PersistedConcepts: Array<{ ID: string; Status: GraphStageUpsertStatus; Concept: SynthesizedGraphConcept }> = [];
    public PersistedEdges: Array<{ ConceptID: string; Status: GraphStageUpsertStatus; Edge: SynthesizedGraphEdge }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }

    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadEdgeTypeRules(): Promise<GraphExtractionEdgeTypeRule[]> {
        return [...KNOWN_GRAPH_EDGE_TYPES];
    }

    public async LoadItemChunks(): Promise<ContentChunkSeedInput[]> {
        return this.Chunks;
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
        status: GraphStageUpsertStatus,
    ): Promise<string> {
        const id = concept.ExistingConceptID ?? `replay-concept-${this.PersistedConcepts.length + 1}`;
        this.PersistedConcepts.push({ ID: id, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        _graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
    ): Promise<number> {
        for (const e of edges) {
            this.PersistedEdges.push({ ConceptID: conceptID, Status: status, Edge: e });
        }
        return edges.length;
    }
}

function makeTierConfig(tier: 'STRONG' | 'DRAFT'): ResolvedExtractionTierConfig {
    return {
        Tier: tier,
        ConfigurationID: tier === 'STRONG' ? 'A8CF6699-BDE9-4F9C-85F6-EA1F6F9EA68D' : 'AA044309-9DEA-434B-BE38-D261B100BF33',
        ConfigurationName: tier === 'STRONG' ? CANON_STRONG_AI_CONFIGURATION_NAME : CANON_DRAFT_AI_CONFIGURATION_NAME,
        PromptID: '6512D99A-3A12-4CA8-A9C5-C27154B03F1D',
        PromptName: GRAPH_EXTRACTION_PROMPT_NAME,
        PrimaryBinding: {
            PromptModelID: `pm-${tier.toLowerCase()}`,
            ModelID: `model-${tier.toLowerCase()}`,
            ModelName: `Synthetic-${tier}-Model`,
            APIName: `synthetic-${tier.toLowerCase()}`,
            VendorID: 'vendor-google',
            VendorName: 'Google',
            ConfigurationID: tier === 'STRONG' ? 'A8CF6699-BDE9-4F9C-85F6-EA1F6F9EA68D' : 'AA044309-9DEA-434B-BE38-D261B100BF33',
            Priority: 10,
            EffortLevel: tier === 'STRONG' ? 100 : 20,
            ModelIsActive: true,
        },
        AllBindings: [],
    };
}

function makeDeterministicCandidate(conceptSliceCount: number, costPerDoc: number): CandidateExtractionSet {
    return {
        ExtractorName: `ReplayUnitTest-${conceptSliceCount}`,
        Documents: REAL_DOCS_GOLD_CORPUS.Documents.map((doc, idx) => ({
            DocumentID: doc.DocumentID,
            Concepts: doc.Concepts.slice(0, conceptSliceCount).map((c) => ({
                Name: c.CanonicalName,
                ConceptType: c.ConceptType,
                Synonyms: [...c.Synonyms],
            })),
            Edges: doc.Edges.slice(0, 1).map((e) => ({
                SourceName: e.SourceName,
                EdgeTypeName: e.EdgeTypeName,
                TargetName: e.TargetName,
            })),
            ModelCallCount: 2,
            AccumulatedCostUSD: costPerDoc,
            CostUnknown: false,
            PromptRunIDs: [`run-${idx}-${conceptSliceCount}`],
        })),
    };
}

describe('Model Tier Extraction Replay Verification (labeled replay — D57 / D59 / Finding 20)', () => {
    it('re-scores a stored model baseline snapshot identically and catches any metric or spend drift (Finding 20)', () => {
        const strongSnap = BuildModelTierBaselineSnapshot(
            makeTierConfig('STRONG'),
            REAL_DOCS_GOLD_CORPUS,
            makeDeterministicCandidate(3, 0.012),
        );
        const rescored = VerifyModelTierBaselineSnapshot(strongSnap, REAL_DOCS_GOLD_CORPUS, 'STRONG');
        expect(rescored.MicroConceptMetrics).toEqual(strongSnap.ScoreReport.MicroConceptMetrics);
        expect(rescored.MicroEdgeMetrics).toEqual(strongSnap.ScoreReport.MicroEdgeMetrics);

        // Mutating a stored metric must fail deterministic replay immediately
        const tamperedMetricSnap: ModelTierBaselineSnapshot = {
            ...strongSnap,
            ScoreReport: {
                ...strongSnap.ScoreReport,
                MicroConceptMetrics: {
                    ...strongSnap.ScoreReport.MicroConceptMetrics,
                    F1: strongSnap.ScoreReport.MicroConceptMetrics.F1 + 0.01,
                },
            },
        };
        expect(() => VerifyModelTierBaselineSnapshot(tamperedMetricSnap, REAL_DOCS_GOLD_CORPUS, 'STRONG')).toThrow(
            'MicroConceptMetrics drifted',
        );

        // Mutating recorded spend must fail deterministic replay immediately
        const tamperedSpendSnap: ModelTierBaselineSnapshot = {
            ...strongSnap,
            SpendTelemetry: {
                ...strongSnap.SpendTelemetry,
                TotalCostUSD: strongSnap.SpendTelemetry.TotalCostUSD + 0.5,
            },
        };
        expect(() => VerifyModelTierBaselineSnapshot(tamperedSpendSnap, REAL_DOCS_GOLD_CORPUS, 'STRONG')).toThrow(
            'TotalCostUSD drifted',
        );
    });

    it('builds and validates >= 5 DRAFT-tier variance runs with exact min/max/mean/stddev and spend parity', () => {
        const draftConfig = makeTierConfig('DRAFT');
        const snapshots = [1, 2, 2, 3, 2].map((sliceCount, i) =>
            BuildModelTierBaselineSnapshot(
                draftConfig,
                REAL_DOCS_GOLD_CORPUS,
                makeDeterministicCandidate(sliceCount, 0.002 + i * 0.0001),
            ),
        );
        const variance = BuildDraftTierVarianceReport(snapshots);
        expect(() => VerifyDraftTierVarianceReport(variance, REAL_DOCS_GOLD_CORPUS.Version)).not.toThrow();
        expect(variance.RunCount).toBe(5);
        expect(variance.ConceptF1Stats.Min).toBeLessThanOrEqual(variance.ConceptF1Stats.Mean);
        expect(variance.ConceptF1Stats.Mean).toBeLessThanOrEqual(variance.ConceptF1Stats.Max);
        expect(variance.ConceptF1Stats.StdDev).toBeGreaterThan(0);
        for (const run of variance.Runs) {
            expect(run.PredictedDocuments).toHaveLength(REAL_DOCS_GOLD_CORPUS.Documents.length);
        }

        // Fewer than 5 runs must be rejected
        expect(() => BuildDraftTierVarianceReport(snapshots.slice(0, 4))).toThrow('at least 5');

        // Tampering with distribution stats must fail verification
        const tamperedVariance: DraftTierVarianceReport = {
            ...variance,
            ConceptF1Stats: { ...variance.ConceptF1Stats, Mean: variance.ConceptF1Stats.Mean + 0.05 },
        };
        expect(() => VerifyDraftTierVarianceReport(tamperedVariance, REAL_DOCS_GOLD_CORPUS.Version)).toThrow(
            'ConceptF1Stats drifted',
        );
    });

    it('rejects ephemeral-concept: edge endpoints in BuildModelTierBaselineSnapshot and records every section PromptRunID + RawModelOutputs in RunRealPipelineExtraction (Findings 129 & 132)', async () => {
        const strongConfig = makeTierConfig('STRONG');
        const badCandidate = makeDeterministicCandidate(1, 0.01);
        const contaminatedCandidate: CandidateExtractionSet = {
            ...badCandidate,
            Documents: badCandidate.Documents.map((d, i) =>
                i === 0
                    ? {
                          ...d,
                          Edges: [
                              {
                                  SourceName: 'ephemeral-concept:canon-wave0-real-eval-graph:bad-concept',
                                  EdgeTypeName: 'Governs',
                                  TargetName: 'MJ: AI Agents',
                              },
                          ],
                      }
                    : d,
            ),
        };
        expect(() => BuildModelTierBaselineSnapshot(strongConfig, REAL_DOCS_GOLD_CORPUS, contaminatedCandidate)).toThrow(
            'ephemeral-concept:',
        );

        // Verify RunRealPipelineExtraction captures PromptRunIDs for 0-concept sections, resolves ephemeral IDs, and separates RawModelOutputs
        const twoSectionCorpus: RealPipelineGoldCorpus = {
            CorpusName: 'RawAndConvertedSeparationTest',
            Version: '1.0.0',
            Documents: [
                {
                    DocumentID: 'doc-two-sec',
                    Title: 'Two Section Policy Doc',
                    Domain: 'Governance & Policy',
                    ContentSourceID: 'src-test',
                    ContentSourceName: 'Test Source',
                    AuthorityTier: 'ExecutiveSOP',
                    RepoRelativePath: 'guides/doc-two-sec.md',
                    Chunks: [],
                    RawMarkdown:
                        '# Section One\nThis section introduces Policy Alpha which governs Process Beta in daily operations.\n\n' +
                        '# Section Two\nThis closing note has no domain concepts or edges to extract at all.',
                    Concepts: [],
                    Edges: [],
                },
            ],
        };

        let callSeq = 0;
        const stubExtractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                callSeq++;
                const runId = `prompt-run-${callSeq}`;
                if (callSeq === 1) {
                    return {
                        Concepts: [
                            {
                                Name: 'Policy Alpha',
                                ConceptType: 'Policy',
                                Synonyms: [],
                                AuthorityTier: 'ExecutiveSOP',
                                Description: 'Governs Process Beta',
                                SourceSectionID: req.Section.SectionID,
                            },
                            {
                                Name: 'Process Beta',
                                ConceptType: 'Process',
                                Synonyms: [],
                                AuthorityTier: 'ExecutiveSOP',
                                Description: 'Governed by Policy Alpha',
                                SourceSectionID: req.Section.SectionID,
                            },
                        ],
                        Edges: [
                            {
                                SourceEntityName: 'MJ: Graph Concepts',
                                SourceRecordID: 'concept:Policy Alpha',
                                EdgeTypeName: 'Governs',
                                TargetEntityName: 'MJ: Graph Concepts',
                                TargetRecordID: 'concept:Process Beta',
                                Origin: 'Inferred',
                            },
                        ],
                        PromptRunID: runId,
                        CostUSD: 0.002,
                        ModelResolved: true,
                    };
                }
                // Second section intentionally returns 0 concepts and 0 edges, yet its PromptRunID must be recorded
                return {
                    Concepts: [],
                    Edges: [],
                    PromptRunID: runId,
                    CostUSD: 0.001,
                    ModelResolved: true,
                };
            },
        };

        const extracted = await RunRealPipelineExtraction(twoSectionCorpus, {
            RepoRoot: REPO_ROOT,
            ModelExtractor: stubExtractor,
        });

        expect(extracted.Documents).toHaveLength(1);
        const doc = extracted.Documents[0];
        expect(doc.ModelCallCount).toBe(callSeq);
        expect(doc.PromptRunIDs).toHaveLength(callSeq);
        expect(extracted.RawModelOutputs).toHaveLength(1);
        expect(extracted.RawModelOutputs![0].Sections).toHaveLength(callSeq);
        expect(doc.Edges.some((e) => e.SourceName === 'Policy Alpha' && e.TargetName === 'Process Beta')).toBe(true);
        expect(JSON.stringify(doc)).not.toContain('ephemeral-concept:');
    });

    it('replays the committed recorded SG5 model JSON through GraphStage and ValidateModelExtractionOutput (labeled replay)', async () => {
        expect(existsSync(SG5_REPLAY_FIXTURE_PATH)).toBe(true);
        const fixture = JSON.parse(readFileSync(SG5_REPLAY_FIXTURE_PATH, 'utf8')) as RecordedSg5Fixture;

        const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
        expect(stage).toBeInstanceOf(GraphStage);

        const store = new InMemoryReplayOverlayStore();
        store.ExistingConcepts = [
            {
                ConceptID: 'CONCEPT-PARENT-MEMBERSHIP-GOV',
                Name: 'Membership Governance',
                ConceptType: 'Domain',
                Status: 'Approved',
                AuthorityTier: 'Bylaws',
            },
        ];
        store.GroundingTargets = [
            {
                EntityName: 'MJ: Entities',
                RecordID: 'b420ff22-0e66-ef11-a752-c0a5e8accb22',
                Name: 'Content Source Retention Policy',
                SynonymsOrKeywords: ['Dues Grace Period Policy'],
            },
        ];
        store.Chunks = [
            {
                ChunkID: 'CHK-BYLAWS-101',
                ContentItemID: 'ITEM-MANUAL-101',
                ContentSourceID: 'SRC-BYLAWS',
                ContentItemTitle: 'Association Bylaws',
                HeadingPath: 'Membership Governance > Section 4.2 Dues Grace Period Policy',
                Text: 'Per Association Bylaws, the Dues Grace Period Policy grants 60 days past due date before suspension.',
                Tags: ['Dues Grace Period Policy'],
                AuthorityTier: 'Bylaws',
            },
            {
                ChunkID: 'CHK-SOP-202',
                ContentItemID: 'ITEM-MANUAL-101',
                ContentSourceID: 'SRC-DEPT-SOP',
                ContentItemTitle: 'Staff Billing Handbook',
                HeadingPath: 'Membership Governance > Section 2.1 Dues Grace Period Policy',
                Text: 'In daily practice, the Dues Grace Period Policy grants 90 days past due date before suspension.',
                Tags: ['Dues Grace Period Policy'],
                AuthorityTier: 'DepartmentPractice',
            },
        ];

        const record = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', 'https://canon.test/bylaws.pdf', 'ITEM-MANUAL-101'),
        );
        record.Propose('Title', 'Association Bylaws & Billing Handbook', 0.95, 'Extract');
        const tags: ClassifiedTag[] = [{ Name: 'Dues Grace Period Policy', Score: 0.96 }];
        record.SetExtension(TAG_STAGE, 'tags', tags);

        const replayExtractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                const recorded = fixture.sections[req.Section.SectionID];
                expect(recorded, `Recorded SG5 replay missing section '${req.Section.SectionID}'`).toBeDefined();
                const validated = ValidateModelExtractionOutput(recorded.rawText, {
                    GraphID: req.GraphID,
                    ContentItemID: req.Section.ContentItemID,
                    ContentSourceID: req.Section.ContentSourceID,
                    SectionID: req.Section.SectionID,
                    SectionAlias: EXTRACTION_SECTION_ALIAS,
                    ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                    HeadingPath: req.Section.Hints.HeadingPath,
                    AuthorityTier: req.Section.Hints.AuthorityTier ?? req.OverlayConfig.AuthorityTier,
                    AuthorityTierID: req.OverlayConfig.AuthorityTierID,
                    DocumentTags: req.Section.Hints.Tags,
                    ExistingConcepts: req.ExistingConcepts,
                    ConceptTypes: req.ConceptTypes,
                    GroundingTargets: req.GroundingTargets,
                    EdgeTypeRules: req.EdgeTypeRules.length > 0 ? req.EdgeTypeRules : KNOWN_GRAPH_EDGE_TYPES,
                });
                return {
                    Concepts: validated.Concepts,
                    Edges: validated.Edges,
                    ModelResolved: true,
                    CostUSD: recorded.costUSD ?? null,
                    RejectedEntryCount: validated.Rejected.length,
                };
            },
        };

        const user = new UserInfo();
        user.ID = '00000000-0000-0000-0000-000000000001';
        const minimalProvider: Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> = {
            Entities: [],
            Applications: [],
            CurrentUser: user,
        };
        const stageCtx: StageContext = {
            ContextUser: user,
            Provider: minimalProvider as IMetadataProvider,
            Configuration: {
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'GRAPH-CANON-REPLAY-UNIT',
                    TargetGraphType: 'Canon',
                    IsCanon: true,
                    AuthorityTier: 'Bylaws',
                    GroundingMode: 'full-canon',
                },
                GraphOverlayStore: store,
                AllowLegacyInMemoryWithoutVectors: true,
                ModelExtractor: replayExtractor,
            },
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
            Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
            ResolveAccess: async () => null,
        };

        const outcome = await stage!.Run(record, stageCtx);
        expect(outcome.Status).toBe('Complete');
        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        expect(summary?.ModelCallCount).toBe(2);
        expect(summary?.PersistedConceptCount).toBe(1);
        expect(store.PersistedConcepts[0].Status).toBe('Proposed');

        const edgeTypes = new Set(store.PersistedEdges.map((e) => e.Edge.EdgeTypeName));
        // Finding 214: section does not apply Dues Grace Period Policy to the unrelated Content Source Retention Policy entity.
        for (const required of ['SourcedFrom', 'Mentions', 'BroaderThan', 'Contradicts']) {
            expect(edgeTypes.has(required), `SG5 replay must persist '${required}' edge`).toBe(true);
        }
        expect(edgeTypes.has('Governs'), 'SG5 must not emit Governs to unrelated entity').toBe(false);
        expect(edgeTypes.has('Describes'), 'SG5 must not emit Describes for Policy concept').toBe(false);
    });

    const strongPath = resolve(GOLD_SET_DIR, 'wave1b-model-baseline-strong.json');
    const draftPath = resolve(GOLD_SET_DIR, 'wave1b-model-baseline-draft.json');
    const variancePath = resolve(GOLD_SET_DIR, 'wave1b-draft-tier-variance.json');
    const hasCommittedLiveBaselines =
        existsSync(strongPath) && existsSync(draftPath) && existsSync(variancePath);

    it.runIf(hasCommittedLiveBaselines)(
        're-scores committed STRONG and DRAFT live baseline snapshots and >=5-run variance artifact identically',
        () => {
            const strongBaseline = JSON.parse(readFileSync(strongPath, 'utf8')) as ModelTierBaselineSnapshot;
            const draftBaseline = JSON.parse(readFileSync(draftPath, 'utf8')) as ModelTierBaselineSnapshot;
            const varianceReport = JSON.parse(readFileSync(variancePath, 'utf8')) as DraftTierVarianceReport;

            VerifyModelTierBaselineSnapshot(strongBaseline, REAL_DOCS_GOLD_CORPUS, 'STRONG');
            VerifyModelTierBaselineSnapshot(draftBaseline, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
            VerifyDraftTierVarianceReport(varianceReport, REAL_DOCS_GOLD_CORPUS.Version);

            const d73Path = resolve(GOLD_SET_DIR, 'wave1b-d73-scorer-rescore.json');
            const preD72Path = resolve(GOLD_SET_DIR, PRE_D72_ARCHIVE_FILENAME);
            expect(existsSync(d73Path), 'Committed D73 rescore artifact wave1b-d73-scorer-rescore.json must exist (Finding 212)').toBe(true);
            expect(existsSync(preD72Path), `Immutable pre-D72 archive ${PRE_D72_ARCHIVE_FILENAME} must exist (Finding 216)`).toBe(true);
            const d73Artifact = JSON.parse(readFileSync(d73Path, 'utf8')) as D73ScorerRescoreArtifact;
            const preD72Archive = JSON.parse(readFileSync(preD72Path, 'utf8')) as PreD72PredictionsArchive;
            expect(d73Artifact.SchemaVersion).toBe('canon-wave1b-d73-scorer-rescore/v1');
            expect(d73Artifact.BaselineScorerVersion).toBe('1.3.0');
            expect(d73Artifact.RescoredScorerVersion).toBe('1.4.1');
            VerifyModelTierBaselineSnapshot(preD72Archive.Strong, REAL_DOCS_GOLD_CORPUS, 'STRONG');
            VerifyModelTierBaselineSnapshot(preD72Archive.Draft, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
            VerifyDraftTierVarianceReport(preD72Archive.DraftVariance, REAL_DOCS_GOLD_CORPUS.Version);
            VerifyD73ScorerRescoreArtifact(
                d73Artifact,
                REAL_DOCS_GOLD_CORPUS,
                preD72Archive.Strong,
                preD72Archive.Draft,
                preD72Archive.DraftVariance,
                PRE_D72_ARCHIVE_FILENAME,
            );

            // Finding 225: positive replay assertion that a recorded Policy whose section explicitly names its
            // target MJ entity emits a Governs edge (concept -> MJ: Entities) in committed D72 v2 output.
            const doc01Pred = strongBaseline.PredictedDocuments.find((d) => d.DocumentID === 'real-doc-01-agent-permissions');
            expect(doc01Pred).toBeDefined();
            const doc01Raw = strongBaseline.RawModelOutputs?.find((d) => d.DocumentID === 'real-doc-01-agent-permissions');
            expect(doc01Raw).toBeDefined();
            const positiveGovernsRaw = (doc01Raw?.Sections ?? []).flatMap((s) => s.Edges ?? []).filter(
                (e) => e.EdgeTypeName === 'Governs' && e.TargetEntityName === 'MJ: Entities' && e.TargetRecordID === 'ent-ai-agents',
            );
            expect(positiveGovernsRaw.length, 'Recorded real-doc-01 output must contain positive Policy -> MJ: Entities Governs edge (Finding 225)').toBeGreaterThan(0);
            const positiveGovernsPred = (doc01Pred?.Edges ?? []).filter(
                (e) => e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agents',
            );
            expect(positiveGovernsPred.length, 'Converted real-doc-01 predictions must preserve Governs -> MJ: AI Agents edge (Finding 225)').toBeGreaterThan(0);
        },
    );

    it('CreateAsyncSemaphore transfers slot ownership cleanly without concurrent overshoot and validates limits (SF3)', async () => {
        for (const bad of [Number.NaN, 0, -2, 1.5, Number.POSITIVE_INFINITY]) {
            expect(() => CreateAsyncSemaphore(bad)).toThrow(/Invalid MaxConcurrentModelCalls/);
        }

        const runWithSlot = CreateAsyncSemaphore(2);
        let active = 0;
        let peakActive = 0;
        await Promise.all(
            Array.from({ length: 24 }, (_, idx) =>
                runWithSlot(async () => {
                    active++;
                    peakActive = Math.max(peakActive, active);
                    try {
                        await new Promise((r) => setTimeout(r, (idx % 4) + 1));
                    } finally {
                        active--;
                    }
                }),
            ),
        );
        expect(peakActive).toBe(2);
        expect(active).toBe(0);
    });

    it('CreateAsyncSemaphore(1) blocks a synchronous mid-handoff caller from running alongside a woken waiter (SF3)', async () => {
        const sem = CreateAsyncSemaphore(1);
        let active = 0;
        let peakActive = 0;

        let releaseGate1!: () => void;
        const gate1 = new Promise<void>((resolve) => {
            releaseGate1 = resolve;
        });
        let signalTask1Started!: () => void;
        const task1Started = new Promise<void>((resolve) => {
            signalTask1Started = resolve;
        });

        const task1 = sem(async () => {
            active++;
            peakActive = Math.max(peakActive, active);
            signalTask1Started();
            try {
                await gate1;
            } finally {
                active--;
            }
        });
        await task1Started;

        // Task 2 blocks in the waiters FIFO queue.
        const order: string[] = [];
        const task2 = sem(async () => {
            active++;
            peakActive = Math.max(peakActive, active);
            order.push('task2');
            try {
                await Promise.resolve();
            } finally {
                active--;
            }
        });
        await Promise.resolve();

        // Schedule task3 to acquire synchronously right after task1's finally wakes task2,
        // before task2's post-await continuation microtask executes.
        const task3 = gate1.then(() =>
            Promise.resolve().then(() =>
                sem(async () => {
                    active++;
                    peakActive = Math.max(peakActive, active);
                    order.push('task3');
                    try {
                        await Promise.resolve();
                    } finally {
                        active--;
                    }
                }),
            ),
        );

        releaseGate1();
        await Promise.all([task1, task2, task3]);
        expect(peakActive).toBe(1);
        expect(active).toBe(0);
        expect(order).toEqual(['task2', 'task3']);
    });

    it('RunRealPipelineExtraction rejects invalid document, section, and model call concurrency bounds (SF3, SF5)', async () => {
        const tinyCorpus: RealPipelineGoldCorpus = {
            CorpusName: 'TinyValidationCorpus',
            Version: '1.0.0',
            Documents: [
                {
                    DocumentID: 'tiny-doc-1',
                    Title: 'Tiny Doc',
                    RepoRelativePath: 'guides/AGENT_MEMORY_GUIDE.md',
                    RawMarkdown: '# Tiny\n\nPolicy rule text.\n',
                    AuthorityTier: 'ExecutiveSOP',
                    Concepts: [],
                    Edges: [],
                },
            ],
        };

        await expect(RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxDocumentConcurrency: 0 })).rejects.toThrow(
            /Invalid MaxDocumentConcurrency/,
        );
        await expect(
            RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxDocumentConcurrency: MAX_GRAPH_DOC_CONCURRENCY + 1 }),
        ).rejects.toThrow(/Invalid MaxDocumentConcurrency/);
        await expect(RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxSectionConcurrency: 1.5 })).rejects.toThrow(
            /Invalid MaxSectionConcurrency/,
        );
        await expect(
            RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxSectionConcurrency: MAX_GRAPH_SECTION_CONCURRENCY + 1 }),
        ).rejects.toThrow(/Invalid MaxSectionConcurrency/);
        await expect(
            RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxConcurrentModelCalls: Number.NaN }),
        ).rejects.toThrow(/Invalid MaxConcurrentModelCalls/);
        await expect(
            RunRealPipelineExtraction(tinyCorpus, { RepoRoot: REPO_ROOT, MaxConcurrentModelCalls: MAX_EVAL_CONCURRENT_MODEL_CALLS + 1 }),
        ).rejects.toThrow(/Invalid MaxConcurrentModelCalls/);
    });
});
