/**
 * Pure host-computation function for the MJ UI Primitives `badge` primitive (Wave 1).
 */

import { SanitizeAxisSlug, SanitizeOptionalText } from './axis.js';
import {
  BUILTIN_BADGE_SIZES,
  BUILTIN_BADGE_VARIANTS,
  type BadgeInputProps,
  type ComputedBadgeProps,
} from './types.js';

const BUILTIN_BADGE_VARIANT_SET: ReadonlySet<string> = new Set(BUILTIN_BADGE_VARIANTS);
const BUILTIN_BADGE_SIZE_SET: ReadonlySet<string> = new Set(BUILTIN_BADGE_SIZES);

/** Default values for `mj-badge` inputs. */
export const BADGE_DEFAULTS = {
  Tone: 'neutral',
  Variant: 'subtle',
  Size: 'sm',
  Dot: false,
  Icon: null as string | null,
  Pill: false,
  Interactive: false,
  VisualRole: 'badge',
  AriaLabel: null as string | null,
} as const;

const BADGE_SIZE_HEIGHT_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-badge-xs-min-height, 18px)',
  md: 'var(--mj-badge-md-min-height, var(--mj-control-height-xs))',
};

const BADGE_SIZE_FONT_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-badge-xs-font-size, 11px)',
  md: 'var(--mj-badge-md-font-size, var(--mj-text-sm))',
};

const BADGE_SIZE_PADDING_INLINE_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-space-1-5)',
  md: 'var(--mj-space-3)',
};

function sanitizeOptionalIcon(value: string | null | undefined): string | null {
  const trimmed = SanitizeOptionalText(value);
  if (!trimmed) {
    return null;
  }
  const slug = SanitizeAxisSlug(trimmed, '');
  return slug.length > 0 ? slug : null;
}

function resolveBadgeClasses(params: {
  safeVariant: string;
  safeSize: string;
  hasDot: boolean;
  hasIcon: boolean;
  isPill: boolean;
  isInteractive: boolean;
}): readonly string[] {
  const variantClass = BUILTIN_BADGE_VARIANT_SET.has(params.safeVariant)
    ? `mj-badge-${params.safeVariant}`
    : 'mj-badge-subtle';
  const sizeClass = BUILTIN_BADGE_SIZE_SET.has(params.safeSize) ? `mj-badge-${params.safeSize}` : 'mj-badge-sm';
  const classes = ['mj-badge', variantClass, sizeClass];
  if (params.isPill) {
    classes.push('mj-badge-pill');
  }
  if (params.hasDot) {
    classes.push('mj-badge-dot');
  }
  if (params.hasIcon) {
    classes.push('mj-badge-has-icon');
  }
  if (params.isInteractive) {
    classes.push('mj-badge-interactive');
  }
  return classes;
}

function appendBadgeSizeVars(vars: Record<string, string>, safeSize: string): void {
  if (safeSize === BADGE_DEFAULTS.Size) {
    return;
  }
  vars['--_mj-badge-min-height'] =
    BADGE_SIZE_HEIGHT_VAR_MAP[safeSize] ?? `var(--mj-badge-${safeSize}-min-height, var(--mj-control-height-xs))`;
  vars['--_mj-badge-font-size'] =
    BADGE_SIZE_FONT_VAR_MAP[safeSize] ?? `var(--mj-badge-${safeSize}-font-size, var(--mj-text-xs))`;
  vars['--_mj-badge-padding-inline'] =
    BADGE_SIZE_PADDING_INLINE_MAP[safeSize] ?? `var(--mj-space-${safeSize}, var(--mj-space-2))`;
}

function appendBadgeToneVars(vars: Record<string, string>, safeTone: string): void {
  if (safeTone === BADGE_DEFAULTS.Tone) {
    return;
  }
  vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-badge-text, var(--mj-text-primary)))`;
  vars['--_mj-tone-border'] =
    `var(--mj-tone-${safeTone}-border, var(--mj-badge-border, var(--mj-border-default)))`;
  vars['--_mj-tone-bg'] = `var(--mj-tone-${safeTone}-bg, var(--mj-badge-bg, var(--mj-bg-surface-sunken)))`;
}

function appendBadgeVisualRoleVars(vars: Record<string, string>, safeVisualRole: string): void {
  if (safeVisualRole === BADGE_DEFAULTS.VisualRole) {
    return;
  }
  vars['--_mj-visual-role-bg'] =
    `var(--mj-visual-role-${safeVisualRole}-bg, var(--_mj-tone-bg, var(--mj-badge-bg, var(--mj-bg-surface-sunken))))`;
  vars['--_mj-visual-role-border'] =
    `var(--mj-visual-role-${safeVisualRole}-border, var(--_mj-tone-border, var(--mj-badge-border, var(--mj-border-default))))`;
  vars['--_mj-visual-role-text'] =
    `var(--mj-visual-role-${safeVisualRole}-text, var(--_mj-tone-text, var(--mj-badge-text, var(--mj-text-primary))))`;
  vars['--_mj-visual-role-radius'] =
    `var(--mj-visual-role-${safeVisualRole}-radius, var(--mj-badge-radius, var(--mj-radius-sm)))`;
}

/**
 * Pure computation of badge classes, icon/dot metadata, ARIA attributes, and `--_mj-*` CSS variables.
 */
export function ComputeBadgeProps(input: BadgeInputProps = {}): ComputedBadgeProps {
  const safeTone = SanitizeAxisSlug(input.Tone, BADGE_DEFAULTS.Tone);
  const safeVariant = SanitizeAxisSlug(input.Variant, BADGE_DEFAULTS.Variant);
  const safeSize = SanitizeAxisSlug(input.Size, BADGE_DEFAULTS.Size);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, BADGE_DEFAULTS.VisualRole);
  const safeIcon = sanitizeOptionalIcon(input.Icon);
  const ariaLabel = SanitizeOptionalText(input.AriaLabel);

  const hasDot = Boolean(input.Dot);
  const hasIcon = safeIcon !== null;
  const isPill = Boolean(input.Pill);
  const isInteractive = Boolean(input.Interactive);

  const classes = resolveBadgeClasses({
    safeVariant,
    safeSize,
    hasDot,
    hasIcon,
    isPill,
    isInteractive,
  });

  const cssVars: Record<string, string> = {};
  appendBadgeSizeVars(cssVars, safeSize);
  appendBadgeToneVars(cssVars, safeTone);
  appendBadgeVisualRoleVars(cssVars, safeVisualRole);

  return {
    SafeTone: safeTone,
    SafeVariant: safeVariant,
    SafeSize: safeSize,
    SafeIcon: safeIcon,
    SafeVisualRole: safeVisualRole,
    HasDot: hasDot,
    HasIcon: hasIcon,
    IsPill: isPill,
    IsInteractive: isInteractive,
    AppRegion: isInteractive ? 'no-drag' : null,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
    AriaRole: isInteractive ? 'button' : null,
    TabIndex: isInteractive ? 0 : null,
    AriaLabel: ariaLabel,
  };
}
