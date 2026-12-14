/**
 * Pure host-computation function for the MJ UI Primitives `surface` primitive (P1).
 */

import { SanitizeAxisSlug } from './axis.js';
import {
  BUILTIN_SURFACE_LEVELS,
  type ComputedSurfaceProps,
  type SurfaceInputProps,
} from './types.js';

const BUILTIN_SURFACE_LEVEL_SET: ReadonlySet<string> = new Set(BUILTIN_SURFACE_LEVELS);

/** Default values for `mj-surface` inputs. */
export const SURFACE_DEFAULTS = {
  Level: 'base',
  Elevation: 'none',
  Interactive: false,
  Selected: false,
  Hovered: false,
  Frameless: false,
  Padding: 'md',
  Radius: 'surface',
  Tone: 'neutral',
  VisualRole: 'surface',
} as const;

const SURFACE_PADDING_SPACE_MAP: Readonly<Record<string, string>> = {
  none: 'var(--mj-space-0)',
  xs: 'var(--mj-space-2)',
  sm: 'var(--mj-space-3)',
  lg: 'var(--mj-space-6)',
};

function resolveSurfaceClasses(params: {
  safeLevel: string;
  isFrameless: boolean;
  isInteractive: boolean;
  isSelected: boolean;
  isHovered: boolean;
}): readonly string[] {
  const classes = ['mj-surface', `mj-surface-${params.safeLevel}`];
  if (params.isFrameless) {
    classes.push('mj-surface-frameless');
  }
  if (params.isInteractive) {
    classes.push('mj-surface-interactive');
  }
  if (params.isSelected) {
    classes.push('is-selected');
  }
  if (params.isHovered) {
    classes.push('is-hover');
  }
  return classes;
}

function appendSurfaceLevelVars(vars: Record<string, string>, safeLevel: string): void {
  if (BUILTIN_SURFACE_LEVEL_SET.has(safeLevel)) {
    return;
  }
  vars['--_mj-surface-level-bg'] = `var(--mj-surface-${safeLevel}-bg, var(--mj-bg-surface))`;
  vars['--_mj-surface-level-border'] = `var(--mj-surface-${safeLevel}-border, var(--mj-border-default))`;
  vars['--_mj-surface-level-shadow'] = `var(--mj-surface-${safeLevel}-shadow, 0 0 transparent)`;
}

function appendSurfaceLayoutVars(
  vars: Record<string, string>,
  safeElevation: string,
  safePadding: string,
  safeRadius: string,
): void {
  if (safeElevation !== SURFACE_DEFAULTS.Elevation) {
    vars['--_mj-surface-elevation-shadow'] = `var(--mj-shadow-${safeElevation})`;
  }
  if (safePadding !== SURFACE_DEFAULTS.Padding) {
    vars['--_mj-surface-explicit-padding'] =
      SURFACE_PADDING_SPACE_MAP[safePadding] ?? `var(--mj-space-${safePadding})`;
  }
  if (safeRadius !== SURFACE_DEFAULTS.Radius) {
    vars['--_mj-surface-explicit-radius'] =
      safeRadius === 'none' ? '0px' : `var(--mj-radius-${safeRadius})`;
  }
}

function appendSurfaceToneVars(vars: Record<string, string>, safeTone: string): void {
  if (safeTone === SURFACE_DEFAULTS.Tone) {
    return;
  }
  vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-text-primary))`;
  vars['--_mj-tone-border'] =
    `var(--mj-tone-${safeTone}-border, var(--mj-surface-border, var(--_mj-surface-level-border, var(--mj-border-default))))`;
  vars['--_mj-tone-bg'] =
    `var(--mj-tone-${safeTone}-bg, var(--mj-surface-bg, var(--_mj-surface-level-bg, var(--mj-bg-surface))))`;
}

function appendSurfaceVisualRoleVars(vars: Record<string, string>, safeVisualRole: string): void {
  if (safeVisualRole === SURFACE_DEFAULTS.VisualRole) {
    return;
  }
  vars['--_mj-visual-role-bg'] =
    `var(--mj-visual-role-${safeVisualRole}-bg, var(--_mj-tone-bg, var(--mj-surface-bg, var(--_mj-surface-level-bg, var(--mj-bg-surface)))))`;
  vars['--_mj-visual-role-border'] =
    `var(--mj-visual-role-${safeVisualRole}-border, var(--_mj-tone-border, var(--mj-surface-border, var(--_mj-surface-level-border, var(--mj-border-default)))))`;
  vars['--_mj-visual-role-radius'] =
    `var(--mj-visual-role-${safeVisualRole}-radius, var(--_mj-surface-explicit-radius, var(--mj-surface-radius, var(--mj-radius-surface))))`;
  vars['--_mj-visual-role-padding'] =
    `var(--mj-visual-role-${safeVisualRole}-padding, var(--_mj-surface-explicit-padding, var(--mj-surface-padding, var(--mj-space-5))))`;
}

/**
 * Pure computation of surface classes, state guards, and private `--_mj-*` CSS variables.
 * Enforces the WAVE_0_SPEC rule that `sunken` surfaces are never interactive, hovered, or selected.
 */
export function ComputeSurfaceProps(input: SurfaceInputProps = {}): ComputedSurfaceProps {
  const safeLevel = SanitizeAxisSlug(input.Level, SURFACE_DEFAULTS.Level);
  const safeElevation = SanitizeAxisSlug(input.Elevation, SURFACE_DEFAULTS.Elevation);
  const safePadding = SanitizeAxisSlug(input.Padding, SURFACE_DEFAULTS.Padding);
  const safeRadius = SanitizeAxisSlug(input.Radius, SURFACE_DEFAULTS.Radius);
  const safeTone = SanitizeAxisSlug(input.Tone, SURFACE_DEFAULTS.Tone);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, SURFACE_DEFAULTS.VisualRole);

  const isSunken = safeLevel === 'sunken';
  const isFrameless = Boolean(input.Frameless) || safeLevel === 'bare';
  const isInteractive = Boolean(input.Interactive) && !isSunken;
  const isSelected = Boolean(input.Selected) && !isSunken;
  const isHovered = Boolean(input.Hovered) && !isSunken;

  const classes = resolveSurfaceClasses({ safeLevel, isFrameless, isInteractive, isSelected, isHovered });
  const cssVars: Record<string, string> = {};
  appendSurfaceLevelVars(cssVars, safeLevel);
  appendSurfaceLayoutVars(cssVars, safeElevation, safePadding, safeRadius);
  appendSurfaceToneVars(cssVars, safeTone);
  appendSurfaceVisualRoleVars(cssVars, safeVisualRole);

  return {
    SafeLevel: safeLevel,
    SafeElevation: safeElevation,
    SafePadding: safePadding,
    SafeRadius: safeRadius,
    SafeTone: safeTone,
    SafeVisualRole: safeVisualRole,
    IsSunken: isSunken,
    IsFrameless: isFrameless,
    IsInteractive: isInteractive,
    IsSelected: isSelected,
    IsHovered: isHovered,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
  };
}
