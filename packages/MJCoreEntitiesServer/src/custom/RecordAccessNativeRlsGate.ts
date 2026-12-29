import {
    EntityInfo,
    IMetadataProvider,
    UserInfo,
    type RLSEnforcementRolloutConfig,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    BaseArtifactPermissionDelegate,
} from '@memberjunction/core-entities';
import {
    EvaluateRLSEntityRollout,
    IsRLSHelperViewSourceEntity,
    SENSITIVE_RLS_ENTITY_NAMES,
    type RLSEnforcementHealthReport,
} from '@memberjunction/generic-database-provider';
import {
    IsValidUUID,
    MJGlobal,
    UUIDsEqual,
    UUIDSet,
} from '@memberjunction/global';
import { RecordAccessEngine } from './RecordAccessEngine';

/** Minimal database provider contract required to positively prove Native DB RLS enforcement health. */
export interface RLSNativeBypassCapableProvider extends IMetadataProvider {
    readonly EnableRLSSessionStamping: boolean;
    readonly RLSEnforcementRolloutConfig: RLSEnforcementRolloutConfig;
    readonly LastRLSEnforcementHealthReport: RLSEnforcementHealthReport | null;
    GetRLSEntitiesNeedingReconciliation(): string[];
}

export interface NativeRlsReadBypassGateOptions {
    readonly Provider: IMetadataProvider | null | undefined;
    readonly EntityInfo: EntityInfo | null | undefined;
    readonly User: UserInfo | null | undefined;
    /** Built-in `MJ: Row Level Security Filters.ID` UUIDs enforced natively for this entity. */
    readonly AllowedReadFilterIDs: readonly string[];
    /** When `true` (default), also requires `EntityInfo.RecordAccessModel === 'RecordGrant'`. */
    readonly RequireRecordGrantModel?: boolean;
    /** Optional prerequisite entities (e.g. parent `'MJ: Artifacts'` / `'MJ: Collections'`) that must carry `RecordAccessModel === 'RecordGrant'`. */
    readonly RequiredRecordGrantEntityNames?: readonly string[];
    /** When `true`, refuses bypass if any registered non-Artifact permission delegate targets an entity whose `RecordAccessModel !== 'RecordGrant'`. */
    readonly CheckArtifactDelegates?: boolean;
    /** Optional explicit allow-list of entity names or IDs allowed as non-Artifact delegates when `CheckArtifactDelegates` is enabled. */
    readonly AllowedArtifactDelegateKeys?: readonly string[];
}

function asNativeBypassCapableProvider(
    provider: IMetadataProvider | null | undefined
): RLSNativeBypassCapableProvider | null {
    if (!provider || provider.ProviderType !== 'Database') {
        return null;
    }
    const candidate = provider as Partial<RLSNativeBypassCapableProvider>;
    if (
        typeof candidate.EnableRLSSessionStamping !== 'boolean' ||
        candidate.RLSEnforcementRolloutConfig === undefined ||
        typeof candidate.GetRLSEntitiesNeedingReconciliation !== 'function' ||
        !('LastRLSEnforcementHealthReport' in candidate)
    ) {
        return null;
    }
    return candidate as RLSNativeBypassCapableProvider;
}

function resolveEntityCaseInsensitive(provider: IMetadataProvider, rawKey: string): EntityInfo | null {
    const trimmed = rawKey.trim();
    if (!trimmed) {
        return null;
    }
    if (IsValidUUID(trimmed)) {
        const byId =
            (typeof provider.EntityByID === 'function' ? provider.EntityByID(trimmed) : undefined) ??
            provider.Entities?.find((e) => UUIDsEqual(e.ID, trimmed));
        return byId ?? null;
    }
    const lower = trimmed.toLowerCase();
    const byName =
        (typeof provider.EntityByName === 'function' ? provider.EntityByName(trimmed) : undefined) ??
        provider.Entities?.find((e) => e.Name.trim().toLowerCase() === lower);
    return byName ?? null;
}

function areRegisteredArtifactDelegatesSafe(
    provider: IMetadataProvider,
    allowedDelegateKeys?: readonly string[]
): boolean {
    const artifactsEntity = resolveEntityCaseInsensitive(provider, 'MJ: Artifacts');
    const candidateKeys = new Set<string>(ArtifactPermissionEngine.Instance.GetRegisteredDelegateEntityKeys());
    try {
        const classRegs = MJGlobal.Instance.ClassFactory.GetRegistrationsByRootClass(BaseArtifactPermissionDelegate);
        for (const reg of classRegs) {
            if (reg.Key) {
                candidateKeys.add(reg.Key.trim().toLowerCase());
            }
        }
    } catch {
        // ClassFactory may be uninitialized in isolated unit tests; instance keys still checked above.
    }

    let allowedNamesLower: Set<string> | null = null;
    let allowedIdSet: UUIDSet | null = null;
    if (allowedDelegateKeys && allowedDelegateKeys.length > 0) {
        allowedNamesLower = new Set<string>();
        allowedIdSet = new UUIDSet();
        for (const raw of allowedDelegateKeys) {
            const trimmed = raw.trim();
            if (!trimmed) {
                continue;
            }
            if (IsValidUUID(trimmed)) {
                allowedIdSet.Add(trimmed);
            } else {
                allowedNamesLower.add(trimmed.toLowerCase());
            }
            const resolved = resolveEntityCaseInsensitive(provider, trimmed);
            if (resolved) {
                allowedNamesLower.add(resolved.Name.trim().toLowerCase());
                allowedIdSet.Add(resolved.ID);
            }
        }
    }

    for (const rawKey of candidateKeys) {
        const keyLower = rawKey.trim().toLowerCase();
        if (!keyLower || keyLower === 'mj: artifacts') {
            continue;
        }
        if (artifactsEntity && IsValidUUID(keyLower) && UUIDsEqual(artifactsEntity.ID, keyLower)) {
            continue;
        }
        const targetEntity = resolveEntityCaseInsensitive(provider, rawKey);
        if (!targetEntity || targetEntity.RecordAccessModel !== 'RecordGrant') {
            return false;
        }
        if (allowedNamesLower && allowedIdSet) {
            const matchesName = allowedNamesLower.has(targetEntity.Name.trim().toLowerCase());
            const matchesId = allowedIdSet.Has(targetEntity.ID);
            if (!matchesName && !matchesId) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Positive, fail-closed gate determining whether legacy JS `PreRunView` / `PostRunView`
 * ACL row-scoping hooks may stand down in favor of verified Native DB RLS enforcement for
 * a specific `(Provider, EntityInfo, User)` read request.
 *
 * Returns `true` ONLY when EVERY proof invariant holds simultaneously:
 * 1. `Provider` is a `Database` provider with `EnableRLSSessionStamping === true`.
 * 2. DB RLS rollout is enabled for `EntityInfo` (excluding `RLS_HELPER_VIEW_SOURCE_ENTITIES`).
 * 3. `Provider.LastRLSEnforcementHealthReport` is non-null with `Status === 'healthy'`,
 *    `LoginExempt === false`, `UnstampedProbeRan === true`, `UnstampedProbePassed === true`,
 *    `UnstampedProbeStatus === 'passed'`, and `EntityInfo.Name` absent from `MissingEntities`,
 *    `DriftedEntities`, and `GetRLSEntitiesNeedingReconciliation()`.
 * 4. Unless opted out (`RequireRecordGrantModel === false`), `EntityInfo.RecordAccessModel === 'RecordGrant'`,
 *    and if `RecordAccessEngine.Instance.LastDriftReport` exists, `LastDriftReport.Healthy === true`.
 * 5. Caller is authenticated (valid `User.ID`), non-anonymous (`!IsMagicLinkAnonymous && !WidgetGuestContext`),
 *    holds no matching `Deny` Read permission, and EVERY allowing role permission matching `User.UserRoles`
 *    carries a non-null `ReadRLSFilterID` contained in `AllowedReadFilterIDs`.
 * 6. When `CheckArtifactDelegates` is `true`, every registered non-Artifact permission delegate
 *    targets an entity whose `RecordAccessModel === 'RecordGrant'` (and matches `AllowedArtifactDelegateKeys` if set).
 */
export function CanBypassLegacyAppReadHooksForEntity(options: NativeRlsReadBypassGateOptions): boolean {
    const dbProvider = asNativeBypassCapableProvider(options.Provider);
    const entity = options.EntityInfo;
    const user = options.User;

    if (!dbProvider || !entity || !user) {
        return false;
    }
    if (!user.ID || !IsValidUUID(user.ID) || user.IsMagicLinkAnonymous || user.WidgetGuestContext) {
        return false;
    }
    if (!dbProvider.EnableRLSSessionStamping) {
        return false;
    }
    if (IsRLSHelperViewSourceEntity(entity.Name)) {
        return false;
    }

    const rolloutDecision = EvaluateRLSEntityRollout(
        entity,
        dbProvider.RLSEnforcementRolloutConfig,
        SENSITIVE_RLS_ENTITY_NAMES
    );
    if (!rolloutDecision.Enabled) {
        return false;
    }

    const report = dbProvider.LastRLSEnforcementHealthReport;
    if (
        !report ||
        report.Status !== 'healthy' ||
        report.LoginExempt ||
        !report.UnstampedProbeRan ||
        !report.UnstampedProbePassed ||
        report.UnstampedProbeStatus !== 'passed'
    ) {
        return false;
    }
    if (
        report.MissingEntities.includes(entity.Name) ||
        report.DriftedEntities.includes(entity.Name) ||
        dbProvider.GetRLSEntitiesNeedingReconciliation().includes(entity.Name)
    ) {
        return false;
    }

    const requireRecordGrant = options.RequireRecordGrantModel !== false;
    if (requireRecordGrant && entity.RecordAccessModel !== 'RecordGrant') {
        return false;
    }
    if (options.RequiredRecordGrantEntityNames && options.RequiredRecordGrantEntityNames.length > 0) {
        for (const reqName of options.RequiredRecordGrantEntityNames) {
            const reqEntity = resolveEntityCaseInsensitive(dbProvider, reqName);
            if (!reqEntity || reqEntity.RecordAccessModel !== 'RecordGrant') {
                return false;
            }
        }
    }

    const grantDrift = RecordAccessEngine.Instance.LastDriftReport;
    if (grantDrift && !grantDrift.Healthy) {
        return false;
    }

    if (options.AllowedReadFilterIDs.length === 0) {
        return false;
    }
    const allowedFilters = new UUIDSet(options.AllowedReadFilterIDs);
    const userRoleIds = new UUIDSet();
    for (const ur of user.UserRoles ?? []) {
        if (ur.RoleID && IsValidUUID(ur.RoleID)) {
            userRoleIds.Add(ur.RoleID);
        }
    }
    if (userRoleIds.Size === 0) {
        return false;
    }

    let matchedAllowCount = 0;
    for (const ep of entity.Permissions ?? []) {
        if (!ep.RoleID || !userRoleIds.Has(ep.RoleID)) {
            continue;
        }
        const isDeny = ep.IsDeny === true || (typeof ep.Type === 'string' && ep.Type.trim().toLowerCase() === 'deny');
        if (isDeny) {
            if (ep.CanRead) {
                return false;
            }
            continue;
        }
        if (!ep.CanRead) {
            continue;
        }
        if (!ep.ReadRLSFilterID || !IsValidUUID(ep.ReadRLSFilterID) || !allowedFilters.Has(ep.ReadRLSFilterID)) {
            return false;
        }
        matchedAllowCount++;
    }
    if (matchedAllowCount === 0) {
        return false;
    }

    if (options.CheckArtifactDelegates && !areRegisteredArtifactDelegatesSafe(dbProvider, options.AllowedArtifactDelegateKeys)) {
        return false;
    }

    return true;
}
