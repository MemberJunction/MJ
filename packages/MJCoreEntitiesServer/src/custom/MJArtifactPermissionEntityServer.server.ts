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
    IsSharePermissionWidening,
    MJArtifactPermissionEntityExtended,
    RecordRestrictedEntitlementDenial
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsValidUUID,
    NormalizeUUID,
    RegisterClass
} from '@memberjunction/global';
import {
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS,
    BuildArtifactChildNativeRlsBypassGate,
    BuildSqlArtifactReadablePredicateAsync,
    ChunkUuidList,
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

const ENTITY_NAME = 'MJ: Artifact Permissions';
const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_ARTIFACT_PERMISSION_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_ARTIFACT_PERMISSION_FIELDS_BY_PARAMS__';
const GLOBAL_KEY_SQL_SCOPED_PARAMS = '__MJ_SQL_SCOPED_ARTIFACT_PERMISSION_PARAMS__';
const IN_CLAUSE_CHUNK = 100; // Batch size for SQL IN(...) clauses to stay safely below SQL Server parameter limits
const ARTIFACT_PERMISSION_NATIVE_RLS_BYPASS_GATE = BuildArtifactChildNativeRlsBypassGate(
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_PERMISSIONS
);

/**
 * Returns `true` when saving this `MJ: Artifact Permissions` entity either creates a new grant
 * with at least one permission flag enabled OR widens an existing grant by flipping any
 * `CanRead` / `CanEdit` / `CanDelete` / `CanShare` flag from falsy to `true`.
 *
 * Narrowing or no-op updates return `false` so owners can always restrict access further.
 */
export function IsArtifactPermissionWidening(entity: MJArtifactPermissionEntityExtended): boolean {
    return IsSharePermissionWidening(entity);
}

interface ArtifactPermissionRowProjection {
    ID?: string;
    ArtifactID?: string;
}

type ArtifactPermissionViewRow = BaseEntity | ArtifactPermissionRowProjection;

function readRowUuid(row: ArtifactPermissionViewRow, field: 'ID' | 'ArtifactID'): string | null {
    if (row instanceof MJArtifactPermissionEntityExtended) {
        const val = field === 'ID' ? row.ID : row.ArtifactID;
        return val && val.trim().length > 0 ? val.trim() : null;
    }
    const candidate = (row as ArtifactPermissionRowProjection)[field];
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

async function batchHydrateArtifactIdsByPermIds(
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
            Fields: ['ID', 'ArtifactID'],
            SkipTotalRowCount: true,
            ResultType: 'simple'
        };
        internalParams.add(lookupParams);
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
        const res = await rv.RunView<ArtifactPermissionRowProjection>(lookupParams, systemUser);
        if (res.Success && res.Results) {
            for (const row of res.Results) {
                if (row.ID && row.ArtifactID && IsValidUUID(row.ArtifactID)) {
                    out.set(NormalizeUUID(row.ID), row.ArtifactID.trim());
                }
            }
        }
    }
    return out;
}

export const ArtifactPermissionPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
): Promise<RunViewParams> => {
    return PrepareScopedPreRunView(
        params,
        {
            TargetEntityName: ENTITY_NAME,
            RequiredFields: ['ID', 'ArtifactID'],
            IdColumnName: 'ArtifactID',
            InternalParams: GetGlobalWeakSet(GLOBAL_KEY_INTERNAL_PARAMS),
            OriginalFieldsMap: GetGlobalOriginalFieldsMap(GLOBAL_KEY_ORIGINAL_FIELDS),
            SqlScopedParams: GetGlobalWeakSet(GLOBAL_KEY_SQL_SCOPED_PARAMS),
            BuildSqlPredicateAsync: async (prov, user, entityInfo, runViewParams, collectionCache) =>
                BuildSqlArtifactReadablePredicateAsync(
                    await QualifyOuterEntityColumnAsync(entityInfo, 'vwArtifactPermissions', 'ArtifactID', prov, runViewParams, user),
                    prov,
                    user,
                    { precomputedCollectionCache: collectionCache }
                ),
            NativeRlsBypassGate: ARTIFACT_PERMISSION_NATIVE_RLS_BYPASS_GATE
        },
        contextUser,
        provider
    );
};

export const ArtifactPermissionPostRunViewHook: PostRunViewHook = async (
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
        ARTIFACT_PERMISSION_NATIVE_RLS_BYPASS_GATE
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
        const filterArtifactId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'ArtifactID');
        if (filterArtifactId && (results.TotalRowCount ?? 0) > 0) {
            try {
                const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                    provider,
                    filterArtifactId,
                    contextUser
                );
                if (perms.CanRead) {
                    return results;
                }
            } catch (error) {
                LogError(
                    `ArtifactPermissionPostRunViewHook failed resolving count_only CanRead for artifact ${filterArtifactId}: ${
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

    const rawRows = results.Results as ArtifactPermissionViewRow[];
    const missingIds: string[] = [];
    for (const row of rawRows) {
        if (!readRowUuid(row, 'ArtifactID')) {
            const id = readRowUuid(row, 'ID');
            if (id) {
                missingIds.push(id);
            }
        }
    }

    const hydratedArtifactIds =
        missingIds.length > 0 ? await batchHydrateArtifactIdsByPermIds(provider, missingIds) : new Map<string, string>();

    const rowArtifactIds: Array<string | null> = [];
    const uniqueArtIds: string[] = [];
    const seenArtIds = new Set<string>();
    for (const row of rawRows) {
        let artifactId = readRowUuid(row, 'ArtifactID');
        if (!artifactId) {
            const rowId = readRowUuid(row, 'ID');
            if (rowId && IsValidUUID(rowId)) {
                artifactId = hydratedArtifactIds.get(NormalizeUUID(rowId)) ?? null;
            }
        }
        if (!artifactId || !IsValidUUID(artifactId)) {
            rowArtifactIds.push(null);
            continue;
        }
        rowArtifactIds.push(artifactId);
        const normArtId = NormalizeUUID(artifactId);
        if (!seenArtIds.has(normArtId)) {
            seenArtIds.add(normArtId);
            uniqueArtIds.push(artifactId);
        }
    }

    const canReadByArtifact = new Map<string, boolean>();
    if (uniqueArtIds.length > 0) {
        try {
            const batchPerms = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
                provider,
                uniqueArtIds,
                contextUser
            );
            for (const artifactId of uniqueArtIds) {
                canReadByArtifact.set(NormalizeUUID(artifactId), Boolean(batchPerms.get(artifactId)?.CanRead));
            }
        } catch (error) {
            LogError(
                `ArtifactPermissionPostRunViewHook failed batch resolving CanRead for ${uniqueArtIds.length} artifact(s): ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            for (const artifactId of uniqueArtIds) {
                canReadByArtifact.set(NormalizeUUID(artifactId), false);
            }
        }
    }

    const keptRows: ArtifactPermissionViewRow[] = [];
    for (let i = 0; i < rawRows.length; i++) {
        const artifactId = rowArtifactIds[i];
        if (!artifactId) {
            continue;
        }
        if (canReadByArtifact.get(NormalizeUUID(artifactId))) {
            keptRows.push(StripSyntheticFieldsFromRow(rawRows[i], originalFields));
        }
    }

    return FinalizePostRunViewResult(params, results, keptRows, rawRows.length, sqlScopedSet);
};

export function EnsureArtifactPermissionReadHookRegistered(): void {
    EnsureHooksRegistered(ArtifactPermissionPreRunViewHook, ArtifactPermissionPostRunViewHook);
}

EnsureArtifactPermissionReadHookRegistered();

/**
 * Server-side entity subclass for `MJ: Artifact Permissions`.
 *
 * Extends {@link MJArtifactPermissionEntityExtended} (preserving its `Save` and `Delete`
 * `CanShare` / grant-ceiling / immutability checks) with:
 * - server-side `CanRead` enforcement on `Load` / `InnerLoad` and `PreRunView` / `PostRunView`, and
 * - Restricted-Data Entitlement Guard on `Save` blocking non-entitled callers from creating or
 *   widening sharing grants on artifacts backed by restricted `MJ: Artifact Renditions`
 *   (`ContainsRestrictedData = true`) unless satisfied by `DataPolicyJSON` entitlement or explicit
 *   publisher policy.
 */
@RegisterClass(BaseEntity, 'MJ: Artifact Permissions')
export class MJArtifactPermissionEntityServer extends MJArtifactPermissionEntityExtended {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNewShare = !this.IsSaved;
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType === 'Database' && !IsServerSystemUser(actor)) {
            if (!actor) {
                return RecordRestrictedEntitlementDenial(
                    this,
                    'MJArtifactPermissionEntityServer',
                    actor,
                    'Cannot save artifact permission without an authenticated calling user.',
                    isNewShare ? 'create' : 'update'
                );
            }
            if (IsValidUUID(this.ArtifactID) && IsArtifactPermissionWidening(this)) {
                const guardResult = await CheckRestrictedRenditionsWideningForSingleGrantee(
                    provider,
                    [this.ArtifactID],
                    actor,
                    this.UserID
                );
                if (!guardResult.Allowed) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJArtifactPermissionEntityServer',
                        actor,
                        guardResult.Reason ??
                            'Caller is not entitled to widen sharing on an artifact with restricted rendered output.',
                        isNewShare ? 'create' : 'update'
                    );
                }
            }
        }

        return super.Save(options);
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: MJ: Artifact Permissions is a core entity with single UUID primary key ID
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
            if (!actor || !provider || !this.ArtifactID || !IsValidUUID(this.ArtifactID)) {
                this.NewRecord();
                return false;
            }
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                provider,
                this.ArtifactID,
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

export function LoadMJArtifactPermissionEntityServer(): void {
    EnsureArtifactPermissionReadHookRegistered();
}
