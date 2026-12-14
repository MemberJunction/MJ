import type { ParsedCarryoverTokenParts, SplitTestSubjectRef } from './types';

/** Default URL query parameter carrying cross-channel split test group tokens. */
export const SPLIT_TEST_CARRYOVER_QUERY_PARAM = 'mj_stg';

const UUID_RECORD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canonicalizeRecordIdSegment(recordId: string): string {
  return UUID_RECORD_ID_PATTERN.test(recordId) ? recordId.toLowerCase() : recordId;
}

/**
 * Formats a canonical deduplication key matching `SplitTestAssignment.SubjectKey`.
 *
 * Format:
 * - Visitor: `v:<visitorId>` (lowercased)
 * - Principal: `p:<entityId>:<recordId>` (`entityId` lowercased; UUID-shaped `recordId` lowercased, non-UUID case-preserved)
 * - User: `u:<entityId>:<recordId>` (when `EntityID` is supplied) or `u:<recordId>` (UUID-shaped `recordId` lowercased, non-UUID case-preserved)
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

/**
 * Appends or updates the `?mj_stg=<token>` query parameter on an absolute or
 * relative URL while preserving existing query parameters and fragments.
 */
export function AppendCarryoverTokenToURL(
  url: string,
  token: string,
  paramName: string = SPLIT_TEST_CARRYOVER_QUERY_PARAM,
): string {
  const isAbsolute = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(url);
  const parsed = isAbsolute ? new URL(url) : new URL(url, 'https://mj-relative.invalid');
  parsed.searchParams.set(paramName, token);
  if (isAbsolute) {
    return parsed.toString();
  }
  const pathWithQuery = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return url.startsWith('/') ? pathWithQuery : pathWithQuery.replace(/^\//, '');
}

/**
 * Extracts the raw carryover token from a URL or query string.
 */
export function ExtractCarryoverTokenFromURL(
  urlOrQuery: string | null | undefined,
  paramName: string = SPLIT_TEST_CARRYOVER_QUERY_PARAM,
): string | null {
  if (!urlOrQuery || typeof urlOrQuery !== 'string') {
    return null;
  }
  const trimmed = urlOrQuery.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    if (trimmed.startsWith('?')) {
      const params = new URLSearchParams(trimmed);
      const val = params.get(paramName);
      return val && val.trim().length > 0 ? val.trim() : null;
    }
    const isAbsolute = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed);
    const parsed = isAbsolute ? new URL(trimmed) : new URL(trimmed, 'https://mj-relative.invalid');
    const val = parsed.searchParams.get(paramName);
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}
