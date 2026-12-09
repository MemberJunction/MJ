import { FieldValueCollection, IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { MJContentItemTagEntity, MJTaggedItemEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';
import { TagEngine } from './TagEngine';

const DEFAULT_TAG_WEIGHT = 1; // Matches MJ: Tagged Items.Weight DEFAULT 1.0 (NUMERIC(5,4) NOT NULL)

/**
 * Promotes a content item's free-text tag into the governed taxonomy: resolves (or, under the
 * auto-grow rules, creates) the `MJ: Tags` row, links the keyword to it, and records a
 * `MJ: Tagged Items` row so the item is findable through the taxonomy.
 *
 * Shared by the content autotagger and the content pipeline's Tag stage, so both follow one set of
 * governance rules. Neither caller depends on the other.
 */
export class ContentItemTagBridge {
    constructor(private readonly provider: IMetadataProvider) {}

    /**
     * Bridge one saved content-item tag. Best-effort: a failure is logged and the content-item tag
     * stays as saved, because taxonomy bookkeeping is not worth failing the classification.
     *
     * @param parentTagName A parent the classifier suggested, used to nest a NEWLY-created tag.
     */
    public async Bridge(
        contentItemTag: MJContentItemTagEntity,
        parentTagName: string | null,
        contextUser: UserInfo,
    ): Promise<void> {
        try {
            // When the classifier already resolved a governed MJ: Tags row (e.g., DecisionTaxonomyClassifier),
            // keep that exact TagID and link MJ: Tagged Items directly — running ResolveTag('auto-grow')
            // on DisplayName would fail to match slug Names and create duplicate governed tags.
            if (contentItemTag.TagID) {
                await this.createTaggedItem(contentItemTag, contentItemTag.TagID, contextUser);
                return;
            }
            await TagEngine.Instance.Config(false, contextUser);
            // Resolve the parent first so a newly-created child nests under it.
            const parentTag = parentTagName
                ? await TagEngine.Instance.ResolveTag(parentTagName, 0, 'auto-grow', null, 0.8, contextUser)
                : null;

            // A global search (rootID null) reuses a tag anywhere rather than duplicating it in the
            // parent's subtree; 0.8 is low enough to catch plurals and near-variants.
            const formalTag = await TagEngine.Instance.ResolveTag(
                contentItemTag.Tag,
                normalizeTagWeight(contentItemTag.Weight),
                'auto-grow',
                null,
                0.8,
                contextUser,
                parentTag ? { parentIDForNew: parentTag.ID } : undefined,
            );
            if (!formalTag) {
                return;
            }
            contentItemTag.TagID = formalTag.ID;
            if (!(await contentItemTag.Save())) {
                LogError(`[TaxonomyBridge] Could not link tag "${contentItemTag.Tag}": ${contentItemTag.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            await this.createTaggedItem(contentItemTag, formalTag.ID, contextUser);
        } catch (e) {
            LogError(`[TaxonomyBridge] Failed for tag "${contentItemTag.Tag}": ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Removes `MJ: Tagged Items` rows for governed tags that were removed or replaced on a content item.
     * Best-effort: failures are logged and never abort classification.
     */
    public async Unlink(
        contentItemID: string,
        tagIDs: readonly string[],
        contextUser: UserInfo,
    ): Promise<void> {
        if (!contentItemID || tagIDs.length === 0) {
            return;
        }
        try {
            const target = await this.taggedRecordFor(contentItemID, contextUser);
            if (!target) {
                return;
            }
            const removeSet = new UUIDSet(tagIDs);
            const rv = RunView.FromMetadataProvider(this.provider);
            const existing = await rv.RunView<MJTaggedItemEntity>(
                {
                    EntityName: 'MJ: Tagged Items',
                    ExtraFilter: FieldValueCollection.FromObject({
                        EntityID: target.EntityID,
                        RecordID: target.RecordID,
                    }).ToWhereClause(),
                    ResultType: 'entity_object',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            if (!existing.Success) {
                LogError(`[TaxonomyBridge] Failed to query TaggedItems to unlink for item "${contentItemID}": ${existing.ErrorMessage}`);
                return;
            }
            for (const row of existing.Results) {
                if (!removeSet.Has(row.TagID)) {
                    continue;
                }
                if (!(await row.Delete())) {
                    LogError(
                        `[TaxonomyBridge] Failed to delete orphaned TaggedItem "${row.ID}" (TagID=${row.TagID}): ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
        } catch (e) {
            LogError(`[TaxonomyBridge] Unlink failed for item "${contentItemID}": ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Link the formal tag to the record the content describes: the original entity row for an
     * Entity-sourced item, the content item itself otherwise.
     */
    private async createTaggedItem(contentItemTag: MJContentItemTagEntity, tagID: string, contextUser: UserInfo): Promise<void> {
        try {
            const target = await this.taggedRecordFor(contentItemTag.ItemID, contextUser);
            if (!target) {
                return;
            }
            const weight = normalizeTagWeight(contentItemTag.Weight);
            await this.upsertTaggedItem(tagID, target.EntityID, target.RecordID, weight, contextUser);
        } catch (e) {
            // Supplemental: the content-item tag is already saved.
            LogError(`[TaxonomyBridge] Failed to create TaggedItem for tag "${contentItemTag.Tag}": ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Upsert `MJ: Tagged Items` using `this.provider` so provider isolation is preserved. */
    private async upsertTaggedItem(
        tagID: string,
        entityID: string,
        recordID: string,
        weight: number,
        contextUser: UserInfo,
    ): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.provider);
        const existingResult = await rv.RunView<MJTaggedItemEntity>(
            {
                EntityName: 'MJ: Tagged Items',
                ExtraFilter: FieldValueCollection.FromObject({
                    TagID: tagID,
                    EntityID: entityID,
                    RecordID: recordID,
                }).ToWhereClause(),
                ResultType: 'entity_object',
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );
        if (!existingResult.Success) {
            LogError(`[TaxonomyBridge] Failed to check existing TaggedItem (TagID=${tagID}): ${existingResult.ErrorMessage}`);
            return;
        }
        const existing = existingResult.Results[0];
        if (existing) {
            if (existing.Weight !== weight) {
                existing.Weight = weight;
                if (!(await existing.Save())) {
                    LogError(
                        `[TaxonomyBridge] Failed to update TaggedItem "${existing.ID}": ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            return;
        }
        const taggedItem = await this.provider.GetEntityObject<MJTaggedItemEntity>('MJ: Tagged Items', contextUser);
        taggedItem.NewRecord();
        taggedItem.TagID = tagID;
        taggedItem.EntityID = entityID;
        taggedItem.RecordID = recordID;
        taggedItem.Weight = weight;
        if (!(await taggedItem.Save())) {
            LogError(
                `[TaxonomyBridge] Failed to save new TaggedItem (TagID=${tagID}): ${taggedItem.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }

    /** The entity and record a content item describes, or null when it cannot be determined. */
    private async taggedRecordFor(contentItemID: string, contextUser: UserInfo): Promise<{ EntityID: string; RecordID: string } | null> {
        const rv = RunView.FromMetadataProvider(this.provider);
        const item = await rv.RunView<{ ID: string; EntityRecordDocumentID: string | null }>(
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: FieldValueCollection.FromObject({ ID: contentItemID }).ToWhereClause(),
                ResultType: 'simple',
                Fields: ['ID', 'EntityRecordDocumentID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );
        if (!item.Success) {
            LogError(`[TaxonomyBridge] Failed to look up Content Item "${contentItemID}": ${item.ErrorMessage}`);
            return null;
        }
        if (item.Results.length === 0) {
            return null;
        }
        const documentID = item.Results[0].EntityRecordDocumentID;
        if (!documentID) {
            const contentItems = this.provider.EntityByName('MJ: Content Items');
            return contentItems ? { EntityID: contentItems.ID, RecordID: contentItemID } : null;
        }
        const document = await rv.RunView<{ EntityID: string; RecordID: string }>(
            {
                EntityName: 'MJ: Entity Record Documents',
                ExtraFilter: FieldValueCollection.FromObject({ ID: documentID }).ToWhereClause(),
                ResultType: 'simple',
                Fields: ['EntityID', 'RecordID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                // A one-off lookup by ID; a cached RunView would read every column (DocumentText, VectorJSON).
                BypassCache: true,
            },
            contextUser,
        );
        if (!document.Success) {
            LogError(`[TaxonomyBridge] Failed to look up Entity Record Document "${documentID}": ${document.ErrorMessage}`);
            return null;
        }
        if (document.Results.length === 0) {
            LogError(`[TaxonomyBridge] Entity Record Document "${documentID}" for Content Item "${contentItemID}" was not found`);
            return null;
        }
        return document.Results[0];
    }
}

function normalizeTagWeight(weight: number | null | undefined): number {
    return typeof weight === 'number' && Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : DEFAULT_TAG_WEIGHT;
}
