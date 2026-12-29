/**
 * Pure host-computation function for the MJ UI Primitives `icon` primitive (Wave 1).
 */

import { SanitizeAxisSlug, SanitizeOptionalText } from './axis.js';
import {
  BUILTIN_ICON_SIZES,
  type ComputedIconProps,
  type IconInputProps,
} from './types.js';

const BUILTIN_ICON_SIZE_SET: ReadonlySet<string> = new Set(BUILTIN_ICON_SIZES);

/** Default values for `mj-icon` inputs. */
export const ICON_DEFAULTS = {
  Name: 'circle',
  Size: 'md',
  Tone: 'neutral',
  Decorative: null as boolean | null,
  AriaLabel: null as string | null,
  VisualRole: 'icon',
} as const;

const ICON_SIZE_PX_MAP: Readonly<Record<string, number>> = {
  xs: 12,
  sm: 16,
  md: 20,
  lg: 24,
  xl: 32,
};

function resolveIconClasses(safeSize: string, isDecorative: boolean): readonly string[] {
  const sizeClass = BUILTIN_ICON_SIZE_SET.has(safeSize) ? `mj-icon-${safeSize}` : 'mj-icon-md';
  return ['mj-icon', sizeClass, isDecorative ? 'mj-icon-decorative' : 'mj-icon-labelled'];
}

function appendIconVars(
  vars: Record<string, string>,
  safeSize: string,
  safeTone: string,
  safeVisualRole: string,
): void {
  if (safeSize !== ICON_DEFAULTS.Size) {
    vars['--_mj-icon-size'] = `var(--mj-icon-size-${safeSize})`;
  }
  if (safeTone !== ICON_DEFAULTS.Tone) {
    vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-icon-color, currentColor))`;
  }
  if (safeVisualRole !== ICON_DEFAULTS.VisualRole) {
    vars['--_mj-visual-role-text'] =
      `var(--mj-visual-role-${safeVisualRole}-text, var(--_mj-tone-text, var(--mj-icon-color, currentColor)))`;
  }
}

/**
 * Pure computation of icon classes, pixel metrics, `--_mj-*` size/tone tokens,
 * and WCAG 1.1.1 decorative (`aria-hidden="true"`) vs labelled (`role="img"` + `aria-label`) semantics.
 */
export function ComputeIconProps(input: IconInputProps = {}): ComputedIconProps {
  const safeName = SanitizeAxisSlug(input.Name, ICON_DEFAULTS.Name);
  const safeSize = SanitizeAxisSlug(input.Size, ICON_DEFAULTS.Size);
  const safeTone = SanitizeAxisSlug(input.Tone, ICON_DEFAULTS.Tone);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, ICON_DEFAULTS.VisualRole);
  const rawLabel = SanitizeOptionalText(input.AriaLabel);

  const isDecorative =
    input.Decorative === true ? true : input.Decorative === false ? false : rawLabel === null;
  const ariaLabel = isDecorative ? null : (rawLabel ?? safeName.replace(/-/g, ' '));
  const sizePx = ICON_SIZE_PX_MAP[safeSize] ?? 20;

  const classes = resolveIconClasses(safeSize, isDecorative);
  const cssVars: Record<string, string> = {};
  appendIconVars(cssVars, safeSize, safeTone, safeVisualRole);

  return {
    SafeName: safeName,
    SafeSize: safeSize,
    SizePx: sizePx,
    SafeTone: safeTone,
    SafeVisualRole: safeVisualRole,
    IsDecorative: isDecorative,
    AriaHidden: isDecorative ? 'true' : null,
    AriaRole: isDecorative ? null : 'img',
    AriaLabel: ariaLabel,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
  };
}
