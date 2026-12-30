import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { ApolloEmploymentEntry, ApolloPersonMatch } from '../people/ApolloPeopleClient.js';
import type {
    AmbiguousMatchPolicy,
    CrossOrgMovePolicy,
    FieldMergePolicy,
    MultipleActiveEmployerPolicy,
    StoredPersonRecord,
} from './apollo-sync.types.js';

/** Normalized first and last name pair for candidate lookups. */
export interface NormalizedPersonName {
    FirstName: string;
    LastName: string;
}

/** Outcome of comparing an incoming vendor value against a stored field value under a merge policy. */
export interface FieldMergeDecision {
    Changed: boolean;
    NextValue: unknown;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates that a runtime value is a recognized {@link FieldMergePolicy}.
 * Throws immediately on invalid values instead of silently falling through to destructive overwrites.
 */
export function ValidateFieldMergePolicy(value: unknown, fieldLabel = 'FieldMergePolicy'): FieldMergePolicy {
    if (value === 'FillEmptyOnly' || value === 'OverwriteNonEmpty' || value === 'OverwriteAll') {
        return value;
    }
    throw new Error(
        `Invalid ${fieldLabel}: '${String(value)}'. Expected 'FillEmptyOnly', 'OverwriteNonEmpty', or 'OverwriteAll'.`,
    );
}

/** Validates that a runtime value is a recognized {@link AmbiguousMatchPolicy}. */
export function ValidateAmbiguousMatchPolicy(value: unknown, fieldLabel = 'AmbiguousNamePolicy'): AmbiguousMatchPolicy {
    if (value === 'HoldForReview' || value === 'CreateSeparateAndFlagReview') {
        return value;
    }
    throw new Error(
        `Invalid ${fieldLabel}: '${String(value)}'. Expected 'HoldForReview' or 'CreateSeparateAndFlagReview'.`,
    );
}

/** Validates that a runtime value is a recognized {@link CrossOrgMovePolicy}. */
export function ValidateCrossOrgMovePolicy(value: unknown, fieldLabel = 'CrossOrgPolicy'): CrossOrgMovePolicy {
    if (value === 'Move' || value === 'Skip' || value === 'HoldForReview') {
        return value;
    }
    throw new Error(`Invalid ${fieldLabel}: '${String(value)}'. Expected 'Move', 'Skip', or 'HoldForReview'.`);
}

/** Validates that a runtime value is a recognized {@link MultipleActiveEmployerPolicy}. */
export function ValidateMultipleActiveEmployerPolicy(
    value: unknown,
    fieldLabel = 'MultipleActiveEmployerPolicy',
): MultipleActiveEmployerPolicy {
    if (value === 'NeedsReview' || value === 'EndOtherActive' || value === 'KeepExisting') {
        return value;
    }
    throw new Error(
        `Invalid ${fieldLabel}: '${String(value)}'. Expected 'NeedsReview', 'EndOtherActive', or 'KeepExisting'.`,
    );
}

/**
 * Canonicalizes a LinkedIn personal profile URL to `/in/<slug>` (lowercase, percent-decoded,
 * stripped of scheme, subdomain, query string, fragment, trailing slashes, and subpaths).
 *
 * Returns null for blank strings, non-LinkedIn hosts, and non-person paths such as `/company/`
 * or `/school/`.
 */
export function NormalizeLinkedInURL(url: string | null | undefined): string | null {
    if (!url) return null;
    const trimmed = url.trim();
    if (!trimmed) return null;

    const pathname = extractLinkedInPathname(trimmed);
    if (!pathname) return null;

    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length < 2 || segments[0].toLowerCase() !== 'in') return null;

    const rawSlug = segments[1];
    const decodedSlug = safeDecodeURIComponent(rawSlug).trim().toLowerCase();
    if (!decodedSlug || decodedSlug.includes('/')) return null;

    return `/in/${decodedSlug}`;
}

function extractLinkedInPathname(trimmed: string): string | null {
    if (trimmed.startsWith('/')) {
        return trimmed.split(/[?#]/)[0];
    }
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
        parsed = new URL(withScheme);
    } catch {
        return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
        return null;
    }
    return parsed.pathname;
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** Trims, lowercases, and validates an email address. Returns null when blank or malformed. */
export function NormalizeEmail(email: string | null | undefined): string | null {
    if (!email) return null;
    const normalized = email.trim().toLowerCase();
    if (!normalized || /\s/.test(normalized)) return null;
    const atIndex = normalized.indexOf('@');
    if (atIndex <= 0 || atIndex !== normalized.lastIndexOf('@')) return null;
    const domain = normalized.slice(atIndex + 1);
    if (!domain || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return null;
    return normalized;
}

/**
 * Normalizes a person's first and last name by trimming, collapsing internal whitespace, and
 * lowercasing. Returns null if either name is missing.
 */
export function NormalizePersonName(
    firstName: string | null | undefined,
    lastName: string | null | undefined,
): NormalizedPersonName | null {
    const first = collapseWhitespace(firstName).toLowerCase();
    const last = collapseWhitespace(lastName).toLowerCase();
    if (!first || !last) return null;
    return { FirstName: first, LastName: last };
}

/** Normalizes a job title for case- and whitespace-insensitive comparison. */
export function NormalizeTitle(title: string | null | undefined): string {
    return collapseWhitespace(title).toLowerCase();
}

function collapseWhitespace(value: string | null | undefined): string {
    if (!value) return '';
    return value.trim().replace(/\s+/g, ' ');
}

/** Returns true when `value` is a standard RFC 4122 UUID string. */
export function IsUUIDString(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

/**
 * Produces a canonical map/set key for an entity primary key:
 *   - UUID strings normalize to lowercase (matching SQL Server vs PostgreSQL casing)
 *   - Numbers preserve numeric identity
 *   - Non-UUID strings preserve exact case (never collapsing case-sensitive string PKs)
 */
export function CanonicalRecordKey(key: string | number): string {
    if (typeof key === 'number') return `num:${key}`;
    const trimmed = key.trim();
    if (UUID_PATTERN.test(trimmed)) return `uuid:${trimmed.toLowerCase()}`;
    return `str:${trimmed}`;
}

/**
 * Metadata-safe comparison for entity primary keys:
 *   - Uses `UUIDsEqual` for UUID strings (case-insensitive across SQL Server / PostgreSQL)
 *   - Exact numeric equality for numbers
 *   - Exact case-sensitive equality for non-UUID string keys
 */
export function RecordKeysEqual(
    a: string | number | null | undefined,
    b: string | number | null | undefined,
): boolean {
    if (a == null && b == null) return true;
    if (a == null || b == null) return false;
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    if (typeof a === 'string' && typeof b === 'string') {
        if (IsUUIDString(a) && IsUUIDString(b)) {
            return UUIDsEqual(a, b);
        }
        return a.trim() === b.trim();
    }
    return false;
}

/** Returns true if `target` matches any key in `keys` via {@link RecordKeysEqual}. */
export function HasRecordKey(
    keys: ReadonlyArray<string | number>,
    target: string | number,
): boolean {
    for (const key of keys) {
        if (RecordKeysEqual(key, target)) return true;
    }
    return false;
}

/** Deduplicates stored person candidates by canonical `PersonID`, preserving first-seen order. */
export function DedupeStoredPeople(people: ReadonlyArray<StoredPersonRecord>): StoredPersonRecord[] {
    const seen = new Set<string>();
    const unique: StoredPersonRecord[] = [];
    for (const person of people) {
        const key = CanonicalRecordKey(person.PersonID);
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(person);
        }
    }
    return unique;
}

/**
 * Computes whether an incoming field value should overwrite a stored value under `policy`,
 * guaranteeing idempotent zero-diff behavior when normalized values already match.
 * Throws on any unrecognized policy rather than silently falling through to destructive overwrite.
 */
export function MergeFieldValue(
    currentValue: unknown,
    incomingValue: unknown,
    policy: FieldMergePolicy,
    normalizer?: (value: string) => string | null,
): FieldMergeDecision {
    const validatedPolicy = ValidateFieldMergePolicy(policy);
    const currentEmpty = isEmptyValue(currentValue);
    const incomingEmpty = isEmptyValue(incomingValue);

    if (validatedPolicy === 'FillEmptyOnly') {
        if (!currentEmpty || incomingEmpty) {
            return { Changed: false, NextValue: currentValue };
        }
        return { Changed: true, NextValue: incomingValue };
    }

    if (validatedPolicy === 'OverwriteNonEmpty') {
        if (incomingEmpty) {
            return { Changed: false, NextValue: currentValue };
        }
        if (valuesEquivalent(currentValue, incomingValue, normalizer)) {
            return { Changed: false, NextValue: currentValue };
        }
        return { Changed: true, NextValue: incomingValue };
    }

    // validatedPolicy === 'OverwriteAll'
    if (valuesEquivalent(currentValue, incomingValue, normalizer)) {
        return { Changed: false, NextValue: currentValue };
    }
    return { Changed: true, NextValue: incomingEmpty ? null : incomingValue };
}

function isEmptyValue(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return value.trim().length === 0;
    return false;
}

function valuesEquivalent(
    currentValue: unknown,
    incomingValue: unknown,
    normalizer?: (value: string) => string | null,
): boolean {
    if (isEmptyValue(currentValue) && isEmptyValue(incomingValue)) return true;
    if (currentValue instanceof Date && incomingValue instanceof Date) {
        return currentValue.getTime() === incomingValue.getTime();
    }
    if (typeof currentValue === 'string' && typeof incomingValue === 'string') {
        if (normalizer) {
            const normCurrent = normalizer(currentValue);
            const normIncoming = normalizer(incomingValue);
            if (normCurrent !== null && normIncoming !== null) {
                return normCurrent === normIncoming;
            }
        }
        return currentValue.trim() === incomingValue.trim();
    }
    return currentValue === incomingValue;
}

/**
 * Finds the current employment entry in an Apollo match that specifically corresponds to the
 * resolved target employer. Never falls back to an unrelated employer's current role so move dates
 * cannot be corrupted by concurrent board/advisory entries.
 */
export function ExtractCurrentEmploymentFromMatch(
    match: ApolloPersonMatch,
    targetOrgName?: string | null,
    targetOrgDomain?: string | null,
): ApolloEmploymentEntry | null {
    const currentEntries = match.Employment.filter((entry) => entry.IsCurrent);
    if (currentEntries.length === 0) return null;

    const explicitDomain = targetOrgDomain?.trim().toLowerCase() || null;
    const explicitName = targetOrgName?.trim().toLowerCase() || null;
    const responseDomain = match.Organization?.Domain?.trim().toLowerCase() || null;
    const responseName = match.Organization?.Name?.trim().toLowerCase() || null;
    const explicitDiffersFromResponse =
        (explicitDomain !== null && responseDomain !== null && explicitDomain !== responseDomain) ||
        (explicitName !== null && responseName !== null && explicitName !== responseName);

    // When the caller explicitly targeted an employer, prefer entries matching that target first.
    if (explicitDomain) {
        const byExplicitDomain = currentEntries.find(
            (entry) => entry.OrganizationDomain?.trim().toLowerCase() === explicitDomain,
        );
        if (byExplicitDomain) return byExplicitDomain;
    }
    if (explicitName) {
        const byExplicitName = currentEntries.find((entry) => entry.OrganizationName.trim().toLowerCase() === explicitName);
        if (byExplicitName) return byExplicitName;
    }
    if (explicitDiffersFromResponse) {
        return null;
    }

    const orgId = match.Organization?.ApolloOrganizationID?.trim() || null;
    if (orgId) {
        const byOrgId = currentEntries.find((entry) => entry.ApolloOrganizationID === orgId);
        if (byOrgId) return byOrgId;
    }

    if (responseDomain) {
        const byDomain = currentEntries.find(
            (entry) => entry.OrganizationDomain?.trim().toLowerCase() === responseDomain,
        );
        if (byDomain) return byDomain;
    }

    if (responseName) {
        const byOrgName = currentEntries.find((entry) => entry.OrganizationName.trim().toLowerCase() === responseName);
        if (byOrgName) return byOrgName;
    }

    // Only fall back when no target employer identifiers exist and there is a single unambiguous current role.
    if (!orgId && !explicitDomain && !explicitName && !responseDomain && !responseName && currentEntries.length === 1) {
        return currentEntries[0];
    }
    return null;
}

/**
 * Resolves the effective start/move date from the employer-matched Apollo current role, falling
 * back to `observedAt` when unavailable and clamping against `MinValidDate` so a prior relationship
 * can never be end-dated before it started.
 */
export function ResolveEffectiveMoveDate(
    match: ApolloPersonMatch,
    observedAt: Date,
    options?: {
        TargetOrgName?: string | null;
        TargetOrgDomain?: string | null;
        MinValidDate?: Date | null;
    },
): Date {
    const minValid = options?.MinValidDate ?? null;
    const current = ExtractCurrentEmploymentFromMatch(match, options?.TargetOrgName, options?.TargetOrgDomain);
    if (current?.StartDate) {
        const parsed = new Date(current.StartDate);
        if (!Number.isNaN(parsed.getTime())) {
            if (!minValid || parsed.getTime() >= minValid.getTime()) {
                return parsed;
            }
        }
    }
    if (minValid && observedAt.getTime() < minValid.getTime()) {
        return minValid;
    }
    return observedAt;
}

/** Escapes SQL string quotes and `LIKE` wildcards (`!`, `%`, `_`, `[`) for `ESCAPE '!'` predicates. */
export function EscapeLikeLiteral(value: string): string {
    const escapedLike = value.replace(/!/g, '!!').replace(/%/g, '!%').replace(/_/g, '!_').replace(/\[/g, '![');
    return EscapeSQLString(escapedLike);
}

/** Builds a cross-dialect case-insensitive trimmed equality SQL predicate (`LOWER(LTRIM(RTRIM([field]))) = '...'`). */
export function BuildCaseInsensitiveEqualsFilter(fieldName: string, lowerValue: string): string {
    return `LOWER(LTRIM(RTRIM([${fieldName}]))) = '${EscapeSQLString(lowerValue)}'`;
}

/**
 * Builds a whitespace-tolerant case-insensitive name prefilter so stored values with extra leading,
 * trailing, or internal whitespace still reach canonical TypeScript verification.
 */
export function BuildNormalizedNameFilter(fieldName: string, normalizedLowerName: string): string {
    const tokens = normalizedLowerName.split(' ').filter((t) => t.length > 0);
    if (tokens.length <= 1) {
        return BuildCaseInsensitiveEqualsFilter(fieldName, normalizedLowerName);
    }
    const pattern = tokens.map(EscapeLikeLiteral).join('%');
    return `LOWER(LTRIM(RTRIM([${fieldName}]))) LIKE '${pattern}' ESCAPE '!'`;
}

/**
 * Builds a LinkedIn URL candidate prefilter that captures both literal `/in/<slug>` URLs and
 * percent-encoded `/in/<encoded>` URLs before exact canonical TypeScript verification.
 */
export function BuildLinkedInPrefilter(fieldName: string, normalizedLinkedInPath: string): string {
    const slug = normalizedLinkedInPath.replace(/^\/in\//, '');
    return `(LOWER([${fieldName}]) LIKE '%/in/${EscapeLikeLiteral(slug)}%' ESCAPE '!' OR LOWER([${fieldName}]) LIKE '%/in/%!%%' ESCAPE '!')`;
}
