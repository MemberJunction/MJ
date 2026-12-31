import {
    BaseEntity,
    BaseEntityResult,
    EntityInfo,
    IMetadataProvider,
    LogError,
    UserInfo
} from '@memberjunction/core';
import {
    GetGlobalObjectStore,
    IsValidUUID,
    UUIDSet,
    UUIDsEqual
} from '@memberjunction/global';
import type { MJArtifactPermissionEntityExtended } from './Permissions/MJArtifactPermissionEntityExtended';
import type { MJCollectionPermissionEntityExtended } from './Permissions/MJCollectionPermissionEntityExtended';

/**
 * Server-supplied user lookup bridge registered by `@memberjunction/core-entities-server`
 * (backed by `UserCache`) so restricted-rendition policy evaluation can resolve concrete
 * reader/grantee `UserInfo` objects without coupling `@memberjunction/core-entities` to
 * server-only packages.
 */
export interface RestrictedRenditionUserResolver {
    /** Returns the cached MJ system user when warm, or `null`/`undefined` when cold or unavailable. */
    GetSystemUser?: () => UserInfo | null | undefined;
    /** Looks up a concrete `UserInfo` (including `UserRoles`) by user UUID. */
    UserByID: (userId: string) => UserInfo | null | undefined;
}

const GLOBAL_KEY_RESTRICTED_RENDITION_USER_RESOLVER = '__MJ_RESTRICTED_RENDITION_USER_RESOLVER__';

/**
 * Registers the process-wide {@link RestrictedRenditionUserResolver} used by the
 * Restricted-Data Entitlement Guard.
 */
export function RegisterRestrictedRenditionUserResolver(resolver: RestrictedRenditionUserResolver): void {
    const store = GetGlobalObjectStore();
    if (store) {
        store[GLOBAL_KEY_RESTRICTED_RENDITION_USER_RESOLVER] = resolver;
    }
}

/**
 * Resolves a concrete user by UUID through the registered {@link RestrictedRenditionUserResolver},
 * returning `null` (fail closed) when no resolver is registered or the user cannot be found.
 */
export function ResolveRestrictedRenditionUserByID(userId: string): UserInfo | null {
    if (!IsValidUUID(userId)) {
        return null;
    }
    const store = GetGlobalObjectStore();
    const resolver = store?.[GLOBAL_KEY_RESTRICTED_RENDITION_USER_RESOLVER] as
        | RestrictedRenditionUserResolver
        | undefined;
    return resolver?.UserByID(userId) ?? null;
}

/**
 * Resolves the cached MJ system user through the registered {@link RestrictedRenditionUserResolver},
 * returning `null` when unavailable so callers can fall back to `WellKnownUserSource`.
 */
export function ResolveRestrictedRenditionCachedSystemUser(): UserInfo | null {
    const store = GetGlobalObjectStore();
    const resolver = store?.[GLOBAL_KEY_RESTRICTED_RENDITION_USER_RESOLVER] as
        | RestrictedRenditionUserResolver
        | undefined;
    return resolver?.GetSystemUser?.() ?? null;
}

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
    /** Whether the sharing, collection, or restricted-rendition operation is permitted. */
    Allowed: boolean;
    /** Authorization failed closed because verification could not complete. Retry without renewing prior grants. */
    Indeterminate?: true;
    /** Human-readable denial reason when `Allowed` is `false`. */
    Reason?: string;
}

/**
 * Projection of an `MJ: Artifact Renditions` row carrying restricted data governance metadata.
 */
export interface RestrictedRenditionRow {
    ID: string;
    SourceArtifactVersionID: string;
    OutputArtifactVersionID: string | null;
    FileID?: string | null;
    ContainsRestrictedData: boolean;
    DataPolicyJSON: string | null;
}

/**
 * Snapshot of principals currently able to read an artifact or collection hierarchy.
 */
export interface ResolvedAudienceSnapshot {
    /** Distinct concrete user UUIDs (excluding any excluded actor) who currently hold read access. */
    ReaderUserIDs: string[];
    /**
     * `true` when access is also granted through a broad or dynamic mechanism whose full individual
     * reader set cannot be enumerated (e.g., `Public`/`Everyone`/`Role` `RecordAccessGrant`,
     * polymorphic `DelegateEntityID`/`DelegateRecordID`, or active external guest share link).
     */
    HasBroadOrDynamicAudience: boolean;
    /** Existing public snapshots must be withdrawn before tightening classification. */
    HasLivePageEmbed?: boolean;
    /** Diagnostic descriptions of broad/dynamic exposure mechanisms when `HasBroadOrDynamicAudience` is `true`. */
    BroadAudienceReasons: string[];
}

interface PrincipalAllowlist {
    UserIDs?: string[];
    RoleIDs?: string[];
    RoleNames?: string[];
    Emails?: string[];
}

type SharePermissionEntityLike = Pick<
    MJArtifactPermissionEntityExtended | MJCollectionPermissionEntityExtended,
    'IsSaved' | 'CanRead' | 'CanEdit' | 'CanDelete' | 'CanShare' | 'GetFieldByName'
>;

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
            const deniedFields = entityInfo.EffectiveReadFieldSecurityApplies
                ? entityInfo.GetEffectiveDeniedReadFields(user)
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

/**
 * Evaluates whether `user` directly satisfies the underlying `RestrictedFields` and `Entitled*`
 * allowlist declared in a parsed {@link RenditionDataPolicy} (independent of `PublisherPolicy`).
 */
export function EvaluateDirectRestrictedRenditionEntitlement(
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
    const granteeCheck = EvaluateDirectRestrictedRenditionEntitlement(fullPolicy, grantee, provider);
    if (!granteeCheck.Allowed) {
        return {
            Allowed: false,
            Reason: `Target grantee does not satisfy restricted-data entitlement: ${granteeCheck.Reason ?? 'denied'}`
        };
    }
    return { Allowed: true };
}

function evaluateAudienceReadersDirectEntitlement(
    policy: RenditionDataPolicy,
    provider: IMetadataProvider,
    audience: ResolvedAudienceSnapshot,
    contextLabel: string
): RestrictedDataEntitlementResult {
    if (audience.HasBroadOrDynamicAudience) {
        const detail = audience.BroadAudienceReasons.join('; ') || 'broad or dynamic audience';
        return {
            Allowed: false,
            Reason: `Cannot verify individual restricted-data entitlement for ${contextLabel}: ${detail}.`
        };
    }
    for (const readerId of audience.ReaderUserIDs) {
        const reader = IsValidUUID(readerId) ? ResolveRestrictedRenditionUserByID(readerId) : null;
        if (!reader) {
            return {
                Allowed: false,
                Reason: `Cannot verify restricted-data entitlement for ${contextLabel} because user '${readerId}' could not be resolved.`
            };
        }
        const check = EvaluateDirectRestrictedRenditionEntitlement(policy, reader, provider);
        if (!check.Allowed) {
            const label = reader.Email || reader.Name || reader.ID;
            return {
                Allowed: false,
                Reason: `Unentitled reader '${label}' in ${contextLabel}: ${check.Reason ?? 'denied'}`
            };
        }
    }
    return { Allowed: true };
}

function livePageDenial(): RestrictedDataEntitlementResult {
    return { Allowed: false, Reason: 'Withdraw the published MJ Page embed before attaching restricted data.' };
}

function checkActorPublisherAuthority(
    publisherPolicy: RenditionPublisherPolicy,
    actor: UserInfo | null | undefined
): RestrictedDataEntitlementResult {
    if (!actor) {
        return {
            Allowed: false,
            Reason: 'Explicit publisher policy widening requires an authenticated publishing user.'
        };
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
    return { Allowed: true };
}

/** An anonymous reader cannot satisfy a grantee check. Widening never substitutes for publisher entitlement. */
export function EvaluateRestrictedRenditionForAnonymousRelease(
    policyJson: string | null | undefined, actor: UserInfo | null | undefined,
    provider: IMetadataProvider, contextLabel: string
): RestrictedDataEntitlementResult {
    const deny = (reason: string) => ({ Allowed: false, Reason: contextLabel + ': ' + reason });
    const policy = ParseRenditionDataPolicy(policyJson);
    if (!policy) return deny('Missing or invalid restricted rendition policy.');
    const publisher = policy.PublisherPolicy;
    if (publisher?.AllowWidening !== true) return deny('Anonymous release requires explicit publisher widening permission.');
    if (publisher.RequireGranteeEntitlement === true) return deny('An anonymous audience cannot satisfy grantee entitlement.');
    if (actor?.IsActive !== true) return deny('An active publishing user is required.');
    try {
        const authority = checkActorPublisherAuthority(publisher, actor);
        if (!authority.Allowed) return deny('The publisher is outside the authorized principal list.');
        if (policy.RestrictedFields?.length || policy.EntitledRoleIDs || policy.EntitledRoleNames || policy.EntitledUserIDs) {
            const entitlement = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
            if (!entitlement.Allowed) return deny('The publisher lacks required field or principal entitlement.');
        }
        return { Allowed: true };
    } catch {
        return { ...deny('Could not verify publisher entitlement.'), Indeterminate: true };
    }
}

function evaluatePublisherPolicyForSingleGrantee(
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

    const authority = checkActorPublisherAuthority(publisherPolicy, actor);
    if (!authority.Allowed) {
        return authority;
    }

    if (publisherPolicy.RequireGranteeEntitlement) {
        return evaluateGranteeEntitlement(fullPolicy, provider, grantee);
    }

    return { Allowed: true };
}

/**
 * Evaluates whether `actor` is entitled to create or widen a direct user grant
 * (`MJ: Artifact Permissions`, `MJ: Collection Permissions`, or ownership transfer) for an
 * artifact backed by a restricted (`ContainsRestrictedData = true`) rendition.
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
        const publisherDecision = evaluatePublisherPolicyForSingleGrantee(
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

    const directDecision = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
    if (!directDecision.Allowed) {
        return directDecision;
    }

    if (policy.PublisherPolicy?.RequireGranteeEntitlement) {
        return evaluateGranteeEntitlement(policy, provider, grantee);
    }

    return directDecision;
}

/**
 * Evaluates whether `actor` may widen access to a restricted rendition by attaching the artifact
 * to a multi-reader audience (e.g., adding to a collection, reparenting a collection, setting a
 * polymorphic delegate, or creating an external guest share link).
 */
export function EvaluateRestrictedRenditionWideningForAudience(
    policyJson: string | null | undefined,
    actor: UserInfo,
    provider: IMetadataProvider,
    audience: ResolvedAudienceSnapshot,
    contextLabel: string
): RestrictedDataEntitlementResult {
    const policy = ParseRenditionDataPolicy(policyJson);
    if (!policy) {
        return {
            Allowed: false,
            Reason:
                'Cannot widen sharing on an artifact with restricted rendered output because no valid DataPolicyJSON entitlement or publisher policy is present.'
        };
    }

    if (policy.PublisherPolicy?.AllowWidening === false) {
        return {
            Allowed: false,
            Reason: 'Publisher policy forbids widening sharing grants on this restricted rendered artifact.'
        };
    }

    if (policy.PublisherPolicy?.AllowWidening === true) {
        const authority = checkActorPublisherAuthority(policy.PublisherPolicy, actor);
        if (!authority.Allowed) {
            return authority;
        }
        if (policy.PublisherPolicy.RequireGranteeEntitlement) {
            return evaluateAudienceReadersDirectEntitlement(policy, provider, audience, contextLabel);
        }
        return { Allowed: true };
    }

    const directDecision = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
    if (!directDecision.Allowed) {
        return directDecision;
    }

    if (policy.PublisherPolicy?.RequireGranteeEntitlement) {
        return evaluateAudienceReadersDirectEntitlement(policy, provider, audience, contextLabel);
    }

    return { Allowed: true };
}

/**
 * Evaluates whether a restricted rendition (`ContainsRestrictedData = true`) may be created or
 * attached to source/output artifact(s) that already have existing readers.
 */
export function EvaluateRestrictedRenditionCreationAgainstExistingAudience(
    policyJson: string | null | undefined,
    actor: UserInfo | null,
    provider: IMetadataProvider,
    existingAudience: ResolvedAudienceSnapshot
): RestrictedDataEntitlementResult {
    if (existingAudience.HasLivePageEmbed) return livePageDenial();
    const hasExistingOtherAudience =
        existingAudience.HasBroadOrDynamicAudience || existingAudience.ReaderUserIDs.length > 0;
    if (!hasExistingOtherAudience) {
        return { Allowed: true };
    }

    const policy = ParseRenditionDataPolicy(policyJson);
    if (!policy) {
        return {
            Allowed: false,
            Reason:
                'Cannot attach a restricted rendition without a valid DataPolicyJSON to an artifact that already has other readers.'
        };
    }

    if (policy.PublisherPolicy?.AllowWidening === false) {
        return {
            Allowed: false,
            Reason: 'Publisher policy forbids exposing this restricted rendition on an already-shared artifact.'
        };
    }

    if (policy.PublisherPolicy?.AllowWidening === true) {
        const authority = checkActorPublisherAuthority(policy.PublisherPolicy, actor);
        if (!authority.Allowed) {
            return authority;
        }
        if (policy.PublisherPolicy.RequireGranteeEntitlement) {
            return evaluateAudienceReadersDirectEntitlement(
                policy,
                provider,
                existingAudience,
                'existing artifact readers'
            );
        }
        return { Allowed: true };
    }

    if (actor) {
        const actorDecision = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
        if (!actorDecision.Allowed) {
            return actorDecision;
        }
    }

    return evaluateAudienceReadersDirectEntitlement(
        policy,
        provider,
        existingAudience,
        'existing artifact readers'
    );
}

/**
 * Evaluates whether `actor` may attach an existing restricted `FileID` (owned by another
 * `ContainsRestrictedData = true` rendition governed by `policyJson`) to a rendition or artifact
 * version whose owning artifact(s) and requester have `existingAudience`.
 *
 * Unlike initial restricted rendition creation on a strictly private artifact, reusing a
 * restricted `FileID` ALWAYS evaluates `actor` against `policyJson` even when `existingAudience`
 * is empty — preventing unentitled callers or `PublisherPolicy.AllowWidening = false` policies
 * from attaching a restricted file to a private artifact or re-pointing an unflagged row.
 */
export function EvaluateRestrictedFileIdReuse(
    policyJson: string | null | undefined,
    actor: UserInfo | null | undefined,
    provider: IMetadataProvider,
    existingAudience: ResolvedAudienceSnapshot,
    contextLabel: string
): RestrictedDataEntitlementResult {
    if (existingAudience.HasLivePageEmbed) return livePageDenial();
    if (!actor) {
        return {
            Allowed: false,
            Reason: `Authenticated user context is required when referencing a restricted FileID on ${contextLabel}.`
        };
    }

    const policy = ParseRenditionDataPolicy(policyJson);
    if (!policy) {
        return {
            Allowed: false,
            Reason: `Cannot reference a restricted FileID on ${contextLabel} because no valid DataPolicyJSON entitlement or publisher policy is present.`
        };
    }

    if (policy.PublisherPolicy?.AllowWidening === false) {
        return {
            Allowed: false,
            Reason: `Publisher policy forbids referencing or widening this restricted FileID on ${contextLabel}.`
        };
    }

    const hasOtherAudience =
        existingAudience.HasBroadOrDynamicAudience || existingAudience.ReaderUserIDs.length > 0;

    if (policy.PublisherPolicy?.AllowWidening === true) {
        const authority = checkActorPublisherAuthority(policy.PublisherPolicy, actor);
        if (!authority.Allowed) {
            return authority;
        }
        if (policy.PublisherPolicy.RequireGranteeEntitlement) {
            const actorEntitlement = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
            if (!actorEntitlement.Allowed) {
                return actorEntitlement;
            }
            if (hasOtherAudience) {
                return evaluateAudienceReadersDirectEntitlement(policy, provider, existingAudience, contextLabel);
            }
        }
        return { Allowed: true };
    }

    const actorDecision = EvaluateDirectRestrictedRenditionEntitlement(policy, actor, provider);
    if (!actorDecision.Allowed) {
        return actorDecision;
    }

    if (hasOtherAudience) {
        return evaluateAudienceReadersDirectEntitlement(policy, provider, existingAudience, contextLabel);
    }

    return { Allowed: true };
}

/**
 * Returns `true` when saving an `MJ: Artifact Permissions` or `MJ: Collection Permissions` entity
 * either creates a new grant with at least one permission flag enabled OR widens an existing grant
 * by flipping any `CanRead` / `CanEdit` / `CanDelete` / `CanShare` flag from falsy to `true`.
 *
 * Narrowing or no-op updates return `false` so owners can always restrict access further.
 */
export function IsSharePermissionWidening(entity: SharePermissionEntityLike): boolean {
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

/**
 * Records an entitlement refusal as a fresh {@link BaseEntityResult} entry on `entity.ResultHistory`
 * without mutating prior entries, logs the denial, and returns `false`.
 */
export function RecordRestrictedEntitlementDenial(
    entity: BaseEntity,
    logPrefix: string,
    actor: UserInfo | null | undefined,
    reason: string,
    action: 'create' | 'update' | 'delete'
): false {
    const actorLabel = actor ? `${actor.ID} (${actor.Email ?? actor.Name ?? 'unspecified'})` : 'unknown';
    LogError(`${logPrefix}: user ${actorLabel} blocked by restricted-data entitlement guard — ${reason}`);
    const result = new BaseEntityResult(false, reason, action);
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    if (Array.isArray(entity.ResultHistory)) {
        entity.ResultHistory.push(result);
    } else if (typeof entity.RegisterResultHistoryEntry === 'function') {
        entity.RegisterResultHistoryEntry(result);
    }
    return false;
}
