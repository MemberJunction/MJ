/**
 * Pure host-computation function for the MJ UI Primitives `card` primitive (Wave 1).
 */

import { SanitizeAxisSlug, SanitizeOptionalText } from './axis.js';
import {
  BUILTIN_SURFACE_LEVELS,
  type CardInputProps,
  type ComputedCardProps,
} from './types.js';

const BUILTIN_CARD_LEVEL_SET: ReadonlySet<string> = new Set(BUILTIN_SURFACE_LEVELS);

/** Default values for `mj-card` inputs. */
export const CARD_DEFAULTS = {
  Level: 'elevated',
  Elevation: 'sm',
  Interactive: false,
  Selected: false,
  Hovered: false,
  Pressed: null as boolean | null,
  Disabled: false,
  Frameless: false,
  Padding: 'md',
  Gap: 'md',
  Radius: 'surface',
  Tone: 'neutral',
  VisualRole: 'card',
  AriaLabel: null as string | null,
} as const;

const CARD_SPACE_MAP: Readonly<Record<string, string>> = {
  none: 'var(--mj-space-0)',
  xs: 'var(--mj-space-2)',
  sm: 'var(--mj-space-3)',
  md: 'var(--mj-space-4)',
  lg: 'var(--mj-space-6)',
};

function resolveCardClasses(params: {
  safeLevel: string;
  isFrameless: boolean;
  isInteractive: boolean;
  isDisabled: boolean;
  isSelected: boolean;
  isHovered: boolean;
}): readonly string[] {
  const levelClass = BUILTIN_CARD_LEVEL_SET.has(params.safeLevel)
    ? `mj-card-${params.safeLevel}`
    : 'mj-card-base';
  const classes = ['mj-card', levelClass];
  if (params.isFrameless) {
    classes.push('mj-card-frameless');
  }
  if (params.isInteractive) {
    classes.push('mj-card-interactive');
  }
  if (params.isDisabled) {
    classes.push('mj-card-disabled');
  }
  if (params.isSelected) {
    classes.push('is-selected');
  }
  if (params.isHovered) {
    classes.push('is-hover');
  }
  return classes;
}

function appendCardLevelVars(vars: Record<string, string>, safeLevel: string): void {
  if (BUILTIN_CARD_LEVEL_SET.has(safeLevel)) {
    return;
  }
  vars['--_mj-card-level-bg'] = `var(--mj-surface-${safeLevel}-bg, var(--mj-bg-surface))`;
  vars['--_mj-card-level-border'] = `var(--mj-surface-${safeLevel}-border, var(--mj-border-default))`;
  vars['--_mj-card-level-shadow'] = `var(--mj-surface-${safeLevel}-shadow, 0 0 transparent)`;
}

function appendCardLayoutVars(
  vars: Record<string, string>,
  safeElevation: string,
  safePadding: string,
  safeGap: string,
  safeRadius: string,
): void {
  if (safeElevation !== CARD_DEFAULTS.Elevation) {
    vars['--_mj-card-elevation-shadow'] = `var(--mj-shadow-${safeElevation})`;
  }
  if (safePadding !== CARD_DEFAULTS.Padding) {
    vars['--_mj-card-explicit-padding'] =
      CARD_SPACE_MAP[safePadding] ?? `var(--mj-space-${safePadding})`;
  }
  if (safeGap !== CARD_DEFAULTS.Gap) {
    vars['--_mj-card-explicit-gap'] =
      CARD_SPACE_MAP[safeGap] ?? `var(--mj-space-${safeGap})`;
  }
  if (safeRadius !== CARD_DEFAULTS.Radius) {
    vars['--_mj-card-explicit-radius'] =
      safeRadius === 'none' ? '0px' : `var(--mj-radius-${safeRadius})`;
  }
}

function appendCardToneVars(vars: Record<string, string>, safeTone: string): void {
  if (safeTone === CARD_DEFAULTS.Tone) {
    return;
  }
  vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-card-text, var(--mj-text-primary)))`;
  vars['--_mj-tone-border'] =
    `var(--mj-tone-${safeTone}-border, var(--mj-card-border, var(--mj-border-default)))`;
  vars['--_mj-tone-bg'] = `var(--mj-tone-${safeTone}-bg, var(--mj-card-bg, var(--mj-bg-surface-elevated)))`;
}

function appendCardVisualRoleVars(vars: Record<string, string>, safeVisualRole: string): void {
  if (safeVisualRole === CARD_DEFAULTS.VisualRole) {
    return;
  }
  vars['--_mj-visual-role-bg'] =
    `var(--mj-visual-role-${safeVisualRole}-bg, var(--_mj-tone-bg, var(--mj-card-bg, var(--mj-bg-surface-elevated))))`;
  vars['--_mj-visual-role-border'] =
    `var(--mj-visual-role-${safeVisualRole}-border, var(--_mj-tone-border, var(--mj-card-border, var(--mj-border-default))))`;
  vars['--_mj-visual-role-radius'] =
    `var(--mj-visual-role-${safeVisualRole}-radius, var(--_mj-card-explicit-radius, var(--mj-card-radius, var(--mj-radius-surface))))`;
  vars['--_mj-visual-role-padding'] =
    `var(--mj-visual-role-${safeVisualRole}-padding, var(--_mj-card-explicit-padding, var(--mj-card-padding, var(--mj-space-4))))`;
}

/**
 * Pure computation of card classes, interactive `-webkit-app-region: no-drag` metadata,
 * sunken/disabled guards, ARIA attributes, and `--_mj-*` CSS variables.
 */
export function ComputeCardProps(input: CardInputProps = {}): ComputedCardProps {
  const safeLevel = SanitizeAxisSlug(input.Level, CARD_DEFAULTS.Level);
  const safeElevation = SanitizeAxisSlug(input.Elevation, CARD_DEFAULTS.Elevation);
  const safePadding = SanitizeAxisSlug(input.Padding, CARD_DEFAULTS.Padding);
  const safeGap = SanitizeAxisSlug(input.Gap, CARD_DEFAULTS.Gap);
  const safeRadius = SanitizeAxisSlug(input.Radius, CARD_DEFAULTS.Radius);
  const safeTone = SanitizeAxisSlug(input.Tone, CARD_DEFAULTS.Tone);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, CARD_DEFAULTS.VisualRole);
  const ariaLabel = SanitizeOptionalText(input.AriaLabel);

  const isSunken = safeLevel === 'sunken';
  const isFrameless = Boolean(input.Frameless) || safeLevel === 'bare';
  const isDisabled = Boolean(input.Disabled);
  const isInteractive = Boolean(input.Interactive) && !isSunken;
  const pressed = input.Pressed ?? null;
  const isSelected = (Boolean(input.Selected) || pressed === true) && !isSunken;
  const isHovered = Boolean(input.Hovered) && !isSunken && !isDisabled;

  const classes = resolveCardClasses({
    safeLevel,
    isFrameless,
    isInteractive,
    isDisabled,
    isSelected,
    isHovered,
  });

  const cssVars: Record<string, string> = {};
  appendCardLevelVars(cssVars, safeLevel);
  appendCardLayoutVars(cssVars, safeElevation, safePadding, safeGap, safeRadius);
  appendCardToneVars(cssVars, safeTone);
  appendCardVisualRoleVars(cssVars, safeVisualRole);

  const ariaRole: 'button' | 'region' | null = isInteractive ? 'button' : ariaLabel ? 'region' : null;
  const tabIndex: 0 | null = isInteractive && !isDisabled ? 0 : null;
  // aria-pressed turns a button into a toggle, so an unset, unselected card stays a plain button.
  const ariaPressedState = pressed ?? (isSelected ? true : null);
  const ariaPressed: 'true' | 'false' | null =
    isInteractive && ariaPressedState !== null ? (ariaPressedState ? 'true' : 'false') : null;
  const ariaDisabled: 'true' | null = isInteractive && isDisabled ? 'true' : null;

  return {
    SafeLevel: safeLevel,
    SafeElevation: safeElevation,
    SafePadding: safePadding,
    SafeGap: safeGap,
    SafeRadius: safeRadius,
    SafeTone: safeTone,
    SafeVisualRole: safeVisualRole,
    IsSunken: isSunken,
    IsFrameless: isFrameless,
    IsInteractive: isInteractive,
    IsSelected: isSelected,
    IsHovered: isHovered,
    IsDisabled: isDisabled,
    AppRegion: isInteractive ? 'no-drag' : null,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
    AriaRole: ariaRole,
    TabIndex: tabIndex,
    AriaPressed: ariaPressed,
    AriaDisabled: ariaDisabled,
    AriaLabel: ariaLabel,
  };
}
