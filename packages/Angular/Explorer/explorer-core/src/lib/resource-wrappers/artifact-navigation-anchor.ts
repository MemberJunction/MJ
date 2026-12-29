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

function parseFiniteNonNegativeInt(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseNormalizedUnitFloat(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return undefined;
  }
  return parsed;
}

function parseTimelineRangeAnchorKey(anchorKey: string): {
  beatId?: string;
  lineId?: string;
  startOffsetTicks?: number;
  endOffsetTicks?: number;
} {
  if (anchorKey.startsWith('{')) {
    try {
      const obj = JSON.parse(anchorKey) as Record<string, unknown>;
      const beatId = typeof obj['BeatID'] === 'string' ? obj['BeatID'].trim() : undefined;
      const lineId = typeof obj['LineID'] === 'string' ? obj['LineID'].trim() : undefined;
      const start =
        typeof obj['StartOffsetTicks'] === 'number' && Number.isFinite(obj['StartOffsetTicks']) && obj['StartOffsetTicks'] >= 0
          ? Math.floor(obj['StartOffsetTicks'])
          : undefined;
      const endRaw =
        typeof obj['EndOffsetTicks'] === 'number' && Number.isFinite(obj['EndOffsetTicks']) && obj['EndOffsetTicks'] >= 0
          ? Math.floor(obj['EndOffsetTicks'])
          : undefined;
      const end = endRaw !== undefined && start !== undefined ? Math.max(start, endRaw) : endRaw;
      return {
        beatId: beatId || undefined,
        lineId: lineId || undefined,
        startOffsetTicks: start,
        endOffsetTicks: end,
      };
    } catch {
      // Fall back to delimited parsing below
    }
  }

  const parts = anchorKey.split(':').map((p) => p.trim());
  const beatId = parts[0] || undefined;
  if (parts.length === 1) {
    return { beatId };
  }

  const spanPart = parts[parts.length - 1];
  const lineId = parts.length >= 3 && parts[1] ? parts[1] : undefined;
  const dashIdx = spanPart.indexOf('-');
  if (dashIdx >= 0) {
    const start = parseFiniteNonNegativeInt(spanPart.slice(0, dashIdx));
    const endRaw = parseFiniteNonNegativeInt(spanPart.slice(dashIdx + 1));
    const end = endRaw !== undefined && start !== undefined ? Math.max(start, endRaw) : endRaw;
    return { beatId, lineId, startOffsetTicks: start, endOffsetTicks: end };
  }

  const singleOffset = parseFiniteNonNegativeInt(spanPart);
  if (singleOffset !== undefined) {
    return { beatId, lineId, startOffsetTicks: singleOffset, endOffsetTicks: singleOffset };
  }
  return { beatId, lineId: spanPart || undefined };
}

function parseImageRegionAnchorKey(anchorKey: string): {
  variantId?: string;
  renditionId?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
} {
  if (anchorKey.startsWith('{')) {
    try {
      const obj = JSON.parse(anchorKey) as Record<string, unknown>;
      const variantId = typeof obj['VariantID'] === 'string' ? obj['VariantID'].trim() : undefined;
      const renditionId = typeof obj['RenditionID'] === 'string' ? obj['RenditionID'].trim() : undefined;
      const readUnit = (v: unknown): number | undefined =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
      return {
        variantId: variantId || undefined,
        renditionId: renditionId || undefined,
        x: readUnit(obj['X']),
        y: readUnit(obj['Y']),
        width: readUnit(obj['Width']),
        height: readUnit(obj['Height']),
      };
    } catch {
      // Fall back to delimited parsing below
    }
  }

  const colonIdx = anchorKey.indexOf(':');
  if (colonIdx <= 0) {
    return { variantId: anchorKey };
  }
  const variantId = anchorKey.slice(0, colonIdx).trim() || undefined;
  const nums = anchorKey.slice(colonIdx + 1).split(',').map((s) => parseNormalizedUnitFloat(s.trim()));
  return {
    variantId,
    x: nums[0],
    y: nums[1],
    width: nums[2],
    height: nums[3],
  };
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
    case 'timelinerange': {
      anchor.AnchorType = 'TimelineRange';
      const parsed = parseTimelineRangeAnchorKey(anchorKey);
      if (!anchor.BeatID && parsed.beatId) {
        anchor.BeatID = parsed.beatId;
      }
      if (!anchor.LineID && parsed.lineId) {
        anchor.LineID = parsed.lineId;
      }
      if (anchor.StartOffsetTicks === undefined && parsed.startOffsetTicks !== undefined) {
        anchor.StartOffsetTicks = parsed.startOffsetTicks;
      }
      if (anchor.EndOffsetTicks === undefined && parsed.endOffsetTicks !== undefined) {
        anchor.EndOffsetTicks = parsed.endOffsetTicks;
      }
      break;
    }
    case 'imageregion': {
      anchor.AnchorType = 'ImageRegion';
      const parsed = parseImageRegionAnchorKey(anchorKey);
      if (!anchor.VariantID && parsed.variantId) {
        anchor.VariantID = parsed.variantId;
      }
      if (!anchor.RenditionID && parsed.renditionId) {
        anchor.RenditionID = parsed.renditionId;
      }
      if (anchor.RegionX === undefined && parsed.x !== undefined) {
        anchor.RegionX = parsed.x;
      }
      if (anchor.RegionY === undefined && parsed.y !== undefined) {
        anchor.RegionY = parsed.y;
      }
      if (anchor.RegionWidth === undefined && parsed.width !== undefined) {
        anchor.RegionWidth = parsed.width;
      }
      if (anchor.RegionHeight === undefined && parsed.height !== undefined) {
        anchor.RegionHeight = parsed.height;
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
  const beatId = readTrimmedParam(params, 'beatId');
  const lineId = readTrimmedParam(params, 'lineId');
  const startOffsetTicks = parseFiniteNonNegativeInt(readTrimmedParam(params, 'startOffsetTicks'));
  const endOffsetTicks = parseFiniteNonNegativeInt(readTrimmedParam(params, 'endOffsetTicks'));
  const variantId = readTrimmedParam(params, 'variantId');
  const renditionId = readTrimmedParam(params, 'renditionId');
  const regionX = parseNormalizedUnitFloat(readTrimmedParam(params, 'regionX'));
  const regionY = parseNormalizedUnitFloat(readTrimmedParam(params, 'regionY'));
  const regionWidth = parseNormalizedUnitFloat(readTrimmedParam(params, 'regionWidth'));
  const regionHeight = parseNormalizedUnitFloat(readTrimmedParam(params, 'regionHeight'));

  if (blockId) { anchor.BlockID = blockId; hasField = true; }
  if (heading) { anchor.Heading = heading; hasField = true; }
  if (sheet) { anchor.Sheet = sheet; hasField = true; }
  if (range) { anchor.Range = range; hasField = true; }
  if (slideId) { anchor.SlideID = slideId; hasField = true; }
  if (elementId) { anchor.ElementID = elementId; hasField = true; }
  if (beatId) { anchor.BeatID = beatId; anchor.AnchorType = 'TimelineRange'; hasField = true; }
  if (lineId) { anchor.LineID = lineId; anchor.AnchorType = 'TimelineRange'; hasField = true; }
  if (startOffsetTicks !== undefined) { anchor.StartOffsetTicks = startOffsetTicks; anchor.AnchorType = 'TimelineRange'; hasField = true; }
  if (endOffsetTicks !== undefined) {
    anchor.EndOffsetTicks =
      startOffsetTicks !== undefined ? Math.max(startOffsetTicks, endOffsetTicks) : endOffsetTicks;
    anchor.AnchorType = 'TimelineRange';
    hasField = true;
  }
  if (variantId) { anchor.VariantID = variantId; anchor.AnchorType = 'ImageRegion'; hasField = true; }
  if (renditionId) { anchor.RenditionID = renditionId; anchor.AnchorType = 'ImageRegion'; hasField = true; }
  if (regionX !== undefined) { anchor.RegionX = regionX; anchor.AnchorType = 'ImageRegion'; hasField = true; }
  if (regionY !== undefined) { anchor.RegionY = regionY; anchor.AnchorType = 'ImageRegion'; hasField = true; }
  if (regionWidth !== undefined) { anchor.RegionWidth = regionWidth; anchor.AnchorType = 'ImageRegion'; hasField = true; }
  if (regionHeight !== undefined) { anchor.RegionHeight = regionHeight; anchor.AnchorType = 'ImageRegion'; hasField = true; }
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
    a.AnchorType === b.AnchorType &&
    a.Sheet === b.Sheet &&
    a.Range === b.Range &&
    a.SlideNumber === b.SlideNumber &&
    a.SlideID === b.SlideID &&
    a.ElementID === b.ElementID &&
    a.Heading === b.Heading &&
    a.BlockID === b.BlockID &&
    a.BeatID === b.BeatID &&
    a.LineID === b.LineID &&
    a.StartOffsetTicks === b.StartOffsetTicks &&
    a.EndOffsetTicks === b.EndOffsetTicks &&
    a.VariantID === b.VariantID &&
    a.RenditionID === b.RenditionID &&
    a.RegionX === b.RegionX &&
    a.RegionY === b.RegionY &&
    a.RegionWidth === b.RegionWidth &&
    a.RegionHeight === b.RegionHeight &&
    a.HighlightMs === b.HighlightMs &&
    a.OpenComments === b.OpenComments &&
    a.ConversationID === b.ConversationID &&
    a.ConversationDetailID === b.ConversationDetailID &&
    a.SuggestionID === b.SuggestionID
  );
}
