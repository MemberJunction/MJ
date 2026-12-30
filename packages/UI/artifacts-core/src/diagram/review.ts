/**
 * Pure L0 typed `DocBlock` anchor encoding/decoding and structural review suggestion
 * normalization for Diagram and Workflow artifacts (§2.6).
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 * Encodes anchors as escaped, length-prefixed `domain/page/kind/element` tuples within
 * the 255-character `DocBlock` column limit, falling back to a deterministic digest plus
 * full canonical identity metadata for verification when an anchor exceeds 255 characters.
 */

import type { DiagramAnchor, DiagramPoint } from '@memberjunction/diagram-core';
import {
    NormalizeArtifactSuggestionStatus,
    type ArtifactSuggestionAnchor,
    type ArtifactSuggestionRecord,
    type ArtifactSuggestionStatus,
} from '../docs/artifact-suggestion-normalizer.util.js';

/** Maximum character length permitted by the `MJ: Conversations` `DocBlock` anchor column (§2.6). */
export const MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH = 255; // Matches CE/generated/entities/__mj.ts 68477-68490 DocBlock limit.
/** Maximum characters stored for an anchor's safe display quote (§2.6). */
export const MAX_DIAGRAM_ANCHOR_QUOTE_CHARS = 200; // Bounds quoted text in conversation headers.
const DIGEST_PREFIX = 'dig:';
const COORD_PRECISION = 100; // Two-decimal precision for deterministic canvas anchor coordinates.

/** Visual review domains supported by Diagram and Workflow review rails (§2.6). */
export type DiagramReviewDomain = 'diagram' | 'workflow';

/** Typed comment/suggestion anchor targeting a diagram element or canvas coordinate (§2.6). */
export interface DiagramCommentAnchor {
    Domain: DiagramReviewDomain;
    Anchor: DiagramAnchor;
}

/** Encoded `DocBlock` key + canonical metadata for equality verification on long anchors (§2.6). */
export interface EncodedDiagramAnchor {
    /** Fits within 255 chars for persistence in `DocBlock`. */
    AnchorKey: string;
    /** `true` when the canonical tuple exceeded 255 chars and was represented via digest. */
    IsDigest: boolean;
    /** Full length-prefixed canonical tuple stored in authorized metadata for equality verification. */
    CanonicalIdentity: string;
    Domain: DiagramReviewDomain;
    Anchor: DiagramAnchor;
}

/** Typed structural/visual suggestion slice carried inside `ArtifactSuggestionRecord` (§2.6). */
export interface DiagramSuggestionSlicePayload {
    Domain: DiagramReviewDomain;
    PageID: string;
    ExpectedTargetHash: string;
    OperationKind: string;
    AffectedElementIDs: readonly string[];
    Elements: ReadonlyArray<Record<string, unknown>>;
}

/** Normalized Diagram/Workflow review suggestion item for Studio & Workflow review rails (§2.6). */
export interface NormalizedDiagramSuggestion {
    SuggestionID: string;
    Domain: DiagramReviewDomain;
    ArtifactID?: string;
    Anchor: DiagramAnchor;
    AnchorKey: string;
    OriginalSlice: string;
    ProposedReplacement: string;
    ExpectedTargetHash?: string;
    OperationKind?: string;
    Rationale: string;
    AuthorName: string;
    AuthorUserID?: string;
    CreatedAt: string;
    Status: ArtifactSuggestionStatus;
    ReviewedByUserID?: string;
    ReviewedAt?: string;
    ReviewComment?: string;
}

const DISALLOWED_SLICE_FIELDS: ReadonlySet<string> = new Set([
    'PromptText', 'ActionInputMapping', 'ActionOutputMapping', 'StepsByID', 'PathsByID',
    'TriggersByID', 'Notifications', 'FixtureRefsByStepID', 'ResolvedValue', 'MetricValue',
    'Rows', 'RawQuery', 'Sql', 'SQL',
]);

const r2 = (n: number): number => Math.round(n * COORD_PRECISION) / COORD_PRECISION;

function lengthPrefix(value: string): string {
    return `${value.length}:${value}`;
}

function parseLengthPrefixedParts(raw: string, expectedCount: number): string[] | null {
    const parts: string[] = [];
    let cursor = 0;
    for (let k = 0; k < expectedCount; k++) {
        if (k > 0) {
            if (raw[cursor] !== '/') return null;
            cursor++;
        }
        const colon = raw.indexOf(':', cursor);
        if (colon < 0) return null;
        const lenStr = raw.slice(cursor, colon);
        if (!/^\d+$/.test(lenStr)) return null;
        const len = Number.parseInt(lenStr, 10);
        const start = colon + 1;
        const end = start + len;
        if (!Number.isFinite(len) || len < 0 || end > raw.length) return null;
        parts.push(raw.slice(start, end));
        cursor = end;
    }
    return cursor === raw.length ? parts : null;
}

/** Pure deterministic FNV-1a 64-bit / dual-32-bit hex digest (zero Node/browser crypto dependency). */
function computeDeterministicHexDigest(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    let h3 = 0x9e3779b9;
    let h4 = 0x85ebca6b;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
        h3 = Math.imul(h3 ^ (ch ^ (i << 3)), 0xc2b2ae35) >>> 0;
        h4 = Math.imul(h4 ^ ((ch << 5) | (i & 0xff)), 0x27d4eb2d) >>> 0;
    }
    return [h1, h2, h3, h4].map((v) => v.toString(16).padStart(8, '0')).join('');
}

function normalizeAnchor(anchor: DiagramAnchor): DiagramAnchor | null {
    if (!anchor || typeof anchor !== 'object') return null;
    const pageId = typeof anchor.PageID === 'string' ? anchor.PageID.trim() : '';
    if (!pageId) return null;
    if (anchor.Kind === 'canvas') {
        const pt: DiagramPoint | undefined = anchor.Point;
        if (!pt || typeof pt.X !== 'number' || !Number.isFinite(pt.X) || typeof pt.Y !== 'number' || !Number.isFinite(pt.Y)) {
            return null;
        }
        return { Kind: 'canvas', PageID: pageId, Point: { X: r2(pt.X), Y: r2(pt.Y) } };
    }
    if (anchor.Kind === 'node' || anchor.Kind === 'edge' || anchor.Kind === 'group' || anchor.Kind === 'annotation') {
        const elementId = typeof anchor.ElementID === 'string' ? anchor.ElementID.trim() : '';
        if (!elementId) return null;
        return { Kind: anchor.Kind, PageID: pageId, ElementID: elementId };
    }
    if (anchor.Kind === 'bound-record') {
        const ownerId = typeof anchor.OwnerID === 'string' ? anchor.OwnerID.trim() : '';
        const bindingKey = typeof anchor.BindingKey === 'string' ? anchor.BindingKey.trim() : '';
        if (!ownerId || !bindingKey || !bindingKey.includes('::')) return null;
        return { Kind: 'bound-record', PageID: pageId, OwnerID: ownerId, BindingKey: bindingKey as `${string}::${string}` };
    }
    return null;
}

/**
 * Encodes a Diagram or Workflow anchor into a length-prefixed `DocBlock` key (<= 255 chars),
 * automatically producing a deterministic digest + canonical identity metadata when the tuple
 * exceeds 255 characters (§2.6).
 */
export function EncodeDiagramCommentAnchor(
    domain: DiagramReviewDomain,
    anchor: DiagramAnchor,
): EncodedDiagramAnchor {
    const normalized = normalizeAnchor(anchor);
    if (!normalized) {
        throw new Error('EncodeDiagramCommentAnchor: invalid diagram anchor.');
    }
    const elementToken =
        normalized.Kind === 'canvas'
            ? `${normalized.Point.X},${normalized.Point.Y}`
            : normalized.Kind === 'bound-record'
              ? `${normalized.OwnerID}:${normalized.BindingKey}`
              : normalized.ElementID;
    const canonical = [
        lengthPrefix(domain),
        lengthPrefix(normalized.PageID),
        lengthPrefix(normalized.Kind),
        lengthPrefix(elementToken),
    ].join('/');

    if (canonical.length <= MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH) {
        return {
            AnchorKey: canonical,
            IsDigest: false,
            CanonicalIdentity: canonical,
            Domain: domain,
            Anchor: normalized,
        };
    }

    const digest = computeDeterministicHexDigest(canonical);
    return {
        AnchorKey: `${DIGEST_PREFIX}${domain}:${digest}`,
        IsDigest: true,
        CanonicalIdentity: canonical,
        Domain: domain,
        Anchor: normalized,
    };
}

/**
 * Decodes a length-prefixed `DocBlock` anchor key (or verifies a digest key against authorized
 * canonical identity metadata) back into a typed {@link DiagramCommentAnchor} (§2.6).
 */
export function DecodeDiagramCommentAnchor(
    anchorKey: string | null | undefined,
    canonicalMetadata?: string | null,
): DiagramCommentAnchor | null {
    const trimmed = (anchorKey ?? '').trim();
    if (!trimmed) return null;

    let rawTuple = trimmed;
    if (trimmed.startsWith(DIGEST_PREFIX)) {
        if (!canonicalMetadata || typeof canonicalMetadata !== 'string') {
            return null;
        }
        const rest = trimmed.slice(DIGEST_PREFIX.length);
        const colonIdx = rest.indexOf(':');
        if (colonIdx <= 0) return null;
        const expectedDomain = rest.slice(0, colonIdx);
        const expectedDigest = rest.slice(colonIdx + 1);
        const actualDigest = computeDeterministicHexDigest(canonicalMetadata);
        if (expectedDigest !== actualDigest) {
            return null;
        }
        rawTuple = canonicalMetadata;
        const decoded = parseCanonicalTuple(rawTuple);
        if (!decoded || decoded.Domain !== expectedDomain) {
            return null;
        }
        return decoded;
    }

    return parseCanonicalTuple(rawTuple);
}

function parseCanonicalTuple(rawTuple: string): DiagramCommentAnchor | null {
    const parts = parseLengthPrefixedParts(rawTuple, 4);
    if (!parts) return null;
    const [rawDomain, pageId, kind, elementToken] = parts;
    if (rawDomain !== 'diagram' && rawDomain !== 'workflow') return null;
    if (!pageId) return null;

    if (kind === 'canvas') {
        const coords = elementToken.split(',');
        if (coords.length !== 2) return null;
        const x = Number(coords[0]);
        const y = Number(coords[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return {
            Domain: rawDomain,
            Anchor: { Kind: 'canvas', PageID: pageId, Point: { X: r2(x), Y: r2(y) } },
        };
    }

    if (kind === 'node' || kind === 'edge' || kind === 'group' || kind === 'annotation') {
        if (!elementToken) return null;
        return {
            Domain: rawDomain,
            Anchor: { Kind: kind, PageID: pageId, ElementID: elementToken },
        };
    }
    return null;
}

/**
 * Verifies that a persisted digest `AnchorKey` matches its authorized `CanonicalIdentity` metadata.
 */
export function VerifyDiagramAnchorMetadataMatch(
    anchorKey: string,
    canonicalIdentity: string,
): boolean {
    const trimmed = anchorKey.trim();
    if (!trimmed.startsWith(DIGEST_PREFIX)) {
        return trimmed === canonicalIdentity;
    }
    return DecodeDiagramCommentAnchor(trimmed, canonicalIdentity) !== null;
}

/**
 * Computes a deterministic target hash over canonical affected diagram elements for optimistic
 * concurrency checking during suggestion review (§2.6).
 */
export function ComputeDiagramSuggestionTargetHash(
    pageId: string,
    affectedElements: ReadonlyArray<Record<string, unknown>>,
): string {
    const canonical = JSON.stringify({ PageID: pageId, Elements: affectedElements }, (_k, val: unknown) => {
        if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
        const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return Object.fromEntries(entries);
    });
    return `target:${computeDeterministicHexDigest(canonical)}`;
}

function containsDisallowedSliceKey(value: unknown, depth = 0): string | null {
    if (depth > 16 || !value || typeof value !== 'object') return null;
    if (Array.isArray(value)) {
        for (const item of value) {
            const hit = containsDisallowedSliceKey(item, depth + 1);
            if (hit) return hit;
        }
        return null;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (DISALLOWED_SLICE_FIELDS.has(k)) {
            return k;
        }
        const hit = containsDisallowedSliceKey(v, depth + 1);
        if (hit) return hit;
    }
    return null;
}

/**
 * Validates that a Diagram or Workflow suggestion slice carries canonical affected elements,
 * an expected target hash, and NO raw Workflow draft, KPI values, or ambient data (§2.6).
 */
export function ValidateDiagramReviewSlice(
    rawSlice: string | DiagramSuggestionSlicePayload | null | undefined,
): { Valid: boolean; Slice?: DiagramSuggestionSlicePayload; ErrorMessage?: string } {
    if (!rawSlice) {
        return { Valid: false, ErrorMessage: 'Review slice is missing.' };
    }
    let parsed: unknown = rawSlice;
    if (typeof rawSlice === 'string') {
        try {
            parsed = JSON.parse(rawSlice);
        } catch {
            return { Valid: false, ErrorMessage: 'Review slice is not valid JSON.' };
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Valid: false, ErrorMessage: 'Review slice must be a JSON object.' };
    }
    const disallowed = containsDisallowedSliceKey(parsed);
    if (disallowed) {
        return {
            Valid: false,
            ErrorMessage: `Review slice contains disallowed sensitive or executable field '${disallowed}'.`,
        };
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.Domain !== 'diagram' && rec.Domain !== 'workflow') {
        return { Valid: false, ErrorMessage: 'Review slice Domain must be diagram or workflow.' };
    }
    if (typeof rec.PageID !== 'string' || !rec.PageID.trim()) {
        return { Valid: false, ErrorMessage: 'Review slice requires a non-empty PageID.' };
    }
    if (typeof rec.ExpectedTargetHash !== 'string' || !rec.ExpectedTargetHash.trim()) {
        return { Valid: false, ErrorMessage: 'Review slice requires ExpectedTargetHash.' };
    }
    if (typeof rec.OperationKind !== 'string' || !rec.OperationKind.trim()) {
        return { Valid: false, ErrorMessage: 'Review slice requires OperationKind.' };
    }
    if (!Array.isArray(rec.AffectedElementIDs) || !rec.AffectedElementIDs.every((id) => typeof id === 'string' && id.trim().length > 0)) {
        return { Valid: false, ErrorMessage: 'Review slice AffectedElementIDs must be non-empty strings.' };
    }
    if (!Array.isArray(rec.Elements) || !rec.Elements.every((el) => Boolean(el) && typeof el === 'object' && !Array.isArray(el))) {
        return { Valid: false, ErrorMessage: 'Review slice Elements must be an array of canonical element records.' };
    }
    return { Valid: true, Slice: rec as unknown as DiagramSuggestionSlicePayload };
}

/**
 * Normalizes a raw `Y.Map('suggestions')` or `Configuration.suggestions` entry for Diagram
 * or Workflow visual review into a typed {@link NormalizedDiagramSuggestion} (§2.6).
 */
export function NormalizeDiagramSuggestion(
    rawInput: string | ArtifactSuggestionRecord,
    fallbackId = '',
): NormalizedDiagramSuggestion | null {
    let parsed: ArtifactSuggestionRecord | null = null;
    if (typeof rawInput === 'string') {
        try {
            parsed = JSON.parse(rawInput) as ArtifactSuggestionRecord;
        } catch {
            return null;
        }
    } else if (rawInput && typeof rawInput === 'object') {
        parsed = rawInput;
    }
    if (!parsed) return null;

    const rawDomain = (parsed.Domain ?? parsed.Anchor?.domain ?? '').trim().toLowerCase();
    if (rawDomain !== 'diagram' && rawDomain !== 'workflow') {
        return null;
    }
    const domain: DiagramReviewDomain = rawDomain;
    const suggestionId = (parsed.SuggestionID || fallbackId).trim();
    if (!suggestionId) return null;

    const anchor = extractAnchorFromRecord(parsed.Anchor);
    if (!anchor) return null;

    const originalSlice = typeof parsed.OriginalSlice === 'string' ? parsed.OriginalSlice : '';
    const proposedReplacement = typeof parsed.ProposedReplacement === 'string' ? parsed.ProposedReplacement : '';
    if (!originalSlice || !proposedReplacement) return null;

    const originalCheck = ValidateDiagramReviewSlice(originalSlice);
    const proposedCheck = ValidateDiagramReviewSlice(proposedReplacement);
    if (!originalCheck.Valid || !proposedCheck.Valid) {
        return null;
    }

    const encoded = EncodeDiagramCommentAnchor(domain, anchor);
    return {
        SuggestionID: suggestionId,
        Domain: domain,
        ArtifactID: parsed.ArtifactID,
        Anchor: encoded.Anchor,
        AnchorKey: encoded.AnchorKey,
        OriginalSlice: originalSlice,
        ProposedReplacement: proposedReplacement,
        ExpectedTargetHash: originalCheck.Slice?.ExpectedTargetHash,
        OperationKind: proposedCheck.Slice?.OperationKind,
        Rationale: parsed.Rationale ?? '',
        AuthorName: parsed.AuthorName || 'Collaborator',
        AuthorUserID: parsed.AuthorUserID,
        CreatedAt: parsed.CreatedAt || new Date().toISOString(),
        Status: NormalizeArtifactSuggestionStatus(parsed.Status),
        ReviewedByUserID: parsed.ReviewedByUserID,
        ReviewedAt: parsed.ReviewedAt,
        ReviewComment: parsed.ReviewComment,
    };
}

function extractAnchorFromRecord(anchor: ArtifactSuggestionAnchor | undefined): DiagramAnchor | null {
    if (!anchor || typeof anchor !== 'object') return null;
    const pageId = (anchor.pageId ?? '').trim();
    if (!pageId) return null;
    const kind = anchor.elementKind;
    if (kind === 'canvas' && anchor.point) {
        return normalizeAnchor({ Kind: 'canvas', PageID: pageId, Point: anchor.point });
    }
    const elementId = (anchor.elementId ?? anchor.blockId ?? '').trim();
    if ((kind === 'node' || kind === 'edge' || kind === 'group' || kind === 'annotation') && elementId) {
        return normalizeAnchor({ Kind: kind, PageID: pageId, ElementID: elementId });
    }
    if (elementId) {
        return normalizeAnchor({ Kind: 'node', PageID: pageId, ElementID: elementId });
    }
    return null;
}

/**
 * Serializes a {@link NormalizedDiagramSuggestion} into the canonical {@link ArtifactSuggestionRecord}
 * persisted in `Configuration.suggestions` and server-owned `Y.Map('suggestions')` (§2.6).
 */
export function BuildCanonicalDiagramSuggestionRecord(
    item: NormalizedDiagramSuggestion,
    artifactId?: string,
    extra?: { ReviewedByUserID?: string; ReviewedAt?: string; ReviewComment?: string },
): ArtifactSuggestionRecord {
    const anchorPayload: ArtifactSuggestionAnchor =
        item.Anchor.Kind === 'canvas'
            ? {
                  domain: item.Domain,
                  pageId: item.Anchor.PageID,
                  elementKind: 'canvas',
                  point: { X: r2(item.Anchor.Point.X), Y: r2(item.Anchor.Point.Y) },
              }
            : item.Anchor.Kind === 'bound-record'
              ? {
                    domain: item.Domain,
                    pageId: item.Anchor.PageID,
                    elementKind: 'bound-record',
                    elementId: `${item.Anchor.OwnerID}:${item.Anchor.BindingKey}`,
                }
              : {
                    domain: item.Domain,
                    pageId: item.Anchor.PageID,
                    elementKind: item.Anchor.Kind,
                    elementId: item.Anchor.ElementID,
                };

    return {
        SuggestionID: item.SuggestionID,
        Domain: item.Domain,
        ArtifactID: artifactId ?? item.ArtifactID,
        Anchor: anchorPayload,
        OriginalSlice: item.OriginalSlice,
        ProposedReplacement: item.ProposedReplacement,
        Rationale: item.Rationale,
        AuthorName: item.AuthorName,
        AuthorUserID: item.AuthorUserID,
        CreatedAt: item.CreatedAt,
        Status: NormalizeArtifactSuggestionStatus(item.Status),
        ReviewedByUserID: extra?.ReviewedByUserID ?? item.ReviewedByUserID,
        ReviewedAt: extra?.ReviewedAt ?? item.ReviewedAt,
        ReviewComment: extra?.ReviewComment ?? item.ReviewComment,
    };
}
