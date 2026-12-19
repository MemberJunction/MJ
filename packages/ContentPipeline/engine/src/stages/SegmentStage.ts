/**
 * @fileoverview {@link SegmentStage}: cleans a Content Item's text, then splits it into Content Item
 * Chunk records, using `@memberjunction/ai-segmentation`.
 *
 * Extract stores what it read as it read it (an HTML page keeps its markup). Cleaning happens here, so a
 * wrong cleaner or selector is fixed by running Segment again, without fetching from the source again.
 *
 * @module @memberjunction/content-pipeline
 */

import { readFile } from 'node:fs/promises';
import type { FileCapabilities } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { ContentVectorInfrastructure } from '@memberjunction/content-autotagging';
import { IMetadataProvider, LogError } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine, MJContentFileTypeEntity, MJContentSourceEntity, MJContentTypeEntity } from '@memberjunction/core-entities';
import {
    DEFAULT_MAX_PDF_PAGES_PER_WINDOW,
    DEFAULT_MAX_PDF_SOURCE_BYTES,
    DEFAULT_MAX_PDF_TOTAL_PAGES,
    OpenPdfDocument,
    PdfPageWindowError,
    PlanVerifiedPdfPageWindows,
    type VerifiedPdfPageWindow,
} from '@memberjunction/document-parsing';
import { IsPlainObject, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BaseContentCleaner,
    ContentCleaningOptions,
    ContentCleaningResult,
    ContentPage,
    ContentSegment,
    CountLeadingPageBreaks,
    DetectTextStructure,
    FIXED_WINDOW_SEGMENTER_KEY,
    FixedWindowSegmentationOptions,
    HtmlContentCleaningOptions,
    LooksLikeCaptionText,
    MediaReference,
    PAGED_CONTENT_SEGMENTER_KEY,
    ResolveContentCleaner,
    ResolveSegmenter,
    SegmentationOptions,
    SegmentationParams,
    SplitTextIntoPages,
    STRUCTURAL_TEXT_SEGMENTER_KEY,
    StructuralTextSegmentationOptions,
    SuggestCleanerKey,
    TextStructure,
    TRANSCRIPT_SEGMENTER_KEY,
    TranscriptCue,
    TranscriptSegmentationOptions,
} from '@memberjunction/ai-segmentation';
import {
    BasePipelineStage,
    Outcome,
    ResolveConfidence,
    ResolvedConfidenceScale,
    ResolveSectionSummaryConfig,
    StageContext,
    StageDeclaration,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { ContentMediaLoadError, ContentMediaLoader } from '../ContentMediaLoader.js';
import { ContentSourceConfigurationResolver, ResolvedSourceConfiguration } from '../ContentSourceConfigurationResolver.js';
import { FileTypeKey } from '../DetectionCatalog.js';
import {
    EffectivePdfWindowBytes,
    MULTIMODAL_PDF_SEGMENTER_KEY,
    ResolveEmbeddingFileCapabilities,
    ResolveMediaClipProcessor,
    SafeMediaClipDurationMs,
    SafePdfPagesPerWindow,
    SupportsPdfInput,
} from '../MediaClipHelper.js';

/** The registered name. */
export const SEGMENT_STAGE = 'Segment';

/** Segmenter key stamped on single-chunk passthrough records emitted for textless binary media items. */
export const MEDIA_PASSTHROUGH_SEGMENTER_KEY = 'MediaPassthrough';

/** Maximum source PDF file size (50 MiB) streamed for `pdf-lib` page-window planning in SegmentStage. */
export const MAX_PDF_SOURCE_BYTES = DEFAULT_MAX_PDF_SOURCE_BYTES;

/** Upper bound on `MaxPdfTotalPages` overrides so extreme run configs cannot stall the event loop in `pdf-lib`. */
const MAX_PDF_TOTAL_PAGES_HARD_CAP = 500; // Caps synchronous pdf-lib window serialization on huge scanned PDFs even when overridden

/** Effective windowing limits resolved for multimodal PDF segmentation. */
export interface PdfWindowLimits {
    readonly MaxPagesPerWindow: number;
    readonly MaxBytesPerWindow: number;
    readonly MaxTotalPages: number;
    /** False when the resolved embedding model explicitly does not support `application/pdf`. */
    readonly ModelSupportsPdf?: boolean;
}

/** Planned byte-verified PDF windows together with the document's total page count. */
export interface PlannedPdfWindows {
    readonly Windows: readonly VerifiedPdfPageWindow[];
    readonly TotalPages: number;
}

/** The extractor that stores an item's markup as it was served. Its items are cleaned as HTML by default. */
const HTML_EXTRACTOR_KEY = 'Html';

/** Maximum length of `MJContentItemChunkEntity.SegmentTitle` (`nvarchar(500)`). */
const MAX_SEGMENT_TITLE_LENGTH = 500; // Matches nvarchar(500) column limit on MJContentItemChunkEntity.SegmentTitle

/** Structure of a record with no text. */
const NO_TEXT_STRUCTURE: TextStructure = { HasMarkdownHeadings: false, HasHtmlHeadings: false, HasPageBreaks: false };

/** What Segment resolved for one record. */
interface ResolvedSegmentation {
    SegmenterKey: string | null;
    Confidence: ResolvedConfidenceScale;
    Options: SegmentationOptions;
    /** The configured cleaner, or `null` to choose one from what the record's text is. */
    CleanerKey: string | null;
    CleaningOptions: ContentCleaningOptions;
    /** Whether the source/type/run opted into the Section Summary stage (`SummaryStatus = 'Pending'` on headed chunks). */
    SectionSummariesEnabled: boolean;
}

/** Cleans a record's text and splits text or multimodal cues/pages into chunks. */
@RegisterClass(BasePipelineStage, SEGMENT_STAGE)
export class SegmentStage extends BasePipelineStage {
    public readonly Name = SEGMENT_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'SegmentationStatus';

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title', 'Modality', 'Decorator', 'FileType'],
            Writes: [],
            ReadsExtensions: [
                'Pipeline.contentSourceID',
                'Pipeline.segmenterKeyOverride',
                'Pipeline.extractorKey',
                'Pipeline.cues',
                'Pipeline.pages',
                'Pipeline.media',
                'Pipeline.mediaBlocks',
                'Pipeline.embedContent',
                'Pipeline.fileID',
                'Pipeline.mimeType',
                'Pipeline.durationMs',
            ],
            WritesExtensions: [`${SEGMENT_STAGE}.cleanerKey`, `${SEGMENT_STAGE}.segmenterKey`, `${SEGMENT_STAGE}.segmentCount`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before segmentation started');
        }
        const rawText = record.Get('Text');
        const storedText = typeof rawText === 'string' && rawText.trim().length > 0 ? rawText : undefined;
        const cues = record.GetExtension<TranscriptCue[]>('Pipeline', 'cues');
        const pages = record.GetExtension<ContentPage[]>('Pipeline', 'pages');
        const media = record.GetExtension<MediaReference>('Pipeline', 'media');
        const hasCues = Array.isArray(cues) && cues.length > 0;
        const hasPages = Array.isArray(pages) && pages.length > 0;

        if (!storedText && !hasCues && !hasPages) {
            const passthrough = await this.SegmentTextlessMedia(record, media, context);
            if (passthrough) {
                return passthrough;
            }
            return Outcome.Skipped('no text to segment');
        }

        const configured = await this.resolveSegmentation(record, context);
        const mimeType = this.resolveMimeType(record, media);
        const fileHint = this.resolveFileHint(record);
        const extractorKey = record.GetExtension<string>('Pipeline', 'extractorKey');
        const isHtmlExtractor = extractorKey === HTML_EXTRACTOR_KEY;
        const structure = storedText ? DetectTextStructure(storedText) : NO_TEXT_STRUCTURE;
        const resolved = this.applyStructure(configured, structure, storedText, mimeType, extractorKey, fileHint, hasCues);
        const cleaned = storedText ? this.clean(record, storedText, resolved, context, mimeType, isHtmlExtractor) : null;
        const text = cleaned ? (cleaned.Content.trim().length > 0 ? cleaned.Content : undefined) : undefined;
        if (cleaned && !text && !hasCues && !hasPages) {
            return Outcome.Skipped(`no text left to segment after cleaning with '${cleaned.CleanerKey}'`);
        }

        const isCaptionMime = mimeType === 'text/vtt' || mimeType === 'application/x-subrip';
        const isCaptionSource = !isHtmlExtractor && (isCaptionMime || (text !== undefined && LooksLikeCaptionText(text)));
        const multimodalFallbackKey = (hasCues || isCaptionSource)
            ? TRANSCRIPT_SEGMENTER_KEY
            : hasPages
                ? PAGED_CONTENT_SEGMENTER_KEY
                : undefined;
        // Clamp transcript chapters to the embedding model's safe clip duration for audio/video items.
        const effectiveOptions = await this.clampTranscriptOptions(record, resolved.Options, hasCues || isCaptionSource, context);
        // Cleaning trims the text, so page breaks in front of the first text (blank leading pages) are lost;
        // count them first so page numbers still match the source document.
        const firstPageNumber = structure.HasPageBreaks && storedText ? 1 + CountLeadingPageBreaks(storedText) : undefined;
        const derivedPages = !hasPages && text !== undefined && resolved.SegmenterKey === PAGED_CONTENT_SEGMENTER_KEY && structure.HasPageBreaks
            ? SplitTextIntoPages(text, firstPageNumber)
            : undefined;
        const segParams: SegmentationParams = {
            ...(text !== undefined ? { Text: text } : {}),
            ...(hasCues ? { Cues: cues } : {}),
            ...(hasPages ? { Pages: pages } : derivedPages && derivedPages.length > 0 ? { Pages: derivedPages } : {}),
            ...(media ? { Media: media } : {}),
            ...(firstPageNumber !== undefined ? { FirstPageNumber: firstPageNumber } : {}),
            MimeType: mimeType,
            ContextUser: context.ContextUser,
            Options: effectiveOptions,
        };
        // An unresolvable or unconfigured key keeps FixedWindow for unstructured prose while auto-routing cues, pages,
        // captions, headed text and paged text (see applyStructure).
        const segmenter = ResolveSegmenter(resolved.SegmenterKey ?? undefined, multimodalFallbackKey);

        let result;
        try {
            result = await segmenter.Segment(segParams);
        } catch (error) {
            throw new TransientStageError(
                `Segmenting with '${segmenter.Key}' failed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }

        if (!result.Success) {
            return Outcome.Fatal(`Segmentation failed: ${result.ErrorMessage ?? 'unknown reason'}`);
        }
        if (result.Segments.length === 0) {
            return Outcome.Skipped('segmentation produced no segments');
        }

        const decorator = record.Get('Decorator');
        for (const segment of result.Segments) {
            record.AddChild(this.toChunk(record, segment, decorator, resolved.Confidence, resolved.SectionSummariesEnabled));
        }
        if (cleaned) {
            record.SetExtension(SEGMENT_STAGE, 'cleanerKey', cleaned.CleanerKey);
        }
        record.SetExtension(SEGMENT_STAGE, 'segmenterKey', result.SegmenterKey);
        record.SetExtension(SEGMENT_STAGE, 'segmentCount', result.Segments.length);
        if (cleaned) {
            context.ReportProgress(`cleaned with ${cleaned.CleanerKey}, segmented into ${result.Segments.length} chunk(s) with ${result.SegmenterKey}`);
            return Outcome.Complete(`${result.Segments.length} chunk(s) via ${cleaned.CleanerKey} then ${result.SegmenterKey}`);
        }
        context.ReportProgress(`segmented into ${result.Segments.length} chunk(s) with ${result.SegmenterKey}`);
        return Outcome.Complete(`${result.Segments.length} chunk(s) via ${result.SegmenterKey}`);
    }

    /**
     * Handles textless non-text items (`'image' | 'audio' | 'video' | 'multimodal'`) that carry a persisted `FileID`
     * or in-memory media blocks: windows timed audio/video via {@link FixedWindowSegmenter} clamped
     * to the embedding model's clip duration, windows multimodal PDFs into byte-verified page windows
     * via {@link PlanVerifiedPdfPageWindows}, or falls back to a single `MediaPassthrough` chunk.
     * Protected so subclasses can plug in custom media segmenters (e.g., scene detection or ASR).
     */
    protected async SegmentTextlessMedia(
        record: WorkingRecord,
        media: MediaReference | undefined,
        context: StageContext,
    ): Promise<StageOutcome | null> {
        const rawModality = record.Get('Modality');
        const modality =
            rawModality === 'image' || rawModality === 'audio' || rawModality === 'video' || rawModality === 'multimodal'
                ? rawModality
                : null;
        if (!modality) {
            return null;
        }
        const itemColumns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const fileID =
            nonEmpty(record.GetExtension<string>('Pipeline', 'fileID')) ??
            nonEmpty(itemColumns?.FileID);
        // When a FileID is present, omit parent un-sliced mediaBlocks/embedContent so EmbedStage slices each window.
        const mediaBlocks = fileID ? undefined : record.GetExtension<readonly unknown[]>('Pipeline', 'mediaBlocks');
        const embedContent = fileID ? undefined : record.GetExtension<readonly unknown[]>('Pipeline', 'embedContent');
        const hasInMemoryMedia =
            (Array.isArray(mediaBlocks) && mediaBlocks.length > 0) ||
            (Array.isArray(embedContent) && embedContent.length > 0) ||
            media != null;

        if (!fileID && !hasInMemoryMedia) {
            return null;
        }

        const resolved = await this.resolveSegmentation(record, context);
        if (modality === 'audio' || modality === 'video') {
            const windowed = await this.tryFixedWindowMedia(record, modality, fileID, media, resolved, context);
            if (windowed) {
                return windowed;
            }
        }
        if (modality === 'multimodal' && fileID && (await this.isPdfRecord(record, media, context))) {
            return this.tryMultimodalPdf(record, fileID, resolved, context);
        }
        const title = nonEmpty(record.Get('Title')) ?? undefined;
        const segment: ContentSegment = {
            Sequence: 0,
            Text: '',
            Modality: modality,
            SegmenterKey: MEDIA_PASSTHROUGH_SEGMENTER_KEY,
            Depth: 0,
            TokenEstimate: 0,
            ...(title ? { Title: title } : {}),
        };
        const chunk = this.decorateMediaChunk(
            this.toChunk(record, segment, record.Get('Decorator'), resolved.Confidence),
            fileID,
            mediaBlocks,
            embedContent,
        );

        record.AddChild(chunk);
        record.SetExtension(SEGMENT_STAGE, 'segmenterKey', MEDIA_PASSTHROUGH_SEGMENTER_KEY);
        record.SetExtension(SEGMENT_STAGE, 'segmentCount', 1);
        context.ReportProgress(`segmented into 1 chunk(s) with ${MEDIA_PASSTHROUGH_SEGMENTER_KEY}`);
        return Outcome.Complete(`1 chunk(s) via ${MEDIA_PASSTHROUGH_SEGMENTER_KEY}`);
    }

    /**
     * Probes duration for textless audio/video and delegates windowing to {@link FixedWindowSegmenter},
     * clamping `WindowMs` to the embedding model's safe clip duration when known.
     */
    private async tryFixedWindowMedia(
        record: WorkingRecord,
        modality: 'audio' | 'video',
        fileID: string | null,
        media: MediaReference | undefined,
        resolved: ResolvedSegmentation,
        context: StageContext,
    ): Promise<StageOutcome | null> {
        const durationMs = await this.ProbeMediaDuration(record, fileID, context);
        if (durationMs == null || durationMs <= 0) {
            return null;
        }
        const clipCapMs = await this.ResolveMediaClipCapMs(record, modality, context);
        const configuredWindowMs = (resolved.Options as FixedWindowSegmentationOptions).WindowMs;
        const windowMs =
            clipCapMs != null
                ? Math.min(configuredWindowMs ?? clipCapMs, clipCapMs)
                : configuredWindowMs;
        const mimeType = this.resolveMimeType(record, media) ?? `${modality}/*`;
        const segmenter = ResolveSegmenter(FIXED_WINDOW_SEGMENTER_KEY);
        const segResult = await segmenter.Segment({
            Media: media ?? { MimeType: mimeType, URL: record.Identity.EphemeralID },
            MimeType: mimeType,
            DurationMs: durationMs,
            ContextUser: context.ContextUser,
            Options: {
                ...resolved.Options,
                ...(windowMs != null ? { WindowMs: windowMs } : {}),
            } as FixedWindowSegmentationOptions,
        });
        if (!segResult.Success || segResult.Segments.length === 0) {
            return null;
        }
        // When a FileID is present, omit parent un-sliced mediaBlocks/embedContent so EmbedStage slices each [StartMs, EndMs] window.
        const mediaBlocks = fileID ? undefined : record.GetExtension<readonly unknown[]>('Pipeline', 'mediaBlocks');
        const embedContent = fileID ? undefined : record.GetExtension<readonly unknown[]>('Pipeline', 'embedContent');
        const decorator = record.Get('Decorator');
        for (const segment of segResult.Segments) {
            const chunk = this.decorateMediaChunk(
                this.toChunk(record, segment, decorator, resolved.Confidence),
                fileID,
                mediaBlocks,
                embedContent,
            );
            record.AddChild(chunk);
        }
        record.SetExtension(SEGMENT_STAGE, 'segmenterKey', segResult.SegmenterKey);
        record.SetExtension(SEGMENT_STAGE, 'segmentCount', segResult.Segments.length);
        context.ReportProgress(`segmented into ${segResult.Segments.length} chunk(s) with ${segResult.SegmenterKey}`);
        return Outcome.Complete(`${segResult.Segments.length} chunk(s) via ${segResult.SegmenterKey}`);
    }

    private decorateMediaChunk(
        chunk: WorkingRecord,
        fileID: string | null,
        mediaBlocks: readonly unknown[] | undefined,
        embedContent: readonly unknown[] | undefined,
    ): WorkingRecord {
        const chunkColumns = chunk.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
        chunk.SetExtension('Pipeline', 'columns', {
            ...chunkColumns,
            EmbeddingStatus: 'Pending',
        });
        chunk.SetExtension('Pipeline', 'embeddingStatus', 'Pending');
        if (Array.isArray(mediaBlocks) && mediaBlocks.length > 0) {
            chunk.SetExtension('Pipeline', 'mediaBlocks', mediaBlocks);
        }
        if (Array.isArray(embedContent) && embedContent.length > 0) {
            chunk.SetExtension('Pipeline', 'embedContent', embedContent);
        }
        if (fileID) {
            chunk.SetExtension('Pipeline', 'fileID', fileID);
        }
        return chunk;
    }

    /** Clamps `TranscriptSegmenter`'s `MaxChapterMs` to the embedding model's safe clip duration for audio/video items. */
    private async clampTranscriptOptions(
        record: WorkingRecord,
        options: SegmentationOptions,
        isTranscript: boolean,
        context: StageContext,
    ): Promise<SegmentationOptions> {
        if (!isTranscript) {
            return options;
        }
        const modality = record.Get('Modality');
        if (modality !== 'audio' && modality !== 'video') {
            return options;
        }
        const clipCapMs = await this.ResolveMediaClipCapMs(record, modality, context);
        if (clipCapMs == null) {
            return options;
        }
        const transcriptOpts = options as TranscriptSegmentationOptions;
        const clampedMaxChapterMs = Math.min(transcriptOpts.MaxChapterMs ?? clipCapMs, clipCapMs);
        return { ...transcriptOpts, MaxChapterMs: clampedMaxChapterMs } as TranscriptSegmentationOptions;
    }

    /**
     * Plans byte-verified page windows for a textless multimodal PDF (`FileID`) and emits one
     * `MultimodalPdf` chunk per window with `PageNumber` and `SegmentTitle` (`"Pages 1–6"`).
     */
    private async tryMultimodalPdf(
        record: WorkingRecord,
        fileID: string,
        resolved: ResolvedSegmentation,
        context: StageContext,
    ): Promise<StageOutcome> {
        const limits = await this.ResolvePdfWindowLimits(record, context);
        if (limits.ModelSupportsPdf === false) {
            return Outcome.Skipped("embedding model does not support 'application/pdf' inputs");
        }
        let planned: PlannedPdfWindows;
        try {
            planned = await this.PlanPdfWindows(record, fileID, limits, context);
        } catch (error: unknown) {
            if (context.Signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
                return Outcome.Retry('cancelled during PDF segmentation');
            }
            if (error instanceof PdfPageWindowError) {
                return Outcome.Fatal(`PDF segmentation failed: ${error.message}`);
            }
            if (error instanceof ContentMediaLoadError) {
                if (error.Code === 'STORAGE_UNAVAILABLE') {
                    throw new TransientStageError(`Loading PDF for segmentation failed: ${error.message}`, { cause: error });
                }
                return Outcome.Fatal(`PDF segmentation failed: ${error.message}`);
            }
            throw new TransientStageError(
                `Loading PDF for segmentation failed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
        const { Windows: windows, TotalPages: totalPages } = planned;
        if (windows.length === 0) {
            return Outcome.Skipped('PDF contains no pages to segment');
        }
        const truncated = totalPages > limits.MaxTotalPages;
        if (truncated) {
            context.Log.Warning(
                `Multimodal PDF '${record.Identity.EphemeralID}' has ${totalPages} page(s); ` +
                    `indexed first ${limits.MaxTotalPages} page(s) per MaxPdfTotalPages limit`,
            );
        }
        const decorator = record.Get('Decorator');
        for (let i = 0; i < windows.length; i++) {
            const win = windows[i];
            const segment: ContentSegment = {
                Sequence: i,
                Text: '',
                Modality: 'multimodal',
                SegmenterKey: MULTIMODAL_PDF_SEGMENTER_KEY,
                Depth: 0,
                TokenEstimate: 0,
                PageNumber: win.StartPage,
                Title: win.Label,
            };
            const chunk = this.decorateMediaChunk(
                this.toChunk(record, segment, decorator, resolved.Confidence),
                fileID,
                undefined,
                undefined,
            );
            chunk.SetExtension('Pipeline', 'endPage', win.EndPage);
            record.AddChild(chunk);
        }
        record.SetExtension(SEGMENT_STAGE, 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
        record.SetExtension(SEGMENT_STAGE, 'segmentCount', windows.length);
        const truncationNote = truncated ? ` (truncated to first ${limits.MaxTotalPages} of ${totalPages} page(s))` : '';
        context.ReportProgress(`segmented into ${windows.length} chunk(s) with ${MULTIMODAL_PDF_SEGMENTER_KEY}${truncationNote}`);
        return Outcome.Complete(`${windows.length} chunk(s) via ${MULTIMODAL_PDF_SEGMENTER_KEY}${truncationNote}`);
    }

    /**
     * Resolves page-count, byte-size, and total-page ceilings for multimodal PDF windowing,
     * clamping run configuration overrides against the routed embedding model's capabilities.
     * Protected so subclasses/tests can supply PDF window limits directly.
     */
    protected async ResolvePdfWindowLimits(
        record: WorkingRecord,
        context: StageContext,
    ): Promise<PdfWindowLimits> {
        const embeddingModelID = await this.resolveEmbeddingModelID(record, context);
        const caps = embeddingModelID
            ? await this.getCachedEmbeddingCapabilities(embeddingModelID, context)
            : null;
        if (caps != null && !SupportsPdfInput(caps)) {
            return {
                MaxPagesPerWindow: DEFAULT_MAX_PDF_PAGES_PER_WINDOW,
                MaxBytesPerWindow: EffectivePdfWindowBytes(caps),
                MaxTotalPages: DEFAULT_MAX_PDF_TOTAL_PAGES,
                ModelSupportsPdf: false,
            };
        }
        const cfgPages = positiveIntConfig(context.Configuration.MaxPdfPagesPerWindow);
        const cfgBytes = positiveIntConfig(context.Configuration.MaxPdfBytesPerWindow);
        const cfgTotal = positiveIntConfig(context.Configuration.MaxPdfTotalPages);
        const modelPages = SafePdfPagesPerWindow(caps);
        const modelBytes = EffectivePdfWindowBytes(caps);
        // When model capabilities are unknown (caps == null), clamp to DEFAULT_MAX_PDF_PAGES_PER_WINDOW
        // so SegmentStage never emits wider windows than EmbedStage's unknown-caps ceiling. When a PDF-capable
        // driver omits MaxPdfPages, keep the default window size at DEFAULT_MAX_PDF_PAGES_PER_WINDOW unless
        // explicitly configured wider (still bounded by maxTotalPages).
        const pageCeiling = modelPages ?? (caps == null ? DEFAULT_MAX_PDF_PAGES_PER_WINDOW : MAX_PDF_TOTAL_PAGES_HARD_CAP);
        const defaultPages = modelPages ?? DEFAULT_MAX_PDF_PAGES_PER_WINDOW;
        const maxTotalPages = Math.min(cfgTotal ?? DEFAULT_MAX_PDF_TOTAL_PAGES, MAX_PDF_TOTAL_PAGES_HARD_CAP);
        return {
            MaxPagesPerWindow: Math.min(cfgPages ?? defaultPages, pageCeiling, maxTotalPages),
            MaxBytesPerWindow: cfgBytes != null ? Math.min(cfgBytes, modelBytes) : modelBytes,
            MaxTotalPages: maxTotalPages,
            ModelSupportsPdf: true,
        };
    }

    /**
     * Streams a persisted PDF `FileID` to a bounded temp file and plans byte-verified page windows.
     * Protected so subclasses/tests can supply planned windows without touching storage.
     */
    protected async PlanPdfWindows(
        _record: WorkingRecord,
        fileID: string,
        limits: PdfWindowLimits,
        context: StageContext,
    ): Promise<PlannedPdfWindows> {
        const temp = await new ContentMediaLoader().DownloadFileToTempFile(
            fileID,
            context.Provider,
            context.ContextUser,
            MAX_PDF_SOURCE_BYTES,
        );
        try {
            // Release raw PDF buffer immediately after OpenPdfDocument so multi-window planning
            // does not retain an extra 50 MiB buffer alongside the parsed PDFDocument graph.
            const doc = await OpenPdfDocument(await readFile(temp.FilePath));
            const windows = await PlanVerifiedPdfPageWindows(null, {
                Document: doc,
                MaxPagesPerWindow: limits.MaxPagesPerWindow,
                MaxBytesPerWindow: limits.MaxBytesPerWindow,
                MaxTotalPages: limits.MaxTotalPages,
                Signal: context.Signal,
            });
            return { Windows: windows, TotalPages: doc.PageCount };
        } finally {
            await temp.Cleanup();
        }
    }

    private _modelCapsByProvider?: WeakMap<IMetadataProvider, UUIDMap<Promise<FileCapabilities | null>>>;

    private getCachedEmbeddingCapabilities(
        embeddingModelID: string,
        context: StageContext,
    ): Promise<FileCapabilities | null> {
        this._modelCapsByProvider ??= new WeakMap<IMetadataProvider, UUIDMap<Promise<FileCapabilities | null>>>();
        let byModel = this._modelCapsByProvider.get(context.Provider);
        if (!byModel) {
            byModel = new UUIDMap<Promise<FileCapabilities | null>>();
            this._modelCapsByProvider.set(context.Provider, byModel);
        }
        const cached = byModel.Get(embeddingModelID);
        if (cached) {
            return cached;
        }
        const modelMap = byModel;
        const pending = ResolveEmbeddingFileCapabilities(embeddingModelID, context.Provider, context.ContextUser)
            .then((caps) => {
                // Do not poison the cache with transient null resolutions (e.g. AIEngine.Config blips).
                if (caps == null) {
                    modelMap.Delete(embeddingModelID);
                }
                return caps;
            })
            .catch((error: unknown) => {
                modelMap.Delete(embeddingModelID);
                throw error;
            });
        modelMap.Set(embeddingModelID, pending);
        return pending;
    }

    /** True when the record's MIME type, `FileType` (including custom `Content File Types` names), or URL extension identifies a PDF. */
    private async isPdfRecord(record: WorkingRecord, media: MediaReference | undefined, context: StageContext): Promise<boolean> {
        const mime = this.resolveMimeType(record, media)?.split(';')[0].trim().toLowerCase();
        if (mime) {
            if (mime === 'application/pdf') {
                return true;
            }
            // An explicit concrete non-PDF MIME (e.g. 'image/png', 'video/mp4') is authoritative;
            // only generic/wildcard/octet-stream MIME falls through to FileType/URL hints.
            if (mime !== 'application/octet-stream' && !mime.endsWith('/*')) {
                return false;
            }
        }
        // Check explicit FileType (resolved via ContentFileTypes) BEFORE URL extension so a
        // cold-hydrated non-PDF (e.g. PNG detected by byte signature on a `.pdf` URL) is not misrouted.
        const rawFileType = record.Get('FileType');
        if (typeof rawFileType === 'string' && rawFileType.trim().length > 0) {
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            if (knowledge.ContentFileTypes.length === 0) {
                await knowledge.Config(false, context.ContextUser, context.Provider).catch((error: unknown) => {
                    LogError(`SegmentStage: failed to load ContentFileTypes metadata: ${error instanceof Error ? error.message : String(error)}`);
                });
            }
            const resolvedType = recordFileType(record, knowledge.ContentFileTypes);
            if (resolvedType && resolvedType !== 'other') {
                return resolvedType === 'pdf';
            }
        }
        return extractUrlExtension(record.Identity.EphemeralID) === 'pdf';
    }

    /**
     * Resolves an audio/video item's duration in ms from `Pipeline.durationMs` or by streaming
     * `FileID` to a temp file and invoking the registered {@link BaseMediaClipProcessor}.
     * Protected so subclasses/tests can provide duration without `ffprobe`.
     */
    protected async ProbeMediaDuration(
        record: WorkingRecord,
        fileID: string | null,
        context: StageContext,
    ): Promise<number | null> {
        const preset = record.GetExtension<number>('Pipeline', 'durationMs');
        if (typeof preset === 'number' && Number.isFinite(preset) && preset > 0) {
            return preset;
        }
        if (!fileID) {
            return null;
        }
        try {
            const temp = await new ContentMediaLoader().DownloadFileToTempFile(fileID, context.Provider, context.ContextUser);
            try {
                return await ResolveMediaClipProcessor().ProbeFileDurationMs(temp.FilePath);
            } finally {
                await temp.Cleanup();
            }
        } catch (error) {
            LogError(
                `SegmentStage.ProbeMediaDuration: failed to probe duration for FileID '${fileID}' ` +
                    `(falling back to MediaPassthrough): ${error instanceof Error ? error.message : String(error)}`,
            );
            return null;
        }
    }

    /**
     * Resolves the embedding model's safe clip duration ceiling in ms for an audio/video item.
     * Protected so subclasses/tests can supply a model cap directly.
     */
    protected async ResolveMediaClipCapMs(
        record: WorkingRecord,
        modality: 'audio' | 'video',
        context: StageContext,
    ): Promise<number | null> {
        const embeddingModelID = await this.resolveEmbeddingModelID(record, context);
        if (!embeddingModelID) {
            return null;
        }
        const caps = await ResolveEmbeddingFileCapabilities(embeddingModelID, context.Provider, context.ContextUser);
        return SafeMediaClipDurationMs(modality, caps);
    }

    /**
     * Resolves the item's embedding model ID via run config, source/type overrides, or
     * {@link ContentVectorInfrastructure.ResolveVectorIndexID} (covering `VectorIndexID`,
     * `ContentPipeline.DefaultVectorIndexID`, and Canon's shared vector index).
     */
    private async resolveEmbeddingModelID(record: WorkingRecord, context: StageContext): Promise<string | null> {
        const fromRun = nonEmpty(context.Configuration.EmbeddingModelID);
        if (fromRun) {
            return fromRun;
        }
        const contentSourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
        if (!contentSourceID) {
            return null;
        }
        try {
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            await knowledge.Config(false, context.ContextUser, context.Provider);
            const source = knowledge.GetContentSourceByID(contentSourceID);
            const contentType = source?.ContentTypeID ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined;
            const direct = nonEmpty(source?.EmbeddingModelID) ?? nonEmpty(contentType?.EmbeddingModelID);
            if (direct) {
                return direct;
            }
            if (!source) {
                return null;
            }
            const infra = new ContentVectorInfrastructure(context.Provider, context.ContextUser);
            const vectorIndexID = await infra.ResolveVectorIndexID(source);
            if (!vectorIndexID) {
                return null;
            }
            await AIEngine.Instance.Config(false, context.ContextUser, context.Provider);
            const vectorIndex = AIEngine.Instance.VectorIndexes.find((v) => UUIDsEqual(v.ID, vectorIndexID));
            return nonEmpty(vectorIndex?.EmbeddingModelID);
        } catch (error) {
            LogError(
                `SegmentStage: could not resolve embedding model ID for ContentSource '${contentSourceID}': ` +
                    `${error instanceof Error ? error.message : String(error)}`,
            );
            return null;
        }
    }

    /**
     * Fold the text's own structure into the resolved settings.
     *
     * - **No segmenter configured**: text with headings (Markdown lines, or `<h1>`-`<h6>` in HTML) is split by
     *   structure (`StructuralText`); text with page breaks but no headings is split by page (`PagedContent`).
     *   Anything else, and every caption transcript, keeps the previous default. A configured key always wins,
     *   so `SegmenterKey: 'FixedWindow'` restores fixed windows for a source.
     * - **HTML split by structure**: the HTML cleaner would turn `<h1>`-`<h6>` into plain text, losing the very
     *   sections the segmenter needs, so it renders them as Markdown headings instead (`HeadingsAsMarkdown`,
     *   unless the source set it) and the segmenter reads Markdown (`HeadingSyntax`, unless set).
     */
    private applyStructure(
        configured: ResolvedSegmentation,
        structure: TextStructure,
        storedText: string | undefined,
        mimeType: string | undefined,
        extractorKey: string | undefined,
        fileHint: string | undefined,
        hasCues: boolean,
    ): ResolvedSegmentation {
        const isHtmlExtractor = extractorKey === HTML_EXTRACTOR_KEY;
        const isHtml = isHtmlExtractor || mimeType === 'text/html';
        const isCaption = !isHtmlExtractor
            && (mimeType === 'text/vtt' || mimeType === 'application/x-subrip' || (storedText !== undefined && LooksLikeCaptionText(storedText)));
        let segmenterKey = configured.SegmenterKey;
        if (!segmenterKey && !hasCues && !isCaption) {
            const allowMarkdownHeadings = allowsMarkdownHeadingAutoDetection(mimeType, extractorKey, fileHint);
            const hasHeadings = (allowMarkdownHeadings && structure.HasMarkdownHeadings) || (isHtml && structure.HasHtmlHeadings);
            segmenterKey = hasHeadings ? STRUCTURAL_TEXT_SEGMENTER_KEY : structure.HasPageBreaks ? PAGED_CONTENT_SEGMENTER_KEY : null;
        }
        if (segmenterKey !== STRUCTURAL_TEXT_SEGMENTER_KEY || !isHtml || !structure.HasHtmlHeadings) {
            return { ...configured, SegmenterKey: segmenterKey };
        }
        const cleaning: HtmlContentCleaningOptions = { ...configured.CleaningOptions };
        cleaning.HeadingsAsMarkdown = cleaning.HeadingsAsMarkdown ?? true;
        const options: StructuralTextSegmentationOptions = { ...configured.Options };
        options.HeadingSyntax = options.HeadingSyntax ?? 'markdown';
        return { ...configured, SegmenterKey: segmenterKey, CleaningOptions: cleaning, Options: options };
    }

    /**
     * Clean the stored text with the configured cleaner, or, with none configured, the one that suits what
     * the text is: HTML for an item the Html extractor read (its text is the page's markup), plain text
     * otherwise (including timed caption transcripts, whose `<v Speaker>` tags must not be stripped as HTML).
     */
    private clean(
        record: WorkingRecord,
        text: string,
        resolved: ResolvedSegmentation,
        context: StageContext,
        mimeTypeHint?: string,
        isHtmlExtractor: boolean = record.GetExtension<string>('Pipeline', 'extractorKey') === HTML_EXTRACTOR_KEY,
    ): ContentCleaningResult {
        const isCaptionMime = mimeTypeHint === 'text/vtt' || mimeTypeHint === 'application/x-subrip';
        const isCaption = !isHtmlExtractor && (isCaptionMime || LooksLikeCaptionText(text));
        const isHtml = isHtmlExtractor || (!isCaption && mimeTypeHint === 'text/html');
        const mimeType = isHtml ? 'text/html' : isCaption ? (mimeTypeHint ?? 'text/vtt') : 'text/plain';
        // The resolved key is registered (unregistered ones were skipped); the built-in choice for the text backs it
        // up, so markup is never cleaned as plain text. The result names the key that actually ran.
        const cleaner = ResolveContentCleaner(resolved.CleanerKey ?? undefined, SuggestCleanerKey(mimeType));
        const itemUrl = parseHttpUrl(record.Identity.EphemeralID);
        const result = cleaner.Clean({
            Content: text,
            MimeType: mimeType,
            ...(itemUrl ? { URL: itemUrl } : {}),
            Options: resolved.CleaningOptions,
        });
        if (!result.Success) {
            context.Log.Warning(`cleaning with '${result.CleanerKey}' failed, segmenting the text uncleaned: ${result.ErrorMessage ?? 'unknown reason'}`);
        }
        for (const warning of result.Warnings) {
            context.Log.Warning(`${result.CleanerKey}: ${warning}`);
        }
        return result;
    }

    /**
     * One segment as a chunk record. The parent's decorator goes in the chunk's own `Decorator`
     * field, not its text, so the text stays a faithful slice of the parent's cleaned text. Multimodal
     * and structural provenance columns ride in `Pipeline.columns` to {@link WorkingRecordCommitter}.
     */
    private toChunk(
        parent: WorkingRecord,
        segment: ContentSegment,
        decorator: unknown,
        confidence: ResolvedConfidenceScale,
        sectionSummariesEnabled = false,
    ): WorkingRecord {
        const url = `${parent.Identity.EphemeralID}#segment-${segment.Sequence}`;
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', url));
        const queueSummary = sectionSummariesEnabled && segment.Title != null && segment.Title.trim().length > 0;
        const columns = this.buildChunkColumns(segment, queueSummary);
        chunk.SetExtension('Pipeline', 'columns', columns);
        this.applyChunkExtensions(chunk, segment, queueSummary);
        chunk.Propose('Text', segment.Text ?? '', confidence.SegmentText, SEGMENT_STAGE);
        chunk.Propose('Modality', segment.Modality, confidence.SegmentText, SEGMENT_STAGE);
        if (typeof decorator === 'string' && decorator.length > 0) {
            chunk.Propose('Decorator', decorator, parent.GetConfidence('Decorator'), `${SEGMENT_STAGE}.InheritedFromParent`);
        }
        return chunk;
    }

    /** Build the non-well-known `MJContentItemChunkEntity` columns emitted by segmentation. */
    private buildChunkColumns(segment: ContentSegment, queueSummary = false): Record<string, unknown> {
        const columns: Record<string, unknown> = {
            Sequence: segment.Sequence,
        };
        if (segment.SegmenterKey) {
            columns.SegmenterKey = segment.SegmenterKey;
        }
        if (segment.StartMs != null) {
            columns.StartMs = segment.StartMs;
        }
        if (segment.EndMs != null) {
            columns.EndMs = segment.EndMs;
        }
        if (segment.StartOffset != null) {
            columns.StartOffset = segment.StartOffset;
        }
        if (segment.EndOffset != null) {
            columns.EndOffset = segment.EndOffset;
        }
        if (segment.PageNumber != null) {
            columns.PageNumber = segment.PageNumber;
        }
        if (segment.Title != null && segment.Title.trim().length > 0) {
            columns.SegmentTitle = segment.Title.trim().slice(0, MAX_SEGMENT_TITLE_LENGTH);
        }
        if ((segment.Modality === 'audio' || segment.Modality === 'video') && segment.Text) {
            columns.Transcript = segment.Text;
        }
        if (queueSummary) {
            columns.SummaryStatus = 'Pending';
        }
        return columns;
    }

    /** Mirror chunk provenance into `Pipeline.*` extensions so chained in-memory stages match hydration. */
    private applyChunkExtensions(chunk: WorkingRecord, segment: ContentSegment, queueSummary = false): void {
        chunk.SetExtension('Pipeline', 'sequence', segment.Sequence);
        if (segment.SegmenterKey) {
            chunk.SetExtension('Pipeline', 'segmenterKey', segment.SegmenterKey);
        }
        if (segment.StartMs != null) {
            chunk.SetExtension('Pipeline', 'startMs', segment.StartMs);
        }
        if (segment.EndMs != null) {
            chunk.SetExtension('Pipeline', 'endMs', segment.EndMs);
        }
        if (segment.StartOffset != null) {
            chunk.SetExtension('Pipeline', 'startOffset', segment.StartOffset);
        }
        if (segment.EndOffset != null) {
            chunk.SetExtension('Pipeline', 'endOffset', segment.EndOffset);
        }
        if (segment.PageNumber != null) {
            chunk.SetExtension('Pipeline', 'pageNumber', segment.PageNumber);
        }
        if (segment.Title != null && segment.Title.trim().length > 0) {
            chunk.SetExtension('Pipeline', 'segmentTitle', segment.Title.trim().slice(0, MAX_SEGMENT_TITLE_LENGTH));
        }
        if ((segment.Modality === 'audio' || segment.Modality === 'video') && segment.Text) {
            chunk.SetExtension('Pipeline', 'transcript', segment.Text);
        }
        if (segment.ParentSequence != null) {
            chunk.SetExtension('Pipeline', 'parentSequence', segment.ParentSequence);
        }
        if (queueSummary) {
            chunk.SetExtension('Pipeline', 'summaryStatus', 'Pending');
        }
    }

    /** Resolve a media/document MIME hint from explicit extensions, `Media`, `Modality`, or `FileType`. */
    private resolveMimeType(record: WorkingRecord, media?: MediaReference): string | undefined {
        const explicit = record.GetExtension<string>('Pipeline', 'mimeType') ?? media?.MimeType;
        if (explicit && explicit.trim().length > 0) {
            return explicit.trim();
        }
        const modality = record.Get('Modality');
        if (modality === 'video') {
            return 'video/*';
        }
        if (modality === 'audio') {
            return 'audio/*';
        }
        const fileType = typeof record.Get('FileType') === 'string' ? (record.Get('FileType') as string).toLowerCase() : '';
        if (fileType === 'vtt') {
            return 'text/vtt';
        }
        if (fileType === 'srt') {
            return 'application/x-subrip';
        }
        if (fileType === 'html' || fileType === 'htm' || fileType === 'xhtml') {
            return 'text/html';
        }
        if (fileType === 'pdf') {
            return 'application/pdf';
        }
        return undefined;
    }

    /** Extract a normalized file extension from the item's URL or `FileType` field for heading auto-detection gating. */
    private resolveFileHint(record: WorkingRecord): string | undefined {
        const urlExt = extractUrlExtension(record.Identity.EphemeralID);
        if (urlExt) {
            return urlExt;
        }
        const rawFileType = record.Get('FileType');
        if (typeof rawFileType === 'string' && rawFileType.trim().length > 0) {
            return normalizeFileType(rawFileType);
        }
        return undefined;
    }

    /**
     * Resolves segmentation and cleaning settings in canonical precedence order:
     * Item override → Run Configuration → Content Source → Content Source Type / Content Type → Default.
     * The cleaner is chosen from the item's detected file type, by {@link cleanerCandidates}.
     */
    private async resolveSegmentation(record: WorkingRecord, context: StageContext): Promise<ResolvedSegmentation> {
        const itemColumns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const fromColumns = typeof itemColumns?.SegmenterKeyOverride === 'string' && itemColumns.SegmenterKeyOverride.trim().length > 0
            ? itemColumns.SegmenterKeyOverride.trim()
            : null;
        const itemOverride = fromColumns ?? record.GetExtension<string>('Pipeline', 'segmenterKeyOverride');
        const runKey = nonEmpty(context.Configuration.SegmenterKey);
        const runCleaningOptions = (context.Configuration.CleaningOptions as ContentCleaningOptions | undefined) ?? {};
        const contentSourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
        if (!contentSourceID) {
            return {
                SegmenterKey: itemOverride ?? runKey,
                Confidence: ResolveConfidence(context.Configuration),
                Options: (context.Configuration.SegmentationOptions as SegmentationOptions) ?? {},
                CleanerKey: this.firstRegisteredCleaner(cleanerCandidates(recordFileType(record), context.Configuration), context),
                CleaningOptions: runCleaningOptions,
                SectionSummariesEnabled: ResolveSectionSummaryConfig(context.Configuration).Enabled,
            };
        }
        const knowledge = KnowledgeHubMetadataEngine.Instance;
        await knowledge.Config(false, context.ContextUser, context.Provider);
        let source = knowledge.ContentSources.find((c) => UUIDsEqual(c.ID, contentSourceID));
        if (!source) {
            await knowledge.Config(true, context.ContextUser, context.Provider);
            source = knowledge.ContentSources.find((c) => UUIDsEqual(c.ID, contentSourceID));
        }
        const contentType = source?.ContentTypeID
            ? knowledge.ContentTypes.find((t) => UUIDsEqual(t.ID, source.ContentTypeID))
            : undefined;
        const resolvedConfig = source
            ? await new ContentSourceConfigurationResolver(context.Provider, context.ContextUser).Resolve(contentSourceID, context.ContextUser)
            : null;
        const sourceKey =
            source?.SegmenterKey ??
            (typeof resolvedConfig?.Configuration.SegmenterKey === 'string' ? resolvedConfig.Configuration.SegmenterKey : null) ??
            (typeof resolvedConfig?.Settings.SegmenterKey === 'string' ? resolvedConfig.Settings.SegmenterKey : null);
        const typeKey =
            contentType?.SegmenterKey ??
            (typeof resolvedConfig?.TypeConfiguration.SegmenterKey === 'string' ? resolvedConfig.TypeConfiguration.SegmenterKey : null);
        const contentTypeConfig = readTypeConfiguration(contentType);
        const fileType = recordFileType(record, knowledge.ContentFileTypes ?? []);
        const candidates = cleanerCandidates(fileType, context.Configuration, { source, contentType, contentTypeConfig, resolvedConfig });
        return {
            CleanerKey: this.firstRegisteredCleaner(candidates, context),
            CleaningOptions: {
                ...(contentTypeConfig.CleaningOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.TypeConfiguration.CleaningOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.Configuration.CleaningOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.Settings.CleaningOptions as Record<string, unknown> | undefined),
                ...runCleaningOptions,
            },
            SegmenterKey: itemOverride ?? runKey ?? sourceKey ?? typeKey ?? null,
            Confidence: ResolveConfidence(resolvedConfig?.Confidence, context.Configuration),
            Options: {
                ...(contentTypeConfig.SegmentationOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.TypeConfiguration.SegmentationOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.Configuration.SegmentationOptions as Record<string, unknown> | undefined),
                ...(resolvedConfig?.Settings.SegmentationOptions as Record<string, unknown> | undefined),
                ...((context.Configuration.SegmentationOptions as Record<string, unknown>) ?? {}),
            },
            SectionSummariesEnabled: ResolveSectionSummaryConfig(
                resolvedConfig?.TypeConfiguration,
                contentTypeConfig,
                resolvedConfig?.Settings,
                resolvedConfig?.Configuration,
                context.Configuration,
            ).Enabled,
        };
    }

    /** Unregistered cleaner keys already warned about, so a misconfigured source warns once, not once per item. */
    private readonly warnedCleanerKeys = new Set<string>();

    /**
     * The first candidate naming a registered cleaner, or `null` for the built-in choice. A key nothing registered
     * (a typo, a plugin that did not load) is skipped with a warning, so the steps below it still apply, as
     * Extract skips an extractor that is not registered.
     */
    private firstRegisteredCleaner(candidates: readonly CleanerCandidate[], context: StageContext): string | null {
        for (const candidate of candidates) {
            if (BaseContentCleaner.Resolve(candidate.Key)) {
                return candidate.Key;
            }
            if (!this.warnedCleanerKeys.has(candidate.Key)) {
                this.warnedCleanerKeys.add(candidate.Key);
                context.Log.Warning(`cleaner '${candidate.Key}' (from ${candidate.From}) is not registered; skipping it for the next choice`);
            }
        }
        return null;
    }
}

/** A trimmed non-empty string, or `null`. */
function nonEmpty(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Returns `value` if it is a valid HTTP(S) URL, else `undefined` (non-URL ephemeral IDs are ignored). */
function parseHttpUrl(value: string | undefined): string | undefined {
    const trimmed = nonEmpty(value);
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The record's file type as `Cleaners` maps are keyed: the pipeline's key for a Content File Type
 * ({@link FileTypeKey}: its extension without the dot, else its name, lowercased), which is what Extract records.
 * An item loaded from the database carries its Content File Type's NAME instead. That equals the extension for
 * the built-in types (`HTML`), but need not for a custom one (`Word Document` for `.docx`), so the value is looked
 * up among the Content File Types, by name and then by extension, and turned into the same key.
 */
function recordFileType(record: WorkingRecord, fileTypes: readonly MJContentFileTypeEntity[] = []): string | null {
    const value = nonEmpty(record.Get('FileType'));
    if (!value) {
        return null;
    }
    const byName = value.toLowerCase();
    const normalized = normalizeFileType(value);
    const row =
        fileTypes.find((t) => nonEmpty(t.Name)?.toLowerCase() === byName) ??
        fileTypes.find((t) => t.FileExtension != null && normalizeFileType(t.FileExtension) === normalized);
    return (row ? FileTypeKey(row) : null) ?? normalized;
}

/** The source-level settings a cleaner is chosen from, when the item has a source. */
interface SourceCleanerSettings {
    source: MJContentSourceEntity | undefined;
    contentType: MJContentTypeEntity | undefined;
    contentTypeConfig: Record<string, unknown>;
    resolvedConfig: ResolvedSourceConfiguration | null;
}

/** A cleaner key one step of the order names, and where it came from (for the warning when it is not registered). */
interface CleanerCandidate {
    Key: string;
    From: string;
}

/**
 * The cleaners configured for one item, best first. Segment runs the first one that is registered, and with
 * none, its built-in choice (`Html` for markup, `PlainText` otherwise).
 *
 * The cleaner follows the item's detected file type. A `Cleaners` map in the configuration JSON
 * (`{ "html": "Html", "md": "PlainText" }`, keyed by file type) names the cleaner for a file type:
 *
 *   1. the run: its entry for the file type, then its `CleanerKey` (a run is an operator's instruction,
 *      so its plain key still overrides everything below);
 *   2. the Content Source's entry for the file type (its `Configuration`, then its source-specific settings):
 *      this source cleans this kind of file its own way;
 *   3. the Content Type's entry for the file type, then the Content Source Type's: the standard cleaner
 *      for that kind of file;
 *   4. the source's `CleanerKey` (column, `Configuration`, settings): its default, for a file type nothing
 *      maps or an item whose type was not detected;
 *   5. the content type's `CleanerKey` (column, then its `Configuration`), then the source type's.
 *
 * At every level the content type comes before the source type, for the map and the plain key alike.
 * (Unlike Extract, where a source's `ExtractorKey` beats a content type's per-file-type entry: a source's
 * plain cleaner key is a default, not an override. Still no per-item override: the choice follows what
 * the item IS, not which item it is.)
 */
function cleanerCandidates(
    fileType: string | null,
    run: Readonly<Record<string, unknown>>,
    settings?: SourceCleanerSettings,
): CleanerCandidate[] {
    const candidates: CleanerCandidate[] = [];
    const add = (value: unknown, from: string): void => {
        const key = nonEmpty(value);
        if (key) {
            candidates.push({ Key: key, From: from });
        }
    };
    add(cleanerForFileType(fileType, run.Cleaners), "the run's Cleaners");
    add(run.CleanerKey, "the run's CleanerKey");
    if (!settings) {
        return candidates;
    }
    const { source, contentType, contentTypeConfig, resolvedConfig } = settings;
    add(cleanerForFileType(fileType, resolvedConfig?.Configuration.Cleaners), "the content source's Cleaners");
    add(cleanerForFileType(fileType, resolvedConfig?.Settings.Cleaners), "the content source's settings Cleaners");
    add(cleanerForFileType(fileType, contentTypeConfig.Cleaners), "the content type's Cleaners");
    add(cleanerForFileType(fileType, resolvedConfig?.TypeConfiguration.Cleaners), "the content source type's Cleaners");
    add(source?.CleanerKey, "the content source's CleanerKey");
    add(resolvedConfig?.Configuration.CleanerKey, "the content source's Configuration CleanerKey");
    add(resolvedConfig?.Settings.CleanerKey, "the content source's settings CleanerKey");
    add(contentType?.CleanerKey, "the content type's CleanerKey");
    add(contentTypeConfig.CleanerKey, "the content type's Configuration CleanerKey");
    add(resolvedConfig?.TypeConfiguration.CleanerKey, "the content source type's CleanerKey");
    return candidates;
}

/**
 * The cleaner one `Cleaners` map names for this file type, or `null`. Keys match case-insensitively and with or
 * without a leading dot; a blank or non-string value names nothing. File types that are separate Content File
 * Types (`html`, `htm`, `xhtml`) are separate keys.
 */
function cleanerForFileType(fileType: string | null, map: unknown): string | null {
    if (!fileType || !IsPlainObject(map)) {
        return null;
    }
    let found: string | null = null;
    for (const [key, value] of Object.entries(map)) {
        const cleanerKey = nonEmpty(value);
        if (cleanerKey && normalizeFileType(key) === fileType) {
            found = cleanerKey;
        }
    }
    return found;
}

/** A file type as `Cleaners` maps are keyed: trimmed, lowercased, without a leading dot. */
function normalizeFileType(value: string): string {
    return value.trim().replace(/^\./, '').toLowerCase();
}

/** Content Type configuration JSON, or `{}` when unset or malformed. */
function readTypeConfiguration(contentType: { ConfigurationObject?: unknown } | undefined): Record<string, unknown> {
    if (!contentType) {
        return {};
    }
    try {
        const obj = contentType.ConfigurationObject;
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** MIME types whose `# Heading` lines represent real document structure rather than code/config comments. */
const MARKDOWN_HEADING_MIME_TYPES = new Set([
    'text/markdown',
    'text/x-markdown',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
]);

/** Extractors that emit synthetic Markdown headings from document bookmarks, styles, or JATS/BITS XML structure. */
const STRUCTURED_MARKDOWN_EXTRACTOR_KEYS = new Set(['pdf', 'word', 'docx', 'markdown', 'xml']);

/** File extensions/types whose `# Heading` lines represent real document structure. */
const MARKDOWN_HEADING_FILE_EXTENSIONS = new Set(['md', 'markdown', 'mdx', 'pdf', 'docx', 'doc', 'xml']);

/** File extensions/types where `#` lines are code/config comments or plain text, not Markdown headings. */
const NON_MARKDOWN_HEADING_EXTENSIONS = new Set([
    'py', 'sh', 'bash', 'zsh', 'fish', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
    'txt', 'text', 'log', 'csv', 'tsv', 'json', 'jsonc', 'sql', 'rb', 'pl', 'r',
    'ps1', 'tf', 'hcl', 'properties', 'makefile', 'dockerfile', 'js', 'mjs', 'cjs', 'ts',
    'mts', 'cts', 'jsx', 'tsx', 'java', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'php',
    'plain text', 'text/plain', 'python', 'shell',
]);

/** Extract the lowercased file extension from the path component of a URL or file path, if any. */
function extractUrlExtension(url: string | undefined): string | undefined {
    if (!url) return undefined;
    const withoutQuery = url.split(/[?#]/, 1)[0];
    const lastSlash = withoutQuery.lastIndexOf('/');
    const filename = lastSlash >= 0 ? withoutQuery.slice(lastSlash + 1) : withoutQuery;
    const dot = filename.lastIndexOf('.');
    if (dot <= 0 || dot === filename.length - 1) {
        return undefined;
    }
    return filename.slice(dot + 1).trim().toLowerCase();
}

/**
 * Only trust `# Heading` auto-detection for Markdown documents, structured PDF/Word extractions,
 * or untyped text without a more specific MIME type or code/config/plain-text extension — never
 * for `.py`, `.sh`, `.yaml`, `.txt`, or other explicit non-Markdown files where `#` lines are comments.
 */
function allowsMarkdownHeadingAutoDetection(
    mimeType: string | undefined,
    extractorKey: string | undefined,
    fileHint?: string,
): boolean {
    const normalizedExtractor = extractorKey?.trim().toLowerCase() ?? '';
    if (normalizedExtractor && STRUCTURED_MARKDOWN_EXTRACTOR_KEYS.has(normalizedExtractor)) {
        return true;
    }
    const normalizedMime = mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (normalizedMime) {
        return MARKDOWN_HEADING_MIME_TYPES.has(normalizedMime);
    }
    const normalizedHint = fileHint?.trim().toLowerCase() ?? '';
    if (normalizedHint) {
        if (MARKDOWN_HEADING_FILE_EXTENSIONS.has(normalizedHint)) {
            return true;
        }
        if (NON_MARKDOWN_HEADING_EXTENSIONS.has(normalizedHint)) {
            return false;
        }
    }
    return true;
}

function positiveIntConfig(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
}
