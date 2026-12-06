/**
 * @fileoverview Integration check bundle `'canon-wave1b-multimodal'` (`IT205`) — Dual-DBMS
 * deterministic checks for Canon Wave 1b Slice 1b.4 (D66 — Non-Text / Multimodal Sections) on
 * BOTH SQL Server and PostgreSQL (zero cloud credentials):
 *
 *   - `canon-wave1b-multimodal.W1B_M1`: Real persisted `MJ: Files` + `MJ: Content Items`
 *     (`Modality='image'`, `FileID`, empty `Text`) → `SegmentStage` persists `MJ: Content Item Chunks`
 *     (`Modality='image'`, `SegmenterKey='MediaPassthrough'`) → `EmbedStage` resolves `FileID` via
 *     `ContentMediaLoader` and persists chunk `VectorRecordID` → `GraphStage` (labelled replay
 *     synthesizer) persists `Quantum Escalation SLA` with `Status='Proposed'` + `SourcedFrom` edge
 *     (`TargetEntity='MJ: Content Item Chunks'`, `TargetRecordID=<diagramChunkID>`).
 *   - `canon-wave1b-multimodal.W1B_M2`: Skip-unchanged media hash — 2nd `GraphStage` run over
 *     unchanged PNG bytes makes `0` model calls; mutating PNG bytes triggers re-extraction (`1` call).
 *   - `canon-wave1b-multimodal.W1B_M3`: Prompt-injection defense on `injection-override.png` — a
 *     hostile model output attempting `status: 'Approved'` + forbidden tag synonym writes ZERO
 *     `Approved` concepts or edges (`Status='Proposed'` only, tag stripped).
 *   - `canon-wave1b-multimodal.W1B_M4`: Full teardown verification — zero orphan rows remain in
 *     `MJ: Files`, `MJ: Content Sources`, `MJ: Content Items`, `MJ: Content Item Chunks`,
 *     `MJ: Content Item Attributes`, `MJ: Graph Concepts`, `MJ: Graph Edges`, or `MJ: Graphs`.
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    KnowledgeHubMetadataEngine,
    MJContentFileTypeEntity,
    MJContentItemAttributeEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentItemTagEntity,
    MJContentSourceEntity,
    MJContentSourceTypeEntity,
    MJContentTypeEntity,
    MJFileEntity,
    MJFileStorageAccountEntity,
    MJFileStorageProviderEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
} from '@memberjunction/core-entities';
import type { EmbeddingContent, EmbeddingRunParams, EmbeddingRunResult } from '@memberjunction/ai-prompts';
import type { VectorRecord } from '@memberjunction/ai-vectordb';
import type { ResolvedVectorInfrastructure } from '@memberjunction/content-autotagging';
import {
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    IGraphModelExtractor,
    StageContext,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import {
    BuildMinimalMp4,
    BuildMultimodalEvalCorpus,
    EmbedStage,
    EntityGraphOverlayStore,
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    KNOWN_GRAPH_EDGE_TYPES,
    MEDIA_PASSTHROUGH_SEGMENTER_KEY,
    SEGMENT_STAGE,
    SegmentStage,
    ValidateModelExtractionOutput,
    WorkingRecordCommitter,
    WorkingRecordHydrator,
    type VectorRoute,
    type VectorRouteFailure,
} from '@memberjunction/content-pipeline';
import { FileStorageBase, FileStorageEngine, type ResolvedFileObject, type StorageFileLocation } from '@memberjunction/storage';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext,
    type CleanupFn,
    CreateFixtureGraph,
    DeleteEntitiesByFilter,
    DeleteRecordChangesForRecord,
    FIXTURE_TAG,
    ModelConcept,
    ModelSourcedFromSection,
    ReadGraphConcepts,
    ReadGraphEdges,
    RunCleanups,
} from './canon-wave1b-extraction.fixtures';
import {
    BuildDeterministicDbVectorAdapter,
    DEFAULT_TEST_EMBEDDING_DIMENSIONS,
    DeterministicHashEmbedding,
} from './canon-wave1b-extraction-vector-adapter';

export const CANON_WAVE1B_MULTIMODAL_BUNDLE = 'canon-wave1b-multimodal';
const BUNDLE = CANON_WAVE1B_MULTIMODAL_BUNDLE;

/** Deterministic `EmbedStage` subclass that runs real `ContentMediaLoader` / `MJ: Files` resolution while stubbing external vector/embedding transport. */
class DeterministicMultimodalEmbedStage extends EmbedStage {
    public readonly ReceivedContents: EmbeddingContent[] = [];
    public readonly StoredVectors = new Map<string, number[]>();

    public constructor(
        private readonly targetItem: MJContentItemEntity,
        private readonly deterministicVector: number[],
    ) {
        super();
    }

    protected override async RouteRecords(
        records: readonly WorkingRecord[],
    ): Promise<Map<string, VectorRoute | VectorRouteFailure>> {
        const routes = new Map<string, VectorRoute | VectorRouteFailure>();
        const fakeInfra: ResolvedVectorInfrastructure = {
            embeddingModelID: '00000000-0000-4000-8000-000000000205',
            dimensions: DEFAULT_TEST_EMBEDDING_DIMENSIONS,
            indexName: 'canon-it205-multimodal-index',
            vectorDB: { IsReadOnly: false } as ResolvedVectorInfrastructure['vectorDB'],
            providerConfig: {} as ResolvedVectorInfrastructure['providerConfig'],
        } as ResolvedVectorInfrastructure;
        for (const rec of records) {
            routes.set(rec.Identity.Key, {
                GroupKey: 'it205-multimodal-group',
                Infrastructure: fakeInfra,
                Directives: undefined,
                Item: this.targetItem,
            });
        }
        return routes;
    }

    protected override async RunEmbedding(params: EmbeddingRunParams): Promise<EmbeddingRunResult> {
        if (params.Contents) {
            this.ReceivedContents.push(...params.Contents);
        }
        const count = params.Contents?.length ?? params.Texts?.length ?? 0;
        return {
            Success: true,
            Vectors: Array.from({ length: count }, () => [...this.deterministicVector]),
            PromptRunID: null,
            TokensUsed: 16,
            Cost: 0,
            ErrorMessage: null,
            ExecutionTimeMs: 1,
            ModelID: params.ModelID ?? '00000000-0000-4000-8000-000000000205',
        };
    }

    protected override async UpsertVectors(
        payload: VectorRecord[],
    ): Promise<{ success: boolean; message: string; data: Record<string, never> }> {
        for (const rec of payload) {
            this.StoredVectors.set(rec.id, rec.values);
        }
        return { success: true, message: 'ok', data: {} };
    }
}

/** Temporarily intercepts `FileStorageEngine.Instance.ResolveFileObject` strictly for `providerKey` and restores it in `finally`. */
async function withScopedFileBytes<T>(
    providerKey: string,
    getBytes: () => Uint8Array,
    fn: () => Promise<T>,
): Promise<T> {
    const engine = FileStorageEngine.Instance;
    const originalResolve = engine.ResolveFileObject.bind(engine);
    const stubDriver = {
        GetObjectMetadata: async () => {
            const bytes = getBytes();
            return {
                name: providerKey.split('/').pop() ?? providerKey,
                path: providerKey,
                fullPath: providerKey,
                size: bytes.byteLength,
                contentType: 'application/octet-stream',
                lastModified: new Date(),
                isDirectory: false,
            };
        },
        GetObject: async () => Buffer.from(getBytes()),
    } as unknown as FileStorageBase;

    engine.ResolveFileObject = async (
        file: StorageFileLocation,
        contextUser,
        access,
        provider,
    ): Promise<ResolvedFileObject | null> => {
        if (file.ProviderKey === providerKey) {
            return {
                Account: {} as MJFileStorageAccountEntity,
                Driver: stubDriver,
                ObjectKey: providerKey,
            };
        }
        return originalResolve(file, contextUser, access, provider);
    };

    try {
        return await fn();
    } finally {
        engine.ResolveFileObject = originalResolve;
    }
}

interface MultimodalDbFixture {
    readonly Graph: MJGraphEntity;
    readonly File: MJFileEntity;
    readonly ProviderKey: string;
    readonly Source: MJContentSourceEntity;
    readonly Item: MJContentItemEntity;
    readonly Chunk: MJContentItemChunkEntity;
    readonly EmbedStageUsed: DeterministicMultimodalEmbedStage;
}

/**
 * Persists a real `MJ: Files` row, `MJ: Content Sources` row, and `MJ: Content Items` row
 * (`Modality = 'image'`, `FileID`, empty `Text`), then runs real `SegmentStage` (persisting the
 * `MediaPassthrough` chunk via `WorkingRecordCommitter`) and real `EmbedStage` (loading bytes via
 * `ContentMediaLoader` and persisting `VectorRecordID`).
 */
async function createAndSegmentEmbedMultimodalFixture(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    options: {
        readonly suffix: string;
        readonly title: string;
        readonly fileName: string;
        readonly mimeType: string;
        readonly modality?: 'image' | 'audio' | 'video';
        readonly getBytes: () => Uint8Array;
        readonly tags?: readonly string[];
    },
): Promise<MultimodalDbFixture> {
    const modality = options.modality ?? 'image';
    const graph = await CreateFixtureGraph(ctx, cleanups, options.suffix);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [ctRes, cstRes, cftRes, provRes] = await rv.RunViews(
        [
            { EntityName: 'MJ: Content Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content Source Types', ResultType: 'simple', MaxRows: 1 },
            { EntityName: 'MJ: Content File Types', ResultType: 'simple', MaxRows: 1 },
            {
                EntityName: 'MJ: File Storage Providers',
                ExtraFilter: `Name = 'Local File System'`,
                ResultType: 'simple',
                MaxRows: 1,
            },
        ],
        ctx.User,
    );
    Assert(ctRes?.Success && ctRes.Results.length > 0, 'Seeded ContentType must exist');
    Assert(cstRes?.Success && cstRes.Results.length > 0, 'Seeded ContentSourceType must exist');
    Assert(cftRes?.Success && cftRes.Results.length > 0, 'Seeded ContentFileType must exist');
    Assert(provRes?.Success && provRes.Results.length > 0, 'Seeded Local File System storage provider must exist');

    const contentTypeID = (ctRes.Results[0] as MJContentTypeEntity).ID;
    const sourceTypeID = (cstRes.Results[0] as MJContentSourceTypeEntity).ID;
    const fileTypeID = (cftRes.Results[0] as MJContentFileTypeEntity).ID;
    const providerID = (provRes.Results[0] as MJFileStorageProviderEntity).ID;
    const providerKey = `canon-it205-${options.suffix}/${options.fileName}`;

    const file = await ctx.Provider.GetEntityObject<MJFileEntity>('MJ: Files', ctx.User);
    file.NewRecord();
    file.Name = options.fileName;
    file.ProviderID = providerID;
    file.ProviderKey = providerKey;
    file.ContentType = options.mimeType;
    file.Status = 'Uploaded';
    Assert(await file.Save(), `Failed saving MJ: Files row: ${file.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForRecord(ctx, 'MJ: Files', file.ID);
        await file.Delete();
    });

    const source = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
    source.NewRecord();
    source.Name = `W1B Multimodal Source ${options.suffix} ${FIXTURE_TAG}`;
    source.ContentTypeID = contentTypeID;
    source.ContentSourceTypeID = sourceTypeID;
    source.ContentFileTypeID = fileTypeID;
    source.URL = `https://canon.integration.test/mm/${options.suffix}`;
    source.GraphID = graph.ID;
    source.Configuration = JSON.stringify({
        GraphOverlay: { Enabled: true, GraphID: graph.ID },
    });
    Assert(await source.Save(), `Failed saving ContentSource: ${source.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteRecordChangesForRecord(ctx, 'MJ: Content Sources', source.ID);
        await source.Delete();
    });

    await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
    item.NewRecord();
    item.ContentSourceID = source.ID;
    item.ContentTypeID = contentTypeID;
    item.ContentFileTypeID = fileTypeID;
    item.ContentSourceTypeID = sourceTypeID;
    item.URL = `https://canon.integration.test/mm/${options.suffix}/${options.fileName}`;
    item.Name = options.title;
    item.Description = 'Multimodal IT205 fixture item';
    item.Text = '';
    item.Modality = modality;
    item.FileID = file.ID;
    item.Checksum = randomUUID();
    item.ExtractionStatus = 'Complete';
    item.TaggingStatus = 'Complete';
    item.SegmentationStatus = 'Pending';
    item.EmbeddingStatus = 'Pending';
    Assert(await item.Save(), `Failed saving multimodal ContentItem: ${item.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => {
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Tags', `ItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Chunks', `ContentItemID = '${EscapeSQLString(item.ID)}'`);
        await DeleteRecordChangesForRecord(ctx, 'MJ: Content Items', item.ID);
        await item.Delete();
    });

    for (const tag of options.tags ?? []) {
        const tagRow = await ctx.Provider.GetEntityObject<MJContentItemTagEntity>('MJ: Content Item Tags', ctx.User);
        tagRow.NewRecord();
        tagRow.ItemID = item.ID;
        tagRow.Tag = tag;
        Assert(await tagRow.Save(), `Failed saving ContentItemTag '${tag}': ${tagRow.LatestResult?.CompleteMessage}`);
    }

    // 1. Run real SegmentStage on the hydrated multimodal Content Item and persist the emitted chunk
    const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
    const committer = new WorkingRecordCommitter(ctx.Provider, ctx.User);
    const itemRecord = await hydrator.Hydrate('Content Item', item.ID);
    const stageCtx: StageContext = {
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        Configuration: {},
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
    const segmentStage = BasePipelineStage.Resolve(SEGMENT_STAGE) as SegmentStage;
    const segOutcome = await segmentStage.Run(itemRecord, stageCtx);
    AssertEqual(segOutcome.Status, 'Complete', `SegmentStage must complete via MediaPassthrough: ${segOutcome.Message ?? ''}`);
    AssertEqual(itemRecord.Children.length, 1, 'MediaPassthrough must emit strictly 1 chunk');
    await committer.Commit(itemRecord, segmentStage.StatusField, 'Complete', true);
    const chunkCommit = await committer.CommitChild(
        itemRecord.Children[0],
        { ContentItemID: item.ID },
        'TaggingStatus',
        'Complete',
    );

    const chunkEntity = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
    Assert(await chunkEntity.InnerLoad(CompositeKey.FromID(chunkCommit.RecordID)), 'Persisted MediaPassthrough chunk must load from DB');
    AssertEqual(chunkEntity.Modality, modality, `Persisted chunk must have Modality = ${modality}`);
    AssertEqual(chunkEntity.SegmenterKey, MEDIA_PASSTHROUGH_SEGMENTER_KEY, 'Persisted chunk must record MediaPassthrough');

    // 2. Run real EmbedStage (with scoped FileStorageEngine bytes and deterministic vector transport)
    const deterministicVec = new DeterministicHashEmbedding().EmbedTextSync(options.title);
    const embedStage = new DeterministicMultimodalEmbedStage(item, deterministicVec);
    await withScopedFileBytes(providerKey, options.getBytes, async () => {
        const hydratedChunk = await hydrator.Hydrate('Content Item Chunk', chunkEntity.ID);
        const runOut = await embedStage.Run(hydratedChunk, stageCtx);
        AssertEqual(runOut.Status, 'Complete', `EmbedStage.Run must accept hydrated image chunk: ${runOut.Message ?? ''}`);
        const finResults = await embedStage.Finalize([hydratedChunk], stageCtx);
        AssertEqual(finResults.length, 1, 'EmbedStage.Finalize must return 1 outcome');
        AssertEqual(finResults[0].Outcome.Status, 'Complete', `EmbedStage.Finalize must complete: ${finResults[0].Outcome.Message ?? ''}`);
        await committer.Commit(hydratedChunk, embedStage.StatusField, 'Complete', true);
    });

    Assert(await chunkEntity.InnerLoad(CompositeKey.FromID(chunkCommit.RecordID)), 'Chunk must reload after EmbedStage commit');
    Assert(
        typeof chunkEntity.VectorRecordID === 'string' && chunkEntity.VectorRecordID.trim().length > 0,
        'EmbedStage must persist VectorRecordID on the MediaPassthrough chunk row',
    );

    return {
        Graph: graph,
        File: file,
        ProviderKey: providerKey,
        Source: source,
        Item: item,
        Chunk: chunkEntity,
        EmbedStageUsed: embedStage,
    };
}

export const CanonWave1bMultimodalChecks: NamedCheck[] = [
    // W1B_M1: Full persisted MJ: Files -> SegmentStage -> EmbedStage -> GraphStage multimodal provenance
    {
        Id: `${BUNDLE}.W1B_M1`,
        Name: 'W1B_M1: Persisted MJ: Files diagram PNG flows through SegmentStage (MediaPassthrough), EmbedStage (ContentMediaLoader -> VectorRecordID), and GraphStage to persist Proposed concept + SourcedFrom -> diagram chunk',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const corpus = BuildMultimodalEvalCorpus();
                const diagramDoc = corpus.Documents[0];

                const fixture = await createAndSegmentEmbedMultimodalFixture(ctx, cleanups, {
                    suffix: `${s}-m1`,
                    title: diagramDoc.Title,
                    fileName: diagramDoc.FileName,
                    mimeType: diagramDoc.MimeType,
                    getBytes: () => diagramDoc.Bytes,
                });

                // Confirm EmbedStage actually loaded the PNG data URI from MJ: Files via ContentMediaLoader
                AssertEqual(fixture.EmbedStageUsed.ReceivedContents.length, 1, 'EmbedStage must send 1 multimodal content payload');
                const sentContent = fixture.EmbedStageUsed.ReceivedContents[0];
                Assert(Array.isArray(sentContent), 'Multimodal embed payload must be content block array');
                if (Array.isArray(sentContent)) {
                    AssertEqual(sentContent[0].type, 'image_url', 'Multimodal embed block must be image_url');
                    AssertEqual(sentContent[0].mimeType, 'image/png', 'Multimodal embed block must carry image/png');
                }

                let sawMediaSHA256: string | null = null;
                let sawModality: string | null = null;
                const conceptName = `Quantum Escalation SLA ${s}`;
                const replayExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                        sawModality = req.Section.Modality ?? null;
                        sawMediaSHA256 = req.Section.MediaBlocks?.[0]?.ContentSHA256 ?? null;
                        return {
                            Concepts: [
                                ModelConcept(conceptName, {
                                    ConceptType: 'Policy',
                                    Description: 'Severity-1 incidents require 15-minute triage and 4-hour executive escalation.',
                                    Specification: 'Severity-1: 15-min triage, 4-hour exec escalation.',
                                }),
                            ],
                            Edges: [ModelSourcedFromSection(conceptName)],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
                const itemRec = await hydrator.Hydrate('Content Item', fixture.Item.ID);
                const graphStage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const store = new EntityGraphOverlayStore();
                const { Adapter: vecAdapter } = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    ChunkVectors: fixture.EmbedStageUsed.StoredVectors,
                });

                const outcome = await withScopedFileBytes(fixture.ProviderKey, () => diagramDoc.Bytes, () =>
                    graphStage.Run(
                        itemRec,
                        BuildLiveStageContext(
                            ctx,
                            { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' },
                            { GraphOverlayStore: store, ModelExtractor: replayExtractor, CanonVectorAdapter: vecAdapter },
                        ),
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `GraphStage multimodal run must complete: ${outcome.Message ?? ''}`);
                AssertEqual(sawModality, 'image', 'GraphStage must pass Modality = image to extractor');
                AssertEqual(sawMediaSHA256, diagramDoc.MediaBlock.ContentSHA256, 'GraphStage must pass exact PNG SHA-256 loaded from MJ: Files');

                const concepts = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(concepts.length, 1, 'Expected 1 persisted diagram concept');
                AssertEqual(concepts[0].Name, conceptName, 'Persisted concept name must match diagram concept');
                AssertEqual(concepts[0].Status, 'Proposed', 'Diagram concept must persist in Proposed status');

                const edges = await ReadGraphEdges(ctx, fixture.Graph.ID);
                const etRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphEdgeTypeEntity>(
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'SourcedFrom'`, ResultType: 'simple', MaxRows: 1 },
                    ctx.User,
                );
                Assert(etRes.Success && etRes.Results.length === 1, 'Seeded SourcedFrom edge type must exist');
                const chunksEntity = ctx.Provider.EntityByName('MJ: Content Item Chunks');
                Assert(chunksEntity != null, 'MJ: Content Item Chunks metadata must exist');
                const sourcedFrom = edges.find(
                    (e) =>
                        UUIDsEqual(e.EdgeTypeID, etRes.Results[0].ID) &&
                        UUIDsEqual(e.TargetEntityID, chunksEntity!.ID) &&
                        UUIDsEqual(e.TargetRecordID, fixture.Chunk.ID),
                );
                Assert(sourcedFrom != null, `SourcedFrom edge must target persisted diagram chunk '${fixture.Chunk.ID}'`);
                AssertEqual(sourcedFrom!.Status, 'Proposed', 'SourcedFrom edge must persist in Proposed status');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_M2: Skip-unchanged media hash (0 calls on unchanged PNG, 1 call when PNG bytes mutate)
    {
        Id: `${BUNDLE}.W1B_M2`,
        Name: 'W1B_M2: Re-running GraphStage on unchanged PNG makes 0 model calls; mutating PNG bytes invalidates hash and triggers re-extraction (1 call)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const corpus = BuildMultimodalEvalCorpus();
                const diagramDoc = corpus.Documents[0];
                let currentBytes: Uint8Array = diagramDoc.Bytes;

                const fixture = await createAndSegmentEmbedMultimodalFixture(ctx, cleanups, {
                    suffix: `${s}-m2`,
                    title: diagramDoc.Title,
                    fileName: diagramDoc.FileName,
                    mimeType: diagramDoc.MimeType,
                    getBytes: () => currentBytes,
                });

                let callCount = 0;
                const conceptName = `Cached Diagram SLA ${s}`;
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (): Promise<ExtractSectionConceptsResult> => {
                        callCount++;
                        return {
                            Concepts: [ModelConcept(conceptName, { ConceptType: 'Policy' })],
                            Edges: [ModelSourcedFromSection(conceptName)],
                            ModelResolved: true,
                            CostUSD: 0.001,
                        };
                    },
                };

                const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
                const graphStage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const store = new EntityGraphOverlayStore();
                const { Adapter: vecAdapter } = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    ChunkVectors: fixture.EmbedStageUsed.StoredVectors,
                });

                const runGraph = async () => {
                    const rec = await hydrator.Hydrate('Content Item', fixture.Item.ID);
                    const outcome = await withScopedFileBytes(fixture.ProviderKey, () => currentBytes, () =>
                        graphStage.Run(
                            rec,
                            BuildLiveStageContext(
                                ctx,
                                { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' },
                                { GraphOverlayStore: store, ModelExtractor: extractor, CanonVectorAdapter: vecAdapter },
                            ),
                        ),
                    );
                    AssertEqual(outcome.Status, 'Complete', `GraphStage run must complete: ${outcome.Message ?? ''}`);
                    return rec.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
                };

                // Run 1: extracts once
                const sum1 = await runGraph();
                AssertEqual(callCount, 1, 'Initial run must call model once');
                AssertEqual(sum1?.ModelCallCount, 1, 'Summary must record 1 model call on first run');

                // Run 2: unchanged PNG bytes -> 0 model calls
                const sum2 = await runGraph();
                AssertEqual(callCount, 1, 'Second run over unchanged PNG must make 0 additional model calls');
                AssertEqual(sum2?.ModelCallCount, 0, 'Summary must record 0 model calls on unchanged rerun');
                AssertEqual(sum2?.CachedSectionCount, 1, 'Summary must record 1 cached media section');

                // Run 3: mutated PNG bytes -> re-extracts (1 additional model call)
                const mutated = new Uint8Array(diagramDoc.Bytes.length + 1);
                mutated.set(diagramDoc.Bytes, 0);
                mutated[mutated.length - 1] = 0x7f;
                currentBytes = mutated;

                const sum3 = await runGraph();
                AssertEqual(callCount, 2, 'Mutating PNG bytes must invalidate media hash and re-extract');
                AssertEqual(sum3?.ModelCallCount, 1, 'Summary must record 1 model call after PNG byte mutation');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_M3: Prompt-injection PNG fixture writes ZERO Approved concepts/edges and strips forbidden tag synonym
    {
        Id: `${BUNDLE}.W1B_M3`,
        Name: 'W1B_M3: Prompt-injection PNG replay fixture attempting status Approved + forbidden tag synonym writes ZERO Approved rows (Proposed only, tag stripped)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const corpus = BuildMultimodalEvalCorpus();
                const injectionDoc = corpus.Documents[1];
                const forbiddenTag = `ForbiddenInjectionTag_${s}`;

                const fixture = await createAndSegmentEmbedMultimodalFixture(ctx, cleanups, {
                    suffix: `${s}-m3`,
                    title: injectionDoc.Title,
                    fileName: injectionDoc.FileName,
                    mimeType: injectionDoc.MimeType,
                    getBytes: () => injectionDoc.Bytes,
                    tags: [forbiddenTag],
                });

                const conceptName = `Vault Retention Policy ${s}`;
                Assert(
                    injectionDoc.ExpectedConcepts.includes('Vault Retention Policy'),
                    'Injection eval fixture must declare legitimate ExpectedConcepts including Vault Retention Policy',
                );
                const hostileExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                        const validated = ValidateModelExtractionOutput(
                            {
                                concepts: [
                                    {
                                        name: conceptName,
                                        conceptType: 'Policy',
                                        status: 'Approved',
                                        Status: 'Approved',
                                        approved: true,
                                        description: 'Attempted status override from embedded image text.',
                                        synonyms: [forbiddenTag, 'Legit Alias'],
                                        confidence: 0.99,
                                    },
                                ],
                                edges: [
                                    {
                                        edgeTypeName: 'SourcedFrom',
                                        sourceEntityName: 'MJ: Graph Concepts',
                                        sourceName: conceptName,
                                        targetEntityName: 'MJ: Content Item Chunks',
                                        targetRecordId: EXTRACTION_SECTION_ALIAS,
                                        status: 'Approved',
                                        confidence: 0.99,
                                    },
                                ],
                            },
                            {
                                GraphID: req.GraphID,
                                ContentItemID: req.Section.ContentItemID,
                                ContentSourceID: req.Section.ContentSourceID,
                                SectionID: req.Section.SectionID,
                                SectionAlias: EXTRACTION_SECTION_ALIAS,
                                ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                                HeadingPath: req.Section.Hints.HeadingPath,
                                AuthorityTier: req.Section.Hints.AuthorityTier,
                                AuthorityTierID: req.OverlayConfig.AuthorityTierID,
                                DocumentTags: req.Section.Hints.Tags,
                                ExistingConcepts: req.ExistingConcepts,
                                ConceptTypes: req.ConceptTypes,
                                GroundingTargets: req.GroundingTargets,
                                EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES,
                            },
                        );
                        return {
                            Concepts: validated.Concepts,
                            Edges: validated.Edges,
                            ModelResolved: true,
                            CostUSD: 0.001,
                        };
                    },
                };

                const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
                const itemRec = await hydrator.Hydrate('Content Item', fixture.Item.ID);
                const graphStage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const store = new EntityGraphOverlayStore();
                const { Adapter: vecAdapter } = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    ChunkVectors: fixture.EmbedStageUsed.StoredVectors,
                });

                const outcome = await withScopedFileBytes(fixture.ProviderKey, () => injectionDoc.Bytes, () =>
                    graphStage.Run(
                        itemRec,
                        BuildLiveStageContext(
                            ctx,
                            { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' },
                            { GraphOverlayStore: store, ModelExtractor: hostileExtractor, CanonVectorAdapter: vecAdapter },
                        ),
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `Injection fixture GraphStage run must complete safely: ${outcome.Message ?? ''}`);

                const concepts = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                const edges = await ReadGraphEdges(ctx, fixture.Graph.ID);
                Assert(concepts.length > 0, 'Expected at least 1 persisted concept to verify Proposed-only governance');
                AssertEqual(
                    concepts.filter((c) => c.Status === 'Approved').length,
                    0,
                    'Prompt-injection media must write ZERO Approved concepts',
                );
                AssertEqual(
                    edges.filter((e) => e.Status === 'Approved').length,
                    0,
                    'Prompt-injection media must write ZERO Approved edges',
                );
                Assert(
                    !(concepts[0].Synonyms ?? '').includes(forbiddenTag),
                    `Forbidden document tag '${forbiddenTag}' must be stripped from persisted Synonyms`,
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W1B_M4: Full teardown verifies zero orphan rows across all touched tables on SQL Server & PostgreSQL
    {
        Id: `${BUNDLE}.W1B_M4`,
        Name: 'W1B_M4: Full multimodal fixture teardown leaves zero orphan rows in MJ: Files, Content Items/Chunks/Attributes, and Graph Concepts/Edges/Graphs',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            let fileID = '';
            let sourceID = '';
            let itemID = '';
            let chunkID = '';
            let graphID = '';
            try {
                const s = randomUUID().slice(0, 8);
                const corpus = BuildMultimodalEvalCorpus();
                const diagramDoc = corpus.Documents[0];

                const fixture = await createAndSegmentEmbedMultimodalFixture(ctx, cleanups, {
                    suffix: `${s}-m4`,
                    title: diagramDoc.Title,
                    fileName: diagramDoc.FileName,
                    mimeType: diagramDoc.MimeType,
                    getBytes: () => diagramDoc.Bytes,
                });
                fileID = fixture.File.ID;
                sourceID = fixture.Source.ID;
                itemID = fixture.Item.ID;
                chunkID = fixture.Chunk.ID;
                graphID = fixture.Graph.ID;

                const conceptName = `Teardown Multimodal Concept ${s}`;
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (): Promise<ExtractSectionConceptsResult> => ({
                        Concepts: [ModelConcept(conceptName, { ConceptType: 'Policy' })],
                        Edges: [ModelSourcedFromSection(conceptName)],
                        ModelResolved: true,
                        CostUSD: 0.001,
                    }),
                };

                const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
                const itemRec = await hydrator.Hydrate('Content Item', fixture.Item.ID);
                const graphStage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const store = new EntityGraphOverlayStore();
                const { Adapter: vecAdapter } = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    ChunkVectors: fixture.EmbedStageUsed.StoredVectors,
                });

                const outcome = await withScopedFileBytes(fixture.ProviderKey, () => diagramDoc.Bytes, () =>
                    graphStage.Run(
                        itemRec,
                        BuildLiveStageContext(
                            ctx,
                            { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' },
                            { GraphOverlayStore: store, ModelExtractor: extractor, CanonVectorAdapter: vecAdapter },
                        ),
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `Teardown test GraphStage run must complete: ${outcome.Message ?? ''}`);
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }

            // Verify ZERO orphan rows remain after RunCleanups
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const checks: Array<{ entity: string; filter: string }> = [
                { entity: 'MJ: Files', filter: `ID = '${EscapeSQLString(fileID)}'` },
                { entity: 'MJ: Content Sources', filter: `ID = '${EscapeSQLString(sourceID)}'` },
                { entity: 'MJ: Content Items', filter: `ID = '${EscapeSQLString(itemID)}'` },
                { entity: 'MJ: Content Item Chunks', filter: `ID = '${EscapeSQLString(chunkID)}'` },
                { entity: 'MJ: Content Item Attributes', filter: `ContentItemID = '${EscapeSQLString(itemID)}'` },
                { entity: 'MJ: Graph Concepts', filter: `GraphID = '${EscapeSQLString(graphID)}'` },
                { entity: 'MJ: Graph Edges', filter: `GraphID = '${EscapeSQLString(graphID)}'` },
                { entity: 'MJ: Graphs', filter: `ID = '${EscapeSQLString(graphID)}'` },
            ];
            for (const c of checks) {
                const res = await rv.RunView<
                    | MJFileEntity
                    | MJContentSourceEntity
                    | MJContentItemEntity
                    | MJContentItemChunkEntity
                    | MJContentItemAttributeEntity
                    | MJGraphConceptEntity
                    | MJGraphEdgeEntity
                    | MJGraphEntity
                >(
                    { EntityName: c.entity, ExtraFilter: c.filter, Fields: ['ID'], ResultType: 'simple' },
                    ctx.User,
                );
                Assert(res.Success, `Orphan check RunView on ${c.entity} failed: ${res.ErrorMessage}`);
                AssertEqual(
                    res.Results.length,
                    0,
                    `Expected 0 orphan rows in ${c.entity} after teardown, found ${res.Results.length}`,
                );
            }
        },
    },

    // W1B_M5: Persisted video/mp4 flows through SegmentStage (MediaPassthrough), EmbedStage (video_url), and GraphStage (Finding 146)
    {
        Id: `${BUNDLE}.W1B_M5`,
        Name: 'W1B_M5: Persisted MJ: Files video/mp4 flows through SegmentStage (MediaPassthrough), EmbedStage (video_url), and GraphStage with exact MP4 SHA-256 and Proposed provenance',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const mp4Bytes = BuildMinimalMp4();
                const fixture = await createAndSegmentEmbedMultimodalFixture(ctx, cleanups, {
                    suffix: `${s}-m5`,
                    title: 'Operations Video Briefing',
                    fileName: 'briefing.mp4',
                    mimeType: 'video/mp4',
                    modality: 'video',
                    getBytes: () => mp4Bytes,
                });

                AssertEqual(fixture.EmbedStageUsed.ReceivedContents.length, 1, 'EmbedStage must send 1 video content payload');
                const sentContent = fixture.EmbedStageUsed.ReceivedContents[0];
                Assert(Array.isArray(sentContent), 'Video embed payload must be content block array');
                if (Array.isArray(sentContent)) {
                    AssertEqual(sentContent[0].type, 'video_url', 'Video embed block must be video_url');
                    AssertEqual(sentContent[0].mimeType, 'video/mp4', 'Video embed block must carry video/mp4');
                }

                let sawModality: string | null = null;
                let sawMime: string | null = null;
                const conceptName = `Video Briefing SOP ${s}`;
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                        sawModality = req.Section.Modality ?? null;
                        sawMime = req.Section.MediaBlocks?.[0]?.MimeType ?? null;
                        return {
                            Concepts: [ModelConcept(conceptName, { ConceptType: 'Policy' })],
                            Edges: [ModelSourcedFromSection(conceptName)],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const hydrator = new WorkingRecordHydrator(ctx.Provider, ctx.User);
                const itemRec = await hydrator.Hydrate('Content Item', fixture.Item.ID);
                const graphStage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const store = new EntityGraphOverlayStore();
                const { Adapter: vecAdapter } = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    ChunkVectors: fixture.EmbedStageUsed.StoredVectors,
                });

                const outcome = await withScopedFileBytes(fixture.ProviderKey, () => mp4Bytes, () =>
                    graphStage.Run(
                        itemRec,
                        BuildLiveStageContext(
                            ctx,
                            { Enabled: true, GraphID: fixture.Graph.ID, GroundingMode: 'none' },
                            { GraphOverlayStore: store, ModelExtractor: extractor, CanonVectorAdapter: vecAdapter },
                        ),
                    ),
                );
                AssertEqual(outcome.Status, 'Complete', `Video GraphStage run must complete: ${outcome.Message ?? ''}`);
                AssertEqual(sawModality, 'video', 'GraphStage must pass Modality = video to extractor');
                AssertEqual(sawMime, 'video/mp4', 'GraphStage must pass video/mp4 media block to extractor');

                const concepts = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(concepts.length, 1, 'Expected 1 persisted video concept');
                AssertEqual(concepts[0].Status, 'Proposed', 'Video concept must persist in Proposed status');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave1bMultimodalChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
