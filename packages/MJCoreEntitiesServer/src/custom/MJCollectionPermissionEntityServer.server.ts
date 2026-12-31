import {
    BaseEntity,
    CompositeKey,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    PostRunViewHook,
    PreRunViewHook,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    CheckRestrictedRenditionsWideningForSingleGrantee,
    CollectDescendantCollectionArtifactIds,
    IsSharePermissionWidening,
    MJCollectionPermissionEntityExtended,
    RecordRestrictedEntitlementDenial
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsValidUUID,
    NormalizeUUID,
    RegisterClass
} from '@memberjunction/global';
import {
    BuildSqlCollectionReadablePredicateAsync,
    ChunkUuidList,
    COLLECTION_PERMISSIONS_NATIVE_RLS_BYPASS_GATE,
    EmptyPostRunViewResult,
    EnsureHooksRegistered,
    ExtractSingleUuidFieldFromFilter,
    FinalizePostRunViewResult,
    GetGlobalOriginalFieldsMap,
    GetGlobalWeakSet,
    IsServerSystemUser,
    PrepareScopedPreRunView,
    QualifyOuterEntityColumnAsync,
    ResolveMetadataProvider,
    ShouldBypassPostRunViewAsync,
    StripSyntheticFieldsFromRow
} from './ArtifactSecurityHookHelpers';

const ENTITY_NAME = 'MJ: Collection Permissions';
const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_COLLECTION_PERMISSION_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_COLLECTION_PERMISSION_FIELDS_BY_PARAMS__';
const GLOBAL_KEY_SQL_SCOPED_PARAMS = '__MJ_SQL_SCOPED_COLLECTION_PERMISSION_PARAMS__';
const IN_CLAUSE_CHUNK = 100;

interface CollectionPermissionRowProjection {
    ID?: string;
    CollectionID?: string;
}

type CollectionPermissionViewRow = BaseEntity | CollectionPermissionRowProjection;

function readRowUuid(row: CollectionPermissionViewRow, field: 'ID' | 'CollectionID'): string | null {
    if (row instanceof MJCollectionPermissionEntityExtended) {
        const val = field === 'ID' ? row.ID : row.CollectionID;
        return val && val.trim().length > 0 ? val.trim() : null;
    }
    const candidate = (row as CollectionPermissionRowProjection)[field];
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

async function batchHydrateCollectionIdsByPermIds(
    provider: IMetadataProvider,
    permIds: readonly string[]
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const validIds = [...new Set(permIds.filter((id) => IsValidUUID(id)).map((id) => id.trim()))];
    if (validIds.length === 0) {
        return out;
    }
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const internalParams = GetGlobalWeakSet(GLOBAL_KEY_INTERNAL_PARAMS);

    for (const chunk of ChunkUuidList(validIds, IN_CLAUSE_CHUNK)) {
        const lookupParams: RunViewParams = {
            EntityName: ENTITY_NAME,
            ExtraFilter: 'ID IN (@ids)',
            Parameters: { ids: chunk },
            Fields: ['ID', 'CollectionID'],
            SkipTotalRowCount: true,
            ResultType: 'simple'
        };
        internalParams.add(lookupParams);
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
        const res = await rv.RunView<CollectionPermissionRowProjection>(lookupParams, systemUser);
        if (res.Success && res.Results) {
            for (const row of res.Results) {
                if (row.ID && row.CollectionID && IsValidUUID(row.CollectionID)) {
                    out.set(NormalizeUUID(row.ID), row.CollectionID.trim());
                }
            }
        }
    }
    return out;
}

export const CollectionPermissionPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
): Promise<RunViewParams> => {
    return PrepareScopedPreRunView(
        params,
        {
            TargetEntityName: ENTITY_NAME,
            RequiredFields: ['ID', 'CollectionID'],
            IdColumnName: 'CollectionID',
            InternalParams: GetGlobalWeakSet(GLOBAL_KEY_INTERNAL_PARAMS),
            OriginalFieldsMap: GetGlobalOriginalFieldsMap(GLOBAL_KEY_ORIGINAL_FIELDS),
            SqlScopedParams: GetGlobalWeakSet(GLOBAL_KEY_SQL_SCOPED_PARAMS),
            BuildSqlPredicateAsync: async (prov, user, entityInfo, runViewParams, collectionCache) =>
                BuildSqlCollectionReadablePredicateAsync(
                    await QualifyOuterEntityColumnAsync(entityInfo, 'vwCollectionPermissions', 'CollectionID', prov, runViewParams, user),
                    prov,
                    user,
                    { precomputedCollectionCache: collectionCache }
                ),
            NativeRlsBypassGate: COLLECTION_PERMISSIONS_NATIVE_RLS_BYPASS_GATE
        },
        contextUser,
        provider
    );
};

export const CollectionPermissionPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser?: UserInfo,
    hookProvider?: IMetadataProvider
): Promise<RunViewResult> => {
    const provider = ResolveMetadataProvider(hookProvider, contextUser);
    const sqlScopedSet = GetGlobalWeakSet(GLOBAL_KEY_SQL_SCOPED_PARAMS);
    const { bypass, originalFields } = await ShouldBypassPostRunViewAsync(
        params,
        ENTITY_NAME,
        GetGlobalWeakSet(GLOBAL_KEY_INTERNAL_PARAMS),
        GetGlobalOriginalFieldsMap(GLOBAL_KEY_ORIGINAL_FIELDS),
        contextUser,
        provider,
        COLLECTION_PERMISSIONS_NATIVE_RLS_BYPASS_GATE
    );
    if (bypass) {
        sqlScopedSet.delete(params);
        return results;
    }
    if (!contextUser || !provider) {
        sqlScopedSet.delete(params);
        return EmptyPostRunViewResult(results);
    }

    if (params.ResultType === 'count_only') {
        if (sqlScopedSet.has(params)) {
            sqlScopedSet.delete(params);
            return results;
        }
        const filterCollectionId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'CollectionID');
        if (filterCollectionId && (results.TotalRowCount ?? 0) > 0) {
            try {
                const perms =
                    await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissions(
                        provider,
                        filterCollectionId,
                        contextUser
                    );
                if (perms.CanRead) {
                    return results;
                }
            } catch (error) {
                LogError(
                    `CollectionPermissionPostRunViewHook failed resolving count_only CanRead for collection ${filterCollectionId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
            }
        }
        return EmptyPostRunViewResult(results);
    }

    if (!Array.isArray(results.Results) || results.Results.length === 0) {
        return FinalizePostRunViewResult(params, results, [], 0, sqlScopedSet);
    }

    const rawRows = results.Results as CollectionPermissionViewRow[];
    const missingIds: string[] = [];
    for (const row of rawRows) {
        if (!readRowUuid(row, 'CollectionID')) {
            const id = readRowUuid(row, 'ID');
            if (id) {
                missingIds.push(id);
            }
        }
    }

    const hydratedCollectionIds =
        missingIds.length > 0
            ? await batchHydrateCollectionIdsByPermIds(provider, missingIds)
            : new Map<string, string>();

    const rowCollectionIds: Array<string | null> = [];
    const uniqueColIds: string[] = [];
    const seenColIds = new Set<string>();
    for (const row of rawRows) {
        let collectionId = readRowUuid(row, 'CollectionID');
        if (!collectionId) {
            const rowId = readRowUuid(row, 'ID');
            if (rowId && IsValidUUID(rowId)) {
                collectionId = hydratedCollectionIds.get(NormalizeUUID(rowId)) ?? null;
            }
        }
        if (!collectionId || !IsValidUUID(collectionId)) {
            rowCollectionIds.push(null);
            continue;
        }
        rowCollectionIds.push(collectionId);
        const normColId = NormalizeUUID(collectionId);
        if (!seenColIds.has(normColId)) {
            seenColIds.add(normColId);
            uniqueColIds.push(collectionId);
        }
    }

    const canReadByCollection = new Map<string, boolean>();
    if (uniqueColIds.length > 0) {
        try {
            const batchPerms =
                await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissionsBatch(
                    provider,
                    uniqueColIds,
                    contextUser
                );
            for (const collectionId of uniqueColIds) {
                canReadByCollection.set(NormalizeUUID(collectionId), Boolean(batchPerms.get(collectionId)?.CanRead));
            }
        } catch (error) {
            LogError(
                `CollectionPermissionPostRunViewHook failed batch resolving CanRead for ${uniqueColIds.length} collection(s): ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            for (const collectionId of uniqueColIds) {
                canReadByCollection.set(NormalizeUUID(collectionId), false);
            }
        }
    }

    const keptRows: CollectionPermissionViewRow[] = [];
    for (let i = 0; i < rawRows.length; i++) {
        const collectionId = rowCollectionIds[i];
        if (!collectionId) {
            continue;
        }
        if (canReadByCollection.get(NormalizeUUID(collectionId))) {
            keptRows.push(StripSyntheticFieldsFromRow(rawRows[i], originalFields));
        }
    }

    return FinalizePostRunViewResult(params, results, keptRows, rawRows.length, sqlScopedSet);
};

export function EnsureCollectionPermissionReadHookRegistered(): void {
    EnsureHooksRegistered(CollectionPermissionPreRunViewHook, CollectionPermissionPostRunViewHook);
}

EnsureCollectionPermissionReadHookRegistered();

/**
 * Server-side entity subclass for `MJ: Collection Permissions`.
 *
 * Extends {@link MJCollectionPermissionEntityExtended} (preserving its `Save` and `Delete`
 * `CanShare` / grant-ceiling / descendant-artifact anti-escalation / immutability checks)
 * with:
 * - server-side `CanRead` enforcement on `Load` / `InnerLoad` and `PreRunView` / `PostRunView`, and
 * - Restricted-Data Entitlement Guard on `Save` blocking non-entitled callers from creating or
 *   widening collection sharing grants when the collection (or any descendant sub-collection)
 *   contains artifacts backed by restricted `MJ: Artifact Renditions` (`ContainsRestrictedData = true`).
 */
@RegisterClass(BaseEntity, 'MJ: Collection Permissions')
export class MJCollectionPermissionEntityServer extends MJCollectionPermissionEntityExtended {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNewShare = !this.IsSaved;
        const action: 'create' | 'update' = isNewShare ? 'create' : 'update';
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType === 'Database' && !IsServerSystemUser(actor)) {
            if (!actor) {
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJCollectionPermissionEntityServer',
                    actor,
                    'Cannot save collection permission without an authenticated calling user.',
                    action
                );
            }
            if (IsValidUUID(this.CollectionID) && IsSharePermissionWidening(this)) {
                const systemUser = UserCache.Instance.GetSystemUser();
                if (!systemUser) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJCollectionPermissionEntityServer',
                        actor,
                        'Cannot verify restricted-data rendition policies because the system user is unavailable.',
                        action
                    );
                }
                const artifactIds = await CollectDescendantCollectionArtifactIds(
                    provider,
                    this.CollectionID,
                    systemUser
                );
                if (artifactIds === null) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJCollectionPermissionEntityServer',
                        actor,
                        `Cannot verify artifacts inside collection '${this.CollectionID}' for restricted-data guard; widening grant refused.`,
                        action
                    );
                }
                if (artifactIds.length > 0) {
                    const guardResult = await CheckRestrictedRenditionsWideningForSingleGrantee(
                        provider,
                        artifactIds,
                        actor,
                        this.UserID
                    );
                    if (!guardResult.Allowed) {
                        return RecordRestrictedEntitlementDenial(
                            this,
                            'MJCollectionPermissionEntityServer',
                            actor,
                            guardResult.Reason ??
                                'Caller is not entitled to widen sharing on a collection containing restricted rendered output.',
                            action
                        );
                    }
                }
            }
        }

        return super.Save(options);
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: MJ: Collection Permissions is a core entity with single UUID primary key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }

        const actor = this.ContextCurrentUser;
        if (!IsServerSystemUser(actor)) {
            const provider = ResolveMetadataProvider(this.ProviderToUse, actor);
            if (!actor && provider !== null && provider.ProviderType !== 'Database') {
                return true;
            }
            if (!actor || !provider || !this.CollectionID || !IsValidUUID(this.CollectionID)) {
                this.NewRecord();
                return false;
            }
            const perms =
                await ArtifactPermissionEngine.Instance.ResolveCollectionAncestryPermissions(
                    provider,
                    this.CollectionID,
                    actor
                );
            if (!perms.CanRead) {
                this.NewRecord();
                return false;
            }
        }

        return true;
    }
}

export function LoadMJCollectionPermissionEntityServer(): void {
    EnsureCollectionPermissionReadHookRegistered();
}
