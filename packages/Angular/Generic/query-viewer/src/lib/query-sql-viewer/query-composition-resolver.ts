import { MJQueryEntityExtended } from '@memberjunction/core-entities';

function stripOuterSlashes(value: string): string {
    const trimmed = value.trim();
    let start = 0;
    let end = trimmed.length;
    while (start < end && trimmed.charCodeAt(start) === 47) {
        start++;
    }
    while (end > start && trimmed.charCodeAt(end - 1) === 47) {
        end--;
    }
    return trimmed.slice(start, end);
}

/**
 * Normalizes a composition reference string by stripping any trailing parameter list
 * (e.g. `"Common/Common: Party Lookup Organizations(Term=a)"` -> `"Common/Common: Party Lookup Organizations"`).
 */
export function NormalizeCompositionPath(rawPath: string): string {
    const trimmed = rawPath?.trim() ?? '';
    if (!trimmed) {
        return '';
    }
    const parenIdx = trimmed.indexOf('(');
    const withoutParams = parenIdx >= 0 ? trimmed.substring(0, parenIdx) : trimmed;
    return stripOuterSlashes(withoutParams);
}

/**
 * Resolves an `MJ: Queries` record from a `{{query:"..."}}` composition path
 * (including parameterized invocations like `Category/Query Name(Param=Val)`).
 *
 * Resolution order:
 * 1. Exact case-insensitive match on both `Name` and full `CategoryPath`.
 * 2. Case-insensitive match on `Name` where `CategoryPath` ends with the provided category suffix.
 * 3. Case-insensitive match on `Name` alone.
 */
export function ResolveQueryByCompositionPath(
    rawPath: string,
    queries: readonly MJQueryEntityExtended[]
): MJQueryEntityExtended | null {
    const normalized = NormalizeCompositionPath(rawPath);
    if (!normalized || !queries || queries.length === 0) {
        return null;
    }

    const segments = normalized
        .split('/')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    if (segments.length === 0) {
        return null;
    }

    const queryNameLower = segments[segments.length - 1].toLowerCase();
    const expectedCategoryLower = segments.slice(0, -1).join('/').toLowerCase();

    if (expectedCategoryLower.length > 0) {
        const exactMatch = queries.find((q) => {
            if (q.Name.trim().toLowerCase() !== queryNameLower) {
                return false;
            }
            const catPath = stripOuterSlashes(q.CategoryPath || q.Category || '').toLowerCase();
            return catPath === expectedCategoryLower;
        });
        if (exactMatch) {
            return exactMatch;
        }

        const suffixMatch = queries.find((q) => {
            if (q.Name.trim().toLowerCase() !== queryNameLower) {
                return false;
            }
            const catPath = stripOuterSlashes(q.CategoryPath || q.Category || '').toLowerCase();
            return catPath.endsWith(`/${expectedCategoryLower}`) || catPath === expectedCategoryLower;
        });
        if (suffixMatch) {
            return suffixMatch;
        }
    }

    return queries.find((q) => q.Name.trim().toLowerCase() === queryNameLower) ?? null;
}
