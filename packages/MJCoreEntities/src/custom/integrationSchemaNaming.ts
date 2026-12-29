export type CompanyIntegrationStorageMode = 'Shared' | 'Per Instance';

export const INSTANCE_CODE_COLUMN_NAME = '__mj_integration_InstanceCode';

const INSTANCE_CODE_RE = /^[a-z0-9][a-z0-9_]{0,31}$/;

/**
 * Trims leading and trailing underscores using linear index scans (no regex backtracking).
 */
export function TrimUnderscores(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && value.charCodeAt(start) === 95) start++;
    while (end > start && value.charCodeAt(end - 1) === 95) end--;
    return value.slice(start, end);
}

/**
 * Returns true when `code` is a valid SQL-safe lowercase instance slug (1-32 chars,
 * starting and ending with a letter or digit, with no doubled underscores or `|`).
 */
export function IsValidInstanceCode(code: string | null | undefined): boolean {
    if (!code || code.length > 32) return false;
    if (!INSTANCE_CODE_RE.test(code)) return false;
    if (code.endsWith('_') || code.includes('__')) return false;
    return true;
}

/**
 * Derives a SQL-safe lowercase instance slug from a human-readable connection name.
 * Returns `fallback` (default `'default'`) when `name` yields no alphanumeric characters.
 */
export function DeriveInstanceCodeSlug(name: string | null | undefined, fallback = 'default'): string {
    const normalized = (name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const cleaned = TrimUnderscores(TrimUnderscores(normalized).slice(0, 32));
    return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Derives the target database schema name for an integration connection based on storage mode.
 * Shared mode uses `<base>`; `'Per Instance'` mode uses `<base>_<instanceCode>` when `instanceCode` is set.
 */
export function DeriveIntegrationSchemaName(
    integrationName: string | null | undefined,
    instanceCode?: string | null,
    storageMode?: CompanyIntegrationStorageMode | string | null,
): string {
    const base = (integrationName || 'integration').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const mode = (storageMode ?? 'Shared').trim();
    const slug = (instanceCode ?? '').trim().toLowerCase();
    if (mode === 'Per Instance' && slug.length > 0) {
        return `${base}_${slug}`;
    }
    return base;
}
