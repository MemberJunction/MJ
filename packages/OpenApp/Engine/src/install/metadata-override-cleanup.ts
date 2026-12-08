import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    type IMetadataProvider,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
} from '@memberjunction/core';
import {
    AreOverrideFieldValuesEqual,
    DeserializeOverrideFieldValue,
    type MJMetadataOverrideEntity,
    SerializeOverrideFieldValue,
    ValidateMetadataOverrideTargetForRestore,
} from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { AppInstallCallbacks } from '../types/open-app-types.js';

const METADATA_OVERRIDE_APPLY_OPERATION_KEY = 'MetadataOverride.Apply';

export interface CleanupAppMetadataOverridesResult {
    readonly ReParentedCount: number;
    readonly RestoredCoreCount: number;
    readonly DeletedCount: number;
    readonly MutatedEntityNames: string[];
}

/**
 * Cleans up `MJ: Metadata Overrides` rows owned by an Open App being uninstalled BEFORE
 * `DeleteAppOwnedApplications` deletes the app's `MJ: Applications` row(s):
 *
 * 1. Re-parents any surviving child overrides (`child.ParentID` pointing at a removed override)
 *    to the nearest surviving ancestor (or `null`).
 * 2. For any removed active override that was the un-superseded leaf targeting a surviving
 *    Core/other-app record, restores the root removed override's `StoredCoreValue` onto the
 *    target record via validated `BaseEntity.Save()`.
 * 3. Deletes the uninstalled app's `MetadataOverride` rows in leaf-to-root order so the
 *    self-referential `FK_MetadataOverride_Parent` constraint never blocks removal.
 */
export async function CleanupAppMetadataOverrides(
    provider: IMetadataProvider,
    applicationIds: readonly string[],
    contextUser: UserInfo,
    callbacks?: AppInstallCallbacks,
): Promise<CleanupAppMetadataOverridesResult> {
    const uniqueAppIds = Array.from(new UUIDSet(applicationIds.filter((id) => Boolean(id))));
    if (uniqueAppIds.length === 0) {
        return { ReParentedCount: 0, RestoredCoreCount: 0, DeletedCount: 0, MutatedEntityNames: [] };
    }

    const hasOverrideEntity = provider.Entities.some(
        (e) => e.Name.toLowerCase() === 'mj: metadata overrides',
    );
    if (!hasOverrideEntity) {
        return { ReParentedCount: 0, RestoredCoreCount: 0, DeletedCount: 0, MutatedEntityNames: [] };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const appIdList = uniqueAppIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const removedRes = await rv.RunView<MJMetadataOverrideEntity>(
        {
            EntityName: 'MJ: Metadata Overrides',
            ExtraFilter: `ApplicationID IN (${appIdList})`,
            ResultType: 'entity_object',
            BypassCache: true,
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!removedRes.Success || removedRes.Results.length === 0) {
        return { ReParentedCount: 0, RestoredCoreCount: 0, DeletedCount: 0, MutatedEntityNames: [] };
    }

    const removedOverrides = removedRes.Results;
    const removedIds = new UUIDSet(removedOverrides.map((r) => r.ID));
    const mutatedEntities = new Set<string>();
    let reParentedCount = 0;
    let restoredCoreCount = 0;
    let deletedCount = 0;

    // Group removed overrides by (EntityID, RecordID, FieldName).
    const groups = new Map<string, MJMetadataOverrideEntity[]>();
    for (const row of removedOverrides) {
        const entityBucket = row.EntityID ? NormalizeUUID(row.EntityID) : 'null';
        const key = `${entityBucket}::${row.RecordID}::${row.FieldName.trim().toLowerCase()}`;
        const list = groups.get(key) ?? [];
        list.push(row);
        groups.set(key, list);
    }

    for (const removedGroup of groups.values()) {
        const sample = removedGroup[0];
        const filter = buildTargetFieldFilter(sample.EntityID, sample.RecordID, sample.FieldName);
        const allFieldRes = await rv.RunView<MJMetadataOverrideEntity>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: filter,
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        const allFieldRows = allFieldRes.Success && allFieldRes.Results.length > 0
            ? allFieldRes.Results
            : removedGroup;

        const allById = new UUIDMap<MJMetadataOverrideEntity>();
        for (const row of allFieldRows) {
            allById.Set(row.ID, row);
        }

        const surviving = allFieldRows.filter((row) => !removedIds.Has(row.ID));
        const removedInGroup = allFieldRows.filter((row) => removedIds.Has(row.ID));

        // 1. Re-parent surviving children whose ParentID is being removed.
        for (const survivor of surviving) {
            if (!survivor.ParentID || !removedIds.Has(survivor.ParentID)) {
                continue;
            }
            const nextParentId = resolveNearestSurvivingAncestor(survivor.ParentID, allById, removedIds);
            survivor.ParentID = nextParentId;
            const saved = await survivor.Save();
            if (saved) {
                reParentedCount++;
            } else {
                callbacks?.OnWarn?.(
                    'Metadata',
                    `Could not re-parent surviving Metadata Override '${survivor.ID}': ${
                        survivor.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`,
                );
            }
        }

        // 2. Restore StoredCoreValue ONLY when no surviving Active/Conflict override remains AND a
        //    removed Active/Conflict override is still the live value on the surviving target record.
        //    Never clobber Core or admin edits when the removed override was CoreChanged, Invalid,
        //    Orphaned, or Disabled, or when the live DB value no longer matches the removed chain.
        const isAppliedOverrideStatus = (status: MJMetadataOverrideEntity['Status']): boolean =>
            status === 'Active' || status === 'Conflict';
        const hasSurvivingActive = surviving.some((row) => isAppliedOverrideStatus(row.Status));
        const removedActive = removedInGroup.filter((row) => isAppliedOverrideStatus(row.Status));
        if (!hasSurvivingActive && removedActive.length > 0 && sample.EntityID) {
            const rootRemoved = findRootMostRemoved(removedActive, removedIds);
            const expectedRemovedOverrideValues = removedActive.map((r) => r.OverrideValue ?? null);
            const restoredEntityName = await restoreCoreValueOnSurvivingRecord(
                provider,
                contextUser,
                sample.EntityID,
                sample.RecordID,
                sample.FieldName,
                rootRemoved.StoredCoreValue ?? null,
                expectedRemovedOverrideValues,
                callbacks,
            );
            if (restoredEntityName) {
                restoredCoreCount++;
                mutatedEntities.add(restoredEntityName);
            }
        }

        // 3. Delete removed overrides in leaf-to-root order so FK_MetadataOverride_Parent never blocks.
        const orderedForDelete = sortLeafToRoot(removedInGroup);
        for (const doomed of orderedForDelete) {
            try {
                const deleted = await doomed.Delete();
                if (deleted) {
                    deletedCount++;
                } else {
                    callbacks?.OnWarn?.(
                        'Metadata',
                        `Could not delete app Metadata Override '${doomed.ID}': ${
                            doomed.LatestResult?.CompleteMessage ?? 'unknown error'
                        }`,
                    );
                }
            } catch (err: unknown) {
                callbacks?.OnWarn?.(
                    'Metadata',
                    `Failed deleting app Metadata Override '${doomed.ID}': ${
                        err instanceof Error ? err.message : String(err)
                    }`,
                );
            }
        }
    }

    return {
        ReParentedCount: reParentedCount,
        RestoredCoreCount: restoredCoreCount,
        DeletedCount: deletedCount,
        MutatedEntityNames: Array.from(mutatedEntities),
    };
}

function buildTargetFieldFilter(
    entityId: string | null | undefined,
    recordId: string,
    fieldName: string,
): string {
    const entityPredicate = entityId
        ? `EntityID = '${EscapeSQLString(entityId)}'`
        : 'EntityID IS NULL';
    return `${entityPredicate} AND RecordID = '${EscapeSQLString(recordId)}' AND LOWER(FieldName) = LOWER('${EscapeSQLString(fieldName.trim())}')`;
}

function resolveNearestSurvivingAncestor(
    startParentId: string,
    allById: UUIDMap<MJMetadataOverrideEntity>,
    removedIds: UUIDSet,
): string | null {
    const visited = new UUIDSet();
    let cursor: string | null = startParentId;
    while (cursor && !visited.Has(cursor)) {
        visited.Add(cursor);
        if (!removedIds.Has(cursor)) {
            return cursor;
        }
        const node = allById.Get(cursor);
        cursor = node?.ParentID ?? null;
    }
    return null;
}

function findRootMostRemoved(
    removedActive: readonly MJMetadataOverrideEntity[],
    removedIds: UUIDSet,
): MJMetadataOverrideEntity {
    const root = removedActive.find((r) => !r.ParentID || !removedIds.Has(r.ParentID));
    return root ?? removedActive[0];
}

function sortLeafToRoot(rows: readonly MJMetadataOverrideEntity[]): MJMetadataOverrideEntity[] {
    const byId = new UUIDMap<MJMetadataOverrideEntity>();
    for (const r of rows) {
        byId.Set(r.ID, r);
    }

    const depthOf = (row: MJMetadataOverrideEntity): number => {
        let depth = 0;
        const visited = new UUIDSet();
        let cur: MJMetadataOverrideEntity | undefined = row;
        while (cur?.ParentID && !visited.Has(cur.ID)) {
            visited.Add(cur.ID);
            const parent = byId.Get(cur.ParentID);
            if (!parent) break;
            depth++;
            cur = parent;
        }
        return depth;
    };

    return [...rows].sort((a, b) => depthOf(b) - depthOf(a));
}

async function restoreCoreValueOnSurvivingRecord(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    entityId: string,
    recordId: string,
    fieldName: string,
    storedCoreValue: string | null,
    expectedRemovedOverrideValues: readonly (string | null)[],
    callbacks?: AppInstallCallbacks,
): Promise<string | null> {
    const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, entityId));
    if (!entityInfo) {
        return null;
    }
    const fieldInfo = entityInfo.Fields.find(
        (f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase(),
    );
    if (!fieldInfo) {
        return null;
    }

    // Re-enforce Layer 1 (AllowMetadataOverrides), universal exclusions, and registered Layer 2/3 policy.
    const securityError = ValidateMetadataOverrideTargetForRestore(entityInfo, fieldInfo);
    if (securityError) {
        callbacks?.OnWarn?.(
            'Metadata',
            `Skipping StoredCoreValue restore on '${entityInfo.Name}.${fieldInfo.Name}' during uninstall: ${securityError}`,
        );
        return null;
    }

    let compositeKey: CompositeKey;
    try {
        compositeKey = CompositeKey.FromRecordID(entityInfo, recordId);
        if (compositeKey.KeyValuePairs.length === 0) {
            return null;
        }
    } catch {
        return null;
    }

    const target = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);
    const loaded = await target.InnerLoad(compositeKey);
    if (!loaded) {
        return null;
    }

    // Only restore StoredCoreValue if the live target record still holds one of the removed
    // override chain's OverrideValues (never overwrite newer Core or manual admin changes).
    const currentSerialized = SerializeOverrideFieldValue(target.Get(fieldInfo.Name), fieldInfo);
    const liveMatchesRemovedChain = expectedRemovedOverrideValues.some((overrideVal) =>
        AreOverrideFieldValuesEqual(currentSerialized, overrideVal, fieldInfo),
    );
    if (!liveMatchesRemovedChain) {
        return null;
    }

    const decoded = DeserializeOverrideFieldValue(storedCoreValue, fieldInfo);
    if (!decoded.Success) {
        callbacks?.OnWarn?.(
            'Metadata',
            `Could not decode StoredCoreValue for '${entityInfo.Name}.${fieldInfo.Name}' during uninstall: ${
                decoded.ErrorMessage ?? 'invalid value'
            }`,
        );
        return null;
    }

    try {
        let saved = false;
        const performRestore = async (): Promise<void> => {
            target.Set(fieldInfo.Name, decoded.Value);
            const syncVal = target.Validate();
            if (!syncVal.Success) {
                throw new Error(syncVal.Errors.map((e) => e.Message).join('; '));
            }
            const asyncVal = await target.ValidateAsync();
            if (!asyncVal.Success) {
                throw new Error(asyncVal.Errors.map((e) => e.Message).join('; '));
            }
            saved = await target.Save();
            if (!saved) {
                throw new Error(target.LatestResult?.CompleteMessage ?? 'target Save() returned false');
            }
        };
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: METADATA_OVERRIDE_APPLY_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] },
            async () => {
                if (provider instanceof DatabaseProviderBase) {
                    await RunInEntityTransaction(provider, performRestore);
                } else {
                    await performRestore();
                }
            },
        );
        return saved ? entityInfo.Name : null;
    } catch (err: unknown) {
        callbacks?.OnWarn?.(
            'Metadata',
            `Could not restore StoredCoreValue on '${entityInfo.Name}[${recordId}].${fieldInfo.Name}': ${
                err instanceof Error ? err.message : String(err)
            }`,
        );
        return null;
    }
}
