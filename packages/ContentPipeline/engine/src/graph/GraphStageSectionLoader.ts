/**
 * @fileoverview Section, chunk, tag, and content-hash helpers extracted from {@link GraphStage}
 * to keep `GraphStage.ts` focused on orchestration and under the repository line-limit target.
 *
 * Includes:
 *   - Metadata-first media hydration via {@link ContentMediaLoader} with driver-capability limits
 *     and structured over-limit skip descriptors (Finding 139)
 *   - Collapsing timed audio/video chunks sharing the same media file into a single extraction
 *     section carrying `MediaChunkRanges` so each media file triggers 1 model call (Finding 138)
 *   - Loaded-content SHA-256 + ETag media hashing (never URL-string hashing; Finding 146)
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LogError, LogStatus, RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
    DEFAULT_MAX_PDF_SOURCE_BYTES,
    DEFAULT_MAX_PDF_WINDOW_BYTES,
    OpenPdfDocument,
    ParsePdfPageRange,
    PdfPageWindowError,
    type ParsedPdfDocument,
} from '@memberjunction/document-parsing';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ApplicationSettingEngine,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentItemTagEntity,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import {
    BuildHeadingPaths,
    ClassifiedTag,
    ContentChunkSeedInput,
    GraphAuthorityTier,
    GraphExtractionMediaBlock,
    GraphExtractionModality,
    GraphExtractionSectionInput,
    MediaChunkRange,
    OutlineChunkRow,
    ResolvedGraphOverlayConfig,
    StageContext,
    WellKnownField,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import {
    BuildMediaBlockFromBytes,
    BuildOversizedMediaContentTag,
    CANON_MEDIA_SETTING_KEYS,
    ContentMediaLoadError,
    ContentMediaLoader,
    type DownloadedTempMediaFile,
    HasLoggedMediaLimitFallback,
    IsNonTextModality,
    MarkMediaLimitFallbackLogged,
    type LoadMediaOptions,
    type MediaLoaderLimits,
    NormalizeGraphModality,
    ResolveMediaLoaderLimitsDetailed,
} from '../ContentMediaLoader.js';
import { WhereEqual } from '../Filters.js';
import { SelectPrimaryPromptModelCandidate } from '../ManagedPromptConceptSynthesizer.js';
import { HasPdfMagicHeader, MULTIMODAL_PDF_SEGMENTER_KEY } from '../MediaClipHelper.js';
import { ResolvePipelineRunScope } from '../PipelineProcessor.js';
import { TAG_STAGE } from '../stages/TagStage.js';

/** Internal per-chunk provenance used to slice only genuine `MultimodalPdf` chunks from raw `SegmentTitle`. */
interface PdfChunkSliceHint {
    readonly SegmenterKey: string | null;
    readonly RawSegmentTitle: string | null;
}

/** Authority tier resolved for a content source (`null` when unranked). */
export interface SourceAuthorityTierRef {
    readonly Name: GraphAuthorityTier | null;
    readonly ID: string | null;
}

/** Narrow store surface needed when loading fallback chunks or tags outside `WorkingRecord`. */
export interface GraphSectionLoaderStore {
    LoadItemChunks?(
        contentItemID: string,
        contentSourceID: string,
        contentItemTitle: string | null,
        tags: readonly string[],
        authorityTier: GraphAuthorityTier | null,
        contextUser: StageContext['ContextUser'],
        provider: StageContext['Provider'],
    ): Promise<ContentChunkSeedInput[]>;
    LoadItemTags?(
        contentItemID: string,
        contextUser: StageContext['ContextUser'],
        provider: StageContext['Provider'],
    ): Promise<string[]>;
}

function readStringField(record: WorkingRecord, field: WellKnownField): string | null {
    const value = record.GetField(field)?.Value;
    return typeof value === 'string' ? value : null;
}

function readOptionalNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Synthesizes a `MultimodalPdf` slice hint for custom `GraphSectionLoaderStore.LoadItemChunks`
 * results (which do not carry `SegmenterKey`) only when a textless `multimodal` chunk has an exact
 * `Page N` / `Pages N–M` `HeadingPath` whose start page matches `PageNumber`.
 */
function inferStorePdfSliceHint(chunk: ContentChunkSeedInput): PdfChunkSliceHint {
    const rawHeading = chunk.HeadingPath?.trim() ?? null;
    if (
        chunk.Modality === 'multimodal' &&
        chunk.Text.trim().length === 0 &&
        chunk.StartMs == null &&
        chunk.EndMs == null &&
        typeof chunk.PageNumber === 'number' &&
        rawHeading != null &&
        /^Pages?\s+\d{1,6}(?:\s*[\u2013-]\s*\d{1,6})?$/i.test(rawHeading)
    ) {
        const parsed = ParsePdfPageRange(rawHeading);
        if (parsed && parsed.StartPage === chunk.PageNumber) {
            return { SegmenterKey: MULTIMODAL_PDF_SEGMENTER_KEY, RawSegmentTitle: rawHeading };
        }
    }
    return { SegmenterKey: null, RawSegmentTitle: rawHeading };
}

/** Loads section/chunk inputs for a `WorkingRecord`, falling back through store, `RunView`, and raw `Text`, and resolves non-text media payloads via {@link ContentMediaLoader}. */
export async function LoadChunksForGraphRecord(
    record: WorkingRecord,
    contentSourceID: string,
    tags: readonly string[],
    tier: SourceAuthorityTierRef,
    store: GraphSectionLoaderStore | null,
    context: StageContext,
): Promise<ContentChunkSeedInput[]> {
    const tierFields = { AuthorityTier: tier.Name ?? undefined, AuthorityTierID: tier.ID };
    const itemID = record.Identity.RecordID ?? record.Identity.EphemeralID;
    const itemTitle = readStringField(record, 'Title');
    const itemDecorator = readStringField(record, 'Decorator') ?? itemTitle;
    const itemModality = NormalizeGraphModality(readStringField(record, 'Modality'));

    const childChunks = record.Children.filter((child) => child.Identity.Entity === 'Content Item Chunk');
    if (childChunks.length > 0) {
        const mapped = childChunks
            .map((child, idx) => {
                const text = readStringField(child, 'Text') ?? '';
                const decorator = readStringField(child, 'Decorator') ?? itemDecorator;
                const cols = child.GetExtension<StageContext['Configuration']>('Pipeline', 'columns');
                const seq = typeof cols?.Sequence === 'number' ? cols.Sequence : idx;
                const segTitleFromCols =
                    typeof cols?.SegmentTitle === 'string' && cols.SegmentTitle.trim().length > 0
                        ? cols.SegmentTitle.trim()
                        : null;
                const segTitleFromExt = child.GetExtension<string>('Pipeline', 'segmentTitle');
                const segmentTitle =
                    segTitleFromCols ??
                    (typeof segTitleFromExt === 'string' && segTitleFromExt.trim().length > 0 ? segTitleFromExt.trim() : null);
                const vectorIDFromExt = child.GetExtension<string>('Pipeline', 'vectorRecordID');
                const vectorIDFromCols = typeof cols?.VectorRecordID === 'string' ? cols.VectorRecordID : null;
                const vectorRecordID =
                    (typeof vectorIDFromExt === 'string' && vectorIDFromExt.trim().length > 0 ? vectorIDFromExt.trim() : null) ??
                    (vectorIDFromCols && vectorIDFromCols.trim().length > 0 ? vectorIDFromCols.trim() : null);
                const modality = NormalizeGraphModality(readStringField(child, 'Modality')) ?? itemModality;
                const startMs = readOptionalNumber(child.GetExtension<number>('Pipeline', 'startMs')) ?? readOptionalNumber(cols?.StartMs);
                const endMs = readOptionalNumber(child.GetExtension<number>('Pipeline', 'endMs')) ?? readOptionalNumber(cols?.EndMs);
                const segmenterFromCols =
                    typeof cols?.SegmenterKey === 'string' && cols.SegmenterKey.trim().length > 0
                        ? cols.SegmenterKey.trim()
                        : null;
                const segmenterFromExt = child.GetExtension<string>('Pipeline', 'segmenterKey');
                const segmenterKey =
                    segmenterFromCols ??
                    (typeof segmenterFromExt === 'string' && segmenterFromExt.trim().length > 0 ? segmenterFromExt.trim() : null);
                const pageNumber = readOptionalNumber(child.GetExtension<number>('Pipeline', 'pageNumber')) ?? readOptionalNumber(cols?.PageNumber);
                return {
                    Child: child,
                    Hint: { SegmenterKey: segmenterKey, RawSegmentTitle: segmentTitle } satisfies PdfChunkSliceHint,
                    Chunk: {
                        ChunkID: child.Identity.RecordID ?? child.Identity.EphemeralID,
                        ContentItemID: itemID,
                        ContentSourceID: contentSourceID,
                        ContentItemTitle: itemTitle,
                        Text: text,
                        HeadingPath: segmentTitle ?? decorator,
                        Sequence: seq,
                        Tags: tags,
                        VectorRecordID: vectorRecordID,
                        ...(modality ? { Modality: modality } : {}),
                        ...(startMs != null ? { StartMs: startMs } : {}),
                        ...(endMs != null ? { EndMs: endMs } : {}),
                        ...(pageNumber != null ? { PageNumber: pageNumber } : {}),
                        ...tierFields,
                    } satisfies ContentChunkSeedInput,
                };
            })
            .filter(({ Chunk: c }) => c.Text.trim().length > 0 || IsNonTextModality(c.Modality));

        const pathed = ApplyFullHeadingPaths(mapped.map((m) => m.Chunk), inMemoryOutlineRows(childChunks));
        return hydrateChunksWithMedia(
            record,
            pathed,
            context,
            mapped.map((m) => m.Child),
            mapped.map((m) => m.Hint),
        );
    }

    if (store?.LoadItemChunks && record.Identity.RecordID) {
        const fromStore = await store.LoadItemChunks(
            record.Identity.RecordID,
            contentSourceID,
            itemTitle,
            tags,
            tier.Name,
            context.ContextUser,
            context.Provider,
        );
        const storeHints: PdfChunkSliceHint[] = fromStore.map((chunk) => inferStorePdfSliceHint(chunk));
        return hydrateChunksWithMedia(record, fromStore, context, undefined, storeHints);
    }

    if (record.Identity.RecordID) {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<MJContentItemChunkEntity>(
            {
                EntityName: 'MJ: Content Item Chunks',
                ExtraFilter: WhereEqual({ ContentItemID: record.Identity.RecordID }),
                OrderBy: 'Sequence ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            context.ContextUser,
        );
        if (!res.Success) {
            const message = `GraphStage could not read MJ: Content Item Chunks for Content Item '${record.Identity.RecordID}': ${res.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        if (Array.isArray(res.Results) && res.Results.length > 0) {
            const paired = res.Results.map((row, idx) => {
                const modality = NormalizeGraphModality(row.Modality) ?? itemModality;
                const rawSegmentTitle = row.SegmentTitle && row.SegmentTitle.trim().length > 0 ? row.SegmentTitle.trim() : null;
                const segmenterKey = row.SegmenterKey && row.SegmenterKey.trim().length > 0 ? row.SegmenterKey.trim() : null;
                return {
                    Hint: { SegmenterKey: segmenterKey, RawSegmentTitle: rawSegmentTitle } satisfies PdfChunkSliceHint,
                    Chunk: {
                        ChunkID: row.ID,
                        ContentItemID: row.ContentItemID,
                        ContentSourceID: contentSourceID,
                        ContentItemTitle: itemTitle,
                        Text: row.Text ?? '',
                        HeadingPath: rawSegmentTitle ?? itemDecorator,
                        Sequence: typeof row.Sequence === 'number' ? row.Sequence : idx,
                        Tags: tags,
                        VectorRecordID: row.VectorRecordID ?? null,
                        ...(modality ? { Modality: modality } : {}),
                        ...(row.StartMs != null ? { StartMs: row.StartMs } : {}),
                        ...(row.EndMs != null ? { EndMs: row.EndMs } : {}),
                        ...(row.PageNumber != null ? { PageNumber: row.PageNumber } : {}),
                        ...tierFields,
                    } satisfies ContentChunkSeedInput,
                };
            }).filter(({ Chunk: c }) => c.Text.trim().length > 0 || IsNonTextModality(c.Modality));

            return hydrateChunksWithMedia(
                record,
                ApplyFullHeadingPaths(paired.map((p) => p.Chunk), res.Results.map(storedOutlineRow)),
                context,
                undefined,
                paired.map((p) => p.Hint),
            );
        }
    }

    // A saved item with no chunk rows has no sections: inventing a chunk ID would leave every
    // `SourcedFrom` edge pointing at a row that does not exist (finding 94). Only a dry run
    // (`IsTest`), which writes nothing, may treat the record's raw text or media as one section.
    const rawText = readStringField(record, 'Text');
    const hasRecordMedia =
        IsNonTextModality(itemModality) &&
        (Boolean(record.GetExtension<string>('Pipeline', 'fileID')) ||
            (record.GetExtension<readonly unknown[]>('Pipeline', 'mediaBlocks')?.length ?? 0) > 0 ||
            (record.GetExtension<readonly unknown[]>('Pipeline', 'embedContent')?.length ?? 0) > 0);
    if (context.IsTest && ((rawText && rawText.trim().length > 0) || hasRecordMedia)) {
        const testChunks: ContentChunkSeedInput[] = [
            {
                ChunkID: `${itemID}#chunk-0`,
                ContentItemID: itemID,
                ContentSourceID: contentSourceID,
                ContentItemTitle: itemTitle,
                Text: rawText ?? '',
                HeadingPath: itemDecorator,
                Sequence: 0,
                Tags: tags,
                ...(itemModality ? { Modality: itemModality } : {}),
                ...tierFields,
            },
        ];
        return hydrateChunksWithMedia(record, testChunks, context);
    }

    return [];
}

/**
 * Give each chunk its full heading path ("Policies > Retention > Appeals") when the item's chunks
 * carry a heading tree. A chunk under no heading keeps what it had (its decorator). The extraction prompt
 * reads `HeadingPath`, so a section is described by where it sits, not just by its nearest heading.
 */
export function ApplyFullHeadingPaths(chunks: ContentChunkSeedInput[], rows: readonly OutlineChunkRow[]): ContentChunkSeedInput[] {
    if (!rows.some((r) => r.ParentChunkID)) {
        return chunks; // a flat heading list: the nearest heading already is the full path
    }
    const paths = BuildHeadingPaths(rows);
    return chunks.map((chunk) => {
        const path = paths.Get(chunk.ChunkID);
        return path ? { ...chunk, HeadingPath: path } : chunk;
    });
}

/** A saved chunk row as an outline row. */
function storedOutlineRow(row: MJContentItemChunkEntity, index: number): OutlineChunkRow {
    return {
        ID: row.ID,
        Sequence: typeof row.Sequence === 'number' ? row.Sequence : index,
        SegmentTitle: row.SegmentTitle ?? null,
        ParentChunkID: row.ParentChunkID ?? null,
        PageNumber: row.PageNumber ?? null,
        Description: null,
    };
}

/**
 * Chunks Segment made in this run, as outline rows. They have no saved IDs yet and name their parent by
 * sequence (`Pipeline.parentSequence`), so the parent's ID is looked up from its sequence.
 */
function inMemoryOutlineRows(children: readonly WorkingRecord[]): OutlineChunkRow[] {
    const idOf = (child: WorkingRecord) => child.Identity.RecordID ?? child.Identity.EphemeralID;
    const sequenceOf = (child: WorkingRecord, index: number): number => {
        const cols = child.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        return readOptionalNumber(cols?.Sequence) ?? readOptionalNumber(child.GetExtension<number>('Pipeline', 'sequence')) ?? index;
    };
    const idBySequence = new Map<number, string>(children.map((child, i) => [sequenceOf(child, i), idOf(child)]));
    return children.map((child, i) => {
        const cols = child.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const title = typeof cols?.SegmentTitle === 'string' ? cols.SegmentTitle : child.GetExtension<string>('Pipeline', 'segmentTitle') ?? null;
        const parentSequence = readOptionalNumber(child.GetExtension<number>('Pipeline', 'parentSequence'));
        const storedParent = child.GetExtension<string>('Pipeline', 'parentChunkID') ?? null;
        return {
            ID: idOf(child),
            Sequence: sequenceOf(child, i),
            SegmentTitle: title,
            ParentChunkID: storedParent ?? (parentSequence != null ? idBySequence.get(parentSequence) ?? null : null),
            PageNumber: readOptionalNumber(child.GetExtension<number>('Pipeline', 'pageNumber')) ?? readOptionalNumber(cols?.PageNumber),
            Description: null,
        };
    });
}

/**
 * Reads optional positive numeric `canon.media.*` Application Settings when available (Finding 139).
 */
async function readConfiguredMediaLimitSettings(context: StageContext): Promise<MediaLoaderLimits> {
    const appSettings = ApplicationSettingEngine.Instance;
    if (!appSettings.Loaded && context.Provider && 'RunView' in context.Provider) {
        try {
            await appSettings.Config(false, context.ContextUser, context.Provider);
        } catch (err) {
            LogError(
                `[GraphStageSectionLoader] Failed to load ApplicationSettingEngine for canon.media.* settings: ${err instanceof Error ? err.message : String(err)}`,
                null,
                err,
            );
            return {};
        }
    }
    if (!appSettings.Loaded) {
        return {};
    }
    const readPositiveIntSetting = (key: string): number | undefined => {
        const raw = appSettings.GetSetting(key);
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            return undefined;
        }
        const parsed = Number(raw.trim());
        return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
    };
    const maxBytes = readPositiveIntSetting(CANON_MEDIA_SETTING_KEYS.MaxBytesPerBlock);
    const maxBlocks = readPositiveIntSetting(CANON_MEDIA_SETTING_KEYS.MaxBlocksPerSection);
    const maxTotal = readPositiveIntSetting(CANON_MEDIA_SETTING_KEYS.MaxTotalBytesPerCall);
    return {
        ...(maxBytes !== undefined ? { MaxBytesPerBlock: maxBytes } : {}),
        ...(maxBlocks !== undefined ? { MaxBlocksPerSection: maxBlocks } : {}),
        ...(maxTotal !== undefined ? { MaxTotalBytesPerCall: maxTotal } : {}),
    };
}

/**
 * Resolves effective media limits with precedence:
 *   `context.Configuration['MediaLimits']` -> `Math.min(primary driver cap, canon.media.* setting)` -> code defaults (Finding 139).
 * When BOTH driver capabilities and `canon.media.*` settings are absent, logs a SINGLE deduplicated
 * `LogStatus` + `context.Log.Warning` once per run (never once per process or per section).
 */
interface ResolvedContextMediaLimits {
    readonly Limits: MediaLoaderLimits;
    readonly DriverClass: string | null;
    readonly ModelName: string | null;
}

async function resolveMediaLimitsForContext(context: StageContext): Promise<ResolvedContextMediaLimits> {
    const rawLimits = context.Configuration['MediaLimits'];
    const explicitLimits: MediaLoaderLimits =
        rawLimits && typeof rawLimits === 'object' ? (rawLimits as MediaLoaderLimits) : {};
    const appSettingLimits = await readConfiguredMediaLimitSettings(context);
    let driverCaps: { MaxFileSize: number; MaxFilesPerRequest: number } | null = null;
    let fallbackReason: string | null = null;
    let resolvedPrimaryLabel: string | null = null;
    let resolvedDriverClass: string | null = null;
    let resolvedModelName: string | null = null;
    const engine = AIEngine.Instance;
    if (!engine.Loaded) {
        fallbackReason = 'AIEngine is not loaded';
    } else {
        const overlayRaw = context.Configuration['GraphOverlay'];
        const overlay = overlayRaw && typeof overlayRaw === 'object' ? (overlayRaw as Record<string, unknown>) : null;
        const promptName =
            typeof overlay?.['ExtractionPromptName'] === 'string' && overlay['ExtractionPromptName'].trim().length > 0
                ? overlay['ExtractionPromptName'].trim().toLowerCase()
                : 'graph concept extraction';
        const configID =
            typeof overlay?.['AIConfigurationID'] === 'string' && overlay['AIConfigurationID'].trim().length > 0
                ? overlay['AIConfigurationID'].trim()
                : null;
        const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === promptName);
        if (!prompt) {
            fallbackReason = `extraction prompt '${promptName}' not found in AIEngine`;
        } else {
            const primary = SelectPrimaryPromptModelCandidate(engine, prompt, configID);
            if (!primary || !primary.DriverClass) {
                fallbackReason = `no primary model driver resolved for prompt '${prompt.Name}'`;
            } else {
                resolvedDriverClass = primary.DriverClass;
                resolvedModelName = primary.ModelName;
                resolvedPrimaryLabel = `${primary.ModelName} (${primary.DriverClass})`;
                const snap = AIPromptRunner.InspectDriverFileCapabilities(primary.DriverClass);
                if (snap.SupportsFiles && snap.MaxFileSize > 0) {
                    driverCaps = { MaxFileSize: snap.MaxFileSize, MaxFilesPerRequest: snap.MaxFilesPerRequest };
                } else {
                    fallbackReason = `primary model '${resolvedPrimaryLabel}' declares no file capability metadata`;
                }
            }
        }
    }
    const detailed = ResolveMediaLoaderLimitsDetailed(driverCaps, explicitLimits, appSettingLimits);
    const runScopeKey: object = ResolvePipelineRunScope(context.Signal, context.Configuration) ?? context;
    if (detailed.UsedFallbackDefaults && !HasLoggedMediaLimitFallback(runScopeKey)) {
        MarkMediaLimitFallbackLogged(runScopeKey);
        const driverSuffix = resolvedPrimaryLabel ? ` for primary model '${resolvedPrimaryLabel}'` : '';
        const reasonDetail =
            fallbackReason ?? `missing driver/setting field(s) [${detailed.FallbackFields.join(', ')}]${driverSuffix}`;
        const notice =
            `[GraphStageSectionLoader] Driver and canon.media.* limits unavailable (${reasonDetail}); ` +
            `applying fallback media limits (${detailed.Limits.MaxBytesPerBlock} bytes/block, ` +
            `${detailed.Limits.MaxBlocksPerSection} blocks/section, ${detailed.Limits.MaxTotalBytesPerCall} bytes/call).`;
        if (typeof context.Log?.Warning === 'function') {
            context.Log.Warning(notice);
        } else {
            LogStatus(notice);
        }
    }
    return {
        Limits: detailed.Limits,
        DriverClass: resolvedDriverClass,
        ModelName: resolvedModelName,
    };
}

/**
 * Resolves and validates `MediaBlocks` for any non-text chunk (or chunk carrying media blocks)
 * using a single shared {@link ContentMediaLoader} per item run so persisted `MJ: Files` bytes
 * are read at most once per item. Captures over-limit errors as structured skip descriptors
 * (`MediaSkippedOverLimit`, `SkipReason`, `MediaSizeBytes`, `MediaContentTag`) and collapses
 * timed chunks sharing the same media file into a single extraction section (Findings 138, 139, 152).
 */
async function hydrateChunksWithMedia(
    record: WorkingRecord,
    chunks: readonly ContentChunkSeedInput[],
    context: StageContext,
    childRecords?: readonly WorkingRecord[],
    pdfSliceHints?: readonly PdfChunkSliceHint[],
): Promise<ContentChunkSeedInput[]> {
    const needsMedia = chunks.some((c) => IsNonTextModality(c.Modality) || (c.MediaBlocks?.length ?? 0) > 0);
    if (!needsMedia) {
        return [...chunks];
    }

    const resolvedLimits = await resolveMediaLimitsForContext(context);
    const limits = resolvedLimits.Limits;
    const allowedHostsRaw = context.Configuration['AllowedRemoteMediaHosts'];
    const allowedRemoteMediaHosts = Array.isArray(allowedHostsRaw)
        ? allowedHostsRaw.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        : undefined;
    const loader = new ContentMediaLoader({
        ...resolvedLimits.Limits,
        DriverClass: resolvedLimits.DriverClass,
        ModelName: resolvedLimits.ModelName,
        RunScope: ResolvePipelineRunScope(context.Signal, context.Configuration) ?? context,
        ...(allowedRemoteMediaHosts ? { AllowedRemoteMediaHosts: allowedRemoteMediaHosts } : {}),
    });
    let fallbackFileID: string | null | undefined;
    const resolveFallbackFileID = async (): Promise<string | null> => {
        if (fallbackFileID !== undefined) {
            return fallbackFileID;
        }
        const fromExt = record.GetExtension<string>('Pipeline', 'fileID');
        if (typeof fromExt === 'string' && fromExt.trim().length > 0) {
            fallbackFileID = fromExt.trim();
            return fallbackFileID;
        }
        const cols = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        if (typeof cols?.FileID === 'string' && cols.FileID.trim().length > 0) {
            fallbackFileID = cols.FileID.trim();
            return fallbackFileID;
        }
        if (record.Identity.RecordID && context.Provider && 'RunView' in context.Provider) {
            const rv = RunView.FromMetadataProvider(context.Provider);
            const res = await rv.RunView<Pick<MJContentItemEntity, 'ID' | 'FileID'>>(
                {
                    EntityName: 'MJ: Content Items',
                    Fields: ['ID', 'FileID'],
                    ExtraFilter: WhereEqual({ ID: record.Identity.RecordID }),
                    ResultType: 'simple',
                    MaxRows: 1,
                },
                context.ContextUser,
            );
            if (res.Success && Array.isArray(res.Results) && res.Results.length > 0 && res.Results[0].FileID) {
                fallbackFileID = res.Results[0].FileID;
                return fallbackFileID;
            }
        }
        fallbackFileID = null;
        return fallbackFileID;
    };

    const hydrated: ContentChunkSeedInput[] = [];
    // Cache one downloaded/parsed PDF across sibling MultimodalPdf chunks of the same item so a
    // 20-window scanned PDF downloads and parses once instead of 20 times; release temp file immediately.
    let cachedPdfFileID: string | null = null;
    let cachedPdfFileName: string | undefined;
    let cachedPdfDoc: ParsedPdfDocument | null = null;
    let cachedPdfError: unknown = null;

    const loadSlicedPdfChunk = async (
        fileID: string,
        startPage: number,
        endPage: number,
        timing: Omit<LoadMediaOptions, 'FileID'>,
    ): Promise<GraphExtractionMediaBlock[] | null> => {
        if (!cachedPdfFileID || !UUIDsEqual(cachedPdfFileID, fileID)) {
            cachedPdfFileName = undefined;
            cachedPdfDoc = null;
            cachedPdfError = null;
            cachedPdfFileID = fileID;
            let downloaded: DownloadedTempMediaFile | null = null;
            try {
                downloaded = await loader.DownloadFileToTempFile(
                    fileID,
                    context.Provider,
                    context.ContextUser,
                    DEFAULT_MAX_PDF_SOURCE_BYTES,
                );
                const normalizedMime = downloaded.MimeType.split(';')[0].trim().toLowerCase();
                const isPdf =
                    normalizedMime === 'application/pdf' ||
                    (await HasPdfMagicHeader(downloaded.FilePath));
                if (!isPdf) {
                    throw new ContentMediaLoadError(
                        `MultimodalPdf file '${fileID}' ('${normalizedMime || 'unknown'}') does not contain valid PDF bytes`,
                        'UNSUPPORTED_MIME',
                    );
                }
                cachedPdfFileName = downloaded.FileName;
                cachedPdfDoc = await OpenPdfDocument(await readFile(downloaded.FilePath));
            } catch (err: unknown) {
                const enriched =
                    err instanceof ContentMediaLoadError && err.Code === 'OVERSIZED_MEDIA' && !err.MediaContentTag
                        ? new ContentMediaLoadError(err.message, 'OVERSIZED_MEDIA', {
                              MediaSizeBytes: err.MediaSizeBytes,
                              MaxAllowedBytes: err.MaxAllowedBytes,
                              MediaContentTag: BuildOversizedMediaContentTag({
                                  FileID: fileID,
                                  FileName: cachedPdfFileName ?? fileID,
                                  SizeBytes: err.MediaSizeBytes ?? DEFAULT_MAX_PDF_SOURCE_BYTES,
                              }),
                          })
                        : err;
                cachedPdfError = enriched;
                throw enriched;
            } finally {
                if (downloaded) {
                    await downloaded.Cleanup().catch(() => undefined);
                }
            }
        }
        if (cachedPdfError != null) {
            throw cachedPdfError;
        }
        if (!cachedPdfDoc) {
            return null;
        }
        const maxSliceBytes = Math.min(limits.MaxBytesPerBlock, limits.MaxTotalBytesPerCall, DEFAULT_MAX_PDF_WINDOW_BYTES);
        let slicedBytes: Uint8Array;
        try {
            slicedBytes = await cachedPdfDoc.SlicePages(startPage, endPage, { MaxBytes: maxSliceBytes });
        } catch (err: unknown) {
            if (err instanceof PdfPageWindowError && (err.Code === 'OVERSIZED_SLICE' || err.Code === 'OVERSIZED_PAGE')) {
                const sliceSize = err.ByteLength ?? cachedPdfDoc.ByteLength;
                const tag = BuildOversizedMediaContentTag({
                    FileID: fileID,
                    FileName: `${cachedPdfFileName ?? fileID}#pages-${startPage}-${endPage}`,
                    SizeBytes: sliceSize,
                });
                throw new ContentMediaLoadError(err.message, 'OVERSIZED_MEDIA', {
                    MediaSizeBytes: sliceSize,
                    MediaContentTag: tag,
                    MaxAllowedBytes: maxSliceBytes,
                });
            }
            throw err;
        }
        const block = BuildMediaBlockFromBytes(slicedBytes, 'application/pdf', {
            FileName: cachedPdfFileName,
            PageNumber: startPage,
            MaxBytes: maxSliceBytes,
            SourceMediaKey: `file:${fileID}:pages-${startPage}-${endPage}`,
        });
        return loader.ValidateSectionMediaBlocks([block], timing);
    };

    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const hasExplicitBlocks = (chunk.MediaBlocks?.length ?? 0) > 0;
        if (!IsNonTextModality(chunk.Modality) && !hasExplicitBlocks) {
            hydrated.push(chunk);
            continue;
        }
        const timing: Omit<LoadMediaOptions, 'FileID'> = {
            StartMs: chunk.StartMs ?? null,
            EndMs: chunk.EndMs ?? null,
            PageNumber: chunk.PageNumber ?? null,
            ...(limits.MaxBytesPerBlock != null ? { MaxBytes: limits.MaxBytesPerBlock } : {}),
            ...(limits.MaxBlocksPerSection != null ? { MaxBlocksPerSection: limits.MaxBlocksPerSection } : {}),
            ...(limits.MaxTotalBytesPerCall != null ? { MaxTotalBytesPerCall: limits.MaxTotalBytesPerCall } : {}),
        };
        try {
            let mediaBlocks: GraphExtractionMediaBlock[] = [];
            if (hasExplicitBlocks) {
                mediaBlocks = await loader.ValidateExplicitBlocks(chunk.MediaBlocks!, timing);
            } else {
                const hint = pdfSliceHints?.[i];
                const isMultimodalPdfChunk =
                    hint?.SegmenterKey === MULTIMODAL_PDF_SEGMENTER_KEY &&
                    chunk.Modality === 'multimodal' &&
                    chunk.Text.trim().length === 0 &&
                    chunk.StartMs == null &&
                    chunk.EndMs == null;
                const childRecord = childRecords?.[i];
                if (isMultimodalPdfChunk) {
                    const pdfPageRange = ParsePdfPageRange(hint.RawSegmentTitle);
                    if (!pdfPageRange || (chunk.PageNumber != null && pdfPageRange.StartPage !== chunk.PageNumber)) {
                        throw new ContentMediaLoadError(
                            `MultimodalPdf chunk '${chunk.ChunkID}' has invalid or mismatched page range '${hint.RawSegmentTitle ?? ''}' (PageNumber=${String(chunk.PageNumber ?? 'null')})`,
                            'UNSUPPORTED_MIME',
                        );
                    }
                    const childFileID = childRecord?.GetExtension<string>('Pipeline', 'fileID');
                    const pdfFileID =
                        (typeof childFileID === 'string' && childFileID.trim().length > 0 ? childFileID.trim() : null) ??
                        (await resolveFallbackFileID());
                    if (pdfFileID) {
                        const sliced = await loadSlicedPdfChunk(pdfFileID, pdfPageRange.StartPage, pdfPageRange.EndPage, timing);
                        if (sliced) {
                            mediaBlocks = sliced;
                        }
                    }
                }
                if (mediaBlocks.length === 0 && childRecord) {
                    mediaBlocks = await loader.LoadForWorkingRecord(childRecord, context, timing);
                }
                if (mediaBlocks.length === 0) {
                    const fileID = await resolveFallbackFileID();
                    mediaBlocks = await loader.LoadForWorkingRecord(record, context, {
                        ...timing,
                        ...(fileID ? { FileID: fileID } : {}),
                    });
                }
            }
            hydrated.push(
                mediaBlocks.length > 0
                    ? { ...chunk, MediaBlocks: mediaBlocks }
                    : chunk,
            );
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            if (err instanceof ContentMediaLoadError && err.Code === 'OVERSIZED_MEDIA') {
                hydrated.push({
                    ...chunk,
                    MediaBlocks: [],
                    MediaLoadError: reason,
                    MediaSkippedOverLimit: true,
                    SkipReason: reason,
                    MediaSizeBytes: err.MediaSizeBytes,
                    MediaContentTag: err.MediaContentTag,
                });
            } else {
                hydrated.push({
                    ...chunk,
                    MediaBlocks: [],
                    MediaLoadError: reason,
                });
            }
        }
    }
    return CollapseTimedMediaChunks(hydrated);
}

/**
 * Collapses timed chunks (`StartMs != null || EndMs != null`) that reference the same underlying
 * media file (matching `SourceMediaKey` / `ContentSHA256`, or matching `MediaContentTag` when
 * skipped over limit) into ONE extraction section carrying `MediaChunkRanges` (Finding 138).
 * Ensures audio/video recordings trigger 1 model call per media file instead of N duplicate calls.
 */
export function CollapseTimedMediaChunks(chunks: readonly ContentChunkSeedInput[]): ContentChunkSeedInput[] {
    if (chunks.length < 2) {
        return [...chunks];
    }
    const groupedIndicesByKey = new Map<string, number[]>();
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const key = timedMediaCollapseKey(chunk);
        if (!key) {
            continue;
        }
        const list = groupedIndicesByKey.get(key);
        if (list) {
            list.push(i);
        } else {
            groupedIndicesByKey.set(key, [i]);
        }
    }

    const absorbedIndices = new Set<number>();
    const collapsedAtFirstIndex = new Map<number, ContentChunkSeedInput>();

    for (const indices of groupedIndicesByKey.values()) {
        if (indices.length < 2) {
            continue;
        }
        const firstIdx = indices[0];
        const members = indices
            .map((idx) => ({ Chunk: chunks[idx], Index: idx }))
            .sort((a, b) => (a.Chunk.Sequence ?? a.Index) - (b.Chunk.Sequence ?? b.Index));
        const primary = members[0].Chunk;

        const ranges: MediaChunkRange[] = members.map(({ Chunk: c, Index: idx }) => ({
            ChunkID: c.ChunkID,
            Sequence: c.Sequence ?? idx,
            StartMs: c.StartMs ?? null,
            EndMs: c.EndMs ?? null,
            ...(c.HeadingPath != null ? { HeadingPath: c.HeadingPath } : {}),
            ...(c.Text.trim().length > 0 ? { Text: c.Text } : {}),
        }));

        const startValues = members
            .map((m) => m.Chunk.StartMs)
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const endValues = members
            .map((m) => m.Chunk.EndMs)
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const combinedStartMs = startValues.length > 0 ? Math.min(...startValues) : null;
        const combinedEndMs = endValues.length > 0 ? Math.max(...endValues) : null;

        const textSegments = members
            .filter((m) => m.Chunk.Text.trim().length > 0)
            .map((m) => `[${m.Chunk.StartMs ?? 0}ms-${m.Chunk.EndMs ?? 'end'}ms] ${m.Chunk.Text.trim()}`);
        const combinedText = textSegments.join('\n');

        const collapsedBlocks: GraphExtractionMediaBlock[] | undefined = primary.MediaBlocks
            ? primary.MediaBlocks.map((b) => ({
                  ...b,
                  ...(combinedStartMs != null ? { StartMs: combinedStartMs } : {}),
                  ...(combinedEndMs != null ? { EndMs: combinedEndMs } : {}),
              }))
            : undefined;

        collapsedAtFirstIndex.set(firstIdx, {
            ...primary,
            Text: combinedText,
            ...(combinedStartMs != null ? { StartMs: combinedStartMs } : {}),
            ...(combinedEndMs != null ? { EndMs: combinedEndMs } : {}),
            ...(collapsedBlocks ? { MediaBlocks: collapsedBlocks } : {}),
            MediaChunkRanges: ranges,
        });
        for (let k = 1; k < indices.length; k++) {
            absorbedIndices.add(indices[k]);
        }
    }

    const result: ContentChunkSeedInput[] = [];
    for (let i = 0; i < chunks.length; i++) {
        if (absorbedIndices.has(i)) {
            continue;
        }
        result.push(collapsedAtFirstIndex.get(i) ?? chunks[i]);
    }
    return result;
}

function timedMediaCollapseKey(chunk: ContentChunkSeedInput): string | null {
    const isTimed = chunk.StartMs != null || chunk.EndMs != null;
    if (!isTimed || (chunk.MediaChunkRanges && chunk.MediaChunkRanges.length > 0)) {
        return null;
    }
    if (chunk.MediaSkippedOverLimit && chunk.MediaContentTag) {
        return `skipped:${chunk.MediaContentTag.trim().toLowerCase()}`;
    }
    const blocks = chunk.MediaBlocks;
    if (!blocks || blocks.length === 0) {
        return null;
    }
    const parts = blocks
        .map((b) => {
            if (b.SourceMediaKey && b.SourceMediaKey.trim().length > 0) {
                return b.SourceMediaKey.trim().toLowerCase();
            }
            if (b.ContentSHA256 && b.ContentSHA256.trim().length > 0) {
                return `sha256:${b.ContentSHA256.trim().toLowerCase()}`;
            }
            return '';
        })
        .filter((p) => p.length > 0);
    return parts.length > 0 ? `media:${parts.join('|')}` : null;
}

/** Loads tag names attached to a `WorkingRecord` via extension, custom store, or `MJ: Content Item Tags`. */
export async function LoadTagsForGraphRecord(
    record: WorkingRecord,
    store: GraphSectionLoaderStore | null,
    context: StageContext,
): Promise<string[]> {
    const extensionTags = record.GetExtension<ClassifiedTag[]>(TAG_STAGE, 'tags');
    if (Array.isArray(extensionTags) && extensionTags.length > 0) {
        return extensionTags.map((t) => t.Name);
    }

    if (store?.LoadItemTags && record.Identity.RecordID) {
        return store.LoadItemTags(record.Identity.RecordID, context.ContextUser, context.Provider);
    }

    if (record.Identity.RecordID) {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<MJContentItemTagEntity>(
            {
                EntityName: 'MJ: Content Item Tags',
                ExtraFilter: WhereEqual({ ItemID: record.Identity.RecordID }),
                ResultType: 'simple',
            },
            context.ContextUser,
        );
        if (!res.Success) {
            const message = `GraphStage could not read MJ: Content Item Tags for Content Item '${record.Identity.RecordID}': ${res.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        return (res.Results ?? []).map((row) => row.Tag);
    }

    return [];
}

/** Converts loaded chunks into normalized {@link GraphExtractionSectionInput} payloads with SHA-256 hashes. */
export function BuildGraphSectionInputs(
    record: WorkingRecord,
    chunks: readonly ContentChunkSeedInput[],
    overlayConfig: ResolvedGraphOverlayConfig,
    promptFingerprint: string,
): GraphExtractionSectionInput[] {
    const normalizedChunks = CollapseTimedMediaChunks(chunks);
    const url = record.Identity.Key || record.GetExtension<string>('Pipeline', 'url') || null;
    const fileType = record.GetExtension<string>('Pipeline', 'fileType') ?? record.GetExtension<string>('Pipeline', 'mimeType') ?? null;

    return normalizedChunks.map((chunk, idx) => {
        const hints = {
            Title: chunk.ContentItemTitle ?? '(untitled)',
            HeadingPath: chunk.HeadingPath ?? null,
            Tags: chunk.Tags ?? [],
            URL: url,
            FileType: fileType,
            AuthorityTier: chunk.AuthorityTier ?? overlayConfig.AuthorityTier,
        };
        const hasMediaInfo =
            IsNonTextModality(chunk.Modality) ||
            (chunk.MediaBlocks?.length ?? 0) > 0 ||
            Boolean(chunk.MediaSkippedOverLimit);
        const mediaOptions: SectionHashMediaOptions | undefined = hasMediaInfo
            ? {
                  Modality: chunk.Modality ?? null,
                  MediaBlocks: chunk.MediaBlocks ?? [],
                  ...(chunk.MediaChunkRanges && chunk.MediaChunkRanges.length > 0
                      ? { MediaChunkRanges: chunk.MediaChunkRanges }
                      : {}),
                  ...(chunk.MediaSkippedOverLimit ? { MediaSkippedOverLimit: true } : {}),
                  ...(chunk.MediaContentTag ? { MediaContentTag: chunk.MediaContentTag } : {}),
              }
            : undefined;
        return {
            SectionID: chunk.ChunkID,
            ContentItemID: chunk.ContentItemID,
            ContentSourceID: chunk.ContentSourceID,
            Text: chunk.Text,
            Hints: hints,
            ContentHash: ComputeSectionContentHash(
                {
                    GraphID: overlayConfig.GraphID ?? '',
                    PromptName: overlayConfig.ExtractionPromptName,
                    PromptFingerprint: promptFingerprint,
                    AIConfigurationID: overlayConfig.AIConfigurationID,
                    TaxonomyMode: overlayConfig.ConceptTaxonomyMode,
                    GroundingMode: overlayConfig.GroundingMode,
                },
                chunk.Text,
                hints,
                mediaOptions,
            ),
            Sequence: chunk.Sequence ?? idx,
            VectorRecordID: chunk.VectorRecordID ?? null,
            ...(chunk.Modality != null ? { Modality: chunk.Modality } : {}),
            ...(chunk.StartMs != null ? { StartMs: chunk.StartMs } : {}),
            ...(chunk.EndMs != null ? { EndMs: chunk.EndMs } : {}),
            ...(chunk.PageNumber != null ? { PageNumber: chunk.PageNumber } : {}),
            ...(chunk.MediaBlocks && chunk.MediaBlocks.length > 0 ? { MediaBlocks: chunk.MediaBlocks } : {}),
            ...(chunk.MediaChunkRanges && chunk.MediaChunkRanges.length > 0
                ? { MediaChunkRanges: chunk.MediaChunkRanges }
                : {}),
            ...(chunk.MediaLoadError ? { MediaLoadError: chunk.MediaLoadError } : {}),
            ...(chunk.MediaSkippedOverLimit ? { MediaSkippedOverLimit: true } : {}),
            ...(chunk.SkipReason != null ? { SkipReason: chunk.SkipReason } : {}),
            ...(chunk.MediaSizeBytes != null ? { MediaSizeBytes: chunk.MediaSizeBytes } : {}),
            ...(chunk.MediaContentTag != null ? { MediaContentTag: chunk.MediaContentTag } : {}),
        };
    });
}

/**
 * Everything besides the section itself that decides what the model returns. A change to any of it
 * re-extracts the section instead of skipping it as unchanged (finding 91).
 */
export interface SectionExtractionSettings {
    readonly GraphID: string;
    readonly PromptName: string;
    /** From {@link ResolveExtractionPromptFingerprint}: the prompt row's version and its template text. */
    readonly PromptFingerprint: string;
    readonly AIConfigurationID: ResolvedGraphOverlayConfig['AIConfigurationID'];
    readonly TaxonomyMode: ResolvedGraphOverlayConfig['ConceptTaxonomyMode'];
    readonly GroundingMode: ResolvedGraphOverlayConfig['GroundingMode'];
}

/** Optional media metadata folded into {@link ComputeSectionContentHash} for non-text sections. */
export interface SectionHashMediaOptions {
    readonly Modality?: GraphExtractionModality | null;
    readonly MediaBlocks?: readonly GraphExtractionMediaBlock[];
    readonly MediaChunkRanges?: readonly MediaChunkRange[];
    readonly MediaSkippedOverLimit?: boolean;
    readonly MediaContentTag?: string | null;
}

/**
 * Computes a deterministic SHA-256 content hash for a normalized section and its extraction settings.
 *
 * Backward-compatibility guarantee (Canon Slice 1b.4): when `mediaOptions` is absent or text-only
 * (`Modality` is null/`'text'` AND `MediaBlocks` is empty AND not skipped over limit), serializes
 * the exact 1b.2 JSON object so existing text-only cached hashes remain 100% byte-identical.
 *
 * Linked media files are hashed strictly by loaded content SHA-256 (plus storage ETag when present),
 * never by URL string (Finding 146).
 */
export function ComputeSectionContentHash(
    settings: SectionExtractionSettings,
    text: string,
    hints: GraphExtractionSectionInput['Hints'],
    mediaOptions?: SectionHashMediaOptions,
): string {
    const basePayload = {
        graphID: settings.GraphID.trim().toLowerCase(),
        promptName: settings.PromptName.trim(),
        promptFingerprint: settings.PromptFingerprint,
        aiConfigurationID: settings.AIConfigurationID?.trim().toLowerCase() ?? null,
        taxonomyMode: settings.TaxonomyMode,
        groundingMode: settings.GroundingMode,
        text: text.trim(),
        title: hints.Title.trim(),
        headingPath: hints.HeadingPath?.trim() ?? null,
        tags: [...hints.Tags].map((t) => t.trim()).sort(),
        url: hints.URL?.trim() ?? null,
        fileType: hints.FileType?.trim() ?? null,
        authorityTier: hints.AuthorityTier ?? null,
    };

    const mediaBlocks = mediaOptions?.MediaBlocks ?? [];
    const chunkRanges = mediaOptions?.MediaChunkRanges ?? [];
    const hasMedia = mediaBlocks.length > 0;
    const isNonText = IsNonTextModality(mediaOptions?.Modality);
    const hasSkipTag = Boolean(mediaOptions?.MediaSkippedOverLimit && mediaOptions?.MediaContentTag);
    const normalizedPayload = !hasMedia && !isNonText && !hasSkipTag
        ? JSON.stringify(basePayload)
        : JSON.stringify({
              ...basePayload,
              modality: mediaOptions?.Modality ?? null,
              media: mediaBlocks.map((b) => ({
                  type: b.Type,
                  mimeType: b.MimeType.trim().toLowerCase(),
                  sha256: b.ContentSHA256.trim().toLowerCase(),
                  ...(b.ETag ? { etag: b.ETag.trim() } : {}),
                  startMs: b.StartMs ?? null,
                  endMs: b.EndMs ?? null,
                  pageNumber: b.PageNumber ?? null,
              })),
              ...(chunkRanges.length > 0
                  ? {
                        chunkRanges: chunkRanges.map((r) => ({
                            chunkID: r.ChunkID,
                            sequence: r.Sequence,
                            startMs: r.StartMs,
                            endMs: r.EndMs,
                        })),
                    }
                  : {}),
              ...(hasSkipTag
                  ? {
                        mediaSkippedOverLimit: true,
                        mediaContentTag: mediaOptions!.MediaContentTag!.trim().toLowerCase(),
                    }
                  : {}),
          });
    return createHash('sha256').update(normalizedPayload, 'utf8').digest('hex');
}

/**
 * A fingerprint of the extraction prompt as the model will see it: the `MJ: AI Prompts` row's ID and
 * last update, and a SHA-256 of its active template contents. When `AIEngine` has not been loaded
 * (an injected extractor that never touches it), the prompt name stands in. A failed template read is
 * logged and fails the stage, since a section cannot be judged unchanged without it.
 */
export async function ResolveExtractionPromptFingerprint(promptName: string, context: StageContext): Promise<string> {
    const engine = AIEngine.Instance;
    if (!engine.Loaded) {
        return `prompt-name:${promptName.trim()}`;
    }
    const target = promptName.trim().toLowerCase();
    const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target);
    if (!prompt) {
        return `prompt-missing:${promptName.trim()}`;
    }
    const updatedAt: Date | string | null | undefined = prompt.__mj_UpdatedAt;
    const promptVersion = `prompt:${prompt.ID.toLowerCase()}@${updatedAt instanceof Date ? updatedAt.toISOString() : String(updatedAt ?? '')}`;
    if (!prompt.TemplateID) {
        return `${promptVersion}|no-template`;
    }
    const rv = RunView.FromMetadataProvider(context.Provider);
    const res = await rv.RunView<Pick<MJTemplateContentEntity, 'ID' | 'TemplateText' | 'Priority' | 'IsActive'>>(
        {
            EntityName: 'MJ: Template Contents',
            Fields: ['ID', 'TemplateText', 'Priority', 'IsActive'],
            ExtraFilter: WhereEqual({ TemplateID: prompt.TemplateID }),
            ResultType: 'simple',
        },
        context.ContextUser,
    );
    if (!res.Success) {
        const message = `GraphStage could not read the template of prompt '${prompt.Name}': ${res.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }
    const contents = (res.Results ?? [])
        .filter((c) => c.IsActive)
        .map((c) => `${c.ID.toLowerCase()}:${c.Priority}:${c.TemplateText ?? ''}`)
        .sort();
    const templateHash = createHash('sha256').update(JSON.stringify(contents), 'utf8').digest('hex');
    return `${promptVersion}|template:${templateHash}`;
}
