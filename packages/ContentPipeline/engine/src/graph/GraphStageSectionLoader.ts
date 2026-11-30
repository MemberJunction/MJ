/**
 * @fileoverview Section, chunk, tag, and content-hash helpers extracted from {@link GraphStage}
 * to keep `GraphStage.ts` focused on orchestration and under the repository line-limit target.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { RunView } from '@memberjunction/core';
import { MJContentItemChunkEntity, MJContentItemTagEntity } from '@memberjunction/core-entities';
import {
    ClassifiedTag,
    ContentChunkSeedInput,
    GraphAuthorityTier,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    WellKnownField,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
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

/** Loads section/chunk inputs for a `WorkingRecord`, falling back through store, `RunView`, and raw `Text`. */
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

    const childChunks = record.Children.filter((child) => child.Identity.Entity === 'Content Item Chunk');
    if (childChunks.length > 0) {
        return childChunks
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
                return {
                    ChunkID: child.Identity.RecordID ?? child.Identity.EphemeralID,
                    ContentItemID: itemID,
                    ContentSourceID: contentSourceID,
                    ContentItemTitle: itemTitle,
                    Text: text,
                    HeadingPath: segmentTitle ?? decorator,
                    Sequence: seq,
                    Tags: tags,
                    ...tierFields,
                };
            })
            .filter((c) => c.Text.trim().length > 0);
    }

    if (store?.LoadItemChunks && record.Identity.RecordID) {
        return store.LoadItemChunks(
            record.Identity.RecordID,
            contentSourceID,
            itemTitle,
            tags,
            tier.Name,
            context.ContextUser,
            context.Provider,
        );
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
        if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
            return res.Results.map((row, idx) => ({
                ChunkID: row.ID,
                ContentItemID: row.ContentItemID,
                ContentSourceID: contentSourceID,
                ContentItemTitle: itemTitle,
                Text: row.Text,
                HeadingPath: (row.SegmentTitle && row.SegmentTitle.trim().length > 0 ? row.SegmentTitle.trim() : null) ?? itemDecorator,
                Sequence: typeof row.Sequence === 'number' ? row.Sequence : idx,
                Tags: tags,
                ...tierFields,
            }));
        }
    }

    const rawText = readStringField(record, 'Text');
    if (rawText && rawText.trim().length > 0) {
        return [
            {
                ChunkID: `${itemID}#chunk-0`,
                ContentItemID: itemID,
                ContentSourceID: contentSourceID,
                ContentItemTitle: itemTitle,
                Text: rawText,
                HeadingPath: itemDecorator,
                Sequence: 0,
                Tags: tags,
                ...tierFields,
            },
        ];
    }

    return [];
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
        if (res.Success && Array.isArray(res.Results)) {
            return res.Results.map((row) => row.Tag);
        }
    }

    return [];
}

/** Converts loaded chunks into normalized {@link GraphExtractionSectionInput} payloads with SHA-256 hashes. */
export function BuildGraphSectionInputs(
    record: WorkingRecord,
    chunks: readonly ContentChunkSeedInput[],
    overlayConfig: ResolvedGraphOverlayConfig,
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
        return {
            SectionID: chunk.ChunkID,
            ContentItemID: chunk.ContentItemID,
            ContentSourceID: chunk.ContentSourceID,
            Text: chunk.Text,
            Hints: hints,
            ContentHash: ComputeSectionContentHash(
                overlayConfig.GraphID ?? '',
                overlayConfig.ExtractionPromptName,
                overlayConfig.GroundingMode,
                chunk.Text,
                hints,
            ),
            Sequence: chunk.Sequence ?? idx,
        };
    });
}

/** Computes a deterministic SHA-256 content hash for a normalized section and its extraction config. */
export function ComputeSectionContentHash(
    graphID: string,
    promptName: string,
    groundingMode: string,
    text: string,
    hints: GraphExtractionSectionInput['Hints'],
): string {
    const normalizedPayload = JSON.stringify({
        graphID: graphID.trim().toLowerCase(),
        promptName: promptName.trim(),
        groundingMode,
        text: text.trim(),
        title: hints.Title.trim(),
        headingPath: hints.HeadingPath?.trim() ?? null,
        tags: [...hints.Tags].map((t) => t.trim()).sort(),
        url: hints.URL?.trim() ?? null,
        fileType: hints.FileType?.trim() ?? null,
        authorityTier: hints.AuthorityTier ?? null,
    });
    return createHash('sha256').update(normalizedPayload, 'utf8').digest('hex');
}
