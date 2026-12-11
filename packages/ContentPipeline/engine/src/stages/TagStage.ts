/**
 * @fileoverview {@link TagStage} — deciding what a record is about.
 *
 * Runs over Content Item; ready when `TaggingStatus = 'Pending'`. Classification itself is
 * delegated to a registered {@link BaseContentClassifier} resolved through the pipeline's unified
 * precedence (`Item override → Run Configuration → Content Source → Content Source Type / Content Type → 'ManagedPrompt'`),
 * and saves the result to `MJ: Content Item Tags`, promoting each new keyword into the governed
 * taxonomy through the tag engine's bridge.
 *
 * @module @memberjunction/content-pipeline
 */

import { LogError, LogStatus, RunView } from '@memberjunction/core';
import { ContentItemTagBridge } from '@memberjunction/tag-engine';
import {
    KnowledgeHubMetadataEngine,
    MJContentItemAttributeEntity,
    MJContentItemChunkEntity,
    MJContentItemTagEntity,
} from '@memberjunction/core-entities';
import { IsPlainObject, NormalizeUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BaseContentClassifier,
    BasePipelineStage,
    ClassifiedTag,
    ClassifyRequest,
    ClassifyResult,
    FatalStageError,
    type GraphExtractionMediaBlock,
    Outcome,
    StageContext,
    StageDeclaration,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import { ContentMediaLoadError, ContentMediaLoader, type ContentMediaLoaderOptions } from '../ContentMediaLoader.js';
import {
    DECISION_TAXONOMY_CLASSIFIER,
    DecisionTaxonomyClassifier,
    type DecisionShadowHandle,
} from '../DecisionTaxonomyClassifier.js';
import { MANAGED_PROMPT_CLASSIFIER, ManagedPromptClassifier } from '../ManagedPromptClassifier.js';
import { ResolvePipelineRunScope } from '../PipelineProcessor.js';
import { WhereEqual } from '../Filters.js';

void ManagedPromptClassifier;
void DecisionTaxonomyClassifier;

/** The registered name. */
export const TAG_STAGE = 'Tag';

const MAX_CONTENT_ITEM_TAG_LENGTH = 200; // Matches [__mj].[ContentItemTag].[Tag] NVARCHAR(200)
const MAX_CONTENT_ITEM_ATTRIBUTE_NAME_LENGTH = 100; // Matches [__mj].[ContentItemAttribute].[Name] NVARCHAR(100)
const DISALLOWED_ATTRIBUTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Classifies a record. Independent of Segment: both read the same text, in either order. */
@RegisterClass(BasePipelineStage, TAG_STAGE)
export class TagStage extends BasePipelineStage {
    public readonly Name = TAG_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'TaggingStatus';

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text', 'Title', 'Modality'],
            Writes: [],
            ReadsExtensions: [
                'Pipeline.contentSourceID',
                'Pipeline.classifierKeyOverride',
                'Pipeline.mediaBlocks',
                'Pipeline.embedContent',
                'Pipeline.fileID',
                'Pipeline.mimeType',
            ],
            WritesExtensions: [`${TAG_STAGE}.tags`, `${TAG_STAGE}.classifierKey`, `${TAG_STAGE}.mediaCount`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before tagging started');
        }
        const rawText = record.Get('Text');
        const text = typeof rawText === 'string' && rawText.trim().length > 0 ? rawText : '';
        const classifier = await this.resolveClassifier(record, context);

        let media: readonly GraphExtractionMediaBlock[] = [];
        if (classifier.SupportsMedia) {
            const mediaLoad = await this.loadMediaForRecord(record, context, text.length > 0);
            if (mediaLoad.SkippedReason) {
                return Outcome.Skipped(mediaLoad.SkippedReason);
            }
            media = mediaLoad.Blocks;
        }

        if (text.length === 0 && media.length === 0) {
            return Outcome.Skipped(classifier.SupportsMedia ? 'no text or media to classify' : 'no text to classify');
        }
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before classification started');
        }

        const classifyRequest = this.buildClassifyRequest(record, text, media, context);
        const shadowHandle = (await this.shouldRunShadowDecision(classifier, record, context))
            ? await this.startShadowDecision(classifyRequest)
            : null;

        let result: ClassifyResult;
        try {
            result = await this.classify(classifier, classifyRequest);
        } catch (error) {
            shadowHandle?.Cancel();
            if (context.Signal.aborted) {
                return Outcome.Retry('cancelled during tagging');
            }
            throw error;
        }
        if (context.Signal.aborted) {
            shadowHandle?.Cancel();
            return Outcome.Retry('cancelled during tagging');
        }
        record.SetExtension(TAG_STAGE, 'tags', result.Tags);
        record.SetExtension(TAG_STAGE, 'classifierKey', classifier.Key);
        record.SetExtension(TAG_STAGE, 'mediaCount', media.length);
        for (const [key, value] of Object.entries(result.Extensions ?? {})) {
            record.SetExtension(`${TAG_STAGE}.${classifier.Key}`, key, value);
        }

        if (shadowHandle) {
            await shadowHandle.Record(result);
        }

        if (result.Tags.length === 0) {
            // Persist any triage or custom attributes even when content was rejected as invalid or yielded no tags.
            await this.persistAttributes(record, result, context);
            // Nothing concluded is not "no tags apply": replacing the item's tags with an empty set
            // would wipe good tags whenever a model call came back thin.
            const why = result.IsValidContent !== false ? 'returned no tags' : 'judged this not to be the configured content type';
            return Outcome.Skipped(`${classifier.Key} ${why}; existing tags kept`);
        }

        const changes = await this.persistTags(record, result, context);
        await this.persistAttributes(record, result, context);
        if (changes.Changed) {
            // Tags ride in the vector's metadata; an embedded record needs that refreshed, not re-embedded.
            await this.flagMetadataRefresh(record, context);
        }
        context.ReportProgress(`classified into ${result.Tags.length} tag(s)`);
        return Outcome.Complete(
            `${result.Tags.length} tag(s) via ${classifier.Key}: ${changes.Added} added, ${changes.Removed} removed`,
        );
    }

    private buildClassifyRequest(
        record: WorkingRecord,
        text: string,
        media: readonly GraphExtractionMediaBlock[],
        context: StageContext,
    ): ClassifyRequest {
        return {
            Text: text,
            Title: (record.Get('Title') as string | null) ?? null,
            RecordID: record.Identity.RecordID,
            ContentSourceID: record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null,
            ...(media.length > 0 ? { Media: media } : {}),
            Modality: (record.Get('Modality') as string | null) ?? null,
            Parameters: (context.Configuration.Parameters as Record<string, string>) ?? {},
            Configuration: context.Configuration,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
            ReportProgress: (m) => context.ReportProgress(m),
        };
    }

    /** Load media blocks for multimodal classifiers; oversized/unsupported media skips cleanly when there is no text. */
    private async loadMediaForRecord(
        record: WorkingRecord,
        context: StageContext,
        hasText: boolean,
    ): Promise<{ Blocks: readonly GraphExtractionMediaBlock[]; SkippedReason?: string }> {
        const loader = new ContentMediaLoader(this.mediaLoaderOptions(context));
        try {
            const blocks = await loader.LoadForWorkingRecord(record, context);
            return { Blocks: blocks };
        } catch (error) {
            if (error instanceof ContentMediaLoadError) {
                // Storage outages are transient even when text exists: retrying preserves multimodal classification.
                if (error.Code === 'STORAGE_UNAVAILABLE') {
                    throw new TransientStageError(`Loading media for classification failed: ${error.message}`, {
                        cause: error,
                    });
                }
                if (hasText) {
                    LogStatus(`TagStage: proceeding text-only for '${record.Identity.RecordID ?? record.Identity.EphemeralID}' (${error.message})`);
                    return { Blocks: [] };
                }
                if (error.Code === 'FILE_NOT_FOUND') {
                    throw new FatalStageError(`Media file not found for classification: ${error.message}`, {
                        cause: error,
                    });
                }
                if (error.Code === 'OVERSIZED_MEDIA' || error.Code === 'UNSUPPORTED_MIME' || error.Code === 'REMOTE_FETCH_BLOCKED') {
                    return { Blocks: [], SkippedReason: `media skipped for classification (${error.Code}): ${error.message}` };
                }
            }
            throw new TransientStageError(
                `Loading media for classification failed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
    }

    private mediaLoaderOptions(context: StageContext): ContentMediaLoaderOptions {
        const cfg = context.Configuration;
        const allowedHostsRaw = cfg['AllowedRemoteMediaHosts'];
        const allowedRemoteMediaHosts = Array.isArray(allowedHostsRaw)
            ? allowedHostsRaw.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
            : undefined;
        const positiveNum = (key: string): number | undefined => {
            const v = cfg[key];
            return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
        };
        const maxBytes = positiveNum('MaxBytesPerBlock');
        const maxBlocks = positiveNum('MaxBlocksPerSection');
        const maxTotal = positiveNum('MaxTotalBytesPerCall');
        return {
            RunScope: ResolvePipelineRunScope(context.Signal, cfg) ?? context,
            ...(allowedRemoteMediaHosts && allowedRemoteMediaHosts.length > 0 ? { AllowedRemoteMediaHosts: allowedRemoteMediaHosts } : {}),
            ...(maxBytes !== undefined ? { MaxBytesPerBlock: maxBytes } : {}),
            ...(maxBlocks !== undefined ? { MaxBlocksPerSection: maxBlocks } : {}),
            ...(maxTotal !== undefined ? { MaxTotalBytesPerCall: maxTotal } : {}),
        };
    }

    private async shouldRunShadowDecision(
        classifier: BaseContentClassifier,
        record: WorkingRecord,
        context: StageContext,
    ): Promise<boolean> {
        if (classifier.Key === DECISION_TAXONOMY_CLASSIFIER || context.IsTest) {
            return false;
        }
        if (typeof context.Configuration.ShadowDecisionClassifier === 'boolean') {
            return context.Configuration.ShadowDecisionClassifier;
        }
        const contentSourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
        if (!contentSourceID) {
            return false;
        }
        try {
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            await knowledge.Config(false, context.ContextUser, context.Provider);
            let source = knowledge.GetContentSourceByID(contentSourceID);
            if (!source) {
                await knowledge.Config(true, context.ContextUser, context.Provider);
                source = knowledge.GetContentSourceByID(contentSourceID);
            }
            const sourceConfig = IsPlainObject(source?.ConfigurationObject) ? source.ConfigurationObject : undefined;
            if (typeof sourceConfig?.ShadowDecisionClassifier === 'boolean') {
                return sourceConfig.ShadowDecisionClassifier;
            }
            const sourceSettings = IsPlainObject(sourceConfig?.SourceSpecificConfiguration)
                ? sourceConfig.SourceSpecificConfiguration
                : undefined;
            if (typeof sourceSettings?.ShadowDecisionClassifier === 'boolean') {
                return sourceSettings.ShadowDecisionClassifier;
            }
            const contentType = source?.ContentTypeID ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined;
            const contentTypeConfig = IsPlainObject(contentType?.ConfigurationObject) ? contentType.ConfigurationObject : undefined;
            if (typeof contentTypeConfig?.ShadowDecisionClassifier === 'boolean') {
                return contentTypeConfig.ShadowDecisionClassifier;
            }
            const sourceType = source?.ContentSourceTypeID
                ? knowledge.GetContentSourceTypeByID(source.ContentSourceTypeID)
                : undefined;
            const sourceTypeConfig = IsPlainObject(sourceType?.ConfigurationObject) ? sourceType.ConfigurationObject : undefined;
            return sourceTypeConfig?.ShadowDecisionClassifier === true;
        } catch (error: unknown) {
            LogStatus(
                `TagStage: could not resolve ShadowDecisionClassifier flag (${error instanceof Error ? error.message : String(error)})`,
            );
            return false;
        }
    }

    private async startShadowDecision(request: ClassifyRequest): Promise<DecisionShadowHandle | null> {
        const shadowClassifier = BaseContentClassifier.Resolve(DECISION_TAXONOMY_CLASSIFIER);
        if (shadowClassifier instanceof DecisionTaxonomyClassifier) {
            return shadowClassifier.StartShadow(request);
        }
        return null;
    }

    /** Run the classifier; a failure reached a model or a service, so it is retried unless it says it is fatal. */
    private async classify(
        classifier: BaseContentClassifier,
        request: ClassifyRequest,
    ): Promise<ClassifyResult> {
        try {
            return await classifier.Classify(request);
        } catch (error) {
            if (error instanceof FatalStageError) {
                throw error;
            }
            throw new TransientStageError(
                `Classifying with '${classifier.Key}' failed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
    }

    /**
     * Unified precedence order:
     * Item override → Run `Configuration.ClassifierKey` → Content Source `Configuration.ClassifierKey` →
     * Content Source Type / Content Type `Configuration.ClassifierKey` → `'ManagedPrompt'`.
     */
    private async resolveClassifier(record: WorkingRecord, context: StageContext): Promise<BaseContentClassifier> {
        const key = await this.classifierKey(record, context);
        const classifier = BaseContentClassifier.Resolve(key);
        if (!classifier) {
            throw new FatalStageError(
                `Classifier '${key}' is not registered. Check that the package registering it has been loaded.`,
            );
        }
        return classifier;
    }

    private async classifierKey(record: WorkingRecord, context: StageContext): Promise<string> {
        const itemColumns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const fromItem =
            itemColumns?.ClassifierKeyOverride ??
            record.GetExtension<string>('Pipeline', 'classifierKeyOverride') ??
            record.GetExtension<string>(TAG_STAGE, 'classifierKeyOverride');
        if (typeof fromItem === 'string' && fromItem.trim().length > 0) {
            return fromItem.trim();
        }
        const fromRun = context.Configuration.ClassifierKey;
        if (typeof fromRun === 'string' && fromRun.trim().length > 0) {
            return fromRun.trim();
        }
        const contentSourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
        if (contentSourceID) {
            return (await this.sourceClassifierKey(contentSourceID, context)) ?? MANAGED_PROMPT_CLASSIFIER;
        }
        return MANAGED_PROMPT_CLASSIFIER;
    }

    private async sourceClassifierKey(contentSourceID: string, context: StageContext): Promise<string | null> {
        const knowledge = KnowledgeHubMetadataEngine.Instance;
        await knowledge.Config(false, context.ContextUser, context.Provider);
        let source = knowledge.GetContentSourceByID(contentSourceID);
        if (!source) {
            await knowledge.Config(true, context.ContextUser, context.Provider);
            source = knowledge.GetContentSourceByID(contentSourceID);
        }
        const sourceConfig = IsPlainObject(source?.ConfigurationObject) ? source.ConfigurationObject : undefined;
        const sourceSettings = IsPlainObject(sourceConfig?.SourceSpecificConfiguration)
            ? sourceConfig.SourceSpecificConfiguration
            : undefined;
        const fromSource = sourceConfig?.ClassifierKey ?? sourceSettings?.ClassifierKey;
        if (typeof fromSource === 'string' && fromSource.trim().length > 0) {
            return fromSource.trim();
        }
        const contentType = source?.ContentTypeID ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined;
        const contentTypeConfig = IsPlainObject(contentType?.ConfigurationObject) ? contentType.ConfigurationObject : undefined;
        const fromContentType = contentTypeConfig?.ClassifierKey;
        if (typeof fromContentType === 'string' && fromContentType.trim().length > 0) {
            return fromContentType.trim();
        }
        const sourceType = source?.ContentSourceTypeID
            ? knowledge.GetContentSourceTypeByID(source.ContentSourceTypeID)
            : undefined;
        const sourceTypeConfig = IsPlainObject(sourceType?.ConfigurationObject) ? sourceType.ConfigurationObject : undefined;
        const fromSourceType = sourceTypeConfig?.ClassifierKey;
        return typeof fromSourceType === 'string' && fromSourceType.trim().length > 0 ? fromSourceType.trim() : null;
    }

    /**
     * Make `MJ: Content Item Tags` match the classification. A diff, not delete-then-insert: a
     * surviving tag keeps its row and its taxonomy link. Distinct governed `TagID`s are keyed by
     * `TagID` so two tags sharing a `DisplayName` never overwrite each other. Removed or replaced
     * governed `TagID`s are also unlinked from `MJ: Tagged Items`.
     */
    private async persistTags(
        record: WorkingRecord,
        result: ClassifyResult,
        context: StageContext,
    ): Promise<{ Changed: boolean; Added: number; Removed: number }> {
        const itemID = record.Identity.RecordID;
        if (!itemID || context.IsTest) {
            // A test run computes everything and commits nothing.
            return { Changed: false, Added: 0, Removed: 0 };
        }
        const existingRows = await this.existingTags(itemID, context);
        const wanted = new Map<string, ClassifiedTag>();
        for (const tag of result.Tags) {
            const clampedName = this.clampTagName(tag.Name);
            if (clampedName.length === 0) {
                continue;
            }
            const key = tag.TagID ? `id:${NormalizeUUID(tag.TagID)}` : `name:${clampedName.toLowerCase()}`;
            wanted.set(key, tag);
        }

        if (wanted.size === 0) {
            return { Changed: false, Added: 0, Removed: 0 };
        }

        let added = 0;
        let renamed = 0;
        const matchedExisting = new Set<MJContentItemTagEntity>();
        const survivingTagIDs = new UUIDSet();
        const potentiallyOrphanedTagIDs = new UUIDSet();
        const bridge = new ContentItemTagBridge(context.Provider);

        for (const tag of wanted.values()) {
            const clampedName = this.clampTagName(tag.Name);
            const kept = this.findMatchingExistingTag(existingRows, matchedExisting, tag, clampedName);
            const weight = this.weightOf(tag);
            if (kept) {
                matchedExisting.add(kept);
                const previousTagID = kept.TagID;
                let dirty = false;
                let labelChanged = false;
                if (weight !== null && kept.Weight !== weight) {
                    kept.Weight = weight;
                    dirty = true;
                }
                if (tag.TagID && !UUIDsEqual(kept.TagID, tag.TagID)) {
                    kept.TagID = tag.TagID;
                    dirty = true;
                }
                if (kept.Tag !== clampedName) {
                    kept.Tag = clampedName;
                    dirty = true;
                    labelChanged = true;
                }
                if (dirty && (await this.save(kept, itemID))) {
                    if (labelChanged) {
                        renamed++;
                    }
                    await bridge.Bridge(kept, tag.Parent ?? null, context.ContextUser);
                    if (previousTagID && kept.TagID && !UUIDsEqual(previousTagID, kept.TagID)) {
                        potentiallyOrphanedTagIDs.Add(previousTagID);
                    }
                }
                if (kept.TagID) {
                    survivingTagIDs.Add(kept.TagID);
                }
                continue;
            }
            const entity = await this.newTag(itemID, tag, result.PromptRunID ?? null, context);
            if (await this.save(entity, itemID)) {
                added++;
                await bridge.Bridge(entity, tag.Parent ?? null, context.ContextUser);
                if (entity.TagID) {
                    survivingTagIDs.Add(entity.TagID);
                }
            }
        }

        let removed = 0;
        for (const row of existingRows) {
            if (matchedExisting.has(row)) {
                continue;
            }
            // Capture TagID before Delete(), as BaseEntity.Delete() clears entity field values on success.
            const removedTagID = row.TagID;
            if (await row.Delete()) {
                removed++;
                if (removedTagID) {
                    potentiallyOrphanedTagIDs.Add(removedTagID);
                }
            } else {
                LogError(
                    `TagStage: failed to delete Content Item Tag '${row.Tag}' for '${itemID}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
                if (removedTagID) {
                    survivingTagIDs.Add(removedTagID);
                }
            }
        }

        const orphanedTagIDs = [...potentiallyOrphanedTagIDs].filter((id) => !survivingTagIDs.Has(id));
        if (orphanedTagIDs.length > 0) {
            await bridge.Unlink(itemID, orphanedTagIDs, context.ContextUser);
        }

        return { Changed: added > 0 || removed > 0 || renamed > 0, Added: added, Removed: removed };
    }

    private findMatchingExistingTag(
        existingRows: readonly MJContentItemTagEntity[],
        matchedExisting: ReadonlySet<MJContentItemTagEntity>,
        tag: ClassifiedTag,
        clampedName: string,
    ): MJContentItemTagEntity | undefined {
        const lowerName = clampedName.toLowerCase();
        if (tag.TagID) {
            const byID = existingRows.find((row) => !matchedExisting.has(row) && UUIDsEqual(row.TagID, tag.TagID));
            if (byID) {
                return byID;
            }
            // Upgrade an unlinked legacy free-text row with the same name in place rather than duplicating it.
            return existingRows.find(
                (row) => !matchedExisting.has(row) && !row.TagID && row.Tag.trim().toLowerCase() === lowerName,
            );
        }
        return existingRows.find((row) => !matchedExisting.has(row) && row.Tag.trim().toLowerCase() === lowerName);
    }

    /** A new tag row, with the prompt run that produced it and the model's reasoning, as the autotagger records them. */
    private async newTag(
        itemID: string,
        tag: ClassifiedTag,
        promptRunID: string | null,
        context: StageContext,
    ): Promise<MJContentItemTagEntity> {
        const entity = await context.Provider.GetEntityObject<MJContentItemTagEntity>(
            'MJ: Content Item Tags',
            context.ContextUser,
        );
        entity.NewRecord();
        entity.ItemID = itemID;
        entity.Tag = this.clampTagName(tag.Name);
        if (tag.TagID) {
            entity.TagID = tag.TagID;
        }
        const weight = this.weightOf(tag);
        if (weight !== null) {
            entity.Weight = weight;
        }
        if (promptRunID) {
            entity.AIPromptRunID = promptRunID;
        }
        if (tag.Reasoning) {
            entity.Reasoning = tag.Reasoning;
        }
        return entity;
    }

    private clampTagName(name: string): string {
        const trimmed = name.trim();
        return trimmed.length > MAX_CONTENT_ITEM_TAG_LENGTH ? trimmed.slice(0, MAX_CONTENT_ITEM_TAG_LENGTH) : trimmed;
    }

    private weightOf(tag: ClassifiedTag): number | null {
        return typeof tag.Score === 'number' && Number.isFinite(tag.Score) ? Math.max(0, Math.min(1, tag.Score)) : null;
    }

    private async save(tag: MJContentItemTagEntity, itemID: string): Promise<boolean> {
        const saved = await tag.Save();
        if (!saved) {
            LogError(
                `TagStage: could not save tag '${tag.Tag}' for content item '${itemID}': ${tag.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return saved;
    }

    /** The item's current tags as entity rows so distinct governed `TagID`s sharing a name are preserved. */
    private async existingTags(itemID: string, context: StageContext): Promise<MJContentItemTagEntity[]> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJContentItemTagEntity>(
            { EntityName: 'MJ: Content Item Tags', ExtraFilter: WhereEqual({ ItemID: itemID }), ResultType: 'entity_object' },
            context.ContextUser,
        );
        if (!result.Success) {
            // Without knowing what is there, a diff would delete nothing and duplicate everything.
            throw new TransientStageError(`Reading the existing tags for '${itemID}' failed: ${result.ErrorMessage}`);
        }
        return result.Results;
    }

    /** Upsert any custom Content Type Attributes returned by the classifier in `Extensions.attributes`. */
    private async persistAttributes(record: WorkingRecord, result: ClassifyResult, context: StageContext): Promise<void> {
        const itemID = record.Identity.RecordID;
        const rawAttributes = result.Extensions?.attributes;
        if (!itemID || context.IsTest || !IsPlainObject(rawAttributes)) {
            return;
        }
        const deduped = new Map<string, { Name: string; Value: string }>();
        for (const [rawName, rawValue] of Object.entries(rawAttributes)) {
            const trimmedName = rawName.trim().slice(0, MAX_CONTENT_ITEM_ATTRIBUTE_NAME_LENGTH);
            if (trimmedName.length === 0 || DISALLOWED_ATTRIBUTE_KEYS.has(trimmedName) || rawValue == null) {
                continue;
            }
            const value = typeof rawValue === 'string' ? rawValue : String(rawValue);
            deduped.set(trimmedName.toLowerCase(), { Name: trimmedName, Value: value });
        }
        if (deduped.size === 0) {
            return;
        }
        const existing = await this.existingAttributes(itemID, context);
        for (const [lowerName, { Name: name, Value: value }] of deduped) {
            const current = existing.get(lowerName);
            if (current) {
                if (current.Value !== value) {
                    current.Value = value;
                    await this.saveAttribute(current, itemID);
                }
                continue;
            }
            const attr = await context.Provider.GetEntityObject<MJContentItemAttributeEntity>(
                'MJ: Content Item Attributes',
                context.ContextUser,
            );
            attr.NewRecord();
            attr.ContentItemID = itemID;
            attr.Name = name;
            attr.Value = value;
            if (await this.saveAttribute(attr, itemID)) {
                existing.set(lowerName, attr);
            }
        }
    }

    private async existingAttributes(
        itemID: string,
        context: StageContext,
    ): Promise<Map<string, MJContentItemAttributeEntity>> {
        const result = await RunView.FromMetadataProvider(context.Provider).RunView<MJContentItemAttributeEntity>(
            {
                EntityName: 'MJ: Content Item Attributes',
                ExtraFilter: WhereEqual({ ContentItemID: itemID }),
                ResultType: 'entity_object',
            },
            context.ContextUser,
        );
        if (!result.Success) {
            throw new TransientStageError(
                `Reading the existing attributes for '${itemID}' failed: ${result.ErrorMessage}`,
            );
        }
        return new Map(result.Results.map((row) => [row.Name.trim().toLowerCase(), row]));
    }

    private async saveAttribute(attribute: MJContentItemAttributeEntity, itemID: string): Promise<boolean> {
        const saved = await attribute.Save();
        if (!saved) {
            LogError(
                `TagStage: could not save attribute '${attribute.Name}' for content item '${itemID}': ${attribute.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return saved;
    }

    /**
     * Ask Embed to refresh the stored metadata of everything already embedded for this item. Only
     * where embedding is `Complete`: a Pending record gets the new tags anyway, a Failed one has no
     * vector. The item's status rides on its commit; its chunks are written here.
     */
    private async flagMetadataRefresh(record: WorkingRecord, context: StageContext): Promise<void> {
        if (record.GetExtension<string>('Pipeline', 'embeddingStatus') === 'Complete') {
            record.SetExtension('Pipeline', 'columns', {
                ...(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {}),
                EmbeddingStatus: 'MetadataOnly',
            });
        }
        const itemID = record.Identity.RecordID;
        if (!itemID) {
            return;
        }
        const chunks = await RunView.FromMetadataProvider(context.Provider).RunView<MJContentItemChunkEntity>(
            {
                EntityName: 'MJ: Content Item Chunks',
                ExtraFilter: WhereEqual({ ContentItemID: itemID, EmbeddingStatus: 'Complete', DeleteStatus: null }),
                ResultType: 'entity_object',
                IgnoreMaxRows: true,
            },
            context.ContextUser,
        );
        if (!chunks.Success) {
            LogError(`TagStage: could not flag the chunks of '${itemID}' for a metadata refresh: ${chunks.ErrorMessage}`);
            return;
        }
        for (const chunk of chunks.Results) {
            chunk.EmbeddingStatus = 'MetadataOnly';
            if (!(await chunk.Save())) {
                LogError(`TagStage: could not flag chunk '${chunk.ID}' for a metadata refresh`);
            }
        }
    }
}
