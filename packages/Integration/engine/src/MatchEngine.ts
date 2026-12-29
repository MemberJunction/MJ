import { DatabaseProviderBase, IMetadataProvider, Metadata, RunView, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import type { ICompanyIntegrationFieldMap, ICompanyIntegrationEntityMap } from './entity-types.js';
import type { MappedRecord, ConflictResolution } from './types.js';
import { SelectPullKeyFieldMaps } from './FieldMapEligibility.js';
import { SerializeKeyValue } from './KeySerialization.js';
import { INSTANCE_CODE_COLUMN } from './ContentHash.js';
import { QuoteTextLiteral } from './prefetchFilter.js';
import { TrimTrailingChars } from '@memberjunction/global';

/**
 * Structured configuration stored as JSON in `CompanyIntegrationEntityMap.MatchStrategy`
 * (spec §11 / §19.5).
 */
export interface MatchStrategyConfig {
    /** Matching mode: deterministic key fields, vector duplicate detection, or hybrid cascade. */
    Mode?: 'KeyFields' | 'DuplicateDetection' | 'Hybrid';
    /** Policy when more than one existing MJ record matches a single incoming record. */
    OnAmbiguousMatch?: 'SkipAndQuarantine' | 'FirstMatch' | 'PickHighestScore';
    /** Minimum probability score (0..1) for auto-linking via duplicate detection (default 0.92). */
    DuplicateThreshold?: number;
    /** Minimum probability score (0..1) for staging as a potential match (default 0.75). */
    PotentialMatchThreshold?: number;
    /** Optional `MJ: Entity Documents` ID to use for vector duplicate detection. */
    EntityDocumentID?: string | null;
}

/**
 * Parses `CompanyIntegrationEntityMap.MatchStrategy` JSON with safe defaults.
 * When `MatchStrategy` is explicit JSON and omits `OnAmbiguousMatch`, defaults to
 * `'SkipAndQuarantine'` if `Mode` is `'Hybrid'` or `'DuplicateDetection'`, and `'FirstMatch'`
 * when `MatchStrategy` is null/empty for backward compatibility.
 */
export function ParseMatchStrategy(
    raw?: string | null,
): Required<Pick<MatchStrategyConfig, 'Mode' | 'OnAmbiguousMatch'>> & MatchStrategyConfig {
    if (!raw || raw.trim().length === 0) {
        return { Mode: 'KeyFields', OnAmbiguousMatch: 'FirstMatch' };
    }
    try {
        const parsed = JSON.parse(raw) as MatchStrategyConfig;
        const mode = parsed.Mode ?? 'KeyFields';
        const defaultAmbiguous =
            mode === 'Hybrid' || mode === 'DuplicateDetection' ? 'SkipAndQuarantine' : 'FirstMatch';
        return {
            ...parsed,
            Mode: mode,
            OnAmbiguousMatch: parsed.OnAmbiguousMatch ?? defaultAmbiguous,
        };
    } catch {
        return { Mode: 'KeyFields', OnAmbiguousMatch: 'FirstMatch' };
    }
}

/**
 * The field/value pairs a record is matched on — parallel arrays, so the same criteria can be
 * rendered as a SQL filter AND used as a local lookup key when a batch is resolved in one query.
 */
interface MatchCriteria {
    Fields: string[];
    Values: Array<string | null>;
}

/** Batch-resolved record-map lookups. See {@link MatchEngine.PrefetchRecordMapEntries}. */
interface RecordMapIndex {
    /** ExternalSystemRecordID exactly as the database returned it → EntityRecordID. */
    Exact: Map<string, string>;
    /**
     * {@link normalizeExternalID}(stored ID) → EntityRecordID, consulted only when the exact
     * lookup misses. Keys that normalize to more than one distinct mapping are moved to
     * {@link Ambiguous} instead.
     */
    Normalized: Map<string, string>;
    /**
     * Normalized keys that more than one distinct mapping folds onto. The index cannot say which
     * one a requested ID meant, so these are resolved by the record's own query — never guessed.
     */
    Ambiguous: Set<string>;
}

/**
 * Folds an external ID the way a default SQL Server collation folds it for `=`
 * (`SQL_Latin1_General_CP1_CI_AS`: case-insensitive, trailing blanks ignored).
 *
 * This exists because the batched prefetch and the per-record query compare differently. The
 * per-record query sends `ExternalSystemRecordID = '<id>'` and lets the DATABASE decide equality;
 * the batch reads a set of rows and then pairs them up in JavaScript with `===`, which is
 * case- and whitespace-exact. So a row the database happily matched can miss in the JS map — and
 * a miss on the record map means "no mapping", which turns an UPDATE into a duplicate CREATE.
 * Normalizing gives the batch path a second, laxer attempt that mirrors the database's own rule.
 *
 * **Only applied on a platform that actually folds** — see {@link MatchEngine.platformFoldsStringEquality}.
 * PostgreSQL's `=` on `text`/`varchar` is case-SENSITIVE and NOT blank-insensitive, so applying
 * this fold there would make the index answer a match the database would never have returned:
 * the record would be written onto a different row instead of created. On PG the exact map is the
 * whole answer, and a miss is a real miss.
 */
function normalizeExternalID(id: string): string {
    // Spaces only, NOT `\s`. SQL Server's trailing-blank insensitivity is ANSI padding on
    // ASCII 0x20; a trailing tab or newline is significant to it. Folding those too would make
    // the batch index equate `abc\t` with `abc`, which the database does not — a fold the
    // per-record query would never confirm, and a wrong mapping is worse than a missed one.
    return TrimTrailingChars(id, ' ').toLowerCase();
}

/**
 * One criteria-shape group of the identity/key prefetch: the read to issue, plus everything
 * needed to attribute its rows back locally. See {@link MatchEngine.buildKeyMatchGroups}.
 */
interface KeyMatchGroup {
    /** PK fields of the group's entity, in `PrimaryKeys` order — the shape of the returned ID. */
    PKFields: Array<{ Name: string }>;
    /** The fields every criteria in this group matches on (identical by construction). */
    LookupFields: string[];
    /** Distinct criteria sets, keyed by {@link MatchEngine.CriteriaKey}. */
    Clauses: Map<string, MatchCriteria>;
    /** The read for this group, issued as one leg of a batched {@link RunView.RunViews} call. */
    Params: RunViewParams;
}

/** Batch-resolved identity/key lookups. See {@link MatchEngine.buildKeyMatchGroups}. */
interface KeyMatchIndex {
    /** Criteria key → the matched row's PK values, '|'-joined. */
    Matched: Map<string, string>;
    /** Criteria keys that matched multiple distinct rows → all candidate PKs. */
    AmbiguousCandidates: Map<string, string[]>;
    /** Criteria keys PROVEN to have no matching row (never inferred). */
    Unmatched: Set<string>;
}

/**
 * Resolves mapped records against existing MJ data to determine
 * whether each record should be Created, Updated, Skipped, or Deleted.
 */
export class MatchEngine {
    /** Optional provider override; falls back to Metadata.Provider when not set. */
    private _provider?: IMetadataProvider;

    /** Returns the active provider — explicit override if set, otherwise the global default. */
    protected get ProviderToUse(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Resolves change types for a batch of mapped records by checking for existing
     * MJ records via key field matching and record map lookups.
     *
     * @param records - Mapped records with preliminary change types
     * @param entityMap - The entity map configuration for this object
     * @param fieldMaps - The entity map's field maps, push-only ones included: a key with a push-only part
     *   cannot be matched on (see {@link SelectPullKeyFieldMaps}), and that shows only with all of them here
     * @param contextUser - User context for data access
     * @returns Updated mapped records with resolved ChangeType and MatchedMJRecordID
     */
    public async Resolve(
        records: MappedRecord[],
        entityMap: ICompanyIntegrationEntityMap,
        fieldMaps: ICompanyIntegrationFieldMap[],
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        instanceCode?: string | null
    ): Promise<MappedRecord[]> {
        if (provider) this._provider = provider;
        const keyFields = SelectPullKeyFieldMaps(fieldMaps);
        const conflictResolution = entityMap.ConflictResolution as ConflictResolution;
        const resolvedInstanceCode = instanceCode?.trim() || null;

        // Resolve the batch's lookups up front instead of one query per record (tasks.md PR 2
        // item 5). Every record consults the record map — on the deleted path directly, on the
        // live path as the fallback when identity/key matching finds nothing — so on a
        // 500-record batch this replaces up to 500 single-row reads with a single `IN` read.
        //
        // All of it goes out as ONE batched RunViews: the record-map read plus one read per
        // criteria-shape group. These are independent queries with no data dependency between
        // them, which is exactly what RunViews is for — issuing them separately (or as a
        // Promise.all of RunView calls) pays a round trip per leg for no reason.
        const { MapIndex: mapIndex, KeyIndex: keyIndex } = await this.prefetchBatchLookups(
            records, entityMap, keyFields, contextUser, resolvedInstanceCode
        );

        const results: MappedRecord[] = [];
        for (const record of records) {
            const resolved = await this.resolveSingleRecord(
                record,
                entityMap,
                keyFields,
                conflictResolution,
                contextUser,
                mapIndex,
                keyIndex,
                resolvedInstanceCode
            );
            results.push(resolved);
        }
        return results;
    }

    /**
     * Issues every lookup this batch needs as ONE batched read, and builds both indexes from it.
     *
     * The legs are independent — the record-map read and each criteria-shape group's read share
     * no data dependency — so they go out together via {@link RunView.RunViews} rather than as
     * separate awaits. Result order matches param order, which is how each leg is attributed back.
     *
     * A `null` index means "the read failed, fall back to the per-record query" and is NOT the
     * same as an empty index, which means "asked, and there is nothing". Conflating them would
     * treat every record as unmapped and turn an incremental sync into a batch of duplicate
     * creates, so the two are kept distinct all the way down.
     */
    private async prefetchBatchLookups(
        records: MappedRecord[],
        entityMap: ICompanyIntegrationEntityMap,
        keyFields: ICompanyIntegrationFieldMap[],
        contextUser: UserInfo,
        instanceCode?: string | null
    ): Promise<{ MapIndex: RecordMapIndex | null; KeyIndex: KeyMatchIndex | null }> {
        const mapParams = this.buildRecordMapViewParams(records, entityMap);
        const keyGroups = this.buildKeyMatchGroups(records, keyFields, instanceCode);

        const emptyMapIndex: RecordMapIndex = { Exact: new Map(), Normalized: new Map(), Ambiguous: new Set() };
        const emptyKeyIndex: KeyMatchIndex = { Matched: new Map(), AmbiguousCandidates: new Map(), Unmatched: new Set() };
        if (!mapParams && keyGroups.length === 0) return { MapIndex: emptyMapIndex, KeyIndex: emptyKeyIndex };

        const params: RunViewParams[] = [];
        if (mapParams) params.push(mapParams);
        for (const group of keyGroups) params.push(group.Params);

        const rv = new RunView();
        const results = await rv.RunViews(params, contextUser);

        let next = 0;
        const mapIndex = mapParams
            ? this.buildRecordMapIndexFromResult(results[next++])
            : emptyMapIndex;

        return {
            MapIndex: mapIndex,
            KeyIndex: this.buildKeyMatchIndex(keyGroups, results.slice(next)),
        };
    }

    /**
     * The read that resolves an entire batch of external IDs against the record map, or null when
     * the batch carries no usable external ID (nothing to ask, so no query is issued).
     */
    private buildRecordMapViewParams(
        records: MappedRecord[],
        entityMap: ICompanyIntegrationEntityMap
    ): RunViewParams | null {
        const externalIDs = Array.from(new Set(
            records.map(r => r.ExternalRecord.ExternalID).filter(id => id != null && id !== '')
        ));
        if (externalIDs.length === 0) return null;

        const inList = externalIDs.map(id => this.quoteLiteral(id)).join(',');
        return {
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter:
                `CompanyIntegrationID='${entityMap.CompanyIntegrationID}' ` +
                `AND EntityID='${entityMap.EntityID}' ` +
                `AND ExternalSystemRecordID IN (${inList})`,
            Fields: ['ExternalSystemRecordID', 'EntityRecordID'],
            IgnoreMaxRows: true, // a batch can exceed the entity's default row cap
            ResultType: 'simple',
            // Same reason the per-record lookup bypasses the cache: this decides CREATE vs UPDATE,
            // and a stale miss re-creates a record that already exists.
            BypassCache: true,
        };
    }

    /**
     * Builds the record-map index from its leg of the batched read.
     *
     * Returns an index containing only the IDs that HAVE a mapping, so a miss is represented by
     * absence — exactly what the per-record lookup needed to distinguish. Returns null if the read
     * failed, which makes callers fall back to their original per-record query rather than
     * silently treating every record as unmapped.
     *
     * The index carries a second, normalized view of the same rows. The `IN (…)` read is evaluated
     * by the database under its own collation, so a row stored as `abc` comes back for a requested
     * `ABC`; pairing the result up in JavaScript with `===` would then miss it. See
     * {@link normalizeExternalID}.
     */
    private buildRecordMapIndexFromResult(result: RunViewResult | undefined): RecordMapIndex | null {
        if (!result?.Success) return null;
        return this.buildRecordMapIndex(
            result.Results as Array<{ ExternalSystemRecordID: string; EntityRecordID: string }>
        );
    }

    /** Builds the exact + normalized views of a record-map read, separating out ambiguous folds. */
    private buildRecordMapIndex(
        rows: { ExternalSystemRecordID: string; EntityRecordID: string }[]
    ): RecordMapIndex {
        const index: RecordMapIndex = { Exact: new Map(), Normalized: new Map(), Ambiguous: new Set() };
        const ambiguous = index.Ambiguous;
        const folds = this.platformFoldsStringEquality;

        for (const row of rows) {
            // A mapping with no external ID cannot be looked up by one. Skipping it keeps a bad
            // row out of the index instead of taking the whole batch's matching down with it.
            const externalID = row.ExternalSystemRecordID;
            if (typeof externalID !== 'string' || externalID === '') continue;

            index.Exact.set(externalID, row.EntityRecordID);

            // Left empty on an exact-comparison platform, so the folded lookup can never answer
            // there — the exact map alone is what the database's own `IN (…)` decided.
            if (!folds) continue;

            const norm = normalizeExternalID(externalID);
            const seen = index.Normalized.get(norm);
            if (seen === undefined) index.Normalized.set(norm, row.EntityRecordID);
            else if (seen !== row.EntityRecordID) ambiguous.add(norm);
        }

        for (const key of ambiguous) index.Normalized.delete(key);
        return index;
    }

    /**
     * True when the platform's `=` on string columns is case- and trailing-blank-insensitive, so
     * the JS-side fold in {@link normalizeExternalID} reproduces what the database already did.
     *
     * SQL Server, under the default `SQL_Latin1_General_CP1_CI_AS` collation, is. PostgreSQL is
     * not: `text`/`varchar` equality there is exact on both counts. Folding on PG would make the
     * batch index return a mapping the per-record query would never return — the record would be
     * UPDATED onto someone else's row instead of created, which is the one error direction this
     * whole index is built to avoid. A provider with no dialect (client-side) gets `false`, the
     * conservative answer.
     */
    private get platformFoldsStringEquality(): boolean {
        const provider = this.ProviderToUse;
        // `PlatformKey` rather than `Dialect.PlatformKey`: the provider's `Dialect` getter
        // memoizes the dialect object, so reading the platform through it answers from whatever
        // was cached first. The platform is the property being asked about anyway.
        return provider instanceof DatabaseProviderBase && provider.PlatformKey === 'sqlserver';
    }

    /**
     * Resolves a single record by checking for an existing MJ match.
     */
    private async resolveSingleRecord(
        record: MappedRecord,
        entityMap: ICompanyIntegrationEntityMap,
        keyFields: ICompanyIntegrationFieldMap[],
        conflictResolution: ConflictResolution,
        contextUser: UserInfo,
        mapIndex?: RecordMapIndex | null,
        keyIndex?: KeyMatchIndex | null,
        instanceCode?: string | null
    ): Promise<MappedRecord> {
        if (record.ExternalRecord.IsDeleted) {
            return this.resolveDeletedRecord(record, entityMap, contextUser, mapIndex);
        }

        const existingMatch = await this.findExistingRecordWithAmbiguity(
            record, entityMap, keyFields, contextUser, mapIndex, keyIndex, instanceCode
        );

        if (existingMatch.AmbiguousCandidateIDs && existingMatch.AmbiguousCandidateIDs.length > 1) {
            const strategy = ParseMatchStrategy(entityMap.MatchStrategy);
            if (strategy.OnAmbiguousMatch === 'SkipAndQuarantine') {
                return {
                    ...record,
                    ChangeType: 'Skip',
                    AmbiguousMatch: true,
                    AmbiguousCandidateIDs: existingMatch.AmbiguousCandidateIDs,
                };
            }
            const resolved = this.resolveExistingRecord(record, existingMatch.MatchedID!, conflictResolution);
            return {
                ...resolved,
                AmbiguousMatch: true,
                AmbiguousCandidateIDs: existingMatch.AmbiguousCandidateIDs,
            };
        }

        if (existingMatch.MatchedID) {
            return this.resolveExistingRecord(record, existingMatch.MatchedID, conflictResolution);
        }

        return { ...record, ChangeType: 'Create' };
    }

    /**
     * Handles records marked as deleted in the external system.
     */
    private async resolveDeletedRecord(
        record: MappedRecord,
        entityMap: ICompanyIntegrationEntityMap,
        contextUser: UserInfo,
        mapIndex?: RecordMapIndex | null
    ): Promise<MappedRecord> {
        const existingID = await this.findRecordMapEntry(
            entityMap.CompanyIntegrationID,
            record.ExternalRecord.ExternalID,
            entityMap.EntityID,
            contextUser,
            mapIndex
        );

        if (existingID) {
            return { ...record, ChangeType: 'Delete', MatchedMJRecordID: existingID };
        }

        return { ...record, ChangeType: 'Skip' };
    }

    /**
     * Determines change type for a record that matches an existing MJ record.
     */
    private resolveExistingRecord(
        record: MappedRecord,
        existingID: string,
        conflictResolution: ConflictResolution
    ): MappedRecord {
        if (conflictResolution === 'Manual') {
            return { ...record, ChangeType: 'Skip', MatchedMJRecordID: existingID };
        }
        return { ...record, ChangeType: 'Update', MatchedMJRecordID: existingID };
    }

    /**
     * Attempts to find an existing MJ record by identity (PK) or, failing that, by the
     * configured key fields — then falls back to the CompanyIntegrationRecordMap.
     *
     * The direct lookup is attempted whenever it CAN resolve something:
     *  - the mapped record carries a complete PK (single OR composite) — the identity case,
     *    and the same key the apply path will address the row by; or
     *  - key fields are configured — the fallback case, for mapping external records onto
     *    pre-existing MJ rows whose PK the external system does not know.
     *
     * Previously a single-PK entity with no configured key fields skipped this entirely and
     * relied on the record map alone — so a record whose map row was missing (or truncated;
     * see `LoadAllRecordMaps`) re-CREATED a row whose PK already existed. Integration shadow
     * tables are exactly this shape: a single soft PK holding the external ID.
     */
    private async findExistingRecordWithAmbiguity(
        record: MappedRecord,
        entityMap: ICompanyIntegrationEntityMap,
        keyFields: ICompanyIntegrationFieldMap[],
        contextUser: UserInfo,
        mapIndex?: RecordMapIndex | null,
        keyIndex?: KeyMatchIndex | null,
        instanceCode?: string | null
    ): Promise<{ MatchedID: string | null; AmbiguousCandidateIDs?: string[] }> {
        if (keyFields.length > 0 || this.hasCompleteMappedPrimaryKey(record, instanceCode)) {
            const keyLookup = await this.lookupByKeyFields(record, keyFields, contextUser, keyIndex, instanceCode);
            if (keyLookup.MatchedID) return keyLookup;
        }

        const mapMatch = await this.findRecordMapEntry(
            entityMap.CompanyIntegrationID,
            record.ExternalRecord.ExternalID,
            entityMap.EntityID,
            contextUser,
            mapIndex
        );
        return { MatchedID: mapMatch };
    }

    /**
     * Answers the identity/key lookup from the batch prefetch when it can, and only issues the
     * per-record query when the prefetch neither found the record nor proved it absent.
     */
    private async lookupByKeyFields(
        record: MappedRecord,
        keyFields: ICompanyIntegrationFieldMap[],
        contextUser: UserInfo,
        keyIndex?: KeyMatchIndex | null,
        instanceCode?: string | null
    ): Promise<{ MatchedID: string | null; AmbiguousCandidateIDs?: string[] }> {
        if (keyIndex) {
            const criteria = this.buildMatchCriteria(record, keyFields, instanceCode);
            if (criteria) {
                const key = this.criteriaKey(criteria.Fields, criteria.Values);
                const matched = keyIndex.Matched.get(key);
                if (matched) {
                    const candidates = keyIndex.AmbiguousCandidates.get(key);
                    return { MatchedID: matched, AmbiguousCandidateIDs: candidates };
                }
                if (keyIndex.Unmatched.has(key)) return { MatchedID: null };
            }
        }
        return this.findByKeyFields(record, keyFields, contextUser, instanceCode);
    }

    /**
     * Returns the entity's primary-key fields (soft PKs included — integration shadow tables
     * carry no physical key, so `PrimaryKeys` is populated from `additionalSchemaInfo` and is
     * still the natural identity).
     */
    private primaryKeyFieldsFor(mjEntityName: string): Array<{ Name: string }> {
        const entityInfo = this.ProviderToUse.EntityByName(mjEntityName);
        return entityInfo?.PrimaryKeys ?? [];
    }

    /** True when the mapped data carries a non-empty value for EVERY PK field (or asserts IS NULL for __mj_integration_InstanceCode on a legacy NULL-code connection). */
    private hasCompleteMappedPrimaryKey(record: MappedRecord, instanceCode?: string | null): boolean {
        const pkFields = this.primaryKeyFieldsFor(record.MJEntityName);
        if (pkFields.length === 0) return false;
        const effectiveInstanceCode =
            instanceCode?.trim() ||
            (record.MappedFields[INSTANCE_CODE_COLUMN] != null
                ? String(record.MappedFields[INSTANCE_CODE_COLUMN]).trim() || null
                : null);
        return pkFields.every(f => {
            if (SerializeKeyValue(record.MappedFields[f.Name]) !== '') return true;
            return f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase() && effectiveInstanceCode === null;
        });
    }

    /**
     * Searches for an existing MJ record, using ONE definition of identity.
     *
     * **The unified rule (tasks.md PR 2 item 3).** The entity's primary key — including a
     * soft PK, which is what integration shadow tables carry — is the single definition of
     * record identity, for matching AND for saving. Configured key fields (`IsKeyField`) are
     * a *fallback lookup* for records whose PK the mapped data does not carry, never a
     * competing identity.
     *
     * Concretely: when the mapped record carries a COMPLETE PK, match on the PK alone. The
     * apply path already addresses the record by its PK (`CreateRecord.extractMappedPrimaryKey`
     * → `InnerLoad`), so matching on anything else is exactly how a record could match one row
     * and then be written to another — or match a row whose PK then collides on save. When the
     * PK is absent or partial (e.g. mapping external records onto pre-existing MJ rows keyed by
     * a server-assigned UUID), fall back to the configured key fields, plus whatever PK parts
     * ARE present to narrow the result. The configured key must be complete too: with a part
     * missing it identifies nothing, and the record map decides.
     *
     * The returned ID is always the PK values in `PrimaryKeys` order, '|'-joined — the same
     * format `ExternalID`/`EntityRecordID` use — so the caller can load the row directly.
     */
    private entityHasInstanceCodeColumn(mjEntityName: string): boolean {
        const entityInfo = this.ProviderToUse.EntityByName(mjEntityName);
        if (!entityInfo) return false;
        return entityInfo.Fields.some(
            f => !f.IsVirtual && f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
    }

    private async findByKeyFields(
        record: MappedRecord,
        keyFields: ICompanyIntegrationFieldMap[],
        contextUser: UserInfo,
        instanceCode?: string | null
    ): Promise<{ MatchedID: string | null; AmbiguousCandidateIDs?: string[] }> {
        const pkFields = this.primaryKeyFieldsFor(record.MJEntityName);
        const match = this.buildMatchCriteria(record, keyFields, instanceCode);
        if (!match) return { MatchedID: null };

        const rv = new RunView();
        const result = await rv.RunView<Record<string, string>>({
            EntityName: record.MJEntityName,
            ExtraFilter: this.criteriaToSQL(match),
            Fields: pkFields.map(f => f.Name),
            MaxRows: 2,
            ResultType: 'simple',
            // Per-record lookup that only reads Results — a hit fills the 2-row page, which would
            // otherwise trigger the provider's fallback COUNT as a second round trip per record.
            SkipTotalRowCount: true,
        }, contextUser);

        if (!result.Success || result.Results.length === 0) return { MatchedID: null };

        // Return all PK values joined with '|' — matches the ExternalID format
        // written by BaseRESTIntegrationConnector.ToExternalRecord for composite PKs.
        const candidateIDs = result.Results.map(row =>
            pkFields.map(f => row[f.Name] ?? '').join('|')
        );
        const uniqueCandidates = Array.from(new Set(candidateIDs));
        return {
            MatchedID: uniqueCandidates[0],
            AmbiguousCandidateIDs: uniqueCandidates.length > 1 ? uniqueCandidates : undefined,
        };
    }

    /**
     * Builds the field/value criteria that identify a record, applying the item-3 identity rule:
     * a COMPLETE primary key matches on the PK alone; otherwise the COMPLETE configured key plus
     * whatever PK parts are present. Returns null when neither key is complete: half a key matches rows
     * that belong to other records, and would do so ahead of the record's own record map.
     *
     * Field/value pairs (rather than pre-rendered SQL) so the same criteria can be rendered as a
     * filter clause AND used as a local lookup key when a whole batch is resolved in one query.
     */
    private buildMatchCriteria(
        record: MappedRecord,
        keyFields: ICompanyIntegrationFieldMap[],
        instanceCode?: string | null
    ): MatchCriteria | null {
        const pkFields = this.primaryKeyFieldsFor(record.MJEntityName);
        if (pkFields.length === 0) return null;

        const effectiveInstanceCode =
            instanceCode?.trim() ||
            (record.MappedFields[INSTANCE_CODE_COLUMN] != null
                ? String(record.MappedFields[INSTANCE_CODE_COLUMN]).trim() || null
                : null);
        const pkHasInstanceCol = pkFields.some(
            f => f.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        const shouldScopeByInstance =
            effectiveInstanceCode !== null && this.entityHasInstanceCodeColumn(record.MJEntityName);
        const shouldScopeNullInstance = effectiveInstanceCode === null && pkHasInstanceCol;

        // serializeKeyValue mirrors the write-side coercion (objects → JSON, not "[object Object]")
        // so an object-valued key filters against the value actually stored in the column. An empty string is
        // its way of saying the part is missing: null, undefined and '' identify nothing, 0 and false do.
        const pk: MatchCriteria = { Fields: [], Values: [] };
        for (const pkField of pkFields) {
            const value = SerializeKeyValue(record.MappedFields[pkField.Name]);
            if (value === '') {
                if (pkField.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase() && shouldScopeNullInstance) {
                    pk.Fields.push(pkField.Name);
                    pk.Values.push(null);
                }
                continue;
            }
            pk.Fields.push(pkField.Name);
            pk.Values.push(value);
        }

        // Complete PK → identity match, on the PK alone (plus instance code when the table carries it).
        if (pk.Fields.length === pkFields.length) {
            if (
                shouldScopeByInstance &&
                !pk.Fields.some(f => f.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase())
            ) {
                pk.Fields.push(INSTANCE_CODE_COLUMN);
                pk.Values.push(effectiveInstanceCode);
            }
            return pk;
        }

        // Partial/absent PK → key fields first, then the PK parts we do have, to narrow.
        // A field can be both a key field and a PK part; `A='x' AND A='x'` is noise, so dedup
        // by name (both read the same MappedFields entry, so the values cannot disagree).
        const merged: MatchCriteria = { Fields: [], Values: [] };
        const add = (field: string, value: string | null) => {
            if (merged.Fields.some(f => f.toLowerCase() === field.toLowerCase())) return;
            merged.Fields.push(field);
            merged.Values.push(value);
        };
        for (const kf of keyFields) {
            const value = SerializeKeyValue(record.MappedFields[kf.DestinationFieldName]);
            if (value === '') {
                // The instance code is scoped below, where a connection without one asserts NULL.
                if (kf.DestinationFieldName.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()) continue;
                return null;
            }
            add(kf.DestinationFieldName, value);
        }
        for (let i = 0; i < pk.Fields.length; i++) add(pk.Fields[i], pk.Values[i]);
        if (merged.Fields.length > 0 && shouldScopeByInstance) {
            add(INSTANCE_CODE_COLUMN, effectiveInstanceCode);
        } else if (merged.Fields.length > 0 && shouldScopeNullInstance) {
            add(INSTANCE_CODE_COLUMN, null);
        }

        return merged.Fields.length > 0 ? merged : null;
    }

    /**
     * Quotes a value as a SQL string literal for a `RunView` `ExtraFilter`.
     *
     * `ExtraFilter` is SQL text, not a parameter list, so literals must be escaped here rather
     * than bound. Where the provider is a database provider this defers to its dialect — the same
     * rule `RecordMapBatch`'s read path uses, so the two cannot disagree about a value.
     * `IMetadataProvider` in general carries no dialect (a client-side provider has none), so the
     * fallback is ANSI quote-doubling, which is what both supported platforms do.
     *
     * Every value quoted here — external IDs and key-field values alike — is compared against an
     * nvarchar column, so it goes through {@link quoteTextLiteral} rather than the dialect's bare
     * `QuoteStringLiteral`: on SQL Server the bare form is a *varchar* literal and silently drops
     * any character outside the database's collation codepage before the comparison.
     */
    private quoteLiteral(value: string): string {
        const provider = this.ProviderToUse;
        return provider instanceof DatabaseProviderBase
            ? QuoteTextLiteral(value, provider.Dialect)
            : `'${value.replace(/'/g, "''")}'`;
    }

    /**
     * Renders criteria as a filter clause.
     *
     * ANSI double-quoted identifiers — portable across SQL Server (QUOTED_IDENTIFIER ON, the
     * driver default) and Postgres (exact-case; integration columns are lowercase). Plain
     * identifiers break on a column named for a reserved word (e.g. a soft PK named
     * `open`/`order`); brackets would fix SQL Server but break Postgres, so double-quote.
     */
    private criteriaToSQL(criteria: MatchCriteria): string {
        return criteria.Fields
            .map((f, i) => {
                const v = criteria.Values[i];
                return v === null ? `"${f}" IS NULL` : `"${f}" = ${this.quoteLiteral(v)}`;
            })
            .join(' AND ');
    }

    /**
     * Order-independent local lookup key for a criteria set (and for a row read back for it).
     *
     * `\0` delimits both within and between pairs, because neither a field name nor a value can
     * contain it and no printable delimiter can make that guarantee. With a space, field `A B`
     * = `C` and field `A` = `B C` both render `A B C` — and since this key is what decides which
     * row answers which criteria, a collision attributes a row to the wrong record.
     */
    private criteriaKey(fields: string[], values: Array<string | null>): string {
        return fields
            .map((f, i) => [f, values[i]] as const)
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map(([f, v]) => `${f}\0${v === null ? '\x01NULL' : v}`)
            .join('\0');
    }

    /**
     * Resolves the identity/key lookup for a WHOLE batch in one query per criteria shape,
     * instead of one query per record (tasks.md PR 2 item 5).
     *
     * Records are grouped by entity + the exact set of fields they match on, so every record in
     * a group produces a structurally identical AND-clause; the group's clauses are OR-ed into a
     * single read and the rows attributed back locally by the same field/value pairs that built
     * the filter. A 500-record batch of an integration shadow table (single soft PK) collapses
     * from 500 reads to 1.
     *
     * Attribution is deliberately conservative. `Matched` holds records we found a row for;
     * `Unmatched` holds records we can PROVE have no row — only populated when the group's read
     * returned nothing at all, so a record whose row exists but whose local key comparison
     * differs from the database's (case-insensitive collation, numeric/date formatting) is left
     * in neither set and falls back to its own query. A false "unmatched" would create a
     * duplicate, so it is never inferred.
     *
     * This half is pure: it builds the reads without issuing them, so every group goes out as one
     * leg of the batch's single {@link RunView.RunViews} call. {@link MatchEngine.buildKeyMatchIndex}
     * attributes the results back.
     */
    private buildKeyMatchGroups(
        records: MappedRecord[],
        keyFields: ICompanyIntegrationFieldMap[],
        instanceCode?: string | null
    ): KeyMatchGroup[] {
        const bySignature = new Map<string, { EntityName: string; Criteria: MatchCriteria[] }>();
        for (const record of records) {
            if (record.ExternalRecord.IsDeleted) continue;
            if (keyFields.length === 0 && !this.hasCompleteMappedPrimaryKey(record, instanceCode)) continue;
            const criteria = this.buildMatchCriteria(record, keyFields, instanceCode);
            if (!criteria) continue;
            // `\0`-delimited for the same reason CriteriaKey is: entity `AB` + field `C` and
            // entity `A` + field `BC` would otherwise share a signature, merging two entities
            // into one group that then reads whichever entity landed first.
            const signature = `${record.MJEntityName}\0${[...criteria.Fields].sort().join('\0')}`;
            const group = bySignature.get(signature) ?? { EntityName: record.MJEntityName, Criteria: [] };
            group.Criteria.push(criteria);
            if (!bySignature.has(signature)) bySignature.set(signature, group);
        }

        const groups: KeyMatchGroup[] = [];
        for (const group of bySignature.values()) {
            const pkFields = this.primaryKeyFieldsFor(group.EntityName);
            if (pkFields.length === 0) continue;

            // Distinct clause sets only — a batch commonly repeats the same external record.
            const clauses = new Map<string, MatchCriteria>();
            for (const c of group.Criteria) clauses.set(this.criteriaKey(c.Fields, c.Values), c);

            const lookupFields = group.Criteria[0].Fields;
            groups.push({
                PKFields: pkFields,
                LookupFields: lookupFields,
                Clauses: clauses,
                Params: {
                    EntityName: group.EntityName,
                    ExtraFilter: Array.from(clauses.values())
                        .map(c => `(${this.criteriaToSQL(c)})`)
                        .join(' OR '),
                    Fields: Array.from(new Set([...pkFields.map(f => f.Name), ...lookupFields])),
                    IgnoreMaxRows: true, // a batch's matches can exceed the entity's default row cap
                    ResultType: 'simple',
                },
            });
        }

        return groups;
    }

    /**
     * Attributes the batched group reads back to their criteria, positionally, in the order
     * {@link MatchEngine.buildKeyMatchGroups} emitted them.
     *
     * Returns null if any group read failed — callers then use the original per-record path.
     */
    private buildKeyMatchIndex(groups: KeyMatchGroup[], results: RunViewResult[]): KeyMatchIndex | null {
        const index: KeyMatchIndex = { Matched: new Map(), AmbiguousCandidates: new Map(), Unmatched: new Set() };

        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            const result = results[i];
            if (!result?.Success) return null;

            const rows = result.Results as Array<Record<string, unknown>>;
            for (const row of rows) {
                const rowKey = this.criteriaKey(
                    group.LookupFields,
                    group.LookupFields.map(f => (row[f] == null ? null : SerializeKeyValue(row[f])))
                );
                const pkVal = group.PKFields.map(f => (row[f.Name] as string | null) ?? '').join('|');
                const existingFirst = index.Matched.get(rowKey);
                if (existingFirst === undefined) {
                    index.Matched.set(rowKey, pkVal);
                } else if (existingFirst !== pkVal) {
                    const list = index.AmbiguousCandidates.get(rowKey) ?? [existingFirst];
                    if (!list.includes(pkVal)) {
                        list.push(pkVal);
                    }
                    index.AmbiguousCandidates.set(rowKey, list);
                }
            }

            // Only a completely empty read proves absence for the whole group (see doc above).
            if (rows.length === 0) {
                for (const key of group.Clauses.keys()) index.Unmatched.add(key);
            }
        }

        return index;
    }

    /**
     * Checks the CompanyIntegrationRecordMap for a previous external↔MJ mapping.
     */
    private async findRecordMapEntry(
        companyIntegrationID: string,
        externalID: string,
        entityID: string,
        contextUser: UserInfo,
        mapIndex?: RecordMapIndex | null
    ): Promise<string | null> {
        // The batch prefetch read every mapping for this batch's external IDs in one query, so
        // a hit here is the same answer the per-record query would give.
        //
        // Concluding ABSENCE from the index is the delicate part, and it is only sound because the
        // index is consulted the same two ways the database compared: exactly, then folded the way
        // a default collation folds (normalizeExternalID). Two cases the index cannot speak for —
        // an ambiguous fold, and an empty ID that was never in the `IN (…)` list — fall through to
        // the per-record query below and let the database answer.
        if (mapIndex && externalID) {
            const exact = mapIndex.Exact.get(externalID);
            if (exact !== undefined) return exact;
            const folded = normalizeExternalID(externalID);
            const near = mapIndex.Normalized.get(folded);
            if (near !== undefined) return near;
            // Ambiguous fold: several mappings collapse onto this key and the index cannot say
            // which one the database would pick. Fall through and let it decide.
            if (!mapIndex.Ambiguous.has(folded)) return null;
        }

        const rv = new RunView();
        const quotedExternalID = this.quoteLiteral(externalID);
        const result = await rv.RunView<{ EntityRecordID: string }>({
            EntityName: 'MJ: Company Integration Record Maps',
            ExtraFilter:
                `CompanyIntegrationID='${companyIntegrationID}' ` +
                `AND ExternalSystemRecordID=${quotedExternalID} ` +
                `AND EntityID='${entityID}'`,
            Fields: ['EntityRecordID'],
            MaxRows: 1,
            ResultType: 'simple',
            // CRITICAL: this lookup decides CREATE vs UPDATE for an incoming record. It MUST read
            // committed state — a cached null (from a lookup made before this record's map existed)
            // would make a re-sync of a changed record wrongly CREATE → duplicate-key on the dest.
            BypassCache: true,
            // Per-record lookup that only reads Results — a hit fills the 1-row page, which would
            // otherwise trigger the provider's fallback COUNT as a second round trip per record.
            SkipTotalRowCount: true,
        }, contextUser);

        if (!result.Success || result.Results.length === 0) return null;
        return result.Results[0].EntityRecordID;
    }
}
