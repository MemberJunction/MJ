import { createHash, randomUUID } from 'node:crypto';
import {
    DatabaseProviderBase,
    Metadata,
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntityMapEntity,
    MJCompanyIntegrationFieldMapEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, NormalizeUUID } from '@memberjunction/global';
import {
    FormatEscapedCompositeKey,
    type FlatFileEntitySliceSpec,
    type FlatFileFieldMappingEntry,
    type FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';

/** Maximum column width of CompanyIntegrationEntityMap.ExternalObjectName (NVARCHAR(500)). */
const MAX_EXTERNAL_OBJECT_NAME_LENGTH = 500;
/** Maximum column width of CompanyIntegrationEntityMap.ExternalObjectLabel and FieldMap field-name columns (NVARCHAR(500)). */
const MAX_MAP_TEXT_LENGTH = 500;

/** Outcome returned after synchronizing a saved flat-file layout into native MJ Integration maps. */
export interface FlatFileEntityMapSyncResult {
    /** Number of `MJ: Company Integration Entity Maps` records created or updated. */
    SyncedEntityMapCount: number;
    /** Number of `MJ: Company Integration Field Maps` records created or updated. */
    SyncedFieldMapCount: number;
}

/** Injectable syncer callback mirroring a confirmed flat-file layout into native MJ Integration maps. */
export type FlatFileEntityMapSyncer = (
    companyIntegrationID: string,
    layout: FlatFileSavedLayout,
    contextUser: UserInfo
) => Promise<FlatFileEntityMapSyncResult>;

/** Minimal metadata provider surface required by {@link SyncFlatFileLayoutToEntityMaps}. */
export type FlatFileEntityMapMetadataProvider = Pick<IMetadataProvider, 'Entities' | 'GetEntityObject'>;

/**
 * Synchronizes a confirmed multi-entity {@link FlatFileSavedLayout} into native
 * `MJ: Company Integration Entity Maps` and `MJ: Company Integration Field Maps` records so
 * flat-file mappings are visible and inspectable alongside standard integration pipelines.
 */
export async function SyncFlatFileLayoutToEntityMaps(
    companyIntegrationID: string,
    layout: FlatFileSavedLayout,
    contextUser: UserInfo,
    metadataProvider?: FlatFileEntityMapMetadataProvider,
    runViewProvider?: IRunViewProvider
): Promise<FlatFileEntityMapSyncResult> {
    const slices = layout.MappingSpec.EntitySlices;
    if (!companyIntegrationID || slices.length === 0) {
        return { SyncedEntityMapCount: 0, SyncedFieldMapCount: 0 };
    }

    const md = metadataProvider ?? new Metadata();
    const dbProvider = resolveDbProvider(metadataProvider, runViewProvider);
    const rv = new RunView(runViewProvider ?? dbProvider ?? null);
    const existingEntityMaps = await loadExistingEntityMaps(rv, dbProvider, companyIntegrationID, contextUser);

    const entitiesById = IndexByUUID(md.Entities);
    const entitiesByName = new Map<string, EntityInfo>();
    for (const entity of md.Entities) {
        entitiesByName.set(entity.Name.trim().toLowerCase(), entity);
    }

    const existingMapsByKey = new Map<string, MJCompanyIntegrationEntityMapEntity>();
    for (const em of existingEntityMaps) {
        existingMapsByKey.set(buildEntityMapKey(em.ExternalObjectName, em.EntityID), em);
    }

    const effectiveSliceIds = slices.map((s, idx) => s.SliceID.trim() || `slice-${idx + 1}`);
    const activeSliceIdsLower = new Set<string>(effectiveSliceIds.map(id => id.toLowerCase()));

    // Count (baseObjectName, entityId) pairs so multi-slice mappings targeting the same sheet + entity don't collide.
    const basePairCounts = new Map<string, number>();
    for (let i = 0; i < slices.length; i++) {
        const entityInfo = resolveTargetEntityInfo(entitiesById, entitiesByName, slices[i]);
        if (!entityInfo) continue;
        const baseName = resolveBaseExternalObjectName(slices[i], i, effectiveSliceIds[i]);
        const key = buildEntityMapKey(baseName, entityInfo.ID);
        basePairCounts.set(key, (basePairCounts.get(key) ?? 0) + 1);
    }

    let syncedEntityMapCount = 0;
    let syncedFieldMapCount = 0;
    const activeEntityMapKeys = new Set<string>();

    for (let i = 0; i < slices.length; i++) {
        const slice = slices[i];
        const entityInfo = resolveTargetEntityInfo(entitiesById, entitiesByName, slice);
        if (!entityInfo) {
            continue;
        }

        const effectiveSliceID = effectiveSliceIds[i];
        const baseObjectName = resolveBaseExternalObjectName(slice, i, effectiveSliceID);
        const collidesWithinLayout = (basePairCounts.get(buildEntityMapKey(baseObjectName, entityInfo.ID)) ?? 0) > 1;
        const rawSliceSuffix = `::${effectiveSliceID}`;
        // Clamp slice suffix so layout/hash disambiguation tails are never truncated away by the 500-char limit.
        const clampedSliceSuffix = collidesWithinLayout ? clampString(rawSliceSuffix, 200) : '';
        const layoutSuffix = `${clampedSliceSuffix}::${(layout.LayoutID || `layout-${i + 1}`).slice(0, 32)}`;

        // Prefer reusing an EntityMap already owned by THIS layout (even if previously layout-disambiguated)
        // before considering the bare baseObjectName slot, preventing ID churn when another layout's map becomes Inactive.
        const existingOwnedByLayout = findExistingMapOwnedByLayout(
            existingEntityMaps,
            layout,
            entityInfo.ID,
            effectiveSliceID,
            baseObjectName,
            activeEntityMapKeys,
            activeSliceIdsLower
        );

        let externalObjectName: string;
        let entityMapKey: string;
        let existingMap: MJCompanyIntegrationEntityMapEntity | undefined;

        if (existingOwnedByLayout) {
            externalObjectName = existingOwnedByLayout.ExternalObjectName;
            entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
            existingMap = existingOwnedByLayout;
        } else {
            externalObjectName = collidesWithinLayout
                ? clampExternalObjectName(baseObjectName, clampedSliceSuffix)
                : clampExternalObjectName(baseObjectName);
            entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
            existingMap = existingMapsByKey.get(entityMapKey);

            // Never overwrite a non-flat-file EntityMap (active or configured) OR any EntityMap
            // (active or inactive) owned by another flat-file layout, or a slot already claimed in this sync.
            if (
                activeEntityMapKeys.has(entityMapKey) ||
                (existingMap && isOccupiedByDifferentOwner(existingMap, layout))
            ) {
                externalObjectName = clampExternalObjectName(baseObjectName, layoutSuffix);
                entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
                existingMap = existingMapsByKey.get(entityMapKey);

                const maxDisambigAttempts = 100;
                let attempt = 1;
                while (
                    attempt <= maxDisambigAttempts &&
                    (activeEntityMapKeys.has(entityMapKey) ||
                        (existingMap && isOccupiedByDifferentOwner(existingMap, layout)))
                ) {
                    const disambigHash = createHash('sha256')
                        .update(`${layout.LayoutID}:${effectiveSliceID}:${i}:${attempt}`)
                        .digest('hex')
                        .slice(0, 12);
                    const retrySuffix = `${clampedSliceSuffix}::${disambigHash}`;
                    externalObjectName = clampExternalObjectName(baseObjectName, retrySuffix);
                    entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
                    existingMap = existingMapsByKey.get(entityMapKey);
                    attempt++;
                }
                if (
                    activeEntityMapKeys.has(entityMapKey) ||
                    (existingMap && isOccupiedByDifferentOwner(existingMap, layout))
                ) {
                    externalObjectName = clampExternalObjectName('flatfile', `::${randomUUID()}`);
                    entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
                    existingMap = existingMapsByKey.get(entityMapKey);
                }
            }
        }

        activeEntityMapKeys.add(entityMapKey);

        const entityMap = await upsertEntityMap(
            md,
            existingMap,
            companyIntegrationID,
            externalObjectName,
            entityInfo,
            slice,
            effectiveSliceID,
            layout.LayoutID,
            layout.FingerprintHash,
            i + 1,
            contextUser
        );
        existingMapsByKey.set(entityMapKey, entityMap);
        syncedEntityMapCount++;

        const fieldCount = await syncFieldMapsForEntityMap(
            md,
            rv,
            dbProvider,
            entityMap.ID,
            slice.FieldMappings,
            entityInfo,
            contextUser
        );
        syncedFieldMapCount += fieldCount;
    }

    // Deactivate only stale flat-file-managed EntityMaps belonging to THIS layout (never clobbering other saved layouts).
    for (const stale of existingEntityMaps) {
        const staleKey = buildEntityMapKey(stale.ExternalObjectName, stale.EntityID);
        if (
            !activeEntityMapKeys.has(staleKey) &&
            belongsToSyncedFlatFileLayout(stale, layout) &&
            stale.Status !== 'Inactive'
        ) {
            stale.Status = 'Inactive';
            stale.SyncEnabled = false;
            const saved = await stale.Save();
            if (!saved) {
                throw new Error(
                    `Failed to deactivate removed flat-file EntityMap '${stale.ExternalObjectName}': ` +
                        `${stale.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        }
    }

    return {
        SyncedEntityMapCount: syncedEntityMapCount,
        SyncedFieldMapCount: syncedFieldMapCount,
    };
}

function resolveDbProvider(
    md: FlatFileEntityMapMetadataProvider | undefined,
    rv: IRunViewProvider | undefined
): DatabaseProviderBase | null {
    if (md instanceof DatabaseProviderBase) return md;
    if (rv instanceof DatabaseProviderBase) return rv;
    if (md instanceof Metadata) {
        const unwrapped = Metadata.Provider; // global-provider-ok: Metadata instances proxy Metadata.Provider; unwrap caller-supplied Metadata wrapper to inspect Dialect
        return unwrapped instanceof DatabaseProviderBase ? unwrapped : null;
    }
    if (md || rv) return null;
    const fallback = md ?? Metadata.Provider;
    return fallback instanceof DatabaseProviderBase ? fallback : null;
}

function parseFlatFileMapOwnership(
    entityMap: MJCompanyIntegrationEntityMapEntity
): { IsFlatFile: boolean; SliceID: string; LayoutID: string; FingerprintHash: string } {
    if (!entityMap.Configuration) {
        return { IsFlatFile: false, SliceID: '', LayoutID: '', FingerprintHash: '' };
    }
    try {
        const parsed: unknown = JSON.parse(entityMap.Configuration);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { IsFlatFile: false, SliceID: '', LayoutID: '', FingerprintHash: '' };
        }
        const cfg = parsed as Record<string, unknown>;
        const managedBy = typeof cfg['ManagedBy'] === 'string' ? cfg['ManagedBy'].trim() : '';
        const sliceId = typeof cfg['FlatFileSliceID'] === 'string' ? cfg['FlatFileSliceID'].trim() : '';
        const mapLayoutId = typeof cfg['LayoutID'] === 'string' ? cfg['LayoutID'].trim() : '';
        const mapFingerprint =
            typeof cfg['LayoutFingerprintHash'] === 'string' ? cfg['LayoutFingerprintHash'].trim() : '';
        const isManagedFlatFile =
            sliceId.length > 0 ||
            (managedBy === 'FlatFileImportWizard' && (mapLayoutId.length > 0 || mapFingerprint.length > 0));
        if (!isManagedFlatFile) {
            return { IsFlatFile: false, SliceID: '', LayoutID: '', FingerprintHash: '' };
        }
        return { IsFlatFile: true, SliceID: sliceId, LayoutID: mapLayoutId, FingerprintHash: mapFingerprint };
    } catch {
        return { IsFlatFile: false, SliceID: '', LayoutID: '', FingerprintHash: '' };
    }
}

function findExistingMapOwnedByLayout(
    existingEntityMaps: readonly MJCompanyIntegrationEntityMapEntity[],
    layout: FlatFileSavedLayout,
    entityID: string,
    sliceID: string,
    baseObjectName: string,
    alreadyClaimedKeys: ReadonlySet<string>,
    activeSliceIdsLower: ReadonlySet<string>
): MJCompanyIntegrationEntityMapEntity | undefined {
    const normalizedEntityID = NormalizeUUID(entityID);
    const sliceIdLower = sliceID.trim().toLowerCase();
    const baseLower = baseObjectName.trim().toLowerCase();
    let fallbackMatch: MJCompanyIntegrationEntityMapEntity | undefined;

    for (const em of existingEntityMaps) {
        if (NormalizeUUID(em.EntityID) !== normalizedEntityID) {
            continue;
        }
        const key = buildEntityMapKey(em.ExternalObjectName, em.EntityID);
        if (alreadyClaimedKeys.has(key)) {
            continue;
        }
        if (!belongsToSyncedFlatFileLayout(em, layout)) {
            continue;
        }
        const ownership = parseFlatFileMapOwnership(em);
        const ownedSliceLower = ownership.SliceID.toLowerCase();
        if (sliceIdLower.length > 0 && ownedSliceLower === sliceIdLower) {
            return em;
        }
        // Never allow a fallback name match to steal an EntityMap explicitly owned by a sibling active slice.
        if (ownedSliceLower.length > 0 && activeSliceIdsLower.has(ownedSliceLower) && ownedSliceLower !== sliceIdLower) {
            continue;
        }
        const extLower = em.ExternalObjectName.trim().toLowerCase();
        if (extLower === baseLower || extLower.startsWith(`${baseLower}::`)) {
            fallbackMatch ??= em;
        }
    }
    return fallbackMatch;
}

function isOccupiedByDifferentOwner(
    entityMap: MJCompanyIntegrationEntityMapEntity,
    layout: FlatFileSavedLayout
): boolean {
    const ownership = parseFlatFileMapOwnership(entityMap);
    // Preserve non-flat-file (manual/connector) EntityMaps when active OR carrying configuration
    // (e.g. a temporarily paused manual map) rather than overwriting their configuration/FieldMaps.
    if (!ownership.IsFlatFile) {
        const hasNonEmptyConfig =
            typeof entityMap.Configuration === 'string' && entityMap.Configuration.trim().length > 0;
        return entityMap.Status !== 'Inactive' || hasNonEmptyConfig;
    }
    if (!ownership.LayoutID && !ownership.FingerprintHash) {
        return false;
    }
    // Any flat-file EntityMap (active or inactive) belonging to another saved layout stays owned by that layout.
    return !belongsToSyncedFlatFileLayout(entityMap, layout);
}

function belongsToSyncedFlatFileLayout(
    entityMap: MJCompanyIntegrationEntityMapEntity,
    layout: FlatFileSavedLayout
): boolean {
    const ownership = parseFlatFileMapOwnership(entityMap);
    if (!ownership.IsFlatFile) {
        return false;
    }
    const targetLayoutId = layout.LayoutID?.trim() ?? '';
    // When both the map and the synced layout have explicit LayoutIDs, compare LayoutIDs directly
    // (never fall through to FingerprintHash, which two multi-sheet layouts sharing sheets[0] both hold).
    if (ownership.LayoutID && targetLayoutId) {
        return ownership.LayoutID.toLowerCase() === targetLayoutId.toLowerCase();
    }
    // Legacy maps lacking both LayoutID and LayoutFingerprintHash are not deactivated when syncing a named LayoutID.
    if (!ownership.LayoutID && !ownership.FingerprintHash) {
        return targetLayoutId.length === 0;
    }
    if (ownership.FingerprintHash && layout.FingerprintHash) {
        return ownership.FingerprintHash === layout.FingerprintHash;
    }
    return false;
}

function buildEntityMapKey(externalObjectName: string, entityID: string): string {
    return `${externalObjectName.trim().toLowerCase()}|${NormalizeUUID(entityID)}`;
}

function buildFieldMapKey(sourceField: string, destinationField: string): string {
    return FormatEscapedCompositeKey([
        sourceField.trim().toLowerCase(),
        destinationField.trim().toLowerCase(),
    ]);
}

function buildEqualityFilter(dbProvider: DatabaseProviderBase | null, column: string, value: string): string {
    if (dbProvider) {
        return `${dbProvider.Dialect.QuoteIdentifier(column)}=${dbProvider.Dialect.QuoteStringLiteral(value)}`;
    }
    return `${column}='${EscapeSQLString(value)}'`;
}

async function loadExistingEntityMaps(
    rv: RunView,
    dbProvider: DatabaseProviderBase | null,
    companyIntegrationID: string,
    contextUser: UserInfo
): Promise<MJCompanyIntegrationEntityMapEntity[]> {
    const res = await rv.RunView<MJCompanyIntegrationEntityMapEntity>(
        {
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: buildEqualityFilter(dbProvider, 'CompanyIntegrationID', companyIntegrationID),
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser
    );
    if (!res.Success) {
        throw new Error(
            `Failed to load existing Company Integration Entity Maps for '${companyIntegrationID}': ` +
                `${res.ErrorMessage ?? 'unknown error'}`
        );
    }
    return res.Results ?? [];
}

function resolveTargetEntityInfo(
    entitiesById: ReturnType<typeof IndexByUUID<EntityInfo>>,
    entitiesByName: ReadonlyMap<string, EntityInfo>,
    slice: FlatFileEntitySliceSpec
): EntityInfo | undefined {
    if (slice.TargetEntityID) {
        const byId = entitiesById.Get(slice.TargetEntityID);
        if (byId) return byId;
    }
    return entitiesByName.get(slice.TargetEntityName.trim().toLowerCase());
}

function resolveBaseExternalObjectName(
    slice: FlatFileEntitySliceSpec,
    index: number,
    effectiveSliceID?: string
): string {
    const sheet = (slice.SourceSheetName ?? '').trim();
    const file = (slice.SourceFileName ?? '').trim();
    if (file && sheet && file.toLowerCase() !== sheet.toLowerCase()) {
        return `${file}::${sheet}`;
    }
    return sheet || file || effectiveSliceID || slice.SliceID.trim() || `flat-file-slice-${index + 1}`;
}

function clampString(value: string, maxLength: number): string {
    return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function clampExternalObjectName(baseName: string, suffix?: string): string {
    if (!suffix) {
        return clampString(baseName, MAX_EXTERNAL_OBJECT_NAME_LENGTH);
    }
    const clampedSuffix = clampString(suffix, MAX_EXTERNAL_OBJECT_NAME_LENGTH);
    const maxBaseLength = Math.max(0, MAX_EXTERNAL_OBJECT_NAME_LENGTH - clampedSuffix.length);
    return `${clampString(baseName, maxBaseLength)}${clampedSuffix}`;
}

async function upsertEntityMap(
    md: FlatFileEntityMapMetadataProvider,
    existing: MJCompanyIntegrationEntityMapEntity | undefined,
    companyIntegrationID: string,
    externalObjectName: string,
    entityInfo: EntityInfo,
    slice: FlatFileEntitySliceSpec,
    effectiveSliceID: string,
    layoutID: string,
    fingerprintHash: string,
    priority: number,
    contextUser: UserInfo
): Promise<MJCompanyIntegrationEntityMapEntity> {
    const entityMap =
        existing ??
        (await md.GetEntityObject<MJCompanyIntegrationEntityMapEntity>(
            'MJ: Company Integration Entity Maps',
            contextUser
        ));
    if (!entityMap) {
        throw new Error(`Could not instantiate 'MJ: Company Integration Entity Maps' for '${externalObjectName}'.`);
    }

    if (!existing) {
        entityMap.CompanyIntegrationID = companyIntegrationID;
        entityMap.ExternalObjectName = externalObjectName;
        entityMap.EntityID = entityInfo.ID;
        entityMap.SyncDirection = 'Pull';
        entityMap.ConflictResolution = 'SourceWins';
        entityMap.DeleteBehavior = 'DoNothing';
    }

    entityMap.ExternalObjectLabel = clampString(
        slice.SourceSheetName || slice.SourceFileName || externalObjectName,
        MAX_MAP_TEXT_LENGTH
    );
    // Keep mirrored flat-file EntityMaps disabled for generic RunSync (which lacks flat-file key/ref/expansion
    // orchestration) while keeping Status='Active' so operators can inspect mappings in the Visual Field Editor.
    entityMap.SyncEnabled = false;
    entityMap.Priority = priority;
    entityMap.Status = 'Active';
    entityMap.Configuration = JSON.stringify({
        ManagedBy: 'FlatFileImportWizard',
        FlatFileSliceID: effectiveSliceID,
        LayoutID: layoutID,
        LayoutFingerprintHash: fingerprintHash,
        SourceFileName: slice.SourceFileName,
        SourceSheetName: slice.SourceSheetName,
        ExternalKeyColumns: slice.ExternalKeyColumns,
        RowExpansion: slice.RowExpansion ?? null,
        ReferenceMappings: slice.ReferenceMappings ?? [],
    });

    const saved = await entityMap.Save();
    if (!saved) {
        throw new Error(
            `Failed to sync flat-file EntityMap '${externalObjectName}' -> '${entityInfo.Name}': ` +
                `${entityMap.LatestResult?.CompleteMessage ?? 'unknown error'}`
        );
    }
    return entityMap;
}

async function syncFieldMapsForEntityMap(
    md: FlatFileEntityMapMetadataProvider,
    rv: RunView,
    dbProvider: DatabaseProviderBase | null,
    entityMapID: string,
    mappings: readonly FlatFileFieldMappingEntry[],
    entityInfo: EntityInfo,
    contextUser: UserInfo
): Promise<number> {
    const existingRes = await rv.RunView<MJCompanyIntegrationFieldMapEntity>(
        {
            EntityName: 'MJ: Company Integration Field Maps',
            ExtraFilter: buildEqualityFilter(dbProvider, 'EntityMapID', entityMapID),
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser
    );
    if (!existingRes.Success) {
        throw new Error(
            `Failed to load existing Company Integration Field Maps for EntityMap '${entityMapID}': ` +
                `${existingRes.ErrorMessage ?? 'unknown error'}`
        );
    }
    const existingFields = existingRes.Results ?? [];
    const existingFieldsByKey = new Map<string, MJCompanyIntegrationFieldMapEntity>();
    for (const row of existingFields) {
        existingFieldsByKey.set(buildFieldMapKey(row.SourceFieldName, row.DestinationFieldName), row);
    }

    const entityFieldsByName = new Map(
        entityInfo.Fields.map(f => [f.Name.trim().toLowerCase(), f])
    );
    if (entityInfo.IsChildType && Array.isArray(entityInfo.AllParentFields)) {
        for (const parentField of entityInfo.AllParentFields) {
            const lower = parentField.Name.trim().toLowerCase();
            const existing = entityFieldsByName.get(lower);
            if (!existing || existing.IsVirtual || existing.ReadOnly) {
                entityFieldsByName.set(lower, parentField);
            }
        }
    }

    const activeKeys = new Set<string>();
    let count = 0;
    for (let i = 0; i < mappings.length; i++) {
        const fm = mappings[i];
        const sourceCol = clampString(fm.SourceColumn.trim(), MAX_MAP_TEXT_LENGTH);
        const destField = clampString(fm.DestinationField.trim(), MAX_MAP_TEXT_LENGTH);
        const trimmedTransform = typeof fm.TransformPipelineJson === 'string' ? fm.TransformPipelineJson.trim() : '';
        const hasSyntheticSource =
            fm.DefaultValue != null || (trimmedTransform.length > 0 && trimmedTransform !== '[]');
        if (!destField || (!sourceCol && !hasSyntheticSource)) {
            continue;
        }

        const fieldKey = buildFieldMapKey(sourceCol, destField);
        activeKeys.add(fieldKey);
        const existingField = existingFieldsByKey.get(fieldKey);
        const fieldMap =
            existingField ??
            (await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>(
                'MJ: Company Integration Field Maps',
                contextUser
            ));
        if (!fieldMap) {
            throw new Error(`Could not instantiate 'MJ: Company Integration Field Maps' for '${sourceCol}' -> '${destField}'.`);
        }

        const entityField = entityFieldsByName.get(destField.toLowerCase());

        if (!existingField) {
            fieldMap.EntityMapID = entityMapID;
            fieldMap.SourceFieldName = sourceCol;
            fieldMap.DestinationFieldName = destField;
            fieldMap.Direction = 'SourceToDest';
        }

        fieldMap.SourceFieldLabel = clampString(sourceCol || destField, MAX_MAP_TEXT_LENGTH);
        fieldMap.DestinationFieldLabel = clampString(entityField?.DisplayNameOrName ?? destField, MAX_MAP_TEXT_LENGTH);
        fieldMap.TransformPipeline = fm.TransformPipelineJson ?? null;
        fieldMap.IsKeyField = Boolean(fm.IsKeyField);
        const hasDefault = entityField
            ? (entityField.HasDefaultValue ?? Boolean(entityField.DefaultValue?.trim()))
            : false;
        fieldMap.IsRequired = entityField ? !entityField.AllowsNull && !hasDefault : false;
        fieldMap.DefaultValue = fm.DefaultValue ?? null;
        fieldMap.Priority = i + 1;
        fieldMap.Status = 'Active';

        const saved = await fieldMap.Save();
        if (!saved) {
            throw new Error(
                `Failed to sync flat-file FieldMap '${sourceCol}' -> '${destField}': ` +
                    `${fieldMap.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        existingFieldsByKey.set(fieldKey, fieldMap);
        count++;
    }

    for (const stale of existingFields) {
        const staleKey = buildFieldMapKey(stale.SourceFieldName, stale.DestinationFieldName);
        if (!activeKeys.has(staleKey) && stale.Status !== 'Inactive') {
            stale.Status = 'Inactive';
            const saved = await stale.Save();
            if (!saved) {
                throw new Error(
                    `Failed to deactivate removed flat-file FieldMap '${stale.SourceFieldName}' -> '${stale.DestinationFieldName}': ` +
                        `${stale.LatestResult?.CompleteMessage ?? 'unknown error'}`
                );
            }
        }
    }

    return count;
}
