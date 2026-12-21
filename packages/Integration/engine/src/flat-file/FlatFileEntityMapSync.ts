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
    const rv = new RunView(runViewProvider ?? null);
    const dbProvider = resolveDbProvider(metadataProvider, runViewProvider);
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

    // Count (baseObjectName, entityId) pairs so multi-slice mappings targeting the same sheet + entity don't collide.
    const basePairCounts = new Map<string, number>();
    for (let i = 0; i < slices.length; i++) {
        const entityInfo = resolveTargetEntityInfo(entitiesById, entitiesByName, slices[i]);
        if (!entityInfo) continue;
        const baseName = resolveBaseExternalObjectName(slices[i], i);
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

        const baseObjectName = resolveBaseExternalObjectName(slice, i);
        const collidesWithinLayout = (basePairCounts.get(buildEntityMapKey(baseObjectName, entityInfo.ID)) ?? 0) > 1;
        const externalObjectName = clampExternalObjectName(
            collidesWithinLayout ? `${baseObjectName}::${slice.SliceID || `slice-${i + 1}`}` : baseObjectName
        );
        const entityMapKey = buildEntityMapKey(externalObjectName, entityInfo.ID);
        activeEntityMapKeys.add(entityMapKey);
        const existingMap = existingMapsByKey.get(entityMapKey);

        const entityMap = await upsertEntityMap(
            md,
            existingMap,
            companyIntegrationID,
            externalObjectName,
            entityInfo,
            slice,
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
    if (md || rv) return null;
    const fallback = md ?? Metadata.Provider;
    return fallback instanceof DatabaseProviderBase ? fallback : null;
}

function belongsToSyncedFlatFileLayout(
    entityMap: MJCompanyIntegrationEntityMapEntity,
    layout: FlatFileSavedLayout
): boolean {
    if (!entityMap.Configuration) {
        return false;
    }
    try {
        const parsed: unknown = JSON.parse(entityMap.Configuration);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return false;
        }
        const cfg = parsed as Record<string, unknown>;
        const sliceId = typeof cfg['FlatFileSliceID'] === 'string' ? cfg['FlatFileSliceID'].trim() : '';
        if (sliceId.length === 0) {
            return false;
        }
        const mapLayoutId = typeof cfg['LayoutID'] === 'string' ? cfg['LayoutID'].trim() : '';
        const mapFingerprint =
            typeof cfg['LayoutFingerprintHash'] === 'string' ? cfg['LayoutFingerprintHash'].trim() : '';
        // If neither layout ID nor fingerprint was recorded on the existing flat-file map, treat it as belonging to this layout.
        if (!mapLayoutId && !mapFingerprint) {
            return true;
        }
        if (mapLayoutId && layout.LayoutID && mapLayoutId.toLowerCase() === layout.LayoutID.trim().toLowerCase()) {
            return true;
        }
        if (mapFingerprint && layout.FingerprintHash && mapFingerprint === layout.FingerprintHash) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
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

function resolveBaseExternalObjectName(slice: FlatFileEntitySliceSpec, index: number): string {
    const sheet = (slice.SourceSheetName ?? '').trim();
    const file = (slice.SourceFileName ?? '').trim();
    if (file && sheet && file.toLowerCase() !== sheet.toLowerCase()) {
        return `${file}::${sheet}`;
    }
    return sheet || file || slice.SliceID || `flat-file-slice-${index + 1}`;
}

function clampExternalObjectName(name: string): string {
    return name.length > MAX_EXTERNAL_OBJECT_NAME_LENGTH
        ? name.slice(0, MAX_EXTERNAL_OBJECT_NAME_LENGTH)
        : name;
}

async function upsertEntityMap(
    md: FlatFileEntityMapMetadataProvider,
    existing: MJCompanyIntegrationEntityMapEntity | undefined,
    companyIntegrationID: string,
    externalObjectName: string,
    entityInfo: EntityInfo,
    slice: FlatFileEntitySliceSpec,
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

    entityMap.ExternalObjectLabel = slice.SourceSheetName || slice.SourceFileName || externalObjectName;
    entityMap.SyncEnabled = true;
    entityMap.Priority = priority;
    entityMap.Status = 'Active';
    entityMap.Configuration = JSON.stringify({
        FlatFileSliceID: slice.SliceID,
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

    const activeKeys = new Set<string>();
    let count = 0;
    for (let i = 0; i < mappings.length; i++) {
        const fm = mappings[i];
        const sourceCol = fm.SourceColumn.trim();
        const destField = fm.DestinationField.trim();
        if (!sourceCol || !destField) {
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

        fieldMap.SourceFieldLabel = sourceCol;
        fieldMap.DestinationFieldLabel = entityField?.DisplayNameOrName ?? destField;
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
