/**
 * @fileoverview Fail-closed authorization, builder ∩ audience intersection, revocation epoch
 * enforcement, and `BaseArtifactPermissionDelegate` for managed Record Digest MJ Docs.
 * @module @memberjunction/record-digests-engine
 */

import {
    CompositeKey,
    type EntityInfo,
    GetIndexRestrictedFieldNames,
    IMetadataProvider,
    LogError,
    OmitDeniedFieldKeys,
    ProjectEntityValuesForUser,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BaseArtifactPermissionDelegate,
    type ArtifactDelegateContext,
    type DelegatePermissionDecision,
    type MJRecordDigestDocumentEntity,
    type MJRecordDigestEntity,
    type MJRecordDigestEpochEntity,
    type MJRecordDigestTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    ResolveRecordDigestBuildDelegate,
    type RecordDigestBuildAuthContext,
    type RecordDigestEpochScopeKind,
    type RecordDigestEpochVector,
    type RecordDigestRevocationDependency,
} from '@memberjunction/record-digests-base';

const DIGEST_DOCUMENTS_ENTITY = 'MJ: Record Digest Documents';
const DIGEST_EPOCHS_ENTITY = 'MJ: Record Digest Epoches';
const DIGEST_TYPES_ENTITY = 'MJ: Record Digest Types';
const DIGESTS_ENTITY = 'MJ: Record Digests';

/** Access verification outcome returned by fail-closed security checks. */
export interface DigestAccessCheckResult {
    Authorized: boolean;
    DenialReason?: string;
}

/** Builds the canonical key `ScopeKind:ScopeKey` used in `EpochVectorJSON`. */
export function BuildEpochKey(scopeKind: RecordDigestEpochScopeKind, scopeKey: string): string {
    return `${scopeKind}:${scopeKey.trim().toLowerCase()}`;
}

/**
 * Central security authority for Record Digests: enforces builder ∩ audience permissions,
 * root record read access, and fail-closed revocation epochs across reads, diffs, citations,
 * and delegated `MJ: Artifacts` access.
 */
export class RecordDigestSecurityService {
    /**
     * Constructs a synthetic single-role principal representing the digest's `ReaderRoleID` audience
     * so evidence collection enforces the true `BuildUser ∩ ReaderRole` entity & field-level intersection.
     * Fails closed (returns `null`) if `ReaderRoleID` cannot be resolved in provider metadata.
     */
    public static BuildAudiencePrincipal(
        readerRoleId: string,
        provider: IMetadataProvider,
    ): UserInfo | null {
        const trimmed = (readerRoleId ?? '').trim();
        if (!trimmed) {
            return null;
        }
        const role = (provider.Roles ?? []).find((r) => UUIDsEqual(r.ID, trimmed));
        if (!role) {
            return null;
        }
        return new UserInfo(provider, {
            ID: `00000000-0000-0000-0000-000000000000`,
            Name: `Audience:${role.Name}`,
            Email: `audience-${role.ID}@system.local`,
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: `00000000-0000-0000-0000-000000000000`, RoleID: role.ID, Role: role.Name }],
        });
    }

    /**
     * Enforces the true `BuildUser ∩ ReaderRole` entity and field-level security intersection on
     * an evidence row before it enters digest synthesis or persisted citations.
     * Returns `null` (excluding the row) if either principal lacks `CanRead` on `entityInfo`.
     */
    public static ProjectRowForBuildAndAudience(
        provider: IMetadataProvider,
        entityInfo: EntityInfo,
        row: Record<string, unknown>,
        buildUser: UserInfo,
        audienceUser: UserInfo | null,
    ): Record<string, unknown> | null {
        if (!audienceUser) {
            return null;
        }
        if (!entityInfo.GetUserPermisions(buildUser).CanRead || !entityInfo.GetUserPermisions(audienceUser).CanRead) {
            return null;
        }
        const buildProjected = ProjectEntityValuesForUser(provider, entityInfo, row, buildUser) ?? {};
        const audienceProjected = ProjectEntityValuesForUser(provider, entityInfo, buildProjected, audienceUser) ?? {};
        // Conservative multi-role Deny-wins & IS-A inheritance protection (C1): combine MJ's
        // canonical GetIndexRestrictedFieldNames (which walks IS-A parent entities) with explicit
        // Encrypt and case-insensitive ReadAccess='Deny' scans so a reader holding ReaderRoleID
        // plus any Deny role cannot see denied or encrypted columns.
        const restricted = GetIndexRestrictedFieldNames(entityInfo);
        const restrictedLower = new Set<string>();
        for (const name of restricted) {
            restrictedLower.add(name.trim().toLowerCase());
        }
        let cursor: EntityInfo | null | undefined = entityInfo;
        const visitedEntities = new Set<string>();
        while (cursor) {
            const key = (cursor.ID ?? cursor.Name ?? '').trim().toLowerCase();
            if (key && visitedEntities.has(key)) break;
            if (key) visitedEntities.add(key);
            for (const field of cursor.Fields ?? []) {
                if (field.Encrypt) {
                    restrictedLower.add(field.Name.trim().toLowerCase());
                    if (field.CodeName) restrictedLower.add(field.CodeName.trim().toLowerCase());
                    continue;
                }
                const rules = field.FieldPermissions ?? [];
                if (rules.some((r) => (r.ReadAccess ?? '').trim().toLowerCase() === 'deny')) {
                    restrictedLower.add(field.Name.trim().toLowerCase());
                    if (field.CodeName) restrictedLower.add(field.CodeName.trim().toLowerCase());
                }
            }
            cursor = cursor.ParentEntityInfo;
        }
        const afterIndexOmit = OmitDeniedFieldKeys(audienceProjected, restricted);
        if (restrictedLower.size === 0) {
            return afterIndexOmit;
        }
        const safeOut: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(afterIndexOmit)) {
            if (!restrictedLower.has(k.trim().toLowerCase())) {
                safeOut[k] = v;
            }
        }
        return safeOut;
    }

    /**
     * Returns true when `entityInfo` declares any active read Row-Level Security filter
     * (`EntityPermissionInfo.ReadRLSFilterID`) on its permissions metadata (C1).
     */
    public static EntityHasReadRLS(entityInfo: EntityInfo | null | undefined): boolean {
        if (!entityInfo) {
            return false;
        }
        const perms = entityInfo.Permissions ?? [];
        return perms.some((p) => typeof p.ReadRLSFilterID === 'string' && p.ReadRLSFilterID.trim().length > 0);
    }

    /** Verifies whether `user` holds the required role (or is an Owner/System principal). */
    public static UserHoldsRole(user: UserInfo, roleId: string): boolean {
        if (!user || !user.ID || user.IsActive === false) {
            return false;
        }
        if (user.IsOwner) {
            return true;
        }
        const roles = user.UserRoles ?? [];
        return roles.some((ur) => UUIDsEqual(ur.RoleID, roleId));
    }

    /**
     * Enforces the two-layer Record Digest build gate before any new digest build begins:
     * 1. **System exemption (Process only):** When `TriggerSource === 'Process'` and `caller`
     *    matches the provider's well-known System user, returns `{ Authorized: true }`, bypassing
     *    both Layer 1 (`BuilderRoleID`) and Layer 2 (`BaseRecordDigestBuildDelegate`). On
     *    `'Interactive'` requests the System user is NOT exempt from Layer 2 (it still passes
     *    Layer 1 if `user.IsOwner` is true, like any Owner, and is still evaluated by any
     *    registered `BaseRecordDigestBuildDelegate`).
     * 2. **Layer 1 (`BuilderRoleID`, always first):** When `digestType.BuilderRoleID` is set,
     *    `caller` must hold that role (`UserHoldsRole`). A delegate returning `'Allow'` can NEVER
     *    override a missing `BuilderRoleID`.
     * 3. **Layer 2 (`BaseRecordDigestBuildDelegate`, keyed strictly by `TargetEntityName`):**
     *    When a delegate is registered, `'Deny'` or any thrown exception (including during
     *    delegate instantiation) refuses the build fail-closed; `'Allow'` and `'Defer'` pass
     *    (Layer 1 already succeeded).
     */
    public static async CanBuildRecordDigest(params: {
        DigestType: MJRecordDigestTypeEntity;
        TargetEntityName: string;
        TargetRecordID: string;
        ForceRefresh: boolean;
        TriggerSource: 'Interactive' | 'Process';
        Caller: UserInfo;
        Provider: IMetadataProvider;
        SystemUser?: UserInfo | null;
    }): Promise<DigestAccessCheckResult> {
        const { DigestType, TargetEntityName, TargetRecordID, ForceRefresh, TriggerSource, Caller, Provider } = params;
        if (!Caller || !Caller.ID || Caller.IsActive === false) {
            return { Authorized: false, DenialReason: 'InactiveOrMissingCaller' };
        }

        // System exemption applies ONLY to scheduled/queued Process runs (never Interactive).
        if (TriggerSource === 'Process') {
            const sysUser = params.SystemUser ?? (await WellKnownUserSource.Instance.GetSystemUser(Provider));
            if (sysUser && UUIDsEqual(Caller.ID, sysUser.ID)) {
                return { Authorized: true };
            }
        }

        // Layer 1: BuilderRoleID floor (always evaluated first when configured).
        const builderRoleId = DigestType.BuilderRoleID?.trim();
        if (builderRoleId && !RecordDigestSecurityService.UserHoldsRole(Caller, builderRoleId)) {
            return { Authorized: false, DenialReason: 'InsufficientBuilderRole' };
        }

        // Layer 2: Optional entity-scoped per-record build delegate (keyed strictly by TargetEntityName).
        const authCtx: RecordDigestBuildAuthContext = {
            DigestType,
            TargetEntityName,
            TargetRecordID,
            ForceRefresh,
            TriggerSource,
            Provider,
        };
        try {
            const delegate = ResolveRecordDigestBuildDelegate(TargetEntityName);
            if (!delegate) {
                return { Authorized: true };
            }
            const decision = await delegate.CanBuild(authCtx, Caller);
            if (decision === 'Deny') {
                return { Authorized: false, DenialReason: 'BuildDelegateDenied' };
            }
            if (decision === 'Allow' || decision === 'Defer') {
                return { Authorized: true };
            }
            return { Authorized: false, DenialReason: 'BuildDelegateInvalidDecision' };
        } catch (err) {
            LogError(
                `RecordDigestSecurityService.CanBuildRecordDigest: delegate for '${TargetEntityName}' threw; failing closed`,
                undefined,
                err,
            );
            return { Authorized: false, DenialReason: 'BuildDelegateError' };
        }
    }

    /** Verifies whether `user` can read the target root record under live Entity Permissions + RLS. */
    public static async CanReadRootRecord(
        entityId: string,
        recordId: string,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const entityInfo = provider.EntityByID(entityId);
        if (!entityInfo) {
            return false;
        }
        if (!entityInfo.GetUserPermisions(user).CanRead) {
            return false;
        }
        try {
            const key = CompositeKey.FromURLSegment(entityInfo, recordId);
            const pkFields = entityInfo.PrimaryKeys.map((pk) => pk.Name);
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityInfo.Name,
                    Fields: pkFields,
                    ExtraFilter: key.ToWhereClause(),
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                user,
            );
            return res.Success && Array.isArray(res.Results) && res.Results.length > 0;
        } catch (error) {
            LogError(`RecordDigestSecurityService.CanReadRootRecord failed closed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    /**
     * Captures the live monotonic `EpochVector` for all applicable scopes at build time.
     * Any scope without a persisted epoch row starts at baseline generation `1`.
     */
    public static async CaptureEpochVector(
        dependencies: readonly RecordDigestRevocationDependency[],
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<RecordDigestEpochVector> {
        const vector: RecordDigestEpochVector = {};
        const deduped = new Map<string, RecordDigestRevocationDependency>();
        deduped.set(BuildEpochKey('Global', 'all'), { ScopeKind: 'Global', ScopeKey: 'all' });
        for (const dep of dependencies) {
            deduped.set(BuildEpochKey(dep.ScopeKind, dep.ScopeKey), dep);
        }

        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJRecordDigestEpochEntity, 'ScopeKind' | 'ScopeKey' | 'Generation'>>(
            {
                EntityName: DIGEST_EPOCHS_ENTITY,
                Fields: ['ScopeKind', 'ScopeKey', 'Generation'],
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        const liveMap = new Map<string, number>();
        if (res.Success && res.Results) {
            for (const row of res.Results) {
                liveMap.set(BuildEpochKey(row.ScopeKind, row.ScopeKey), Number(row.Generation ?? 1));
            }
        }

        for (const [key] of deduped) {
            vector[key] = liveMap.get(key) ?? 1;
        }
        return vector;
    }

    /**
     * Verifies fail-closed that NONE of the epochs bound to a published digest have advanced.
     */
    public static async VerifyEpochVectorCurrent(
        epochVectorJson: string | null | undefined,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<DigestAccessCheckResult> {
        const captured = epochVectorJson ? SafeJSONParse<RecordDigestEpochVector>(epochVectorJson) : null;
        if (!captured || typeof captured !== 'object') {
            return { Authorized: false, DenialReason: 'EpochVectorMissing' };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJRecordDigestEpochEntity, 'ScopeKind' | 'ScopeKey' | 'Generation'>>(
            {
                EntityName: DIGEST_EPOCHS_ENTITY,
                Fields: ['ScopeKind', 'ScopeKey', 'Generation'],
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success) {
            return { Authorized: false, DenialReason: 'EpochVerificationUnavailable' };
        }

        const liveMap = new Map<string, number>();
        for (const row of res.Results ?? []) {
            liveMap.set(BuildEpochKey(row.ScopeKind, row.ScopeKey), Number(row.Generation ?? 1));
        }

        for (const [key, capturedGen] of Object.entries(captured)) {
            const liveGen = liveMap.get(key) ?? 1;
            if (liveGen > capturedGen) {
                return { Authorized: false, DenialReason: `EpochRevoked:${key}` };
            }
        }
        return { Authorized: true };
    }

    /**
     * Full fail-closed authorization check for reading a published `MJ: Record Digests` row:
     * 1. Digest status is not `Revoked` and parent document is `Active`.
     * 2. DigestType is `Active` and caller belongs to `ReaderRoleID` (or Owner).
     * 3. Caller currently passes live Entity Permission + RLS read on the target root record.
     * 4. Every bound revocation epoch in `EpochVectorJSON` is still current.
     */
    public static async AssertDigestReadAccess(
        digest: MJRecordDigestEntity,
        digestType: MJRecordDigestTypeEntity,
        document: MJRecordDigestDocumentEntity,
        caller: UserInfo,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<DigestAccessCheckResult> {
        if (!caller || !caller.ID || caller.IsActive === false) {
            return { Authorized: false, DenialReason: 'Unauthenticated' };
        }
        if (digest.Status === 'Revoked' || document.Status === 'Revoked') {
            return { Authorized: false, DenialReason: 'DigestRevoked' };
        }
        if (digestType.Status !== 'Active') {
            return { Authorized: false, DenialReason: 'DigestTypeInactive' };
        }
        if (!this.UserHoldsRole(caller, digestType.ReaderRoleID)) {
            return { Authorized: false, DenialReason: 'AudienceRoleDenied' };
        }
        const canReadRoot = await this.CanReadRootRecord(digest.EntityID, digest.RecordID, caller, provider);
        if (!canReadRoot) {
            return { Authorized: false, DenialReason: 'RootRecordAccessDenied' };
        }
        return this.VerifyEpochVectorCurrent(digest.EpochVectorJSON, provider, systemUser);
    }

    /** Atomically advances (or creates at Generation 2) a revocation epoch generation. */
    public static async AdvanceEpoch(
        scopeKind: RecordDigestEpochScopeKind,
        scopeKey: string,
        reason: string,
        actingUser: UserInfo,
        provider: IMetadataProvider,
        systemUser: UserInfo,
    ): Promise<MJRecordDigestEpochEntity> {
        const normalizedKey = scopeKey.trim().toLowerCase();
        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<MJRecordDigestEpochEntity>(
            {
                EntityName: DIGEST_EPOCHS_ENTITY,
                ExtraFilter: `ScopeKind = '${EscapeSQLString(scopeKind)}' AND LOWER(ScopeKey) = '${EscapeSQLString(normalizedKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser,
        );

        let epoch: MJRecordDigestEpochEntity;
        if (existingRes.Success && existingRes.Results && existingRes.Results.length > 0) {
            epoch = existingRes.Results[0];
            epoch.Generation = Number(epoch.Generation ?? 1) + 1;
        } else {
            epoch = await provider.GetEntityObject<MJRecordDigestEpochEntity>(DIGEST_EPOCHS_ENTITY, systemUser);
            epoch.NewRecord();
            epoch.ScopeKind = scopeKind;
            epoch.ScopeKey = normalizedKey;
            epoch.Generation = 2; // Baseline unrecorded generation is 1; first revocation advances to 2
        }
        epoch.LastReason = reason;
        epoch.AdvancedByUserID = actingUser.ID;
        epoch.AdvancedAt = new Date();
        if (!(await epoch.Save())) {
            throw new Error(`Failed advancing Record Digest epoch ${scopeKind}:${normalizedKey}: ${epoch.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return epoch;
    }
}

/**
 * Delegated artifact permission authority for `MJ: Record Digest Documents`.
 * Every managed Record Digest `MJ: Artifacts` row sets `Visibility = 'System Only'` and
 * `DelegateEntityID = 'MJ: Record Digest Documents'`. Reads are strictly gated by
 * {@link RecordDigestSecurityService.AssertDigestReadAccess}; direct edit/delete/share
 * and generic collection fallbacks are hard-denied (`false`).
 */
@RegisterClass(BaseArtifactPermissionDelegate, DIGEST_DOCUMENTS_ENTITY)
export class RecordDigestArtifactPermissionDelegate extends BaseArtifactPermissionDelegate {
    public async CanRead(context: ArtifactDelegateContext, user: UserInfo): Promise<DelegatePermissionDecision> {
        if (!IsValidUUID(context.DelegateRecordID) || !user || !user.ID) {
            return false;
        }
        try {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(context.Provider);
            if (!systemUser) {
                return false;
            }
            const doc = await context.Provider.GetEntityObject<MJRecordDigestDocumentEntity>(
                DIGEST_DOCUMENTS_ENTITY,
                systemUser,
            );
            if (!(await doc.Load(context.DelegateRecordID)) || !doc.LatestDigestID) {
                return false;
            }
            const digest = await context.Provider.GetEntityObject<MJRecordDigestEntity>(DIGESTS_ENTITY, systemUser);
            if (!(await digest.Load(doc.LatestDigestID))) {
                return false;
            }
            const digestType = await context.Provider.GetEntityObject<MJRecordDigestTypeEntity>(
                DIGEST_TYPES_ENTITY,
                systemUser,
            );
            if (!(await digestType.Load(doc.RecordDigestTypeID))) {
                return false;
            }
            const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                digest,
                digestType,
                doc,
                user,
                context.Provider,
                systemUser,
            );
            return verdict.Authorized;
        } catch (error) {
            LogError(`RecordDigestArtifactPermissionDelegate.CanRead failed closed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }

    public async CanEdit(_context: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return false;
    }

    public override async CanDelete(_context: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return false;
    }

    public override async CanShare(_context: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return false;
    }

    /**
     * Enforces per-version digest authorization (C2) so an individually revoked historical version
     * cannot be read or enumerated via MJ Docs even when a newer version is authorized.
     */
    public override async CanReadVersion(
        context: ArtifactDelegateContext,
        versionId: string,
        user: UserInfo,
    ): Promise<DelegatePermissionDecision> {
        if (!IsValidUUID(context.DelegateRecordID) || !IsValidUUID(versionId) || !user || !user.ID) {
            return false;
        }
        try {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(context.Provider);
            if (!systemUser) {
                return false;
            }
            const doc = await context.Provider.GetEntityObject<MJRecordDigestDocumentEntity>(
                DIGEST_DOCUMENTS_ENTITY,
                systemUser,
            );
            if (!(await doc.Load(context.DelegateRecordID))) {
                return false;
            }
            const rv = RunView.FromMetadataProvider(context.Provider);
            // C2: Resolve strictly the canonical published digest row for (DocumentID, ArtifactVersionID),
            // excluding non-publishing attempts (Unchanged / Skipped / VersionNumber < 1) that carry a
            // pointer to the prior ArtifactVersionID, and failing closed on ambiguous identity (>1 match).
            const digestRes = await rv.RunView<MJRecordDigestEntity>(
                {
                    EntityName: DIGESTS_ENTITY,
                    ExtraFilter: `DocumentID = '${EscapeSQLString(doc.ID)}' AND ArtifactVersionID = '${EscapeSQLString(versionId)}' AND VersionNumber >= 1 AND Status <> 'Unchanged'`,
                    MaxRows: 2,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                systemUser,
            );
            if (!digestRes.Success || !digestRes.Results || digestRes.Results.length !== 1) {
                return false;
            }
            const digest = digestRes.Results[0];
            if (digest.VersionNumber < 1 || digest.Status === 'Unchanged') {
                return false;
            }
            const digestType = await context.Provider.GetEntityObject<MJRecordDigestTypeEntity>(
                DIGEST_TYPES_ENTITY,
                systemUser,
            );
            if (!(await digestType.Load(digest.RecordDigestTypeID))) {
                return false;
            }
            const verdict = await RecordDigestSecurityService.AssertDigestReadAccess(
                digest,
                digestType,
                doc,
                user,
                context.Provider,
                systemUser,
            );
            return verdict.Authorized;
        } catch (error) {
            LogError(
                `RecordDigestArtifactPermissionDelegate.CanReadVersion failed closed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            return false;
        }
    }
}
