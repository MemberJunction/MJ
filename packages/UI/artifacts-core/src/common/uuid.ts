/**
 * Pure L0 UUID comparison, normalization, and validation helpers.
 * Zero `@memberjunction/global` dependency so `@memberjunction/artifacts-core`
 * remains framework-free and MJ-runtime-free while handling case-insensitive
 * SQL Server (uppercase) and PostgreSQL (lowercase) UUIDs identically.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes a UUID string by trimming surrounding whitespace and lowercasing.
 * Returns an empty string for `null`/`undefined`.
 */
export function NormalizeUuid(value: string | null | undefined): string {
    if (value == null) {
        return '';
    }
    return String(value).trim().toLowerCase();
}

/**
 * Returns `true` when `value` is a syntactically valid 36-character hyphenated UUID.
 */
export function IsValidUuid(value: string | null | undefined): boolean {
    if (typeof value !== 'string') {
        return false;
    }
    return UUID_PATTERN.test(value.trim());
}

/**
 * Case-insensitive, trim-safe UUID equality check (mirrors `@memberjunction/global` `UUIDsEqual`).
 * Two `null`/`undefined` values compare equal; one nullish and one non-nullish compare unequal.
 */
export function UuidsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a == null || b == null) {
        return a == null && b == null;
    }
    return a.trim().toLowerCase() === b.trim().toLowerCase();
}
