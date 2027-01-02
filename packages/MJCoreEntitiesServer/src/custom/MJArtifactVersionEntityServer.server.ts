import { ParseWorkflowDraftContent } from '@memberjunction/ai-core-plus';
import { HasWorkflowDraftRolePrivilege, IsWorkflowReceipt } from './MJRecordArtifactEntityServer.server';
import {
    ClassifyProtectedArtifactLeaf,
    ValidateDiagramVersionLocks,
    ValidateDirectDiagramVersionSave,
    ValidateSignedFrozenScenesInVersionContent,
} from './diagram-version-validation';
import { VerifyCallerCanReadFile } from './fileAccessGuard';
import {
    AttachVersionDependentCancellationInGroup,
    FindPendingVersionTxItemsInGroup,
    HasPendingVideoProductionVersionInGroup,
    IsVideoProductionArtifact,
    PrepareVideoProductionVersionSaveConfig,
    ReconcileVideoProductionArtifactFileLinks,
    RollbackGroupVersionTxOperation,
    SnapshotGroupVersionTxState,
    WithVideoProductionArtifactLock,
} from './videoProductionFileLinks.js';
import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    GetDataHooks,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RunView,
    RunViewParams,
    RunViewResult,
    TransactionItem,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import {
    ArtifactExtractor,
    ArtifactPermissionEngine,
    CheckRestrictedFileIdReuseForArtifacts,
    MakePreParsedWorkbookCacheKey,
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionAttributeEntity,
    MJArtifactVersionEntity,
    SpreadsheetEngine,
    ValidateArtifactContentMutationAgainstLocks,
    type MJUserViewEntity,
    type WorkbookSpec
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    GetGlobalObjectStore,
    IsValidUUID,
    MJEventType,
    MJGlobal,
    NormalizeUUID,
    RegisterClass,
    UUIDsEqual
} from '@memberjunction/global';
import { createHash } from 'crypto';
import {
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS,
    BuildArtifactChildNativeRlsBypassGate,
    BuildSqlArtifactReadablePredicateAsync,
    CascadeDeleteArtifactGuestShareLinks,
    CascadeDeleteArtifactVersionAttributes,
    ConsumePreResolvedIdsForParams,
    EmptyPostRunViewResult,
    FinalizePostRunViewResult,
    GetWorkingStateContentDeserializer,
    PrepareScopedPreRunView,
    QualifyOuterEntityColumnAsync,
    ShouldBypassPostRunViewAsync,
    StripSyntheticFieldsFromRow
} from './ArtifactSecurityHookHelpers';

export const ARTIFACT_VERSION_SAVED_EVENT_CODE = 'MJ_ARTIFACT_VERSION_SAVED';

/**
 * Tracks version TransactionItems that were intentionally replaced by a newer same-entity save
 * (coalesced) so their external-cancellation hook does not cascade-cancel dependent links.
 */
const coalescedVersionTxItems = new WeakSet<TransactionItem>();

export interface ArtifactVersionSavedEventPayload {
    ArtifactID: string;
    VersionID: string;
    VersionNumber: number;
    Content: string;
    PreviousContent?: string | null;
    Description?: string | null;
    Comments?: string | null;
    IsRestore?: boolean;
    UpdatedByUserID?: string;
    OriginServerID?: string;
    SavedStateVectorB64?: string;
    SavedDocUpdateB64?: string;
    SavedContentHash?: string;
}

const ARTIFACT_VERSION_ENTITY_NAME = 'MJ: Artifact Versions';
const GLOBAL_KEY_TRUSTED_RESTORE = '__MJ_TRUSTED_SERVER_RESTORE_ENTITIES__';
const GLOBAL_KEY_TRUSTED_AGENT_DRAFT = '__MJ_TRUSTED_AGENT_DRAFT_VERSION_ENTITIES__';
const GLOBAL_KEY_TRUSTED_COMPACTION = '__MJ_TRUSTED_COMPACTION_VERSION_ENTITIES__';
const GLOBAL_KEY_INTERNAL_VERSION_PARAMS = '__MJ_INTERNAL_VERSION_SECURITY_QUERY_PARAMS__';
const GLOBAL_KEY_ORIGINAL_VERSION_FIELDS = '__MJ_ORIGINAL_VERSION_FIELDS_BY_PARAMS__';
const GLOBAL_KEY_SQL_SCOPED_VERSION_PARAMS = '__MJ_SQL_SCOPED_VERSION_PARAMS__';
const VERSION_NATIVE_RLS_BYPASS_GATE = BuildArtifactChildNativeRlsBypassGate(
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_VERSIONS
);

/**
 * Marks an in-process agent run draft `MJ: Artifact Versions` entity so sequential tool calls
 * during that agent run may update its `Content` (still subject to lock validation and
 * unshared-link verification in {@link MJArtifactVersionEntityServer.Save}, `B3`).
 */
export function MarkTrustedAgentRunDraftVersionSave(entity: object): void {
    if (entity && typeof entity === 'object') {
        getGlobalWeakSet(GLOBAL_KEY_TRUSTED_AGENT_DRAFT).add(entity);
    }
}

/**
 * Marks an in-process `ArtifactCollaborationServer` room compaction save (`N3`). Every frame
 * admitted into the Yjs room already passed per-connection lock checks, so compaction can persist
 * the combined room state without attributing an owner's earlier locked edits to the triggering user.
 */
export function MarkTrustedCompactionVersionSave(entity: MJArtifactVersionEntity): void {
    if (entity && typeof entity === 'object') {
        getGlobalWeakSet(GLOBAL_KEY_TRUSTED_COMPACTION).add(entity);
    }
}

function getGlobalWeakSet(key: string): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[key];
        if (existing instanceof WeakSet) {
            return existing;
        }
        const created = new WeakSet<object>();
        store[key] = created;
        return created;
    }
    return new WeakSet<object>();
}

function getOriginalVersionFieldsMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_ORIGINAL_VERSION_FIELDS];
        if (existing instanceof WeakMap) {
            return existing;
        }
        const created = new WeakMap<RunViewParams, string[]>();
        store[GLOBAL_KEY_ORIGINAL_VERSION_FIELDS] = created;
        return created;
    }
    return new WeakMap<RunViewParams, string[]>();
}

export function MarkTrustedServerRestoreSave(entity: MJArtifactVersionEntity): void {
    if (entity && typeof entity === 'object') {
        getGlobalWeakSet(GLOBAL_KEY_TRUSTED_RESTORE).add(entity);
    }
}

interface ArtifactVersionRowProjection {
    ID?: string | null;
    ArtifactID?: string | null;
    [key: string]: string | number | boolean | Date | null | undefined;
}

type ArtifactVersionViewRow = BaseEntity | ArtifactVersionRowProjection;

type ExtractedAttributeItem = Parameters<typeof ArtifactExtractor.SerializeForStorage>[0][number];

function isServerSystemUser(user: UserInfo | undefined | null): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && ('Entities' in provider || 'ProviderType' in provider));
}

function resolveMetadataProvider(
    entityProvider: IEntityDataProvider | IMetadataProvider | null | undefined,
    actor: UserInfo | undefined | null
): IMetadataProvider | null {
    if (isMetadataProvider(entityProvider)) {
        return entityProvider;
    }
    return (
        actor?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to entity
        null
    );
}

function resolveTargetEntityName(params: RunViewParams): string {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    const viewEntity = params.ViewEntity as MJUserViewEntity | undefined;
    const viewEntityName = viewEntity?.Entity;
    if (typeof viewEntityName === 'string' && viewEntityName.trim().length > 0) {
        return viewEntityName.trim();
    }
    return '';
}

function readVersionArtifactId(row: ArtifactVersionViewRow | null | undefined): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof MJArtifactVersionEntity) {
        return row.ArtifactID || null;
    }
    const candidate = (row as ArtifactVersionRowProjection).ArtifactID;
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function readVersionRowId(row: ArtifactVersionViewRow | null | undefined): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof MJArtifactVersionEntity) {
        return row.ID || null;
    }
    const candidate = (row as ArtifactVersionRowProjection).ID;
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

const SINGLE_ARTIFACT_EQ_FILTER_RE =
    /^\s*\[?ArtifactID\]?\s*=\s*N?'([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'\s*$/i;

function extractSingleArtifactIdFromFilter(extraFilter: RunViewParams['ExtraFilter']): string | null {
    const raw =
        typeof extraFilter === 'string'
            ? extraFilter
            : extraFilter && typeof extraFilter === 'object'
              ? extraFilter.default
              : null;
    if (typeof raw !== 'string') {
        return null;
    }
    const match = SINGLE_ARTIFACT_EQ_FILTER_RE.exec(raw);
    return match ? match[1] : null;
}

function hasFieldIgnoreCase(fields: readonly string[], targetField: string): boolean {
    const lower = targetField.toLowerCase();
    return fields.some((f) => typeof f === 'string' && f.trim().toLowerCase() === lower);
}

async function fetchVersionArtifactIdsByIds(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    versionIds: readonly string[]
): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const uniqueIds = Array.from(
        new Set(
            versionIds
                .map((id) => id.trim())
                .filter((id) => id.length > 0)
        )
    );
    if (uniqueIds.length === 0) {
        return map;
    }
    try {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
        const rv = RunView.FromMetadataProvider(provider);
        const lookupParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: 'ID IN (@ids)',
            Parameters: { ids: uniqueIds },
            Fields: ['ID', 'ArtifactID'],
            MaxRows: uniqueIds.length,
            SkipTotalRowCount: true,
            ResultType: 'simple'
        };
        getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(lookupParams);
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(lookupParams);
        const res = await rv.RunView<{ ID?: string; ArtifactID?: string }>(
            lookupParams,
            systemUser
        );
        if (!res?.Success) {
            LogError(
                `ArtifactVersionPostRunViewHook failed hydrating ArtifactID for narrow Fields projection: ${
                    res?.ErrorMessage || 'RunView returned Success=false'
                }`
            );
            return map;
        }
        if (Array.isArray(res.Results)) {
            for (const item of res.Results) {
                if (item.ID && item.ArtifactID) {
                    map.set(NormalizeUUID(item.ID), item.ArtifactID);
                }
            }
        }
    } catch (error) {
        LogError(
            `ArtifactVersionPostRunViewHook failed hydrating ArtifactID for narrow Fields projection: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
    return map;
}

function stripSyntheticArtifactId(row: ArtifactVersionViewRow): ArtifactVersionViewRow {
    if (!row || typeof row !== 'object' || row instanceof BaseEntity) {
        return row;
    }
    if (!Object.prototype.hasOwnProperty.call(row, 'ArtifactID')) {
        return row;
    }
    const copy: ArtifactVersionRowProjection = { ...(row as ArtifactVersionRowProjection) };
    delete copy.ArtifactID;
    return copy;
}

/**
 * Server-side `PreRunView` data hook ensuring `ArtifactID` is included prior to column projection
 * when a non-system caller queries `MJ: Artifact Versions` with a narrow `Fields` list (`B3`).
 * Mutates `params` in place so `ProviderBase.RunView` (`TrustLocalCacheCompletely === true`) carries
 * the widened `Fields` into `InternalRunView` and `PostRunView` without poisoning `LocalCacheManager`.
 * Any synthetically added `ArtifactID` is stripped in {@link ArtifactVersionPostRunViewHook}
 * before returning to the caller so the caller's projected shape is preserved.
 */
export const ArtifactVersionPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider
): Promise<RunViewParams> => {
    return PrepareScopedPreRunView(
        params,
        {
            TargetEntityName: ARTIFACT_VERSION_ENTITY_NAME,
            RequiredFields: ['ArtifactID'],
            IdColumnName: 'ArtifactID',
            InternalParams: getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS),
            OriginalFieldsMap: getOriginalVersionFieldsMap(),
            SqlScopedParams: getGlobalWeakSet(GLOBAL_KEY_SQL_SCOPED_VERSION_PARAMS),
            BuildSqlPredicateAsync: async (prov, user, entityInfo, runViewParams, collectionCache) =>
                BuildSqlArtifactReadablePredicateAsync(
                    await QualifyOuterEntityColumnAsync(entityInfo, 'vwArtifactVersions', 'ArtifactID', prov, runViewParams, user),
                    prov,
                    user,
                    { precomputedCollectionCache: collectionCache }
                ),
            CheckSingleIdReadable: async (prov, artifactId, user) => {
                const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(prov, artifactId, user);
                return perms.CanRead;
            },
            NativeRlsBypassGate: VERSION_NATIVE_RLS_BYPASS_GATE
        },
        contextUser,
        hookProvider
    );
};

/**
 * Server-side `PostRunView` data hook enforcing `ArtifactPermissionEngine` `CanRead`
 * authorization on `MJ: Artifact Versions` across `RunView` and `RunMJArtifactVersionDynamicView`.
 */
export const ArtifactVersionPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider
): Promise<RunViewResult> => {
    if (!results?.Success) {
        return results;
    }
    const provider = resolveMetadataProvider(hookProvider, contextUser);
    const sqlScopedSet = getGlobalWeakSet(GLOBAL_KEY_SQL_SCOPED_VERSION_PARAMS);
    const { bypass, originalFields } = await ShouldBypassPostRunViewAsync(
        params,
        ARTIFACT_VERSION_ENTITY_NAME,
        getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS),
        getOriginalVersionFieldsMap(),
        contextUser,
        provider,
        VERSION_NATIVE_RLS_BYPASS_GATE
    );
    if (bypass) {
        sqlScopedSet.delete(params);
        if (originalFields && Array.isArray(results.Results)) {
            return {
                ...results,
                Results: (results.Results as ArtifactVersionViewRow[]).map((r) => StripSyntheticFieldsFromRow(r, originalFields))
            };
        }
        return results;
    }

    if (!contextUser || !provider || provider.ProviderType !== 'Database') {
        sqlScopedSet.delete(params);
        if (provider !== null && provider.ProviderType !== 'Database') {
            if (originalFields && Array.isArray(results.Results)) {
                return {
                    ...results,
                    Results: (results.Results as ArtifactVersionViewRow[]).map((r) => StripSyntheticFieldsFromRow(r, originalFields))
                };
            }
            return results;
        }
        return EmptyPostRunViewResult(results);
    }

    const filterArtifactId = extractSingleArtifactIdFromFilter(params.ExtraFilter);

    if (!Array.isArray(results.Results) || results.Results.length === 0) {
        if (params.ResultType === 'count_only' && (results.TotalRowCount ?? 0) > 0) {
            if (sqlScopedSet.has(params)) {
                sqlScopedSet.delete(params);
                return results;
            }
            if (filterArtifactId) {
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
                        `ArtifactVersionPostRunViewHook failed resolving count_only CanRead for artifact ${filterArtifactId}: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                }
            }
            return EmptyPostRunViewResult(results);
        }
        return FinalizePostRunViewResult(params, results, [], 0, sqlScopedSet);
    }

    const rawRows = results.Results as ArtifactVersionViewRow[];

    // If any rows lack `ArtifactID` (e.g. direct hook call or narrow projection without PreRunView)
    // and `ExtraFilter` is not a single-artifact equality predicate, hydrate `ArtifactID` by `ID`.
    const missingIds: string[] = [];
    if (!filterArtifactId) {
        for (const row of rawRows) {
            if (!readVersionArtifactId(row)) {
                const versionId = readVersionRowId(row);
                if (versionId) {
                    missingIds.push(versionId);
                }
            }
        }
    }
    const hydratedArtifactIds =
        missingIds.length > 0
            ? await fetchVersionArtifactIdsByIds(provider, contextUser, missingIds)
            : null;

    const preResolved = ConsumePreResolvedIdsForParams(params);
    const readAllowedByArtifact = new Map<string, boolean>(preResolved);
    const resolvedPermsByArtifact = new Map<string, Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>>();
    const hasVersionDelegates = ArtifactPermissionEngine.Instance.HasVersionLevelDelegates();

    const rowArtifactIds: Array<string | null> = [];
    const unresolvedIds: string[] = [];
    const seenUnresolved = new Set<string>();
    for (const row of rawRows) {
        let artifactId = readVersionArtifactId(row) ?? filterArtifactId;
        if (!artifactId && hydratedArtifactIds) {
            const versionId = readVersionRowId(row);
            if (versionId) {
                artifactId = hydratedArtifactIds.get(NormalizeUUID(versionId)) ?? null;
            }
        }
        rowArtifactIds.push(artifactId);
        if (!artifactId) {
            continue;
        }
        const normId = NormalizeUUID(artifactId);
        if (readAllowedByArtifact.has(normId) || seenUnresolved.has(normId)) {
            continue;
        }
        seenUnresolved.add(normId);
        unresolvedIds.push(artifactId);
    }

    if (unresolvedIds.length > 0) {
        try {
            const batchPerms = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
                provider,
                unresolvedIds,
                contextUser
            );
            for (const artifactId of unresolvedIds) {
                const perms = batchPerms.get(artifactId);
                const normId = NormalizeUUID(artifactId);
                readAllowedByArtifact.set(normId, Boolean(perms?.CanRead));
                if (perms) {
                    resolvedPermsByArtifact.set(normId, perms);
                }
            }
        } catch (error) {
            LogError(
                `ArtifactVersionPostRunViewHook failed batch resolving CanRead for ${unresolvedIds.length} artifact(s): ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            for (const artifactId of unresolvedIds) {
                readAllowedByArtifact.set(NormalizeUUID(artifactId), false);
            }
        }
    }

    const keptRows: ArtifactVersionViewRow[] = [];
    for (let i = 0; i < rawRows.length; i++) {
        const artifactId = rowArtifactIds[i];
        if (!artifactId) {
            // Fail CLOSED on unclassifiable rows (no ArtifactID, no single-artifact filter, and no resolvable ID).
            continue;
        }
        const normId = NormalizeUUID(artifactId);
        if (readAllowedByArtifact.get(normId)) {
            const resolvedPerms = resolvedPermsByArtifact.get(normId);
            const shouldCheckVersion =
                hasVersionDelegates && (resolvedPerms === undefined || resolvedPerms.Source === 'Delegate');
            if (shouldCheckVersion) {
                const versionRowId = readVersionRowId(rawRows[i]);
                if (versionRowId) {
                    const versionAllowed = await ArtifactPermissionEngine.Instance.CanReadArtifactVersion(
                        provider,
                        artifactId,
                        versionRowId,
                        contextUser,
                        resolvedPerms,
                    );
                    if (!versionAllowed) {
                        continue;
                    }
                }
            }
            keptRows.push(StripSyntheticFieldsFromRow(rawRows[i], originalFields));
        }
    }

    return FinalizePostRunViewResult(params, results, keptRows, rawRows.length, sqlScopedSet);
};

export function EnsureArtifactVersionReadHookRegistered(): void {
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(ArtifactVersionPreRunViewHook)) {
        RegisterDataHook('PreRunView', ArtifactVersionPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(ArtifactVersionPostRunViewHook)) {
        RegisterDataHook('PostRunView', ArtifactVersionPostRunViewHook);
    }
}

EnsureArtifactVersionReadHookRegistered();

/**
 * Returns the UTF-8 byte length of `content`. Used by the Save hook to
 * populate `ContentSizeBytes` so clients can display file sizes without
 * reading the full blob. Exported for direct unit-testing.
 */
export function CalculateContentSizeBytes(content: string): number {
    return Buffer.byteLength(content, 'utf8');
}

@RegisterClass(BaseEntity, 'MJ: Artifact Versions')
export class MJArtifactVersionEntityServer extends MJArtifactVersionEntity {
    private _pendingAttributes: ExtractedAttributeItem[] | null = null;
    private _loadedAttributes: MJArtifactVersionAttributeEntity[] | null = null;

    /**
     * Gets the attributes for this artifact version.
     * Returns loaded attributes if available, empty array otherwise.
     * Use InnerLoad() to automatically load attributes from database.
     * After Save(), returns the newly created attributes from extraction.
     */
    public get Attributes(): MJArtifactVersionAttributeEntity[] {
        return this._loadedAttributes || [];
    }

    /**
     * Overrides generated `MJArtifactVersionEntity.Load(ID)` (which calls `super.InnerLoad` directly)
     * so single-record `entity.Load(ID)` routes through {@link InnerLoad} and enforces `CanRead`.
     */
    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Artifact Versions' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    /**
     * Overrides InnerLoad to:
     * 1) Enforce `ArtifactPermissionEngine` `CanRead` for non-system users (`Blocker 2`).
     * 2) Automatically load `MJ: Artifact Version Attributes` after loading the version.
     */
    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);

        if (!loaded) {
            return false;
        }

        const actor = this.ContextCurrentUser;
        if (!isServerSystemUser(actor)) {
            const provider = resolveMetadataProvider(this.ProviderToUse, actor);
            if (!actor || !provider || !this.ArtifactID) {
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
            if (perms.Source === 'Delegate' && ArtifactPermissionEngine.Instance.HasVersionLevelDelegates()) {
                const canReadVersion = await ArtifactPermissionEngine.Instance.CanReadArtifactVersion(
                    provider,
                    this.ArtifactID,
                    this.ID,
                    actor,
                    perms
                );
                if (!canReadVersion) {
                    this.NewRecord();
                    return false;
                }
            }
        }

        try {
            const rv = new RunView(this.RunViewProviderToUse);
            const result = await rv.RunView<MJArtifactVersionAttributeEntity>(
                {
                    EntityName: 'MJ: Artifact Version Attributes',
                    ExtraFilter: 'ArtifactVersionID=@artifactVersionId',
                    Parameters: { artifactVersionId: this.ID },
                    ResultType: 'entity_object'
                },
                this.ContextCurrentUser
            );

            if (result.Success && result.Results) {
                this._loadedAttributes = result.Results;
            } else {
                this._loadedAttributes = [];
            }
        } catch (error) {
            LogError(
                `Error loading attributes for artifact version ${this.ID}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            this._loadedAttributes = [];
        }

        return true;
    }

    /**
     * Overrides base save method to:
     * 0) Enforce `ArtifactPermissionEngine` `CanEdit` on `this.ArtifactID` for non-system users (`Blocker 2`).
     * 1) Automatically calculate the ContentHash field whenever the Content field is changed.
     * 2) Automatically extract attributes from the Content field using the ExtractRules from the ArtifactType.
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const source = this.ProviderToUse;
        const db = source instanceof DatabaseProviderBase ? source : undefined;
        const token = db?.CapturePostCommitToken();
        const group = this.TransactionGroup;
        let workflow = false;
        let diagram = false;
        let isOwnerForDiagram = false;
        let priorContentForDiagram: string | null = null;
        let workingStateContentForDiagram: string | null = null;
        let videoProduction = IsVideoProductionArtifact(
            null,
            this.hasInitializedFields() ? this.MimeType : null,
            null
        );
        const saveType: 'create' | 'update' = this.IsSaved ? 'update' : 'create';
        const actor = this.ContextCurrentUser;
        const trustedRestoreSet = getGlobalWeakSet(GLOBAL_KEY_TRUSTED_RESTORE);
        const trustedDraftSet = getGlobalWeakSet(GLOBAL_KEY_TRUSTED_AGENT_DRAFT);
        const trustedCompactionSet = getGlobalWeakSet(GLOBAL_KEY_TRUSTED_COMPACTION);
        const isTrustedRestore = trustedRestoreSet.has(this);
        const isTrustedAgentDraft = trustedDraftSet.has(this);
        const isTrustedCompaction = trustedCompactionSet.has(this);
        const provider = resolveMetadataProvider(this.ProviderToUse, actor);

        if (this.IsSaved && provider?.ProviderType === 'Database' && !HasWorkflowDraftRolePrivilege(this) &&
            ['Content','ContentHash','Configuration','ContentMode','FileID','VersionNumber'].some(name => this.safeGetField(name)?.Dirty) &&
            await IsWorkflowReceipt(this.safeReadId(), provider, actor)) {
            return this.recordPermissionFailure('update', 'Published workflow receipts are immutable.');
        }

        const preParsedXlsxCache = new Map<string, WorkbookSpec>();

        try {
            if (!isServerSystemUser(actor)) {
                if (provider?.ProviderType === 'Network') {
                    return await super.Save(options);
                }
                const artifactIdField = this.safeGetField('ArtifactID');
                const oldArtifactId =
                    typeof artifactIdField?.OldValue === 'string' &&
                    artifactIdField.OldValue.trim().length > 0
                        ? artifactIdField.OldValue.trim()
                        : null;
                const currentArtifactId = this.ArtifactID ? this.ArtifactID.trim() : '';

                if (
                    this.IsSaved &&
                    oldArtifactId &&
                    (!currentArtifactId || !UUIDsEqual(oldArtifactId, currentArtifactId))
                ) {
                    return this.recordPermissionFailure(
                        saveType,
                        'Permission denied: ArtifactID cannot be reassigned on an existing artifact version.'
                    );
                }

                const authArtifactId = (this.IsSaved ? oldArtifactId : null) ?? currentArtifactId;
                if (!actor || !provider || !authArtifactId) {
                    return this.recordPermissionFailure(
                        saveType,
                        'Permission denied: authenticated user context and target ArtifactID are required to save an artifact version.'
                    );
                }
                const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                    provider,
                    authArtifactId,
                    actor
                );
                if (!perms.CanEdit) {
                    return this.recordPermissionFailure(
                        saveType,
                        `Permission denied: user '${actor.Email || actor.ID}' does not hold Edit permission on artifact '${authArtifactId}'.`
                    );
                }

                const systemActor =
                    (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? actor;
                const canQueryDb = typeof (provider as { RunView?: unknown }).RunView === 'function';
                let isArtifactOwner = perms.Source === 'Owner';

                // Pre-parse any `.xlsx` `(content, config)` pair once per Save in the isolated worker (`R10-1`).
                // Never cache or fall back by single string when `(content, config)` pairs can differ.
                const hasXlsxPayload = (raw: string | null | undefined): boolean => {
                    if (!raw || typeof raw !== 'string') {
                        return false;
                    }
                    const trimmed = raw.trim();
                    return trimmed.startsWith('data:') || trimmed.startsWith('UEsDB');
                };
                const preParseIfXlsx = async (
                    rawContent: string | null | undefined,
                    rawConfig?: string | null
                ): Promise<string | null> => {
                    if (!hasXlsxPayload(rawContent) && !hasXlsxPayload(rawConfig)) {
                        return null;
                    }
                    const cacheKey = MakePreParsedWorkbookCacheKey(rawContent, rawConfig);
                    if (preParsedXlsxCache.has(cacheKey)) {
                        return null;
                    }
                    try {
                        const parsed = await SpreadsheetEngine.Instance.ParseWorkbookIsolated(
                            rawContent ?? null,
                            rawConfig ?? null,
                            { SkipEvaluate: true }
                        );
                        preParsedXlsxCache.set(cacheKey, parsed);
                        return null;
                    } catch (err) {
                        return err instanceof Error ? err.message : String(err);
                    }
                };

                if (canQueryDb && IsValidUUID(authArtifactId)) {
                    const artParams: RunViewParams = {
                        EntityName: 'MJ: Artifacts',
                        ExtraFilter: 'ID=@id',
                        Parameters: { id: authArtifactId },
                        Fields: ['ID', 'UserID', 'Type', 'TypeID'],
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    };
                    getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(artParams);
                    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(artParams);
                    const artRes = await RunView.FromMetadataProvider(provider).RunView<Pick<MJArtifactEntity, 'ID' | 'UserID' | 'Type' | 'TypeID'>>(
                        artParams,
                        systemActor
                    );
                    if (!artRes.Success && provider.ProviderType === 'Database') {
                        return this.recordPermissionFailure(
                            saveType,
                            'Permission denied: unable to verify parent artifact ownership before saving version.'
                        );
                    }
                    const artRow = artRes.Results?.[0];
                    const leafClass = ClassifyProtectedArtifactLeaf({
                        TypeID: artRow?.TypeID,
                        TypeName: artRow?.Type,
                    });
                    if (leafClass.CycleDetected) {
                        return this.recordPermissionFailure(
                            saveType,
                            'Permission denied: parent artifact type hierarchy is invalid or cyclic.'
                        );
                    }
                    workflow = leafClass.Kind === 'workflow';
                    diagram = leafClass.Kind === 'diagram';
                    if (IsVideoProductionArtifact(artRow?.Type, this.hasInitializedFields() ? this.MimeType : null)) {
                        videoProduction = true;
                    }
                    if (artRow?.UserID && UUIDsEqual(artRow.UserID, actor.ID)) {
                        isArtifactOwner = true;
                    }
                    isOwnerForDiagram = isArtifactOwner;
                }

                if (!this.IsSaved) {
                    // Always stamp UserID from authenticated actor on version create (`B3`).
                    if (this.hasInitializedFields()) {
                        this.UserID = actor.ID;
                    }

                    if (canQueryDb && IsValidUUID(authArtifactId)) {
                        const priorParams: RunViewParams = {
                            EntityName: ARTIFACT_VERSION_ENTITY_NAME,
                            ExtraFilter: 'ArtifactID=@artifactId',
                            Parameters: { artifactId: authArtifactId },
                            OrderBy: 'VersionNumber DESC',
                            Fields: ['ID', 'VersionNumber', 'Content', 'Configuration', 'ContentMode', 'FileID'],
                            MaxRows: 1,
                            SkipTotalRowCount: true,
                            ResultType: 'simple'
                        };
                        getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(priorParams);
                        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(priorParams);
                        const priorRes = await RunView.FromMetadataProvider(provider).RunView<{
                            ID?: string;
                            VersionNumber?: number | null;
                            Content?: string | null;
                            Configuration?: string | null;
                            ContentMode?: string | null;
                            FileID?: string | null;
                        }>(priorParams, systemActor);
                        if (!priorRes.Success && provider.ProviderType === 'Database') {
                            return this.recordPermissionFailure(
                                saveType,
                                'Permission denied: unable to verify prior artifact version locks before creating version.'
                            );
                        }
                        const nextContent = this.safeReadStringProp('Content') ?? '';
                        const nextConfig = this.safeReadStringProp('Configuration');
                        const rawFileId = this.safeReadStringProp('FileID');
                        const nextFileId = rawFileId ? rawFileId.trim() : null;
                        const nextContentMode = this.safeReadStringProp('ContentMode');
                        const priorRow = priorRes.Success ? priorRes.Results?.[0] : undefined;

                        if (priorRes.Success) {
                            if (priorRow) {
                                const priorVer =
                                    typeof priorRow.VersionNumber === 'number' && Number.isFinite(priorRow.VersionNumber)
                                        ? priorRow.VersionNumber
                                        : 0;
                                if (this.hasInitializedFields()) {
                                    this.VersionNumber = priorVer + 1;
                                }
                                if (!isTrustedCompaction) {
                                    const priorContent = typeof priorRow.Content === 'string' ? priorRow.Content : '';
                                    priorContentForDiagram = priorContent;
                                    const priorConfig = typeof priorRow.Configuration === 'string' ? priorRow.Configuration : null;
                                    const priorXlsxErr =
                                        (await preParseIfXlsx(priorContent, priorConfig)) ??
                                        (priorConfig !== null ? await preParseIfXlsx(priorContent, null) : null) ??
                                        (await preParseIfXlsx(nextContent, nextConfig ?? null)) ??
                                        (nextConfig != null ? await preParseIfXlsx(nextContent, null) : null);
                                    if (priorXlsxErr) {
                                        return this.recordPermissionFailure(saveType, priorXlsxErr);
                                    }
                                    const lockCheck = ValidateArtifactContentMutationAgainstLocks(
                                        priorContent,
                                        nextContent,
                                        actor.ID,
                                        isArtifactOwner,
                                        {
                                            currentConfiguration: priorConfig,
                                            nextConfiguration: nextConfig,
                                            preParsedWorkbooks: preParsedXlsxCache
                                        }
                                    );
                                    if (!lockCheck.Allowed) {
                                        return this.recordPermissionFailure(
                                            saveType,
                                            lockCheck.Reason ?? 'Write rejected: new version content modifies a locked region.'
                                        );
                                    }
                                    const priorFileId = typeof priorRow.FileID === 'string' ? priorRow.FileID.trim() : null;
                                    const isFileModeSwap =
                                        (priorRow.ContentMode === 'File' || nextContentMode === 'File') &&
                                        priorFileId !== nextFileId;
                                    if (isFileModeSwap && !isArtifactOwner && !isTrustedAgentDraft && priorConfig) {
                                        const wipeCheck = ValidateArtifactContentMutationAgainstLocks(
                                            priorContent,
                                            '',
                                            actor.ID,
                                            false,
                                            {
                                                currentConfiguration: priorConfig,
                                                nextConfiguration: '{}',
                                                preParsedWorkbooks: preParsedXlsxCache
                                            }
                                        );
                                        if (!wipeCheck.Allowed) {
                                            return this.recordPermissionFailure(
                                                saveType,
                                                'Write rejected: File-mode artifact with protected ranges cannot be overwritten directly via FileID replacement.'
                                            );
                                        }
                                    }
                                }
                            } else if (
                                this.hasInitializedFields() &&
                                (typeof this.VersionNumber !== 'number' || this.VersionNumber < 1)
                            ) {
                                this.VersionNumber = 1;
                            }
                        }

                        if (!isTrustedCompaction && !isArtifactOwner) {
                            const wsParams: RunViewParams = {
                                EntityName: 'MJ: Artifact Working States',
                                ExtraFilter: 'ArtifactID=@artifactId',
                                Parameters: { artifactId: authArtifactId },
                                Fields: ['ID', 'ArtifactID', 'YjsState'],
                                IncludeBinaryFields: true,
                                MaxRows: 1,
                                SkipTotalRowCount: true,
                                ResultType: 'simple'
                            };
                            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(wsParams);
                            const wsRes = await RunView.FromMetadataProvider(provider).RunView<{
                                ID?: string;
                                YjsState?: string | Uint8Array | null;
                            }>(wsParams, systemActor);
                            if (!wsRes.Success && provider.ProviderType === 'Database') {
                                return this.recordPermissionFailure(
                                    saveType,
                                    'Permission denied: unable to verify active artifact working state locks before saving version.'
                                );
                            }
                            const rawYjsState = wsRes.Success ? wsRes.Results?.[0]?.YjsState : null;
                            const hasWorkingStateBytes =
                                (typeof rawYjsState === 'string' && rawYjsState.trim().length > 0) ||
                                (rawYjsState instanceof Uint8Array && rawYjsState.byteLength > 0);
                            if (hasWorkingStateBytes) {
                                const deserializer = GetWorkingStateContentDeserializer();
                                if (!deserializer) {
                                    if (provider.ProviderType === 'Database') {
                                        return this.recordPermissionFailure(
                                            saveType,
                                            'Permission denied: unable to decode active working-state locks before saving version.'
                                        );
                                    }
                                } else {
                                    let wsContent = '';
                                    try {
                                        wsContent = deserializer(rawYjsState);
                                    } catch (err) {
                                        LogError(
                                            `MJArtifactVersionEntityServer: failed to decode active working-state locks for artifact '${authArtifactId}': ${
                                                err instanceof Error ? err.message : String(err)
                                            }`
                                        );
                                        return this.recordPermissionFailure(
                                            saveType,
                                            'Permission denied: unable to decode active working-state locks before saving version.'
                                        );
                                    }
                                    if (wsContent && wsContent !== (priorRow?.Content ?? '')) {
                                        workingStateContentForDiagram = wsContent;
                                        const wsConfig = priorRow?.Configuration ?? null;
                                        const wsXlsxErr =
                                            (await preParseIfXlsx(wsContent, wsConfig)) ??
                                            (wsConfig !== null ? await preParseIfXlsx(wsContent, null) : null) ??
                                            (await preParseIfXlsx(nextContent, nextConfig ?? null)) ??
                                            (nextConfig != null ? await preParseIfXlsx(nextContent, null) : null);
                                        if (wsXlsxErr) {
                                            return this.recordPermissionFailure(saveType, wsXlsxErr);
                                        }
                                        const wsLockCheck = ValidateArtifactContentMutationAgainstLocks(
                                            wsContent,
                                            nextContent,
                                            actor.ID,
                                            false,
                                            {
                                                currentConfiguration: priorRow?.Configuration ?? null,
                                                nextConfiguration: nextConfig,
                                                preParsedWorkbooks: preParsedXlsxCache
                                            }
                                        );
                                        if (!wsLockCheck.Allowed) {
                                            return this.recordPermissionFailure(
                                                saveType,
                                                wsLockCheck.Reason ??
                                                    'Write rejected: new version content conflicts with a locked region in the active working state.'
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    const userIdField = this.safeGetField('UserID');
                    if (userIdField?.Dirty) {
                        const oldUserId = typeof userIdField.OldValue === 'string' ? userIdField.OldValue.trim() : '';
                        const rawUserId = this.safeReadStringProp('UserID');
                        const curUserId = rawUserId ? rawUserId.trim() : '';
                        if (!oldUserId || !UUIDsEqual(oldUserId, curUserId)) {
                            return this.recordPermissionFailure(
                                'update',
                                'Permission denied: UserID on a saved artifact version is immutable.'
                            );
                        }
                    }
                    const verNumField = this.safeGetField('VersionNumber');
                    const curVerNum = this.hasInitializedFields()
                        ? this.VersionNumber
                        : Object.getOwnPropertyDescriptor(this, 'VersionNumber')?.value;
                    if (verNumField?.Dirty && verNumField.OldValue !== undefined && verNumField.OldValue !== curVerNum) {
                        return this.recordPermissionFailure(
                            'update',
                            'Permission denied: VersionNumber on a saved artifact version is immutable.'
                        );
                    }

                    const contentField = this.safeGetField('Content');
                    const configurationField = this.safeGetField('Configuration');
                    const contentModeField = this.safeGetField('ContentMode');
                    const fileIdField = this.safeGetField('FileID');
                    const contentHashField = this.safeGetField('ContentHash');
                    const mutatesVersionContent = Boolean(
                        contentField?.Dirty ||
                        configurationField?.Dirty ||
                        contentModeField?.Dirty ||
                        fileIdField?.Dirty ||
                        contentHashField?.Dirty
                    );

                    if (mutatesVersionContent) {
                        if (!isTrustedAgentDraft && !isTrustedCompaction) {
                            return this.recordPermissionFailure(
                                'update',
                                'Permission denied: saved artifact versions are immutable; create a new version instead.'
                            );
                        }
                        const savedVersionId = this.safeReadId();
                        if (canQueryDb && savedVersionId && IsValidUUID(savedVersionId)) {
                            const linkCheckParams: RunViewParams = {
                                EntityName: 'MJ: Artifact Guest Share Links',
                                ExtraFilter: 'ArtifactVersionID=@artifactVersionId',
                                Parameters: { artifactVersionId: savedVersionId },
                                Fields: ['ID'],
                                MaxRows: 1,
                                SkipTotalRowCount: true,
                                ResultType: 'simple'
                            };
                            getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(linkCheckParams);
                            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(linkCheckParams);
                            const linkRes = await RunView.FromMetadataProvider(provider).RunView<{ ID?: string }>(
                                linkCheckParams,
                                systemActor
                            );
                            if (!linkRes.Success && provider.ProviderType === 'Database') {
                                return this.recordPermissionFailure(
                                    'update',
                                    'Permission denied: unable to verify whether version is pinned by guest share links.'
                                );
                            }
                            if ((linkRes.Results?.length ?? 0) > 0) {
                                return this.recordPermissionFailure(
                                    'update',
                                    'Permission denied: cannot mutate an artifact version referenced by guest share links.'
                                );
                            }
                        }
                        const oldContent = typeof contentField?.OldValue === 'string' ? contentField.OldValue : '';
                        const nextContent = this.safeReadStringProp('Content') ?? '';
                        const oldConfig = typeof configurationField?.OldValue === 'string' ? configurationField.OldValue : null;
                        const nextConfig = this.safeReadStringProp('Configuration');
                        if (!isTrustedCompaction && ((oldContent.length > 0 && oldContent !== nextContent) || (oldConfig && oldConfig !== nextConfig))) {
                            if (diagram) {
                                const diagLock = ValidateDiagramVersionLocks(oldContent, nextContent, isArtifactOwner);
                                if (!diagLock.Valid) {
                                    return this.recordPermissionFailure(
                                        'update',
                                        diagLock.Reason ?? 'Write rejected: draft update modifies a locked diagram element or layer.'
                                    );
                                }
                            }
                            const draftXlsxErr =
                                (await preParseIfXlsx(oldContent, oldConfig)) ??
                                (oldConfig !== null ? await preParseIfXlsx(oldContent, null) : null) ??
                                (await preParseIfXlsx(nextContent, nextConfig ?? null)) ??
                                (nextConfig != null ? await preParseIfXlsx(nextContent, null) : null);
                            if (draftXlsxErr) {
                                return this.recordPermissionFailure('update', draftXlsxErr);
                            }
                            const lockCheck = ValidateArtifactContentMutationAgainstLocks(
                                oldContent,
                                nextContent,
                                actor.ID,
                                isArtifactOwner,
                                {
                                    currentConfiguration: oldConfig,
                                    nextConfiguration: nextConfig,
                                    preParsedWorkbooks: preParsedXlsxCache
                                }
                            );
                            if (!lockCheck.Allowed) {
                                return this.recordPermissionFailure(
                                    'update',
                                    lockCheck.Reason ?? 'Write rejected: draft update modifies a locked region.'
                                );
                            }
                        }
                    }
                }

                if (provider.ProviderType === 'Database' && canQueryDb && IsValidUUID(authArtifactId)) {
                    const rawVersionFileId = this.safeReadStringProp('FileID');
                    const trimmedVersionFileId = rawVersionFileId ? rawVersionFileId.trim() : '';
                    const versionFileIdField = this.safeGetField('FileID');
                    const versionFileIdChanged =
                        !this.IsSaved || !versionFileIdField || Boolean(versionFileIdField.Dirty);
                    if (
                        versionFileIdChanged &&
                        trimmedVersionFileId.length > 0 &&
                        IsValidUUID(trimmedVersionFileId)
                    ) {
                        const fileReadCheck = await VerifyCallerCanReadFile(
                            provider,
                            trimmedVersionFileId,
                            actor
                        );
                        if (!fileReadCheck.Allowed) {
                            return this.recordPermissionFailure(
                                saveType,
                                fileReadCheck.Reason ??
                                    'Permission denied: caller does not have read access to the referenced FileID.'
                            );
                        }
                        const fileReuseGuard = await CheckRestrictedFileIdReuseForArtifacts(
                            provider,
                            trimmedVersionFileId,
                            [authArtifactId],
                            actor,
                            {
                                ContextLabel: `artifact '${authArtifactId}' version`
                            }
                        );
                        if (!fileReuseGuard.Allowed) {
                            return this.recordPermissionFailure(
                                saveType,
                                fileReuseGuard.Reason ??
                                    'Permission denied: caller is not entitled to attach a restricted rendition FileID to this artifact version.'
                            );
                        }
                    }
                }
            }

            const contentField = this.safeGetField('Content');
            const configurationField = this.safeGetField('Configuration');
            const previousContentValue =
                typeof contentField?.OldValue === 'string' ? contentField.OldValue : null;
            const previousConfigValue =
                typeof configurationField?.OldValue === 'string' ? configurationField.OldValue : null;
            const contentDirty = this.IsSaved === false || contentField?.Dirty;
            const configDirty = this.IsSaved === false || configurationField?.Dirty;
            const currentContentMode = this.hasInitializedFields() ? this.ContentMode : null;
            const hasPendingVideoVersionInGroup = Boolean(
                group &&
                    IsValidUUID(this.ArtifactID) &&
                    HasPendingVideoProductionVersionInGroup(group, this.ArtifactID, this.safeReadId()),
            );
            if (hasPendingVideoVersionInGroup) {
                videoProduction = true;
            }
            const effectiveContentChanged = Boolean(contentDirty || hasPendingVideoVersionInGroup);

            if (effectiveContentChanged || this.safeGetField('ContentMode')?.Dirty) {
                if (db && isServerSystemUser(actor) && IsValidUUID(this.ArtifactID)) {
                    // Trusted compaction must obey the same schema as an interactive save.
                    const parent = await RunView.FromMetadataProvider(db).RunView<Pick<MJArtifactEntity, 'Type' | 'TypeID'>>({
                        EntityName: 'MJ: Artifacts', ExtraFilter: 'ID=@id', Parameters: {id: this.ArtifactID},
                        Fields: ['Type', 'TypeID'], ResultType: 'simple', BypassCache: true,
                    }, actor);
                    if (!parent.Success) return this.recordPermissionFailure(saveType, 'Cannot verify artifact type.');
                    const leafClass = ClassifyProtectedArtifactLeaf({
                        TypeID: parent.Results[0]?.TypeID,
                        TypeName: parent.Results[0]?.Type,
                    });
                    if (leafClass.CycleDetected) {
                        return this.recordPermissionFailure(saveType, 'Cannot verify artifact type hierarchy.');
                    }
                    workflow = leafClass.Kind === 'workflow';
                    diagram = leafClass.Kind === 'diagram';
                    if (IsVideoProductionArtifact(parent.Results[0]?.Type, this.hasInitializedFields() ? this.MimeType : null)) {
                        videoProduction = true;
                    }
                }
                if (workflow && (currentContentMode === 'File' || !ParseWorkflowDraftContent(this.safeReadStringProp('Content') ?? '')))
                    return this.recordPermissionFailure(saveType, 'Invalid Workflow draft content. No version was saved.');
                if (diagram) {
                    const diagramCheck = ValidateDirectDiagramVersionSave({
                        Content: this.safeReadStringProp('Content') ?? '',
                        ContentMode: currentContentMode,
                        PriorContent: priorContentForDiagram,
                        WorkingStateContent: workingStateContentForDiagram,
                        IsArtifactOwner: isOwnerForDiagram || isServerSystemUser(actor),
                        SkipLockChecks: isTrustedCompaction || isTrustedRestore,
                    });
                    if (!diagramCheck.Valid) {
                        return this.recordPermissionFailure(
                            saveType,
                            diagramCheck.Reason ?? 'Invalid Diagram content. No version was saved.'
                        );
                    }
                }
            }

            if ((effectiveContentChanged || configDirty) && currentContentMode !== 'File') {
                const effectiveContent = this.safeReadStringProp('Content') ?? '';
                const effectiveConfig = this.safeReadStringProp('Configuration');
                const frozenSceneCheck = ValidateSignedFrozenScenesInVersionContent({
                    Content: effectiveContent,
                    Configuration: effectiveConfig,
                    HostArtifactID: this.ArtifactID,
                });
                if (!frozenSceneCheck.Valid) {
                    return this.recordPermissionFailure(
                        saveType,
                        frozenSceneCheck.Reason ?? 'Write rejected: invalid or tampered frozen protected scene.'
                    );
                }
                const looksLikeSpreadsheet = (raw: string | null | undefined): boolean => {
                    if (!raw || typeof raw !== 'string') return false;
                    const trimmed = raw.trim();
                    return (
                        (trimmed.startsWith('{') && trimmed.includes('"Worksheets"')) ||
                        trimmed.startsWith('data:') ||
                        trimmed.startsWith('UEsDB')
                    );
                };
                if (looksLikeSpreadsheet(effectiveContent) || looksLikeSpreadsheet(effectiveConfig)) {
                    const effectiveContentArg = looksLikeSpreadsheet(effectiveContent) ? effectiveContent : null;
                    const effectiveConfigArg = looksLikeSpreadsheet(effectiveConfig) ? effectiveConfig : null;
                    const effectivePairKey = MakePreParsedWorkbookCacheKey(
                        effectiveContentArg,
                        effectiveConfigArg
                    );
                    if (!preParsedXlsxCache.has(effectivePairKey)) {
                        try {
                            await SpreadsheetEngine.Instance.ParseWorkbookIsolated(
                                effectiveContentArg,
                                effectiveConfigArg,
                                { SkipEvaluate: true }
                            );
                        } catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            return this.recordPermissionFailure(saveType, msg);
                        }
                    }
                }
            }

            if (effectiveContentChanged && currentContentMode !== 'File') {
                const effectiveContent = this.safeReadStringProp('Content') ?? '';
                // 1. Always recompute server-side ContentHash & ContentSizeBytes when content changes
                //    or replaces a pending grouped version save (`B3`, `R8-H1`).
                const currentHash = this.hasInitializedFields() ? this.ContentHash : Object.getOwnPropertyDescriptor(this, 'ContentHash')?.value;
                if (effectiveContent.length > 0 || (typeof currentHash === 'string' && currentHash.length > 0)) {
                    const nextHash = effectiveContent.length > 0 ? this.CalculateContentHash(effectiveContent) : '';
                    const nextBytes = CalculateContentSizeBytes(effectiveContent);
                    if (this.hasInitializedFields()) {
                        this.ContentHash = nextHash;
                        this.ContentSizeBytes = nextBytes;
                    } else {
                        this.safeWriteStubProp('ContentHash', nextHash);
                        this.safeWriteStubProp('ContentSizeBytes', nextBytes);
                    }
                }

                // 2. Extract attributes when content is non-empty (or clear stale pending attributes when cleared)
                if (effectiveContent.length > 0) {
                    try {
                        await this.ExtractAndSaveAttributes();
                    } catch (error) {
                        this._pendingAttributes = null;
                        LogError(
                            `Error in MJArtifactVersionEntityServer.Save attribute extraction: ${
                                error instanceof Error ? error.message : String(error)
                            }`
                        );
                    }
                } else {
                    this._pendingAttributes = null;
                }
            }

            let preVerifiedVideoFileIDs: string[] | undefined;
            const fileIdField = this.hasInitializedFields() ? this.Fields.find((f) => f.Name === 'FileID') : undefined;
            const previousFileIdValue = typeof fileIdField?.OldValue === 'string' ? fileIdField.OldValue : null;
            const currentFileIdValue = this.safeReadStringProp('FileID');
            const fileIdChanged = Boolean(
                fileIdField?.Dirty ||
                    hasPendingVideoVersionInGroup ||
                    (saveType === 'create' && Boolean(currentFileIdValue?.trim())),
            );
            const needsVideoProductionReconcile = Boolean(
                videoProduction &&
                    provider &&
                    IsValidUUID(this.ArtifactID) &&
                    ((effectiveContentChanged && currentContentMode !== 'File') ||
                        (currentContentMode === 'File' && fileIdChanged)),
            );

            const preparedArtifactId = this.ArtifactID;
            const preparedContentAtHash = this.safeReadStringProp('Content');
            const preparedFileIdAtHash = this.safeReadStringProp('FileID');
            const preparedContentModeAtHash = this.safeReadStringProp('ContentMode');

            // R11-H2: For standalone Video Production saves, hold the reentrant per-artifact mutex
            // across preparation, DB transaction begin, super.Save(), reconciliation, and commit/rollback
            // so concurrent requests targeting the same database serialize cleanly.
            const executeSavePersistence = async (): Promise<{
                saveResult: boolean;
                isCompleteGroupedReversal: boolean;
                queuedVersionTxItem: TransactionItem | undefined;
                capturedArtifactId: string;
                capturedVersionId: string | null;
                capturedVersionNumber: number;
                capturedContent: string | null;
                capturedDescription: string | null;
                capturedComments: string | null;
                capturedUpdatedByUserId: string | undefined;
                failedEarly: boolean;
            }> => {
                const buildEarlyFailure = () => ({
                    saveResult: false,
                    isCompleteGroupedReversal: false,
                    queuedVersionTxItem: undefined,
                    capturedArtifactId: preparedArtifactId,
                    capturedVersionId: this.safeReadId(),
                    capturedVersionNumber: 0,
                    capturedContent: null,
                    capturedDescription: null,
                    capturedComments: null,
                    capturedUpdatedByUserId: undefined,
                    failedEarly: true,
                });
                const sameOptionalUuid = (a: string | null | undefined, b: string | null | undefined): boolean => {
                    const aTrim = typeof a === 'string' ? a.trim() : '';
                    const bTrim = typeof b === 'string' ? b.trim() : '';
                    if (!aTrim && !bTrim) {
                        return true;
                    }
                    if (IsValidUUID(aTrim) && IsValidUUID(bTrim)) {
                        return UUIDsEqual(aTrim, bTrim);
                    }
                    return (a ?? null) === (b ?? null);
                };
                const normalizedMode = (val: string | null | undefined): string =>
                    typeof val === 'string' && val.trim().length > 0 ? val.trim() : 'Text';
                const hasMutatedCoreFields = (): boolean =>
                    !sameOptionalUuid(this.ArtifactID, preparedArtifactId) ||
                    this.safeReadStringProp('Content') !== preparedContentAtHash ||
                    !sameOptionalUuid(this.safeReadStringProp('FileID'), preparedFileIdAtHash) ||
                    normalizedMode(this.safeReadStringProp('ContentMode')) !== normalizedMode(preparedContentModeAtHash);
                const hasMutatedBeforePersistence = (expectedConfig: string | null): boolean =>
                    hasMutatedCoreFields() ||
                    this.safeReadStringProp('Configuration') !== expectedConfig;

                if (hasMutatedCoreFields()) {
                    this.recordPermissionFailure(
                        saveType,
                        'Concurrent entity mutation detected during Save() preparation; aborting Save to prevent inconsistent content, hash, configuration, and file links.',
                    );
                    return buildEarlyFailure();
                }

                if (needsVideoProductionReconcile && provider) {
                    const effectiveContent = preparedContentModeAtHash === 'File' ? null : (preparedContentAtHash ?? '');
                    const prep = await PrepareVideoProductionVersionSaveConfig({
                        ArtifactID: preparedArtifactId,
                        RawConfiguration: this.safeReadStringProp('Configuration'),
                        PreviousConfiguration: previousConfigValue,
                        Content: effectiveContent,
                        CurrentVersionFileID: preparedContentModeAtHash === 'File' ? preparedFileIdAtHash : null,
                        Provider: provider,
                        Actor: actor,
                        IsSystemActor: isServerSystemUser(actor),
                        TransactionGroup: group ?? null,
                        InternalVersionQueryGuard: (q) => getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(q),
                    });
                    if (!prep.Success) {
                        this.recordPermissionFailure(
                            saveType,
                            prep.ErrorMessage ?? 'Failed preparing Video Production file links and poster configuration.',
                        );
                        return buildEarlyFailure();
                    }
                    if (hasMutatedCoreFields()) {
                        this.recordPermissionFailure(
                            saveType,
                            'Concurrent entity mutation detected during Save() preparation; aborting Save to prevent inconsistent content, hash, configuration, and file links.',
                        );
                        return buildEarlyFailure();
                    }
                    preVerifiedVideoFileIDs = prep.DesiredFileIDs;
                    if (prep.Configuration !== this.safeReadStringProp('Configuration') && this.hasInitializedFields()) {
                        this.Configuration = prep.Configuration;
                    }
                }

                // R11-H8 / R12-H3: Capture immutable entity values BEFORE opening the transaction /
                // calling super.Save(), and re-verify immediately after BeginEntityTransaction() so
                // any mutation occurring between preparation and persistence rejects cleanly instead
                // of persisting divergent content/hash/configuration/links.
                const hasFields = this.hasInitializedFields();
                const capturedArtifactId = preparedArtifactId;
                const capturedVersionIdBeforeSave = this.safeReadId();
                const capturedContent = preparedContentAtHash;
                const capturedConfiguration = this.safeReadStringProp('Configuration');
                const capturedFileId = preparedFileIdAtHash;
                const rawVerNum = hasFields
                    ? this.VersionNumber
                    : Object.getOwnPropertyDescriptor(this, 'VersionNumber')?.value;
                const capturedVersionNumber = typeof rawVerNum === 'number' ? rawVerNum : 0;
                const capturedDescription = this.safeReadStringProp('Description');
                const capturedComments = this.safeReadStringProp('Comments');
                const capturedUpdatedByUserId =
                    this.safeReadStringProp('UserID') || this.ContextCurrentUser?.ID;

                // Enclose standalone Video Production persistence + link reconciliation in a single
                // atomic transaction so failed linking rolls back BOTH the DB transaction AND the
                // entity's in-memory IsSaved/Dirty state for safe retry (H1).
                const ownVideoTx =
                    needsVideoProductionReconcile && !group && db
                        ? await db.BeginEntityTransaction()
                        : null;
                const preSaveSnapshot =
                    (ownVideoTx || group) && this.hasInitializedFields() ? this.CaptureSaveRollbackSnapshot() : null;
                // R12-H3: Verify the entity was not mutated while awaiting BeginEntityTransaction().
                if (hasMutatedBeforePersistence(capturedConfiguration)) {
                    if (ownVideoTx) {
                        await ownVideoTx.Rollback();
                    }
                    this.recordPermissionFailure(
                        saveType,
                        'Concurrent entity mutation detected during Save() before persistence; aborting Save to prevent inconsistent content, hash, configuration, and file links.',
                    );
                    return buildEarlyFailure();
                }
                // R11-H7: Match prior pending version items by version ID (not only JS entity object
                // identity) so saving a second instance of the same version coalesces cleanly.
                const priorPendingItems =
                    hasPendingVideoVersionInGroup && group
                        ? (capturedVersionIdBeforeSave
                              ? FindPendingVersionTxItemsInGroup(group, capturedVersionIdBeforeSave)
                              : group.GetPendingItemsForEntity(this))
                        : [];
                const beforeOwnEntityItems = group ? new Set(group.GetPendingItemsForEntity(this)) : null;
                const beforeVersionLinkState =
                    group && IsValidUUID(capturedArtifactId)
                        ? SnapshotGroupVersionTxState(group, capturedArtifactId, capturedVersionIdBeforeSave)
                        : null;
                const operationOwnedItems: TransactionItem[] = [];
                const rollbackFailedGroupSave = (): void => {
                    if (group) {
                        // R10-H3 / R11-H5 / R11-M1: Cancel ONLY items owned by this failed Save() +
                        // its link reconciliation and restore ONLY this version's pending state so
                        // unrelated concurrent siblings in the same group survive completely intact.
                        if (operationOwnedItems.length > 0) {
                            group.CancelPendingItems(operationOwnedItems, false);
                        }
                        if (IsValidUUID(capturedArtifactId) && beforeVersionLinkState) {
                            RollbackGroupVersionTxOperation(
                                group,
                                capturedArtifactId,
                                beforeVersionLinkState,
                                operationOwnedItems,
                            );
                        }
                        this.RestoreSaveRollbackSnapshot(preSaveSnapshot);
                    }
                };

                // R9-H1 / R11-H7: Never force IgnoreDirtyState: true on coalesced grouped saves.
                // When every field matches the persisted DB baseline (!this.Dirty && !options?.IgnoreDirtyState),
                // reconcile file links and cancel the superseded queued UPDATE(s) (including from any
                // other entity instance representing the same version).
                const isCompleteGroupedReversal = Boolean(
                    hasPendingVideoVersionInGroup &&
                        group &&
                        !this.Dirty &&
                        !options?.IgnoreDirtyState,
                );

                let saveResult = false;
                let queuedVersionTxItem: TransactionItem | undefined;
                const createdLinkTxItems: TransactionItem[] = [];
                const deletedLinkTxItems: TransactionItem[] = [];
                try {
                    if (isCompleteGroupedReversal) {
                        saveResult = true;
                    } else {
                        saveResult = await super.Save(options);
                    }

                    const capturedVersionIdAfterSave = this.safeReadId() ?? capturedVersionIdBeforeSave;

                    if (saveResult && group && beforeOwnEntityItems) {
                        const newlyQueuedForEntity = group
                            .GetPendingItemsForEntity(this)
                            .filter((item) => !beforeOwnEntityItems.has(item));
                        operationOwnedItems.push(...newlyQueuedForEntity);
                        queuedVersionTxItem = newlyQueuedForEntity.at(-1);
                    }

                    // R12-H3 + R13-H1: Only run the post-Save rollback guard when an owned DB
                    // transaction or TransactionGroup can actually roll back (never claim rollback
                    // after a standalone non-Video-Production commit), and compare UUID columns
                    // case-insensitively via UUIDsEqual so SQL Server/PG casing never false-triggers.
                    if (
                        saveResult &&
                        !isCompleteGroupedReversal &&
                        (ownVideoTx || group) &&
                        hasMutatedBeforePersistence(capturedConfiguration)
                    ) {
                        if (ownVideoTx) {
                            await ownVideoTx.Rollback();
                            this.RestoreSaveRollbackSnapshot(preSaveSnapshot);
                        } else {
                            rollbackFailedGroupSave();
                        }
                        this.recordPermissionFailure(
                            saveType,
                            'Concurrent entity mutation detected during Save(); rolled back to prevent persisted content from diverging from hash, configuration, and file links.',
                        );
                        return buildEarlyFailure();
                    }

                    if (saveResult && needsVideoProductionReconcile && provider) {
                        const reconcileResult = await ReconcileVideoProductionArtifactFileLinks({
                            ArtifactID: capturedArtifactId,
                            CurrentContent: currentContentMode === 'File' ? null : capturedContent,
                            PreviousContent: previousContentValue,
                            CurrentConfiguration: capturedConfiguration,
                            PreviousConfiguration: previousConfigValue,
                            CurrentVersionID: capturedVersionIdAfterSave,
                            CurrentVersionFileID: capturedFileId,
                            PreviousVersionFileID: previousFileIdValue,
                            Provider: provider,
                            Actor: actor,
                            IsSystemActor: isServerSystemUser(actor),
                            TransactionGroup: group ?? null,
                            PreVerifiedAuthorizedFileIDs: preVerifiedVideoFileIDs,
                            QueuedItemsOut: operationOwnedItems,
                            InternalVersionQueryGuard: (q) => getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(q),
                        });
                        if (reconcileResult.CreatedTxItems?.length) {
                            createdLinkTxItems.push(...reconcileResult.CreatedTxItems);
                        }
                        if (reconcileResult.DeletedTxItems?.length) {
                            deletedLinkTxItems.push(...reconcileResult.DeletedTxItems);
                        }
                        if (!reconcileResult.Success) {
                            if (ownVideoTx) {
                                await ownVideoTx.Rollback();
                                this.RestoreSaveRollbackSnapshot(preSaveSnapshot);
                            } else {
                                rollbackFailedGroupSave();
                            }
                            this.recordPermissionFailure(
                                saveType,
                                reconcileResult.ErrorMessage ?? 'Failed reconciling MJ: File Entity Record Links for Video Production.',
                            );
                            return {
                                saveResult: false,
                                isCompleteGroupedReversal,
                                queuedVersionTxItem,
                                capturedArtifactId,
                                capturedVersionId: capturedVersionIdAfterSave,
                                capturedVersionNumber,
                                capturedContent,
                                capturedDescription,
                                capturedComments,
                                capturedUpdatedByUserId,
                                failedEarly: true,
                            };
                        }
                    }

                    if (saveResult && priorPendingItems.length > 0 && group) {
                        // Mark superseded items as coalesced so their external-cancellation link-cleanup
                        // hooks do not undo the replacement save's reconciled links (R10-H6, R11-H4).
                        for (const priorItem of priorPendingItems) {
                            coalescedVersionTxItems.add(priorItem);
                        }
                        group.CancelPendingItems(priorPendingItems, false);
                    }

                    if (saveResult && queuedVersionTxItem && group && needsVideoProductionReconcile && IsValidUUID(capturedArtifactId)) {
                        // R10-H6 / R11-H4: Always attach dependent link cancellation (carrying forward
                        // prior coalesced creates + new creates + new deletes) so externally cancelling
                        // ANY queued Video Production version save cleans up every dependent operation.
                        AttachVersionDependentCancellationInGroup(
                            group,
                            capturedArtifactId,
                            capturedVersionIdAfterSave,
                            queuedVersionTxItem,
                            createdLinkTxItems,
                            deletedLinkTxItems,
                            [],
                            coalescedVersionTxItems,
                        );
                    }

                    if (ownVideoTx) {
                        if (saveResult) {
                            await ownVideoTx.Commit();
                        } else {
                            await ownVideoTx.Rollback();
                            this.RestoreSaveRollbackSnapshot(preSaveSnapshot);
                        }
                    } else if (!saveResult) {
                        rollbackFailedGroupSave();
                    }

                    return {
                        saveResult,
                        isCompleteGroupedReversal,
                        queuedVersionTxItem,
                        capturedArtifactId,
                        capturedVersionId: capturedVersionIdAfterSave,
                        capturedVersionNumber,
                        capturedContent,
                        capturedDescription,
                        capturedComments,
                        capturedUpdatedByUserId,
                        failedEarly: false,
                    };
                } catch (txErr) {
                    if (ownVideoTx) {
                        await ownVideoTx.Rollback();
                        this.RestoreSaveRollbackSnapshot(preSaveSnapshot);
                    } else {
                        rollbackFailedGroupSave();
                    }
                    throw txErr;
                }
            };

            const persisted =
                !group && needsVideoProductionReconcile && IsValidUUID(this.ArtifactID)
                    ? await WithVideoProductionArtifactLock(this.ArtifactID, executeSavePersistence)
                    : await executeSavePersistence();
            if (persisted.failedEarly) {
                return false;
            }
            const {
                saveResult,
                isCompleteGroupedReversal,
                queuedVersionTxItem,
                capturedArtifactId,
                capturedVersionId,
                capturedVersionNumber,
                capturedContent,
                capturedDescription,
                capturedComments,
                capturedUpdatedByUserId,
            } = persisted;

            // Notify ArtifactCollaborationServer when a version's content is saved so active Yjs rooms
            // or persisted working states reconcile out-of-band version writes (REST save, Restore, Library edit).
            if (saveResult && !isCompleteGroupedReversal && effectiveContentChanged && typeof capturedContent === 'string' && capturedArtifactId) {
                try {
                    const versionId = capturedVersionId ?? '';
                    const payload: ArtifactVersionSavedEventPayload = {
                        ArtifactID: capturedArtifactId,
                        VersionID: versionId,
                        VersionNumber: capturedVersionNumber,
                        Content: capturedContent,
                        PreviousContent: previousContentValue,
                        Description: capturedDescription,
                        Comments: capturedComments,
                        IsRestore: isTrustedRestore,
                        UpdatedByUserID: capturedUpdatedByUserId
                    };
                    const publish = async () => {
                        MJGlobal.Instance.RaiseEvent({
                            component: this,
                            event: MJEventType.ComponentEvent,
                            eventCode: ARTIFACT_VERSION_SAVED_EVENT_CODE,
                            args: payload
                        });
                    };
                    const schedule = () => {
                        if (db && token?.Epoch != null) {
                            // A rebase writes a baseline and then the editable head. Rooms should
                            // see only the final committed version, never a rolled-back savepoint.
                            db.ScheduleAfterCommit(ARTIFACT_VERSION_SAVED_EVENT_CODE + NormalizeUUID(payload.ArtifactID),
                                publish, ARTIFACT_VERSION_SAVED_EVENT_CODE, token);
                        } else {
                            void publish().catch(error => LogError(String(error)));
                        }
                    };
                    if (group?.TransactionNotifications$) {
                        const targetItem = queuedVersionTxItem;
                        const subscription = group.TransactionNotifications$.subscribe(notification => {
                            if (!notification.success) {
                                // Keep subscription alive across failed attempts so Submit(true) retries still publish (R10-H5).
                                return;
                            }
                            subscription.unsubscribe();
                            // Only publish if this exact TransactionItem executed (not superseded/cancelled — R9-M2).
                            if (targetItem && notification.results && !notification.results.some((r) => r.Transaction === targetItem)) {
                                return;
                            }
                            schedule();
                        });
                        if (targetItem) {
                            targetItem.AddCancelHook(() => subscription.unsubscribe());
                        }
                    } else schedule();
                } catch (error) {
                    LogError(
                        `Error raising ${ARTIFACT_VERSION_SAVED_EVENT_CODE} in MJArtifactVersionEntityServer.Save: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                }
            }

            // After successful save, create ArtifactVersionAttribute records
            if (saveResult && this._pendingAttributes && this._pendingAttributes.length > 0) {
                try {
                    const savedAttributes = await this.SaveAttributeRecords(this._pendingAttributes);
                    this._loadedAttributes = savedAttributes;
                    this._pendingAttributes = null;
                } catch (error) {
                    LogError(
                        `Error saving ArtifactVersionAttribute records: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                }
            }

            return saveResult;
        } finally {
            trustedRestoreSet.delete(this);
            trustedDraftSet.delete(this);
            trustedCompactionSet.delete(this);
        }
    }

    /**
     * Enforces `ArtifactPermissionEngine` `CanDelete` on `this.ArtifactID` for non-system users (`Blocker 2`),
     * and cleans up referencing `MJ: Artifact Guest Share Links` before deleting the version (`S8`).
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        let deletedArtifactType: string | null = null;
        const actor = this.ContextCurrentUser;
        const provider = resolveMetadataProvider(this.ProviderToUse, actor);
        if (provider?.ProviderType === 'Database' && !HasWorkflowDraftRolePrivilege(this) &&
            await IsWorkflowReceipt(this.safeReadId(), provider, actor)) {
            return this.recordPermissionFailure('delete', 'Published workflow receipts cannot be deleted.');
        }
        const artifactIdFieldBeforeDelete = this.safeGetField('ArtifactID');
        const oldArtifactIdBeforeDelete =
            typeof artifactIdFieldBeforeDelete?.OldValue === 'string' &&
            artifactIdFieldBeforeDelete.OldValue.trim().length > 0
                ? artifactIdFieldBeforeDelete.OldValue.trim()
                : null;
        const currentArtifactIdBeforeDelete = this.ArtifactID ? this.ArtifactID.trim() : '';
        // Immutable authorized ArtifactID snapshot retained across all async delete steps (R5-H1).
        let authorizedArtifactId =
            (this.IsSaved ? oldArtifactIdBeforeDelete : null) ?? currentArtifactIdBeforeDelete;

        if (!isServerSystemUser(actor)) {
            if (provider?.ProviderType === 'Network') {
                return super.Delete(options);
            }
            const oldArtifactId = oldArtifactIdBeforeDelete;
            const currentArtifactId = currentArtifactIdBeforeDelete;

            if (
                this.IsSaved &&
                oldArtifactId &&
                (!currentArtifactId || !UUIDsEqual(oldArtifactId, currentArtifactId))
            ) {
                return this.recordPermissionFailure(
                    'delete',
                    'Permission denied: ArtifactID cannot be reassigned before deleting an artifact version.'
                );
            }

            const authArtifactId = (this.IsSaved ? oldArtifactId : null) ?? currentArtifactId;
            if (!actor || !provider || !authArtifactId) {
                return this.recordPermissionFailure(
                    'delete',
                    'Permission denied: authenticated user context and target ArtifactID are required to delete an artifact version.'
                );
            }
            authorizedArtifactId = authArtifactId;
            const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                provider,
                authArtifactId,
                actor
            );
            if (!perms.CanDelete) {
                return this.recordPermissionFailure(
                    'delete',
                    `Permission denied: user '${actor.Email || actor.ID}' does not hold Delete permission on artifact '${authArtifactId}'.`
                );
            }

            const canQueryDb = typeof (provider as { RunView?: unknown }).RunView === 'function';
            let isArtifactOwner = perms.Source === 'Owner';
            const systemActor = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? actor;
            if (canQueryDb && IsValidUUID(authArtifactId)) {
                const artParams: RunViewParams = {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: 'ID=@id',
                    Parameters: { id: authArtifactId },
                    Fields: ['ID', 'UserID', 'Type'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                };
                getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(artParams);
                ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(artParams);
                const artRes = await RunView.FromMetadataProvider(provider).RunView<{ ID?: string; UserID?: string | null; Type?: string | null }>(
                    artParams,
                    systemActor
                );
                if (!artRes.Success && provider.ProviderType === 'Database') {
                    return this.recordPermissionFailure(
                        'delete',
                        'Permission denied: unable to verify parent artifact ownership before deleting version.'
                    );
                }
                const artRow = artRes.Results?.[0];
                deletedArtifactType = artRow?.Type ?? null;
                if (artRow?.UserID && UUIDsEqual(artRow.UserID, actor.ID)) {
                    isArtifactOwner = true;
                }

                if (!isArtifactOwner) {
                    const versionsParams: RunViewParams = {
                        EntityName: ARTIFACT_VERSION_ENTITY_NAME,
                        ExtraFilter: 'ArtifactID=@artifactId',
                        Parameters: { artifactId: authArtifactId },
                        OrderBy: 'VersionNumber DESC',
                        Fields: ['ID', 'VersionNumber', 'Content', 'Configuration'],
                        IgnoreMaxRows: true,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    };
                    getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(versionsParams);
                    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(versionsParams);
                    const verRes = await RunView.FromMetadataProvider(provider).RunView<{
                        ID?: string;
                        VersionNumber?: number | null;
                        Content?: string | null;
                        Configuration?: string | null;
                    }>(versionsParams, systemActor);
                    if (!verRes.Success && provider.ProviderType === 'Database') {
                        return this.recordPermissionFailure(
                            'delete',
                            'Permission denied: unable to verify artifact version locks before deleting version.'
                        );
                    }
                    const versionRows = verRes.Results ?? [];
                    const deletingId = this.safeReadId();
                    const targetRow = deletingId
                        ? versionRows.find((r) => r.ID && UUIDsEqual(r.ID, deletingId))
                        : undefined;
                    const isLatestVersion =
                        Boolean(targetRow && versionRows[0]?.ID && UUIDsEqual(targetRow.ID!, versionRows[0].ID!)) ||
                        versionRows.length === 0;
                    const deletedContent =
                        typeof targetRow?.Content === 'string'
                            ? targetRow.Content
                            : this.safeReadStringProp('Content') ?? '';
                    const deletedConfig =
                        typeof targetRow?.Configuration === 'string'
                            ? targetRow.Configuration
                            : this.safeReadStringProp('Configuration');
                    const remainingLatest = versionRows.find((r) => !deletingId || !r.ID || !UUIDsEqual(r.ID, deletingId));
                    if (isLatestVersion && (deletedContent.length > 0 || (deletedConfig && deletedConfig.length > 0))) {
                        const deleteLockCheck = ValidateArtifactContentMutationAgainstLocks(
                            deletedContent,
                            typeof remainingLatest?.Content === 'string' ? remainingLatest.Content : '',
                            actor.ID,
                            false,
                            {
                                currentConfiguration: deletedConfig,
                                nextConfiguration:
                                    typeof remainingLatest?.Configuration === 'string'
                                        ? remainingLatest.Configuration
                                        : null
                            }
                        );
                        if (!deleteLockCheck.Allowed) {
                            return this.recordPermissionFailure(
                                'delete',
                                deleteLockCheck.Reason ??
                                    'Permission denied: cannot delete a locked artifact version as a non-owner.'
                            );
                        }
                    }
                }
            }
        }

        const versionIdForCascade = this.safeReadId();
        let deletedContentForCleanup = this.safeReadStringProp('Content');
        let deletedFileIdForCleanup = this.safeReadStringProp('FileID');
        let deletedConfigForCleanup = this.safeReadStringProp('Configuration');
        let artifactIdForCleanup = authorizedArtifactId;
        let mimeForCleanup = this.hasInitializedFields() ? this.MimeType : null;
        const canQueryDbForCleanup = Boolean(
            provider && typeof (provider as { RunView?: unknown }).RunView === 'function',
        );
        const cleanupSystemActor =
            provider && canQueryDbForCleanup
                ? (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? actor
                : actor;

        const deleteGroup = this.TransactionGroup;
        const executeDeleteUnderLockIfStandalone = async (lockedArtifactId: string | null): Promise<boolean> => {
            const loadPersistedBeforeImage = async (): Promise<boolean> => {
                if (
                    !canQueryDbForCleanup ||
                    !provider ||
                    !versionIdForCascade ||
                    !IsValidUUID(versionIdForCascade)
                ) {
                    return true;
                }
                if (!cleanupSystemActor) {
                    if (provider.ProviderType === 'Database' || IsVideoProductionArtifact(deletedArtifactType, mimeForCleanup)) {
                        return this.recordPermissionFailure(
                            'delete',
                            'Unable to resolve system user to load persisted artifact version before-image prior to delete.',
                        );
                    }
                    return true;
                }
                const persistedParams: RunViewParams = {
                    EntityName: ARTIFACT_VERSION_ENTITY_NAME,
                    ExtraFilter: 'ID=@id',
                    Parameters: { id: versionIdForCascade },
                    Fields: ['ID', 'ArtifactID', 'Content', 'Configuration', 'MimeType', 'FileID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                };
                getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(persistedParams);
                ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(persistedParams);
                const persistedRes = await RunView.FromMetadataProvider(provider).RunView<{
                    ArtifactID?: string | null;
                    Content?: string | null;
                    Configuration?: string | null;
                    MimeType?: string | null;
                    FileID?: string | null;
                }>(persistedParams, cleanupSystemActor);
                if (!persistedRes.Success || !persistedRes.Results?.[0]) {
                    if (provider.ProviderType === 'Database' || IsVideoProductionArtifact(deletedArtifactType, mimeForCleanup)) {
                        return this.recordPermissionFailure(
                            'delete',
                            persistedRes.ErrorMessage ??
                                'Unable to load persisted artifact version before-image prior to delete.',
                        );
                    }
                    return true;
                }
                const row = persistedRes.Results[0];
                const persistedArtifactId =
                    typeof row.ArtifactID === 'string' ? row.ArtifactID.trim() : '';
                if (provider.ProviderType === 'Database') {
                    if (!persistedArtifactId || !IsValidUUID(persistedArtifactId)) {
                        return this.recordPermissionFailure(
                            'delete',
                            'Persisted artifact version is missing a valid ArtifactID prior to delete.',
                        );
                    }
                    if (authorizedArtifactId && !UUIDsEqual(persistedArtifactId, authorizedArtifactId)) {
                        return this.recordPermissionFailure(
                            'delete',
                            'Persisted artifact version ArtifactID does not match the authorized artifact prior to delete.',
                        );
                    }
                }
                if (persistedArtifactId && IsValidUUID(persistedArtifactId)) {
                    artifactIdForCleanup = persistedArtifactId;
                }
                deletedContentForCleanup = row.Content ?? null;
                deletedConfigForCleanup = row.Configuration ?? null;
                deletedFileIdForCleanup = row.FileID ?? null;
                if (row.MimeType) {
                    mimeForCleanup = row.MimeType;
                }
                return true;
            };

            // Validate persisted before-image and parent artifact type BEFORE running any dependent
            // cascade deletions so a failed check never deletes guest links or version attributes (H2, M1).
            if (!(await loadPersistedBeforeImage())) {
                return false;
            }
            if (
                canQueryDbForCleanup &&
                provider &&
                cleanupSystemActor &&
                IsValidUUID(artifactIdForCleanup) &&
                (provider.ProviderType === 'Database' || !IsVideoProductionArtifact(deletedArtifactType, mimeForCleanup))
            ) {
                const artParams: RunViewParams = {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: 'ID=@id',
                    Parameters: { id: artifactIdForCleanup },
                    Fields: ['Type'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                };
                getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(artParams);
                ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(artParams);
                const artRes = await RunView.FromMetadataProvider(provider).RunView<Pick<MJArtifactEntity, 'Type'>>(
                    artParams,
                    cleanupSystemActor,
                );
                if (!artRes.Success || !artRes.Results?.[0]) {
                    if (provider.ProviderType === 'Database') {
                        return this.recordPermissionFailure(
                            'delete',
                            artRes.ErrorMessage ?? 'Unable to verify parent artifact type prior to delete.',
                        );
                    }
                } else {
                    deletedArtifactType = artRes.Results[0].Type ?? null;
                }
            }

            const needsVideoDeleteCleanup = Boolean(
                provider &&
                    IsValidUUID(artifactIdForCleanup) &&
                    IsVideoProductionArtifact(deletedArtifactType, mimeForCleanup),
            );
            const deleteDb = this.ProviderToUse instanceof DatabaseProviderBase ? this.ProviderToUse : undefined;
            const executeDeletePersistence = async (reacquireBeforeImageUnderLock: boolean): Promise<boolean> => {
                // R12-M8: If the artifact lock was acquired only after discovering artifactIdForCleanup
                // from DB, reload the persisted before-image under the mutex before deleting.
                if (reacquireBeforeImageUnderLock && !(await loadPersistedBeforeImage())) {
                    return false;
                }
                // Enclose dependent cascade deletes, version delete, and Video Production file-link cleanup
                // in one atomic transaction so failure at any step rolls back every mutation (H2).
                const ownDeleteTx =
                    !deleteGroup && deleteDb && (needsVideoDeleteCleanup || Boolean(versionIdForCascade && IsValidUUID(versionIdForCascade)))
                        ? await deleteDb.BeginEntityTransaction()
                        : null;
                const preDeleteSnapshot =
                    (ownDeleteTx || deleteGroup) && this.hasInitializedFields() ? this.CaptureSaveRollbackSnapshot() : null;
                const beforeOwnDeleteItems = deleteGroup ? new Set(deleteGroup.GetPendingItemsForEntity(this)) : null;
                const beforeDeleteVersionState =
                    deleteGroup && IsValidUUID(artifactIdForCleanup)
                        ? SnapshotGroupVersionTxState(deleteGroup, artifactIdForCleanup, versionIdForCascade)
                        : null;
                const deleteOwnedItems: TransactionItem[] = [];
                const cascadeOwnedItems: TransactionItem[] = [];
                const rollbackFailedGroupDelete = (): void => {
                    if (deleteGroup) {
                        // R10-H3 / R11-H5 / R11-M1: Cancel ONLY items owned by this failed Delete() +
                        // its cascades/cleanup and restore ONLY this version's pending state.
                        if (deleteOwnedItems.length > 0) {
                            deleteGroup.CancelPendingItems(deleteOwnedItems, false);
                        }
                        if (IsValidUUID(artifactIdForCleanup) && beforeDeleteVersionState) {
                            RollbackGroupVersionTxOperation(
                                deleteGroup,
                                artifactIdForCleanup,
                                beforeDeleteVersionState,
                                deleteOwnedItems,
                            );
                        }
                        this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                    }
                };
                try {
                    if (versionIdForCascade && IsValidUUID(versionIdForCascade)) {
                        const cascadeRes = await CascadeDeleteArtifactGuestShareLinks(
                            provider,
                            'ArtifactVersionID=@artifactVersionId',
                            actor,
                            { artifactVersionId: versionIdForCascade },
                            deleteGroup ?? null,
                            cascadeOwnedItems
                        );
                        deleteOwnedItems.push(...cascadeOwnedItems);
                        if (!cascadeRes.Success) {
                            if (ownDeleteTx) {
                                await ownDeleteTx.Rollback();
                                this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                            } else {
                                rollbackFailedGroupDelete();
                            }
                            return this.recordPermissionFailure(
                                'delete',
                                cascadeRes.ErrorMessage ?? 'Failed to clean up guest share links before deleting artifact version.'
                            );
                        }
                        const attrCascadeStart = cascadeOwnedItems.length;
                        const attrCascadeRes = await CascadeDeleteArtifactVersionAttributes(
                            provider,
                            versionIdForCascade,
                            actor,
                            deleteGroup ?? null,
                            cascadeOwnedItems
                        );
                        if (cascadeOwnedItems.length > attrCascadeStart) {
                            deleteOwnedItems.push(...cascadeOwnedItems.slice(attrCascadeStart));
                        }
                        if (!attrCascadeRes.Success) {
                            if (ownDeleteTx) {
                                await ownDeleteTx.Rollback();
                                this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                            } else {
                                rollbackFailedGroupDelete();
                            }
                            return this.recordPermissionFailure(
                                'delete',
                                attrCascadeRes.ErrorMessage ?? 'Failed to clean up artifact version attributes before deleting artifact version.'
                            );
                        }
                    }

                    const deleted = await super.Delete(options);
                    let queuedVersionDeleteItem: TransactionItem | undefined;
                    if (deleted && deleteGroup && beforeOwnDeleteItems) {
                        for (const item of deleteGroup.GetPendingItemsForEntity(this)) {
                            if (!beforeOwnDeleteItems.has(item)) {
                                deleteOwnedItems.push(item);
                                queuedVersionDeleteItem = item;
                            }
                        }
                    }
                    const cleanupCreatedLinkItems: TransactionItem[] = [];
                    const cleanupDeletedLinkItems: TransactionItem[] = [];
                    if (deleted && needsVideoDeleteCleanup && provider) {
                        const cleanupResult = await ReconcileVideoProductionArtifactFileLinks({
                            ArtifactID: artifactIdForCleanup,
                            CurrentContent: null,
                            PreviousContent: deletedContentForCleanup,
                            PreviousConfiguration: deletedConfigForCleanup,
                            DeletedVersionFileID: deletedFileIdForCleanup,
                            Provider: provider,
                            Actor: actor,
                            IsSystemActor: isServerSystemUser(actor),
                            DeletedVersionID: versionIdForCascade,
                            TransactionGroup: deleteGroup ?? null,
                            QueuedItemsOut: deleteOwnedItems,
                            InternalVersionQueryGuard: (q) => getGlobalWeakSet(GLOBAL_KEY_INTERNAL_VERSION_PARAMS).add(q),
                        });
                        if (cleanupResult.CreatedTxItems?.length) {
                            cleanupCreatedLinkItems.push(...cleanupResult.CreatedTxItems);
                        }
                        if (cleanupResult.DeletedTxItems?.length) {
                            cleanupDeletedLinkItems.push(...cleanupResult.DeletedTxItems);
                        }
                        if (!cleanupResult.Success) {
                            if (ownDeleteTx) {
                                await ownDeleteTx.Rollback();
                                this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                            } else {
                                rollbackFailedGroupDelete();
                            }
                            return this.recordPermissionFailure(
                                'delete',
                                cleanupResult.ErrorMessage ?? 'Failed cleaning up Video Production file links after version delete.',
                            );
                        }
                    }
                    if (
                        deleted &&
                        queuedVersionDeleteItem &&
                        deleteGroup &&
                        (needsVideoDeleteCleanup || cascadeOwnedItems.length > 0)
                    ) {
                        // R11-H4: Externally cancelling a queued version Delete() cancels its dependent
                        // guest-link/attribute cascades and Video Production unlink operations too.
                        AttachVersionDependentCancellationInGroup(
                            deleteGroup,
                            artifactIdForCleanup,
                            versionIdForCascade,
                            queuedVersionDeleteItem,
                            cleanupCreatedLinkItems,
                            cleanupDeletedLinkItems,
                            cascadeOwnedItems,
                            coalescedVersionTxItems,
                        );
                    }
                    if (ownDeleteTx) {
                        if (deleted) {
                            await ownDeleteTx.Commit();
                        } else {
                            await ownDeleteTx.Rollback();
                            this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                        }
                    } else if (!deleted) {
                        rollbackFailedGroupDelete();
                    }
                    return deleted;
                } catch (txErr) {
                    if (ownDeleteTx) {
                        await ownDeleteTx.Rollback();
                        this.RestoreSaveRollbackSnapshot(preDeleteSnapshot);
                    } else {
                        rollbackFailedGroupDelete();
                    }
                    throw txErr;
                }
            };

            const needsLateLock =
                !deleteGroup &&
                needsVideoDeleteCleanup &&
                IsValidUUID(artifactIdForCleanup) &&
                (!lockedArtifactId || !UUIDsEqual(lockedArtifactId, artifactIdForCleanup));
            return needsLateLock
                ? await WithVideoProductionArtifactLock(artifactIdForCleanup, () => executeDeletePersistence(true))
                : await executeDeletePersistence(false);
        };

        // R12-M8: For standalone deletes where the artifact ID is already known, acquire the
        // per-artifact mutex BEFORE loading the persisted before-image so concurrent version
        // updates serialize cleanly before Delete() reads its cleanup candidates.
        return !deleteGroup && IsValidUUID(artifactIdForCleanup)
            ? await WithVideoProductionArtifactLock(artifactIdForCleanup, () =>
                  executeDeleteUnderLockIfStandalone(artifactIdForCleanup),
              )
            : await executeDeleteUnderLockIfStandalone(null);
    }

    private hasInitializedFields(): boolean {
        return Boolean(this.EntityInfo && Array.isArray(this.Fields) && this.Fields.length > 0);
    }

    private safeReadId(): string | null {
        if (this.hasInitializedFields()) {
            return this.ID ? this.ID.trim() : null;
        }
        const own = Object.getOwnPropertyDescriptor(this, 'ID')?.value;
        return typeof own === 'string' && own.trim().length > 0 ? own.trim() : null;
    }

    private safeReadStringProp(
        propName: 'Content' | 'Configuration' | 'FileID' | 'ContentMode' | 'UserID' | 'Description' | 'Comments',
    ): string | null {
        const val = this.hasInitializedFields()
            ? this[propName]
            : Object.getOwnPropertyDescriptor(this, propName)?.value;
        return typeof val === 'string' ? val : null;
    }

    private safeWriteStubProp(propName: 'ContentHash' | 'ContentSizeBytes', value: string | number): void {
        const desc = Object.getOwnPropertyDescriptor(this, propName);
        if (desc) {
            if (desc.writable) {
                Reflect.set(this, propName, value);
            }
            return;
        }
        Object.defineProperty(this, propName, { value, writable: true, configurable: true });
    }

    private safeGetField(fieldName: string) {
        if (Array.isArray(this.Fields)) {
            const found = this.Fields.find((f) => f.Name === fieldName);
            if (found) {
                return found;
            }
        }
        if (typeof this.GetFieldByName === 'function') {
            try {
                return this.GetFieldByName(fieldName);
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    /**
     * Calculates SHA-256 hash of content
     * @param content - The content to hash
     * @returns SHA-256 hash as hex string
     */
    protected CalculateContentHash(content: string): string {
        return createHash('sha256').update(content, 'utf8').digest('hex');
    }

    /**
     * Extracts attributes from Content using ArtifactType ExtractRules and saves them
     * @protected
     */
    protected async ExtractAndSaveAttributes(): Promise<void> {
        if (!this.Content) {
            return; // Nothing to extract
        }

        const md = resolveMetadataProvider(this.ProviderToUse, this.ContextCurrentUser);
        if (!md) {
            return;
        }
        const artifact = await md.GetEntityObject<MJArtifactEntity>(
            'MJ: Artifacts',
            this.ContextCurrentUser
        );
        const loadedArtifact = await artifact.Load(this.ArtifactID);

        if (!loadedArtifact) {
            throw new Error(`Failed to load Artifact with ID: ${this.ArtifactID}`);
        }

        // Load the ArtifactType hierarchy (child to parent)
        const artifactTypeChain = await this.LoadArtifactTypeHierarchy(artifact.TypeID);

        if (artifactTypeChain.length === 0) {
            return; // No extract rules to apply
        }

        // Resolve extract rules with inheritance
        const extractRules = ArtifactExtractor.ResolveExtractRules(artifactTypeChain);

        if (extractRules.length === 0) {
            return; // No rules defined
        }

        // Extract attributes
        const extractionResult = await ArtifactExtractor.ExtractAttributes({
            content: this.Content,
            extractRules: extractRules,
            throwOnError: false, // Don't throw - continue with partial results
            timeout: 5000,
            verbose: false
        });

        // Set Name and Description from standard properties
        const nameValue = ArtifactExtractor.GetStandardProperty(extractionResult.attributes, 'name');
        if (nameValue !== null && typeof nameValue === 'string') {
            this.Name = nameValue;
        }

        const descriptionValue = ArtifactExtractor.GetStandardProperty(
            extractionResult.attributes,
            'description'
        );
        if (descriptionValue !== null && typeof descriptionValue === 'string') {
            this.Description = descriptionValue;
        }

        this._pendingAttributes = extractionResult.attributes;
    }

    /**
     * Saves extracted attributes as ArtifactVersionAttribute records
     * Updates existing attributes, creates new ones, and deletes removed ones
     * @param attributes - Extracted attributes to save
     * @returns Array of saved attribute entities
     * @protected
     */
    protected async SaveAttributeRecords(
        attributes: ExtractedAttributeItem[]
    ): Promise<MJArtifactVersionAttributeEntity[]> {
        if (!this.ID) {
            throw new Error('Cannot save attributes: ArtifactVersion ID is not set');
        }

        if (!attributes || attributes.length === 0) {
            return [];
        }

        const md = resolveMetadataProvider(this.ProviderToUse, this.ContextCurrentUser);
        if (!md) {
            return [];
        }
        const operations: Promise<boolean>[] = [];
        const savedAttributes: MJArtifactVersionAttributeEntity[] = [];

        // Load existing attributes for this version
        const rv = new RunView(this.RunViewProviderToUse);
        const existingAttrsResult = await rv.RunView<MJArtifactVersionAttributeEntity>(
            {
                EntityName: 'MJ: Artifact Version Attributes',
                ExtraFilter: 'ArtifactVersionID=@artifactVersionId',
                Parameters: { artifactVersionId: this.ID },
                ResultType: 'entity_object'
            },
            this.ContextCurrentUser
        );

        const existingAttrs = existingAttrsResult?.Success ? existingAttrsResult.Results || [] : [];
        const existingAttrMap = new Map(existingAttrs.map((attr) => [attr.Name, attr]));

        // Serialize attributes for storage
        const serialized = ArtifactExtractor.SerializeForStorage(attributes);

        // Track which attributes we've processed
        const processedNames = new Set<string>();

        // Update existing or create new attributes
        for (const attrData of serialized) {
            processedNames.add(attrData.name);
            const existingAttr = existingAttrMap.get(attrData.name);

            // Null value means delete the attribute if it exists
            if (attrData.value === null || attrData.value === undefined) {
                if (existingAttr) {
                    operations.push(existingAttr.Delete());
                }
                continue;
            }

            const stdProp: MJArtifactVersionAttributeEntity['StandardProperty'] =
                attrData.standardProperty === 'name' ||
                attrData.standardProperty === 'description' ||
                attrData.standardProperty === 'displayMarkdown' ||
                attrData.standardProperty === 'displayHtml'
                    ? attrData.standardProperty
                    : null;

            // Update existing attribute
            if (existingAttr) {
                existingAttr.Type = attrData.type;
                existingAttr.Value = attrData.value;
                existingAttr.StandardProperty = stdProp;
                operations.push(existingAttr.Save());
                savedAttributes.push(existingAttr);
            } else {
                // Create new attribute
                const newAttr = await md.GetEntityObject<MJArtifactVersionAttributeEntity>(
                    'MJ: Artifact Version Attributes',
                    this.ContextCurrentUser
                );
                newAttr.NewRecord();
                newAttr.ArtifactVersionID = this.ID;
                newAttr.Name = attrData.name;
                newAttr.Type = attrData.type;
                newAttr.Value = attrData.value;
                newAttr.StandardProperty = stdProp;
                operations.push(newAttr.Save());
                savedAttributes.push(newAttr);
            }
        }

        // Delete attributes that are no longer in the serialized data
        for (const [name, attr] of existingAttrMap) {
            if (!processedNames.has(name)) {
                operations.push(attr.Delete());
            }
        }

        // Execute all operations in parallel
        await Promise.all(operations);

        return savedAttributes;
    }

    /**
     * Loads the ArtifactType hierarchy from child to root parent
     * @param typeId - Starting ArtifactType ID
     * @returns Array of ArtifactType entities from child to parent
     * @protected
     */
    protected async LoadArtifactTypeHierarchy(typeId: string): Promise<MJArtifactTypeEntity[]> {
        const hierarchy: MJArtifactTypeEntity[] = [];
        const md = resolveMetadataProvider(this.ProviderToUse, this.ContextCurrentUser);
        if (!md) {
            return hierarchy;
        }
        let currentTypeId: string | null = typeId;

        // Walk up the hierarchy (max 10 levels to prevent infinite loops)
        let maxDepth = 10;
        while (currentTypeId && maxDepth > 0) {
            const artifactType = await md.GetEntityObject<MJArtifactTypeEntity>(
                'MJ: Artifact Types',
                this.ContextCurrentUser
            );

            const loaded = await artifactType.Load(currentTypeId);
            if (!loaded) {
                break; // Type not found, stop traversal
            }

            hierarchy.push(artifactType);
            currentTypeId = artifactType.ParentID; // Move to parent
            maxDepth--;
        }

        return hierarchy;
    }

    private recordPermissionFailure(
        type: 'create' | 'update' | 'delete',
        message: string
    ): boolean {
        const res = new BaseEntityResult();
        res.Success = false;
        res.Type = type;
        res.StartedAt = new Date();
        res.EndedAt = new Date();
        res.Message = message;
        this.ResultHistory.push(res);
        return false;
    }
}
