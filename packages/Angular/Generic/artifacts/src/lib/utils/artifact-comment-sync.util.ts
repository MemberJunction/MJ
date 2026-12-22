import type { MJConversationEntity } from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';

/** Allowed value types stored inside `MJConversationEntity.AnchorMetadata`. */
export type AnchorMetadataValue = string | number | boolean | string[] | null | undefined;

/** Strongly-typed JSON record for `MJConversationEntity.AnchorMetadata`, preserving extra keys such as `restrictedFields`. */
export type AnchorMetadataRecord = Record<string, AnchorMetadataValue>;

/** Thread resolution status persisted inside `AnchorMetadata.status`. */
export type ArtifactThreadResolvedStatus = 'Open' | 'Resolved';

/** Minimal read-only conversation shape required by {@link ReadThreadResolvedState}. */
export interface ReadableConversationResolution {
  IsResolved?: MJConversationEntity['IsResolved'] | null;
  IsArchived?: MJConversationEntity['IsArchived'] | null;
}

/** Minimal mutable conversation shape required by {@link ApplyThreadResolvedState}. */
export type MutableConversationResolution = Pick<MJConversationEntity, 'IsResolved' | 'AnchorMetadata'>;

/** Compact single-line summary describing an artifact suggestion diff card. */
export interface ArtifactSuggestionCardSummary {
  HasChange: boolean;
  OriginalPreview: string;
  ProposedPreview: string;
  ChangeKind: 'Insert' | 'Delete' | 'Replace' | 'No change';
}

const DEFAULT_PREVIEW_MAX_CHARS = 120; // concise single-line card preview limit before ellipsis truncation

function isPlainAnchorMetadataObject(
  value: AnchorMetadataRecord | null | undefined,
): value is AnchorMetadataRecord {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

function collapseToPreview(text: string, maxChars: number): string {
  const collapsed = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!collapsed || collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Safely parses `MJConversationEntity.AnchorMetadata` into a plain object record,
 * returning `{}` for null, blank, malformed, or non-object JSON values.
 */
export function ParseAnchorMetadataRecord(
  rawMetadata: string | null | undefined,
): AnchorMetadataRecord {
  if (!rawMetadata || !rawMetadata.trim()) {
    return {};
  }
  const parsed = SafeJSONParse<AnchorMetadataRecord>(rawMetadata);
  return isPlainAnchorMetadataObject(parsed) ? { ...parsed } : {};
}

/**
 * Unified thread resolution reader shared by Docs, Sheets, and Slides.
 * Treats a thread as resolved when `IsResolved` is true, `IsArchived` is true,
 * or `AnchorMetadata.status === 'Resolved'`.
 */
export function ReadThreadResolvedState(
  conv: ReadableConversationResolution,
  meta: AnchorMetadataRecord | null | undefined,
): boolean {
  return Boolean(conv.IsResolved) || Boolean(conv.IsArchived) || meta?.['status'] === 'Resolved';
}

/**
 * Unified thread resolution writer shared by Docs, Sheets, and Slides.
 * Updates both `conv.IsResolved` and `AnchorMetadata.status` (`'Resolved' | 'Open'`)
 * while preserving every other metadata key (including `restrictedFields`).
 */
export function ApplyThreadResolvedState(
  conv: MutableConversationResolution,
  isResolved: boolean,
): void {
  const nextMeta = ParseAnchorMetadataRecord(conv.AnchorMetadata);
  nextMeta['status'] = isResolved ? 'Resolved' : 'Open';
  conv.IsResolved = isResolved;
  conv.AnchorMetadata = JSON.stringify(nextMeta);
}

/**
 * Builds a compact summary describing an artifact suggestion's original vs proposed text
 * for unified Docs, Sheets, and Slides comment/suggestion cards.
 */
export function BuildArtifactSuggestionCardSummary(
  originalText: string,
  proposedText: string,
  maxPreviewChars = DEFAULT_PREVIEW_MAX_CHARS,
): ArtifactSuggestionCardSummary {
  const original = (originalText ?? '').trim();
  const proposed = (proposedText ?? '').trim();
  const hasChange = original !== proposed;

  let changeKind: ArtifactSuggestionCardSummary['ChangeKind'] = 'No change';
  if (hasChange) {
    if (!original && proposed) {
      changeKind = 'Insert';
    } else if (original && !proposed) {
      changeKind = 'Delete';
    } else {
      changeKind = 'Replace';
    }
  }

  return {
    HasChange: hasChange,
    OriginalPreview: collapseToPreview(original, maxPreviewChars),
    ProposedPreview: collapseToPreview(proposed, maxPreviewChars),
    ChangeKind: changeKind,
  };
}
