export type CompanyIntegrationStorageMode = 'Shared' | 'Per Instance';

export const INSTANCE_CODE_COLUMN_NAME = '__mj_integration_InstanceCode';

const INSTANCE_CODE_RE = /^[a-z0-9][a-z0-9_]{0,31}$/;
const MAX_PG_IDENTIFIER_BYTES = 63; // PostgreSQL NAMEDATALEN (64) minus 1 null-terminator byte

/**
 * Returns true when `code` is a valid SQL-safe lowercase instance slug (1-32 chars, no `|`).
 */
export function IsValidInstanceCode(code: string | null | undefined): boolean {
    if (!code) return false;
    return INSTANCE_CODE_RE.test(code);
}

function trimUnderscores(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && value.charCodeAt(start) === 95) start++;
    while (end > start && value.charCodeAt(end - 1) === 95) end--;
    return value.slice(start, end);
}

/**
 * Derives a SQL-safe lowercase instance slug from a human-readable connection name.
 */
export function DeriveInstanceCodeSlug(name: string | null | undefined): string {
    const normalized = (name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const cleaned = trimUnderscores(trimUnderscores(normalized).slice(0, 32));
    return cleaned.length > 0 ? cleaned : 'default';
}

/**
 * Derives the database schema name for an integration connection based on storage mode.
 */
export function DeriveIntegrationSchemaName(
    integrationName: string | null | undefined,
    instanceCode?: string | null,
    storageMode: CompanyIntegrationStorageMode = 'Shared',
): string {
    const base = (integrationName || 'integration').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const slug = (instanceCode ?? '').trim().toLowerCase();
    if (storageMode === 'Per Instance' && slug.length > 0) {
        return `${base}_${slug}`;
    }
    return base;
}

export interface MultiInstanceValidationInput {
    IsNewRecord: boolean;
    IntegrationName: string;
    ConnectionName: string;
    InstanceCode: string | null | undefined;
    StorageMode: CompanyIntegrationStorageMode | string | null | undefined;
    PreviousInstanceCode: string | null | undefined;
    PreviousStorageMode: CompanyIntegrationStorageMode | string | null | undefined;
    SiblingInstanceCodes: readonly string[];
    MappedEntitySchemas: readonly string[];
    MappedEntitiesHaveInstanceCodePK: boolean;
}

export interface MultiInstanceValidationResult {
    Valid: boolean;
    ResolvedInstanceCode: string | null;
    ResolvedStorageMode: CompanyIntegrationStorageMode;
    Errors: string[];
}

function resolveUniqueSlug(baseSlug: string, takenLower: ReadonlySet<string>): string {
    if (!takenLower.has(baseSlug.toLowerCase())) {
        return baseSlug;
    }
    for (let i = 2; i < 1000; i++) {
        const suffix = `_${i}`;
        const candidate = `${baseSlug.slice(0, 32 - suffix.length)}${suffix}`;
        if (!takenLower.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return baseSlug;
}

/**
 * Validates and resolves `InstanceCode` and `StorageMode` for a CompanyIntegration save,
 * including immutability once mapped, PostgreSQL 63-byte schema length enforcement,
 * and in-place adoption for legacy NULL-code connections.
 */
export function ValidateCompanyIntegrationMultiInstance(
    input: MultiInstanceValidationInput,
): MultiInstanceValidationResult {
    const errors: string[] = [];
    const rawMode = (input.StorageMode ?? 'Shared') as string;
    if (rawMode !== 'Shared' && rawMode !== 'Per Instance') {
        return {
            Valid: false,
            ResolvedInstanceCode: input.InstanceCode ?? null,
            ResolvedStorageMode: 'Shared',
            Errors: [`StorageMode must be 'Shared' or 'Per Instance' (received '${rawMode}').`],
        };
    }
    const mode: CompanyIntegrationStorageMode = rawMode;
    const prevMode: CompanyIntegrationStorageMode =
        input.PreviousStorageMode === 'Per Instance' ? 'Per Instance' : 'Shared';

    const takenLower = new Set(
        input.SiblingInstanceCodes.filter(Boolean).map(c => c.toLowerCase()),
    );

    let resolvedCode: string | null =
        input.InstanceCode != null && input.InstanceCode.trim().length > 0
            ? input.InstanceCode.trim()
            : null;

    if (input.IsNewRecord && resolvedCode === null) {
        const preferred = takenLower.size === 0 ? 'default' : DeriveInstanceCodeSlug(input.ConnectionName);
        resolvedCode = resolveUniqueSlug(preferred, takenLower);
    }

    if (mode === 'Per Instance' && !resolvedCode) {
        errors.push("InstanceCode is required when StorageMode is 'Per Instance'.");
    }

    if (resolvedCode !== null && !IsValidInstanceCode(resolvedCode)) {
        errors.push(
            `InstanceCode '${resolvedCode}' must be 1-32 lowercase alphanumeric or underscore characters starting with a letter or digit.`,
        );
    }

    if (mode === 'Per Instance' && resolvedCode !== null) {
        const derivedSchema = DeriveIntegrationSchemaName(input.IntegrationName, resolvedCode, mode);
        if (derivedSchema.length > MAX_PG_IDENTIFIER_BYTES) {
            errors.push(
                `Derived schema name '${derivedSchema}' is ${derivedSchema.length} characters, exceeding PostgreSQL's ${MAX_PG_IDENTIFIER_BYTES}-byte identifier limit. Use a shorter InstanceCode.`,
            );
        }
    }

    if (resolvedCode !== null && takenLower.has(resolvedCode.toLowerCase())) {
        errors.push(
            `InstanceCode '${resolvedCode}' is already in use by another connection for integration '${input.IntegrationName}'.`,
        );
    }

    const prevCode =
        input.PreviousInstanceCode != null && input.PreviousInstanceCode.trim().length > 0
            ? input.PreviousInstanceCode.trim()
            : null;
    const hasMaps = input.MappedEntitySchemas.length > 0;

    if (!input.IsNewRecord && hasMaps) {
        const codeChanged = (resolvedCode ?? '') !== (prevCode ?? '');
        const modeChanged = mode !== prevMode;

        if (codeChanged || modeChanged) {
            if (prevCode !== null) {
                errors.push(
                    `InstanceCode and StorageMode cannot be changed after entity maps exist for this connection (current: ${prevCode}, ${prevMode}).`,
                );
            } else if (resolvedCode !== null) {
                // In-place adoption of a legacy connection (NULL -> code): allowed only when all
                // existing mapped entities already match the derived target schema and PK shape.
                const targetSchema = DeriveIntegrationSchemaName(input.IntegrationName, resolvedCode, mode).toLowerCase();
                const mismatched = input.MappedEntitySchemas.filter(s => s.toLowerCase() !== targetSchema);
                if (mismatched.length > 0) {
                    const unique = Array.from(new Set(mismatched)).join(', ');
                    errors.push(
                        `Cannot adopt connection as '${resolvedCode}' (${mode}): existing entity maps point to schema(s) [${unique}], expected '${targetSchema}'.`,
                    );
                } else if (mode === 'Shared' && !input.MappedEntitiesHaveInstanceCodePK) {
                    errors.push(
                        `Cannot adopt connection into Shared mode with InstanceCode '${resolvedCode}': existing mapped tables do not include '${INSTANCE_CODE_COLUMN_NAME}' in their primary key. Backfill the tables first or use 'Per Instance' mode.`,
                    );
                }
            }
        }
    }

    return {
        Valid: errors.length === 0,
        ResolvedInstanceCode: resolvedCode,
        ResolvedStorageMode: mode,
        Errors: errors,
    };
}
