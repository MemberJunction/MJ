import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityInfo,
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
    MJArtifactPermissionEntityExtended
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    EscapeSQLString,
    IsValidUUID,
    NormalizeUUID,
    RegisterClass,
    UUIDSet,
    UUIDsEqual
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
const ARTIFACT_VERSIONS_ENTITY_NAME = 'MJ: Artifact Versions';
const ARTIFACT_RENDITIONS_ENTITY_NAME = 'MJ: Artifact Renditions';
const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_ARTIFACT_PERMISSION_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_ARTIFACT_PERMISSION_FIELDS_BY_PARAMS__';
const GLOBAL_KEY_SQL_SCOPED_PARAMS = '__MJ_SQL_SCOPED_ARTIFACT_PERMISSION_PARAMS__';
const IN_CLAUSE_CHUNK = 100; // Batch size for SQL IN(...) clauses to stay safely below SQL Server parameter limits
const ARTIFACT_PERMISSION_NATIVE_RLS_BYPASS_GATE = BuildArtifactChildNativeRlsBypassGate(
    ARTIFACT_COLLECTION_READ_RLS_FILTER_IDS.ARTIFACT_PERMISSIONS
);

/**
 * Restricted entity/field source baked into an `MJ: Artifact Renditions` output.
 */
export interface RestrictedFieldRequirement {
    /** Canonical MJ entity name (e.g., `'MJ: Employees'`). */
    EntityName: string;
    /** Optional specific restricted field names on `EntityName`; when omitted, entity-level read access is checked. */
    Fields?: string[];
}

/**
 * Explicit publisher policy embedded in `ArtifactRendition.DataPolicyJSON` governing whether
 * authorized publishers may widen sharing grants on restricted rendered output.
 */
export interface RenditionPublisherPolicy {
    /** Explicit allow (`true`) or deny (`false`) for widening sharing grants. */
    AllowWidening?: boolean;
    /** Optional allowlist of Role names authorized under this publisher policy. */
    AllowedRoleNames?: string[];
    /** Optional allowlist of Role UUIDs authorized under this publisher policy. */
    AllowedRoleIDs?: string[];
    /** Optional allowlist of User UUIDs authorized under this publisher policy. */
    AllowedUserIDs?: string[];
    /** Optional allowlist of User emails authorized under this publisher policy. */
    AllowedEmails?: string[];
    /** When `true`, the target grantee must also satisfy the underlying entitlement checks. */
    RequireGranteeEntitlement?: boolean;
}

/**
 * Structured governance policy persisted in `MJ: Artifact Renditions.DataPolicyJSON`
 * when `ContainsRestrictedData = 1`.
 */
export interface RenditionDataPolicy {
    /** Restricted entity/field sources incorporated into the rendered media output. */
    RestrictedFields?: RestrictedFieldRequirement[];
    /** Role names entitled to widen sharing grants on this restricted output. */
    EntitledRoleNames?: string[];
    /** Role UUIDs entitled to widen sharing grants on this restricted output. */
    EntitledRoleIDs?: string[];
    /** User UUIDs entitled to widen sharing grants on this restricted output. */
    EntitledUserIDs?: string[];
    /** Explicit publisher policy overriding or scoping widening authorization. */
    PublisherPolicy?: RenditionPublisherPolicy;
}

/**
 * Outcome of evaluating the Restricted-Data Entitlement Guard.
 */
export interface RestrictedDataEntitlementResult {
    /** Whether creating or widening the sharing grant is permitted. */
    Allowed: boolean;
    /** Human-readable denial reason when `Allowed` is `false`. */
    Reason?: string;
}

interface ArtifactVersionIdRow {
    ID: string;
}

interface RestrictedRenditionRow {
    ID: string;
    SourceArtifactVersionID: string;
    OutputArtifactVersionID: string | null;
    ContainsRestrictedData: boolean;
    DataPolicyJSON: string | null;
}

interface PrincipalAllowlist {
    UserIDs?: string[];
    RoleIDs?: string[];
    RoleNames?: string[];
    Emails?: string[];
}

const SHARE_FLAG_NAMES = ['CanRead', 'CanEdit', 'CanDelete', 'CanShare'] as const;

const ALLOWED_DATA_POLICY_KEYS = new Set<string>([
    'RestrictedFields',
    'EntitledRoleNames',
    'EntitledRoleIDs',
    'EntitledUserIDs',
    'PublisherPolicy'
]);

const ALLOWED_RESTRICTED_FIELD_KEYS = new Set<string>(['EntityName', 'Fields']);

const ALLOWED_PUBLISHER_POLICY_KEYS = new Set<string>([
    'AllowWidening',
    'AllowedRoleNames',
    'AllowedRoleIDs',
    'AllowedUserIDs',
    'AllowedEmails',
    'RequireGranteeEntitlement'
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowedKeys: ReadonlySet<string>): boolean {
    return Object.keys(obj).every((key) => allowedKeys.has(key));
}

function parseOptionalStringArray(
    obj: Record<string, unknown>,
    key: string,
    requireNonEmpty = false
): { Valid: boolean; Value?: string[] } {
    if (!(key in obj) || obj[key] === undefined) {
        return { Valid: true };
    }
    const raw = obj[key];
    if (!Array.isArray(raw)) {
        return { Valid: false };
    }
    if (requireNonEmpty && raw.length === 0) {
        return { Valid: false };
    }
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string' || item.trim().length === 0) {
            return { Valid: false };
        }
        out.push(item.trim());
    }
    return { Valid: true, Value: out };
}

function parseRestrictedFieldRequirements(
    raw: unknown
): { Valid: boolean; Value?: RestrictedFieldRequirement[] } {
    if (raw === undefined) {
        return { Valid: true };
    }
    if (!Array.isArray(raw)) {
        return { Valid: false };
    }
    const parsed: RestrictedFieldRequirement[] = [];
    for (const entry of raw) {
        if (!isPlainObject(entry) || !hasOnlyAllowedKeys(entry, ALLOWED_RESTRICTED_FIELD_KEYS)) {
            return { Valid: false };
        }
        if (typeof entry.EntityName !== 'string' || entry.EntityName.trim().length === 0) {
            return { Valid: false };
        }
        const fields = parseOptionalStringArray(entry, 'Fields', true);
        if (!fields.Valid) {
            return { Valid: false };
        }
        parsed.push({
            EntityName: entry.EntityName.trim(),
            ...(fields.Value !== undefined ? { Fields: fields.Value } : {})
        });
    }
    return { Valid: true, Value: parsed };
}

function parsePublisherPolicy(
    raw: unknown
): { Valid: boolean; Value?: RenditionPublisherPolicy } {
    if (raw === undefined) {
        return { Valid: true };
    }
    if (!isPlainObject(raw) || !hasOnlyAllowedKeys(raw, ALLOWED_PUBLISHER_POLICY_KEYS)) {
        return { Valid: false };
    }
    if ('AllowWidening' in raw && raw.AllowWidening !== undefined && typeof raw.AllowWidening !== 'boolean') {
        return { Valid: false };
    }
    if (
        'RequireGranteeEntitlement' in raw &&
        raw.RequireGranteeEntitlement !== undefined &&
        typeof raw.RequireGranteeEntitlement !== 'boolean'
    ) {
        return { Valid: false };
    }
    const allowedRoleNames = parseOptionalStringArray(raw, 'AllowedRoleNames');
    const allowedRoleIds = parseOptionalStringArray(raw, 'AllowedRoleIDs');
    const allowedUserIds = parseOptionalStringArray(raw, 'AllowedUserIDs');
    const allowedEmails = parseOptionalStringArray(raw, 'AllowedEmails');
    if (!allowedRoleNames.Valid || !allowedRoleIds.Valid || !allowedUserIds.Valid || !allowedEmails.Valid) {
        return { Valid: false };
    }
    return {
        Valid: true,
        Value: {
            ...(raw.AllowWidening !== undefined ? { AllowWidening: raw.AllowWidening as boolean } : {}),
            ...(allowedRoleNames.Value !== undefined ? { AllowedRoleNames: allowedRoleNames.Value } : {}),
            ...(allowedRoleIds.Value !== undefined ? { AllowedRoleIDs: allowedRoleIds.Value } : {}),
            ...(allowedUserIds.Value !== undefined ? { AllowedUserIDs: allowedUserIds.Value } : {}),
            ...(allowedEmails.Value !== undefined ? { AllowedEmails: allowedEmails.Value } : {}),
            ...(raw.RequireGranteeEntitlement !== undefined
                ? { RequireGranteeEntitlement: raw.RequireGranteeEntitlement as boolean }
                : {})
        }
    };
}

/**
 * Parses and validates `ArtifactRendition.DataPolicyJSON` into a typed {@link RenditionDataPolicy},
 * returning `null` (fail closed) when missing, blank, malformed, not a plain JSON object, or when
 * any allowlist / `RestrictedFields` / `PublisherPolicy` property violates its expected schema.
 */
export function ParseRenditionDataPolicy(rawJson: string | null | undefined): RenditionDataPolicy | null {
    if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return null;
    }
    if (!isPlainObject(parsed) || !hasOnlyAllowedKeys(parsed, ALLOWED_DATA_POLICY_KEYS)) {
        return null;
    }

    const restrictedFields = parseRestrictedFieldRequirements(parsed.RestrictedFields);
    const entitledRoleNames = parseOptionalStringArray(parsed, 'EntitledRoleNames');
    const entitledRoleIds = parseOptionalStringArray(parsed, 'EntitledRoleIDs');
    const entitledUserIds = parseOptionalStringArray(parsed, 'EntitledUserIDs');
    const publisherPolicy = parsePublisherPolicy(parsed.PublisherPolicy);

    if (
        !restrictedFields.Valid ||
        !entitledRoleNames.Valid ||
        !entitledRoleIds.Valid ||
        !entitledUserIds.Valid ||
        !publisherPolicy.Valid
    ) {
        return null;
    }

    return {
        ...(restrictedFields.Value !== undefined ? { RestrictedFields: restrictedFields.Value } : {}),
        ...(entitledRoleNames.Value !== undefined ? { EntitledRoleNames: entitledRoleNames.Value } : {}),
        ...(entitledRoleIds.Value !== undefined ? { EntitledRoleIDs: entitledRoleIds.Value } : {}),
        ...(entitledUserIds.Value !== undefined ? { EntitledUserIDs: entitledUserIds.Value } : {}),
        ...(publisherPolicy.Value !== undefined ? { PublisherPolicy: publisherPolicy.Value } : {})
    };
}

function hasDefinedAllowlistProperty(list: PrincipalAllowlist): boolean {
    return (
        list.UserIDs !== undefined ||
        list.RoleIDs !== undefined ||
        list.RoleNames !== undefined ||
        list.Emails !== undefined
    );
}

function matchesPrincipalAllowlist(user: UserInfo, list: PrincipalAllowlist): boolean {
    if (Array.isArray(list.UserIDs) && list.UserIDs.some((id) => IsValidUUID(id) && UUIDsEqual(id, user.ID))) {
        return true;
    }
    if (Array.isArray(list.Emails) && user.Email) {
        const userEmail = user.Email.trim().toLowerCase();
        if (list.Emails.some((email) => typeof email === 'string' && email.trim().toLowerCase() === userEmail)) {
            return true;
        }
    }
    const roles = Array.isArray(user.UserRoles) ? user.UserRoles : [];
    if (Array.isArray(list.RoleIDs) && list.RoleIDs.length > 0) {
        const allowedRoleIds = new UUIDSet(list.RoleIDs.filter((rid) => IsValidUUID(rid)));
        if (roles.some((ur) => allowedRoleIds.Has(ur.RoleID))) {
            return true;
        }
    }
    if (Array.isArray(list.RoleNames)) {
        const allowedNames = new Set(
            list.RoleNames.filter((n): n is string => typeof n === 'string' && n.trim().length > 0).map((n) =>
                n.trim().toLowerCase()
            )
        );
        if (roles.some((ur) => typeof ur.Role === 'string' && allowedNames.has(ur.Role.trim().toLowerCase()))) {
            return true;
        }
    }
    return false;
}

function resolveEntityFieldByNameOrCodeName(
    entityInfo: EntityInfo,
    fieldName: string
): { Name: string; CodeName?: string } | undefined {
    const trimmed = fieldName.trim();
    if (!trimmed) {
        return undefined;
    }
    if (typeof entityInfo.FieldByName === 'function') {
        const direct = entityInfo.FieldByName(trimmed);
        if (direct) {
            return direct;
        }
    }
    if (Array.isArray(entityInfo.Fields)) {
        const normalized = trimmed.toLowerCase();
        return entityInfo.Fields.find(
            (f) =>
                (typeof f.Name === 'string' && f.Name.trim().toLowerCase() === normalized) ||
                (typeof f.CodeName === 'string' && f.CodeName.trim().toLowerCase() === normalized)
        );
    }
    return undefined;
}

function evaluateRestrictedFieldsForUser(
    requirements: readonly RestrictedFieldRequirement[],
    user: UserInfo,
    provider: IMetadataProvider
): RestrictedDataEntitlementResult {
    for (const req of requirements) {
        const entityName = typeof req.EntityName === 'string' ? req.EntityName.trim() : '';
        if (!entityName) {
            return {
                Allowed: false,
                Reason: 'Restricted rendition DataPolicyJSON declares an invalid empty entity requirement.'
            };
        }
        const entityInfo = provider.EntityByName(entityName);
        if (!entityInfo) {
            return {
                Allowed: false,
                Reason: `Cannot verify restricted-data entitlement because entity '${entityName}' is not in metadata.`
            };
        }
        if (!entityInfo.GetUserPermisions(user).CanRead) {
            return {
                Allowed: false,
                Reason: `User is not entitled to read restricted source entity '${entityInfo.Name}' baked into this rendition.`
            };
        }
        if (Array.isArray(req.Fields) && req.Fields.length > 0) {
            const deniedFields = entityInfo.FieldLevelSecurityApplies
                ? entityInfo.GetDeniedReadFields(user)
                : null;
            for (const fieldName of req.Fields) {
                const normalizedField = typeof fieldName === 'string' ? fieldName.trim().toLowerCase() : '';
                if (!normalizedField) {
                    return {
                        Allowed: false,
                        Reason: `Restricted rendition DataPolicyJSON declares an invalid empty field name on '${entityInfo.Name}'.`
                    };
                }
                const resolvedField = resolveEntityFieldByNameOrCodeName(entityInfo, fieldName);
                if (!resolvedField) {
                    return {
                        Allowed: false,
                        Reason: `Cannot verify restricted-data entitlement because field '${fieldName}' does not exist on entity '${entityInfo.Name}'.`
                    };
                }
                if (deniedFields) {
                    const resolvedName = resolvedField.Name.trim().toLowerCase();
                    const resolvedCodeName =
                        typeof resolvedField.CodeName === 'string'
                            ? resolvedField.CodeName.trim().toLowerCase()
                            : null;
                    if (
                        deniedFields.has(resolvedName) ||
                        (resolvedCodeName !== null && deniedFields.has(resolvedCodeName))
                    ) {
                        return {
                            Allowed: false,
                            Reason: `User is not entitled to read restricted field '${resolvedField.Name}' on '${entityInfo.Name}' baked into this rendition.`
                        };
                    }
                }
            }
        }
    }
    return { Allowed: true };
}

function evaluateDirectEntitlement(
    policy: RenditionDataPolicy,
    user: UserInfo,
    provider: IMetadataProvider
): RestrictedDataEntitlementResult {
    const restrictedFields = Array.isArray(policy.RestrictedFields) ? policy.RestrictedFields : [];
    const entitledAllowlist: PrincipalAllowlist = {
        UserIDs: policy.EntitledUserIDs,
        RoleIDs: policy.EntitledRoleIDs,
        RoleNames: policy.EntitledRoleNames
    };
    const hasFields = restrictedFields.length > 0;
    const hasPrincipals = hasDefinedAllowlistProperty(entitledAllowlist);

    if (!hasFields && !hasPrincipals) {
        return {
            Allowed: false,
            Reason:
                'Cannot widen sharing on an artifact with restricted rendered output: DataPolicyJSON declares neither RestrictedFields entitlement nor an authorized publisher policy.'
        };
    }

    if (hasFields) {
        const fieldCheck = evaluateRestrictedFieldsForUser(restrictedFields, user, provider);
        if (!fieldCheck.Allowed) {
            return fieldCheck;
        }
    }

    if (hasPrincipals && !matchesPrincipalAllowlist(user, entitledAllowlist)) {
        return {
            Allowed: false,
            Reason: 'Caller does not satisfy the restricted rendition DataPolicyJSON entitlement allowlist.'
        };
    }

    return { Allowed: true };
}

function evaluateGranteeEntitlement(
    fullPolicy: RenditionDataPolicy,
    provider: IMetadataProvider,
    grantee?: UserInfo | null
): RestrictedDataEntitlementResult {
    if (!grantee) {
        return {
            Allowed: false,
            Reason: 'Publisher policy requires grantee entitlement verification, but the target user could not be resolved.'
        };
    }
    const granteeCheck = evaluateDirectEntitlement(fullPolicy, grantee, provider);
    if (!granteeCheck.Allowed) {
        return {
            Allowed: false,
            Reason: `Target grantee does not satisfy restricted-data entitlement: ${granteeCheck.Reason ?? 'denied'}`
        };
    }
    return { Allowed: true };
}

function evaluatePublisherPolicy(
    publisherPolicy: RenditionPublisherPolicy,
    fullPolicy: RenditionDataPolicy,
    actor: UserInfo,
    provider: IMetadataProvider,
    grantee?: UserInfo | null
): RestrictedDataEntitlementResult | null {
    if (publisherPolicy.AllowWidening === false) {
        return {
            Allowed: false,
            Reason: 'Publisher policy forbids widening sharing grants on this restricted rendered artifact.'
        };
    }
    if (publisherPolicy.AllowWidening !== true) {
        return null;
    }

    const publisherScope: PrincipalAllowlist = {
        UserIDs: publisherPolicy.AllowedUserIDs,
        RoleIDs: publisherPolicy.AllowedRoleIDs,
        RoleNames: publisherPolicy.AllowedRoleNames,
        Emails: publisherPolicy.AllowedEmails
    };
    if (hasDefinedAllowlistProperty(publisherScope) && !matchesPrincipalAllowlist(actor, publisherScope)) {
        return {
            Allowed: false,
            Reason: 'Caller is not authorized by the rendition publisher policy to widen sharing grants.'
        };
    }

    if (publisherPolicy.RequireGranteeEntitlement) {
        return evaluateGranteeEntitlement(fullPolicy, provider, grantee);
    }

    return { Allowed: true };
}

/**
 * Evaluates whether `actor` is entitled to create or widen an `MJ: Artifact Permissions`
 * grant for an artifact that has a restricted (`ContainsRestrictedData = true`) rendition.
 *
 * Fails closed when `DataPolicyJSON` is absent, malformed, explicitly denies widening, or
 * fails to establish caller entitlement under `RestrictedFields`, `Entitled*`, or `PublisherPolicy`.
 */
export function EvaluateRestrictedRenditionEntitlement(
    policyJson: string | null | undefined,
    actor: UserInfo,
    provider: IMetadataProvider,
    grantee?: UserInfo | null
): RestrictedDataEntitlementResult {
    const policy = ParseRenditionDataPolicy(policyJson);
    if (!policy) {
        return {
            Allowed: false,
            Reason:
                'Cannot widen sharing on an artifact with restricted rendered output because no valid DataPolicyJSON entitlement or publisher policy is present.'
        };
    }

    if (policy.PublisherPolicy) {
        const publisherDecision = evaluatePublisherPolicy(
            policy.PublisherPolicy,
            policy,
            actor,
            provider,
            grantee
        );
        if (publisherDecision !== null) {
            return publisherDecision;
        }
    }

    const directDecision = evaluateDirectEntitlement(policy, actor, provider);
    if (!directDecision.Allowed) {
        return directDecision;
    }

    if (policy.PublisherPolicy?.RequireGranteeEntitlement) {
        return evaluateGranteeEntitlement(policy, provider, grantee);
    }

    return directDecision;
}

/**
 * Returns `true` when saving this `MJ: Artifact Permissions` entity either creates a new grant
 * with at least one permission flag enabled OR widens an existing grant by flipping any
 * `CanRead` / `CanEdit` / `CanDelete` / `CanShare` flag from falsy to `true`.
 *
 * Narrowing or no-op updates return `false` so owners can always restrict access further.
 */
export function IsArtifactPermissionWidening(entity: MJArtifactPermissionEntityExtended): boolean {
    if (!entity.IsSaved) {
        return Boolean(entity.CanRead || entity.CanEdit || entity.CanDelete || entity.CanShare);
    }
    for (const flag of SHARE_FLAG_NAMES) {
        const currentValue = Boolean(entity[flag]);
        if (!currentValue) {
            continue;
        }
        const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(flag) : null;
        if (!field || field.OldValue === undefined) {
            return true; // Fail closed: cannot verify this enabled flag was already true prior to update
        }
        if (!Boolean(field.OldValue)) {
            return true;
        }
    }
    return false;
}

async function loadArtifactVersionIds(
    provider: IMetadataProvider,
    artifactId: string,
    systemUser: UserInfo
): Promise<string[] | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const params: RunViewParams = {
        EntityName: ARTIFACT_VERSIONS_ENTITY_NAME,
        ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['ID'],
        ResultType: 'simple',
        SkipTotalRowCount: true,
        IgnoreMaxRows: true
    };
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
    const res = await rv.RunView<ArtifactVersionIdRow>(params, systemUser);
    if (!res.Success) {
        LogError(
            `MJArtifactPermissionEntityServer: failed loading versions for restricted-data guard on artifact ${artifactId}: ${
                res.ErrorMessage ?? 'unknown error'
            }`
        );
        return null;
    }
    return (res.Results ?? [])
        .map((row) => row.ID)
        .filter((id): id is string => typeof id === 'string' && IsValidUUID(id));
}

async function loadRestrictedRenditionsForVersions(
    provider: IMetadataProvider,
    versionIds: readonly string[],
    systemUser: UserInfo
): Promise<RestrictedRenditionRow[] | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const out: RestrictedRenditionRow[] = [];

    for (const chunk of ChunkUuidList(versionIds, IN_CLAUSE_CHUNK)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const params: RunViewParams = {
            EntityName: ARTIFACT_RENDITIONS_ENTITY_NAME,
            ExtraFilter:
                `ContainsRestrictedData = 1 AND (` +
                `SourceArtifactVersionID IN (${inList}) OR OutputArtifactVersionID IN (${inList}))`,
            Fields: ['ID', 'SourceArtifactVersionID', 'OutputArtifactVersionID', 'ContainsRestrictedData', 'DataPolicyJSON'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
            IgnoreMaxRows: true
        };
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(params);
        const res = await rv.RunView<RestrictedRenditionRow>(params, systemUser);
        if (!res.Success) {
            LogError(
                `MJArtifactPermissionEntityServer: failed querying restricted renditions: ${res.ErrorMessage ?? 'unknown error'}`
            );
            return null;
        }
        for (const row of res.Results ?? []) {
            if (row.ContainsRestrictedData) {
                out.push(row);
            }
        }
    }
    return out;
}

async function checkRestrictedRenditionWideningGuard(
    entity: MJArtifactPermissionEntityExtended,
    provider: IMetadataProvider,
    actor: UserInfo
): Promise<RestrictedDataEntitlementResult> {
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted-data rendition policies because the system user is unavailable.'
        };
    }

    const versionIds = await loadArtifactVersionIds(provider, entity.ArtifactID, systemUser);
    if (versionIds === null) {
        return {
            Allowed: false,
            Reason: 'Cannot verify restricted-data rendition policies for this artifact; widening grant refused.'
        };
    }
    if (versionIds.length === 0) {
        return { Allowed: true };
    }

    const restrictedRenditions = await loadRestrictedRenditionsForVersions(provider, versionIds, systemUser);
    if (restrictedRenditions === null) {
        return {
            Allowed: false,
            Reason: 'Cannot inspect restricted renditions for this artifact; widening grant refused.'
        };
    }
    if (restrictedRenditions.length === 0) {
        return { Allowed: true };
    }

    const grantee = IsValidUUID(entity.UserID) ? UserCache.Instance.UserByID(entity.UserID) ?? null : null;
    for (const rendition of restrictedRenditions) {
        const decision = EvaluateRestrictedRenditionEntitlement(
            rendition.DataPolicyJSON,
            actor,
            provider,
            grantee
        );
        if (!decision.Allowed) {
            return decision;
        }
    }

    return { Allowed: true };
}

function recordEntitlementDenial(
    entity: BaseEntity,
    actor: UserInfo | null | undefined,
    reason: string,
    isNewShare: boolean
): false {
    const action: 'create' | 'update' = isNewShare ? 'create' : 'update';
    const actorLabel = actor ? `${actor.ID} (${actor.Email ?? actor.Name ?? 'unspecified'})` : 'unknown';
    LogError(`MJArtifactPermissionEntityServer: user ${actorLabel} blocked from widening restricted artifact share — ${reason}`);
    const result = new BaseEntityResult(false, reason, action);
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    entity.ResultHistory.push(result);
    return false;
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

    const canReadByArtifact = new Map<string, boolean>();
    const keptRows: ArtifactPermissionViewRow[] = [];

    for (const row of rawRows) {
        let artifactId = readRowUuid(row, 'ArtifactID');
        if (!artifactId) {
            const rowId = readRowUuid(row, 'ID');
            if (rowId && IsValidUUID(rowId)) {
                artifactId = hydratedArtifactIds.get(NormalizeUUID(rowId)) ?? null;
            }
        }
        if (!artifactId || !IsValidUUID(artifactId)) {
            continue;
        }
        const normArtId = NormalizeUUID(artifactId);
        let allowed = canReadByArtifact.get(normArtId);
        if (allowed === undefined) {
            try {
                const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                    provider,
                    artifactId,
                    contextUser
                );
                allowed = perms.CanRead;
            } catch (error) {
                LogError(
                    `ArtifactPermissionPostRunViewHook failed resolving CanRead for artifact ${artifactId}: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
                allowed = false;
            }
            canReadByArtifact.set(normArtId, allowed);
        }
        if (allowed) {
            keptRows.push(StripSyntheticFieldsFromRow(row, originalFields));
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
                return recordEntitlementDenial(
                    this,
                    actor,
                    'Cannot save artifact permission without an authenticated calling user.',
                    isNewShare
                );
            }
            if (IsValidUUID(this.ArtifactID) && IsArtifactPermissionWidening(this)) {
                const guardResult = await checkRestrictedRenditionWideningGuard(this, provider, actor);
                if (!guardResult.Allowed) {
                    return recordEntitlementDenial(
                        this,
                        actor,
                        guardResult.Reason ??
                            'Caller is not entitled to widen sharing on an artifact with restricted rendered output.',
                        isNewShare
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
