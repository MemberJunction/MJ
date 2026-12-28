/**
 * @fileoverview Precision grounding, visual miss-detection, 1:1 native zoom-crop,
 * and post-click frame-stability helpers for {@link RunDesktopControlGoal}.
 */

/** Shared monitor bounds in logical OS coordinates. */
export interface SharedDisplayRect {
  readonly X: number;
  readonly Y: number;
  readonly Width: number;
  readonly Height: number;
  readonly ScaleFactor?: number;
  readonly DisplayId?: string;
}

/** Normalized accessibility node shape returned by the desktop control bridge. */
export interface AccessibilityTreeNodeLike {
  readonly Role?: string;
  readonly Subrole?: string;
  readonly Name?: string;
  readonly Description?: string;
  readonly Value?: string;
  readonly MinValue?: number;
  readonly MaxValue?: number;
  readonly Enabled?: boolean;
  readonly Focused?: boolean;
  readonly Selected?: boolean;
  readonly IsPasswordField?: boolean;
  readonly Bounds?: {
    readonly X?: number;
    readonly Y?: number;
    readonly Width?: number;
    readonly Height?: number;
  };
  readonly Children?: readonly AccessibilityTreeNodeLike[];
}

/** Grounded interactive UI element normalized to the shared display's `0..1000` coordinate space. */
export interface GroundedAccessibilityElement {
  readonly Index: number;
  readonly Role: string;
  readonly ShortRole: string;
  readonly Label: string;
  readonly CenterX: number;
  readonly CenterY: number;
  readonly Width: number;
  readonly Height: number;
  readonly Enabled: boolean;
  readonly Focused: boolean;
  readonly Selected: boolean;
  readonly Value?: string;
  readonly MinValue?: number;
  readonly MaxValue?: number;
  readonly PriorityTier: 1 | 2;
}

/** Downsampled grayscale thumbnail used for fast frame-to-frame pixel MAD comparisons. */
export interface FrameLumaSample {
  readonly Width: number;
  readonly Height: number;
  readonly Pixels: Uint8Array;
}

/** Prepared planner frame alongside natural screenshot dimensions and optional grayscale thumbnail. */
export interface PreparedDesktopFrame {
  readonly Base64: string;
  readonly MimeType: string;
  readonly Width: number;
  readonly Height: number;
  readonly NaturalWidth: number;
  readonly NaturalHeight: number;
  readonly LumaSample: FrameLumaSample | null;
}

/** Pixel difference metrics between two frames (both normalized to `0..1`). */
export interface FramePixelDiffMetrics {
  readonly GlobalMad: number;
  readonly LocalMad: number;
  readonly HasVisualChange: boolean;
  readonly IsLargeTransition: boolean;
}

/** Deterministic crop geometry mapping between full-screen normalized, logical, and raw pixel spaces. */
export interface ZoomCropRect {
  readonly NormX: number;
  readonly NormY: number;
  readonly NormWidth: number;
  readonly NormHeight: number;
  readonly LogicalX: number;
  readonly LogicalY: number;
  readonly LogicalWidth: number;
  readonly LogicalHeight: number;
  readonly PixelX: number;
  readonly PixelY: number;
  readonly PixelWidth: number;
  readonly PixelHeight: number;
}

/** Rendered 1:1 native zoom-crop image annotated with a `0..1000` coordinate grid. */
export interface RenderedZoomCrop {
  readonly Base64: string;
  readonly MimeType: string;
  readonly Crop: ZoomCropRect;
}

/** Pluggable image preparation and 1:1 zoom-crop renderer (DOM canvas in browser; mockable in Node tests). */
export interface DesktopGoalFrameProcessor {
  PrepareFrame(rawBase64: string): Promise<PreparedDesktopFrame>;
  RenderZoomCrop(
    rawBase64: string,
    crop: ZoomCropRect,
    missedClickNorm?: { readonly X: number; readonly Y: number }
  ): Promise<RenderedZoomCrop | null>;
}

/** Result returned by {@link WaitForPostClickSettle}. */
export interface PostClickSettleResult {
  readonly Snapshot: Record<string, unknown>;
  readonly ActiveWindowRes: Record<string, unknown>;
  readonly PreparedFrame: PreparedDesktopFrame | null;
  readonly SettlePolls: number;
  readonly TotalWaitMs: number;
  readonly Aborted: boolean;
}

/** Maximum screenshot width/height sent to the vision planner (1600px preserves small controls on 4K/5K displays). */
export const MAX_SCREENSHOT_DIMENSION = 1600; // Upgraded from 1280px so tiny swatches/radios on 4K/5K screens stay crisp

/** Balanced JPEG compression quality for full-frame planner screenshots. */
export const FULL_FRAME_JPEG_QUALITY = 0.82; // Higher fidelity than 0.72 so compact text and micro-controls remain legible

/** Default logical size (width and height in DIP) for 1:1 native zoom-crop regions. */
export const DEFAULT_ZOOM_CROP_LOGICAL_SIZE = 400; // 400x400 logical DIP region gives ~2px visual reading accuracy on 0..1000 grid

/** Default maximum accessibility elements included in the planner prompt (~300-600 tokens). */
export const DEFAULT_AX_CATALOG_MAX_ELEMENTS = 60; // Keeps grounded AX catalog compact (~300-600 tokens) while covering all visible controls

/** Initial post-click settle wait before inspecting screen stability. */
export const INITIAL_CLICK_SETTLE_MS = 200; // Standard UI click settle delay (zero added latency for fast clicks)

/** Poll interval between rapid snapshots when an OS transition or display resize is in progress. */
export const SETTLE_POLL_INTERVAL_MS = 250; // 250ms cadence to detect when display scaling or sheet animation finishes

/** Maximum total settle wait across rapid polls before proceeding. */
export const MAX_SETTLE_WAIT_MS = 1500; // Hard 1.5s upper bound so animations never stall desktop control

const NORMALIZED_SCALE = 1000; // Normalized 0..1000 planner coordinate space
const DEFAULT_FALLBACK_HEIGHT = 900; // Fallback logical height when image dimensions cannot be decoded in headless mode
const IMAGE_DECODE_TIMEOUT_MS = 1500; // Upper bound waiting for browser Image onload/onerror
const LUMA_SAMPLE_SIZE = 128; // 128x128 grayscale thumbnail (~16KB) balances speed (<1ms) and small-target sensitivity
const LOCAL_PATCH_RADIUS_CELLS = 8; // +/-8 cells (~12.5% of screen) centered on click captures local swatch/checkbox changes
const CLICK_MISS_GLOBAL_MAD_THRESHOLD = 0.004; // Global MAD below 0.4% luminance shift indicates screen did not change
const CLICK_MISS_LOCAL_MAD_THRESHOLD = 0.006; // Local patch MAD below 0.6% luminance shift indicates click target did not react
const SETTLE_LARGE_TRANSITION_MAD = 0.06; // >= 6% full-screen shift signals an animation/sheet/display-scale transition
const SETTLE_STABLE_MAD_THRESHOLD = 0.008; // Consecutive frames within 0.8% MAD indicate screen animation has settled
const ZOOM_CROP_JPEG_QUALITY = 0.9; // High JPEG quality for 1:1 native zoom-crop grid legibility
const MAX_ZOOM_OUTPUT_DIMENSION = 800; // Cap 2x Retina 400 DIP crop at 800 physical pixels (exact 1:1 native detail)
const MIN_ZOOM_OUTPUT_DIMENSION = 400; // Minimum output dimension so grid labels remain sharp on 1x displays
const MAX_AX_LABEL_CHARS = 40; // Keep individual element labels concise in the planner prompt
const MAX_AX_CATALOG_CHARS = 2400; // Hard character cap (~550 tokens) preventing oversized prompts on dense apps
const AX_DEDUP_DISTANCE_UNITS = 2; // Collapse duplicate wrappers whose normalized centers are within 2 units

const TIER1_ROLE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  axbutton: 'button',
  axradiobutton: 'radio',
  axcheckbox: 'checkbox',
  axpopupbutton: 'popup',
  axmenubutton: 'menubutton',
  axmenuitem: 'menuitem',
  axtab: 'tab',
  axslider: 'slider',
  axswitch: 'switch',
  axtextfield: 'textfield',
  axsearchfield: 'search',
  axtextarea: 'textarea',
  axcombobox: 'combobox',
  axlink: 'link',
  axdisclosuretriangle: 'disclosure',
  axincrementor: 'stepper',
  axcolorwell: 'colorwell',
  axsegmentedcontrol: 'segmented',
  'controltype.button': 'button',
  'controltype.radiobutton': 'radio',
  'controltype.checkbox': 'checkbox',
  'controltype.combobox': 'combobox',
  'controltype.menuitem': 'menuitem',
  'controltype.tabitem': 'tab',
  'controltype.slider': 'slider',
  'controltype.edit': 'textfield',
  'controltype.hyperlink': 'link',
  'controltype.splitbutton': 'button',
  'push button': 'button',
  'radio button': 'radio',
  'check box': 'checkbox',
  'combo box': 'combobox',
  'menu item': 'menuitem',
  'page tab': 'tab',
  slider: 'slider',
  text: 'textfield',
  entry: 'textfield',
  link: 'link',
  'toggle button': 'switch',
  'spin button': 'stepper',
});

const TIER2_ROLE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  axrow: 'row',
  axcell: 'cell',
  axoutlinerow: 'row',
  axmenubaritem: 'menubar',
  'controltype.listitem': 'row',
  'controltype.treeitem': 'row',
  'controltype.dataitem': 'cell',
  'list item': 'row',
  'table cell': 'cell',
  'tree item': 'row',
});

/**
 * Extracts interactive OS accessibility elements within `displayBounds`, normalized to `0..1000`
 * coordinates, prioritized for clickable controls and scrubbed of password fields.
 */
export function ExtractInteractiveAccessibilityElements(
  root: AccessibilityTreeNodeLike | null | undefined,
  displayBounds: SharedDisplayRect,
  maxElements: number = DEFAULT_AX_CATALOG_MAX_ELEMENTS
): GroundedAccessibilityElement[] {
  if (!root || displayBounds.Width <= 0 || displayBounds.Height <= 0 || maxElements <= 0) {
    return [];
  }
  const candidates: Array<Omit<GroundedAccessibilityElement, 'Index'>> = [];
  collectInteractiveCandidates(root, displayBounds, candidates);
  candidates.sort(compareAccessibilityCandidates);

  const deduped: GroundedAccessibilityElement[] = [];
  for (const item of candidates) {
    if (deduped.length >= maxElements) {
      break;
    }
    if (isDuplicateElement(deduped, item)) {
      continue;
    }
    deduped.push({ Index: deduped.length + 1, ...item });
  }
  return deduped;
}

/**
 * Formats an OS accessibility tree into a compact, deterministic prompt block of grounded
 * `0..1000` normalized interactive targets (e.g., `[#1] radio "Pink" center=(326,626) size=(6x11)`).
 */
export function FormatAccessibilityCatalog(
  root: AccessibilityTreeNodeLike | null | undefined,
  displayBounds: SharedDisplayRect,
  maxElements: number = DEFAULT_AX_CATALOG_MAX_ELEMENTS
): string {
  const elements = ExtractInteractiveAccessibilityElements(root, displayBounds, maxElements);
  if (elements.length === 0) {
    return '';
  }
  const lines: string[] = [];
  let charCount = 0;
  for (const el of elements) {
    const line = formatSingleAccessibilityLine(el);
    if (charCount + line.length + 1 > MAX_AX_CATALOG_CHARS && lines.length > 0) {
      break;
    }
    lines.push(line);
    charCount += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * Computes a clamped 1:1 native zoom-crop rectangle in logical, raw-pixel, and normalized `0..1000`
 * spaces centered around `(centerNormX, centerNormY)`.
 */
export function ComputeZoomCropRect(params: {
  readonly CenterNormX: number;
  readonly CenterNormY: number;
  readonly LogicalWidth: number;
  readonly LogicalHeight: number;
  readonly RawImageWidth: number;
  readonly RawImageHeight: number;
  readonly CropLogicalSize?: number;
}): ZoomCropRect {
  const logicalWidth = Math.max(1, params.LogicalWidth);
  const logicalHeight = Math.max(1, params.LogicalHeight);
  const rawWidth = Math.max(1, params.RawImageWidth);
  const rawHeight = Math.max(1, params.RawImageHeight);
  const desiredSize = Math.max(1, Math.round(params.CropLogicalSize ?? DEFAULT_ZOOM_CROP_LOGICAL_SIZE));
  const cropLogicalW = Math.min(logicalWidth, desiredSize);
  const cropLogicalH = Math.min(logicalHeight, desiredSize);

  const centerLogX = (clampUnit(params.CenterNormX, 0, NORMALIZED_SCALE) / NORMALIZED_SCALE) * logicalWidth;
  const centerLogY = (clampUnit(params.CenterNormY, 0, NORMALIZED_SCALE) / NORMALIZED_SCALE) * logicalHeight;
  const logicalX = clampUnit(Math.round(centerLogX - cropLogicalW / 2), 0, Math.max(0, logicalWidth - cropLogicalW));
  const logicalY = clampUnit(Math.round(centerLogY - cropLogicalH / 2), 0, Math.max(0, logicalHeight - cropLogicalH));

  const scaleX = rawWidth / logicalWidth;
  const scaleY = rawHeight / logicalHeight;
  const pixelX = clampUnit(Math.round(logicalX * scaleX), 0, Math.max(0, rawWidth - 1));
  const pixelY = clampUnit(Math.round(logicalY * scaleY), 0, Math.max(0, rawHeight - 1));
  const pixelWidth = clampUnit(Math.round(cropLogicalW * scaleX), 1, Math.max(1, rawWidth - pixelX));
  const pixelHeight = clampUnit(Math.round(cropLogicalH * scaleY), 1, Math.max(1, rawHeight - pixelY));

  return {
    NormX: (logicalX / logicalWidth) * NORMALIZED_SCALE,
    NormY: (logicalY / logicalHeight) * NORMALIZED_SCALE,
    NormWidth: (cropLogicalW / logicalWidth) * NORMALIZED_SCALE,
    NormHeight: (cropLogicalH / logicalHeight) * NORMALIZED_SCALE,
    LogicalX: logicalX,
    LogicalY: logicalY,
    LogicalWidth: cropLogicalW,
    LogicalHeight: cropLogicalH,
    PixelX: pixelX,
    PixelY: pixelY,
    PixelWidth: pixelWidth,
    PixelHeight: pixelHeight,
  };
}

/**
 * Maps `(cropX, cropY)` returned in a zoomed crop's `0..1000` coordinate grid deterministically
 * back into full-screen normalized `0..1000` coordinates (preserving sub-unit precision).
 */
export function MapZoomCropToNormalized(
  crop: ZoomCropRect,
  cropX: number,
  cropY: number
): { readonly X: number; readonly Y: number } {
  const clampedX = clampUnit(cropX, 0, NORMALIZED_SCALE);
  const clampedY = clampUnit(cropY, 0, NORMALIZED_SCALE);
  return {
    X: clampUnit(crop.NormX + (clampedX / NORMALIZED_SCALE) * crop.NormWidth, 0, NORMALIZED_SCALE),
    Y: clampUnit(crop.NormY + (clampedY / NORMALIZED_SCALE) * crop.NormHeight, 0, NORMALIZED_SCALE),
  };
}

/** Maps a full-screen normalized `0..1000` point into a zoomed crop's `0..1000` grid coordinates. */
export function MapNormalizedToZoomCrop(
  crop: ZoomCropRect,
  fullNormX: number,
  fullNormY: number
): { readonly X: number; readonly Y: number } | null {
  if (crop.NormWidth <= 0 || crop.NormHeight <= 0) {
    return null;
  }
  const relX = ((fullNormX - crop.NormX) / crop.NormWidth) * NORMALIZED_SCALE;
  const relY = ((fullNormY - crop.NormY) / crop.NormHeight) * NORMALIZED_SCALE;
  if (relX < 0 || relX > NORMALIZED_SCALE || relY < 0 || relY > NORMALIZED_SCALE) {
    return null;
  }
  return { X: relX, Y: relY };
}

/** Maps a full-screen normalized `0..1000` coordinate to shared-display logical pixel coordinates. */
export function MapNormalizedToLogical(
  normX: number,
  normY: number,
  logicalWidth: number,
  logicalHeight: number
): { readonly X: number; readonly Y: number } {
  const x = clampUnit(Math.round((normX / NORMALIZED_SCALE) * logicalWidth), 0, Math.max(0, logicalWidth - 1));
  const y = clampUnit(Math.round((normY / NORMALIZED_SCALE) * logicalHeight), 0, Math.max(0, logicalHeight - 1));
  return { X: x, Y: y };
}

/** Computes global and click-localized grayscale MAD pixel differences between two frame samples. */
export function ComputeLumaDiff(
  before: FrameLumaSample | null | undefined,
  after: FrameLumaSample | null | undefined,
  focusNorm?: { readonly X: number; readonly Y: number }
): FramePixelDiffMetrics | null {
  if (
    !before ||
    !after ||
    before.Width !== after.Width ||
    before.Height !== after.Height ||
    before.Pixels.length !== after.Pixels.length ||
    before.Pixels.length === 0
  ) {
    return null;
  }
  const globalMad = computeRegionMad(before, after, 0, 0, before.Width - 1, before.Height - 1);
  let localMad = globalMad;
  if (focusNorm) {
    const cx = clampUnit(Math.round((focusNorm.X / NORMALIZED_SCALE) * (before.Width - 1)), 0, before.Width - 1);
    const cy = clampUnit(Math.round((focusNorm.Y / NORMALIZED_SCALE) * (before.Height - 1)), 0, before.Height - 1);
    localMad = computeRegionMad(
      before,
      after,
      Math.max(0, cx - LOCAL_PATCH_RADIUS_CELLS),
      Math.max(0, cy - LOCAL_PATCH_RADIUS_CELLS),
      Math.min(before.Width - 1, cx + LOCAL_PATCH_RADIUS_CELLS),
      Math.min(before.Height - 1, cy + LOCAL_PATCH_RADIUS_CELLS)
    );
  }
  const hasVisualChange =
    globalMad >= CLICK_MISS_GLOBAL_MAD_THRESHOLD || localMad >= CLICK_MISS_LOCAL_MAD_THRESHOLD;
  return {
    GlobalMad: globalMad,
    LocalMad: localMad,
    HasVisualChange: hasVisualChange,
    IsLargeTransition: globalMad >= SETTLE_LARGE_TRANSITION_MAD,
  };
}

/**
 * Waits `INITIAL_CLICK_SETTLE_MS` (200ms) after a click, captures a fresh screen snapshot,
 * and polls briefly (up to `MAX_SETTLE_WAIT_MS = 1500ms`) ONLY when the display bounds changed,
 * the active window is mid-transition, or a large screen animation is still settling.
 * Normal UI clicks that settle in `<= 200ms` incur zero extra latency.
 */
export async function WaitForPostClickSettle(params: {
  readonly CaptureObservation: () => Promise<{
    readonly Snapshot: Record<string, unknown>;
    readonly ActiveWindowRes: Record<string, unknown>;
  }>;
  readonly PrepareFrame: (rawBase64: string) => Promise<PreparedDesktopFrame>;
  readonly PreviousBounds: SharedDisplayRect | null;
  readonly PreviousActiveWindow?: Record<string, unknown>;
  readonly PreviousFrame: PreparedDesktopFrame | null;
  readonly Delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly Signal?: AbortSignal;
}): Promise<PostClickSettleResult> {
  let totalWaitMs = INITIAL_CLICK_SETTLE_MS;
  await params.Delay(INITIAL_CLICK_SETTLE_MS, params.Signal);
  if (params.Signal?.aborted) {
    return buildAbortedSettleResult(totalWaitMs);
  }

  let obs = await params.CaptureObservation();
  if (params.Signal?.aborted) {
    return buildAbortedSettleResult(totalWaitMs);
  }
  let prepared = await prepareSnapshotFrameIfAvailable(obs.Snapshot, params.PrepareFrame);
  if (params.Signal?.aborted) {
    return buildAbortedSettleResult(totalWaitMs);
  }

  const initialDiff = ComputeLumaDiff(params.PreviousFrame?.LumaSample, prepared?.LumaSample);
  const boundsChanged = didDisplayBoundsChange(params.PreviousBounds, extractBoundsFromSnap(obs.Snapshot));
  const windowTransitioning = isActiveWindowTransitioning(
    params.PreviousActiveWindow,
    extractActiveWindow(obs.ActiveWindowRes)
  );
  if (!boundsChanged && !windowTransitioning && !initialDiff?.IsLargeTransition) {
    return {
      Snapshot: obs.Snapshot,
      ActiveWindowRes: obs.ActiveWindowRes,
      PreparedFrame: prepared,
      SettlePolls: 0,
      TotalWaitMs: totalWaitMs,
      Aborted: false,
    };
  }

  return pollUntilFrameStabilizes({
    InitialObs: obs,
    InitialFrame: prepared,
    InitialWaitMs: totalWaitMs,
    PreviousActiveWindow: params.PreviousActiveWindow,
    CaptureObservation: params.CaptureObservation,
    PrepareFrame: params.PrepareFrame,
    Delay: params.Delay,
    Signal: params.Signal,
  });
}

/** Creates the default browser/canvas frame processor with safe headless Node fallback. */
export function CreateDefaultFrameProcessor(): DesktopGoalFrameProcessor {
  return {
    PrepareFrame: (rawBase64: string) => prepareFrameInBrowser(rawBase64),
    RenderZoomCrop: (rawBase64, crop, missedClickNorm) =>
      renderZoomCropInBrowser(rawBase64, crop, missedClickNorm),
  };
}

// ─── Internal Accessibility Tree Helpers ─────────────────────────────────────

function collectInteractiveCandidates(
  node: AccessibilityTreeNodeLike,
  displayBounds: SharedDisplayRect,
  out: Array<Omit<GroundedAccessibilityElement, 'Index'>>
): void {
  if (node.IsPasswordField === true) {
    return;
  }
  const candidate = buildCandidateElement(node, displayBounds);
  if (candidate) {
    out.push(candidate);
  }
  if (!Array.isArray(node.Children)) {
    return;
  }
  for (const child of node.Children) {
    if (child && typeof child === 'object') {
      collectInteractiveCandidates(child, displayBounds, out);
    }
  }
}

function buildCandidateElement(
  node: AccessibilityTreeNodeLike,
  displayBounds: SharedDisplayRect
): Omit<GroundedAccessibilityElement, 'Index'> | null {
  const roleInfo = classifyInteractiveRole(node.Role);
  if (!roleInfo) {
    return null;
  }
  const b = node.Bounds;
  if (
    !b ||
    typeof b.X !== 'number' ||
    typeof b.Y !== 'number' ||
    typeof b.Width !== 'number' ||
    typeof b.Height !== 'number' ||
    b.Width <= 0 ||
    b.Height <= 0
  ) {
    return null;
  }
  const cx = b.X + b.Width / 2;
  const cy = b.Y + b.Height / 2;
  if (
    cx < displayBounds.X ||
    cx > displayBounds.X + displayBounds.Width ||
    cy < displayBounds.Y ||
    cy > displayBounds.Y + displayBounds.Height
  ) {
    return null;
  }
  const label = resolveElementLabel(node);
  if (roleInfo.Tier === 2 && !label) {
    return null;
  }
  const normX = clampUnit(Math.round(((cx - displayBounds.X) / displayBounds.Width) * NORMALIZED_SCALE), 0, NORMALIZED_SCALE);
  const normY = clampUnit(Math.round(((cy - displayBounds.Y) / displayBounds.Height) * NORMALIZED_SCALE), 0, NORMALIZED_SCALE);
  const normW = Math.max(1, Math.round((b.Width / displayBounds.Width) * NORMALIZED_SCALE));
  const normH = Math.max(1, Math.round((b.Height / displayBounds.Height) * NORMALIZED_SCALE));
  const safeVal =
    typeof node.Value === 'string' && node.Value.trim().length > 0 && node.Value.trim() !== label
      ? sanitizeSingleLine(node.Value, 24)
      : undefined;
  const minVal = typeof node.MinValue === 'number' && Number.isFinite(node.MinValue) ? node.MinValue : undefined;
  const maxVal = typeof node.MaxValue === 'number' && Number.isFinite(node.MaxValue) ? node.MaxValue : undefined;

  return {
    Role: node.Role ?? '',
    ShortRole: roleInfo.ShortRole,
    Label: label,
    CenterX: normX,
    CenterY: normY,
    Width: normW,
    Height: normH,
    Enabled: node.Enabled !== false,
    Focused: node.Focused === true,
    Selected: node.Selected === true,
    ...(safeVal ? { Value: safeVal } : {}),
    ...(minVal !== undefined ? { MinValue: minVal } : {}),
    ...(maxVal !== undefined ? { MaxValue: maxVal } : {}),
    PriorityTier: roleInfo.Tier,
  };
}

function classifyInteractiveRole(rawRole: string | undefined): { ShortRole: string; Tier: 1 | 2 } | null {
  if (typeof rawRole !== 'string' || !rawRole.trim()) {
    return null;
  }
  const key = rawRole.trim().toLowerCase();
  if (key in TIER1_ROLE_ALIASES) {
    return { ShortRole: TIER1_ROLE_ALIASES[key], Tier: 1 };
  }
  if (key in TIER2_ROLE_ALIASES) {
    return { ShortRole: TIER2_ROLE_ALIASES[key], Tier: 2 };
  }
  return null;
}

function resolveElementLabel(node: AccessibilityTreeNodeLike): string {
  const raw =
    (typeof node.Name === 'string' && node.Name.trim()) ||
    (typeof node.Description === 'string' && node.Description.trim()) ||
    '';
  return raw ? sanitizeSingleLine(raw, MAX_AX_LABEL_CHARS) : '';
}

function sanitizeSingleLine(text: string, maxLen: number): string {
  const compact = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return compact.length > maxLen ? `${compact.slice(0, maxLen - 1)}…` : compact;
}

function compareAccessibilityCandidates(
  a: Omit<GroundedAccessibilityElement, 'Index'>,
  b: Omit<GroundedAccessibilityElement, 'Index'>
): number {
  const score = (item: Omit<GroundedAccessibilityElement, 'Index'>): number => {
    let s = 0;
    if (item.Enabled) s += 100;
    if (item.PriorityTier === 1) s += 50;
    if (item.Label.length > 0) s += 20;
    if (item.Focused) s += 5;
    return s;
  };
  const diff = score(b) - score(a);
  if (diff !== 0) {
    return diff;
  }
  if (a.CenterY !== b.CenterY) {
    return a.CenterY - b.CenterY;
  }
  return a.CenterX - b.CenterX;
}

function isDuplicateElement(
  existing: readonly GroundedAccessibilityElement[],
  candidate: Omit<GroundedAccessibilityElement, 'Index'>
): boolean {
  return existing.some(
    (e) =>
      e.ShortRole === candidate.ShortRole &&
      e.Label === candidate.Label &&
      Math.abs(e.CenterX - candidate.CenterX) <= AX_DEDUP_DISTANCE_UNITS &&
      Math.abs(e.CenterY - candidate.CenterY) <= AX_DEDUP_DISTANCE_UNITS
  );
}

function formatSingleAccessibilityLine(el: GroundedAccessibilityElement): string {
  const parts = [`[#${el.Index}]`, el.ShortRole];
  if (el.Label) {
    parts.push(`"${el.Label.replace(/"/g, "'")}"`);
  }
  parts.push(`center=(${el.CenterX},${el.CenterY})`, `size=(${el.Width}x${el.Height})`);
  if (el.Selected) {
    parts.push('selected');
  }
  if (el.Focused) {
    parts.push('focused');
  }
  if (!el.Enabled) {
    parts.push('disabled');
  }
  if (el.Value) {
    parts.push(`val="${el.Value.replace(/"/g, "'")}"`);
  }
  if (el.MinValue !== undefined && el.MaxValue !== undefined) {
    parts.push(`range=[${el.MinValue}..${el.MaxValue}]`);
  }
  return parts.join(' ');
}

// ─── Internal Pixel-Diff & Settle Helpers ────────────────────────────────────

function computeRegionMad(
  a: FrameLumaSample,
  b: FrameLumaSample,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y += 1) {
    const rowOffset = y * a.Width;
    for (let x = x0; x <= x1; x += 1) {
      sum += Math.abs(a.Pixels[rowOffset + x] - b.Pixels[rowOffset + x]);
      count += 1;
    }
  }
  return count > 0 ? sum / (count * 255) : 0;
}

async function pollUntilFrameStabilizes(params: {
  readonly InitialObs: { readonly Snapshot: Record<string, unknown>; readonly ActiveWindowRes: Record<string, unknown> };
  readonly InitialFrame: PreparedDesktopFrame | null;
  readonly InitialWaitMs: number;
  readonly PreviousActiveWindow?: Record<string, unknown>;
  readonly CaptureObservation: () => Promise<{
    readonly Snapshot: Record<string, unknown>;
    readonly ActiveWindowRes: Record<string, unknown>;
  }>;
  readonly PrepareFrame: (rawBase64: string) => Promise<PreparedDesktopFrame>;
  readonly Delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly Signal?: AbortSignal;
}): Promise<PostClickSettleResult> {
  let obs = params.InitialObs;
  let prevFrame = params.InitialFrame;
  let totalWaitMs = params.InitialWaitMs;
  let settlePolls = 0;

  while (totalWaitMs < MAX_SETTLE_WAIT_MS) {
    const stepMs = Math.min(SETTLE_POLL_INTERVAL_MS, MAX_SETTLE_WAIT_MS - totalWaitMs);
    await params.Delay(stepMs, params.Signal);
    totalWaitMs += stepMs;
    if (params.Signal?.aborted) {
      return buildAbortedSettleResult(totalWaitMs);
    }

    const nextObs = await params.CaptureObservation();
    settlePolls += 1;
    if (params.Signal?.aborted) {
      return buildAbortedSettleResult(totalWaitMs);
    }
    const nextFrame = await prepareSnapshotFrameIfAvailable(nextObs.Snapshot, params.PrepareFrame);
    if (params.Signal?.aborted) {
      return buildAbortedSettleResult(totalWaitMs);
    }

    const rapidDiff = ComputeLumaDiff(prevFrame?.LumaSample, nextFrame?.LumaSample);
    const boundsStillChanging = didDisplayBoundsChange(
      extractBoundsFromSnap(obs.Snapshot),
      extractBoundsFromSnap(nextObs.Snapshot)
    );
    const windowStillTransitioning = isActiveWindowTransitioning(
      params.PreviousActiveWindow,
      extractActiveWindow(nextObs.ActiveWindowRes)
    );
    obs = nextObs;
    prevFrame = nextFrame;

    const framesStable = !rapidDiff || rapidDiff.GlobalMad < SETTLE_STABLE_MAD_THRESHOLD;
    if (framesStable && !boundsStillChanging && !windowStillTransitioning) {
      break;
    }
  }

  return {
    Snapshot: obs.Snapshot,
    ActiveWindowRes: obs.ActiveWindowRes,
    PreparedFrame: prevFrame,
    SettlePolls: settlePolls,
    TotalWaitMs: totalWaitMs,
    Aborted: false,
  };
}

function buildAbortedSettleResult(totalWaitMs: number): PostClickSettleResult {
  return {
    Snapshot: {},
    ActiveWindowRes: {},
    PreparedFrame: null,
    SettlePolls: 0,
    TotalWaitMs: totalWaitMs,
    Aborted: true,
  };
}

async function prepareSnapshotFrameIfAvailable(
  snap: Record<string, unknown>,
  prepareFrame: (rawBase64: string) => Promise<PreparedDesktopFrame>
): Promise<PreparedDesktopFrame | null> {
  if (snap['Allowed'] === true && snap['Executed'] === true && typeof snap['ScreenshotBase64'] === 'string') {
    return prepareFrame(snap['ScreenshotBase64']);
  }
  return null;
}

function extractBoundsFromSnap(snap: Record<string, unknown>): SharedDisplayRect | null {
  const raw = snap['SharedDisplayBounds'];
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const x = rec['X'];
  const y = rec['Y'];
  const w = rec['Width'];
  const h = rec['Height'];
  if (typeof x === 'number' && typeof y === 'number' && typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0) {
    return { X: x, Y: y, Width: w, Height: h };
  }
  return null;
}

function didDisplayBoundsChange(prev: SharedDisplayRect | null, next: SharedDisplayRect | null): boolean {
  if (!prev || !next) {
    return false;
  }
  return prev.Width !== next.Width || prev.Height !== next.Height || prev.X !== next.X || prev.Y !== next.Y;
}

function extractActiveWindow(activeWinRes: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = activeWinRes['ActiveWindow'];
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
}

function isActiveWindowTransitioning(
  prevWin: Record<string, unknown> | undefined,
  nextWin: Record<string, unknown> | undefined
): boolean {
  if (!nextWin) {
    return false;
  }
  const appName = typeof nextWin['AppName'] === 'string' ? nextWin['AppName'].trim() : '';
  const windowTitle = typeof nextWin['WindowTitle'] === 'string' ? nextWin['WindowTitle'].trim() : '';
  if (!appName) {
    return true;
  }
  const prevTitle = typeof prevWin?.['WindowTitle'] === 'string' ? prevWin['WindowTitle'].trim() : '';
  if (prevTitle.length > 0 && windowTitle.length === 0) {
    return true;
  }
  return false;
}

// ─── Browser Canvas Image Processing & Annotated 1:1 Zoom-Crop ───────────────

async function prepareFrameInBrowser(pngOrJpegBase64: string): Promise<PreparedDesktopFrame> {
  const img = await decodeBase64Image(pngOrJpegBase64);
  if (!img) {
    return {
      Base64: pngOrJpegBase64,
      MimeType: 'image/png',
      Width: MAX_SCREENSHOT_DIMENSION,
      Height: DEFAULT_FALLBACK_HEIGHT,
      NaturalWidth: MAX_SCREENSHOT_DIMENSION,
      NaturalHeight: DEFAULT_FALLBACK_HEIGHT,
      LumaSample: null,
    };
  }
  const scale = Math.min(1, MAX_SCREENSHOT_DIMENSION / Math.max(img.width, img.height, 1));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      Base64: pngOrJpegBase64,
      MimeType: 'image/png',
      Width: img.width,
      Height: img.height,
      NaturalWidth: img.width,
      NaturalHeight: img.height,
      LumaSample: null,
    };
  }
  ctx.drawImage(img, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', FULL_FRAME_JPEG_QUALITY);
  const base64 = dataUrl.split(',')[1] ?? pngOrJpegBase64;
  const lumaSample = sampleImageLuma(img);
  return {
    Base64: base64,
    MimeType: 'image/jpeg',
    Width: width,
    Height: height,
    NaturalWidth: img.width,
    NaturalHeight: img.height,
    LumaSample: lumaSample,
  };
}

async function renderZoomCropInBrowser(
  rawBase64: string,
  crop: ZoomCropRect,
  missedClickNorm?: { readonly X: number; readonly Y: number }
): Promise<RenderedZoomCrop | null> {
  const img = await decodeBase64Image(rawBase64);
  if (!img) {
    return null;
  }
  const outW = clampUnit(crop.PixelWidth, MIN_ZOOM_OUTPUT_DIMENSION, MAX_ZOOM_OUTPUT_DIMENSION);
  const outH = clampUnit(crop.PixelHeight, MIN_ZOOM_OUTPUT_DIMENSION, MAX_ZOOM_OUTPUT_DIMENSION);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  ctx.drawImage(img, crop.PixelX, crop.PixelY, crop.PixelWidth, crop.PixelHeight, 0, 0, outW, outH);
  drawCoordinateGridOverlay(ctx, outW, outH);
  if (missedClickNorm) {
    const marker = MapNormalizedToZoomCrop(crop, missedClickNorm.X, missedClickNorm.Y);
    if (marker) {
      drawMissedClickReticle(ctx, (marker.X / NORMALIZED_SCALE) * outW, (marker.Y / NORMALIZED_SCALE) * outH);
    }
  }
  const dataUrl = canvas.toDataURL('image/jpeg', ZOOM_CROP_JPEG_QUALITY);
  const base64 = dataUrl.split(',')[1];
  return base64 ? { Base64: base64, MimeType: 'image/jpeg', Crop: crop } : null;
}

function drawCoordinateGridOverlay(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const majorTicks = [200, 400, 600, 800];
  const minorTicks = [100, 300, 500, 700, 900];
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0, 210, 255, 0.22)';
  for (const tick of minorTicks) {
    const x = Math.round((tick / NORMALIZED_SCALE) * width) + 0.5;
    const y = Math.round((tick / NORMALIZED_SCALE) * height) + 0.5;
    strokeSegment(ctx, x, 0, x, height);
    strokeSegment(ctx, 0, y, width, y);
  }
  ctx.font = 'bold 12px monospace';
  ctx.textBaseline = 'top';
  for (const tick of majorTicks) {
    const x = Math.round((tick / NORMALIZED_SCALE) * width) + 0.5;
    const y = Math.round((tick / NORMALIZED_SCALE) * height) + 0.5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 2;
    strokeSegment(ctx, x, 0, x, height);
    strokeSegment(ctx, 0, y, width, y);
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.65)';
    ctx.lineWidth = 1;
    strokeSegment(ctx, x, 0, x, height);
    strokeSegment(ctx, 0, y, width, y);
    drawGridLabelBadge(ctx, String(tick), x + 3, 4);
    drawGridLabelBadge(ctx, String(tick), 4, y + 3);
  }
  ctx.restore();
}

function drawGridLabelBadge(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  const metrics = ctx.measureText(text);
  const boxW = Math.ceil(metrics.width) + 6;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.fillRect(x - 2, y - 1, boxW, 15);
  ctx.fillStyle = '#00E5FF';
  ctx.fillText(text, x + 1, y + 1);
}

function drawMissedClickReticle(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  const arm = 9;
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.lineWidth = 4;
  strokeSegment(ctx, x - arm, y - arm, x + arm, y + arm);
  strokeSegment(ctx, x - arm, y + arm, x + arm, y - arm);
  ctx.strokeStyle = '#FF3B30';
  ctx.lineWidth = 2;
  strokeSegment(ctx, x - arm, y - arm, x + arm, y + arm);
  strokeSegment(ctx, x - arm, y + arm, x + arm, y - arm);
  ctx.restore();
}

function strokeSegment(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function sampleImageLuma(img: HTMLImageElement): FrameLumaSample | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = LUMA_SAMPLE_SIZE;
    canvas.height = LUMA_SAMPLE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.drawImage(img, 0, 0, LUMA_SAMPLE_SIZE, LUMA_SAMPLE_SIZE);
    const data = ctx.getImageData(0, 0, LUMA_SAMPLE_SIZE, LUMA_SAMPLE_SIZE).data;
    const pixels = new Uint8Array(LUMA_SAMPLE_SIZE * LUMA_SAMPLE_SIZE);
    for (let i = 0, p = 0; p < pixels.length; i += 4, p += 1) {
      pixels[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
    return { Width: LUMA_SAMPLE_SIZE, Height: LUMA_SAMPLE_SIZE, Pixels: pixels };
  } catch {
    return null;
  }
}

function decodeBase64Image(pngOrJpegBase64: string): Promise<HTMLImageElement | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img: HTMLImageElement | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), IMAGE_DECODE_TIMEOUT_MS);
    const img = new Image();
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = `data:image/png;base64,${pngOrJpegBase64}`;
  });
}

function clampUnit(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}
