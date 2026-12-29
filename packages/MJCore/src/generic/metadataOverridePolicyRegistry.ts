import type { EntityFieldInfo, EntityInfo } from './entityInfo';

/**
 * Server-registered target security validator (`ValidateEntityForMetadataOverride` +
 * `ValidateFieldForMetadataOverride`) so packages decoupled from `@memberjunction/core-entities-server`
 * (such as `@memberjunction/open-app-engine`) enforce the full Layer 1 + Layer 2 denylist +
 * Layer 3 field-exclusion policy during uninstall cleanup without taking a direct package dependency.
 */
export type MetadataOverrideTargetSecurityValidator = (
    entityInfo: EntityInfo,
    fieldInfo: EntityFieldInfo,
) => string | null;

let registeredTargetSecurityValidator: MetadataOverrideTargetSecurityValidator | null = null;

/** Registers (or clears when `null`) the server-side Metadata Override security policy validator. */
export function RegisterMetadataOverrideTargetValidator(
    validator: MetadataOverrideTargetSecurityValidator | null,
): void {
    registeredTargetSecurityValidator = validator;
}

/** Returns the currently registered server-side Metadata Override security policy validator, if any. */
export function GetRegisteredMetadataOverrideTargetValidator(): MetadataOverrideTargetSecurityValidator | null {
    return registeredTargetSecurityValidator;
}

/**
 * Validates that `(entityInfo, fieldInfo)` is allowed to be written during Metadata Override
 * restoration/cleanup:
 * 1. Layer 1: `entityInfo.AllowMetadataOverrides === true`.
 * 2. Universal field exclusions (PK, `__mj_*`, virtual, auto-increment, computed, `!AllowUpdateAPI`).
 * 3. Layer 2/3 server policy via `registeredTargetSecurityValidator` — **FAILS CLOSED** if no
 *    server policy validator is registered so denylisted entities or excluded fields can never
 *    silently slip through when server packages are not loaded.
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
    if (!registeredTargetSecurityValidator) {
        return `Metadata Override server security policy is not registered; refusing restore on '${entityInfo.Name}.${fieldInfo.Name}' (fail-closed).`;
    }
    return registeredTargetSecurityValidator(entityInfo, fieldInfo);
}
