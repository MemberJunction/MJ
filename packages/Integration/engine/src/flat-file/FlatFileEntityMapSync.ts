import {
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
import type {
    FlatFileEntitySliceSpec,
    FlatFileFieldMappingEntry,
    FlatFileSavedLayout,
} from '@memberjunction/integration-engine-base';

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
    const existingEntityMaps = await loadExistingEntityMaps(rv, companyIntegrationID, contextUser);

    const entitiesById = IndexByUUID(md.Entities);
    const entitiesByName = new Map<string, EntityInfo>();
    for (const entity of md.Entities) {
        entitiesByName.set(entity.Name.trim().toLowerCase(), entity);
    }

    const existingMapsByKey = new Map<string, MJCompanyIntegrationEntityMapEntity>();
    for (const em of existingEntityMaps) {
        existingMapsByKey.set(buildEntityMapKey(em.ExternalObjectName, em.EntityID), em);
    }

    let syncedEntityMapCount = 0;
    let syncedFieldMapCount = 0;

    for (let i = 0; i < slices.length; i++) {
        const slice = slices[i];
        const entityInfo = resolveTargetEntityInfo(entitiesById, entitiesByName, slice);
        if (!entityInfo) {
            continue;
        }

        const externalObjectName = resolveExternalObjectName(slice, i);
        const existingMap = existingMapsByKey.get(buildEntityMapKey(externalObjectName, entityInfo.ID));

        const entityMap = await upsertEntityMap(
            md,
            existingMap,
            companyIntegrationID,
            externalObjectName,
            entityInfo,
            slice,
            layout.FingerprintHash,
            i + 1,
            contextUser
        );
        existingMapsByKey.set(buildEntityMapKey(externalObjectName, entityInfo.ID), entityMap);
        syncedEntityMapCount++;

        const fieldCount = await syncFieldMapsForEntityMap(
            md,
            rv,
            entityMap.ID,
            slice.FieldMappings,
            entityInfo,
            contextUser
        );
        syncedFieldMapCount += fieldCount;
    }

    return {
        SyncedEntityMapCount: syncedEntityMapCount,
        SyncedFieldMapCount: syncedFieldMapCount,
    };
}

function buildEntityMapKey(externalObjectName: string, entityID: string): string {
    return `${externalObjectName.trim().toLowerCase()}|${NormalizeUUID(entityID)}`;
}

function buildFieldMapKey(sourceField: string, destinationField: string): string {
    return `${sourceField.trim().toLowerCase()}|${destinationField.trim().toLowerCase()}`;
}

async function loadExistingEntityMaps(
    rv: RunView,
    companyIntegrationID: string,
    contextUser: UserInfo
): Promise<MJCompanyIntegrationEntityMapEntity[]> {
    const escapedID = EscapeSQLString(companyIntegrationID);
    const res = await rv.RunView<MJCompanyIntegrationEntityMapEntity>(
        {
            EntityName: 'MJ: Company Integration Entity Maps',
            ExtraFilter: `CompanyIntegrationID='${escapedID}'`,
            ResultType: 'entity_object',
        },
        contextUser
    );
    return res.Success ? (res.Results ?? []) : [];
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

function resolveExternalObjectName(slice: FlatFileEntitySliceSpec, index: number): string {
    const sheet = (slice.SourceSheetName ?? '').trim();
    const file = (slice.SourceFileName ?? '').trim();
    if (file && sheet && file.toLowerCase() !== sheet.toLowerCase()) {
        return `${file}::${sheet}`;
    }
    return sheet || file || slice.SliceID || `flat-file-slice-${index + 1}`;
}

async function upsertEntityMap(
    md: FlatFileEntityMapMetadataProvider,
    existing: MJCompanyIntegrationEntityMapEntity | undefined,
    companyIntegrationID: string,
    externalObjectName: string,
    entityInfo: EntityInfo,
    slice: FlatFileEntitySliceSpec,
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
    entityMapID: string,
    mappings: readonly FlatFileFieldMappingEntry[],
    entityInfo: EntityInfo,
    contextUser: UserInfo
): Promise<number> {
    const escapedMapID = EscapeSQLString(entityMapID);
    const existingRes = await rv.RunView<MJCompanyIntegrationFieldMapEntity>(
        {
            EntityName: 'MJ: Company Integration Field Maps',
            ExtraFilter: `EntityMapID='${escapedMapID}'`,
            ResultType: 'entity_object',
        },
        contextUser
    );
    const existingFields = existingRes.Success ? (existingRes.Results ?? []) : [];
    const existingFieldsByKey = new Map<string, MJCompanyIntegrationFieldMapEntity>();
    for (const row of existingFields) {
        existingFieldsByKey.set(buildFieldMapKey(row.SourceFieldName, row.DestinationFieldName), row);
    }

    const entityFieldsByName = new Map(
        entityInfo.Fields.map(f => [f.Name.trim().toLowerCase(), f])
    );

    let count = 0;
    for (let i = 0; i < mappings.length; i++) {
        const fm = mappings[i];
        const sourceCol = fm.SourceColumn.trim();
        const destField = fm.DestinationField.trim();
        if (!sourceCol || !destField) {
            continue;
        }

        const fieldKey = buildFieldMapKey(sourceCol, destField);
        const existingField = existingFieldsByKey.get(fieldKey);
        const fieldMap =
            existingField ??
            (await md.GetEntityObject<MJCompanyIntegrationFieldMapEntity>(
                'MJ: Company Integration Field Maps',
                contextUser
            ));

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
        fieldMap.IsRequired = entityField ? !entityField.AllowsNull && !entityField.DefaultValue : false;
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

    return count;
}
