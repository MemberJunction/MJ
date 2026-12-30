/**
 * Pure L0 suggestion normalization, configuration JSON merge/parse, and canonical
 * record builders across Docs, Sheets, and Slides (`NW-3`).
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import type { DocumentSuggestionItem } from '../collab/collab-types.js';
import type { MediaKind } from '../media/media-project-spec.js';

/**
 * Canonical suggestion domains supported across Docs, Sheets, Slides, Diagrams, Workflows, and Media (`NW-3`, §2.6).
 */
export type ArtifactSuggestionDomain = 'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow' | 'media';

/** Target categories for Media Suggesting View proposals. */
export type MediaSuggestionTargetKind = 'beat-slot' | 'narration-line' | 'image-prompt';

/**
 * Canonical review status values persisted in `Configuration.suggestions` and `Y.Map('suggestions')`.
 */
export type ArtifactSuggestionStatus = 'Pending' | 'Accepted' | 'Rejected';

/**
 * Canonical suggestion target anchor aligned with `@memberjunction/ng-artifacts` selection/anchor contracts.
 */
export interface ArtifactSuggestionAnchor {
  domain?: ArtifactSuggestionDomain;
  blockId?: string;
  heading?: string;
  quote?: string;
  sheet?: string;
  sheetId?: string;
  range?: string;
  cellAddress?: string;
  slideId?: string;
  slideNumber?: number;
  elementId?: string;
  regionId?: string;
  pageId?: string;
  elementKind?: 'node' | 'edge' | 'group' | 'annotation' | 'canvas' | 'bound-record';
  point?: { X: number; Y: number };
  mediaKind?: MediaKind;
  mediaTargetKind?: MediaSuggestionTargetKind;
  beatId?: string;
  lineId?: string;
  slotKey?: string;
  iterationId?: string;
  variantId?: string;
  startOffsetTicks?: number;
  endOffsetTicks?: number;
  regionX?: number;
  regionY?: number;
  regionWidth?: number;
  regionHeight?: number;
}

/**
 * Canonical suggestion payload persisted in `MJArtifactVersionEntity.Configuration.suggestions` and
 * `Y.Map('suggestions')`, carrying viewer-compat aliases so Docs, Sheets, Slides, server Yjs bridge,
 * and AI agent actions read/write one interoperable structure (`NW-3`).
 */
export interface ArtifactSuggestionRecord {
  SuggestionID: string;
  Domain: ArtifactSuggestionDomain;
  ArtifactID?: string;
  Anchor: ArtifactSuggestionAnchor;
  OriginalSlice: string;
  ProposedReplacement: string;
  Rationale: string;
  AuthorName: string;
  AuthorUserID?: string;
  CreatedAt: string;
  Status: ArtifactSuggestionStatus | 'pending' | 'accepted' | 'rejected';
  ReviewedByUserID?: string;
  ReviewedAt?: string;
  ReviewComment?: string;

  // Docs compatibility aliases
  BlockID?: string;
  OriginalMarkdown?: string;
  ProposedMarkdown?: string;

  // Sheets compatibility aliases
  SheetID?: string;
  Range?: string;
  ProposedValue?: string;
  CurrentDisplayValue?: string;
  IsAgent?: boolean;

  // Slides compatibility aliases
  SlideID?: string;
  RegionID?: string;
  Field?: 'region-markdown' | 'slide-title' | 'slide-subtitle';
  AuthorID?: string;
  OriginalText?: string;
  SuggestedText?: string;

  // Media compatibility aliases (beat-slot, narration-line, image-prompt)
  MediaKind?: MediaKind;
  MediaTargetKind?: MediaSuggestionTargetKind;
  BeatID?: string;
  SlotKey?: string;
  LineID?: string;
  IterationID?: string;
  VariantID?: string;
  OriginalValue?: string;
}

/**
 * Strongly-typed wrapper for parsed `MJArtifactVersionEntity.Configuration` objects carrying `suggestions`.
 */
export interface ArtifactConfigurationWithSuggestions {
  suggestions?: ArtifactSuggestionRecord[];
  PreviewSnapshot?: object;
  ThumbnailDataUrl?: string | null;
}

/**
 * Minimal Sheets UI suggestion shape kept in sync with {@link SpreadsheetCellSuggestionSpec}.
 */
export interface NormalizedSpreadsheetSuggestion {
  SuggestionID: string;
  SheetID: string;
  Range: string;
  ProposedValue: string;
  CurrentDisplayValue: string;
  Rationale: string;
  AuthorName: string;
  AuthorUserID: string;
  IsAgent: boolean;
  CreatedAt: string;
  Status: 'pending' | 'accepted' | 'rejected';
}

/**
 * Minimal Slides UI suggestion shape kept in sync with {@link SlideDeckSuggestion}.
 */
export interface NormalizedSlideSuggestion {
  SuggestionID: string;
  SlideID: string;
  SlideNumber?: number;
  RegionID?: string;
  Field: 'region-markdown' | 'slide-title' | 'slide-subtitle';
  AuthorID: string;
  AuthorName: string;
  OriginalText: string;
  SuggestedText: string;
  Rationale?: string;
  Status: ArtifactSuggestionStatus;
  CreatedAt: string;
}

/**
 * Canonical Media Suggesting View item supporting Video beat slots, Audio/Video narration lines,
 * and Image Production prompt/edit proposals.
 */
export interface NormalizedMediaSuggestion {
  SuggestionID: string;
  TargetKind: MediaSuggestionTargetKind;
  MediaKind?: MediaKind;
  BeatID?: string;
  SlotKey?: string;
  LineID?: string;
  IterationID?: string;
  VariantID?: string;
  StartOffsetTicks?: number;
  EndOffsetTicks?: number;
  RegionX?: number;
  RegionY?: number;
  RegionWidth?: number;
  RegionHeight?: number;
  AuthorID: string;
  AuthorName: string;
  IsAgent: boolean;
  OriginalValue: string;
  ProposedValue: string;
  Rationale: string;
  Status: ArtifactSuggestionStatus;
  CreatedAt: string;
}

function safeJsonParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Normalizes any lowercase/PascalCase status string to canonical {@link ArtifactSuggestionStatus}.
 */
export function NormalizeArtifactSuggestionStatus(
  rawStatus: string | undefined | null,
): ArtifactSuggestionStatus {
  const lowered = (rawStatus ?? '').trim().toLowerCase();
  if (lowered === 'accepted') {
    return 'Accepted';
  }
  if (lowered === 'rejected') {
    return 'Rejected';
  }
  return 'Pending';
}

/**
 * Parses `suggestions` from an `MJArtifactVersionEntity.Configuration` JSON string, filtering to `domain` when provided.
 */
export function ParseSuggestionsFromConfiguration(
  configurationJson: string | null | undefined,
  domain?: ArtifactSuggestionDomain,
): ArtifactSuggestionRecord[] {
  if (!configurationJson || typeof configurationJson !== 'string' || !configurationJson.trim()) {
    return [];
  }
  const parsed = safeJsonParse<ArtifactConfigurationWithSuggestions>(configurationJson);
  if (!parsed || !Array.isArray(parsed.suggestions)) {
    return [];
  }
  return parsed.suggestions.filter((item): item is ArtifactSuggestionRecord => {
    if (!item || typeof item !== 'object' || typeof item.SuggestionID !== 'string') {
      return false;
    }
    if (!domain) {
      return true;
    }
    return inferSuggestionDomain(item) === domain;
  });
}

/**
 * Updates `Configuration.suggestions` in `configurationJson` while preserving all unrelated configuration fields.
 */
export function MergeConfigurationSuggestions(
  configurationJson: string | null | undefined,
  records: ReadonlyArray<ArtifactSuggestionRecord>,
): string {
  const baseObj =
    configurationJson && configurationJson.trim()
      ? safeJsonParse<ArtifactConfigurationWithSuggestions>(configurationJson)
      : null;
  const nextObj: ArtifactConfigurationWithSuggestions =
    baseObj && typeof baseObj === 'object' ? { ...baseObj } : {};
  nextObj.suggestions = [...records];
  return JSON.stringify(nextObj);
}

/**
 * Normalizes a raw `Y.Map('suggestions')` or `Configuration.suggestions` entry into a {@link DocumentSuggestionItem}.
 */
export function NormalizeDocumentSuggestion(
  rawInput: string | ArtifactSuggestionRecord | DocumentSuggestionItem,
  fallbackId = '',
): DocumentSuggestionItem | null {
  const parsed =
    typeof rawInput === 'string'
      ? safeJsonParse<ArtifactSuggestionRecord>(rawInput)
      : (rawInput as ArtifactSuggestionRecord | null);
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  if (parsed.Domain && parsed.Domain !== 'document') {
    return null;
  }
  const suggestionId = (parsed.SuggestionID || fallbackId).trim();
  const blockId = (parsed.BlockID ?? parsed.Anchor?.blockId ?? '').trim();
  const heading = parsed.Anchor?.heading?.trim() || undefined;
  const quote = parsed.Anchor?.quote?.trim() || undefined;
  const originalMarkdown = parsed.OriginalMarkdown ?? parsed.OriginalSlice;
  const proposedMarkdown = parsed.ProposedMarkdown ?? parsed.ProposedReplacement;
  const hasFallbackAnchor =
    Boolean(heading) ||
    Boolean(quote) ||
    (typeof originalMarkdown === 'string' && originalMarkdown.trim().length > 0);
  if (
    !suggestionId ||
    (!blockId && !hasFallbackAnchor) ||
    typeof originalMarkdown !== 'string' ||
    typeof proposedMarkdown !== 'string'
  ) {
    return null;
  }
  return {
    SuggestionID: suggestionId,
    BlockID: blockId,
    Heading: heading,
    Quote: quote,
    AuthorName: parsed.AuthorName || 'Collaborator',
    AuthorUserID: parsed.AuthorUserID,
    CreatedAt: parsed.CreatedAt || new Date().toISOString(),
    OriginalMarkdown: originalMarkdown,
    ProposedMarkdown: proposedMarkdown,
    Rationale: parsed.Rationale || '',
    Status: NormalizeArtifactSuggestionStatus(parsed.Status),
  };
}

/**
 * Serializes a Docs UI {@link DocumentSuggestionItem} as a canonical {@link ArtifactSuggestionRecord}.
 */
export function BuildCanonicalDocumentSuggestionRecord(
  item: DocumentSuggestionItem,
  artifactId?: string,
  extra?: { Heading?: string; ReviewedByUserID?: string; ReviewedAt?: string },
): ArtifactSuggestionRecord {
  return {
    SuggestionID: item.SuggestionID,
    Domain: 'document',
    ArtifactID: artifactId,
    Anchor: {
      domain: 'document',
      blockId: item.BlockID,
      heading: extra?.Heading ?? item.Heading,
      quote: item.Quote,
    },
    OriginalSlice: item.OriginalMarkdown,
    ProposedReplacement: item.ProposedMarkdown,
    Rationale: item.Rationale,
    AuthorName: item.AuthorName,
    AuthorUserID: item.AuthorUserID,
    CreatedAt: item.CreatedAt,
    Status: NormalizeArtifactSuggestionStatus(item.Status),
    ReviewedByUserID: extra?.ReviewedByUserID,
    ReviewedAt: extra?.ReviewedAt,
    BlockID: item.BlockID,
    OriginalMarkdown: item.OriginalMarkdown,
    ProposedMarkdown: item.ProposedMarkdown,
  };
}

/**
 * Normalizes a raw `Y.Map('suggestions')` or `Configuration.suggestions` entry into Sheets UI shape.
 */
export function NormalizeSpreadsheetSuggestion(
  rawInput: string | ArtifactSuggestionRecord,
  fallbackId = '',
): NormalizedSpreadsheetSuggestion | null {
  const parsed =
    typeof rawInput === 'string'
      ? safeJsonParse<ArtifactSuggestionRecord>(rawInput)
      : (rawInput as ArtifactSuggestionRecord | null);
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  if (parsed.Domain && parsed.Domain !== 'spreadsheet') {
    return null;
  }
  const suggestionId = (parsed.SuggestionID || fallbackId).trim();
  const sheetId = (parsed.SheetID ?? parsed.Anchor?.sheetId ?? parsed.Anchor?.sheet ?? '').trim();
  const range = (parsed.Range ?? parsed.Anchor?.range ?? parsed.Anchor?.cellAddress ?? '').trim();
  const proposedValue = parsed.ProposedValue ?? parsed.ProposedReplacement;
  if (!suggestionId || !range || typeof proposedValue !== 'string') {
    return null;
  }
  const status = NormalizeArtifactSuggestionStatus(parsed.Status).toLowerCase() as
    | 'pending'
    | 'accepted'
    | 'rejected';
  return {
    SuggestionID: suggestionId,
    SheetID: sheetId,
    Range: range,
    ProposedValue: proposedValue,
    CurrentDisplayValue: parsed.CurrentDisplayValue ?? parsed.OriginalSlice ?? '',
    Rationale: parsed.Rationale ?? '',
    AuthorName: parsed.AuthorName || 'Collaborator',
    AuthorUserID: parsed.AuthorUserID || 'anonymous',
    IsAgent: Boolean(parsed.IsAgent),
    CreatedAt: parsed.CreatedAt || new Date().toISOString(),
    Status: status,
  };
}

/**
 * Serializes a Sheets UI suggestion into a canonical {@link ArtifactSuggestionRecord}.
 */
export function BuildCanonicalSpreadsheetSuggestionRecord(
  item: NormalizedSpreadsheetSuggestion,
  sheetName?: string,
  artifactId?: string,
  extra?: { ReviewedByUserID?: string; ReviewedAt?: string },
): ArtifactSuggestionRecord {
  return {
    SuggestionID: item.SuggestionID,
    Domain: 'spreadsheet',
    ArtifactID: artifactId,
    Anchor: {
      domain: 'spreadsheet',
      sheet: sheetName,
      sheetId: item.SheetID,
      range: item.Range,
      cellAddress: item.Range,
    },
    OriginalSlice: item.CurrentDisplayValue,
    ProposedReplacement: item.ProposedValue,
    Rationale: item.Rationale,
    AuthorName: item.AuthorName,
    AuthorUserID: item.AuthorUserID,
    CreatedAt: item.CreatedAt,
    Status: NormalizeArtifactSuggestionStatus(item.Status),
    ReviewedByUserID: extra?.ReviewedByUserID,
    ReviewedAt: extra?.ReviewedAt,
    SheetID: item.SheetID,
    Range: item.Range,
    ProposedValue: item.ProposedValue,
    CurrentDisplayValue: item.CurrentDisplayValue,
    IsAgent: item.IsAgent,
  };
}

/**
 * Normalizes a raw `Y.Map('suggestions')` or `Configuration.suggestions` entry into Slides UI shape.
 */
export function NormalizeSlideSuggestion(
  rawInput: string | ArtifactSuggestionRecord,
  fallbackId = '',
): NormalizedSlideSuggestion | null {
  const parsed =
    typeof rawInput === 'string'
      ? safeJsonParse<ArtifactSuggestionRecord>(rawInput)
      : (rawInput as ArtifactSuggestionRecord | null);
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  if (parsed.Domain && parsed.Domain !== 'slides') {
    return null;
  }
  const suggestionId = (parsed.SuggestionID || fallbackId).trim();
  const slideId = (parsed.SlideID ?? parsed.Anchor?.slideId ?? '').trim();
  const slideNumber =
    typeof parsed.Anchor?.slideNumber === 'number' && Number.isFinite(parsed.Anchor.slideNumber)
      ? parsed.Anchor.slideNumber
      : undefined;
  const suggestedText = parsed.SuggestedText ?? parsed.ProposedReplacement;
  if (!suggestionId || (!slideId && slideNumber === undefined) || typeof suggestedText !== 'string') {
    return null;
  }
  const regionId = parsed.RegionID ?? parsed.Anchor?.regionId ?? parsed.Anchor?.elementId;
  return {
    SuggestionID: suggestionId,
    SlideID: slideId,
    SlideNumber: slideNumber,
    RegionID: regionId,
    Field: parsed.Field ?? 'region-markdown',
    AuthorID: parsed.AuthorID ?? parsed.AuthorUserID ?? 'anonymous',
    AuthorName: parsed.AuthorName || 'Collaborator',
    OriginalText: parsed.OriginalText ?? parsed.OriginalSlice ?? '',
    SuggestedText: suggestedText,
    Rationale: parsed.Rationale ?? '',
    Status: NormalizeArtifactSuggestionStatus(parsed.Status),
    CreatedAt: parsed.CreatedAt || new Date().toISOString(),
  };
}

/**
 * Serializes a Slides UI suggestion into a canonical {@link ArtifactSuggestionRecord}.
 */
export function BuildCanonicalSlideSuggestionRecord(
  item: NormalizedSlideSuggestion,
  slideNumber?: number,
  artifactId?: string,
  extra?: { ReviewedByUserID?: string; ReviewedAt?: string },
): ArtifactSuggestionRecord {
  return {
    SuggestionID: item.SuggestionID,
    Domain: 'slides',
    ArtifactID: artifactId,
    Anchor: {
      domain: 'slides',
      slideId: item.SlideID,
      slideNumber: slideNumber ?? item.SlideNumber,
      regionId: item.RegionID,
      elementId: item.RegionID,
    },
    OriginalSlice: item.OriginalText,
    ProposedReplacement: item.SuggestedText,
    Rationale: item.Rationale ?? '',
    AuthorName: item.AuthorName,
    AuthorUserID: item.AuthorID,
    CreatedAt: item.CreatedAt,
    Status: NormalizeArtifactSuggestionStatus(item.Status),
    ReviewedByUserID: extra?.ReviewedByUserID,
    ReviewedAt: extra?.ReviewedAt,
    SlideID: item.SlideID,
    RegionID: item.RegionID,
    Field: item.Field,
    AuthorID: item.AuthorID,
    OriginalText: item.OriginalText,
    SuggestedText: item.SuggestedText,
  };
}

function resolveMediaSuggestionTargetKind(
  parsed: ArtifactSuggestionRecord,
  beatId: string | undefined,
  slotKey: string | undefined,
  lineId: string | undefined,
  iterationId: string | undefined,
  variantId: string | undefined,
): MediaSuggestionTargetKind | null {
  const explicit = parsed.MediaTargetKind ?? parsed.Anchor?.mediaTargetKind;
  if (explicit === 'beat-slot' || explicit === 'narration-line' || explicit === 'image-prompt') {
    return explicit;
  }
  if (slotKey && beatId) {
    return 'beat-slot';
  }
  if (lineId) {
    return 'narration-line';
  }
  if (iterationId || variantId) {
    return 'image-prompt';
  }
  return null;
}

function isValidOptionalUnit(value: number | undefined): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1);
}

function isValidOptionalNonNegInt(value: number | undefined): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function extractMediaRegionMetrics(anchor: ArtifactSuggestionAnchor | undefined): {
  RegionX?: number;
  RegionY?: number;
  RegionWidth?: number;
  RegionHeight?: number;
} | null {
  if (!anchor) {
    return {};
  }
  const { regionX, regionY, regionWidth, regionHeight } = anchor;
  if (
    !isValidOptionalUnit(regionX) ||
    !isValidOptionalUnit(regionY) ||
    !isValidOptionalUnit(regionWidth) ||
    !isValidOptionalUnit(regionHeight)
  ) {
    return null;
  }
  if (regionX !== undefined && regionWidth !== undefined && regionX + regionWidth > 1) {
    return null;
  }
  if (regionY !== undefined && regionHeight !== undefined && regionY + regionHeight > 1) {
    return null;
  }
  return {
    ...(regionX !== undefined ? { RegionX: regionX } : {}),
    ...(regionY !== undefined ? { RegionY: regionY } : {}),
    ...(regionWidth !== undefined ? { RegionWidth: regionWidth } : {}),
    ...(regionHeight !== undefined ? { RegionHeight: regionHeight } : {}),
  };
}

/**
 * Normalizes a raw `Y.Map('suggestions')` or `Configuration.suggestions` entry into a
 * {@link NormalizedMediaSuggestion} for Media Suggesting View (`beat-slot`, `narration-line`,
 * or `image-prompt`).
 */
export function NormalizeMediaSuggestion(
  rawInput: string | ArtifactSuggestionRecord,
  fallbackId = '',
): NormalizedMediaSuggestion | null {
  const parsed =
    typeof rawInput === 'string'
      ? safeJsonParse<ArtifactSuggestionRecord>(rawInput)
      : (rawInput as ArtifactSuggestionRecord | null);
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  if (parsed.Domain && parsed.Domain !== 'media') {
    return null;
  }

  const suggestionId = (parsed.SuggestionID || fallbackId).trim();
  const beatId = (parsed.BeatID ?? parsed.Anchor?.beatId ?? '').trim() || undefined;
  const slotKey = (parsed.SlotKey ?? parsed.Anchor?.slotKey ?? '').trim() || undefined;
  const lineId = (parsed.LineID ?? parsed.Anchor?.lineId ?? '').trim() || undefined;
  const iterationId = (parsed.IterationID ?? parsed.Anchor?.iterationId ?? '').trim() || undefined;
  const variantId = (parsed.VariantID ?? parsed.Anchor?.variantId ?? '').trim() || undefined;
  const targetKind = resolveMediaSuggestionTargetKind(parsed, beatId, slotKey, lineId, iterationId, variantId);
  const proposedValue = parsed.ProposedValue ?? parsed.ProposedReplacement;

  if (!suggestionId || !targetKind || typeof proposedValue !== 'string') {
    return null;
  }
  if (targetKind === 'beat-slot' && (!beatId || !slotKey)) {
    return null;
  }
  if (targetKind === 'narration-line' && !lineId) {
    return null;
  }
  if (targetKind === 'image-prompt' && !iterationId && !variantId) {
    return null;
  }

  const startOffsetTicks = parsed.Anchor?.startOffsetTicks;
  const endOffsetTicks = parsed.Anchor?.endOffsetTicks;
  if (!isValidOptionalNonNegInt(startOffsetTicks) || !isValidOptionalNonNegInt(endOffsetTicks)) {
    return null;
  }
  if (startOffsetTicks !== undefined && endOffsetTicks !== undefined && endOffsetTicks < startOffsetTicks) {
    return null;
  }

  const regionMetrics = extractMediaRegionMetrics(parsed.Anchor);
  if (regionMetrics === null) {
    return null;
  }

  const rawMediaKind = parsed.MediaKind ?? parsed.Anchor?.mediaKind;
  const mediaKind: MediaKind | undefined =
    rawMediaKind === 'image' || rawMediaKind === 'video' || rawMediaKind === 'audio'
      ? rawMediaKind
      : targetKind === 'image-prompt'
        ? 'image'
        : targetKind === 'beat-slot'
          ? 'video'
          : undefined;

  return {
    SuggestionID: suggestionId,
    TargetKind: targetKind,
    ...(mediaKind ? { MediaKind: mediaKind } : {}),
    ...(beatId ? { BeatID: beatId } : {}),
    ...(slotKey ? { SlotKey: slotKey } : {}),
    ...(lineId ? { LineID: lineId } : {}),
    ...(iterationId ? { IterationID: iterationId } : {}),
    ...(variantId ? { VariantID: variantId } : {}),
    ...(startOffsetTicks !== undefined ? { StartOffsetTicks: startOffsetTicks } : {}),
    ...(endOffsetTicks !== undefined ? { EndOffsetTicks: endOffsetTicks } : {}),
    ...regionMetrics,
    AuthorID: parsed.AuthorID ?? parsed.AuthorUserID ?? 'anonymous',
    AuthorName: parsed.AuthorName || 'Collaborator',
    IsAgent: Boolean(parsed.IsAgent),
    OriginalValue: parsed.OriginalValue ?? parsed.OriginalSlice ?? '',
    ProposedValue: proposedValue,
    Rationale: parsed.Rationale ?? '',
    Status: NormalizeArtifactSuggestionStatus(parsed.Status),
    CreatedAt: parsed.CreatedAt || new Date().toISOString(),
  };
}

/**
 * Serializes a {@link NormalizedMediaSuggestion} as a canonical {@link ArtifactSuggestionRecord}.
 */
export function BuildCanonicalMediaSuggestionRecord(
  item: NormalizedMediaSuggestion,
  artifactId?: string,
  extra?: { ReviewedByUserID?: string; ReviewedAt?: string },
): ArtifactSuggestionRecord {
  return {
    SuggestionID: item.SuggestionID,
    Domain: 'media',
    ArtifactID: artifactId,
    Anchor: {
      domain: 'media',
      mediaKind: item.MediaKind,
      mediaTargetKind: item.TargetKind,
      beatId: item.BeatID,
      slotKey: item.SlotKey,
      lineId: item.LineID,
      iterationId: item.IterationID,
      variantId: item.VariantID,
      startOffsetTicks: item.StartOffsetTicks,
      endOffsetTicks: item.EndOffsetTicks,
      regionX: item.RegionX,
      regionY: item.RegionY,
      regionWidth: item.RegionWidth,
      regionHeight: item.RegionHeight,
    },
    OriginalSlice: item.OriginalValue,
    ProposedReplacement: item.ProposedValue,
    Rationale: item.Rationale,
    AuthorName: item.AuthorName,
    AuthorUserID: item.AuthorID,
    AuthorID: item.AuthorID,
    IsAgent: item.IsAgent,
    CreatedAt: item.CreatedAt,
    Status: NormalizeArtifactSuggestionStatus(item.Status),
    ReviewedByUserID: extra?.ReviewedByUserID,
    ReviewedAt: extra?.ReviewedAt,
    MediaKind: item.MediaKind,
    MediaTargetKind: item.TargetKind,
    BeatID: item.BeatID,
    SlotKey: item.SlotKey,
    LineID: item.LineID,
    IterationID: item.IterationID,
    VariantID: item.VariantID,
    OriginalValue: item.OriginalValue,
    ProposedValue: item.ProposedValue,
  };
}

function inferSuggestionDomain(record: ArtifactSuggestionRecord): ArtifactSuggestionDomain {
  if (
    record.Domain === 'document' ||
    record.Domain === 'spreadsheet' ||
    record.Domain === 'slides' ||
    record.Domain === 'diagram' ||
    record.Domain === 'workflow' ||
    record.Domain === 'media'
  ) {
    return record.Domain;
  }
  if (record.Anchor?.domain) {
    return record.Anchor.domain;
  }
  if (record.Anchor?.pageId || record.Anchor?.elementKind) {
    return 'diagram';
  }
  if (
    record.MediaTargetKind ||
    record.MediaKind ||
    record.BeatID ||
    record.LineID ||
    record.SlotKey ||
    record.IterationID ||
    record.VariantID ||
    record.Anchor?.mediaTargetKind ||
    record.Anchor?.mediaKind ||
    record.Anchor?.beatId ||
    record.Anchor?.lineId ||
    record.Anchor?.slotKey ||
    record.Anchor?.iterationId ||
    record.Anchor?.variantId
  ) {
    return 'media';
  }
  if (
    record.SlideID ||
    record.Anchor?.slideId ||
    record.Anchor?.slideNumber !== undefined ||
    record.SuggestedText !== undefined
  ) {
    return 'slides';
  }
  if (record.Range || record.SheetID || record.Anchor?.range || record.ProposedValue !== undefined) {
    return 'spreadsheet';
  }
  return 'document';
}
