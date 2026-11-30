/**
 * @fileoverview Section, chunk, tag, and content-hash helpers extracted from {@link GraphStage}
 * to keep `GraphStage.ts` focused on orchestration and under the repository line-limit target.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { LogError, RunView } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import {
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentItemTagEntity,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import {
    ClassifiedTag,
    ContentChunkSeedInput,
    GraphAuthorityTier,
    GraphExtractionMediaBlock,
    GraphExtractionModality,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    WellKnownField,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import {
    ContentMediaLoader,
    IsNonTextModality,
    NormalizeGraphModality,
} from '../ContentMediaLoader.js';
import { WhereEqual } from '../Filters.js';
import { TAG_STAGE } from '../stages/TagStage.js';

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
                const pageNumber = readOptionalNumber(child.GetExtension<number>('Pipeline', 'pageNumber')) ?? readOptionalNumber(cols?.PageNumber);
                return {
                    Child: child,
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

        return hydrateChunksWithMedia(record, mapped.map((m) => m.Chunk), context, mapped.map((m) => m.Child));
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
        return hydrateChunksWithMedia(record, fromStore, context);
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
            const mapped: ContentChunkSeedInput[] = res.Results.map((row, idx) => {
                const modality = NormalizeGraphModality(row.Modality) ?? itemModality;
                return {
                    ChunkID: row.ID,
                    ContentItemID: row.ContentItemID,
                    ContentSourceID: contentSourceID,
                    ContentItemTitle: itemTitle,
                    Text: row.Text ?? '',
                    HeadingPath: (row.SegmentTitle && row.SegmentTitle.trim().length > 0 ? row.SegmentTitle.trim() : null) ?? itemDecorator,
                    Sequence: typeof row.Sequence === 'number' ? row.Sequence : idx,
                    Tags: tags,
                    VectorRecordID: row.VectorRecordID ?? null,
                    ...(modality ? { Modality: modality } : {}),
                    ...(row.StartMs != null ? { StartMs: row.StartMs } : {}),
                    ...(row.EndMs != null ? { EndMs: row.EndMs } : {}),
                    ...(row.PageNumber != null ? { PageNumber: row.PageNumber } : {}),
                    ...tierFields,
                };
            }).filter((c) => c.Text.trim().length > 0 || IsNonTextModality(c.Modality));

            return hydrateChunksWithMedia(record, mapped, context);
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
 * Resolves and validates `MediaBlocks` for any non-text chunk (or chunk carrying media blocks)
 * using a single shared {@link ContentMediaLoader} per item run so persisted `MJ: Files` bytes
 * are read at most once per item. Captures load/oversize errors per chunk as `MediaLoadError`.
 */
async function hydrateChunksWithMedia(
    record: WorkingRecord,
    chunks: readonly ContentChunkSeedInput[],
    context: StageContext,
    childRecords?: readonly WorkingRecord[],
): Promise<ContentChunkSeedInput[]> {
    const needsMedia = chunks.some((c) => IsNonTextModality(c.Modality) || (c.MediaBlocks?.length ?? 0) > 0);
    if (!needsMedia) {
        return [...chunks];
    }

    const loader = new ContentMediaLoader();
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
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const hasExplicitBlocks = (chunk.MediaBlocks?.length ?? 0) > 0;
        if (!IsNonTextModality(chunk.Modality) && !hasExplicitBlocks) {
            hydrated.push(chunk);
            continue;
        }
        const timing = {
            StartMs: chunk.StartMs ?? null,
            EndMs: chunk.EndMs ?? null,
            PageNumber: chunk.PageNumber ?? null,
        };
        try {
            let mediaBlocks: GraphExtractionMediaBlock[] = [];
            if (hasExplicitBlocks) {
                mediaBlocks = chunk.MediaBlocks!.map((b) => loader.ValidateBlock(b, timing));
            } else {
                const childRecord = childRecords?.[i];
                if (childRecord) {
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
            hydrated.push({
                ...chunk,
                MediaBlocks: [],
                MediaLoadError: reason,
            });
        }
    }
    return hydrated;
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
    const url = record.Identity.Key || record.GetExtension<string>('Pipeline', 'url') || null;
    const fileType = record.GetExtension<string>('Pipeline', 'fileType') ?? record.GetExtension<string>('Pipeline', 'mimeType') ?? null;

    return chunks.map((chunk, idx) => {
        const hints = {
            Title: chunk.ContentItemTitle ?? '(untitled)',
            HeadingPath: chunk.HeadingPath ?? null,
            Tags: chunk.Tags ?? [],
            URL: url,
            FileType: fileType,
            AuthorityTier: chunk.AuthorityTier ?? overlayConfig.AuthorityTier,
        };
        const mediaOptions: SectionHashMediaOptions | undefined =
            IsNonTextModality(chunk.Modality) || (chunk.MediaBlocks?.length ?? 0) > 0
                ? {
                      Modality: chunk.Modality ?? null,
                      MediaBlocks: chunk.MediaBlocks ?? [],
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
            ...(chunk.MediaLoadError ? { MediaLoadError: chunk.MediaLoadError } : {}),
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
}

/**
 * Computes a deterministic SHA-256 content hash for a normalized section and its extraction settings.
 *
 * Backward-compatibility guarantee (Canon Slice 1b.4): when `mediaOptions` is absent or text-only
 * (`Modality` is null/`'text'` AND `MediaBlocks` is empty), serializes the exact 1b.2 JSON object
 * so existing text-only cached hashes remain 100% byte-identical.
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
    const hasMedia = mediaBlocks.length > 0;
    const isNonText = IsNonTextModality(mediaOptions?.Modality);
    const normalizedPayload = !hasMedia && !isNonText
        ? JSON.stringify(basePayload)
        : JSON.stringify({
              ...basePayload,
              modality: mediaOptions?.Modality ?? null,
              media: mediaBlocks.map((b) => ({
                  type: b.Type,
                  mimeType: b.MimeType.trim().toLowerCase(),
                  sha256: b.ContentSHA256.trim().toLowerCase(),
                  startMs: b.StartMs ?? null,
                  endMs: b.EndMs ?? null,
                  pageNumber: b.PageNumber ?? null,
              })),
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
