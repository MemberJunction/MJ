import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass, MJGlobal, MJEventType, EscapeSQLString } from '@memberjunction/global';
import {
    RunView, Metadata, LogStatus, LogError, UserInfo, EntityInfo,
    CompositeKey, BaseEntity, BaseEntityEvent, IMetadataProvider, DatabaseProviderBase,
    IsKeysetPaginationOrderableType
} from '@memberjunction/core';
import { MJRecordGeoCodeEntity } from '@memberjunction/core-entities';
import { GeoCodeSyncService, ExistingGeoCodeInfo } from '@memberjunction/geo-core';
import { GetDialect, SQLDialect } from '@memberjunction/sql-dialect';

/**
 * Console progress context threaded into {@link ScheduledGeocodingAction.geocodeBatch}
 * so that per-batch log lines read as one continuous, cumulative stream across
 * every page of a group (entity) rather than resetting to `1/N` each page.
 */
type BatchProgress = {
    /** Display label for the group, e.g. the entity name. */
    Label: string;
    /** Denominator: total records in scope for this group (0 = unknown → rendered as `?`). */
    Total: number;
    /** Records already processed for this group before the current call — anchors the cumulative range. */
    Offset: number;
    /** 1-based page number, shown in parens. Omitted for single-page groups. */
    Page?: number;
};

/**
 * Scheduled geocoding maintenance action that handles three tasks:
 *
 * 1. **Missing records** — Finds records in geo-enabled entities that have
 *    non-null geo fields but no RecordGeoCode row, and geocodes them.
 * 2. **Failed retries** — Retries RecordGeoCode rows with Status='failed'
 *    up to a configurable max retry count.
 * 3. **Orphan cleanup** — Removes RecordGeoCode rows whose source entity
 *    record no longer exists.
 *
 * ## Parameters
 * - **BatchSize** (default 10) — Number of records to geocode **concurrently**
 *   in each parallel batch. Controls API rate pressure. Google Geocoding API
 *   allows 50 QPS, so 10 is conservative and leaves headroom.
 * - **MaxTotalRecords** (default 50,000) — Safety cap on the total number of
 *   records processed in a single run. Prevents unbounded memory growth in
 *   extreme cases. Override via scheduled job parameters. Logs a warning when
 *   the limit is reached so operators know remaining records exist for the
 *   next run. Also acts as a coarse per-run quota guard for free-tier API
 *   plans (e.g. set to 2400 to stay under Geocod.io's daily 2,500 free cap).
 * - **MaxRetries** (default 5) — Maximum retry count for failed geocoding
 *   attempts before a record is considered permanently failed.
 * - **GeocodingProvider** (optional) — Name of the geocoding provider to use
 *   for this run: `'google'`, `'geocodio'`, or `'here'`. Overrides the
 *   `apiIntegrations.geocoding.defaultProvider` config setting. When omitted,
 *   falls back to config; when neither is set, the first configured provider
 *   is chosen in priority order: geocodio → here → google.
 *
 * ## Cache Invalidation
 * After geocoding each record, the action loads the parent entity record
 * and fires a synthetic BaseEntity 'save' event so that any cached RunView
 * results containing stale lat/lng (from the RecordGeoCode JOIN) are
 * invalidated. This ensures the server cache stays consistent.
 *
 * Designed to run on a schedule (every few hours) as a safety net for records
 * that bypass BaseEntity.Save() (bulk SQL imports, direct DB operations).
 */
@RegisterClass(BaseAction, 'Scheduled Geocoding')
export class ScheduledGeocodingAction extends BaseAction {
    private static readonly DEFAULT_MAX_RETRIES = 5;
    private static readonly DEFAULT_BATCH_SIZE = 10;
    /** Safety default: cap total records per run to prevent unbounded memory growth in extreme cases. */
    private static readonly DEFAULT_MAX_TOTAL = 50_000;
    /** Page size for RunView pagination — controls how many BaseEntity objects exist simultaneously. */
    private static readonly PAGE_SIZE = 500;
    /** Indentation prefix for child log lines nested under a group/entity header. */
    private static readonly INDENT = '   ';

    /**
     * Geocoding provider name in effect for the current run. Set at the top of
     * InternalRunAction from the 'GeocodingProvider' action parameter and read
     * by geocodeAndInvalidate() when calling SyncIfChanged. Null = let the
     * registry pick the default (config or priority order).
     *
     * Stored on the instance rather than plumbed through every intermediate
     * method because BaseAction instances are created per-invocation in the
     * MJ Actions runner, so cross-call leakage isn't a concern.
     */
    private currentGeocodingProvider: string | null = null;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const contextUser = params.ContextUser;
        if (!contextUser) {
            return { Success: false, ResultCode: 'MISSING_USER', Message: 'ScheduledGeocodingAction requires a context user' };
        }

        const maxRetries = this.getNumericParam(params, 'MaxRetries', ScheduledGeocodingAction.DEFAULT_MAX_RETRIES);
        const batchSize = this.getNumericParam(params, 'BatchSize', ScheduledGeocodingAction.DEFAULT_BATCH_SIZE);
        const maxTotal = this.getNumericParam(params, 'MaxTotalRecords', ScheduledGeocodingAction.DEFAULT_MAX_TOTAL);
        const geocodingProvider = this.getStringParam(params, 'GeocodingProvider');
        this.currentGeocodingProvider = geocodingProvider ?? null;

        LogStatus(`🌍 Scheduled Geocoding — starting (batch ${batchSize} · max ${this.fmt(maxTotal)} · provider ${geocodingProvider ?? 'config-default'})`);

        const stats = { MissingProcessed: 0, MissingSuccess: 0, RetriesProcessed: 0, RetriesSuccess: 0, OrphansRemoved: 0 };

        // Step 1: Find and geocode missing records
        const missingStats = await this.processMissingRecords(contextUser, batchSize, maxTotal, params.Provider);
        stats.MissingProcessed = missingStats.Processed;
        stats.MissingSuccess = missingStats.Success;

        // Step 2: Retry failed geocoding attempts
        const retryMaxTotal = Math.max(0, maxTotal - stats.MissingProcessed);
        const retryStats = await this.processFailedRetries(contextUser, maxRetries, batchSize, retryMaxTotal, params.Provider);
        stats.RetriesProcessed = retryStats.Processed;
        stats.RetriesSuccess = retryStats.Success;

        // Step 3: Clean up orphaned RecordGeoCode rows
        stats.OrphansRemoved = await this.cleanupOrphanedRecords(contextUser, batchSize, params.Provider);

        const totalRecordsProcessed = stats.MissingProcessed + stats.RetriesProcessed;
        if (totalRecordsProcessed >= maxTotal) {
            LogStatus(`⚠️  MaxTotal limit (${this.fmt(maxTotal)}) reached — remaining records will be picked up on the next run.`);
        }

        LogStatus(`🏁 Scheduled Geocoding — complete · missing ${this.fmt(stats.MissingProcessed)} (${this.fmt(stats.MissingSuccess)} ✓) · retries ${this.fmt(stats.RetriesProcessed)} (${this.fmt(stats.RetriesSuccess)} ✓) · orphans ${this.fmt(stats.OrphansRemoved)} removed`);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: JSON.stringify(stats)
        };
    }

    // ================================================================
    // Step 1: Process missing RecordGeoCode rows
    // ================================================================

    /**
     * Find records in geo-enabled entities that have no RecordGeoCode row
     * and geocode them. Processes ALL missing records (or up to maxTotal),
     * geocoding in parallel batches of batchSize.
     */
    private async processMissingRecords(
        contextUser: UserInfo,
        batchSize: number,
        maxTotal: number,
        provider?: IMetadataProvider
    ): Promise<{ Processed: number; Success: number }> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const geoEntities = md.Entities.filter(e => e.SupportsGeoCoding);
        let totalProcessed = 0;
        let totalSuccess = 0;

        for (const entityInfo of geoEntities) {
            if (totalProcessed >= maxTotal) break;

            const remaining = maxTotal - totalProcessed;
            const entityStats = await this.processMissingForEntity(entityInfo, contextUser, batchSize, remaining);
            totalProcessed += entityStats.Processed;
            totalSuccess += entityStats.Success;
        }

        if (totalProcessed > 0) {
            LogStatus(`✅ Missing-record geocoding complete — ${this.fmt(totalProcessed)} processed, ${this.fmt(totalSuccess)} geocoded`);
        }

        return { Processed: totalProcessed, Success: totalSuccess };
    }

    /**
     * Process all missing RecordGeoCode rows for a single entity using pagination.
     *
     * Instead of loading ALL entity records into memory at once (which causes OOM
     * with 50k+ records), this fetches pages of PAGE_SIZE records, processes each
     * page, then releases references so previous pages can be GC'd.
     *
     * Also loads all existing RecordGeoCode rows for this entity into a lightweight
     * Map upfront (ExistingGeoCodeInfo — ~5 small fields per row, ~15MB for 50k rows)
     * to eliminate the N+1 per-record FindExistingGeoCode SQL query.
     */
    private async processMissingForEntity(
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        batchSize: number,
        maxRows: number
    ): Promise<{ Processed: number; Success: number }> {
        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: keyset seek column — used only when canUseKeyset (PrimaryKeys.length === 1) below; composite keys take the offset path
        if (!pkField) return { Processed: 0, Success: 0 };

        // Keyset pagination requires a single-column PK. For composite-PK entities, the action
        // falls back to OFFSET-based pagination (slower on deep pages but correct).
        const canUseKeyset = entityInfo.PrimaryKeys.length === 1 && IsKeysetPaginationOrderableType(pkField.Type);

        const geoFields = this.getGeoAddressFields(entityInfo);
        if (geoFields.length === 0) return { Processed: 0, Success: 0 };

        try {
            // Bulk load: lightweight map of all existing RecordGeoCode rows for this entity.
            // Used both for filtering (which records are missing) and passed through to
            // GeoCodeSyncService to eliminate per-record SQL queries.
            const existingMap = await this.loadExistingGeoCodesMap(entityInfo, contextUser);

            const nonNullConditions = geoFields.map(f => `${f.Name} IS NOT NULL`).join(' OR ');
            let totalProcessed = 0;
            let totalSuccess = 0;
            let pageOffset = 0;             // OFFSET-mode (composite-PK fallback)
            let lastSeenKey: CompositeKey | undefined; // keyset mode
            let pageNumber = 0;             // 1-based, shown in batch lines
            let candidateTotal = 0;         // denominator: records with address data (from page-1 TotalRowCount)
            let headerLogged = false;       // emit the entity header lazily, only when there's work to do

            // Paginate through entity records to avoid loading all into memory at once.
            // Keyset pagination keeps each page O(log N) regardless of depth — a critical
            // win when the entity has millions of rows. See guides/KEYSET_PAGINATION_GUIDE.md.
            while (totalProcessed < maxRows) {
                pageNumber++;
                const pageResult = canUseKeyset
                    ? await this.loadEntityPageKeyset(entityInfo.Name, pkField.Name, nonNullConditions, lastSeenKey, contextUser)
                    : await this.loadEntityPageOffset(entityInfo, nonNullConditions, pageOffset, contextUser);

                if (!pageResult.Success || pageResult.Results.length === 0) break;

                // TotalRowCount reports the full count matching the filter regardless of the
                // keyset seek predicate / page offset, so the first page gives us a stable denominator.
                if (candidateTotal === 0) candidateTotal = pageResult.TotalRowCount;

                const pageEntities = pageResult.Results;

                // Filter to records missing geocodes (not in existingMap for any LocationType)
                // A record is "missing" if it has no existing geocode row at all.
                // Check for 'Primary' since that's the only LocationType currently generated.
                // The lookup matches the RecordID case-insensitively for GUID keys — SQL Server hands
                // this page back upper case while save-time rows are lower case (MJ#7316).
                const missingRecords = pageEntities.filter(
                    entity => !GeoCodeSyncService.HasExistingGeoCode(existingMap, entity, 'Primary')
                );

                if (missingRecords.length > 0) {
                    if (!headerLogged) {
                        this.logEntityHeader(entityInfo, candidateTotal);
                        headerLogged = true;
                    }
                    const budget = maxRows - totalProcessed;
                    const toProcess = missingRecords.slice(0, budget);
                    const stats = await this.geocodeBatch(toProcess, entityInfo, contextUser, batchSize, existingMap, {
                        Label: entityInfo.Name,
                        Total: candidateTotal,
                        Offset: totalProcessed,
                        Page: pageNumber
                    });
                    totalProcessed += stats.Processed;
                    totalSuccess += stats.Success;
                }

                // If this page was smaller than PAGE_SIZE, we've exhausted the entity
                if (pageEntities.length < ScheduledGeocodingAction.PAGE_SIZE) break;

                if (canUseKeyset) {
                    // Advance the seek cursor to the last record's PK on this page
                    const lastRecord = pageEntities[pageEntities.length - 1];
                    const lastValue = (lastRecord as unknown as Record<string, unknown>)[pkField.Name];
                    if (lastValue == null) break;
                    lastSeenKey = CompositeKey.FromKeyValuePair(pkField.Name, lastValue);
                } else {
                    pageOffset += ScheduledGeocodingAction.PAGE_SIZE;
                }
            }

            if (headerLogged) {
                this.logEntityComplete(entityInfo, totalProcessed, totalSuccess, candidateTotal);
            }

            return { Processed: totalProcessed, Success: totalSuccess };
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`ScheduledGeocodingAction: Error querying missing records for ${entityInfo.Name}: ${msg}`);
            return { Processed: 0, Success: 0 };
        }
    }

    /**
     * Load a single page of entity records using **keyset (seek) pagination**.
     *
     * Each page costs O(log N) regardless of depth because the server resolves
     * `WHERE pk > @lastSeen ORDER BY pk LIMIT N` as a clustered-index seek — the
     * deeper-page slowdown of OFFSET-based pagination doesn't apply.
     *
     * On the first page, `lastSeenKey` is undefined and the query reduces to
     * `WHERE (filter) ORDER BY pk LIMIT N`.
     */
    private async loadEntityPageKeyset(
        entityName: string,
        pkColumnName: string,
        nonNullFilter: string,
        lastSeenKey: CompositeKey | undefined,
        contextUser: UserInfo
    ): Promise<{ Success: boolean; Results: BaseEntity[]; TotalRowCount: number }> {
        const rv = new RunView();
        const result = await rv.RunView({
            EntityName: entityName,
            ExtraFilter: `(${nonNullFilter})`,
            OrderBy: pkColumnName,
            MaxRows: ScheduledGeocodingAction.PAGE_SIZE,
            AfterKey: lastSeenKey,
            BypassCache: true,
            ResultType: 'entity_object'
        }, contextUser);

        return {
            Success: result.Success,
            Results: result.Success ? (result.Results as unknown as BaseEntity[]) : [],
            TotalRowCount: result.Success ? result.TotalRowCount : 0
        };
    }

    /**
     * Load a single page using OFFSET-based pagination — the fallback path for entities
     * with composite primary keys. Slower on deep pages but correctness is preserved.
     */
    private async loadEntityPageOffset(
        entityInfo: EntityInfo,
        nonNullFilter: string,
        offset: number,
        contextUser: UserInfo
    ): Promise<{ Success: boolean; Results: BaseEntity[]; TotalRowCount: number }> {
        const rv = new RunView();
        const result = await rv.RunView({
            EntityName: entityInfo.Name,
            ExtraFilter: `(${nonNullFilter})`,
            // Stable paging order over the entity's real key column(s) — this path serves composite-PK entities, which have no 'ID'.
            OrderBy: entityInfo.PrimaryKeys.map(pk => pk.Name).join(', '),
            MaxRows: ScheduledGeocodingAction.PAGE_SIZE,
            StartRow: offset + 1,  // RunView StartRow is 1-based
            BypassCache: true,
            ResultType: 'entity_object'
        }, contextUser);

        return {
            Success: result.Success,
            Results: result.Success ? (result.Results as unknown as BaseEntity[]) : [],
            TotalRowCount: result.Success ? result.TotalRowCount : 0
        };
    }

    // ================================================================
    // Step 2: Retry failed geocoding attempts
    // ================================================================

    /**
     * Retry failed geocoding attempts using pagination.
     * Loads pages of failed RecordGeoCode rows, then loads source entity records
     * and re-runs GeoCodeSyncService. Processes up to maxTotal records.
     */
    private async processFailedRetries(
        contextUser: UserInfo,
        maxRetries: number,
        batchSize: number,
        maxTotal: number,
        provider?: IMetadataProvider
    ): Promise<{ Processed: number; Success: number }> {
        if (maxTotal <= 0) return { Processed: 0, Success: 0 };

        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const rv = new RunView();
        let totalProcessed = 0;
        let totalSuccess = 0;
        let pageOffset = 0;
        let retryTotal = 0;   // denominator: total failed-and-retriable rows (from page-1 TotalRowCount)

        while (totalProcessed < maxTotal) {
            const pageResult = await rv.RunView<MJRecordGeoCodeEntity>({
                EntityName: 'MJ: Record Geo Codes',
                ExtraFilter: `Status='failed' AND RetryCount < ${maxRetries}`,
                OrderBy: 'RetryCount ASC, GeocodedAt ASC',
                MaxRows: ScheduledGeocodingAction.PAGE_SIZE,
                StartRow: pageOffset + 1,
                BypassCache: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (!pageResult.Success || pageResult.Results.length === 0) break;

            const budget = maxTotal - totalProcessed;
            const records = pageResult.Results.slice(0, budget);

            if (totalProcessed === 0) {
                retryTotal = Math.min(pageResult.TotalRowCount, maxTotal);
                LogStatus(`🔁 Retrying failed geocodes — ${this.fmt(retryTotal)} pending`);
            }

            // Group by entity for efficient processing
            const byEntity = new Map<string, MJRecordGeoCodeEntity[]>();
            for (const geoRecord of records) {
                const key = geoRecord.EntityID;
                let arr = byEntity.get(key);
                if (!arr) {
                    arr = [];
                    byEntity.set(key, arr);
                }
                arr.push(geoRecord);
            }

            for (const [entityId, geoRecords] of byEntity) {
                const entityInfo = md.EntityByID(entityId);
                if (!entityInfo) continue;

                const entities = await this.loadSourceEntities(geoRecords, entityInfo, contextUser, provider);
                if (entities.length === 0) continue;

                const stats = await this.geocodeBatch(entities, entityInfo, contextUser, batchSize, undefined, {
                    Label: entityInfo.Name,
                    Total: retryTotal,
                    Offset: totalProcessed
                });
                totalProcessed += stats.Processed;
                totalSuccess += stats.Success;
            }

            if (pageResult.Results.length < ScheduledGeocodingAction.PAGE_SIZE) break;
            pageOffset += ScheduledGeocodingAction.PAGE_SIZE;
        }

        return { Processed: totalProcessed, Success: totalSuccess };
    }

    /**
     * Load source entity records for a set of RecordGeoCode rows.
     * Skips records whose source entity no longer exists.
     */
    private async loadSourceEntities(
        geoRecords: MJRecordGeoCodeEntity[],
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<BaseEntity[]> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const entities: BaseEntity[] = [];

        for (const geoRecord of geoRecords) {
            try {
                const entity = await md.GetEntityObject(entityInfo.Name, contextUser);
                // Geocoded entities are arbitrary — the rest of this action already keys by FirstPrimaryKey.
                const pk = CompositeKey.FromURLSegment(entityInfo, geoRecord.RecordID);
                const loaded = await entity.InnerLoad(pk);
                if (loaded) {
                    entities.push(entity);
                }
            } catch {
                // Source record doesn't exist or can't be loaded — skip
            }
        }

        return entities;
    }

    // ================================================================
    // Step 3: Orphan cleanup
    // ================================================================

    /**
     * Remove RecordGeoCode rows whose source entity record no longer exists.
     * Processes one entity at a time, paginating orphan queries to avoid loading
     * all orphan rows into memory simultaneously.
     */
    private async cleanupOrphanedRecords(
        contextUser: UserInfo,
        batchSize: number,
        provider?: IMetadataProvider
    ): Promise<number> {
        const rv = new RunView();
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        // Resolve the dialect for the active provider once — the orphan filter
        // is built per-entity but the dialect (SQL Server vs PostgreSQL) is
        // bound to the provider, not the entity, so deriving it here keeps
        // the per-entity loop dialect-agnostic.
        const platformKey = (md as unknown as DatabaseProviderBase).PlatformKey ?? 'sqlserver';
        const dialect = GetDialect(platformKey);
        let totalRemoved = 0;

        const entityIds = await this.loadGeoCodedEntityIds(contextUser, rv, md.Entities.length);
        if (!entityIds) return 0;

        for (const entityId of entityIds) {
            try {
                const entityInfo = md.EntityByID(entityId);
                if (!entityInfo) continue;

                if (entityInfo.PrimaryKeys.length === 0) continue;

                const entityRemoved = await this.cleanupOrphansForEntity(
                    entityId, entityInfo, contextUser, batchSize, rv, dialect
                );
                totalRemoved += entityRemoved;
            } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(`ScheduledGeocodingAction: Orphan cleanup error for entity ${entityId}: ${msg}`);
            }
        }

        return totalRemoved;
    }

    /**
     * The distinct EntityIDs that have RecordGeoCode rows, read one per query: the first EntityID
     * after the last one found (`ORDER BY EntityID`, one row). Each read is an index seek on the
     * unique key that leads with EntityID, so the cost is one tiny query per entity — not a read of
     * every geocode row.
     *
     * The earlier single read of every row (`Fields: ['EntityID'], IgnoreMaxRows: true`) is what ran
     * MJAPI out of heap (MJ#7316): on the server a cacheable RunView widens `Fields` to every column
     * so it can cache the result, so it loaded every full row (~400 MB for ~330k rows) to find a few
     * IDs. `BypassCache` keeps each read narrow.
     *
     * @param maxEntities upper bound on distinct EntityIDs (EntityID is a foreign key to Entity), so a
     *   read that never advances cannot loop forever.
     * @returns the IDs, or null after logging when a read fails or the bound is reached.
     */
    private async loadGeoCodedEntityIds(contextUser: UserInfo, rv: RunView, maxEntities: number): Promise<string[] | null> {
        const ids: string[] = [];
        for (let read = 0; read <= maxEntities; read++) {
            const last = ids[ids.length - 1];
            const result = await rv.RunView<{ EntityID: string }>({
                EntityName: 'MJ: Record Geo Codes',
                Fields: ['EntityID'],
                ExtraFilter: last ? `EntityID > '${EscapeSQLString(last)}'` : '',
                OrderBy: 'EntityID',
                MaxRows: 1,
                SkipTotalRowCount: true, // the count would scan every row after the seek
                ResultType: 'simple',
                BypassCache: true
            }, contextUser);
            if (!result.Success) {
                LogError(`ScheduledGeocodingAction: could not list the entities that have geocode rows, orphan cleanup skipped: ${result.ErrorMessage}`);
                return null;
            }
            if (result.Results.length === 0) return ids;
            ids.push(result.Results[0].EntityID);
        }
        LogError(`ScheduledGeocodingAction: found more entities with geocode rows than the ${maxEntities} entities in metadata, orphan cleanup skipped`);
        return null;
    }

    /**
     * Paginated orphan cleanup for a single entity. Fetches pages of orphan rows,
     * deletes them, then fetches the next page. Since deleted rows disappear from
     * subsequent queries, we always fetch from offset 0.
     */
    private async cleanupOrphansForEntity(
        entityId: string,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        batchSize: number,
        rv: RunView,
        dialect: SQLDialect
    ): Promise<number> {
        let entityRemoved = 0;
        const sourceRef = dialect.QuoteSchema(entityInfo.SchemaName, entityInfo.BaseView);
        // RecordID is the bare key value for a single-column key and the values joined with '||' for a
        // composite key (GeoCodeSyncService.BuildRecordID). Rebuild that exact string from the source
        // row so the NOT EXISTS probe matches every key shape — probing only the first column would
        // match nothing on a composite key and delete every geocode row for the entity.
        const pkAsString = this.BuildRecordIdExpression(entityInfo, 'src', dialect);
        const entityIdLit = dialect.QuoteStringLiteral(entityId);
        const orphanFilter = `EntityID = ${entityIdLit} AND NOT EXISTS (SELECT 1 FROM ${sourceRef} src WHERE ${pkAsString} = RecordID)`;

        // Paginate: fetch a page, delete it, repeat. Since we're deleting rows,
        // always query from the start — deleted rows won't appear again.
        let hasMore = true;
        while (hasMore) {
            const orphanResult = await rv.RunView<MJRecordGeoCodeEntity>({
                EntityName: 'MJ: Record Geo Codes',
                ExtraFilter: orphanFilter,
                MaxRows: ScheduledGeocodingAction.PAGE_SIZE,
                BypassCache: true,
                ResultType: 'entity_object'
            }, contextUser);

            if (!orphanResult.Success || orphanResult.Results.length === 0) break;

            const orphans = orphanResult.Results;
            for (let i = 0; i < orphans.length; i += batchSize) {
                const batch = orphans.slice(i, i + batchSize);
                const results = await Promise.allSettled(batch.map(o => o.Delete()));
                entityRemoved += results.filter(r => r.status === 'fulfilled' && r.value).length;
            }

            // If we got fewer than PAGE_SIZE, we've exhausted the orphans
            hasMore = orphans.length >= ScheduledGeocodingAction.PAGE_SIZE;
        }

        if (entityRemoved > 0) {
            LogStatus(`🧹 ${entityInfo.Name} — removed ${this.fmt(entityRemoved)} orphaned geo records`);
        }
        return entityRemoved;
    }

    // ================================================================
    // Core: parallel batch geocoding with cache invalidation
    // ================================================================

    /**
     * Geocode a list of entity records in parallel batches, then fire cache
     * invalidation events for each successfully geocoded record.
     *
     * For each record in the batch:
     * 1. Run GeoCodeSyncService.Sync to geocode and update RecordGeoCode
     * 2. Fire a synthetic BaseEntity 'save' event with the loaded entity so that
     *    LocalCacheManager invalidates any cached RunView results containing stale
     *    lat/lng from the RecordGeoCode JOIN
     *
     * @param entities - Pre-loaded BaseEntity instances to geocode
     * @param entityInfo - Entity metadata
     * @param contextUser - User context
     * @param batchSize - Number of concurrent geocoding operations per batch
     * @param existingGeoCodesMap - Optional pre-loaded map passed to GeoCodeSyncService
     * @param progress - Optional console progress context. When supplied, each batch logs a
     *   cumulative `records X–Y of Total` line (anchored to `progress.Offset`) instead of a
     *   per-call `batch N/M` line that resets every page.
     */
    private async geocodeBatch(
        entities: BaseEntity[],
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        batchSize: number,
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>,
        progress?: BatchProgress
    ): Promise<{ Processed: number; Success: number }> {
        let totalSuccess = 0;

        for (let i = 0; i < entities.length; i += batchSize) {
            const batch = entities.slice(i, i + batchSize);

            const results = await Promise.allSettled(
                batch.map(entity => this.geocodeAndInvalidate(entity, contextUser, existingGeoCodesMap))
            );

            const batchSuccess = results.filter(r => r.status === 'fulfilled' && r.value).length;
            totalSuccess += batchSuccess;

            if (progress) {
                this.logBatchProgress(progress, i, batch.length, batchSuccess);
            }
        }

        return { Processed: entities.length, Success: totalSuccess };
    }

    /**
     * Geocode a single entity record and fire a cache invalidation event.
     *
     * After geocoding updates the RecordGeoCode row, we need to tell the
     * cache system that this entity record's view data has changed (because
     * the view JOINs to RecordGeoCode for __mj_Latitude/__mj_Longitude).
     * We do this by firing a synthetic BaseEntity 'save' event with the
     * entity instance — the same event that BaseEntity.Save() fires.
     *
     * @returns false when the sync failed (a write or the provider failed — GeoCodeSyncService has
     *          logged why), true otherwise. A record that was skipped as already settled, or recorded
     *          as not geocodable, is a success: the job did what it could. Before MJ#7316 every
     *          outcome except a thrown error counted as success, so a failed INSERT showed ✓.
     */
    private async geocodeAndInvalidate(
        entity: BaseEntity,
        contextUser: UserInfo,
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>
    ): Promise<boolean> {
        try {
            const outcome = await GeoCodeSyncService.Instance.Sync(
                entity, contextUser, undefined, existingGeoCodesMap, this.currentGeocodingProvider
            );
            if (outcome.Status === 'failed') {
                return false;
            }

            if (outcome.Status === 'geocoded') {
                // Geocoding produced new coordinates — fire cache invalidation.
                // Reload the entity to pick up fresh data from the view (including
                // the updated __mj_Latitude/__mj_Longitude from RecordGeoCode JOIN),
                // then raise a save event so LocalCacheManager updates its caches.
                await entity.InnerLoad(entity.PrimaryKey);
                this.fireSyntheticSaveEvent(entity);
            }

            return true;
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            LogError(`ScheduledGeocodingAction: Failed to geocode ${entity.EntityInfo.Name} record: ${msg}`);
            return false;
        }
    }

    /**
     * Fire a synthetic BaseEntity 'save' event via MJGlobal so that
     * LocalCacheManager and BaseEngine listeners pick up the change.
     *
     * This is the same event that BaseEntity.RaiseEvent() fires after
     * a successful Save(), but triggered externally because the record's
     * view data changed due to a RecordGeoCode update (not a direct save).
     *
     * The entity instance is passed as both `component` and `event.baseEntity`
     * so cache handlers can read EntityInfo, PrimaryKeys, and GetAll() —
     * exactly the same contract as a real save event.
     */
    private fireSyntheticSaveEvent(entity: BaseEntity): void {
        const event = new BaseEntityEvent();
        event.type = 'save';
        event.saveSubType = 'update';
        event.baseEntity = entity;
        // Match BaseEntity.RaiseEvent() contract: include the entity's bound provider so
        // multi-provider listeners (LocalCacheManager, BaseEngine, …) scope correctly.
        event.provider = entity.ProviderToUse as unknown as IMetadataProvider | undefined;
        event.payload = null;

        MJGlobal.Instance.RaiseEvent({
            component: entity,
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: event
        });
    }

    // ================================================================
    // Console UX helpers
    // ================================================================

    /**
     * Format an integer with locale thousands separators for console output
     * (e.g. `2000` → `2,000`). Pinned to `en-US` for deterministic logs.
     */
    private fmt(n: number): string {
        return n.toLocaleString('en-US');
    }

    /**
     * Emit the group header that precedes a single entity's batch lines, e.g.
     * `📍 Members — 2,000 records with address data`.
     */
    private logEntityHeader(entityInfo: EntityInfo, candidateTotal: number): void {
        const scope = candidateTotal > 0
            ? `${this.fmt(candidateTotal)} records with address data`
            : 'records with address data';
        LogStatus(`📍 ${entityInfo.Name} — ${scope}`);
    }

    /**
     * Emit one indented, cumulative batch line beneath the entity header, e.g.
     * `   ✓ records 1,991–2,000 of 2,000 · 10/10  (page 4)`. The range is anchored
     * to `progress.Offset` so the numbers run continuously across every page.
     */
    private logBatchProgress(progress: BatchProgress, localIndex: number, batchCount: number, batchSuccess: number): void {
        const start = progress.Offset + localIndex + 1;
        const end = progress.Offset + localIndex + batchCount;
        const total = progress.Total > 0 ? this.fmt(progress.Total) : '?';
        const allOk = batchSuccess === batchCount;
        const icon = allOk ? '✓' : '⚠';
        const failNote = allOk ? '' : ` · ${this.fmt(batchCount - batchSuccess)} failed`;
        const pageNote = progress.Page != null ? `  (page ${progress.Page})` : '';
        LogStatus(`${ScheduledGeocodingAction.INDENT}${icon} records ${this.fmt(start)}–${this.fmt(end)} of ${total} · ${batchSuccess}/${batchCount}${failNote}${pageNote}`);
    }

    /**
     * Emit the indented per-entity completion line, reconciling geocoded vs.
     * failed vs. already-current against the candidate total, e.g.
     * `   ✅ Members — 1,974 geocoded, 26 already current`.
     */
    private logEntityComplete(entityInfo: EntityInfo, processed: number, success: number, candidateTotal: number): void {
        const failed = processed - success;
        const alreadyCurrent = candidateTotal > 0 ? Math.max(0, candidateTotal - processed) : 0;
        const parts = [`${this.fmt(success)} geocoded`];
        if (failed > 0) parts.push(`${this.fmt(failed)} failed`);
        if (alreadyCurrent > 0) parts.push(`${this.fmt(alreadyCurrent)} already current`);
        LogStatus(`${ScheduledGeocodingAction.INDENT}✅ ${entityInfo.Name} — ${parts.join(', ')}`);
    }

    // ================================================================
    // Helpers
    // ================================================================

    /**
     * Get the geo address fields (non-lat/lng) for an entity.
     * These are the fields that, when non-null, indicate a record
     * should have a geocode.
     */
    private getGeoAddressFields(entityInfo: EntityInfo): EntityInfo['Fields'] {
        return entityInfo.Fields.filter(f =>
            f.ExtendedType != null && f.ExtendedType.startsWith('Geo') &&
            f.ExtendedType !== 'GeoLatitude' && f.ExtendedType !== 'GeoLongitude'
        );
    }

    /**
     * Load all existing RecordGeoCode rows for an entity into a lightweight Map.
     * Built by GeoCodeSyncService.IndexExistingGeoCodes, whose keys use the canonical RecordID.
     *
     * This replaces both the old getExistingGeoCodeRecordIds() Set (for filtering
     * missing records) and the per-record FindExistingGeoCode() SQL query in
     * GeoCodeSyncService (for staleness checking). The map holds ~5 small string
     * fields per row — even 50k rows is only ~15MB, safe to hold in memory for
     * the duration of one entity's processing.
     */
    private async loadExistingGeoCodesMap(
        entityInfo: EntityInfo,
        contextUser: UserInfo
    ): Promise<Map<string, ExistingGeoCodeInfo>> {
        const rv = new RunView();
        const result = await rv.RunView<{
            ID: string;
            RecordID: string;
            LocationType: string;
            SourceFieldHash: string | null;
            Status: string;
            RetryCount: number | null;
        }>({
            EntityName: 'MJ: Record Geo Codes',
            ExtraFilter: `EntityID = '${entityInfo.ID}'`,
            // RetryCount comes along because it is what separates a transient failure from a
            // settled one (IsSettledGeoCode) — without it every not-geocodable address is
            // re-attempted on every pass.
            Fields: ['ID', 'RecordID', 'LocationType', 'SourceFieldHash', 'Status', 'RetryCount'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true
        }, contextUser);

        // A failed load must stop this entity. Returning an empty map here (as this used to) makes
        // every record look "missing", so the job re-inserts rows that exist — the MJ#7316 symptom
        // again, with no log line saying why. The caller logs this error and skips the entity.
        if (!result.Success) {
            throw new Error(`could not load existing RecordGeoCode rows for ${entityInfo.Name}: ${result.ErrorMessage ?? 'unknown error'}`);
        }
        return GeoCodeSyncService.IndexExistingGeoCodes(entityInfo, result.Results.map(row => ({
            ID: row.ID,
            RecordID: row.RecordID,
            LocationType: row.LocationType,
            SourceFieldHash: row.SourceFieldHash,
            Status: row.Status,
            RetryCount: row.RetryCount ?? 0
        })));
    }

    /**
     * SQL expression that reproduces `GeoCodeSyncService.BuildRecordID` for a row of `alias`: each primary key
     * column cast to a bounded string, joined with the `||` composite delimiter. Single-column keys
     * reduce to one CAST. Exposed (protected) so the SQL shape is unit-testable per dialect.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected BuildRecordIdExpression(entityInfo: EntityInfo, alias: string, dialect: SQLDialect): string {
        const parts = entityInfo.PrimaryKeys.map(pk => dialect.CastToBoundedString(`${alias}.${dialect.QuoteIdentifier(pk.Name)}`, 450));
        const glue = ` ${dialect.ConcatOperator()} ${dialect.QuoteStringLiteral('||')} ${dialect.ConcatOperator()} `;
        return parts.join(glue);
    }

    /**
     * Extract a numeric parameter with a default value.
     */
    private getNumericParam(params: RunActionParams, name: string, defaultValue: number): number {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) return defaultValue;
        const parsed = Number(param.Value);
        return isNaN(parsed) ? defaultValue : parsed;
    }

    /**
     * Extract an optional string parameter, returning null if absent or empty.
     */
    private getStringParam(params: RunActionParams, name: string): string | null {
        const param = params.Params.find(p => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!param || param.Value === undefined || param.Value === null) return null;
        const v = String(param.Value).trim();
        return v.length > 0 ? v : null;
    }
}
