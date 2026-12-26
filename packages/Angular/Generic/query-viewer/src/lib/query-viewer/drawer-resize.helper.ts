/**
 * Pure, framework-agnostic slide-in drawer width calculation helpers shared by
 * `<mj-query-viewer>` and `QueryBrowserResourceComponent`.
 *
 * Persisted widths are stored via `UserInfoEngine.Instance` (`MJ.Queries.DisplayDrawerWidthPx`
 * and `MJ.Queries.EditDrawerWidthPx`) — never `localStorage` / `sessionStorage`.
 */

/** Minimum comfortable pixel width for slide-in property sheets and SQL editors. */
export const DRAWER_RESIZE_MIN_WIDTH_PX = 380; // Keeps 2-column controls and SQL editors legible

/** Maximum viewport width fraction a resized slide-in drawer may occupy (85vw). */
export const DRAWER_RESIZE_MAX_VIEWPORT_RATIO = 0.85; // Leaves at least 15vw of backdrop/canvas visible

/** Standard keyboard nudge increment when pressing ArrowLeft / ArrowRight on the splitter. */
export const DRAWER_RESIZE_KEYBOARD_STEP_PX = 16; // Smooth keyboard resize increment for ARIA separator

/** Accelerated keyboard nudge increment when holding Shift + Arrow keys on the splitter. */
export const DRAWER_RESIZE_KEYBOARD_SHIFT_STEP_PX = 48; // Faster keyboard resize step with Shift held

/** Fallback viewport width used when `window` is unavailable (SSR / headless tests). */
export const DRAWER_RESIZE_FALLBACK_VIEWPORT_PX = 1440; // Standard desktop viewport fallback width

/**
 * Computes the maximum allowed drawer pixel width for a given viewport width,
 * guaranteed to be at least `minPx`.
 */
export function MaxDrawerWidthPx(
  viewportWidthPx: number,
  minPx: number = DRAWER_RESIZE_MIN_WIDTH_PX,
  maxRatio: number = DRAWER_RESIZE_MAX_VIEWPORT_RATIO,
): number {
  const safeViewport = Number.isFinite(viewportWidthPx) && viewportWidthPx > 0
    ? viewportWidthPx
    : DRAWER_RESIZE_FALLBACK_VIEWPORT_PX;
  return Math.max(minPx, Math.floor(safeViewport * maxRatio));
}

/**
 * Clamps a candidate drawer width into `[minPx, floor(viewportWidthPx * maxRatio)]`.
 */
export function ClampDrawerWidthPx(
  widthPx: number,
  viewportWidthPx: number,
  minPx: number = DRAWER_RESIZE_MIN_WIDTH_PX,
  maxRatio: number = DRAWER_RESIZE_MAX_VIEWPORT_RATIO,
): number {
  const maxPx = MaxDrawerWidthPx(viewportWidthPx, minPx, maxRatio);
  if (!Number.isFinite(widthPx)) {
    return minPx;
  }
  return Math.round(Math.max(minPx, Math.min(maxPx, widthPx)));
}

/**
 * Parses a persisted pixel width string from `UserInfoEngine.Instance.GetSetting(...)`,
 * returning a clamped pixel width or `defaultPx` (clamped) when missing/invalid.
 */
export function ParseSavedDrawerWidthPx(
  raw: string | null | undefined,
  defaultPx: number,
  viewportWidthPx: number,
  minPx: number = DRAWER_RESIZE_MIN_WIDTH_PX,
  maxRatio: number = DRAWER_RESIZE_MAX_VIEWPORT_RATIO,
): number {
  if (raw !== null && raw !== undefined && raw.trim() !== '') {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return ClampDrawerWidthPx(parsed, viewportWidthPx, minPx, maxRatio);
    }
  }
  return ClampDrawerWidthPx(defaultPx, viewportWidthPx, minPx, maxRatio);
}

/**
 * Computes the next width for a right-anchored slide-in drawer from a keyboard event on its
 * left-edge resize handle (`ArrowLeft` widens, `ArrowRight` narrows, `Home` sets min, `End` sets max,
 * `Enter` / `0` resets to default). Returns `null` for unhandled keys.
 */
export function ComputeDrawerKeyboardWidthPx(
  key: string,
  shiftKey: boolean,
  currentPx: number,
  defaultPx: number,
  viewportWidthPx: number,
  minPx: number = DRAWER_RESIZE_MIN_WIDTH_PX,
  maxRatio: number = DRAWER_RESIZE_MAX_VIEWPORT_RATIO,
): number | null {
  const step = shiftKey ? DRAWER_RESIZE_KEYBOARD_SHIFT_STEP_PX : DRAWER_RESIZE_KEYBOARD_STEP_PX;
  const maxPx = MaxDrawerWidthPx(viewportWidthPx, minPx, maxRatio);
  switch (key) {
    case 'ArrowLeft':
      return ClampDrawerWidthPx(currentPx + step, viewportWidthPx, minPx, maxRatio);
    case 'ArrowRight':
      return ClampDrawerWidthPx(currentPx - step, viewportWidthPx, minPx, maxRatio);
    case 'Home':
      return minPx;
    case 'End':
      return maxPx;
    case 'Enter':
      return ClampDrawerWidthPx(defaultPx, viewportWidthPx, minPx, maxRatio);
    default:
      return null;
  }
}
