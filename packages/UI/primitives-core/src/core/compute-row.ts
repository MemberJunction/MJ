/**
 * Pure host-computation function for the MJ UI Primitives `row` primitive (P1).
 */

import { SanitizeAxisSlug } from './axis.js';
import { IsCompositeRowRole } from './roving-tabindex.js';
import {
  VALID_ROW_ITEM_ROLES,
  type ComputedRowProps,
  type RowInputProps,
  type RowItemRole,
} from './types.js';

const VALID_ROW_ITEM_ROLE_SET: ReadonlySet<string> = new Set(VALID_ROW_ITEM_ROLES);

/** Default values for `mj-row` inputs. */
export const ROW_DEFAULTS = {
  Density: 'md',
  Interactive: false,
  Selected: false,
  Hovered: false,
  Pressed: null,
  Disabled: false,
  Tone: 'neutral',
  VisualRole: 'row',
  ItemRole: 'button' as RowItemRole,
} as const;

const ROW_DENSITY_PADDING_MAP: Readonly<Record<string, { block: string; inline: string }>> = {
  xs: { block: 'var(--mj-space-1)', inline: 'var(--mj-space-2)' },
  sm: { block: 'var(--mj-space-1-5)', inline: 'var(--mj-space-2-5)' },
  lg: { block: 'var(--mj-space-3)', inline: 'var(--mj-space-4)' },
};

function resolveSafeItemRole(raw: string | null | undefined): RowItemRole {
  const candidate = (raw ?? '').trim();
  return VALID_ROW_ITEM_ROLE_SET.has(candidate) ? (candidate as RowItemRole) : ROW_DEFAULTS.ItemRole;
}

function resolveRowClasses(params: {
  isInteractive: boolean;
  isDisabled: boolean;
  isHighlighted: boolean;
  isHovered: boolean;
}): readonly string[] {
  const classes = ['mj-row'];
  if (params.isInteractive) {
    classes.push('mj-row-interactive');
  }
  if (params.isDisabled) {
    classes.push('mj-row-disabled');
  }
  if (params.isHighlighted) {
    classes.push('is-selected');
  }
  if (params.isHovered) {
    classes.push('is-hover');
  }
  return classes;
}

function appendRowDensityVars(vars: Record<string, string>, safeDensity: string): void {
  if (safeDensity === ROW_DEFAULTS.Density) {
    return;
  }
  vars['--_mj-row-explicit-min-height'] = `var(--mj-control-height-${safeDensity})`;
  const padding = ROW_DENSITY_PADDING_MAP[safeDensity];
  if (padding) {
    vars['--_mj-row-explicit-padding-block'] = padding.block;
    vars['--_mj-row-explicit-padding-inline'] = padding.inline;
  } else {
    vars['--_mj-row-explicit-padding-block'] = `var(--mj-space-${safeDensity})`;
    vars['--_mj-row-explicit-padding-inline'] = `var(--mj-space-${safeDensity})`;
  }
}

function appendRowToneVars(vars: Record<string, string>, safeTone: string): void {
  if (safeTone === ROW_DEFAULTS.Tone) {
    return;
  }
  vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-row-text, var(--mj-text-primary)))`;
  vars['--_mj-tone-border'] = `var(--mj-tone-${safeTone}-border, var(--mj-row-border, transparent))`;
  vars['--_mj-tone-bg'] = `var(--mj-tone-${safeTone}-bg, var(--mj-row-bg, transparent))`;
}

function appendRowVisualRoleVars(vars: Record<string, string>, safeVisualRole: string): void {
  if (safeVisualRole === ROW_DEFAULTS.VisualRole) {
    return;
  }
  vars['--_mj-visual-role-bg'] =
    `var(--mj-visual-role-${safeVisualRole}-bg, var(--_mj-tone-bg, var(--mj-row-bg, transparent)))`;
  vars['--_mj-visual-role-border'] =
    `var(--mj-visual-role-${safeVisualRole}-border, var(--_mj-tone-border, var(--mj-row-border, transparent)))`;
  vars['--_mj-visual-role-radius'] =
    `var(--mj-visual-role-${safeVisualRole}-radius, var(--mj-row-radius, var(--mj-radius-control)))`;
  vars['--_mj-visual-role-padding-block'] =
    `var(--mj-visual-role-${safeVisualRole}-padding-block, var(--_mj-row-explicit-padding-block, var(--mj-row-padding-block, var(--mj-space-2-5))))`;
  vars['--_mj-visual-role-padding-inline'] =
    `var(--mj-visual-role-${safeVisualRole}-padding-inline, var(--_mj-row-explicit-padding-inline, var(--mj-row-padding-inline, var(--mj-space-3))))`;
}

function resolveTabIndex(params: {
  isInteractive: boolean;
  isDisabled: boolean;
  safeItemRole: RowItemRole;
  isSelected: boolean;
  rovingTabStop: boolean;
}): 0 | -1 | null {
  if (!params.isInteractive || params.isDisabled) {
    return null;
  }
  if (IsCompositeRowRole(params.safeItemRole)) {
    return params.isSelected || params.rovingTabStop ? 0 : -1;
  }
  return 0;
}

/**
 * Pure computation of row classes, ARIA attributes, roving tabindex, and `--_mj-*` CSS variables.
 */
export function ComputeRowProps(input: RowInputProps = {}): ComputedRowProps {
  const safeDensity = SanitizeAxisSlug(input.Density, ROW_DEFAULTS.Density);
  const safeTone = SanitizeAxisSlug(input.Tone, ROW_DEFAULTS.Tone);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, ROW_DEFAULTS.VisualRole);
  const safeItemRole = resolveSafeItemRole(input.ItemRole);

  const isInteractive = Boolean(input.Interactive);
  const isDisabled = Boolean(input.Disabled);
  const isSelected = Boolean(input.Selected);
  const pressed = input.Pressed ?? null;
  const isHighlighted = isSelected || pressed === true;
  const isHovered = Boolean(input.Hovered) && !isDisabled;

  const classes = resolveRowClasses({ isInteractive, isDisabled, isHighlighted, isHovered });
  const cssVars: Record<string, string> = {};
  appendRowDensityVars(cssVars, safeDensity);
  appendRowToneVars(cssVars, safeTone);
  appendRowVisualRoleVars(cssVars, safeVisualRole);

  const tabIndex = resolveTabIndex({
    isInteractive,
    isDisabled,
    safeItemRole,
    isSelected,
    rovingTabStop: Boolean(input.RovingTabStop),
  });

  return {
    SafeDensity: safeDensity,
    SafeTone: safeTone,
    SafeVisualRole: safeVisualRole,
    SafeItemRole: safeItemRole,
    IsInteractive: isInteractive,
    IsSelected: isSelected,
    IsHighlighted: isHighlighted,
    IsHovered: isHovered,
    IsDisabled: isDisabled,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
    AriaRole: isInteractive ? safeItemRole : null,
    TabIndex: tabIndex,
    AriaSelected: isInteractive && safeItemRole === 'option' ? (isSelected ? 'true' : 'false') : null,
    AriaChecked: isInteractive && safeItemRole === 'menuitemradio' ? (isSelected ? 'true' : 'false') : null,
    AriaPressed:
      isInteractive && safeItemRole === 'button' && pressed !== null ? (pressed ? 'true' : 'false') : null,
    AriaDisabled: isInteractive && isDisabled ? 'true' : null,
  };
}
