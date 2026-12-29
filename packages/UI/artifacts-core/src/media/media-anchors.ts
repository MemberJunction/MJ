/**
 * Pure L0 timecode-anchored (`TimelineRange`) and region-pinned (`ImageRegion`) comment anchor
 * models, strict bounds validation, and dynamic timeline recomputation.
 *
 * Aligns directly with `MJ: Conversations.AnchorType` values `'TimelineRange'` and `'ImageRegion'`.
 */

import { UuidsEqual } from '../common/uuid.js';
import type { MediaProjectSpec } from './media-project-spec.js';
import { ComputeMediaMasterTimeline } from './media-timeline.js';

/** Timecode-anchored comment targeting a beat or narration line span on Audio/Video timelines. */
export interface MediaTimelineRangeAnchor {
  AnchorType: 'TimelineRange';
  BeatID: string;
  LineID?: string;
  /** Offset in integer ticks relative to the start of the anchored line (or beat when `LineID` is omitted). */
  StartOffsetTicks: number;
  /** End offset in integer ticks relative to the same anchor origin (`>= StartOffsetTicks`). */
  EndOffsetTicks: number;
  QuotedText?: string;
  ComputedStartSec?: number;
  ComputedEndSec?: number;
}

/** Region-pinned comment targeting a normalized `[0..1]` pin or box on an Image Production variant. */
export interface MediaImageRegionAnchor {
  AnchorType: 'ImageRegion';
  VariantID: string;
  RenditionID?: string;
  /** Normalized horizontal coordinate in `[0, 1]`. */
  X: number;
  /** Normalized vertical coordinate in `[0, 1]`. */
  Y: number;
  /** Optional normalized box width in `[0, 1]` satisfying `X + Width <= 1`. */
  Width?: number;
  /** Optional normalized box height in `[0, 1]` satisfying `Y + Height <= 1`. */
  Height?: number;
  Label?: string;
}

/** Discriminated union of collaborative comment anchors across Image, Video, and Audio productions. */
export type MediaCommentAnchor = MediaTimelineRangeAnchor | MediaImageRegionAnchor;

/** Result returned by Media comment anchor validators. */
export interface MediaAnchorValidationResult {
  Valid: boolean;
  Errors: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isUnitCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Validates a `TimelineRange` anchor, checking non-empty `BeatID`, non-negative integer tick
 * offsets (`EndOffsetTicks >= StartOffsetTicks`), and optional referential integrity against `spec`.
 */
export function ValidateMediaTimelineRangeAnchor(
  input: unknown,
  spec?: MediaProjectSpec,
): MediaAnchorValidationResult {
  const errors: string[] = [];
  if (!isPlainRecord(input) || input.AnchorType !== 'TimelineRange') {
    return { Valid: false, Errors: ['Anchor must be an object with AnchorType === "TimelineRange".'] };
  }

  const beatId = typeof input.BeatID === 'string' ? input.BeatID.trim() : '';
  if (!beatId) {
    errors.push('BeatID must be a non-empty string.');
  }

  const startTicks = input.StartOffsetTicks;
  const endTicks = input.EndOffsetTicks;
  if (typeof startTicks !== 'number' || !Number.isInteger(startTicks) || startTicks < 0) {
    errors.push('StartOffsetTicks must be a non-negative integer.');
  }
  if (typeof endTicks !== 'number' || !Number.isInteger(endTicks) || endTicks < 0) {
    errors.push('EndOffsetTicks must be a non-negative integer.');
  }
  if (
    typeof startTicks === 'number' &&
    typeof endTicks === 'number' &&
    Number.isInteger(startTicks) &&
    Number.isInteger(endTicks) &&
    endTicks < startTicks
  ) {
    errors.push('EndOffsetTicks must be greater than or equal to StartOffsetTicks.');
  }

  const lineId = input.LineID;
  if (lineId !== undefined && (typeof lineId !== 'string' || lineId.trim().length === 0)) {
    errors.push('LineID must be a non-empty string when provided.');
  }

  if (spec && errors.length === 0) {
    validateTimelineAnchorAgainstSpec(spec, beatId, typeof lineId === 'string' ? lineId.trim() : undefined, errors);
  }

  return { Valid: errors.length === 0, Errors: errors };
}

function validateTimelineAnchorAgainstSpec(
  spec: MediaProjectSpec,
  beatId: string,
  lineId: string | undefined,
  errors: string[],
): void {
  if (spec.MediaKind === 'image') {
    errors.push('TimelineRange anchors are only valid on video or audio Media projects.');
    return;
  }
  const timeline = ComputeMediaMasterTimeline(spec);
  if (!timeline.BeatsById[beatId]) {
    errors.push(`Anchored BeatID "${beatId}" does not exist or is soft-deleted.`);
  }
  if (lineId && !timeline.LinesById[lineId]) {
    errors.push(`Anchored LineID "${lineId}" does not exist or is soft-deleted.`);
  }
}

/**
 * Validates an `ImageRegion` anchor, strictly enforcing normalized `[0..1]` coordinates (`X`, `Y`,
 * optional `Width` with `X + Width <= 1`, optional `Height` with `Y + Height <= 1`) and optional
 * variant/rendition verification against `spec`.
 */
export function ValidateMediaImageRegionAnchor(
  input: unknown,
  spec?: MediaProjectSpec,
): MediaAnchorValidationResult {
  const errors: string[] = [];
  if (!isPlainRecord(input) || input.AnchorType !== 'ImageRegion') {
    return { Valid: false, Errors: ['Anchor must be an object with AnchorType === "ImageRegion".'] };
  }

  const variantId = typeof input.VariantID === 'string' ? input.VariantID.trim() : '';
  if (!variantId) {
    errors.push('VariantID must be a non-empty string.');
  }

  const xValid = isUnitCoordinate(input.X);
  const yValid = isUnitCoordinate(input.Y);
  if (!xValid) {
    errors.push('X must be a finite normalized coordinate in [0, 1].');
  }
  if (!yValid) {
    errors.push('Y must be a finite normalized coordinate in [0, 1].');
  }

  if (input.Width !== undefined) {
    if (!isUnitCoordinate(input.Width)) {
      errors.push('Width must be a finite normalized extent in [0, 1].');
    } else if (xValid && (input.X as number) + input.Width > 1) {
      errors.push('X + Width must not exceed 1.');
    }
  }

  if (input.Height !== undefined) {
    if (!isUnitCoordinate(input.Height)) {
      errors.push('Height must be a finite normalized extent in [0, 1].');
    } else if (yValid && (input.Y as number) + input.Height > 1) {
      errors.push('Y + Height must not exceed 1.');
    }
  }

  if (spec && errors.length === 0) {
    validateImageAnchorAgainstSpec(
      spec,
      variantId,
      typeof input.RenditionID === 'string' ? input.RenditionID : undefined,
      errors,
    );
  }

  return { Valid: errors.length === 0, Errors: errors };
}

function validateImageAnchorAgainstSpec(
  spec: MediaProjectSpec,
  variantId: string,
  renditionId: string | undefined,
  errors: string[],
): void {
  if (spec.MediaKind !== 'image') {
    errors.push('ImageRegion anchors are only valid on image Media projects.');
    return;
  }
  const variant = spec.Image.VariantsById[variantId];
  const isDeleted =
    variant !== undefined &&
    variant.DeletedAt !== undefined &&
    variant.DeletedAt !== null &&
    (typeof variant.DeletedAt !== 'string' || variant.DeletedAt.trim().length > 0);
  if (!variant || isDeleted) {
    errors.push(`Anchored VariantID "${variantId}" does not exist or is soft-deleted.`);
    return;
  }
  if (renditionId && variant.RenditionID && !UuidsEqual(renditionId, variant.RenditionID)) {
    errors.push(`Anchored RenditionID "${renditionId}" does not match variant rendition "${variant.RenditionID}".`);
  }
}

/**
 * Validates either a `TimelineRange` or `ImageRegion` comment anchor.
 */
export function ValidateMediaCommentAnchor(
  input: unknown,
  spec?: MediaProjectSpec,
): MediaAnchorValidationResult {
  if (!isPlainRecord(input)) {
    return { Valid: false, Errors: ['Media comment anchor must be an object.'] };
  }
  if (input.AnchorType === 'TimelineRange') {
    return ValidateMediaTimelineRangeAnchor(input, spec);
  }
  if (input.AnchorType === 'ImageRegion') {
    return ValidateMediaImageRegionAnchor(input, spec);
  }
  return {
    Valid: false,
    Errors: ['AnchorType must be "TimelineRange" or "ImageRegion".'],
  };
}

/**
 * Recomputes `ComputedStartSec` and `ComputedEndSec` for a `MediaTimelineRangeAnchor` against
 * `spec`'s current derived master timeline.
 *
 * When earlier beats are reordered, inserted, shortened, or lengthened, downstream anchors shift
 * their derived seconds cleanly while preserving their beat/line anchor identity and tick offsets.
 * When `LineID` is specified but cannot be resolved on the active timeline (for example, the line
 * or its owning beat was soft-deleted), `ComputedStartSec` and `ComputedEndSec` are cleared to
 * `undefined` rather than applying line-relative offsets to the beat start.
 */
export function RecomputeTimelineAnchorSeconds(
  spec: MediaProjectSpec,
  anchor: MediaTimelineRangeAnchor,
): MediaTimelineRangeAnchor {
  const timeline = ComputeMediaMasterTimeline(spec);

  if (anchor.LineID !== undefined) {
    const lineId = anchor.LineID.trim();
    const lineEntry = lineId.length > 0 ? timeline.LinesById[lineId] : undefined;
    if (!lineEntry) {
      return {
        ...anchor,
        ComputedStartSec: undefined,
        ComputedEndSec: undefined,
      };
    }
    const startTicks = lineEntry.StartTicks + anchor.StartOffsetTicks;
    const endTicks = lineEntry.StartTicks + anchor.EndOffsetTicks;
    return {
      ...anchor,
      BeatID: lineEntry.BeatID,
      ComputedStartSec: startTicks / timeline.TicksPerSecond,
      ComputedEndSec: endTicks / timeline.TicksPerSecond,
    };
  }

  const beatEntry = timeline.BeatsById[anchor.BeatID];
  if (beatEntry) {
    const startTicks = beatEntry.StartTicks + anchor.StartOffsetTicks;
    const endTicks = beatEntry.StartTicks + anchor.EndOffsetTicks;
    return {
      ...anchor,
      ComputedStartSec: startTicks / timeline.TicksPerSecond,
      ComputedEndSec: endTicks / timeline.TicksPerSecond,
    };
  }

  return {
    ...anchor,
    ComputedStartSec: undefined,
    ComputedEndSec: undefined,
  };
}
