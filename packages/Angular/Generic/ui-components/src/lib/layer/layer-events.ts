/** Lifecycle event args and open-axis slug sanitization for `<mj-layer>` and `MJLayerService`. */

/** What a layer is. It sets the role, whether the layer is modal by default, and where it opens. */
export type MJLayerKind = 'dialog' | 'sheet' | 'popover' | 'menu';

/** Where a layer sits. `start`, `end` and `bottom` are the edges a sheet opens from. */
export type MJLayerPlacement = 'center' | 'start' | 'end' | 'bottom';

/** Width step of a layer. Without one, the layer takes the default width of its kind. */
export type MJLayerSize = 'sm' | 'md' | 'lg' | 'full';

/** Reason a layer opened. */
export type MJLayerOpenReason = 'open';

/** Reason a layer close was requested. */
export type MJLayerCloseReason = 'escape' | 'backdrop' | 'programmatic';

/**
 * Base class for cancelable `<mj-layer>` `Before*` events.
 * Flip `Cancel = true` in a synchronous listener to halt the transition; the matching `After*`
 * event will not fire when canceled.
 */
export class MJCancellableLayerEventArgs {
  public Cancel = false;
  public CancelReason?: string;
}

/** Emitted before an `<mj-layer>` opens. Set `Cancel = true` to veto opening. */
export class MJBeforeLayerOpenEventArgs extends MJCancellableLayerEventArgs {
  constructor(public readonly Reason: MJLayerOpenReason = 'open') {
    super();
  }
}

/** Emitted after an `<mj-layer>` opens (not emitted when `BeforeOpen` cancels). */
export class MJAfterLayerOpenEventArgs {
  constructor(public readonly Reason: MJLayerOpenReason = 'open') {}
}

/** Emitted before an `<mj-layer>` closes. Set `Cancel = true` to keep the layer open. */
export class MJBeforeLayerCloseEventArgs extends MJCancellableLayerEventArgs {
  constructor(public readonly Reason: MJLayerCloseReason = 'programmatic') {
    super();
  }
}

/** Emitted after an `<mj-layer>` closes (not emitted when `BeforeClose` cancels). */
export class MJAfterLayerCloseEventArgs {
  constructor(public readonly Reason: MJLayerCloseReason = 'programmatic') {}
}

const SAFE_SLUG_RE = /^[a-z0-9-]+$/;

/**
 * Normalizes open-axis slug inputs (`Kind`, `Placement`, `Size`) to safe lowercase CSS token slugs,
 * so `Kind="Menu"` is a menu. Returns `fallback` when the value is nullish or contains unexpected
 * characters.
 */
export function SanitizeLayerSlug(value: string | null | undefined, fallback: string): string {
  if (value == null) {
    return fallback;
  }
  const trimmed = value.trim().toLowerCase();
  return SAFE_SLUG_RE.test(trimmed) ? trimmed : fallback;
}
