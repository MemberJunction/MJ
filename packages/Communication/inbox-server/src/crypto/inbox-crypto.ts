import { AllowedSemanticRelations, SemanticRelationEvidence, type SemanticSpanMetadataV1 } from '../registries/semantic-span-types.js';
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Length of prefix/suffix context captured in a W3C TextQuoteAnchor. */
const DEFAULT_CONTEXT_WINDOW_CHARS = 32; // balanced context length to disambiguate duplicate phrases after edits

/** Minimum match score required to accept a fuzzy re-anchored quote. */
const MIN_REANCHOR_CONFIDENCE = 0.5; // prevents silently snapping onto unrelated occurrences

/** Maximum penalty window when comparing context characters during re-anchoring. */
const MAX_SCORE_DIVISOR = 2; // normalizes prefix + suffix similarity into [0, 1]

/**
 * Normalized recipient descriptor used for internal/external classification
 * and TOCTOU-safe HMAC AudienceHash computation.
 */
export interface InboxRecipient {
  Name?: string;
  Address: string;
  /** Optional stable provider user identity (Entra OID / MJ UserID) bound into AudienceHash (R6-1). */
  ExternalUserID?: string;
  Role?: 'To' | 'CC' | 'BCC';
  IsExternal: boolean;
  Organization?: string;
}

/**
 * W3C-style TextQuoteAnchor paired with a keyed HMAC-SHA-256 digest of the
 * source canonical body so anchors survive message edits via {@link ReanchorTextQuote}.
 */
export interface TextQuoteAnchor {
  SemanticSpan?: SemanticSpanMetadataV1;
  Exact: string;
  Prefix: string;
  Suffix: string;
  StartOffset: number;
  EndOffset: number;
  CanonicalDigest: string;
}

/**
 * Result of verifying or re-anchoring a {@link TextQuoteAnchor} against text.
 */
export interface ReanchorResult {
  Matched: boolean;
  Reanchored: boolean;
  StartOffset: number;
  EndOffset: number;
  Confidence: number;
  DigestMatches: boolean;
}

/**
 * Compute a keyed HMAC-SHA-256 hex digest over normalized canonical text.
 * Never returns unkeyed hashes so digests cannot be correlated across tenants.
 */
export function ComputeCanonicalDigest(text: string, secret: string): string {
  const normalized = normalizeCanonicalText(text);
  return createHmac('sha256', secret).update(normalized, 'utf8').digest('hex');
}

/**
 * Validate and normalize an untrusted recipient payload at the service/action boundary.
 * Throws a descriptive error if the input is not an array, contains malformed entries,
 * or lacks a valid address. For email-shaped channels, addresses must contain a single `@`
 * with non-empty local and domain parts.
 */
export function ValidateAndNormalizeRecipients(
  raw: unknown,
  options?: { RequireEmailAddress?: boolean },
): InboxRecipient[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Recipients must be a non-empty array of recipient objects.');
  }
  const requireEmail = options?.RequireEmailAddress !== false;
  const normalized: InboxRecipient[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Recipient at index ${i} must be an object.`);
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.Address !== 'string' || !rec.Address.trim()) {
      throw new Error(`Recipient at index ${i} is missing a valid Address.`);
    }
    const address = rec.Address.trim();
    if (requireEmail && !isPlausibleEmailAddress(address)) {
      throw new Error(`Recipient at index ${i} has an invalid email address '${address}'.`);
    }
    const role = normalizeRecipientRole(rec.Role);
    normalized.push({
      Address: address,
      Name: typeof rec.Name === 'string' && rec.Name.trim() ? rec.Name.trim() : undefined,
      ...(typeof rec.ExternalUserID === 'string' && rec.ExternalUserID.trim()
        ? { ExternalUserID: rec.ExternalUserID.trim() }
        : {}),
      Role: role,
      // Never allow client-supplied IsExternal:false to downgrade classification;
      // server-side classifyRecipients re-derives external status from Org InternalDomains.
      IsExternal: rec.IsExternal === true,
      Organization:
        typeof rec.Organization === 'string' && rec.Organization.trim()
          ? rec.Organization.trim()
          : undefined,
    });
  }

  return normalized;
}

function isPlausibleEmailAddress(address: string): boolean {
  if (/\s/.test(address)) {
    return false;
  }
  const atIndex = address.indexOf('@');
  if (atIndex <= 0 || atIndex !== address.lastIndexOf('@')) {
    return false;
  }
  const domain = address.slice(atIndex + 1);
  return domain.length >= 3 && domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}

function normalizeRecipientRole(raw: unknown): InboxRecipient['Role'] {
  if (typeof raw !== 'string') {
    return 'To';
  }
  switch (raw.trim().toLowerCase()) {
    case 'cc':
      return 'CC';
    case 'bcc':
      return 'BCC';
    default:
      return 'To';
  }
}

/**
 * Normalize text consistently before digesting or anchoring.
 */
export function NormalizeCanonicalText(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function normalizeCanonicalText(text: string): string {
  return NormalizeCanonicalText(text);
}

/**
 * Compute a deterministic, order-independent keyed HMAC-SHA-256 over the
 * normalized recipient set. Verified at send time to prevent TOCTOU escalation
 * to external recipients after user acknowledgment.
 */
export function ComputeAudienceHash(
  recipients: ReadonlyArray<InboxRecipient>,
  secret: string,
): string {
  const canonical = recipients
    .map((r) => {
      const role = (r.Role ?? 'To').toLowerCase();
      const addr = r.Address.trim().toLowerCase();
      const extId = typeof r.ExternalUserID === 'string' ? r.ExternalUserID.trim().toLowerCase() : '';
      const extPart = extId ? `:${extId}` : '';
      return `${role}:${addr}${extPart}:${r.IsExternal ? '1' : '0'}`;
    })
    .sort()
    .join('|');
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

/**
 * Constant-time verification of a previously issued AudienceHash against the
 * live recipient set resolved immediately before dispatch.
 */
export function VerifyAudienceHash(
  recipients: ReadonlyArray<InboxRecipient>,
  expectedHash: string,
  secret: string,
): boolean {
  if (typeof expectedHash !== 'string' || !expectedHash) {
    return false;
  }
  const actualHash = ComputeAudienceHash(recipients, secret);
  return constantTimeHexEqual(actualHash, expectedHash);
}

/**
 * Constant-time comparison for equal-length hex digests.
 */
function constantTimeHexEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Create a keyed {@link TextQuoteAnchor} for a character range inside `fullText`.
 */
export function CreateTextQuoteAnchor(
  fullText: string,
  startOffset: number,
  endOffset: number,
  secret: string,
  contextChars: number = DEFAULT_CONTEXT_WINDOW_CHARS,
): TextQuoteAnchor {
  const normalized = normalizeCanonicalText(fullText);
  const clampedStart = Math.max(0, Math.min(startOffset, normalized.length));
  const clampedEnd = Math.max(clampedStart, Math.min(endOffset, normalized.length));
  const prefixStart = Math.max(0, clampedStart - contextChars);
  const suffixEnd = Math.min(normalized.length, clampedEnd + contextChars);

  return {
    Exact: normalized.slice(clampedStart, clampedEnd),
    Prefix: normalized.slice(prefixStart, clampedStart),
    Suffix: normalized.slice(clampedEnd, suffixEnd),
    StartOffset: clampedStart,
    EndOffset: clampedEnd,
    CanonicalDigest: ComputeCanonicalDigest(normalized, secret),
  };
}

/**
 * Verify whether an anchor still matches the exact original text and digest.
 */
export function VerifyTextQuoteAnchor(
  anchor: TextQuoteAnchor,
  currentText: string,
  secret: string,
): boolean {
  const normalized = normalizeCanonicalText(currentText);
  const digest = ComputeCanonicalDigest(normalized, secret);
  if (!constantTimeHexEqual(digest, anchor.CanonicalDigest)) {
    return false;
  }
  return normalized.slice(anchor.StartOffset, anchor.EndOffset) === anchor.Exact;
}

/**
 * Locate and re-anchor a {@link TextQuoteAnchor} against possibly edited text.
 * Uses exact fast-path when the canonical digest is unchanged, then scores all
 * exact and case-insensitive occurrences by prefix/suffix similarity.
 */
export function ReanchorTextQuote(
  anchor: TextQuoteAnchor,
  updatedText: string,
  secret: string,
): ReanchorResult {
  const normalized = normalizeCanonicalText(updatedText);
  const digestMatches = constantTimeHexEqual(ComputeCanonicalDigest(normalized, secret), anchor.CanonicalDigest);

  if (digestMatches && normalized.slice(anchor.StartOffset, anchor.EndOffset) === anchor.Exact) {
    return {
      Matched: true,
      Reanchored: false,
      StartOffset: anchor.StartOffset,
      EndOffset: anchor.EndOffset,
      Confidence: 1,
      DigestMatches: true,
    };
  }

  if (!anchor.Exact) {
    return unmatchedResult(digestMatches);
  }

  const exactCandidates = findAllOccurrences(normalized, anchor.Exact);
  if (exactCandidates.length > 0) {
    return pickBestCandidate(normalized, anchor, exactCandidates, 1, digestMatches);
  }

  const lowerText = normalized.toLowerCase();
  const lowerExact = anchor.Exact.toLowerCase();
  const ciCandidates = findAllOccurrences(lowerText, lowerExact);
  if (ciCandidates.length > 0) {
    return pickBestCandidate(normalized, anchor, ciCandidates, 0.9, digestMatches);
  }

  return unmatchedResult(digestMatches);
}

function unmatchedResult(digestMatches: boolean): ReanchorResult {
  return {
    Matched: false,
    Reanchored: false,
    StartOffset: -1,
    EndOffset: -1,
    Confidence: 0,
    DigestMatches: digestMatches,
  };
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const indices: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found === -1) {
      break;
    }
    indices.push(found);
    cursor = found + 1;
  }
  return indices;
}

function pickBestCandidate(
  text: string,
  anchor: TextQuoteAnchor,
  starts: ReadonlyArray<number>,
  baseScore: number,
  digestMatches: boolean,
): ReanchorResult {
  let bestStart = starts[0];
  let bestScore = -1;

  for (const start of starts) {
    const end = start + anchor.Exact.length;
    const prefixScore = scoreSuffixAlignment(text.slice(Math.max(0, start - anchor.Prefix.length), start), anchor.Prefix);
    const suffixScore = scorePrefixAlignment(text.slice(end, end + anchor.Suffix.length), anchor.Suffix);
    const combined = ((prefixScore + suffixScore) / MAX_SCORE_DIVISOR) * baseScore;
    if (combined > bestScore) {
      bestScore = combined;
      bestStart = start;
    }
  }

  if (bestScore < MIN_REANCHOR_CONFIDENCE && starts.length > 1) {
    return unmatchedResult(digestMatches);
  }

  const effectiveScore = starts.length === 1 ? Math.max(bestScore, baseScore * 0.75) : bestScore;
  return {
    Matched: true,
    Reanchored: bestStart !== anchor.StartOffset || !digestMatches,
    StartOffset: bestStart,
    EndOffset: bestStart + anchor.Exact.length,
    Confidence: Number(Math.min(1, effectiveScore).toFixed(4)),
    DigestMatches: digestMatches,
  };
}

function scoreSuffixAlignment(actual: string, expected: string): number {
  if (!expected) {
    return 1;
  }
  const len = Math.min(actual.length, expected.length);
  if (len === 0) {
    return 0;
  }
  let matches = 0;
  for (let i = 1; i <= len; i++) {
    if (actual[actual.length - i] === expected[expected.length - i]) {
      matches++;
    }
  }
  return matches / expected.length;
}

function scorePrefixAlignment(actual: string, expected: string): number {
  if (!expected) {
    return 1;
  }
  const len = Math.min(actual.length, expected.length);
  if (len === 0) {
    return 0;
  }
  let matches = 0;
  for (let i = 0; i < len; i++) {
    if (actual[i] === expected[i]) {
      matches++;
    }
  }
  return matches / expected.length;
}

/**
 * Seal an opaque browser/agent key (e.g. AccountKey, ThreadKey, MessageKey)
 * using HMAC-SHA-256 so internal IDs are never exposed without server validation.
 */
export function SealOpaqueKey(prefix: string, rawId: string, secret: string): string {
  const payload = Buffer.from(`${prefix}:${rawId}`, 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Verify and unseal an opaque key produced by {@link SealOpaqueKey}.
 * Returns null if the signature is invalid or prefix does not match.
 */
export function UnsealOpaqueKey(prefix: string, token: string, secret: string): string | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  if (!constantTimeHexEqual(sig, expectedSig)) {
    return null;
  }
  const decoded = Buffer.from(payload, 'base64url').toString('utf8');
  const expectedPrefix = `${prefix}:`;
  if (!decoded.startsWith(expectedPrefix)) {
    return null;
  }
  return decoded.slice(expectedPrefix.length);
}

function isMember<T extends string>(value: unknown, choices: readonly T[]): value is T {
  return typeof value === 'string' && choices.some(choice => choice === value);
}

/** Only project known V1 fields. The body HMAC does not authenticate arbitrary selector metadata. */
export function ParseSemanticSpanMetadata(raw: unknown): SemanticSpanMetadataV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { Version, TargetKind, RelationType, EvidenceKind, Rationale, SourceLanes } = raw as Record<string, unknown>;
  if (Version !== 1 ||
      !isMember(TargetKind, ['CanonConcept', 'SharedGraphConcept', 'EntityRecord', 'Artifact', 'TrackedFile',
        'ExternalStorageFile', 'PersonalMemory', 'OwnPrivateItem']) ||
      !isMember(RelationType, AllowedSemanticRelations(TargetKind)) ||
      EvidenceKind !== SemanticRelationEvidence[RelationType].EvidenceKind) return null;
  const result: SemanticSpanMetadataV1 = { Version, TargetKind, RelationType, EvidenceKind: SemanticRelationEvidence[RelationType].EvidenceKind };
  if (Rationale !== undefined && Rationale !== null && (typeof Rationale !== 'string' || /[\r\n<>]/u.test(Rationale))) return null;
  const lanes = SourceLanes === undefined ? undefined : parseSourceLanes(SourceLanes);
  if (lanes === null) return null;
  return {
    ...result,
    ...(Rationale !== undefined ? { Rationale: typeof Rationale === 'string' ? Rationale : null } : {}),
    ...(lanes ? { SourceLanes: lanes } : {}),
  };
}

function parseSourceLanes(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const lanes: string[] = [];
  for (const lane of value) {
    if (!isMember(lane, ['Vector', 'FullText', 'Entity', 'Storage', 'Graph', 'PersonalGraph', 'ContributorPrivate'])) return null;
    lanes.push(lane);
  }
  return lanes;
}
