/**
 * Pure L0 native artifact item contract, validation, normalization, and masked placeholder
 * helpers for `@memberjunction/whiteboard-core` (§5.7, §2.7).
 *
 * Native artifact cards embed Diagram and Workflow artifacts via verified block references
 * rather than arbitrary HTML iframes. Zero framework, zero DOM, zero MJ runtime deps.
 */

import type { WhiteboardItemBase } from './whiteboard-state.js';

/** Trusted leaf artifact types supported as native Whiteboard widget cards (§5.7). */
export type WhiteboardArtifactType = 'Diagram' | 'Workflow';

/** Embed synchronization mode for a native Whiteboard artifact card (§2.7, §5.7). */
export type WhiteboardArtifactMode = 'Live' | 'Frozen';

/** Maximum character length permitted for a native artifact card title. */
export const MAX_WHITEBOARD_ARTIFACT_TITLE_CHARS = 160; // Bounds card header titles in persisted JSON and exports.
/** Maximum character length permitted for a native artifact identifier or page ID. */
export const MAX_WHITEBOARD_ARTIFACT_ID_CHARS = 128; // Bounds UUIDs and logical page keys against oversized payloads.
/** Minimum width (px) enforced for native artifact cards on the whiteboard canvas. */
export const MIN_WHITEBOARD_ARTIFACT_WIDTH_PX = 200; // Ensures embedded diagram/workflow headers and controls remain legible.
/** Minimum height (px) enforced for native artifact cards on the whiteboard canvas. */
export const MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX = 140; // Ensures embedded diagram/workflow viewport remains visible.
/** Default width (px) for newly placed native artifact cards. */
export const DEFAULT_WHITEBOARD_ARTIFACT_WIDTH_PX = 480; // Balanced 3:2 card footprint for live diagram/workflow previews.
/** Default height (px) for newly placed native artifact cards. */
export const DEFAULT_WHITEBOARD_ARTIFACT_HEIGHT_PX = 320; // Balanced 3:2 card footprint for live diagram/workflow previews.
/** Constant masked placeholder copy displayed whenever a card is offline, unverified, or restricted (§2.7.2). */
export const WHITEBOARD_RESTRICTED_CARD_LABEL = 'Restricted card';

/** Identity binding envelope carried inside a frozen Whiteboard snapshot (§2.7.2, §5.7). */
export interface WhiteboardFrozenIdentityBinding {
  ArtifactID?: string;
  BlockID?: string;
  Kind?: string;
  SourceTargetID?: string;
}

/**
 * Portable L0 mirror of a server-signed frozen snapshot envelope carried on a block reference.
 * Verified fail-closed by server/L0 verifiers before rendering — never trusted by browser parsing alone.
 */
export interface WhiteboardFrozenSnapshotEnvelope {
  ArtifactContentSnapshot?: string;
  ArtifactTypeSnapshot?: string;
  SnapshotContentHash?: string;
  Binding?: WhiteboardFrozenIdentityBinding;
  FrozenAt?: string;
  FrozenByUserID?: string;
  FrozenByUserName?: string;
  SecurityWarningAcknowledged?: boolean;
  VersionPinnedByFreeze?: boolean;
  PagePinnedByFreeze?: boolean;
}

/**
 * Verified block reference descriptor mirroring the Docs/Sheets/Slides embed block contract (§2.7.1, §5.7).
 */
export interface WhiteboardArtifactBlockRef {
  BlockID: string;
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  Mode: WhiteboardArtifactMode;
  VersionID?: string | null;
  PageID?: string | null;
  AllowSignedFallback?: boolean;
  FrozenSnapshot?: WhiteboardFrozenSnapshotEnvelope | null;
}

/**
 * A native embedded Diagram or Workflow artifact card on the whiteboard (§5.7).
 * Never treated as generic HTML and never carries raw source content or live KPI values.
 */
export interface WhiteboardArtifactItem extends WhiteboardItemBase {
  Kind: 'artifact';
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  Mode: WhiteboardArtifactMode;
  VersionID?: string | null;
  PageID?: string | null;
  Title?: string;
  BlockRef?: WhiteboardArtifactBlockRef;
  X: number;
  Y: number;
  W: number;
  H: number;
}

/** Validation outcome for a native artifact item input or persisted record. */
export interface WhiteboardArtifactValidationResult {
  Valid: boolean;
  Error?: string;
}

/** Optional viewer-authorized visual payload supplied to whiteboard HTML/SVG exporters per item ID. */
export interface WhiteboardArtifactExportVisual {
  /** Verified safe standalone SVG string (sanitized/projected; never raw untrusted HTML). */
  SvgMarkup?: string;
  /** Optional safe masked/status note shown on placeholder or footer. */
  StatusLabel?: string;
  /** True when the viewer is denied or the card is offline/unverified and must stay masked. */
  Masked?: boolean;
}

/** Safe compact projection metadata emitted for an artifact card (never exposes source content). */
export interface WhiteboardArtifactCompactInfo {
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  Mode: WhiteboardArtifactMode;
  VersionID?: string;
  PageID?: string;
  Title?: string;
}

/** True when `value` is one of the trusted native artifact leaf types (`'Diagram' | 'Workflow'`). */
export function IsWhiteboardArtifactType(value: unknown): value is WhiteboardArtifactType {
  return value === 'Diagram' || value === 'Workflow';
}

/** True when `value` is one of the valid artifact embed modes (`'Live' | 'Frozen'`). */
export function IsWhiteboardArtifactMode(value: unknown): value is WhiteboardArtifactMode {
  return value === 'Live' || value === 'Frozen';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeOptionalId(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WHITEBOARD_ARTIFACT_ID_CHARS) {
    return undefined;
  }
  return trimmed;
}

function sanitizeOptionalTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return trimmed.length > MAX_WHITEBOARD_ARTIFACT_TITLE_CHARS
    ? trimmed.slice(0, MAX_WHITEBOARD_ARTIFACT_TITLE_CHARS)
    : trimmed;
}

function normalizeFrozenSnapshotEnvelope(raw: unknown): WhiteboardFrozenSnapshotEnvelope | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (!isPlainRecord(raw)) {
    return undefined;
  }
  const out: WhiteboardFrozenSnapshotEnvelope = {};
  if (typeof raw['ArtifactContentSnapshot'] === 'string') {
    out.ArtifactContentSnapshot = raw['ArtifactContentSnapshot'];
  }
  if (typeof raw['ArtifactTypeSnapshot'] === 'string') {
    out.ArtifactTypeSnapshot = raw['ArtifactTypeSnapshot'];
  }
  if (typeof raw['SnapshotContentHash'] === 'string') {
    out.SnapshotContentHash = raw['SnapshotContentHash'];
  }
  if (isPlainRecord(raw['Binding'])) {
    const b = raw['Binding'];
    const binding: WhiteboardFrozenIdentityBinding = {};
    if (typeof b['ArtifactID'] === 'string') binding.ArtifactID = b['ArtifactID'];
    if (typeof b['BlockID'] === 'string') binding.BlockID = b['BlockID'];
    if (typeof b['Kind'] === 'string') binding.Kind = b['Kind'];
    if (typeof b['SourceTargetID'] === 'string') binding.SourceTargetID = b['SourceTargetID'];
    out.Binding = binding;
  }
  if (typeof raw['FrozenAt'] === 'string') {
    out.FrozenAt = raw['FrozenAt'];
  }
  if (typeof raw['FrozenByUserID'] === 'string') {
    out.FrozenByUserID = raw['FrozenByUserID'];
  }
  if (typeof raw['FrozenByUserName'] === 'string') {
    out.FrozenByUserName = raw['FrozenByUserName'];
  }
  if (typeof raw['SecurityWarningAcknowledged'] === 'boolean') {
    out.SecurityWarningAcknowledged = raw['SecurityWarningAcknowledged'];
  }
  if (typeof raw['VersionPinnedByFreeze'] === 'boolean') {
    out.VersionPinnedByFreeze = raw['VersionPinnedByFreeze'];
  }
  if (typeof raw['PagePinnedByFreeze'] === 'boolean') {
    out.PagePinnedByFreeze = raw['PagePinnedByFreeze'];
  }
  return out;
}

/**
 * Normalizes and validates an optional `BlockRef` against its owning item's identity.
 * Returns `undefined` when absent, or `null` when malformed or mismatched.
 */
export function NormalizeWhiteboardArtifactBlockRef(
  raw: unknown,
  expectedArtifactId: string,
  expectedArtifactType: WhiteboardArtifactType,
  fallbackBlockId: string,
): WhiteboardArtifactBlockRef | null | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    return null;
  }
  const blockId = sanitizeOptionalId(raw['BlockID']) ?? fallbackBlockId;
  const artifactId = sanitizeOptionalId(raw['ArtifactID']);
  if (!artifactId || artifactId.toLowerCase() !== expectedArtifactId.toLowerCase()) {
    return null;
  }
  const artifactType = raw['ArtifactType'];
  if (!IsWhiteboardArtifactType(artifactType) || artifactType !== expectedArtifactType) {
    return null;
  }
  const mode = raw['Mode'];
  if (!IsWhiteboardArtifactMode(mode)) {
    return null;
  }
  const ref: WhiteboardArtifactBlockRef = {
    BlockID: blockId,
    ArtifactID: artifactId,
    ArtifactType: artifactType,
    Mode: mode,
  };
  const versionId = sanitizeOptionalId(raw['VersionID']);
  if (versionId !== undefined) {
    ref.VersionID = versionId;
  }
  const pageId = sanitizeOptionalId(raw['PageID']);
  if (pageId !== undefined) {
    ref.PageID = pageId;
  }
  if (typeof raw['AllowSignedFallback'] === 'boolean') {
    ref.AllowSignedFallback = raw['AllowSignedFallback'];
  }
  const frozen = normalizeFrozenSnapshotEnvelope(raw['FrozenSnapshot']);
  if (frozen !== undefined) {
    ref.FrozenSnapshot = frozen;
  }
  return ref;
}

/**
 * Validates an incoming artifact item payload before adding or restoring.
 * Rejects non-finite coordinates/dimensions, missing ArtifactID, unknown leaf types, or bad modes.
 */
export function ValidateWhiteboardArtifactFields(input: Record<string, unknown>): WhiteboardArtifactValidationResult {
  const artifactId = sanitizeOptionalId(input['ArtifactID']);
  if (!artifactId) {
    return { Valid: false, Error: 'Artifact item requires a non-empty ArtifactID.' };
  }
  if (!IsWhiteboardArtifactType(input['ArtifactType'])) {
    return { Valid: false, Error: 'ArtifactType must be "Diagram" or "Workflow".' };
  }
  if (!IsWhiteboardArtifactMode(input['Mode'])) {
    return { Valid: false, Error: 'Mode must be "Live" or "Frozen".' };
  }
  if (!isFiniteNumber(input['X']) || !isFiniteNumber(input['Y'])) {
    return { Valid: false, Error: 'Artifact item requires finite X and Y coordinates.' };
  }
  if (!isFinitePositive(input['W']) || !isFinitePositive(input['H'])) {
    return { Valid: false, Error: 'Artifact item requires finite positive W and H dimensions.' };
  }
  if (input['BlockRef'] !== undefined && input['BlockRef'] !== null) {
    const normalizedRef = NormalizeWhiteboardArtifactBlockRef(
      input['BlockRef'],
      artifactId,
      input['ArtifactType'],
      typeof input['ID'] === 'string' && input['ID'].length > 0 ? input['ID'] : 'artifact-block',
    );
    if (normalizedRef === null) {
      return { Valid: false, Error: 'Artifact item BlockRef is malformed or mismatches item identity.' };
    }
  }
  return { Valid: true };
}

/**
 * Strictly normalizes a persisted JSON record into a clean {@link WhiteboardArtifactItem}.
 * Strips any unknown/untrusted fields (such as raw HTML, source content, or live KPI data).
 * Returns `null` when required identity or finite geometry fields are invalid.
 */
export function NormalizePersistedWhiteboardArtifactItem(raw: Record<string, unknown>): WhiteboardArtifactItem | null {
  const validation = ValidateWhiteboardArtifactFields(raw);
  if (!validation.Valid) {
    return null;
  }
  const id = typeof raw['ID'] === 'string' && raw['ID'].trim().length > 0 ? raw['ID'].trim() : '';
  if (!id) {
    return null;
  }
  const artifactId = sanitizeOptionalId(raw['ArtifactID'])!;
  const artifactType = raw['ArtifactType'] as WhiteboardArtifactType;
  const mode = raw['Mode'] as WhiteboardArtifactMode;
  const z = isFiniteNumber(raw['Z']) ? raw['Z'] : 1;
  const item: WhiteboardArtifactItem = {
    ID: id,
    Kind: 'artifact',
    Author: raw['Author'] === 'agent' ? 'agent' : 'user',
    Z: z,
    ArtifactID: artifactId,
    ArtifactType: artifactType,
    Mode: mode,
    X: raw['X'] as number,
    Y: raw['Y'] as number,
    W: Math.max(MIN_WHITEBOARD_ARTIFACT_WIDTH_PX, raw['W'] as number),
    H: Math.max(MIN_WHITEBOARD_ARTIFACT_HEIGHT_PX, raw['H'] as number),
  };
  if (typeof raw['Tag'] === 'string' && raw['Tag'].trim().length > 0) {
    item.Tag = raw['Tag'].trim();
  }
  const versionId = sanitizeOptionalId(raw['VersionID']);
  if (versionId !== undefined) {
    item.VersionID = versionId;
  }
  const pageId = sanitizeOptionalId(raw['PageID']);
  if (pageId !== undefined) {
    item.PageID = pageId;
  }
  const title = sanitizeOptionalTitle(raw['Title']);
  if (title !== undefined) {
    item.Title = title;
  }
  const blockRef = NormalizeWhiteboardArtifactBlockRef(raw['BlockRef'], artifactId, artifactType, id);
  if (blockRef) {
    item.BlockRef = blockRef;
  }
  return item;
}

/** Safe display label for an artifact card (never exposes source content or live data). */
export function WhiteboardArtifactDisplayTitle(item: Pick<WhiteboardArtifactItem, 'Title' | 'ArtifactType'>): string {
  const title = sanitizeOptionalTitle(item.Title);
  return title ?? (item.ArtifactType === 'Workflow' ? 'Workflow' : 'Diagram');
}

/** Projects safe compact metadata for scene deltas/summaries — never includes source payloads. */
export function BuildWhiteboardArtifactCompactInfo(item: WhiteboardArtifactItem): WhiteboardArtifactCompactInfo {
  const info: WhiteboardArtifactCompactInfo = {
    ArtifactID: item.ArtifactID,
    ArtifactType: item.ArtifactType,
    Mode: item.Mode,
  };
  if (item.VersionID) {
    info.VersionID = item.VersionID;
  }
  if (item.PageID) {
    info.PageID = item.PageID;
  }
  const title = sanitizeOptionalTitle(item.Title);
  if (title) {
    info.Title = title;
  }
  return info;
}
