import type { ArtifactNavigationAnchor } from '@memberjunction/ng-artifacts';

/**
 * Extended artifact navigation anchor carrying comment-thread deep-link fields
 * forwarded to `<mj-artifact-viewer-panel [NavigationAnchor]>`.
 */
export interface ArtifactCommentNavigationAnchor extends ArtifactNavigationAnchor {
  OpenComments?: boolean;
  ConversationID?: string;
  ConversationDetailID?: string;
  SuggestionID?: string;
}

const A1_CELL_REF_PATTERN = /^\$?[A-Za-z]+\$?\d+$/;

function readTrimmedParam(params: Record<string, string>, key: string): string | undefined {
  const raw = params[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseSheetRangeAnchorKey(anchorKey: string): { sheet?: string; range?: string } {
  const bangIdx = anchorKey.indexOf('!');
  if (bangIdx > 0) {
    const sheet = anchorKey.slice(0, bangIdx).trim();
    const range = anchorKey.slice(bangIdx + 1).trim();
    return {
      sheet: sheet || undefined,
      range: range || undefined,
    };
  }
  const colonIdx = anchorKey.indexOf(':');
  if (colonIdx > 0) {
    const before = anchorKey.slice(0, colonIdx).trim();
    const after = anchorKey.slice(colonIdx + 1).trim();
    // Keep bare cell ranges like "A1:B5" intact as Range instead of misreading "A1" as Sheet.
    if (A1_CELL_REF_PATTERN.test(before) && A1_CELL_REF_PATTERN.test(after)) {
      return { range: anchorKey };
    }
    return {
      sheet: before || undefined,
      range: after || undefined,
    };
  }
  return { range: anchorKey };
}

function parseSlideRegionAnchorKey(anchorKey: string): { slideId?: string; elementId?: string } {
  const colonIdx = anchorKey.indexOf(':');
  if (colonIdx > 0) {
    const slideId = anchorKey.slice(0, colonIdx).trim();
    const elementId = anchorKey.slice(colonIdx + 1).trim();
    return {
      slideId: slideId || undefined,
      elementId: elementId || undefined,
    };
  }
  return { slideId: anchorKey };
}

function applyTypedAnchorKey(
  anchor: ArtifactCommentNavigationAnchor,
  anchorType: string,
  anchorKey: string
): void {
  switch (anchorType.toLowerCase()) {
    case 'docblock':
      if (!anchor.BlockID) {
        anchor.BlockID = anchorKey;
      }
      break;
    case 'sheetrange': {
      const parsed = parseSheetRangeAnchorKey(anchorKey);
      if (!anchor.Sheet && parsed.sheet) {
        anchor.Sheet = parsed.sheet;
      }
      if (!anchor.Range && parsed.range) {
        anchor.Range = parsed.range;
      }
      break;
    }
    case 'slideregion': {
      const parsed = parseSlideRegionAnchorKey(anchorKey);
      if (!anchor.SlideID && parsed.slideId) {
        anchor.SlideID = parsed.slideId;
      }
      if (!anchor.ElementID && parsed.elementId) {
        anchor.ElementID = parsed.elementId;
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Parses artifact location and comment-thread query params into an {@link ArtifactCommentNavigationAnchor},
 * or returns `null` when no anchor parameters are present.
 */
export function BuildArtifactNavigationAnchor(
  params: Record<string, string> | null | undefined
): ArtifactCommentNavigationAnchor | null {
  if (!params) {
    return null;
  }

  const anchor: ArtifactCommentNavigationAnchor = {};
  let hasField = false;

  const blockId = readTrimmedParam(params, 'blockId');
  const heading = readTrimmedParam(params, 'heading');
  const sheet = readTrimmedParam(params, 'sheet');
  const range = readTrimmedParam(params, 'range');
  const slideId = readTrimmedParam(params, 'slideId');
  const elementId = readTrimmedParam(params, 'elementId');
  const rawSlideNumber = readTrimmedParam(params, 'slideNumber');

  if (blockId) { anchor.BlockID = blockId; hasField = true; }
  if (heading) { anchor.Heading = heading; hasField = true; }
  if (sheet) { anchor.Sheet = sheet; hasField = true; }
  if (range) { anchor.Range = range; hasField = true; }
  if (slideId) { anchor.SlideID = slideId; hasField = true; }
  if (elementId) { anchor.ElementID = elementId; hasField = true; }
  if (rawSlideNumber) {
    const parsedSlideNumber = Number.parseInt(rawSlideNumber, 10);
    if (Number.isFinite(parsedSlideNumber) && parsedSlideNumber > 0) {
      anchor.SlideNumber = parsedSlideNumber;
      hasField = true;
    }
  }

  const conversationId = readTrimmedParam(params, 'conversationId');
  const conversationDetailId = readTrimmedParam(params, 'conversationDetailId');
  const suggestionId = readTrimmedParam(params, 'suggestionId');
  const anchorType = readTrimmedParam(params, 'anchorType');
  const anchorKey = readTrimmedParam(params, 'anchorKey');

  if (anchorType && anchorKey) {
    applyTypedAnchorKey(anchor, anchorType, anchorKey);
    hasField = true;
  }

  if (conversationId) { anchor.ConversationID = conversationId; hasField = true; }
  if (conversationDetailId) { anchor.ConversationDetailID = conversationDetailId; hasField = true; }
  if (suggestionId) { anchor.SuggestionID = suggestionId; hasField = true; }

  if (conversationId || conversationDetailId || suggestionId || (anchorType && anchorKey)) {
    anchor.OpenComments = true;
  }

  return hasField ? anchor : null;
}

/** Returns true when two artifact navigation anchors carry identical fields. */
export function ArtifactNavigationAnchorsEqual(
  a: ArtifactCommentNavigationAnchor | null,
  b: ArtifactCommentNavigationAnchor | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.Sheet === b.Sheet &&
    a.Range === b.Range &&
    a.SlideNumber === b.SlideNumber &&
    a.SlideID === b.SlideID &&
    a.ElementID === b.ElementID &&
    a.Heading === b.Heading &&
    a.BlockID === b.BlockID &&
    a.HighlightMs === b.HighlightMs &&
    a.OpenComments === b.OpenComments &&
    a.ConversationID === b.ConversationID &&
    a.ConversationDetailID === b.ConversationDetailID &&
    a.SuggestionID === b.SuggestionID
  );
}
