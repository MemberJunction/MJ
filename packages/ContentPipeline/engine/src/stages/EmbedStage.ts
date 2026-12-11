/**
 * @fileoverview {@link EmbedStage} — turning a record's text into a stored vector.
 *
 * Runs over Content Item Chunk, or Content Item directly for the single-chunk case; ready when
 * `EmbeddingStatus = 'Pending'` (or `'MetadataOnly'`). The per-record step only decides the
 * operation; the finalize does the expensive part once per page: one model call and one store call
 * per (embedding model, index).
 *
 * @module @memberjunction/content-pipeline
 */

import { LogError } from '@memberjunction/core';
import { NormalizeUUID, RegisterClass, UUIDMap } from '@memberjunction/global';
import type { FileCapabilities } from '@memberjunction/ai';
import { AIEmbeddingRunner, type EmbeddingContent, type EmbeddingContentBlock, type EmbeddingRunParams, type EmbeddingRunResult } from '@memberjunction/ai-prompts';
import { RecordMetadataValue, VectorRecord } from '@memberjunction/ai-vectordb';
import { KnowledgeHubMetadataEngine, MJContentItemEntity } from '@memberjunction/core-entities';
import {
    ContentVectorInfrastructure,
    ContentVectorMetadataBuilder,
    LoadContentItemTags,
    ResolveContentVectorID,
    ResolveContentVectorStorageConfig,
    ResolvedVectorInfrastructure,
    ResolvedVectorStorageConfig,
    UpsertVectorRecords,
} from '@memberjunction/content-autotagging';
import {
    BasePipelineStage,
    FinalizeResult,
    GraphExtractionMediaBlock,
    Outcome,
    StageContext,
    StageDeclaration,
    StageOutcome,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import {
    BuildMediaBlockFromBytes,
    ContentMediaLoadError,
    ContentMediaLoader,
    DownloadedTempMediaFile,
    ToEmbeddingContentBlocks,
} from '../ContentMediaLoader.js';
import {
    EffectiveInlineMediaCapBytes,
    ResolveEmbeddingFileCapabilities,
    ResolveMediaClipProcessor,
    SliceMediaClipOptions,
    SlicedMediaClip,
    SupportsMediaModality,
    SupportsMimeType,
} from '../MediaClipHelper.js';
import { IsRouteFailure, OwningItemID, RouteVectorRecords, VectorRoute, VectorRouteFailure } from '../VectorRouting.js';

/** The registered name. */
export const EMBED_STAGE = 'Embed';

/** The registered name of the Content Item variant. */
export const EMBED_ITEM_STAGE = 'EmbedContentItem';

/** Which operation a record needs. */
type EmbedOperation = 'Full' | 'MetadataOnly';

/** A record together with where its vector goes. */
interface RoutedRecord {
    Record: WorkingRecord;
    Route: VectorRoute;
}

/**
 * Embeds a page of records and stores them.
 *
 * The operation comes from the record's own hydrated status, never a queued message, so a stale
 * message cannot trigger the wrong one. Where each vector goes is decided per record: a page can
 * hold several organizations' chunks.
 */
export abstract class BaseEmbedStage extends BasePipelineStage {
    public readonly StatusField = 'EmbeddingStatus';

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title', 'Modality', 'Decorator'],
            Writes: [],
            ReadsExtensions: [
                'Pipeline.embedContent',
                'Pipeline.mediaBlocks',
                'Pipeline.fileID',
                'Pipeline.contentItemID',
                'Pipeline.startMs',
                'Pipeline.endMs',
            ],
            WritesExtensions: [`${EMBED_STAGE}.operation`],
        };
    }

    /** Decide the operation and check there is something to embed; the work waits for {@link Finalize}. */
    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before embedding started');
        }
        const operation = this.operationFor(record);
        if (operation === 'Full' && this.FormatEmbedText(record).trim().length === 0 && !this.HasMediaInput(record)) {
            // Without text or media blocks, an image/video would get the vector of '', equally
            // "similar" to every query.
            return Outcome.Skipped(
                this.isNonTextModality(record)
                    ? `'${String(record.Get('Modality'))}' content has no text or media input to embed`
                    : 'no text to embed',
            );
        }
        record.SetExtension(EMBED_STAGE, 'operation', operation);
        return Outcome.Complete();
    }

    /** Route, embed and store the whole page. A record that cannot be routed fails alone. */
    public override async Finalize(records: readonly WorkingRecord[], context: StageContext): Promise<FinalizeResult[]> {
        this._mediaLoader = new ContentMediaLoader();
        this._tempFileCache = new UUIDMap<Promise<DownloadedTempMediaFile>>();
        this._modelCapsCache = new Map<string, Promise<FileCapabilities | null>>();
        try {
            const outcomes: FinalizeResult[] = [];
            const routes = await this.RouteRecords(records, context);

            const groups = new Map<string, RoutedRecord[]>();
            for (const record of records) {
                const route = routes.get(record.Identity.Key) ?? { Error: 'no route was resolved' };
                if (IsRouteFailure(route)) {
                    // A misconfigured index or a provider rejecting the record will not change on retry.
                    outcomes.push({ Key: record.Identity.Key, Outcome: Outcome.Fatal(route.Error) });
                    continue;
                }
                if (route.Infrastructure.vectorDB.IsReadOnly) {
                    outcomes.push({
                        Key: record.Identity.Key,
                        Outcome: Outcome.Skipped(`vector index '${route.Infrastructure.indexName}' is read-only; no vector written`),
                    });
                    continue;
                }
                if (context.IsTest) {
                    outcomes.push({ Key: record.Identity.Key, Outcome: Outcome.Complete() });
                    continue;
                }
                groups.set(route.GroupKey, [...(groups.get(route.GroupKey) ?? []), { Record: record, Route: route }]);
            }
            if (groups.size === 0) {
                return outcomes;
            }

            const itemIDs = records.map(OwningItemID).filter((id): id is string => !!id);
            const tags = await LoadContentItemTags(itemIDs, context.Provider, context.ContextUser);

            for (const group of groups.values()) {
                const full = group.filter((r) => this.plannedOperation(r.Record) === 'Full');
                const metadataOnly = group.filter((r) => this.plannedOperation(r.Record) === 'MetadataOnly');
                if (full.length > 0) {
                    context.ReportProgress(`embedding ${full.length} record(s) into ${group[0].Route.Infrastructure.indexName}`);
                    outcomes.push(...(await this.embedAndStore(full, tags, context)));
                }
                if (metadataOnly.length > 0) {
                    context.ReportProgress(`updating metadata for ${metadataOnly.length} record(s)`);
                    outcomes.push(...(await this.updateMetadata(metadataOnly, tags, context)));
                }
            }
            return outcomes;
        } finally {
            const tempFiles = this._tempFileCache ? [...this._tempFileCache.Values()] : [];
            this._tempFileCache = undefined;
            this._modelCapsCache = undefined;
            this._mediaLoader = undefined;
            await Promise.allSettled(
                tempFiles.map(async (pending) => {
                    const downloaded = await pending.catch(() => null);
                    await downloaded?.Cleanup();
                }),
            );
        }
    }

    /** Protected routing seam for subclasses/integration harnesses. */
    protected RouteRecords(
        records: readonly WorkingRecord[],
        context: StageContext,
    ): Promise<Map<string, VectorRoute | VectorRouteFailure>> {
        return RouteVectorRecords(records, this.infrastructure(context), context.Provider, context.ContextUser);
    }

    /** Protected embedding runner seam for subclasses/integration harnesses. */
    protected RunEmbedding(params: EmbeddingRunParams): Promise<EmbeddingRunResult> {
        return new AIEmbeddingRunner().RunEmbedding(params);
    }

    /** Protected vector upsert seam for subclasses/integration harnesses. */
    protected UpsertVectors(
        payload: VectorRecord[],
        infra: ResolvedVectorInfrastructure,
    ): ReturnType<typeof UpsertVectorRecords> {
        return UpsertVectorRecords(payload, infra);
    }

    /**
     * Whether this record carries (or can resolve during {@link Finalize}) non-text media inputs
     * for multimodal embedding via `AIEmbeddingRunner` `Contents`. Subclasses that load binary media
     * lazily during `Finalize` override this alongside {@link ResolveEmbedContent}.
     */
    protected HasMediaInput(record: WorkingRecord): boolean {
        const blocks = record.GetExtension<EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        if (Array.isArray(blocks) && blocks.length > 0) {
            return true;
        }
        const mediaBlocks = record.GetExtension<GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        if (Array.isArray(mediaBlocks) && mediaBlocks.length > 0) {
            return true;
        }
        const fileID = record.GetExtension<string>('Pipeline', 'fileID');
        if (typeof fileID === 'string' && fileID.trim().length > 0) {
            return true;
        }
        // Hydrated DB non-text chunks resolve their parent item's FileID lazily during Finalize via route.Item.FileID.
        if (this.isNonTextModality(record) && record.Entity === 'Content Item Chunk') {
            const parentItemID = record.GetExtension<string>('Pipeline', 'contentItemID');
            if (typeof parentItemID === 'string' && parentItemID.trim().length > 0) {
                return true;
            }
        }
        return false;
    }

    /**
     * Resolves multimodal content blocks for a record (e.g., `video_url` / `image_url` / `audio_url`
     * fused with optional text). Returns `null` when the record should take the standard batched
     * text-only embedding path. Subclasses override this to load linked media files or sliced clips.
     *
     * Implementation notes for producers:
     * - Invoked once per record before the group's `AIEmbeddingRunner.RunEmbedding` call, so
     *   resolved inline media payloads remain in memory until that group finishes. Keep inline
     *   payloads bounded (respecting provider caps such as Gemini's inline request limit) or pass
     *   provider-accessible URIs where supported.
     * - Resulting vectors are written to the record's routed vector index — intended for shared
     *   multimodal vector spaces such as `gemini-embedding-2` where text and media share one index.
     */
    /** Protected model capability lookup seam for subclasses/tests. */
    protected ResolveModelCapabilities(
        embeddingModelID: string,
        context: StageContext,
    ): Promise<FileCapabilities | null> {
        return ResolveEmbeddingFileCapabilities(embeddingModelID, context.Provider, context.ContextUser);
    }

    /** Protected clip-slicing seam operating on an on-disk file path (defaults to {@link ResolveMediaClipProcessor}). */
    protected SliceMediaFile(
        filePath: string,
        startMs: number,
        endMs: number,
        mimeType: string,
        maxBytes: number,
        options?: SliceMediaClipOptions,
    ): Promise<SlicedMediaClip> {
        return ResolveMediaClipProcessor().SliceFileClip(filePath, startMs, endMs, mimeType, maxBytes, options);
    }

    /**
     * Protected media temp-file downloader seam for subclasses/tests. Per-`Finalize` caching and
     * guaranteed `finally` cleanup are enforced by {@link getCachedTempMediaFile}.
     */
    protected DownloadMediaTempFile(fileID: string, context: StageContext): Promise<DownloadedTempMediaFile> {
        const loader = this._mediaLoader ?? new ContentMediaLoader();
        return loader.DownloadFileToTempFile(fileID, context.Provider, context.ContextUser);
    }

    private getCachedTempMediaFile(fileID: string, context: StageContext): Promise<DownloadedTempMediaFile> {
        const cache = this._tempFileCache;
        const cached = cache?.Get(fileID);
        if (cached) {
            return cached;
        }
        const pending = this.DownloadMediaTempFile(fileID, context).catch((error: unknown) => {
            cache?.Delete(fileID);
            throw error;
        });
        cache?.Set(fileID, pending);
        return pending;
    }

    private getCachedModelCapabilities(
        embeddingModelID: string,
        context: StageContext,
    ): Promise<FileCapabilities | null> {
        const cache = this._modelCapsCache;
        const cached = cache?.get(embeddingModelID);
        if (cached) {
            return cached;
        }
        const pending = this.ResolveModelCapabilities(embeddingModelID, context).catch((error: unknown) => {
            cache?.delete(embeddingModelID);
            throw error;
        });
        cache?.set(embeddingModelID, pending);
        return pending;
    }

    protected async ResolveEmbedContent(
        record: WorkingRecord,
        route: VectorRoute,
        context: StageContext,
    ): Promise<EmbeddingContent | null> {
        const text = this.FormatEmbedText(record, route.Item?.Name).trim();
        const modality = this.nonTextMediaModality(record);
        const blocks = record.GetExtension<EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        const mediaBlocks = record.GetExtension<GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        const hasExplicitMedia =
            (Array.isArray(blocks) && blocks.length > 0) || (Array.isArray(mediaBlocks) && mediaBlocks.length > 0);

        if (!hasExplicitMedia && !modality) {
            return null;
        }

        // Gate ALL multimodal paths (embedContent, mediaBlocks, and FileID) on model capability so text-only models fall back cleanly.
        const caps = await this.getCachedModelCapabilities(route.Infrastructure.embeddingModelID, context);
        if (modality && !SupportsMediaModality(modality, caps)) {
            return null;
        }

        if (Array.isArray(blocks) && blocks.length > 0) {
            if (!areEmbeddingBlocksSupported(blocks, caps)) {
                return null;
            }
            const hasTextBlock = blocks.some((b) => b.type === 'text' && b.content.trim().length > 0);
            if (text.length > 0 && !hasTextBlock) {
                return [{ type: 'text', content: text }, ...blocks];
            }
            return blocks;
        }

        const loader = this._mediaLoader ?? new ContentMediaLoader();
        if (Array.isArray(mediaBlocks) && mediaBlocks.length > 0) {
            if (!areMediaBlocksSupported(mediaBlocks, caps)) {
                return null;
            }
            const validated = mediaBlocks.map((b) => loader.ValidateBlock(b));
            return ToEmbeddingContentBlocks(validated, text);
        }

        if (modality) {
            const fileID =
                route.Item?.FileID ??
                record.GetExtension<string>('Pipeline', 'fileID') ??
                null;
            if (typeof fileID === 'string' && fileID.trim().length > 0) {
                const startMs = record.GetExtension<number>('Pipeline', 'startMs');
                const endMs = record.GetExtension<number>('Pipeline', 'endMs');
                if (
                    (modality === 'audio' || modality === 'video') &&
                    typeof startMs === 'number' &&
                    typeof endMs === 'number' &&
                    endMs > startMs
                ) {
                    const maxBytes = EffectiveInlineMediaCapBytes(caps);
                    const maxDurationSeconds =
                        modality === 'video' ? caps?.MaxVideoDurationSeconds : caps?.MaxAudioDurationSeconds;
                    const temp = await this.getCachedTempMediaFile(fileID, context);
                    const sliced = await this.SliceMediaFile(temp.FilePath, startMs, endMs, temp.MimeType, maxBytes, {
                        SupportedMimeTypes: caps?.SupportedMimeTypes,
                        ...(typeof maxDurationSeconds === 'number' && maxDurationSeconds > 0
                            ? { MaxDurationMs: maxDurationSeconds * 1000 }
                            : {}),
                    });
                    const block = BuildMediaBlockFromBytes(sliced.Bytes, sliced.MimeType, {
                        FileName: temp.FileName,
                        StartMs: startMs,
                        EndMs: endMs,
                        MaxBytes: maxBytes,
                    });
                    return ToEmbeddingContentBlocks([block], text);
                }
                const loaded = await loader.LoadFromFileID(fileID, context.Provider, context.ContextUser);
                if (!this.areMediaBlocksSupported([loaded], caps)) {
                    return null;
                }
                return ToEmbeddingContentBlocks([loaded], text);
            }
        }
        return null;
    }

    private _mediaLoader?: ContentMediaLoader;
    private _tempFileCache?: UUIDMap<Promise<DownloadedTempMediaFile>>;
    private _modelCapsCache?: Map<string, Promise<FileCapabilities | null>>;

    /** Embed a group (batching plain text and routing multimodal records through EmbedContent), then store it. */
    private async embedAndStore(group: readonly RoutedRecord[], tags: ReadonlyMap<string, string[]>, context: StageContext): Promise<FinalizeResult[]> {
        const infra = group[0].Route.Infrastructure;
        const outcomes: FinalizeResult[] = [];
        const textOnly: Array<{ Routed: RoutedRecord; Text: string }> = [];
        const multimodal: Array<{ Routed: RoutedRecord; Content: EmbeddingContent }> = [];

        for (const routed of group) {
            let content: EmbeddingContent | null = null;
            try {
                content = await this.ResolveEmbedContent(routed.Record, routed.Route, context);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const isPermanentMediaError = error instanceof ContentMediaLoadError;
                outcomes.push({
                    Key: routed.Record.Identity.Key,
                    Outcome: isPermanentMediaError
                        ? Outcome.Fatal(`media content load failed: ${message}`)
                        : Outcome.Retry(`media content load failed: ${message}`),
                });
                continue;
            }
            if (content !== null) {
                multimodal.push({ Routed: routed, Content: content });
                continue;
            }
            const text = this.FormatEmbedText(routed.Record, routed.Route.Item?.Name);
            if (text.trim().length === 0) {
                outcomes.push({
                    Key: routed.Record.Identity.Key,
                    Outcome: Outcome.Skipped(
                        this.isNonTextModality(routed.Record)
                            ? `'${String(routed.Record.Get('Modality'))}' content has no text or resolvable media`
                            : 'no text to embed',
                    ),
                });
                continue;
            }
            textOnly.push({ Routed: routed, Text: text });
        }

        const readyToUpsert: Array<{ Routed: RoutedRecord; Vector: number[]; ModelID: string }> = [];

        if (textOnly.length > 0) {
            const embedding = await this.RunEmbedding({
                Texts: textOnly.map((t) => t.Text),
                // Pinned: these vectors are compared against stored ones, so all must come from one model.
                ModelID: infra.embeddingModelID,
                Dimensions: infra.dimensions,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                CancellationToken: context.Signal,
                Description: 'Content pipeline Embed stage',
            });
            if (!embedding.Success || embedding.Vectors.length !== textOnly.length) {
                const reason = !embedding.Success
                    ? (embedding.ErrorMessage ?? 'embedding failed')
                    : `embedding model returned ${embedding.Vectors.length} vector(s) for ${textOnly.length} text record(s)`;
                outcomes.push(
                    ...textOnly.map((t) => ({
                        Key: t.Routed.Record.Identity.Key,
                        Outcome: Outcome.Retry(reason),
                    })),
                );
            } else {
                const modelID = embedding.ModelID ?? infra.embeddingModelID;
                for (let i = 0; i < textOnly.length; i++) {
                    readyToUpsert.push({ Routed: textOnly[i].Routed, Vector: embedding.Vectors[i], ModelID: modelID });
                }
            }
        }

        if (multimodal.length > 0) {
            const embedding = await this.RunEmbedding({
                Contents: multimodal.map((m) => m.Content),
                // Pinned: multimodal vectors share the exact vector space/dimension of this index's model.
                ModelID: infra.embeddingModelID,
                Dimensions: infra.dimensions,
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                CancellationToken: context.Signal,
                Description: 'Content pipeline Embed stage (multimodal)',
            });
            if (!embedding.Success || embedding.Vectors.length !== multimodal.length) {
                const reason = !embedding.Success
                    ? (embedding.ErrorMessage ?? 'multimodal embedding failed')
                    : `embedding model returned ${embedding.Vectors.length} vector(s) for ${multimodal.length} multimodal record(s)`;
                const isFatal =
                    !embedding.Success &&
                    embedding.ErrorInfo?.errorType === 'VendorValidationError';
                outcomes.push(
                    ...multimodal.map((m) => ({
                        Key: m.Routed.Record.Identity.Key,
                        Outcome: isFatal ? Outcome.Fatal(reason) : Outcome.Retry(reason),
                    })),
                );
            } else {
                const modelID = embedding.ModelID ?? infra.embeddingModelID;
                for (let i = 0; i < multimodal.length; i++) {
                    readyToUpsert.push({ Routed: multimodal[i].Routed, Vector: embedding.Vectors[i], ModelID: modelID });
                }
            }
        }

        if (readyToUpsert.length === 0) {
            return outcomes;
        }

        const payload: VectorRecord[] = readyToUpsert.map((entry) => ({
            id: this.vectorIdFor(entry.Routed.Record, entry.Routed.Route.Item),
            values: entry.Vector,
            metadata: this.BuildVectorMetadata(entry.Routed.Record, entry.Routed.Route, this.tagsOf(entry.Routed, tags), context),
            ...(entry.Routed.Route.Directives ? { providerTemporaryDirectives: entry.Routed.Route.Directives } : {}),
        }));
        try {
            const response = await this.UpsertVectors(payload, infra);
            if (!response.success) {
                throw new Error(response.message || 'the vector store rejected the batch');
            }
        } catch (error) {
            // A failed bulk call says nothing about any one record, so the group fails together.
            const message = error instanceof Error ? error.message : String(error);
            outcomes.push(
                ...readyToUpsert.map((entry) => ({
                    Key: entry.Routed.Record.Identity.Key,
                    Outcome: Outcome.Retry(`vector write failed: ${message}`),
                })),
            );
            return outcomes;
        }
        outcomes.push(
            ...this.recordReceipts(
                readyToUpsert.map((entry) => entry.Routed),
                payload,
                readyToUpsert.map((entry) => entry.ModelID),
                context,
            ),
        );
        return outcomes;
    }

    /**
     * Replace the stored metadata of vectors whose text has not changed, through the provider's own
     * update (no model call, values untouched). A provider that cannot update in place gets a re-embed.
     */
    private async updateMetadata(group: readonly RoutedRecord[], tags: ReadonlyMap<string, string[]>, context: StageContext): Promise<FinalizeResult[]> {
        const infra = group[0].Route.Infrastructure;
        const updates = group.map((r) => ({
            id: this.vectorIdFor(r.Record, r.Route.Item),
            metadata: this.BuildVectorMetadata(r.Record, r.Route, this.tagsOf(r, tags), context),
            ...(r.Route.Directives ? { providerTemporaryDirectives: r.Route.Directives } : {}),
        }));
        try {
            const response = await infra.vectorDB.UpdateRecords(updates, infra.indexName, infra.providerConfig);
            if (response.success === false) {
                throw new Error(response.message || 'the provider refused the update');
            }
        } catch (error) {
            LogError(
                `EmbedStage: metadata-only update on '${infra.indexName}' was not possible ` +
                    `(${error instanceof Error ? error.message : String(error)}); re-embedding instead.`,
            );
            return this.embedAndStore(group, tags, context);
        }
        return this.recordReceipts(group, updates, null, context);
    }

    /** Record the receipt. Without VectorRecordID nothing can later delete the vector this row produced. */
    private recordReceipts(
        group: readonly RoutedRecord[],
        payload: readonly { id: string }[],
        modelIDs: string | readonly string[] | null,
        context: StageContext,
    ): FinalizeResult[] {
        const now = new Date();
        for (const [i, { Record: record }] of group.entries()) {
            const modelID = Array.isArray(modelIDs) ? modelIDs[i] : modelIDs;
            record.SetExtension('Pipeline', 'columns', {
                ...(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {}),
                VectorRecordID: payload[i].id,
                LastEmbeddedAt: now,
                ...(modelID ? { EmbeddingModelID: modelID } : {}),
            });
        }
        context.ReportProgress(`stored ${payload.length} vector(s)`);
        return group.map((r) => ({ Key: r.Record.Identity.Key, Outcome: Outcome.Complete() }));
    }

    /**
     * What rides alongside the vector — built by the autotagger's {@link ContentVectorMetadataBuilder}
     * from the source's `VectorMetadata` config, so retrieval cannot tell the two writers apart.
     * Protected so a deployment can subclass the stage and adjust the result.
     */
    protected BuildVectorMetadata(
        record: WorkingRecord,
        route: Pick<VectorRoute, 'Item'>,
        tags: readonly string[],
        context: StageContext,
    ): Record<string, RecordMetadataValue> {
        const isChunk = record.Entity === 'Content Item Chunk';
        return this.metadataBuilder(context).Build(
            {
                Item: route.Item,
                IsItemLevel: !isChunk,
                ChunkID: isChunk ? record.Identity.Key : undefined,
                ChunkIndex: isChunk ? record.GetExtension<number>('Pipeline', 'sequence') : undefined,
                Text: (record.Get('Text') as string | null) ?? undefined,
            },
            tags,
            this.storageConfig(route.Item),
            // The item's own entity: an IS-A extension's fields are then metadata fields too.
            route.Item.EntityInfo ?? context.Provider.EntityByName('MJ: Content Items'),
        );
    }

    /**
     * The vector's id: whatever this record was stored under before, so a re-embed replaces its
     * vector; otherwise the same id the autotagger derives for the source's `VectorIDStrategy`.
     */
    private vectorIdFor(record: WorkingRecord, item: MJContentItemEntity): string {
        const stored = record.GetExtension<string>('Pipeline', 'vectorRecordID');
        if (stored) {
            return stored;
        }
        const isChunk = record.Entity === 'Content Item Chunk';
        const sequence = record.GetExtension<number>('Pipeline', 'sequence') ?? 0;
        return ResolveContentVectorID(this.storageConfig(item), item.ID, !isChunk, sequence, record.Identity.Key);
    }

    private storageConfig(item: MJContentItemEntity): ResolvedVectorStorageConfig {
        const knowledge = KnowledgeHubMetadataEngine.Instance;
        return ResolveContentVectorStorageConfig(knowledge.GetContentSourceByID(item.ContentSourceID), knowledge.GetContentTypeByID(item.ContentTypeID));
    }

    private tagsOf(routed: RoutedRecord, tags: ReadonlyMap<string, string[]>): string[] {
        return tags.get(NormalizeUUID(routed.Route.Item.ID)) ?? [];
    }

    /** One builder per stage instance, so a refused declaration is reported once, not per vector. */
    private metadataBuilder(context: StageContext): ContentVectorMetadataBuilder {
        this._metadataBuilder ??= new ContentVectorMetadataBuilder(context.Provider);
        return this._metadataBuilder;
    }
    private _metadataBuilder?: ContentVectorMetadataBuilder;

    /** One resolver per stage instance (a run), so each index's database and credential resolve once. */
    private infrastructure(context: StageContext): ContentVectorInfrastructure {
        this._infrastructure ??= new ContentVectorInfrastructure(context.Provider, context.ContextUser);
        return this._infrastructure;
    }
    private _infrastructure?: ContentVectorInfrastructure;

    /**
     * Formats the text to embed — decorator, owning item title (deduplicated on whole-phrase
     * boundaries against decorator and segment title), and segment title first. Protected so
     * subclasses can customize embedded-text framing for RAG tuning without duplicating {@link Finalize}.
     */
    protected FormatEmbedText(record: WorkingRecord, itemTitle?: string | null): string {
        const rawBody =
            (record.Get('Text') as string | null) ||
            record.GetExtension<string>('Pipeline', 'transcript') ||
            record.GetExtension<string>('Pipeline', 'description') ||
            '';
        if (rawBody.trim().length === 0) {
            return '';
        }
        const segmentTitle = nonEmptyString(record.GetExtension<string>('Pipeline', 'segmentTitle'));
        const body =
            segmentTitle && !rawBody.startsWith(segmentTitle)
                ? `${segmentTitle}\n${rawBody}`
                : rawBody;
        const decorator = nonEmptyString(record.Get('Decorator'));
        const resolvedTitle = nonEmptyString(itemTitle) ?? nonEmptyString(record.Get('Title'));
        const includeTitle =
            resolvedTitle !== null &&
            (!segmentTitle || !containsWholePhrase(segmentTitle, resolvedTitle)) &&
            !rawBody.startsWith(resolvedTitle) &&
            (!decorator || !containsWholePhrase(decorator, resolvedTitle));
        const titledBody = includeTitle ? `${resolvedTitle}\n${body}` : body;
        return decorator ? `${decorator}\n\n${titledBody}` : titledBody;
    }

    /**
     * The operation, from the status the record hydrated with. A metadata refresh for a record with
     * no vector yet becomes a full embed: there is nothing stored to update.
     */
    private operationFor(record: WorkingRecord): EmbedOperation {
        const wantsMetadata = record.GetExtension<string>('Pipeline', 'embeddingStatus') === 'MetadataOnly';
        return wantsMetadata && record.GetExtension<string>('Pipeline', 'vectorRecordID') ? 'MetadataOnly' : 'Full';
    }

    /** The operation {@link Run} settled on. */
    private plannedOperation(record: WorkingRecord): EmbedOperation {
        return record.GetExtension<EmbedOperation>(EMBED_STAGE, 'operation') ?? 'Full';
    }

    /** Whether the content is something other than text, as the best-informed stage decided. */
    private isNonTextModality(record: WorkingRecord): boolean {
        const modality = record.Get('Modality');
        return typeof modality === 'string' && modality !== 'text' && modality.length > 0;
    }

    /** Narrowed media modality for capability checks and clip slicing, or `null` for text/unknown. */
    private nonTextMediaModality(record: WorkingRecord): 'image' | 'audio' | 'video' | null {
        const modality = record.Get('Modality');
        return modality === 'image' || modality === 'audio' || modality === 'video' ? modality : null;
    }
}

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Checks whether every non-text block in an `EmbeddingContentBlock[]` is supported by the model's
 * `FileCapabilities`. When capabilities are unknown (`null`), returns `true` to keep backwards compatibility.
 */
function areEmbeddingBlocksSupported(
    blocks: readonly EmbeddingContentBlock[],
    caps: FileCapabilities | null | undefined,
): boolean {
    if (!caps) {
        return true;
    }
    for (const block of blocks) {
        if (block.type === 'text') {
            continue;
        }
        if (block.mimeType && block.mimeType.trim().length > 0) {
            if (!SupportsMimeType(block.mimeType, caps.SupportedMimeTypes)) {
                return false;
            }
            continue;
        }
        const modality = blockTypeToModality(block.type);
        if (modality) {
            if (!SupportsMediaModality(modality, caps)) {
                return false;
            }
        } else if (caps.SupportedMimeTypes.length === 0) {
            return false;
        }
    }
    return true;
}

/** Checks whether every block in a `GraphExtractionMediaBlock[]` is supported by the model's `FileCapabilities`. */
function areMediaBlocksSupported(
    blocks: readonly GraphExtractionMediaBlock[],
    caps: FileCapabilities | null | undefined,
): boolean {
    if (!caps) {
        return true;
    }
    for (const block of blocks) {
        if (block.MimeType && block.MimeType.trim().length > 0) {
            if (!SupportsMimeType(block.MimeType, caps.SupportedMimeTypes)) {
                return false;
            }
            continue;
        }
        const modality = blockTypeToModality(block.Type);
        if (modality) {
            if (!SupportsMediaModality(modality, caps)) {
                return false;
            }
        } else if (caps.SupportedMimeTypes.length === 0) {
            return false;
        }
    }
    return true;
}

function blockTypeToModality(type: string): 'image' | 'audio' | 'video' | null {
    switch (type) {
        case 'image_url': return 'image';
        case 'audio_url': return 'audio';
        case 'video_url': return 'video';
        default: return null;
    }
}

/** Case-insensitive whole-phrase match bounded by non-word characters so short titles like "AI" do not match "Email". */
function containsWholePhrase(haystack: string, needle: string): boolean {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, 'iu').test(haystack);
}

/** Embed over Content Item Chunk — the usual case, where an item was segmented first. */
@RegisterClass(BasePipelineStage, EMBED_STAGE)
export class EmbedStage extends BaseEmbedStage {
    public readonly Name = EMBED_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item Chunk';
}

/**
 * Embed over Content Item directly, for an item that fits a model's context in one piece. A pipeline
 * runs one or the other; whichever is configured carries the vector.
 */
@RegisterClass(BasePipelineStage, EMBED_ITEM_STAGE)
export class EmbedContentItemStage extends BaseEmbedStage {
    public readonly Name = EMBED_ITEM_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
}
