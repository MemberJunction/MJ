/**
 * @fileoverview Enrichment logic for search results.
 *
 * Adds entity icons, record names, and tags to search results.
 * Skippable for preview mode where speed is more important than enrichment.
 *
 * @module @memberjunction/search-engine
 */

import {
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    EntityRecordNameInput,
    CompositeKey,
    EntityInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { SearchResultItem } from './search.types';

/**
 * Enriches search results with entity icons, record names, and tags.
 * Also handles filtering of redundant Content Item results that originate
 * from entity-type content sources.
 */
export class SearchEnricher {
    /** Optional metadata provider; falls back to Metadata.Provider. */
    private _provider: IMetadataProvider | undefined;

    public set Provider(value: IMetadataProvider | undefined) {
        this._provider = value;
    }

    public get Provider(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Apply enrichment to search results: entity icons, entity display names, and
     * (unless `options.SkipNameEnrichment` is true) batched record name resolution.
     *
     * @param results - The search results to enrich (mutated in place)
     * @param contextUser - The user performing the search
     * @param options - Optional enrichment flags
     */
    public async Enrich(
        results: SearchResultItem[],
        contextUser: UserInfo,
        options?: { SkipNameEnrichment?: boolean; AudienceReaders?: readonly UserInfo[] }
    ): Promise<void> {
        if (results.length === 0) return;

        const md = this.Provider;
        this.addEntityMetadata(results, md);
        if (!options?.SkipNameEnrichment) {
            await this.resolveRecordNames(results, md, contextUser, options?.AudienceReaders);
        }
    }

    /**
     * Enrich results with tags from both TaggedItems and ContentItemTags entities.
     *
     * @param results - The search results to enrich (mutated in place)
     * @param contextUser - The user performing the search
     */
    public async EnrichWithTags(results: SearchResultItem[], contextUser: UserInfo): Promise<void> {
        if (results.length === 0) return;

        try {
            const contentItemResults = results.filter(r => r.EntityName === 'MJ: Content Items');
            const generalResults = results.filter(r => r.EntityName !== 'MJ: Content Items');

            await Promise.all([
                this.loadTaggedItemTags(generalResults, contextUser),
                this.loadContentItemTags(contentItemResults, contextUser)
            ]);
        } catch (error) {
            LogError(`SearchEnricher: Error enriching results with tags: ${error}`);
            // Non-fatal - results still usable without tags
        }
    }

    /**
     * Filter results to only include those with at least one tag matching the specified list.
     * Uses case-insensitive comparison.
     */
    public FilterByTags(results: SearchResultItem[], requiredTags: string[]): SearchResultItem[] {
        const lowerTags = new Set(requiredTags.map(t => t.toLowerCase()));
        return results.filter(r =>
            r.Tags.some(t => lowerTags.has(t.toLowerCase()))
        );
    }

    /**
     * Handles Content Item results by promoting entity-sourced content items to their
     * underlying entity records (Option B), or excluding redundant entity-sourced items,
     * while preserving genuine external unstructured content items (PDFs, URLs, Markdown files).
     *
     * When a content item originated from an Entity content source (or links to an
     * Entity Record Document):
     * 1. If its underlying entity record can be resolved, it is promoted to that target
     *    entity (EntityName, RecordID), carrying its score and snippet forward, and marked with
     *    `PromotedFromContentItemID` so the engine verifies the origin row and its lane bound
     *    rather than trusting the provider that found the content item.
     * 2. If it cannot be resolved, it is excluded to avoid surfacing detached internal items.
     *
     * Genuine external content items (ContentSourceType !== 'Entity') remain as 'MJ: Content Items'.
     *
     * @param results - All search results
     * @param contextUser - The user performing the search
     * @returns Processed results with entity-sourced content items promoted or excluded
     */
    public async ExcludeEntitySourcedContentItems(
        results: SearchResultItem[],
        contextUser: UserInfo
    ): Promise<SearchResultItem[]> {
        const contentItemResults = results.filter(r => r.EntityName === 'MJ: Content Items');
        if (contentItemResults.length === 0) return results;

        try {
            await KnowledgeHubMetadataEngine.Instance.Config(false, contextUser);
        } catch {
            // Non-fatal if KnowledgeHubMetadataEngine fails to load
        }
        const engine = KnowledgeHubMetadataEngine.Instance;

        const entitySourceType = engine.ContentSourceTypes?.find(st => st.Name === 'Entity');
        const entitySourceIDs = new Set(
            (engine.ContentSources ?? [])
                .filter(cs => entitySourceType && UUIDsEqual(cs.ContentSourceTypeID, entitySourceType.ID))
                .map(cs => cs.ID.toLowerCase())
        );

        // Map of ContentItemID -> { EntityName: string; RecordID: string }
        const resolvedEntityRecords = new Map<string, { EntityName: string; RecordID: string }>();
        const unpromotableItemIDs = new Set<string>();

        // Step 1: Check if RawMetadata on vector results already specifies Entity and RecordID,
        // or identifies an entity source. Non-Entity sources (such as Upload-sourced items) can
        // still carry an EntityRecordDocumentID and must keep the DB lookup whenever vector
        // metadata does not already settle the origin record.
        const itemsNeedingDbLookup: string[] = [];

        for (const r of contentItemResults) {
            let handled = false;
            if (r.RawMetadata) {
                try {
                    const meta = JSON.parse(r.RawMetadata) as Record<string, string>;
                    if (meta.Entity && meta.RecordID) {
                        resolvedEntityRecords.set(r.RecordID.toLowerCase(), {
                            EntityName: meta.Entity,
                            RecordID: meta.RecordID
                        });
                        handled = true;
                    } else if (meta.ContentSourceID && entitySourceIDs.has(meta.ContentSourceID.toLowerCase())) {
                        itemsNeedingDbLookup.push(r.RecordID);
                        handled = true;
                    }
                } catch {
                    // Ignore parse errors
                }
            }
            if (!handled && r.RecordID) {
                itemsNeedingDbLookup.push(r.RecordID);
            }
        }

        // Step 2: For items needing DB lookup, check MJ: Content Items and MJ: Entity Record Documents
        if (itemsNeedingDbLookup.length > 0) {
            try {
                const uniqueIDs = Array.from(new Set(itemsNeedingDbLookup)).map(id => `'${EscapeSQLString(id)}'`);
                const rv = new RunView();
                const contentItemsRes = await rv.RunView<{ ID: string; ContentSourceID: string; EntityRecordDocumentID: string | null }>({
                    EntityName: 'MJ: Content Items',
                    Fields: ['ID', 'ContentSourceID', 'EntityRecordDocumentID'],
                    ExtraFilter: `ID IN (${uniqueIDs.join(',')})`,
                    ResultType: 'simple'
                }, contextUser);

                if (contentItemsRes.Success && contentItemsRes.Results) {
                    const erdLookups: Array<{ itemID: string; erdID: string }> = [];
                    for (const ci of contentItemsRes.Results) {
                        const isEntitySource = ci.ContentSourceID && entitySourceIDs.has(ci.ContentSourceID.toLowerCase());
                        if (ci.EntityRecordDocumentID) {
                            erdLookups.push({ itemID: ci.ID.toLowerCase(), erdID: ci.EntityRecordDocumentID });
                        } else if (isEntitySource) {
                            unpromotableItemIDs.add(ci.ID.toLowerCase());
                        }
                    }

                    if (erdLookups.length > 0) {
                        const erdIDList = Array.from(new Set(erdLookups.map(l => `'${EscapeSQLString(l.erdID)}'`)));
                        const erdRes = await rv.RunView<{ ID: string; Entity: string; RecordID: string }>({
                            EntityName: 'MJ: Entity Record Documents',
                            Fields: ['ID', 'Entity', 'RecordID'],
                            ExtraFilter: `ID IN (${erdIDList.join(',')})`,
                            ResultType: 'simple'
                        }, contextUser);

                        if (erdRes.Success && erdRes.Results) {
                            const erdMap = new Map<string, { Entity: string; RecordID: string }>();
                            for (const erd of erdRes.Results) {
                                if (erd.Entity && erd.RecordID) {
                                    erdMap.set(erd.ID.toLowerCase(), { Entity: erd.Entity, RecordID: erd.RecordID });
                                }
                            }

                            for (const lookup of erdLookups) {
                                const target = erdMap.get(lookup.erdID.toLowerCase());
                                if (target) {
                                    resolvedEntityRecords.set(lookup.itemID, {
                                        EntityName: target.Entity,
                                        RecordID: target.RecordID
                                    });
                                } else {
                                    unpromotableItemIDs.add(lookup.itemID);
                                }
                            }
                        }
                    }
                }
            } catch (error) {
                LogError(`SearchEnricher: Failed to resolve entity-sourced content items: ${error}`);
            }
        }

        // Step 3: Promote resolved entity records, drop unpromotable entity-sourced items,
        // and preserve external unstructured content items
        const output: SearchResultItem[] = [];
        for (const r of results) {
            if (r.EntityName !== 'MJ: Content Items') {
                output.push(r);
                continue;
            }

            const recIdLower = r.RecordID.toLowerCase();
            const promotion = resolvedEntityRecords.get(recIdLower);
            if (promotion) {
                const entityInfo = this.Provider.EntityByName(promotion.EntityName);
                const entityDisplayName = entityInfo?.DisplayName || promotion.EntityName;
                output.push({
                    ...r,
                    ID: promotion.RecordID,
                    EntityName: promotion.EntityName,
                    EntityDisplayName: entityDisplayName,
                    RecordID: promotion.RecordID,
                    ResultType: 'entity-record',
                    Title: `${entityDisplayName} Record`,
                    EntityIcon: entityInfo?.Icon ?? undefined,
                    // The provider that found the content item never read this origin row, so the engine must
                    // not extend that provider's trust to it (see SearchResultItem.PromotedFromContentItemID).
                    PromotedFromContentItemID: r.RecordID
                });
            } else if (unpromotableItemIDs.has(recIdLower)) {
                continue;
            } else {
                output.push(r);
            }
        }

        return output;
    }

    // ────────────────────────────────────────────────────────────────
    // Private helpers
    // ────────────────────────────────────────────────────────────────

    /**
     * Add entity icons and display names for results that don't already have them.
     */
    private addEntityMetadata(results: SearchResultItem[], md: IMetadataProvider): void {
        for (const result of results) {
            const entity = md.EntityByName(result.EntityName);
            if (entity) {
                if (!result.EntityIcon && entity.Icon) {
                    result.EntityIcon = entity.Icon;
                }
                if (!result.EntityDisplayName) {
                    result.EntityDisplayName = entity.DisplayName || entity.Name;
                }
            } else if (!result.EntityDisplayName) {
                result.EntityDisplayName = result.EntityName;
            }
        }
    }

    /** Heuristic title columns checked when an entity has no IsNameField. */
    private static readonly FALLBACK_TITLE_FIELDS: readonly string[] = [
        'Name', 'Title', 'Subject', 'Label', 'DisplayName',
        'SenderName', 'DisplayLabel', 'AddressOrHandle', 'SenderAddress',
    ];

    /** Structured context columns used to title link/join entities (e.g. Space Items). */
    private static readonly FALLBACK_CONTEXT_FIELDS: readonly string[] = [
        'Folder', 'Space', 'Entity', 'Band',
    ];

    /** Heuristic snippet columns checked when hydrating results whose snippet is blank/generic. */
    private static readonly FALLBACK_SNIPPET_FIELDS: readonly string[] = [
        'Snippet', 'TriageSummary', 'Description', 'Summary',
        'BodyPlainText', 'Body', 'Content', 'Text', 'Notes',
    ];

    /** Maximum length of a hydrated fallback snippet. */
    private static readonly MAX_FALLBACK_SNIPPET_LENGTH = 200; // Matches VectorSearchProvider & EntitySearchProvider snippet cap

    /**
     * Resolve record names for results that don't already have them.
     * Vector results from enriched metadata should already have names;
     * this handles FTS, tag, entity, and nameless-entity results.
     */
    private async resolveRecordNames(
        results: SearchResultItem[],
        md: IMetadataProvider,
        contextUser: UserInfo,
        audienceReaders?: readonly UserInfo[]
    ): Promise<void> {
        const needsName = results.filter(r => this.isPlaceholderTitleOrName(r));
        if (needsName.length === 0) return;

        try {
            const indexedInputs = this.buildNameInputs(needsName, results, md);
            if (indexedInputs.length === 0) return;

            const names = await md.GetEntityRecordNames(
                indexedInputs.map(ir => ir.Input),
                contextUser
            );

            const unresolvedIndices: number[] = [];
            for (let i = 0; i < names.length; i++) {
                const resultIndex = indexedInputs[i].ResultIndex;
                const item = results[resultIndex];
                if (names[i]?.RecordName) {
                    item.RecordName = names[i].RecordName;
                    item.Title = names[i].RecordName;
                } else {
                    // Normalize BOTH Title and RecordName so the raw schema-qualified sentinel
                    // (`${EntityName} Record`) never leaks into dropdowns reading `RecordName || Title`.
                    const entityDisplayName = item.EntityDisplayName || item.EntityName;
                    const friendlyFallback = `${entityDisplayName} Record`;
                    if (item.Title === `${item.EntityName} Record` || !item.Title) {
                        item.Title = friendlyFallback;
                    }
                    if (item.RecordName === `${item.EntityName} Record`) {
                        item.RecordName = friendlyFallback;
                    }
                    unresolvedIndices.push(resultIndex);
                }
            }

            if (unresolvedIndices.length > 0) {
                const principals = audienceReaders && audienceReaders.length > 0
                    ? [contextUser, ...audienceReaders]
                    : [contextUser];
                await this.hydrateFallbackTitlesAndSnippets(results, unresolvedIndices, md, contextUser, principals);
            }
        } catch (error) {
            LogError(`SearchEnricher: Error resolving record names: ${error}`);
            // Non-fatal - results still usable without names
        }
    }

    /** True when a result's Title or RecordName is missing or still a placeholder sentinel. */
    private isPlaceholderTitleOrName(r: SearchResultItem): boolean {
        return !r.RecordName ||
            r.RecordName === `${r.EntityName} Record` ||
            (Boolean(r.EntityDisplayName) && r.RecordName === `${r.EntityDisplayName} Record`) ||
            r.Title === `${r.EntityName} Record` ||
            (Boolean(r.EntityDisplayName) && r.Title === `${r.EntityDisplayName} Record`);
    }

    /**
     * For entities without `IsNameField` (where `GetEntityRecordNames` returns null),
     * batch-reads a narrow set of display/snippet columns via `RunView` as `contextUser`
     * (strictly preserving RLS and FLS) and synthesizes a human-readable Title, RecordName,
     * and Snippet.
     */
    private async hydrateFallbackTitlesAndSnippets(
        results: SearchResultItem[],
        unresolvedIndices: number[],
        md: IMetadataProvider,
        contextUser: UserInfo,
        principals: readonly UserInfo[]
    ): Promise<void> {
        const byEntity = new Map<string, number[]>();
        for (const idx of unresolvedIndices) {
            const name = results[idx].EntityName;
            const list = byEntity.get(name) ?? [];
            list.push(idx);
            byEntity.set(name, list);
        }

        await Promise.all(Array.from(byEntity.entries()).map(([entityName, indices]) =>
            this.hydrateEntityFallbackRows(entityName, results, indices, md, contextUser, principals)
        ));
    }

    /** Hydrate fallback titles/snippets for one entity's unresolved result rows. */
    private async hydrateEntityFallbackRows(
        entityName: string,
        results: SearchResultItem[],
        indices: number[],
        md: IMetadataProvider,
        contextUser: UserInfo,
        principals: readonly UserInfo[]
    ): Promise<void> {
        const entity = md.EntityByName(entityName);
        if (!entity || !Array.isArray(entity.Fields) || entity.Fields.length === 0) {
            return;
        }
        // Only hydrate fallback columns for entities that declare NO IsNameField / NameField at all
        // (e.g. Inbox Threads/Messages, Space Items). If an entity DOES declare a name field and
        // GetEntityRecordNames returned empty, Field-Level Security may have withheld the name —
        // never substitute another column in its place (FLS24).
        if (entity.NameField || entity.Fields.some(f => f.IsNameField)) {
            return;
        }
        const pkFields = entity.PrimaryKeys ?? [];
        if (pkFields.length === 0) {
            return;
        }

        const candidateFields = this.selectHydrationFields(entity, pkFields.map(pk => pk.Name), principals);
        if (candidateFields.length <= pkFields.length) {
            return;
        }

        const whereClause = this.buildPrimaryKeyWhereClause(entity, results, indices);
        if (!whereClause) {
            return;
        }

        try {
            const rv = new RunView();
            const res = await rv.RunView<Record<string, unknown>>({
                EntityName: entity.Name,
                Fields: candidateFields,
                ExtraFilter: whereClause,
                ResultType: 'simple',
            }, contextUser);
            if (!res.Success || !res.Results?.length) {
                return;
            }
            this.applyHydratedRows(entity, results, indices, res.Results);
        } catch (error) {
            LogError(`SearchEnricher: Fallback hydration failed for "${entityName}": ${error}`);
        }
    }

    /**
     * Pick PK columns plus existing display/context/snippet fields on `entity`, excluding any
     * column denied by Field-Level Security to ANY principal in `[contextUser, ...audienceReaders]`.
     */
    private selectHydrationFields(
        entity: EntityInfo,
        pkNames: string[],
        principals: readonly UserInfo[]
    ): string[] {
        const deniedAcrossAudience = new Set<string>();
        if (typeof entity.GetEffectiveDeniedReadFields === 'function') {
            for (const principal of principals) {
                const denied = entity.GetEffectiveDeniedReadFields(principal);
                if (denied) {
                    for (const fieldName of denied) {
                        deniedAcrossAudience.add(fieldName.trim().toLowerCase());
                    }
                }
            }
        }

        const desired = new Set<string>([
            ...SearchEnricher.FALLBACK_TITLE_FIELDS,
            ...SearchEnricher.FALLBACK_CONTEXT_FIELDS,
            ...SearchEnricher.FALLBACK_SNIPPET_FIELDS,
        ].map(f => f.toLowerCase()));

        const selected = new Set<string>(pkNames);
        for (const field of entity.Fields) {
            const lower = field.Name.toLowerCase();
            if (desired.has(lower) && !deniedAcrossAudience.has(lower)) {
                selected.add(field.Name);
            }
        }
        return Array.from(selected);
    }

    /** Build a safe, deduplicated primary-key filter clause covering single and composite primary keys. */
    private buildPrimaryKeyWhereClause(
        entity: EntityInfo,
        results: SearchResultItem[],
        indices: number[]
    ): string {
        const clauses: string[] = [];
        const seen = new Set<string>();
        for (const idx of indices) {
            try {
                const key = CompositeKey.FromURLSegment(entity, results[idx].RecordID);
                if (key.KeyValuePairs.length === 0) continue;
                const clause = key.ToWhereClause();
                if (clause && !seen.has(clause)) {
                    seen.add(clause);
                    clauses.push(`(${clause})`);
                }
            } catch {
                // Skip malformed record IDs rather than aborting hydration for valid sibling hits
            }
        }
        return clauses.join(' OR ');
    }

    /** Match fetched rows back to their SearchResultItem and populate Title, RecordName, Snippet. */
    private applyHydratedRows(
        entity: EntityInfo,
        results: SearchResultItem[],
        indices: number[],
        rows: Record<string, unknown>[]
    ): void {
        const rowByKey = new Map<string, Record<string, unknown>>();
        for (const row of rows) {
            const key = CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment();
            if (key) {
                rowByKey.set(key.toLowerCase(), row);
            }
        }

        for (const idx of indices) {
            const item = results[idx];
            const row = rowByKey.get(item.RecordID.toLowerCase());
            if (!row) continue;

            const title = this.synthesizeFallbackTitle(row);
            if (title) {
                item.Title = title;
                item.RecordName = title;
            }
            if (this.isGenericOrEmptySnippet(item.Snippet)) {
                const snippet = this.synthesizeFallbackSnippet(row, title ?? item.Title);
                if (snippet) {
                    item.Snippet = snippet;
                }
            }
        }
    }

    /** Synthesize a clean title from heuristic title fields or structured link context fields. */
    private synthesizeFallbackTitle(row: Record<string, unknown>): string | null {
        for (const field of SearchEnricher.FALLBACK_TITLE_FIELDS) {
            const raw = row[field];
            if (typeof raw === 'string' && raw.trim().length > 0) {
                return raw.trim();
            }
        }
        const contextParts: string[] = [];
        for (const field of SearchEnricher.FALLBACK_CONTEXT_FIELDS) {
            const raw = row[field];
            if (typeof raw === 'string' && raw.trim().length > 0 && !contextParts.includes(raw.trim())) {
                contextParts.push(raw.trim());
            }
            if (contextParts.length >= 2) break;
        }
        return contextParts.length > 0 ? contextParts.join(' · ') : null;
    }

    /** Synthesize a clean snippet from heuristic snippet fields or structured context fields. */
    private synthesizeFallbackSnippet(row: Record<string, unknown>, title: string): string | null {
        for (const field of SearchEnricher.FALLBACK_SNIPPET_FIELDS) {
            const raw = row[field];
            if (typeof raw === 'string') {
                const collapsed = raw.replace(/\s+/g, ' ').trim();
                if (collapsed.length > 0 && collapsed.toLowerCase() !== title.toLowerCase()) {
                    const max = SearchEnricher.MAX_FALLBACK_SNIPPET_LENGTH;
                    return collapsed.length > max ? collapsed.substring(0, max) + '...' : collapsed;
                }
            }
        }
        const extraParts: string[] = [];
        for (const field of SearchEnricher.FALLBACK_CONTEXT_FIELDS) {
            const raw = row[field];
            if (typeof raw === 'string' && raw.trim().length > 0 && !title.includes(raw.trim())) {
                extraParts.push(raw.trim());
            }
        }
        return extraParts.length > 0 ? extraParts.join(' · ') : null;
    }

    /** True when a snippet is empty or one of the generic placeholder strings. */
    private isGenericOrEmptySnippet(snippet: string | undefined): boolean {
        if (!snippet || snippet.trim().length === 0) return true;
        const trimmed = snippet.trim();
        return trimmed.startsWith('Matched from index ') || trimmed.startsWith('Matched in ');
    }

    /**
     * Build EntityRecordNameInput entries for batch name resolution.
     */
    private buildNameInputs(
        needsName: SearchResultItem[],
        allResults: SearchResultItem[],
        md: IMetadataProvider
    ): { ResultIndex: number; Input: EntityRecordNameInput }[] {
        const indexed: { ResultIndex: number; Input: EntityRecordNameInput }[] = [];

        for (const r of needsName) {
            const resultIndex = allResults.indexOf(r);
            const entity = md.EntityByName(r.EntityName);
            if (!entity) continue;

            const key = new CompositeKey();
            key.LoadFromURLSegment(entity, r.RecordID);

            const input = new EntityRecordNameInput();
            input.EntityName = r.EntityName;
            input.CompositeKey = key;
            indexed.push({ ResultIndex: resultIndex, Input: input });
        }

        return indexed;
    }

    /**
     * Load tags from the TaggedItems entity for non-Content-Item results.
     */
    private async loadTaggedItemTags(
        results: SearchResultItem[],
        contextUser: UserInfo
    ): Promise<void> {
        if (results.length === 0) return;

        const md = this.Provider;
        const entityIdMap = new Map<string, string>();
        for (const r of results) {
            if (!entityIdMap.has(r.EntityName)) {
                const entityInfo = md.EntityByName(r.EntityName);
                if (entityInfo) {
                    entityIdMap.set(r.EntityName, entityInfo.ID);
                }
            }
        }
        if (entityIdMap.size === 0) return;

        const conditions: string[] = [];
        for (const r of results) {
            const entityID = entityIdMap.get(r.EntityName);
            if (!entityID) continue;
            conditions.push(`(EntityID='${entityID}' AND RecordID='${r.RecordID}')`);
        }
        if (conditions.length === 0) return;

        const rv = new RunView();
        const tagResult = await rv.RunView<{ EntityID: string; RecordID: string; Tag: string }>({
            EntityName: 'MJ: Tagged Items',
            ExtraFilter: conditions.join(' OR '),
            Fields: ['EntityID', 'RecordID', 'Tag'],
            ResultType: 'simple'
        }, contextUser);

        if (!tagResult.Success) return;

        const tagMap = new Map<string, string[]>();
        for (const ti of tagResult.Results) {
            const key = `${ti.EntityID}::${ti.RecordID}`;
            const tags = tagMap.get(key) ?? [];
            tags.push(ti.Tag);
            tagMap.set(key, tags);
        }

        for (const r of results) {
            const entityID = entityIdMap.get(r.EntityName);
            if (!entityID) continue;
            const key = `${entityID}::${r.RecordID}`;
            r.Tags = tagMap.get(key) ?? [];
        }
    }

    /**
     * Load tags from the ContentItemTag entity for Content Item results.
     */
    private async loadContentItemTags(
        results: SearchResultItem[],
        contextUser: UserInfo
    ): Promise<void> {
        if (results.length === 0) return;

        const recordIDs = results.map(r => `'${r.RecordID}'`);
        const rv = new RunView();
        const tagResult = await rv.RunView<{ ItemID: string; Tag: string }>({
            EntityName: 'MJ: Content Item Tags',
            ExtraFilter: `ItemID IN (${recordIDs.join(',')})`,
            Fields: ['ItemID', 'Tag'],
            ResultType: 'simple'
        }, contextUser);

        if (!tagResult.Success) return;

        const tagMap = new Map<string, string[]>();
        for (const ti of tagResult.Results) {
            const tags = tagMap.get(ti.ItemID) ?? [];
            tags.push(ti.Tag);
            tagMap.set(ti.ItemID, tags);
        }

        for (const r of results) {
            r.Tags = tagMap.get(r.RecordID) ?? tagMap.get(r.RecordID.toLowerCase()) ?? [];
        }
    }
}
