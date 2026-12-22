/**
 * @fileoverview {@link WorkingRecordHydrator} — builds a working record from a persisted row. With the
 * committer, the only place the pipeline touches the database.
 *
 * @module @memberjunction/content-pipeline
 */

import { BaseEntity, CompositeKey, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    FieldConfidenceMap,
    WellKnownFields,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { GetEntityFieldMap, GetEntityName } from './EntityFieldMap.js';
import { ItemEntityResolver } from './ItemEntityResolver.js';
import { LookupNames } from './LookupNames.js';

/**
 * Columns republished into the `Pipeline` extension space. Gates and stages read them; nothing competes for
 * them on confidence, so they are not well-known fields.
 */
const PIPELINE_COLUMN_EXTENSIONS: readonly (readonly [string, string])[] = [
    ['ContentSourceID', 'contentSourceID'],
    ['ContentItemID', 'contentItemID'],
    ['DeleteStatus', 'deleteStatus'],
    ['EmbeddingStatus', 'embeddingStatus'],
    ['SummaryStatus', 'summaryStatus'],
    ['FileID', 'fileID'], // kept bytes, for a record whose URL no longer yields them (an archive member)
    ['ExtractorKey', 'extractorKey'],
    ['ExtractorKeyOverride', 'extractorKeyOverride'],
    ['VectorRecordID', 'vectorRecordID'], // the receipt Delete and a re-embed need
    ['DiscoverState', 'discoverState'], // where an unfinished walk of a source stopped
    ['SegmentTitle', 'segmentTitle'],
    ['Transcript', 'transcript'],
    ['Description', 'description'],
    ['SegmenterKey', 'segmenterKey'],
    ['ParentChunkID', 'parentChunkID'],
];

const PIPELINE_NUMERIC_COLUMN_EXTENSIONS: readonly (readonly [string, string])[] = [
    ['Sequence', 'sequence'],
    ['StartMs', 'startMs'],
    ['EndMs', 'endMs'],
    ['StartOffset', 'startOffset'],
    ['EndOffset', 'endOffset'],
    ['PageNumber', 'pageNumber'],
];

/** Builds working records from persisted rows. */
export class WorkingRecordHydrator {
    /** One for the hydrator's life, so a run's lookup misses refresh the metadata cache at most once. */
    private readonly lookupNames: LookupNames;

    constructor(
        private readonly provider: IMetadataProvider,
        private readonly contextUser: UserInfo,
    ) {
        this.lookupNames = new LookupNames(provider, contextUser);
    }

    public async Hydrate(entity: WorkingRecordEntity, recordID: string): Promise<WorkingRecord> {
        const entityObject = await this.provider.GetEntityObject<BaseEntity>(GetEntityName(entity), this.contextUser);
        if (!(await entityObject.InnerLoad(CompositeKey.FromID(recordID)))) { // first-pk-ok: MJ core content entity, single-column ID
            throw new Error(`${GetEntityName(entity)} record '${recordID}' could not be loaded for hydration`);
        }
        if (entity !== 'Content Item') {
            return this.ResolveLookupNames(this.FromEntity(entity, entityObject), entity, entityObject);
        }
        return this.hydrateItem(entityObject, recordID);
    }

    /**
     * A Content Item, read as the entity its source's items are ({@link ItemEntityResolver}) so stages see an
     * IS-A extension's fields. Loading the core row already finds and loads the item's extension row (MJ's
     * IS-A discovery links it as `ISAChild`), so that is used rather than loading it again. An item with no
     * extension row yet is read from the core row; the committer adds the extension row when it saves.
     */
    private async hydrateItem(core: BaseEntity, recordID: string): Promise<WorkingRecord> {
        const resolved = await new ItemEntityResolver(this.provider, this.contextUser).Resolve(this.readString(core, 'ContentSourceID'));
        const extension = resolved.IsExtension ? await this.extensionOf(core, resolved.EntityName, recordID) : null;
        const row = extension ?? core;
        const record = await this.ResolveLookupNames(this.FromEntity('Content Item', row), 'Content Item', row);
        record.SetExtension('Pipeline', 'itemEntity', resolved.EntityName);
        return record;
    }

    /** The item's row as `entityName`: the linked IS-A child when it is that entity, else a load; null when there is none. */
    private async extensionOf(core: BaseEntity, entityName: string, recordID: string): Promise<BaseEntity | null> {
        for (let child = core.ISAChild; child; child = child.ISAChild) {
            if (child.EntityInfo?.Name === entityName) {
                return child;
            }
        }
        const extension = await this.provider.GetEntityObject<BaseEntity>(entityName, this.contextUser);
        return (await extension.InnerLoad(CompositeKey.FromID(recordID))) ? extension : null; // first-pk-ok: shares the core item's single-column ID
    }

    /** Build a working record from an already-loaded row. */
    public FromEntity(entity: WorkingRecordEntity, entityObject: BaseEntity): WorkingRecord {
        const identity = new WorkingRecordIdentity(
            entity,
            this.readString(entityObject, 'URL') ?? '',
            this.readColumn(entityObject, 'ID') as string,
        );
        const record = new WorkingRecord(identity);
        for (const [column, key] of PIPELINE_COLUMN_EXTENSIONS) {
            const value = this.readString(entityObject, column);
            if (value !== null) {
                record.SetExtension('Pipeline', key, value);
            }
        }
        const lastDiscoveredAt = this.readDate(entityObject, 'LastDiscoveredAt');
        if (lastDiscoveredAt !== null) {
            record.SetExtension('Pipeline', 'lastDiscoveredAt', lastDiscoveredAt);
        }
        const lastSyncedAt = this.readDate(entityObject, 'LastSyncedAt');
        if (lastSyncedAt !== null) {
            record.SetExtension('Pipeline', 'lastSyncedAt', lastSyncedAt);
        }
        const updatedAt = this.readDate(entityObject, '__mj_UpdatedAt');
        if (updatedAt !== null) {
            record.SetExtension('Pipeline', 'hydratedUpdatedAt', updatedAt.getTime());
        }
        for (const [column, key] of PIPELINE_NUMERIC_COLUMN_EXTENSIONS) {
            const num = this.hasField(entityObject, column) ? this.readColumn(entityObject, column) : null;
            if (typeof num === 'number') {
                record.SetExtension('Pipeline', key, num);
            }
        }
        this.restoreFields(record, entity, entityObject);
        return record;
    }

    /** Restore each mapped well-known field with the confidence it was stored at (0 when none was recorded). */
    private restoreFields(record: WorkingRecord, entity: WorkingRecordEntity, entityObject: BaseEntity): void {
        const confidence = this.readConfidence(entityObject);
        const map = GetEntityFieldMap(entity);
        for (const field of WellKnownFields) {
            const mapping = map[field];
            if (!mapping) {
                continue;
            }
            const raw = this.readColumn(entityObject, mapping.Kind === 'Lookup' ? (mapping.ReadColumn ?? mapping.Column) : mapping.Column);
            if (raw === null || raw === undefined) {
                continue;
            }
            const stored = confidence[field];
            const value = mapping.Kind === 'Date' ? new Date(raw as string) : (raw as string);
            record.Restore(field, value, stored?.Score ?? 0, stored?.SetBy ?? 'Hydrate');
        }
    }

    /**
     * Fill each `Lookup` field the row's view could not give a name for, from the row's foreign key
     * ({@link LookupNames}). An IS-A extension's base view carries the inherited `ContentFileTypeID` and
     * `ContentTypeID` but not the parent view's joined `ContentFileType` / `ContentType` names, so without this
     * an extension's items reach every stage with no file type or content type (Segment's `Cleaners` map, Extract's
     * stored file type). A field the view already named is left as it is. Returns the record.
     */
    public async ResolveLookupNames(record: WorkingRecord, entity: WorkingRecordEntity, entityObject: BaseEntity): Promise<WorkingRecord> {
        const map = GetEntityFieldMap(entity);
        let confidence: FieldConfidenceMap | null = null;
        for (const field of WellKnownFields) {
            const mapping = map[field];
            if (mapping?.Kind !== 'Lookup' || !mapping.LookupEntity || record.Get(field) != null) {
                continue;
            }
            const id = this.readString(entityObject, mapping.Column);
            const name = id ? await this.lookupNames.Name(mapping.LookupEntity, id) : null;
            if (name) {
                confidence ??= this.readConfidence(entityObject);
                record.Restore(field, name, confidence[field]?.Score ?? 0, confidence[field]?.SetBy ?? 'Hydrate');
            }
        }
        return record;
    }

    /** The `FieldConfidence` column, keeping only well-formed entries; malformed JSON reads as empty. */
    private readConfidence(entityObject: BaseEntity): FieldConfidenceMap {
        const raw = this.readString(entityObject, 'FieldConfidence');
        let parsed: unknown;
        try {
            parsed = raw ? JSON.parse(raw) : null;
        } catch {
            return {};
        }
        const map: FieldConfidenceMap = {};
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return map;
        }
        for (const field of WellKnownFields) {
            const entry = (parsed as Record<string, { Score?: unknown; SetBy?: unknown } | undefined>)[field];
            if (typeof entry?.Score === 'number' && typeof entry.SetBy === 'string') {
                map[field] = { Score: entry.Score, SetBy: entry.SetBy };
            }
        }
        return map;
    }

    private hasField(entityObject: BaseEntity, column: string): boolean {
        return entityObject.Fields.some((f) => f.Name === column);
    }

    private readColumn(entityObject: BaseEntity, column: string): unknown {
        return (entityObject as unknown as Record<string, unknown>)[column];
    }

    private readString(entityObject: BaseEntity, column: string): string | null {
        const value = this.hasField(entityObject, column) ? this.readColumn(entityObject, column) : null;
        return typeof value === 'string' && value.length > 0 ? value : null;
    }

    private readDate(entityObject: BaseEntity, column: string): Date | null {
        const value = this.hasField(entityObject, column) ? this.readColumn(entityObject, column) : null;
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            return value;
        }
        if (typeof value === 'string' && value.length > 0) {
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
        }
        return null;
    }
}
