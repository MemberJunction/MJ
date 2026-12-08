import {
    AuthorizationEvaluator,
    type EntityFieldInfo,
    type EntityInfo,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJMetadataOverrideEntity } from '../../generated/entity_subclasses';

/**
 * Optional server-registered target security validator (`ValidateEntityForMetadataOverride` +
 * `ValidateFieldForMetadataOverride`) so packages decoupled from `@memberjunction/core-entities-server`
 * (such as `@memberjunction/open-app-engine`) still enforce the full Layer 1 + Layer 2 denylist +
 * Layer 3 field-exclusion policy during uninstall cleanup.
 */
export type MetadataOverrideTargetSecurityValidator = (
    entityInfo: EntityInfo,
    fieldInfo: EntityFieldInfo,
) => string | null;

let registeredTargetSecurityValidator: MetadataOverrideTargetSecurityValidator | null = null;

/** Registers the full server-side Metadata Override security policy validator. */
export function RegisterMetadataOverrideTargetValidator(
    validator: MetadataOverrideTargetSecurityValidator,
): void {
    registeredTargetSecurityValidator = validator;
}

/**
 * Validates that `(entityInfo, fieldInfo)` is allowed to be written during Metadata Override
 * restoration/cleanup: enforces Layer 1 (`AllowMetadataOverrides === true`), universal field
 * exclusions (PK, `__mj_*`, virtual, auto-increment, computed, `!AllowUpdateAPI`), AND delegates
 * to the server-registered Layer 2 denylist + Layer 3 excluded-field policy when registered.
 *
 * Returns an error message when blocked, or `null` when permitted.
 */
export function ValidateMetadataOverrideTargetForRestore(
    entityInfo: EntityInfo,
    fieldInfo: EntityFieldInfo,
): string | null {
    if (entityInfo.AllowMetadataOverrides !== true) {
        return `Entity '${entityInfo.Name}' does not allow Metadata Overrides (AllowMetadataOverrides is false).`;
    }
    if (fieldInfo.IsPrimaryKey || fieldInfo.IsSoftPrimaryKey) {
        return `Field '${entityInfo.Name}.${fieldInfo.Name}' is a primary key and cannot be overridden.`;
    }
    if (fieldInfo.Name.toLowerCase().startsWith('__mj_')) {
        return `System column '${entityInfo.Name}.${fieldInfo.Name}' cannot be overridden.`;
    }
    if (fieldInfo.IsVirtual || fieldInfo.AutoIncrement || fieldInfo.IsComputed || !fieldInfo.AllowUpdateAPI) {
        return `Field '${entityInfo.Name}.${fieldInfo.Name}' is not writable via Metadata Overrides.`;
    }
    if (registeredTargetSecurityValidator) {
        return registeredTargetSecurityValidator(entityInfo, fieldInfo);
    }
    return null;
}

/** Canonical authorization name governing write/apply access to `MJ: Metadata Overrides`. */
export const MANAGE_METADATA_OVERRIDES_AUTHORIZATION = 'Manage Metadata Overrides';

/** Strongly typed status union derived directly from the generated `MJMetadataOverrideEntity`. */
export type MetadataOverrideStatus = MJMetadataOverrideEntity['Status'];

/** Exhaustive list of canonical `MJ: Metadata Overrides` lifecycle status values. */
export const METADATA_OVERRIDE_STATUSES: readonly MetadataOverrideStatus[] = [
    'Active',
    'Conflict',
    'CoreChanged',
    'Disabled',
    'Invalid',
    'Orphaned',
] as const;

const canonicalStatusSet: ReadonlySet<string> = new Set<string>(METADATA_OVERRIDE_STATUSES);

/**
 * Returns `true` only when `status` is an exact, unpadded, canonical `MJ: Metadata Overrides`
 * status literal. Rejects case-folded or space-padded variants that SQL Server CI collations
 * would otherwise accept.
 */
export function IsCanonicalMetadataOverrideStatus(
    status: string | null | undefined,
): status is MetadataOverrideStatus {
    return typeof status === 'string' && canonicalStatusSet.has(status);
}

/**
 * Returns `true` when `user` is authorized to create, update, delete, or apply
 * `MJ: Metadata Overrides` records.
 *
 * - `Owner`-type users always hold this authority.
 * - Non-owner users must hold the `Manage Metadata Overrides` authorization (direct or inherited
 *   via ancestor authorizations through `AuthorizationEvaluator`).
 * - Fails closed (`false`) when `user` is absent or the authorization is not present in metadata.
 */
export function UserCanManageMetadataOverrides(
    user: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
): boolean {
    if (!user) {
        return false;
    }
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    const authorizations = provider?.Authorizations ?? [];
    const targetName = MANAGE_METADATA_OVERRIDES_AUTHORIZATION.toLowerCase();
    const grant = authorizations.find((a) => a.Name?.trim().toLowerCase() === targetName);
    if (!grant) {
        return false;
    }
    return new AuthorizationEvaluator().UserCanExecuteWithAncestors(grant, user, authorizations);
}
