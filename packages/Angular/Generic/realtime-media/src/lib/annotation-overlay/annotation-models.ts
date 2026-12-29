/**
 * @fileoverview Vendor-neutral normalized `0..1` vector annotation geometry, projection, and SVG path
 * helpers for {@link MediaAnnotationOverlayComponent}.
 *
 * @module @memberjunction/ng-realtime-media
 */

/** Normalized `0..1` lower coordinate bound. */
export const MEDIA_ANNOTATION_MIN_COORD = 0; // Normalized top/left viewport edge
/** Normalized `0..1` upper coordinate bound. */
export const MEDIA_ANNOTATION_MAX_COORD = 1; // Normalized bottom/right viewport edge
/** SVG viewBox extent used to project `[0, 1]` points with sub-pixel precision. */
export const MEDIA_ANNOTATION_VIEWBOX_SIZE = 1000; // 1000x1000 SVG coordinate grid for normalized 0..1 strokes
/** Default fade-out duration (ms) for ephemeral laser-pointer strokes. */
export const DEFAULT_MEDIA_LASER_FADE_MS = 1500; // 1.5s auto-fade duration for laser pointer trails

/** Drawing tool supported by `<mj-media-annotation-overlay>`. */
export type MediaAnnotationTool = 'pen' | 'highlighter' | 'arrow' | 'box' | 'laser';

/** A single normalized `0..1` point relative to the rendered media rectangle. */
export interface MediaAnnotationPoint {
  /** Normalized X coordinate in `[0, 1]`. */
  X: number;
  /** Normalized Y coordinate in `[0, 1]`. */
  Y: number;
}

/** A committed or ephemeral vector annotation stroke. */
export interface MediaAnnotationStroke {
  /** Unique stroke identifier. */
  ID: string;
  /** Participant identity of the stroke author. */
  AuthorIdentity: string;
  /** Optional display name of the stroke author. */
  AuthorDisplayName?: string;
  /** Drawing tool used to create this stroke. */
  Tool: MediaAnnotationTool;
  /** Semantic CSS color value (e.g. `var(--mj-status-error)`). */
  Color: string;
  /** Base stroke width in SVG viewBox units. */
  Width: number;
  /** Ordered normalized `0..1` points defining the stroke. */
  Points: readonly MediaAnnotationPoint[];
  /** Epoch-ms timestamp when the stroke was created. */
  CreatedAt: number;
}

/** Pixel rectangle of the fitted media surface inside its container. */
export interface MediaAnnotationViewportRect {
  Left: number;
  Top: number;
  Width: number;
  Height: number;
}

/** Preset semantic color token options for annotation drawing. */
export interface MediaAnnotationColorOption {
  /** Accessible label for the swatch. */
  Label: string;
  /** Semantic `--mj-*` CSS custom property color value. */
  Value: string;
}

/** Default semantic color palette for `<mj-media-annotation-overlay>`. */
export const MEDIA_ANNOTATION_COLOR_OPTIONS: readonly MediaAnnotationColorOption[] = [
  { Label: 'Red', Value: 'var(--mj-status-error)' },
  { Label: 'Blue', Value: 'var(--mj-brand-primary)' },
  { Label: 'Green', Value: 'var(--mj-status-success)' },
  { Label: 'Amber', Value: 'var(--mj-status-warning)' },
  { Label: 'White', Value: 'var(--mj-text-inverse)' },
];

/** Clamps a numeric coordinate into `[0, 1]`, treating non-finite numbers as `0`. */
export function ClampAnnotationCoord(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return MEDIA_ANNOTATION_MIN_COORD;
  }
  return Math.min(MEDIA_ANNOTATION_MAX_COORD, Math.max(MEDIA_ANNOTATION_MIN_COORD, value));
}

/** Maps a browser pointer `(clientX, clientY)` onto a normalized `0..1` point within `rect`. */
export function ClientPointToNormalized(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>
): MediaAnnotationPoint {
  if (rect.width <= 0 || rect.height <= 0) {
    return { X: 0, Y: 0 };
  }
  return {
    X: ClampAnnotationCoord((clientX - rect.left) / rect.width),
    Y: ClampAnnotationCoord((clientY - rect.top) / rect.height),
  };
}

/**
 * Computes the exact rendered media rectangle (`object-fit: contain`) inside a container of size
 * `containerWidth × containerHeight` for an intrinsic media aspect of `mediaWidth × mediaHeight`.
 * When `mediaWidth` or `mediaHeight` is unknown (`<= 0`), returns the full container box.
 */
export function ComputeContainedMediaRect(
  containerWidth: number,
  containerHeight: number,
  mediaWidth = 0,
  mediaHeight = 0
): MediaAnnotationViewportRect {
  if (containerWidth <= 0 || containerHeight <= 0) {
    return { Left: 0, Top: 0, Width: 0, Height: 0 };
  }
  if (mediaWidth <= 0 || mediaHeight <= 0) {
    return { Left: 0, Top: 0, Width: containerWidth, Height: containerHeight };
  }
  const containerAspect = containerWidth / containerHeight;
  const mediaAspect = mediaWidth / mediaHeight;
  if (containerAspect > mediaAspect) {
    const height = containerHeight;
    const width = height * mediaAspect;
    return {
      Left: (containerWidth - width) / 2,
      Top: 0,
      Width: width,
      Height: height,
    };
  }
  const width = containerWidth;
  const height = width / mediaAspect;
  return {
    Left: 0,
    Top: (containerHeight - height) / 2,
    Width: width,
    Height: height,
  };
}

/** Converts normalized `0..1` points into an SVG `path` `d` string in `0..1000` viewBox coordinates. */
export function BuildAnnotationSvgPath(points: readonly MediaAnnotationPoint[]): string {
  if (points.length === 0) {
    return '';
  }
  const first = points[0];
  const startX = (ClampAnnotationCoord(first.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE).toFixed(2);
  const startY = (ClampAnnotationCoord(first.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE).toFixed(2);
  if (points.length === 1) {
    return `M ${startX} ${startY} L ${startX} ${startY}`;
  }
  const segments = points.slice(1).map((pt) => {
    const px = (ClampAnnotationCoord(pt.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE).toFixed(2);
    const py = (ClampAnnotationCoord(pt.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE).toFixed(2);
    return `L ${px} ${py}`;
  });
  return `M ${startX} ${startY} ${segments.join(' ')}`;
}

/** Computes a bounding rectangle in `0..1000` SVG coordinates for a `box` stroke. */
export function ComputeAnnotationBoxSvgRect(points: readonly MediaAnnotationPoint[]): {
  X: number;
  Y: number;
  Width: number;
  Height: number;
} {
  if (points.length === 0) {
    return { X: 0, Y: 0, Width: 0, Height: 0 };
  }
  const start = points[0];
  const end = points[points.length - 1];
  const x1 = ClampAnnotationCoord(start.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const y1 = ClampAnnotationCoord(start.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const x2 = ClampAnnotationCoord(end.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const y2 = ClampAnnotationCoord(end.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  return {
    X: Math.min(x1, x2),
    Y: Math.min(y1, y2),
    Width: Math.abs(x2 - x1),
    Height: Math.abs(y2 - y1),
  };
}

/** Computes SVG polygon points string for an arrowhead at the tip of an `arrow` stroke. */
export function ComputeAnnotationArrowHeadPoints(
  points: readonly MediaAnnotationPoint[],
  headLength = 22
): string {
  if (points.length < 2) {
    return '';
  }
  const start = points[0];
  const end = points[points.length - 1];
  const x1 = ClampAnnotationCoord(start.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const y1 = ClampAnnotationCoord(start.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const x2 = ClampAnnotationCoord(end.X) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const y2 = ClampAnnotationCoord(end.Y) * MEDIA_ANNOTATION_VIEWBOX_SIZE;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) {
    return '';
  }
  const angle = Math.atan2(dy, dx);
  const spread = Math.PI / 6;
  const leftX = (x2 - headLength * Math.cos(angle - spread)).toFixed(2);
  const leftY = (y2 - headLength * Math.sin(angle - spread)).toFixed(2);
  const rightX = (x2 - headLength * Math.cos(angle + spread)).toFixed(2);
  const rightY = (y2 - headLength * Math.sin(angle + spread)).toFixed(2);
  return `${x2.toFixed(2)},${y2.toFixed(2)} ${leftX},${leftY} ${rightX},${rightY}`;
}
