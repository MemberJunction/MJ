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

import { open as openFile } from 'node:fs/promises';
import { LogError } from '@memberjunction/core';
import { NormalizeUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { FileCapabilities } from '@memberjunction/ai';
import { AIEmbeddingRunner, type EmbeddingContent, type EmbeddingContentBlock, type EmbeddingRunParams, type EmbeddingRunResult } from '@memberjunction/ai-prompts';
import { RecordMetadataValue, VectorRecord } from '@memberjunction/ai-vectordb';
import { KnowledgeHubMetadataEngine, MJContentItemEntity } from '@memberjunction/core-entities';
import {
    DEFAULT_MAX_PDF_PAGES_PER_WINDOW,
    DEFAULT_MAX_PDF_SOURCE_BYTES,
    OpenPdfDocument,
    ParsePdfPageRange,
    PdfPageWindowError,
    type ParsedPdfDocument,
    type PdfPageRange,
} from '@memberjunction/document-parsing';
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
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import {
    BuildMediaBlockFromBytes,
    ContentMediaLoadError,
    ContentMediaLoader,
    DownloadedTempMediaFile,
    MAX_INLINE_MEDIA_BYTES,
    ToEmbeddingContentBlocks,
} from '../ContentMediaLoader.js';
import {
    EffectiveInlineMediaCapBytes,
    EffectivePdfWindowBytes,
    HasPdfMagicHeader,
    MULTIMODAL_PDF_SEGMENTER_KEY,
    ResolveEmbeddingFileCapabilities,
    ResolveMediaClipProcessor,
    SafePdfPagesPerWindow,
    SliceMediaClipOptions,
    SlicedMediaClip,
    SupportsMediaModality,
    SupportsMimeType,
    SupportsPdfInput,
} from '../MediaClipHelper.js';
import { IsRouteFailure, OwningItemID, RouteVectorRecords, VectorRoute, VectorRouteFailure } from '../VectorRouting.js';

/** The registered name. */
export const EMBED_STAGE = 'Embed';

/** The registered name of the Content Item variant. */
export const EMBED_ITEM_STAGE = 'EmbedContentItem';

/** Cumulative inline base64 payload ceiling before flushing a multimodal `RunEmbedding` batch to bound heap use. */
const MAX_MULTIMODAL_BATCH_INLINE_BYTES = 32 * 1024 * 1024; // Caps buffered inline base64 payloads per batch call (two typical ~14 MiB windows or one max inline payload plus metadata)

/** Minimum chunk size used by `readFileBounded` when reading an on-disk temp media file. */
const BOUNDED_FILE_READ_CHUNK_BYTES = 64 * 1024; // 64 KiB chunk size limits per-read allocation when reading bounded temp files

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
            Reads: ['Text', 'Title', 'Modality', 'Decorator', 'FileType'],
            Writes: [],
            ReadsExtensions: [
                'Pipeline.embedContent',
                'Pipeline.mediaBlocks',
                'Pipeline.fileID',
                'Pipeline.contentItemID',
                'Pipeline.mimeType',
                'Pipeline.startMs',
                'Pipeline.endMs',
                'Pipeline.pageNumber',
                'Pipeline.endPage',
                'Pipeline.segmentTitle',
                'Pipeline.segmenterKey',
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
        this._pdfDocCache = new UUIDMap<Promise<ParsedPdfDocument>>();
        this._modelCapsCache = new UUIDMap<Promise<FileCapabilities | null>>();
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
            this._pdfDocCache = undefined;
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

    /** Protected PDF page-count inspection seam using per-`Finalize` parsed PDF document caching. */
    protected async InspectPdfPageCount(filePath: string, fileID: string): Promise<number> {
        const doc = await this.getCachedPdfDocument(fileID, filePath);
        return doc.PageCount;
    }

    /** Protected PDF page-slicing seam operating on an on-disk PDF file with per-`Finalize` parsed document caching. */
    protected async SlicePdfFile(
        filePath: string,
        fileID: string,
        startPage: number,
        endPage: number,
        maxBytes: number,
    ): Promise<Uint8Array> {
        const doc = await this.getCachedPdfDocument(fileID, filePath);
        try {
            return await doc.SlicePages(startPage, endPage, { MaxBytes: maxBytes });
        } catch (error: unknown) {
            throw wrapPdfWindowError(error);
        }
    }

    private getCachedPdfDocument(fileID: string, filePath: string): Promise<ParsedPdfDocument> {
        const cache = this._pdfDocCache;
        const cached = cache?.Get(fileID);
        if (cached) {
            return cached;
        }
        const pending = (async (): Promise<ParsedPdfDocument> => {
            const bytes = await readFileBounded(
                filePath,
                DEFAULT_MAX_PDF_SOURCE_BYTES,
                (size) =>
                    new ContentMediaLoadError(
                        `PDF file '${fileID}' (${size} bytes) exceeds maximum source PDF size of ${DEFAULT_MAX_PDF_SOURCE_BYTES} bytes`,
                        'OVERSIZED_MEDIA',
                        { MediaSizeBytes: size, MaxAllowedBytes: DEFAULT_MAX_PDF_SOURCE_BYTES },
                    ),
            );
            try {
                return await OpenPdfDocument(bytes);
            } catch (error: unknown) {
                throw wrapPdfWindowError(error);
            }
        })().catch((error: unknown) => {
            // Keep permanent PDF parse/size failures cached until remainingFileRefs hits 0 so a
            // corrupt 20-chunk PDF does not re-read and re-parse 20 times; only evict transient errors.
            const isPermanent = error instanceof ContentMediaLoadError && error.Code !== 'STORAGE_UNAVAILABLE';
            if (!isPermanent) {
                cache?.Delete(fileID);
            }
            throw error;
        });
        cache?.Set(fileID, pending);
        return pending;
    }

    /**
     * Protected media temp-file downloader seam for subclasses/tests. Per-`Finalize` caching and
     * guaranteed `finally` cleanup are enforced by {@link getCachedTempMediaFile}.
     */
    protected DownloadMediaTempFile(
        fileID: string,
        context: StageContext,
        maxBytes?: number,
    ): Promise<DownloadedTempMediaFile> {
        const loader = this._mediaLoader ?? new ContentMediaLoader();
        return loader.DownloadFileToTempFile(fileID, context.Provider, context.ContextUser, maxBytes);
    }

    private getCachedTempMediaFile(
        fileID: string,
        context: StageContext,
        maxBytes?: number,
    ): Promise<DownloadedTempMediaFile> {
        const cache = this._tempFileCache;
        const cached = cache?.Get(fileID);
        if (cached) {
            return cached;
        }
        const pending = this.DownloadMediaTempFile(fileID, context, maxBytes).catch((error: unknown) => {
            // Keep permanent download failures (FILE_NOT_FOUND, OVERSIZED_MEDIA, UNSUPPORTED_MIME) cached
            // until remainingFileRefs hits 0 so a 20-chunk PDF does not repeat 20 failing storage lookups.
            const isPermanent = error instanceof ContentMediaLoadError && error.Code !== 'STORAGE_UNAVAILABLE';
            if (!isPermanent) {
                cache?.Delete(fileID);
            }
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
        const cached = cache?.Get(embeddingModelID);
        if (cached) {
            return cached;
        }
        const pending = this.ResolveModelCapabilities(embeddingModelID, context)
            .then((caps) => {
                // Evict transient null resolutions so a brief metadata blip does not poison the rest of the batch.
                if (caps == null) {
                    cache?.Delete(embeddingModelID);
                }
                return caps;
            })
            .catch((error: unknown) => {
                cache?.Delete(embeddingModelID);
                throw error;
            });
        cache?.Set(embeddingModelID, pending);
        return pending;
    }

    protected async ResolveEmbedContent(
        record: WorkingRecord,
        route: VectorRoute,
        context: StageContext,
    ): Promise<EmbeddingContent | null> {
        const text = this.FormatEmbedText(record, route.Item?.Name).trim();
        const modality = this.nonTextOrMultimodalModality(record);
        const blocks = record.GetExtension<EmbeddingContentBlock[]>('Pipeline', 'embedContent');
        const mediaBlocks = record.GetExtension<GraphExtractionMediaBlock[]>('Pipeline', 'mediaBlocks');
        const hasExplicitMedia =
            (Array.isArray(blocks) && blocks.length > 0) || (Array.isArray(mediaBlocks) && mediaBlocks.length > 0);

        if (!hasExplicitMedia && !modality) {
            return null;
        }

        // Gate ALL multimodal paths (embedContent, mediaBlocks, and FileID) on model capability so text-only models fall back cleanly.
        const caps = await this.getCachedModelCapabilities(route.Infrastructure.embeddingModelID, context);
        if (modality && modality !== 'multimodal' && !SupportsMediaModality(modality, caps)) {
            return null;
        }
        if (modality === 'multimodal' && caps && caps.SupportedMimeTypes.length === 0) {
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
                nonEmptyString(route.Item?.FileID) ??
                nonEmptyString(record.GetExtension<string>('Pipeline', 'fileID'));
            if (fileID) {
                if (modality === 'multimodal') {
                    return this.resolveMultimodalFileContent(record, route, fileID, text, caps, context);
                }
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
                if (!areMediaBlocksSupported([loaded], caps)) {
                    return null;
                }
                return ToEmbeddingContentBlocks([loaded], text);
            }
        }
        return null;
    }

    /**
     * Resolves a `'multimodal'` `FileID` record: PDFs are downloaded once per batch (bounded to
     * {@link DEFAULT_MAX_PDF_SOURCE_BYTES}), sliced to the chunk's page range within the model's
     * `MaxPdfPages` and inline byte ceilings, and gated on `application/pdf` capability; non-PDF
     * multimodal files are read directly from the downloaded temp file (no double download).
     */
    private async resolveMultimodalFileContent(
        record: WorkingRecord,
        route: VectorRoute,
        fileID: string,
        text: string,
        caps: FileCapabilities | null,
        context: StageContext,
    ): Promise<EmbeddingContent | null> {
        const isPdfHint = await this.isPdfRecordHint(record, route.Item, context);
        if (isPdfHint && !SupportsPdfInput(caps)) {
            return null;
        }
        const temp = await this.getCachedTempMediaFile(
            fileID,
            context,
            DEFAULT_MAX_PDF_SOURCE_BYTES,
        );
        const normalizedMime = temp.MimeType.split(';')[0].trim().toLowerCase();
        const isMultimodalPdfChunk =
            record.GetExtension<string>('Pipeline', 'segmenterKey') === MULTIMODAL_PDF_SEGMENTER_KEY;
        const isPdf =
            normalizedMime === 'application/pdf' ||
            ((isPdfHint || normalizedMime === 'application/octet-stream' || normalizedMime.length === 0) &&
                (await HasPdfMagicHeader(temp.FilePath)));
        if (isPdf) {
            if (!SupportsPdfInput(caps)) {
                return null;
            }
            const range = await this.resolvePdfSliceRange(record, temp.FilePath, fileID, caps);
            const maxBytes = EffectivePdfWindowBytes(caps);
            const slicedBytes = await this.SlicePdfFile(temp.FilePath, fileID, range.StartPage, range.EndPage, maxBytes);
            const block = BuildMediaBlockFromBytes(slicedBytes, 'application/pdf', {
                FileName: temp.FileName,
                PageNumber: range.StartPage,
                MaxBytes: maxBytes,
            });
            return ToEmbeddingContentBlocks([block], text);
        }
        if (isMultimodalPdfChunk) {
            throw new ContentMediaLoadError(
                `MultimodalPdf chunk '${record.Identity.Key}' points to non-PDF file '${fileID}' ('${normalizedMime || 'unknown'}')`,
                'UNSUPPORTED_MIME',
            );
        }
        if (caps && !SupportsMimeType(normalizedMime, caps.SupportedMimeTypes)) {
            return null;
        }
        // EmbedStage always base64-inlines via BuildMediaBlockFromBytes, so clamp to MAX_INLINE_MEDIA_BYTES even if HasFileAPI is true.
        const maxBytes = Math.min(EffectiveInlineMediaCapBytes(caps), MAX_INLINE_MEDIA_BYTES);
        const rawBytes = await readFileBounded(
            temp.FilePath,
            maxBytes,
            (size) =>
                new ContentMediaLoadError(
                    `Media file '${temp.FileName ?? fileID}' (${size} bytes) exceeds maximum inline size of ${maxBytes} bytes`,
                    'OVERSIZED_MEDIA',
                    { MediaSizeBytes: size, MaxAllowedBytes: maxBytes },
                ),
        );
        const block = BuildMediaBlockFromBytes(rawBytes, normalizedMime, {
            FileName: temp.FileName,
            MaxBytes: maxBytes,
        });
        return ToEmbeddingContentBlocks([block], text);
    }

    /** Determines and validates the 1-based inclusive PDF page range to embed for `record`. */
    private async resolvePdfSliceRange(
        record: WorkingRecord,
        filePath: string,
        fileID: string,
        caps: FileCapabilities | null,
    ): Promise<PdfPageRange> {
        const totalPages = await this.InspectPdfPageCount(filePath, fileID);
        if (totalPages <= 0) {
            throw new ContentMediaLoadError(`PDF file '${fileID}' contains 0 pages`, 'UNSUPPORTED_MIME');
        }
        // Unknown model capabilities default to the conservative 6-page cap; drivers that explicitly
        // declare FileCapabilities without MaxPdfPages are only bounded by EffectivePdfWindowBytes.
        const maxPdfPages = caps == null ? DEFAULT_MAX_PDF_PAGES_PER_WINDOW : SafePdfPagesPerWindow(caps);
        const segmenterKey = record.GetExtension<string>('Pipeline', 'segmenterKey');
        const startExt = record.GetExtension<number>('Pipeline', 'pageNumber');
        const endExt = record.GetExtension<number>('Pipeline', 'endPage');
        const segmentTitle = record.GetExtension<string>('Pipeline', 'segmentTitle');

        let explicitRange: PdfPageRange | null = null;
        if (startExt != null && endExt != null) {
            if (!Number.isInteger(startExt) || !Number.isInteger(endExt) || startExt < 1 || endExt < startExt) {
                throw new ContentMediaLoadError(
                    `Invalid PDF page range [${startExt}-${endExt}] on record '${record.Identity.Key}'`,
                    'UNSUPPORTED_MIME',
                );
            }
            explicitRange = { StartPage: startExt, EndPage: endExt };
        } else if (segmenterKey === MULTIMODAL_PDF_SEGMENTER_KEY) {
            // Only parse SegmentTitle as a page range for MultimodalPdf chunks — never mistake a
            // document's own title on MediaPassthrough chunks, and never silently fall back to a
            // single page when SegmentTitle is missing or corrupted (would drop pages 2..N).
            const parsed = ParsePdfPageRange(segmentTitle);
            if (!parsed) {
                throw new ContentMediaLoadError(
                    `MultimodalPdf chunk '${record.Identity.Key}' has no parseable page range in SegmentTitle ('${segmentTitle ?? ''}')`,
                    'UNSUPPORTED_MIME',
                );
            }
            if (typeof startExt === 'number' && Number.isInteger(startExt) && parsed.StartPage !== startExt) {
                throw new ContentMediaLoadError(
                    `MultimodalPdf chunk '${record.Identity.Key}' PageNumber (${startExt}) disagrees with SegmentTitle range [${parsed.StartPage}-${parsed.EndPage}]`,
                    'UNSUPPORTED_MIME',
                );
            }
            explicitRange = parsed;
        } else if (typeof startExt === 'number' && Number.isInteger(startExt) && startExt >= 1) {
            explicitRange = { StartPage: startExt, EndPage: startExt };
        }

        if (explicitRange) {
            if (explicitRange.StartPage < 1 || explicitRange.EndPage > totalPages) {
                throw new ContentMediaLoadError(
                    `PDF page range [${explicitRange.StartPage}-${explicitRange.EndPage}] is out of bounds for ${totalPages}-page PDF '${fileID}'`,
                    'UNSUPPORTED_MIME',
                );
            }
            const span = explicitRange.EndPage - explicitRange.StartPage + 1;
            if (maxPdfPages != null && span > maxPdfPages) {
                if (caps == null) {
                    // Capabilities may be temporarily unavailable during a metadata blip; retry instead of
                    // permanently failing a chunk that a wider-cap model driver may legitimately accept.
                    throw new TransientStageError(
                        `Embedding model capabilities are temporarily unavailable to verify ${span}-page PDF chunk [${explicitRange.StartPage}-${explicitRange.EndPage}]`,
                    );
                }
                throw new ContentMediaLoadError(
                    `PDF chunk pages ${explicitRange.StartPage}-${explicitRange.EndPage} (${span} page(s)) exceed embedding model limit of ${maxPdfPages} page(s)`,
                    'OVERSIZED_MEDIA',
                );
            }
            return explicitRange;
        }

        if (maxPdfPages != null && totalPages > maxPdfPages) {
            if (caps == null) {
                throw new TransientStageError(
                    `Embedding model capabilities are temporarily unavailable to verify ${totalPages}-page PDF '${fileID}'`,
                );
            }
            throw new ContentMediaLoadError(
                `PDF file '${fileID}' has ${totalPages} page(s), exceeding embedding model limit of ${maxPdfPages} page(s); segment into page windows before embedding`,
                'OVERSIZED_MEDIA',
            );
        }
        return { StartPage: 1, EndPage: totalPages };
    }

    /** True when chunk/item metadata hints at a PDF before downloading bytes from storage. */
    private async isPdfRecordHint(
        record: WorkingRecord,
        item: MJContentItemEntity | undefined,
        context: StageContext,
    ): Promise<boolean> {
        if (record.GetExtension<string>('Pipeline', 'segmenterKey') === MULTIMODAL_PDF_SEGMENTER_KEY) {
            return true;
        }
        const explicitMime = nonEmptyString(record.GetExtension<string>('Pipeline', 'mimeType'))?.split(';')[0].trim().toLowerCase();
        if (explicitMime) {
            if (explicitMime === 'application/pdf') {
                return true;
            }
            if (explicitMime !== 'application/octet-stream' && !explicitMime.endsWith('/*')) {
                return false;
            }
        }
        const fileType = record.Get('FileType');
        if (typeof fileType === 'string' && fileType.trim().length > 0) {
            const normalized = fileType.trim().toLowerCase();
            if (normalized === 'pdf') {
                return true;
            }
            if (normalized !== 'other') {
                const knowledge = KnowledgeHubMetadataEngine.Instance;
                if (knowledge.ContentFileTypes.length === 0) {
                    await knowledge.Config(false, context.ContextUser, context.Provider).catch((error: unknown) => {
                        LogError(`EmbedStage: failed to load ContentFileTypes metadata: ${error instanceof Error ? error.message : String(error)}`);
                    });
                }
                const matched = knowledge.ContentFileTypes.find(
                    (ft) =>
                        ft.Name?.trim().toLowerCase() === normalized ||
                        ft.FileExtension?.replace(/^\./, '').trim().toLowerCase() === normalized,
                );
                const ext = matched?.FileExtension?.replace(/^\./, '').trim().toLowerCase();
                if (ext) {
                    return ext === 'pdf';
                }
                return matched?.Name?.trim().toLowerCase() === 'pdf';
            }
        }
        if (item?.ContentFileTypeID) {
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            if (knowledge.ContentFileTypes.length === 0) {
                await knowledge.Config(false, context.ContextUser, context.Provider).catch(() => undefined);
            }
            const matched = knowledge.ContentFileTypes.find((ft) =>
                UUIDsEqual(ft.ID, item.ContentFileTypeID),
            );
            const ext = matched?.FileExtension?.replace(/^\./, '').trim().toLowerCase();
            if (ext && ext !== 'other') {
                return ext === 'pdf';
            }
            if (matched?.Name && matched.Name.trim().toLowerCase() !== 'other') {
                return matched.Name.trim().toLowerCase() === 'pdf';
            }
        }
        const rawUrl = record.Identity.EphemeralID ?? '';
        const cleaned = rawUrl.split('#')[0].split('?')[0].toLowerCase();
        return cleaned.endsWith('.pdf');
    }

    private _mediaLoader?: ContentMediaLoader;
    private _tempFileCache?: UUIDMap<Promise<DownloadedTempMediaFile>>;
    private _pdfDocCache?: UUIDMap<Promise<ParsedPdfDocument>>;
    private _modelCapsCache?: UUIDMap<Promise<FileCapabilities | null>>;

    /** Embed a group (batching plain text and routing multimodal records through EmbedContent), then store it. */
    private async embedAndStore(group: readonly RoutedRecord[], tags: ReadonlyMap<string, string[]>, context: StageContext): Promise<FinalizeResult[]> {
        const infra = group[0].Route.Infrastructure;
        const outcomes: FinalizeResult[] = [];
        const textOnly: Array<{ Routed: RoutedRecord; Text: string }> = [];
        const multimodal: Array<{ Routed: RoutedRecord; Content: EmbeddingContent }> = [];
        const readyToUpsert: Array<{ Routed: RoutedRecord; Vector: number[]; ModelID: string }> = [];

        // Group records sharing a FileID contiguously (in first-seen order) so at most one parsed
        // PDF document and temp file stays resident at a time even on interleaved multi-PDF pages.
        const orderedGroup = orderRecordsByFileID(group);

        // Reference-count FileIDs in this group so each parsed PDF document and its temp file are
        // evicted immediately after its last chunk in the group finishes slicing, bounding RAM and /tmp.
        const remainingFileRefs = new UUIDMap<number>();
        for (const routed of orderedGroup) {
            const fid =
                nonEmptyString(routed.Route.Item?.FileID) ??
                nonEmptyString(routed.Record.GetExtension<string>('Pipeline', 'fileID'));
            if (fid) {
                remainingFileRefs.Set(fid, (remainingFileRefs.Get(fid) ?? 0) + 1);
            }
        }

        let multimodalBytes = 0;
        const runMultimodalBatch = async (
            batch: ReadonlyArray<{ Routed: RoutedRecord; Content: EmbeddingContent }>,
        ): Promise<void> => {
            let embedding: EmbeddingRunResult;
            try {
                embedding = await this.RunEmbedding({
                    Contents: batch.map((m) => m.Content),
                    // Pinned: multimodal vectors share the exact vector space/dimension of this index's model.
                    ModelID: infra.embeddingModelID,
                    Dimensions: infra.dimensions,
                    ContextUser: context.ContextUser,
                    Provider: context.Provider,
                    CancellationToken: context.Signal,
                    Description: 'Content pipeline Embed stage (multimodal)',
                });
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                outcomes.push(
                    ...batch.map((m) => ({
                        Key: m.Routed.Record.Identity.Key,
                        Outcome: Outcome.Retry(`multimodal embedding failed: ${message}`),
                    })),
                );
                return;
            }
            if (!embedding.Success || embedding.Vectors.length !== batch.length) {
                const reason = !embedding.Success
                    ? (embedding.ErrorMessage ?? 'multimodal embedding failed')
                    : `embedding model returned ${embedding.Vectors.length} vector(s) for ${batch.length} multimodal record(s)`;
                const isFatal =
                    !embedding.Success &&
                    embedding.ErrorInfo?.errorType === 'VendorValidationError';
                // Never mark an entire multi-record batch Fatal from one bad record: isolate per record so
                // valid siblings succeed and only the genuinely invalid payload fails fatally.
                if (isFatal && batch.length > 1) {
                    for (const item of batch) {
                        await runMultimodalBatch([item]);
                    }
                    return;
                }
                outcomes.push(
                    ...batch.map((m) => ({
                        Key: m.Routed.Record.Identity.Key,
                        Outcome: isFatal ? Outcome.Fatal(reason) : Outcome.Retry(reason),
                    })),
                );
            } else {
                const modelID = embedding.ModelID ?? infra.embeddingModelID;
                for (let i = 0; i < batch.length; i++) {
                    readyToUpsert.push({ Routed: batch[i].Routed, Vector: embedding.Vectors[i], ModelID: modelID });
                }
            }
        };

        const flushMultimodal = async (): Promise<void> => {
            if (multimodal.length === 0) {
                return;
            }
            const batch = multimodal.splice(0, multimodal.length);
            multimodalBytes = 0;
            await runMultimodalBatch(batch);
        };

        for (const routed of orderedGroup) {
            const fid =
                nonEmptyString(routed.Route.Item?.FileID) ??
                nonEmptyString(routed.Record.GetExtension<string>('Pipeline', 'fileID'));
            let content: EmbeddingContent | null = null;
            try {
                content = await this.ResolveEmbedContent(routed.Record, routed.Route, context);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const isPermanentMediaError =
                    error instanceof ContentMediaLoadError && error.Code !== 'STORAGE_UNAVAILABLE';
                outcomes.push({
                    Key: routed.Record.Identity.Key,
                    Outcome: isPermanentMediaError
                        ? Outcome.Fatal(`media content load failed: ${message}`)
                        : Outcome.Retry(`media content load failed: ${message}`),
                });
                continue;
            } finally {
                if (fid) {
                    const remaining = (remainingFileRefs.Get(fid) ?? 1) - 1;
                    if (remaining <= 0) {
                        remainingFileRefs.Delete(fid);
                        this._pdfDocCache?.Delete(fid);
                        const tempPending = this._tempFileCache?.Get(fid);
                        if (tempPending) {
                            this._tempFileCache?.Delete(fid);
                            await tempPending
                                .then((downloaded) => downloaded.Cleanup())
                                .catch(() => undefined);
                        }
                    } else {
                        remainingFileRefs.Set(fid, remaining);
                    }
                }
            }
            if (content !== null) {
                const entryBytes = estimateEmbeddingContentBytes(content);
                if (multimodal.length > 0 && multimodalBytes + entryBytes > MAX_MULTIMODAL_BATCH_INLINE_BYTES) {
                    await flushMultimodal();
                }
                multimodal.push({ Routed: routed, Content: content });
                multimodalBytes += entryBytes;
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

        await flushMultimodal();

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

    /** Narrowed media modality for capability checks and media slicing, or `null` for text/unknown. */
    private nonTextOrMultimodalModality(record: WorkingRecord): 'image' | 'audio' | 'video' | 'multimodal' | null {
        const modality = record.Get('Modality');
        return modality === 'image' || modality === 'audio' || modality === 'video' || modality === 'multimodal'
            ? modality
            : null;
    }
}

/**
 * Reads a regular file through a single open file descriptor (`open` -> `handle.stat` -> bounded `handle.read`)
 * to avoid `stat`-then-`readFile` filesystem race conditions and never buffer more than `maxBytes + 1` bytes.
 */
async function readFileBounded(
    filePath: string,
    maxBytes: number,
    onOversized: (size: number) => Error,
): Promise<Buffer> {
    const handle = await openFile(filePath, 'r');
    try {
        const info = await handle.stat();
        if (!info.isFile()) {
            throw new ContentMediaLoadError(`Media temp path '${filePath}' is not a regular file`, 'UNSUPPORTED_MIME');
        }
        if (info.size > maxBytes) {
            throw onOversized(info.size);
        }
        const limit = maxBytes + 1;
        const chunks: Buffer[] = [];
        let total = 0;
        const chunkSize = Math.min(limit, Math.max(info.size, BOUNDED_FILE_READ_CHUNK_BYTES));
        while (true) {
            const remaining = limit - total;
            const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
            const { bytesRead } = await handle.read(buf, 0, buf.byteLength, null);
            if (bytesRead === 0) {
                break;
            }
            total += bytesRead;
            if (total > maxBytes) {
                throw onOversized(total);
            }
            chunks.push(bytesRead === buf.byteLength ? buf : buf.subarray(0, bytesRead));
        }
        return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
    } finally {
        await handle.close().catch(() => undefined);
    }
}

function wrapPdfWindowError(error: unknown): Error {
    if (error instanceof PdfPageWindowError) {
        const code =
            error.Code === 'OVERSIZED_PAGE' || error.Code === 'OVERSIZED_SLICE'
                ? 'OVERSIZED_MEDIA'
                : 'UNSUPPORTED_MIME';
        return new ContentMediaLoadError(error.message, code);
    }
    return error instanceof Error ? error : new Error(String(error));
}

function estimateEmbeddingContentBytes(content: EmbeddingContent): number {
    if (typeof content === 'string') {
        return content.length;
    }
    let total = 0;
    for (const block of content) {
        total += typeof block.content === 'string' ? block.content.length : 0;
    }
    return total;
}

/**
 * Stably groups records that share a `FileID` contiguously in first-seen order while leaving
 * fileless records in place, ensuring at most one parsed PDF / temp file is resident at once.
 */
function orderRecordsByFileID(group: readonly RoutedRecord[]): RoutedRecord[] {
    const fileBuckets = new UUIDMap<RoutedRecord[]>();
    const slots: Array<{ Kind: 'Single'; Entry: RoutedRecord } | { Kind: 'Bucket'; Key: string }> = [];
    for (const routed of group) {
        const fid =
            nonEmptyString(routed.Route.Item?.FileID) ??
            nonEmptyString(routed.Record.GetExtension<string>('Pipeline', 'fileID'));
        if (!fid) {
            slots.push({ Kind: 'Single', Entry: routed });
            continue;
        }
        let bucket = fileBuckets.Get(fid);
        if (!bucket) {
            bucket = [];
            fileBuckets.Set(fid, bucket);
            slots.push({ Kind: 'Bucket', Key: fid });
        }
        bucket.push(routed);
    }
    const ordered: RoutedRecord[] = [];
    for (const slot of slots) {
        if (slot.Kind === 'Single') {
            ordered.push(slot.Entry);
        } else {
            ordered.push(...(fileBuckets.Get(slot.Key) ?? []));
        }
    }
    return ordered;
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
        const effectiveMime =
            (block.mimeType && block.mimeType.trim().length > 0 ? block.mimeType : null) ??
            sniffDataUriMimeType(block.content) ??
            inferUrlMimeType(block.content);
        if (effectiveMime) {
            if (!SupportsMimeType(effectiveMime, caps.SupportedMimeTypes)) {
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
        const effectiveMime =
            (block.MimeType && block.MimeType.trim().length > 0 ? block.MimeType : null) ??
            sniffDataUriMimeType(block.Content) ??
            inferUrlMimeType(block.Content);
        if (effectiveMime) {
            if (!SupportsMimeType(effectiveMime, caps.SupportedMimeTypes)) {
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

function inferUrlMimeType(content: string | undefined): string | null {
    if (typeof content !== 'string' || content.startsWith('data:')) {
        return null;
    }
    if (/\.pdf(?:[?#]|$)/i.test(content)) {
        return 'application/pdf';
    }
    return null;
}

function sniffDataUriMimeType(content: string | undefined): string | null {
    if (typeof content !== 'string' || !content.startsWith('data:')) {
        return null;
    }
    const commaIdx = content.indexOf(',');
    if (commaIdx <= 5) {
        return null;
    }
    const header = content.slice(5, commaIdx);
    const mime = header.split(';')[0].trim().toLowerCase();
    return mime.length > 0 ? mime : null;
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
