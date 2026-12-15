import { BaseSingleton, EscapeSQLString } from '@memberjunction/global';
import { BaseEntity, EntityFieldInfo, EntityInfo, IMetadataProvider, IRunViewProvider, Metadata, RunView, UserInfo, LogError } from '@memberjunction/core';
import { MJRecordGeoCodeEntity, GeoDataEngine } from '@memberjunction/core-entities';
import { GeoFieldMapping, GeocodeResult, GeocodeStatus, GeocodingSource, ExistingGeoCodeInfo, GeoSyncOutcome, IsSettledGeoCode, PERMANENT_SKIP_RETRY_COUNT } from './types';
import { ComputeGeoSourceHash } from './hash';
import { GeocodingProviderRegistry, GeocodeRequest, IGeocodingProvider, ProviderGeocodeResult } from './providers';

/**
 * Singleton service that manages the geocoding lifecycle for entity records.
 * Called by CodeGen-generated AfterSave hooks on geo-enabled entities.
 *
 * Responsibilities:
 * - Computes source field hashes for change detection
 * - Checks existing RecordGeoCode rows for staleness
 * - Dispatches geocoding (delegates to registered geocoding providers)
 * - Upserts RecordGeoCode rows with results or error status
 *
 * All geocoding is fire-and-forget — errors are captured in RecordGeoCode
 * and retried by the scheduled geocoding job. Never throws.
 */
export class GeoCodeSyncService extends BaseSingleton<GeoCodeSyncService> {
    public constructor() {
        super();
    }

    public static get Instance(): GeoCodeSyncService {
        return GeoCodeSyncService.getInstance<GeoCodeSyncService>();
    }

    /**
     * Check if any geo field mappings have changed and dispatch geocoding if needed.
     * Called from the GenericDatabaseProvider OnSaveCompleted hook.
     *
     * This method never throws — all errors are captured in RecordGeoCode rows.
     *
     * @param entity - The entity instance that was just saved
     * @param contextUser - The user context for data operations
     * @param mappings - Field-to-location mappings (if not provided, derived from EntityField.ExtendedType metadata)
     * @param existingGeoCodesMap - Optional pre-loaded map of existing RecordGeoCode rows, built
     *        with {@link IndexExistingGeoCodes}. When provided, eliminates per-record SQL queries in
     *        FindExistingGeoCode(). Used by the scheduled geocoding job for batch processing.
     * @returns The geocode result from the first successfully geocoded mapping, or null
     *          if no geocoding was performed (e.g., hash unchanged) or all attempts failed.
     *          The caller can use this to patch virtual lat/lng fields on the entity's
     *          SP result before finalizeSave() loads it into the entity object.
     *          Callers that must tell "nothing to do" from "failed" use {@link Sync}.
     */
    public async SyncIfChanged(
        entity: BaseEntity,
        contextUser: UserInfo,
        mappings?: GeoFieldMapping[],
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>,
        providerName?: string | null
    ): Promise<GeocodeResult | null> {
        const outcome = await this.Sync(entity, contextUser, mappings, existingGeoCodesMap, providerName);
        return outcome.Status === 'geocoded' ? outcome.Result : null;
    }

    /**
     * Same work as {@link SyncIfChanged}, but reports what happened, so a caller that counts
     * successes can count a failure as one. Never throws: a mapping that throws becomes `failed`.
     *
     * With several mappings, the first `geocoded` wins (as in SyncIfChanged); otherwise the
     * worst outcome is reported — `failed`, then `not_geocodable`, then `skipped`.
     */
    public async Sync(
        entity: BaseEntity,
        contextUser: UserInfo,
        mappings?: GeoFieldMapping[],
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>,
        providerName?: string | null
    ): Promise<GeoSyncOutcome> {
        const resolvedMappings = mappings ?? GeoCodeSyncService.BuildMappingsFromMetadata(entity.EntityInfo);
        if (resolvedMappings.length === 0) return { Status: 'skipped' };

        // GeoDataEngine is loaded on-demand (no @RegisterForStartup). Config() is idempotent —
        // concurrent calls dedup, and repeated calls after load return immediately. Both
        // resolveReferenceIDs() and geocodeViaReferenceData() rely on the in-memory maps
        // populated by this load, so await it before any per-mapping processing.
        await GeoDataEngine.Instance.Config(false, contextUser);

        const provider = GeocodingProviderRegistry.Instance.Resolve(providerName);

        let worst: GeoSyncOutcome = { Status: 'skipped' };
        for (const mapping of resolvedMappings) {
            let outcome: GeoSyncOutcome;
            try {
                outcome = await this.ProcessMapping(entity, mapping, contextUser, existingGeoCodesMap, provider);
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                outcome = { Status: 'failed', Error: `Error processing ${mapping.LocationType} for ${this.describeRecord(entity)}: ${message}` };
            }
            if (outcome.Status === 'geocoded') return outcome;
            if (outcome.Status === 'failed') LogError(`GeoCodeSyncService: ${outcome.Error}`);
            if (GeoCodeSyncService.OUTCOME_SEVERITY[outcome.Status] > GeoCodeSyncService.OUTCOME_SEVERITY[worst.Status]) {
                worst = outcome;
            }
        }
        return worst;
    }

    /** Ranks non-geocoded outcomes so {@link Sync} reports the worst one across mappings. */
    private static readonly OUTCOME_SEVERITY: Record<GeoSyncOutcome['Status'], number> = {
        geocoded: 0,
        skipped: 1,
        not_geocodable: 2,
        failed: 3,
    };

    /**
     * The canonical `RecordGeoCode.RecordID` for a record — the ONLY way a RecordID should be built.
     *
     * Shape: the bare key value for a single-column key, the values joined with `||` for a
     * composite key — the shape the generated view's `LEFT JOIN` rebuilds with
     * `CAST(pk AS <string>)` (sql_codegen.ts generateBaseViewJoins()). Each value goes through
     * `EntityFieldInfo.FormatCanonicalValue`, which lower-cases UUID columns and keeps every other
     * string exactly as it is.
     *
     * Why lower case: PostgreSQL's view join compares `uuid::text` (always lower case) with
     * `RecordID` case-sensitively, so an upper-case RecordID is invisible there. SQL Server
     * compares under a case-insensitive collation, so lower case is correct on both. Without this,
     * the save path (a lower-case `uuidv4()` in memory) and the scheduled job (SQL Server returns
     * upper case) wrote the same record two ways (MJ#7316).
     */
    public static BuildRecordID(entity: BaseEntity): string {
        const pkFields = entity.EntityInfo.PrimaryKeys;
        const pairs = entity.PrimaryKey.KeyValuePairs;
        if (pairs.length === 0 || pairs.length !== pkFields.length) {
            throw new Error(
                `GeoCodeSyncService: cannot build a RecordID for ${entity.EntityInfo.Name}: ` +
                `the record has ${pairs.length} key value(s) but the entity has ${pkFields.length} primary key field(s).`
            );
        }
        // CompositeKey is loaded from EntityInfo.PrimaryKeys in order (BaseEntity.PrimaryKey), so position i is field i.
        return pairs.map((pair, i) => {
            const value = pkFields[i].FormatCanonicalValue(pair.Value);
            // FormatCanonicalValue turns a missing value into '', which would write a RecordID that
            // points at no record (or '||x' for a composite key) instead of failing.
            if (value.trim() === '') {
                throw new Error(
                    `GeoCodeSyncService: cannot build a RecordID for ${entity.EntityInfo.Name}: ` +
                    `primary key field ${pkFields[i].Name} has no value.`
                );
            }
            return value;
        }).join(GeoCodeSyncService.COMPOSITE_DELIMITER);
    }

    /**
     * The canonical form of a RecordID read back from the database. Rows written before MJ#7316
     * may hold an upper-case GUID; this makes them compare equal to what {@link BuildRecordID}
     * produces, so no data migration is needed.
     *
     * A composite value whose part count does not match the entity's key is returned trimmed but
     * otherwise unchanged: BuildRecordID can never have written it, so it can never match a record,
     * and the orphan cleanup is what removes such rows.
     */
    public static CanonicalizeRecordID(entityInfo: EntityInfo, recordID: string): string {
        const pkFields = entityInfo.PrimaryKeys;
        if (pkFields.length === 1) {
            return pkFields[0].FormatCanonicalValue(recordID);
        }
        const parts = recordID.split(GeoCodeSyncService.COMPOSITE_DELIMITER);
        if (parts.length !== pkFields.length) {
            return recordID.trim();
        }
        return parts.map((part, i) => pkFields[i].FormatCanonicalValue(part)).join(GeoCodeSyncService.COMPOSITE_DELIMITER);
    }

    /**
     * Build the batch lookup map the scheduled job passes to {@link Sync}, from the
     * `RecordGeoCode` rows of ONE entity. Keys use the canonical RecordID, so a lookup with
     * {@link HasExistingGeoCode} matches regardless of the letter case either side stored.
     */
    public static IndexExistingGeoCodes(entityInfo: EntityInfo, rows: ExistingGeoCodeInfo[]): Map<string, ExistingGeoCodeInfo> {
        const index = new Map<string, ExistingGeoCodeInfo>();
        for (const row of rows) {
            const recordID = GeoCodeSyncService.CanonicalizeRecordID(entityInfo, row.RecordID);
            index.set(GeoCodeSyncService.BuildGeoCodeMapKey(recordID, row.LocationType), row);
        }
        return index;
    }

    /** Whether the map from {@link IndexExistingGeoCodes} holds a geocode row for this record. */
    public static HasExistingGeoCode(index: Map<string, ExistingGeoCodeInfo>, entity: BaseEntity, locationType: string): boolean {
        return index.has(GeoCodeSyncService.BuildGeoCodeMapKey(GeoCodeSyncService.BuildRecordID(entity), locationType));
    }

    /** Separates the values of a composite key inside RecordID; the view join emits the same literal. */
    private static readonly COMPOSITE_DELIMITER = '||';

    /**
     * Derive geo field mappings from EntityField.ExtendedType metadata.
     * Finds all fields with Geo* ExtendedType values and groups them into
     * a Primary location mapping.
     *
     * @param entityInfo - The entity metadata to inspect
     * @returns Array of geo field mappings (empty if no geo fields found)
     */
    public static BuildMappingsFromMetadata(entityInfo: EntityInfo): GeoFieldMapping[] {
        const geoExtTypes = new Set([
            'Geo', 'GeoAddress', 'GeoCity', 'GeoStateProvince',
            'GeoCountry', 'GeoPostalCode', 'GeoLatitude', 'GeoLongitude'
        ]);
        const geoFields = entityInfo.Fields.filter(
            (f: EntityFieldInfo) => f.ExtendedType != null && geoExtTypes.has(f.ExtendedType)
        );
        if (geoFields.length === 0) return [];

        return [{
            LocationType: 'Primary',
            Fields: geoFields.map((f: EntityFieldInfo) => f.Name)
        }];
    }

    /**
     * Check if an entity has any geo fields defined in its metadata.
     * @param entityInfo - The entity metadata to check
     * @returns true if the entity has at least one field with a Geo* ExtendedType
     */
    public static HasGeoFields(entityInfo: EntityInfo): boolean {
        return entityInfo.SupportsGeoCoding && GeoCodeSyncService.BuildMappingsFromMetadata(entityInfo).length > 0;
    }

    /**
     * Build the composite key used for ExistingGeoCodeInfo map lookups.
     * Format: `RecordID|LocationType`. `recordID` must already be canonical
     * ({@link BuildRecordID} / {@link CanonicalizeRecordID}); prefer {@link IndexExistingGeoCodes}
     * and {@link HasExistingGeoCode}, which guarantee that.
     */
    public static BuildGeoCodeMapKey(recordID: string, locationType: string): string {
        return `${recordID}|${locationType}`;
    }

    /**
     * Process a single field mapping for a single entity record.
     * @param existingGeoCodesMap - Optional pre-loaded map for O(1) lookup instead of per-record SQL query
     * @returns What happened — see {@link GeoSyncOutcome}.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async ProcessMapping(
        entity: BaseEntity,
        mapping: GeoFieldMapping,
        contextUser: UserInfo,
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>,
        provider?: IGeocodingProvider | null
    ): Promise<GeoSyncOutcome> {
        const hash = ComputeGeoSourceHash(entity, mapping.Fields);
        const recordId = GeoCodeSyncService.BuildRecordID(entity);

        // SETTLED AND UNCHANGED ⇒ NOTHING TO DO, and decide that BEFORE loading anything.
        //
        // In batch mode the map already holds everything this decision needs, so consulting it
        // here costs no round trips at all. The same test runs again on the loaded row below; that
        // second run is intentional — it is the only one in single-record mode, and the only one
        // that sees a row found by CreateGeoCodeRow's duplicate-key fallback.
        if (existingGeoCodesMap) {
            const info = existingGeoCodesMap.get(
                GeoCodeSyncService.BuildGeoCodeMapKey(recordId, mapping.LocationType)
            );
            if (info && this.isSettledFor(info, hash)) {
                return { Status: 'skipped' };
            }
        }

        const existing = await this.FindExistingGeoCode(
            entity.EntityInfo.ID,
            recordId,
            mapping.LocationType,
            contextUser,
            existingGeoCodesMap,
            entity.ProviderToUse as unknown as IMetadataProvider
        );

        // Settled means "no further attempt can change this while the address is the same" — which
        // covers a successful geocode AND an address that provably has no location. The second case
        // used to fall through to a full re-attempt: mark pending (a write), geocode (nothing to
        // find), mark failed (another write) — per record, on every pass, forever, for an answer
        // already on file. UpdateNotGeocodable's own comment describes the intended behaviour
        // exactly: "Mark as not_geocodable so the retry job skips it. If the user later edits the
        // address, the hash will change and SyncIfChanged will re-attempt." The hash check is the
        // re-attempt condition; it just was not being honoured for that case.
        //
        // A plain `failed` still falls through, because that is a transient API error and retrying
        // it is the point.
        //
        // The test runs on the row we will actually write — existing OR the one CreateGeoCodeRow
        // found after its INSERT hit the unique key (another writer created it first). Testing only
        // `existing` let that fallback row be marked pending and geocoded again even when it was
        // already settled (MJ#7316).
        const row = existing ?? await this.CreateGeoCodeRow(
            entity.EntityInfo.ID,
            recordId,
            mapping.LocationType,
            contextUser,
            entity.ProviderToUse as unknown as IMetadataProvider
        );
        if (this.isSettledFor(row, hash)) {
            return { Status: 'skipped' };
        }

        row.SourceFieldHash = hash;
        row.Status = 'pending' as GeocodeStatus;
        row.RetryCount = 0; // Reset retries — fresh attempt for new/changed address
        row.GeocodedAt = new Date();
        if (!await row.Save()) {
            return { Status: 'failed', Error: `Failed to save pending RecordGeoCode for ${this.describeRecord(entity)}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}` };
        }
        return this.geocodeAndRecord(entity, mapping, row, hash, provider);
    }

    /**
     * Geocode the record and write the outcome to its (already pending) RecordGeoCode row.
     * A write that fails is reported as `failed`, whatever the provider said.
     */
    private async geocodeAndRecord(
        entity: BaseEntity,
        mapping: GeoFieldMapping,
        row: MJRecordGeoCodeEntity,
        hash: string,
        provider?: IGeocodingProvider | null
    ): Promise<GeoSyncOutcome> {
        let result: GeocodeResult | null;
        try {
            result = await this.Geocode(entity, mapping, provider);
        } catch (e: unknown) {
            // Exception = transient API error — mark as failed for retry
            const message = e instanceof Error ? e.message : String(e);
            await this.UpdateFailure(row, message);
            return { Status: 'failed', Error: `Geocoding ${this.describeRecord(entity)} failed: ${message}` };
        }

        if (result) {
            return await this.UpdateSuccess(row, result, hash)
                ? { Status: 'geocoded', Result: result }
                : { Status: 'failed', Error: `Geocoded ${this.describeRecord(entity)} but could not save the result: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}` };
        }
        // No result means the address can't be geocoded (e.g., "Conference Room B").
        // Mark as not_geocodable so the retry job skips it. If the user later edits
        // the address, the hash will change and SyncIfChanged will re-attempt.
        return await this.UpdateNotGeocodable(row, 'Geocoding returned no result — address may not be a valid location')
            ? { Status: 'not_geocodable' }
            : { Status: 'failed', Error: `Could not record ${this.describeRecord(entity)} as not geocodable: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}` };
    }

    /** Whether a stored geocode answers the question for this address hash (see {@link IsSettledGeoCode}). */
    private isSettledFor(row: { SourceFieldHash: string | null; Status: string; RetryCount: number | null }, hash: string): boolean {
        return row.SourceFieldHash === hash && IsSettledGeoCode(row.Status, row.RetryCount);
    }

    /** `<Entity> <key>` for log and error messages. */
    private describeRecord(entity: BaseEntity): string {
        return `${entity.EntityInfo.Name} ${entity.PrimaryKey.ToString()}`;
    }

    /**
     * Find an existing RecordGeoCode row for a given entity/record/location type.
     *
     * When `existingGeoCodesMap` is provided (batch mode), checks the in-memory map first.
     * If a match is found, loads the full entity object by ID (single PK lookup — much cheaper
     * than a filtered query). Falls back to a per-record RunView query when no map is provided
     * (single-record mode, e.g., called from the AfterSave hook).
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async FindExistingGeoCode(
        entityID: string,
        recordID: string,
        locationType: string,
        contextUser: UserInfo,
        existingGeoCodesMap?: Map<string, ExistingGeoCodeInfo>,
        entityProvider?: IMetadataProvider
    ): Promise<MJRecordGeoCodeEntity | null> {
        // Prefer the owning entity's provider so RecordGeoCode writes join the
        // same connection/TX as the save that triggered geocoding. When the
        // caller did not pass one (scheduled job, tests), fall back to the
        // process-wide Metadata facade — that path is single-provider.
        const md = entityProvider ?? new Metadata(); // global-provider-ok: optional-provider helper; ?? is the documented fallback when the owning entity's provider was not passed in

        // Batch mode: O(1) map lookup + single PK load
        if (existingGeoCodesMap) {
            const info = existingGeoCodesMap.get(GeoCodeSyncService.BuildGeoCodeMapKey(recordID, locationType));
            // A miss means "no row" without a query. That is safe because the map's keys are
            // canonical (IndexExistingGeoCodes); a row another writer creates after the map was
            // loaded is caught by CreateGeoCodeRow's duplicate-key fallback.
            if (!info) return null;

            // ProcessMapping already skipped the settled-and-unchanged case before calling us,
            // so a hit here needs the full row.
            const row = await md.GetEntityObject<MJRecordGeoCodeEntity>('MJ: Record Geo Codes', contextUser);
            const loaded = await row.Load(info.ID);
            return loaded ? row : null;
        }

        // Single-record mode: per-record RunView query (used by AfterSave hook)
        const rv = entityProvider
            ? new RunView(entityProvider as unknown as IRunViewProvider)
            : new RunView();
        const result = await rv.RunView<MJRecordGeoCodeEntity>({
            EntityName: 'MJ: Record Geo Codes',
            // On SQL Server the collation is case-insensitive, so this also finds a row written in
            // the other letter case before MJ#7316. A non-UUID key can contain a quote — escape it.
            ExtraFilter: `EntityID='${EscapeSQLString(entityID)}' AND RecordID='${EscapeSQLString(recordID)}' AND LocationType='${EscapeSQLString(locationType)}'`,
            ResultType: 'entity_object',
            MaxRows: 1,
            SkipTotalRowCount: true
        }, contextUser);
        if (result.Success && result.Results.length > 0) {
            return result.Results[0];
        }
        return null;
    }

    /**
     * Create a new RecordGeoCode row. If the insert fails due to a unique
     * constraint (race condition from concurrent batch geocoding), falls back
     * to loading the existing row.
     * @throws when the insert fails and no existing row is found; the message carries the
     *         database's reason, and {@link Sync} reports and logs it once.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async CreateGeoCodeRow(
        entityID: string,
        recordID: string,
        locationType: string,
        contextUser: UserInfo,
        entityProvider?: IMetadataProvider
    ): Promise<MJRecordGeoCodeEntity> {
        // Prefer the owning entity's provider so the new RecordGeoCode row is
        // saved on the same connection as the entity that triggered geocoding.
        // Fall back to the process-wide Metadata facade when none was passed.
        const md = entityProvider ?? new Metadata(); // global-provider-ok: optional-provider helper; ?? is the documented fallback when the owning entity's provider was not passed in
        const row = await md.GetEntityObject<MJRecordGeoCodeEntity>('MJ: Record Geo Codes', contextUser);
        row.NewRecord();
        row.EntityID = entityID;
        row.RecordID = recordID;
        row.LocationType = locationType;
        row.Status = 'pending';
        row.RetryCount = 0;
        const saved = await row.Save();
        if (!saved) {
            // Likely a UNIQUE KEY violation from a concurrent batch — another thread
            // created the row between our FindExistingGeoCode check and this INSERT.
            // Fall back to loading the existing row.
            const existing = await this.FindExistingGeoCode(entityID, recordID, locationType, contextUser, undefined, entityProvider);
            if (existing) return existing;

            throw new Error(
                `Could not create or find the RecordGeoCode row (${locationType}): ` +
                `${row.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        return row;
    }

    /**
     * Update a RecordGeoCode row with successful geocoding results.
     * @returns whether the row saved; the caller reports a `false` as a failed sync.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async UpdateSuccess(
        row: MJRecordGeoCodeEntity,
        result: GeocodeResult,
        hash: string
    ): Promise<boolean> {
        row.Latitude = result.Latitude;
        row.Longitude = result.Longitude;
        row.Precision = result.Precision;
        row.CountryID = result.CountryID ?? null;
        row.StateProvinceID = result.StateProvinceID ?? null;
        row.Status = 'success';
        // The entity's GeocodingSource setter literal type is generated from the DB CHECK
        // constraint. Migration V202605141800 widens that constraint to include 'geocodio'
        // and 'here'; once CodeGen re-runs against the post-migration schema, the cast
        // below becomes unnecessary and should be removed.
        row.GeocodingSource = result.Source as typeof row.GeocodingSource;
        row.SourceFieldHash = hash;
        row.GeocodedAt = new Date();
        row.ErrorMessage = '';
        return row.Save();
    }

    /**
     * Mark a RecordGeoCode row as not geocodable — the address can't be resolved
     * to coordinates (e.g., "Conference Room B", "TBD"). Won't be retried by the
     * bulk job. If the source record's address fields change, the hash mismatch
     * in SyncIfChanged will trigger a fresh attempt.
     * @returns whether the row saved; the caller reports a `false` as a failed sync.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected async UpdateNotGeocodable(row: MJRecordGeoCodeEntity, reason: string): Promise<boolean> {
        row.Status = 'failed';
        row.ErrorMessage = reason;
        // Settled, not merely failed: no retry can find a location for an address that has none.
        // A hash change (the user edited the address) resets this and re-opens the question.
        row.RetryCount = PERMANENT_SKIP_RETRY_COUNT;
        row.GeocodedAt = new Date();
        return row.Save();
    }

    /**
     * Update a RecordGeoCode row with failure information (transient error, eligible for retry).
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected async UpdateFailure(row: MJRecordGeoCodeEntity, errorMessage: string): Promise<void> {
        row.Status = 'failed';
        row.ErrorMessage = errorMessage;
        row.RetryCount = (row.RetryCount ?? 0) + 1;
        row.GeocodedAt = new Date();
        const saved = await row.Save();
        if (!saved) {
            LogError(`GeoCodeSyncService: Failed to save failure status: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /**
     * Perform the actual geocoding using a priority-based strategy:
     *
     * 1. Native lat/lng fields → copy directly (GeocodingSource = 'native')
     * 2. Address-level fields → configured external geocoding provider
     *    (GeocodingSource = provider.Name — 'google' | 'geocodio' | 'here' | ...)
     * 3. Country/state only → reference table centroid lookup (GeocodingSource = 'reference_data')
     *
     * @param provider The resolved geocoding provider to use for strategy 2.
     *        When null, strategy 2 is skipped and we fall through to reference data.
     */
    protected async Geocode(
        entity: BaseEntity,
        _mapping: GeoFieldMapping,
        provider?: IGeocodingProvider | null,
    ): Promise<GeocodeResult | null> {
        // Strategy 1: Check for native (non-virtual) lat/lng fields.
        // Virtual fields like __mj_Latitude/__mj_Longitude come from the RecordGeoCode JOIN
        // and would create circular logic — reading old geocoded values instead of re-geocoding.
        const latField = entity.EntityInfo.Fields.find(f => f.ExtendedType === 'GeoLatitude' && !f.IsVirtual);
        const lngField = entity.EntityInfo.Fields.find(f => f.ExtendedType === 'GeoLongitude' && !f.IsVirtual);
        if (latField && lngField) {
            const latVal: unknown = entity.Get(latField.Name);
            const lngVal: unknown = entity.Get(lngField.Name);
            const lat = Number(latVal);
            const lng = Number(lngVal);
            if (latVal != null && lngVal != null && !isNaN(lat) && !isNaN(lng)) {
                return {
                    Latitude: lat,
                    Longitude: lng,
                    Precision: 'exact',
                    CountryID: null,
                    StateProvinceID: null,
                    Source: 'native'
                };
            }
        }

        // Collect address field values organized by their geo role
        const geoValues = this.extractGeoFieldValues(entity);

        // Strategy 2: Configured external provider (if one is resolvable)
        const activeProvider = provider ?? GeocodingProviderRegistry.Instance.Resolve();
        if (activeProvider) {
            const addressString = this.buildAddressString(geoValues);
            if (addressString) {
                const request: GeocodeRequest = {
                    AddressString: addressString,
                    Address: geoValues['GeoAddress'],
                    City: geoValues['GeoCity'],
                    StateProvince: geoValues['GeoStateProvince'],
                    PostalCode: geoValues['GeoPostalCode'],
                    Country: geoValues['GeoCountry']
                };
                const providerResult = await activeProvider.Geocode(request);
                if (providerResult) {
                    const result = this.mapProviderResult(providerResult, activeProvider.Name as GeocodingSource);
                    this.resolveReferenceIDs(result, entity);
                    return result;
                }
            }
        }

        // Strategy 3: Reference data centroid lookup (country/state → approximate lat/lng)
        return this.geocodeViaReferenceData(geoValues);
    }

    /**
     * Convert a provider-agnostic result into the persistence-layer shape.
     * Country/state resolution to MJ IDs happens in resolveReferenceIDs().
     */
    private mapProviderResult(r: ProviderGeocodeResult, source: GeocodingSource): GeocodeResult {
        return {
            Latitude: r.Latitude,
            Longitude: r.Longitude,
            Precision: r.Precision,
            CountryID: null,
            StateProvinceID: null,
            Source: source
        };
    }

    /**
     * Extract geo field values organized by their ExtendedType role.
     */
    private extractGeoFieldValues(entity: BaseEntity): Record<string, string> {
        const values: Record<string, string> = {};
        for (const field of entity.EntityInfo.Fields) {
            if (field.ExtendedType && field.ExtendedType.startsWith('Geo')) {
                const val: unknown = entity.Get(field.Name);
                if (val != null && String(val).trim() !== '') {
                    values[field.ExtendedType] = String(val).trim();
                }
            }
        }
        return values;
    }

    /**
     * Build an address string suitable for the Google Geocoding API from geo field values.
     * Orders components logically: Address, City, StateProvince, PostalCode, Country.
     */
    private buildAddressString(geoValues: Record<string, string>): string | null {
        const parts: string[] = [];
        if (geoValues['GeoAddress']) parts.push(geoValues['GeoAddress']);
        if (geoValues['GeoCity']) parts.push(geoValues['GeoCity']);
        if (geoValues['GeoStateProvince']) parts.push(geoValues['GeoStateProvince']);
        if (geoValues['GeoPostalCode']) parts.push(geoValues['GeoPostalCode']);
        if (geoValues['GeoCountry']) parts.push(geoValues['GeoCountry']);
        if (geoValues['Geo']) parts.push(geoValues['Geo']); // generic location field
        return parts.length > 0 ? parts.join(', ') : null;
    }

    /**
     * Resolve CountryID and StateProvinceID from entity geo field values
     * using the in-memory GeoDataEngine (O(1) lookups, no DB queries).
     */
    private resolveReferenceIDs(result: GeocodeResult, entity: BaseEntity): void {
        const geoValues = this.extractGeoFieldValues(entity);
        const geo = GeoDataEngine.Instance;

        const countryVal = geoValues['GeoCountry'];
        if (countryVal) {
            const country = geo.ResolveCountry(countryVal);
            if (country) {
                result.CountryID = country.ID;

                const stateVal = geoValues['GeoStateProvince'];
                if (stateVal) {
                    const state = geo.ResolveState(country.ID, stateVal);
                    if (state) {
                        result.StateProvinceID = state.ID;
                    }
                }
            }
        }
    }

    /**
     * Fallback geocoding using reference table centroids from GeoDataEngine.
     * All lookups are O(1) in-memory — no DB queries.
     */
    private geocodeViaReferenceData(geoValues: Record<string, string>): GeocodeResult | null {
        const geo = GeoDataEngine.Instance;
        const countryVal = geoValues['GeoCountry'];
        const stateVal = geoValues['GeoStateProvince'];

        if (!countryVal && !stateVal) {
            return null;
        }

        // Try state-level first (more precise)
        if (countryVal && stateVal) {
            const country = geo.ResolveCountry(countryVal);
            if (country) {
                const state = geo.ResolveState(country.ID, stateVal);
                if (state && state.Latitude != null && state.Longitude != null) {
                    return {
                        Latitude: state.Latitude,
                        Longitude: state.Longitude,
                        Precision: 'state_province',
                        CountryID: country.ID,
                        StateProvinceID: state.ID,
                        Source: 'reference_data'
                    };
                }
            }
        }

        // Fall back to country-level centroid
        if (countryVal) {
            const country = geo.ResolveCountry(countryVal);
            if (country && country.Latitude != null && country.Longitude != null) {
                return {
                    Latitude: country.Latitude,
                    Longitude: country.Longitude,
                    Precision: 'country',
                    CountryID: country.ID,
                    StateProvinceID: null,
                    Source: 'reference_data'
                };
            }
        }

        return null;
    }

}
