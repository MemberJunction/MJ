/**
 * Phone presentation rules for coordinated layers (`MJLayerService` / `<mj-layer>`).
 *
 * On phones, layers people choose from or fill in (dialogs, menus, popovers) default to a
 * bottom sheet, side sheets fill upright screens, and content tied to an inline element or read
 * at a glance (tooltips, toasts, explicit `'anchored'`) stays anchored as on desktop.
 */

/** How a layer presents on a phone viewport. `anchored` means "as on desktop". */
export type MJPhonePresentation = 'sheet' | 'full-screen' | 'anchored';

/** Resolved non-desktop phone presentation applied to an open overlay pane. */
export type MJLayerPhoneMode = 'sheet' | 'full-screen';

/** A phone held upright: the narrow viewport breakpoint. */
export const MJ_NARROW_PHONE_QUERY = '(max-width: 640px)';

/**
 * A phone held sideways: a short touch screen. The coarse pointer keeps a short desktop browser
 * window, used with a mouse, out of phone mode.
 */
export const MJ_SHORT_PHONE_QUERY = '(max-height: 480px) and (pointer: coarse)';

/**
 * Combined phone viewport breakpoint (upright narrow or sideways short touch).
 * `MJLayerService` checks this query when a layer opens and marks the overlay pane so CSS
 * rules and open-time behavior agree.
 */
export const MJ_PHONE_VIEWPORT_QUERY = `${MJ_NARROW_PHONE_QUERY}, ${MJ_SHORT_PHONE_QUERY}`;

const KIND_DEFAULTS: Readonly<Record<string, MJPhonePresentation>> = {
  dialog: 'sheet',
  menu: 'sheet',
  popover: 'sheet',
  tooltip: 'anchored',
  toast: 'anchored',
};

/** Returns true when `value` is one of the three known phone presentation modes. */
export function IsPhonePresentation(value: string | null | undefined): value is MJPhonePresentation {
  return value === 'sheet' || value === 'full-screen' || value === 'anchored';
}

/**
 * Resolves how a layer kind should present on a phone viewport.
 * Explicit valid `requested` values win; otherwise `sheet` layers choose between `'sheet'`
 * (bottom placement) and `'full-screen'` (side drawers), built-in kinds follow `KIND_DEFAULTS`,
 * and unknown custom kinds default to `'anchored'`.
 */
export function ResolvePhonePresentation(
  kind: string,
  requested: string | null | undefined,
  placement?: string
): MJPhonePresentation {
  if (IsPhonePresentation(requested)) {
    return requested;
  }
  if (kind === 'sheet') {
    return placement === 'bottom' ? 'sheet' : 'full-screen';
  }
  return KIND_DEFAULTS[kind] ?? 'anchored';
}
