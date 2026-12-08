import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    type EntityFieldInfo,
    EntityFieldTSType,
    type IMetadataProvider,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    ValidateMetadataOverrideTargetForRestore,
} from '@memberjunction/core';
import type { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { AppInstallCallbacks } from '../types/open-app-types.js';

const METADATA_OVERRIDE_APPLY_OPERATION_KEY = 'MetadataOverride.Apply';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CleanupAppMetadataOverridesResult {
    readonly ReParentedCount: number;
    readonly RestoredCoreCount: number;
    readonly DeletedCount: number;
    readonly MutatedEntityNames: string[];
}

/**
 * Fast pre-check returning `true` only when `MJ: Metadata Overrides` metadata is present on
 * `provider` AND at least one app-scoped (`ApplicationID IS NOT NULL`) override row exists.
 * Avoids downloading app migration tarballs during uninstall of schema-less or shared-schema
 * apps when no app-scoped Metadata Overrides exist in the database.
 */
export async function HasAnyAppMetadataOverrides(
    provider: IMetadataProvider | null | undefined,
    contextUser: UserInfo,
): Promise<boolean> {
    if (!provider || !Array.isArray(provider.Entities)) {
        return false;
    }
    const hasOverrideEntity = provider.Entities.some(
        (e) => e.Name.toLowerCase() === 'mj: metadata overrides',
    );
    if (!hasOverrideEntity) {
        return false;
    }
    const rv =
        typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Metadata Overrides',
            ExtraFilter: 'ApplicationID IS NOT NULL',
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    return res.Success && Array.isArray(res.Results) && res.Results.length > 0;
}

/**
 * Cleans up `MJ: Metadata Overrides` rows owned by an Open App being uninstalled BEFORE
 * `DeleteAppOwnedApplications` deletes the app's `MJ: Applications` row(s):
 *
 * 1. Re-parents any surviving child overrides (`child.ParentID` pointing at a removed override)
 *    to the nearest surviving ancestor (or `null`).
 * 2. For any removed `Active`/`Conflict` override that was the un-superseded leaf targeting a
 *    surviving Core/other-app record whose live value still matches the removed chain's
 *    `OverrideValue`, restores the root removed override's `StoredCoreValue` inside
 *    `MetadataOverride.Apply` authority scope via validated `BaseEntity.Save()` (enforcing
 *    fail-closed Layer 1/2/3 security policy).
 * 3. Deletes the uninstalled app's `MetadataOverride` rows in leaf-to-root order so the
 *    self-referential `FK_MetadataOverride_Parent` constraint never blocks removal.
 */
export async function CleanupAppMetadataOverrides(
    provider: IMetadataProvider | null | undefined,
    applicationIds: readonly string[],
    contextUser: UserInfo,
    callbacks?: AppInstallCallbacks,
): Promise<CleanupAppMetadataOverridesResult> {
    const empty: CleanupAppMetadataOverridesResult = {
        ReParentedCount: 0,
        RestoredCoreCount: 0,
        DeletedCount: 0,
        MutatedEntityNames: [],
    };
    const uniqueAppIds = Array.from(new UUIDSet(applicationIds.filter((id) => Boolean(id))));
    if (uniqueAppIds.length === 0 || !provider || !Array.isArray(provider.Entities)) {
        return empty;
    }

    const hasOverrideEntity = provider.Entities.some(
        (e) => e.Name.toLowerCase() === 'mj: metadata overrides',
    );
    if (!hasOverrideEntity) {
        return empty;
    }

    const rv =
        typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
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
    if (!removedRes.Success || !Array.isArray(removedRes.Results) || removedRes.Results.length === 0) {
        return empty;
    }

    const removedOverrides = removedRes.Results;
    const removedIds = new UUIDSet(removedOverrides.map((r) => r.ID));
    const mutatedEntities = new Set<string>();
    let reParentedCount = 0;
    let restoredCoreCount = 0;
    let deletedCount = 0;

    // Group removed overrides by target (EntityID, RecordID, FieldName) so each field's DAG is processed together.
    const groups = new Map<string, MJMetadataOverrideEntity[]>();
    for (const row of removedOverrides) {
        const key = `${row.EntityID ? NormalizeUUID(row.EntityID) : 'null'}::${row.RecordID.trim().toLowerCase()}::${row.FieldName.trim().toLowerCase()}`;
        const list = groups.get(key) ?? [];
        list.push(row);
        groups.set(key, list);
    }

    for (const removedInGroup of groups.values()) {
        const sample = removedInGroup[0];
        // Load ALL overrides (removed + surviving) on this target field so we can re-parent accurately.
        const fieldFilter = buildTargetFieldFilter(sample.EntityID, sample.RecordID, sample.FieldName);
        const allFieldRes = await rv.RunView<MJMetadataOverrideEntity>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: fieldFilter,
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        const allFieldRows = allFieldRes.Success && Array.isArray(allFieldRes.Results) ? allFieldRes.Results : removedInGroup;
        const allById = new UUIDMap<MJMetadataOverrideEntity>();
        for (const r of allFieldRows) {
            allById.Set(r.ID, r);
        }

        // 1. Re-parent surviving children whose ParentID points at a doomed app override.
        const surviving = allFieldRows.filter((r) => !removedIds.Has(r.ID));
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

function isUuidField(field: Pick<EntityFieldInfo, 'Type'>): boolean {
    const sqlType = (field.Type ?? '').trim().toLowerCase();
    return sqlType === 'uniqueidentifier' || sqlType === 'uuid';
}

function isJsonField(field: Pick<EntityFieldInfo, 'JSONType'>): boolean {
    return typeof field.JSONType === 'string' && field.JSONType.trim().length > 0;
}

function canonicalJsonStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJsonStringify(item))).join(',')}]`;
    }
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function serializeCleanupFieldValue(value: unknown, field: EntityFieldInfo): string | null {
    if (value === null || value === undefined) {
        return null;
    }
    if (field.TSType === EntityFieldTSType.Boolean) {
        const str = String(value).trim().toLowerCase();
        return value === true || value === 1 || str === 'true' || str === '1' ? 'true' : 'false';
    }
    if (field.TSType === EntityFieldTSType.Date) {
        const dt = value instanceof Date ? value : new Date(String(value));
        return Number.isNaN(dt.getTime()) ? String(value) : dt.toISOString();
    }
    if (isJsonField(field)) {
        return typeof value === 'string' ? value : JSON.stringify(value);
    }
    if (typeof value === 'object') {
        return JSON.stringify(value);
    }
    return String(value);
}

function areCleanupFieldValuesEqual(left: unknown, right: unknown, field: EntityFieldInfo): boolean {
    const leftNull = left === null || left === undefined;
    const rightNull = right === null || right === undefined;
    if (leftNull || rightNull) {
        return leftNull && rightNull;
    }
    if (isUuidField(field)) {
        return UUIDsEqual(String(left).trim(), String(right).trim());
    }
    if (isJsonField(field)) {
        try {
            const parsedLeft: unknown = typeof left === 'string' ? JSON.parse(left) : left;
            const parsedRight: unknown = typeof right === 'string' ? JSON.parse(right) : right;
            return canonicalJsonStringify(parsedLeft) === canonicalJsonStringify(parsedRight);
        } catch {
            return String(left) === String(right);
        }
    }
    if (field.TSType === EntityFieldTSType.Boolean) {
        return serializeCleanupFieldValue(left, field) === serializeCleanupFieldValue(right, field);
    }
    if (field.TSType === EntityFieldTSType.Number) {
        const l = typeof left === 'number' ? left : Number(String(left).trim());
        const r = typeof right === 'number' ? right : Number(String(right).trim());
        return Number.isFinite(l) && Number.isFinite(r) && l === r;
    }
    if (field.TSType === EntityFieldTSType.Date) {
        const l = (left instanceof Date ? left : new Date(String(left).trim())).getTime();
        const r = (right instanceof Date ? right : new Date(String(right).trim())).getTime();
        return !Number.isNaN(l) && !Number.isNaN(r) && l === r;
    }
    return String(left) === String(right);
}

function deserializeCleanupFieldValue(
    serialized: string | null | undefined,
    field: EntityFieldInfo,
): { Success: boolean; Value: unknown; ErrorMessage?: string } {
    if (serialized === null || serialized === undefined) {
        if (field.AllowsNull === false) {
            return { Success: false, Value: null, ErrorMessage: `Field '${field.Name}' does not allow NULL values.` };
        }
        return { Success: true, Value: null };
    }
    if (field.TSType === EntityFieldTSType.Boolean) {
        const n = serialized.trim().toLowerCase();
        if (n === 'true' || n === '1') return { Success: true, Value: true };
        if (n === 'false' || n === '0') return { Success: true, Value: false };
        return { Success: false, Value: null, ErrorMessage: `Field '${field.Name}' expects a boolean.` };
    }
    if (field.TSType === EntityFieldTSType.Number) {
        const t = serialized.trim();
        const n = Number(t);
        if (t.length === 0 || !Number.isFinite(n)) {
            return { Success: false, Value: null, ErrorMessage: `Field '${field.Name}' expects a finite number.` };
        }
        return { Success: true, Value: n };
    }
    if (field.TSType === EntityFieldTSType.Date) {
        const d = new Date(serialized.trim());
        if (serialized.trim().length === 0 || Number.isNaN(d.getTime())) {
            return { Success: false, Value: null, ErrorMessage: `Field '${field.Name}' expects a valid date.` };
        }
        return { Success: true, Value: d };
    }
    if (isJsonField(field)) {
        try {
            JSON.parse(serialized);
            return { Success: true, Value: serialized };
        } catch (err) {
            return {
                Success: false,
                Value: null,
                ErrorMessage: `Field '${field.Name}' expects valid JSON: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    }
    if (isUuidField(field)) {
        const t = serialized.trim();
        if (!UUID_REGEX.test(t)) {
            return { Success: false, Value: null, ErrorMessage: `Field '${field.Name}' expects a valid UUID.` };
        }
        return { Success: true, Value: t };
    }
    return { Success: true, Value: serialized };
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

    // Re-enforce Layer 1 (AllowMetadataOverrides), universal exclusions, and registered Layer 2/3 policy (fail-closed).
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
    const currentSerialized = serializeCleanupFieldValue(target.Get(fieldInfo.Name), fieldInfo);
    const liveMatchesRemovedChain = expectedRemovedOverrideValues.some((overrideVal) =>
        areCleanupFieldValuesEqual(currentSerialized, overrideVal, fieldInfo),
    );
    if (!liveMatchesRemovedChain) {
        return null;
    }

    const decoded = deserializeCleanupFieldValue(storedCoreValue, fieldInfo);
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
