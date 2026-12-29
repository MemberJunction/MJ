import type { ParsedCarryoverTokenParts, SplitTestSubjectRef } from './types';

/** Default URL query parameter carrying cross-channel split test group tokens. */
export const SPLIT_TEST_CARRYOVER_QUERY_PARAM = 'mj_stg';

const UUID_RECORD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CASE_HASH_SEPARATOR = '~';
const MAX_RECORD_ID_PREFIX_LEN = 160; // Leaves room for prefix + EntityID UUID + 16-char hex digest inside SQL nvarchar(255)
const FNV1A_SEED_A = 0x811c9dc5; // 32-bit FNV-1a offset basis for primary case-sensitive digest half
const FNV1A_SEED_B = 0x9e3779b9; // Independent golden-ratio seed for secondary 32-bit digest half
const FNV1A_PRIME_A = 0x01000193; // Standard 32-bit FNV-1a prime (16777619)
const FNV1A_PRIME_B = 0x85ebca6b; // Independent mixing prime for secondary 32-bit lane

function computeCaseSensitiveHex64(value: string): string {
  let h1 = FNV1A_SEED_A;
  let h2 = FNV1A_SEED_B;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, FNV1A_PRIME_A) >>> 0;
    h2 ^= code + i;
    h2 = Math.imul(h2, FNV1A_PRIME_B) >>> 0;
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 16;
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function canonicalizeRecordIdSegment(recordId: string): string {
  if (UUID_RECORD_ID_PATTERN.test(recordId)) {
    return recordId.toLowerCase();
  }
  const lowered = recordId.toLowerCase();
  if (
    recordId === lowered &&
    !recordId.includes(CASE_HASH_SEPARATOR) &&
    recordId.length <= MAX_RECORD_ID_PREFIX_LEN
  ) {
    return recordId;
  }
  const prefix = lowered.length > MAX_RECORD_ID_PREFIX_LEN
    ? lowered.slice(0, MAX_RECORD_ID_PREFIX_LEN)
    : lowered;
  return `${prefix}${CASE_HASH_SEPARATOR}${computeCaseSensitiveHex64(recordId)}`;
}

/**
 * Formats a collation-independent, always-lowercase canonical deduplication key matching
 * `SplitTestAssignment.SubjectKey` across both case-insensitive (SQL Server) and
 * case-sensitive (PostgreSQL) database collations.
 *
 * Format:
 * - Visitor: `v:<visitorId>` (lowercased)
 * - Principal: `p:<entityId>:<canonicalRecordId>`
 * - User: `u:<entityId>:<canonicalRecordId>` (when `EntityID` is supplied) or `u:<canonicalRecordId>`
 *
 * UUID-shaped `RecordID` values are lowercased directly. All-lowercase non-UUID keys without `~`
 * are preserved as-is; mixed/uppercase (or `~`-containing / long) non-UUID keys are lowercased and
 * suffixed with `~<16-hex-digest>` computed over the exact-case `RecordID` so keys differing only
 * by letter case never collide under case-insensitive SQL unique indexes.
 */
export function FormatCanonicalSubjectKey(subject: SplitTestSubjectRef): string {
  switch (subject.SubjectKind) {
    case 'Visitor': {
      const visitorId = subject.VisitorID?.trim();
      if (!visitorId) {
        throw new Error('Visitor subject requires a non-empty VisitorID.');
      }
      return `v:${visitorId.toLowerCase()}`;
    }
    case 'Principal': {
      const entityId = subject.EntityID?.trim();
      const recordId = subject.RecordID?.trim();
      if (!entityId || !recordId) {
        throw new Error('Principal subject requires non-empty EntityID and RecordID.');
      }
      return `p:${entityId.toLowerCase()}:${canonicalizeRecordIdSegment(recordId)}`;
    }
    case 'User': {
      const recordId = subject.RecordID?.trim();
      if (!recordId) {
        throw new Error('User subject requires a non-empty RecordID.');
      }
      const entityId = subject.EntityID?.trim();
      const canonicalRecordId = canonicalizeRecordIdSegment(recordId);
      return entityId ? `u:${entityId.toLowerCase()}:${canonicalRecordId}` : `u:${canonicalRecordId}`;
    }
    default: {
      const exhaustive: never = subject.SubjectKind;
      throw new Error(`Unsupported SubjectKind: ${String(exhaustive)}`);
    }
  }
}

/**
 * Parses the three colon-separated segments of `<groupId>:<variantKey>:<sig>`
 * without performing cryptographic verification.
 */
export function ParseCarryoverTokenParts(token: string | null | undefined): ParsedCarryoverTokenParts | null {
  if (typeof token !== 'string') {
    return null;
  }
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parts = trimmed.split(':');
  if (parts.length !== 3) {
    return null;
  }
  const [groupId, variantKey, signature] = parts;
  if (!groupId || !variantKey || !signature) {
    return null;
  }
  return {
    GroupID: groupId,
    VariantKey: variantKey,
    Signature: signature,
  };
}

const URL_SCHEME_PREFIX_PATTERN = /^([a-zA-Z][a-zA-Z\d+\-.]*):/;
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\//i;
const TEMPLATE_PLACEHOLDER_PREFIX_PATTERN = /^(?:\{\{|\{%|<%|\$\{)/;

function appendParamToRelativeUrl(relativeUrl: string, paramName: string, token: string): string {
  const hashIndex = relativeUrl.indexOf('#');
  const beforeHash = hashIndex >= 0 ? relativeUrl.slice(0, hashIndex) : relativeUrl;
  const hash = hashIndex >= 0 ? relativeUrl.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const searchPart = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  const params = new URLSearchParams(searchPart);
  params.set(paramName, token);
  return `${pathPart}?${params.toString()}${hash}`;
}

/**
 * Appends or updates the `?mj_stg=<token>` query parameter on an HTTP(S),
 * protocol-relative (`//host/...`), or relative URL while preserving existing
 * query parameters, fragments, and `./`/`../` prefixes.
 *
 * Non-HTTP(S) schemes (e.g. `mailto:`, `tel:`, `sms:`, `javascript:`, `data:`),
 * pure `#fragment` links, template placeholders (`{{...}}`), and unparseable
 * strings are returned unchanged without throwing.
 */
export function AppendCarryoverTokenToURL(
  url: string,
  token: string,
  paramName: string = SPLIT_TEST_CARRYOVER_QUERY_PARAM,
): string {
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#') || TEMPLATE_PLACEHOLDER_PREFIX_PATTERN.test(trimmed)) {
    return url;
  }

  if (trimmed.startsWith('//')) {
    if (trimmed.startsWith('///')) {
      return url;
    }
    try {
      const parsed = new URL(`https:${trimmed}`);
      if (!parsed.host) {
        return url;
      }
      parsed.searchParams.set(paramName, token);
      return parsed.toString().replace(/^https:/i, '');
    } catch {
      return url;
    }
  }

  const schemeMatch = URL_SCHEME_PREFIX_PATTERN.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if ((scheme !== 'http' && scheme !== 'https') || !ABSOLUTE_HTTP_URL_PATTERN.test(trimmed)) {
      return url;
    }
    try {
      const parsed = new URL(trimmed);
      parsed.searchParams.set(paramName, token);
      return parsed.toString();
    } catch {
      return url;
    }
  }

  return appendParamToRelativeUrl(trimmed, paramName, token);
}

/**
 * Extracts the raw carryover token from an HTTP(S), protocol-relative (`//host/...`),
 * relative URL, or query string.
 */
export function ExtractCarryoverTokenFromURL(
  urlOrQuery: string | null | undefined,
  paramName: string = SPLIT_TEST_CARRYOVER_QUERY_PARAM,
): string | null {
  if (!urlOrQuery || typeof urlOrQuery !== 'string') {
    return null;
  }
  const trimmed = urlOrQuery.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#') || TEMPLATE_PLACEHOLDER_PREFIX_PATTERN.test(trimmed)) {
    return null;
  }
  try {
    if (trimmed.startsWith('?')) {
      const params = new URLSearchParams(trimmed);
      const val = params.get(paramName);
      return val && val.trim().length > 0 ? val.trim() : null;
    }
    if (trimmed.startsWith('//')) {
      if (trimmed.startsWith('///')) {
        return null;
      }
      const parsed = new URL(`https:${trimmed}`);
      const val = parsed.searchParams.get(paramName);
      return val && val.trim().length > 0 ? val.trim() : null;
    }
    const schemeMatch = URL_SCHEME_PREFIX_PATTERN.exec(trimmed);
    if (schemeMatch) {
      const scheme = schemeMatch[1].toLowerCase();
      if ((scheme !== 'http' && scheme !== 'https') || !ABSOLUTE_HTTP_URL_PATTERN.test(trimmed)) {
        return null;
      }
      const parsed = new URL(trimmed);
      const val = parsed.searchParams.get(paramName);
      return val && val.trim().length > 0 ? val.trim() : null;
    }
    const parsed = new URL(trimmed, 'https://mj-relative.invalid');
    const val = parsed.searchParams.get(paramName);
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}
