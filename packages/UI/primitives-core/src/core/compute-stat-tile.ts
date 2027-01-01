/**
 * Pure host-computation function for the MJ UI Primitives `stat-tile` composite primitive (Wave 1).
 * Composes `ComputeCardProps`, `ComputeMetricProps`, `ComputeBadgeProps`, and `ComputeIconProps`.
 */

import { SanitizeAxisSlug, SanitizeOptionalText } from './axis.js';
import { ComputeBadgeProps } from './compute-badge.js';
import { ComputeCardProps } from './compute-card.js';
import { ComputeIconProps } from './compute-icon.js';
import { ComputeMetricProps } from './compute-metric.js';
import {
  BUILTIN_STAT_TILE_SIZES,
  type ComputedStatTileProps,
  type StatTileInputProps,
  type StatTileSparklineMetadata,
} from './types.js';

const BUILTIN_STAT_TILE_SIZE_SET: ReadonlySet<string> = new Set(BUILTIN_STAT_TILE_SIZES);

/** Default values for `mj-stat-tile` inputs. */
export const STAT_TILE_DEFAULTS = {
  Level: 'elevated',
  Elevation: 'sm',
  Interactive: false,
  Selected: false,
  Hovered: false,
  Pressed: null as boolean | null,
  Disabled: false,
  Size: 'md',
  Tone: 'neutral',
  VisualRole: 'stat-tile',
  AriaLabel: null as string | null,
  HasSparkline: false,
} as const;

const STAT_TILE_PADDING_MAP: Readonly<Record<string, string>> = {
  xs: 'xs',
  sm: 'sm',
  md: 'md',
  lg: 'lg',
};

const STAT_TILE_GAP_MAP: Readonly<Record<string, string>> = {
  xs: 'xs',
  sm: 'sm',
  md: 'sm',
  lg: 'md',
};

const STAT_TILE_SIZE_PADDING_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-stat-tile-xs-padding, var(--mj-space-2))',
  sm: 'var(--mj-stat-tile-sm-padding, var(--mj-space-3))',
  lg: 'var(--mj-stat-tile-lg-padding, var(--mj-space-6))',
};

const STAT_TILE_SIZE_GAP_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-stat-tile-xs-gap, var(--mj-space-2))',
  sm: 'var(--mj-stat-tile-sm-gap, var(--mj-space-3))',
  lg: 'var(--mj-stat-tile-lg-gap, var(--mj-space-4))',
};

const STAT_TILE_SIZE_MIN_HEIGHT_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-stat-tile-xs-min-height, var(--mj-control-height-xs))',
  sm: 'var(--mj-stat-tile-sm-min-height, var(--mj-control-height-sm))',
  lg: 'var(--mj-stat-tile-lg-min-height, var(--mj-control-height-lg))',
};

function computeSparklineMetadata(
  hasSparkline: boolean | null | undefined,
  rawValues: readonly number[] | null | undefined,
): StatTileSparklineMetadata {
  const finiteValues = (rawValues ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const enabled = Boolean(hasSparkline) || finiteValues.length > 0;
  if (!enabled || finiteValues.length === 0) {
    return {
      Enabled: enabled,
      Values: [],
      NormalizedPoints: [],
      SvgPolylinePoints: '',
    };
  }
  const minVal = Math.min(...finiteValues);
  const maxVal = Math.max(...finiteValues);
  const range = maxVal - minVal;
  const denominator = finiteValues.length > 1 ? finiteValues.length - 1 : 1;
  const points = finiteValues.map((value, index) => {
    const x = Math.round((index / denominator) * 1000) / 10;
    const yNormalized = range === 0 ? 0.5 : (value - minVal) / range;
    const y = Math.round((24 - yNormalized * 20 - 2) * 10) / 10;
    return { X: x, Y: y };
  });
  return {
    Enabled: true,
    Values: finiteValues,
    NormalizedPoints: points,
    SvgPolylinePoints: points.map((p) => `${p.X},${p.Y}`).join(' '),
  };
}

function resolveStatTileClasses(params: {
  safeSize: string;
  isCompact: boolean;
  isInteractive: boolean;
  isDisabled: boolean;
  isSelected: boolean;
  isHovered: boolean;
  hasSparkline: boolean;
}): readonly string[] {
  const sizeClass = BUILTIN_STAT_TILE_SIZE_SET.has(params.safeSize)
    ? `mj-stat-tile-${params.safeSize}`
    : 'mj-stat-tile-md';
  const classes = ['mj-stat-tile', sizeClass];
  if (params.isCompact) {
    classes.push('mj-stat-tile-compact');
  }
  if (params.isInteractive) {
    classes.push('mj-stat-tile-interactive');
  }
  if (params.isDisabled) {
    classes.push('mj-stat-tile-disabled');
  }
  if (params.hasSparkline) {
    classes.push('mj-stat-tile-has-sparkline');
  }
  if (params.isSelected) {
    classes.push('is-selected');
  }
  if (params.isHovered) {
    classes.push('is-hover');
  }
  return classes;
}

/**
 * Pure computation of stat-tile composite props delegating container, metric, badge, icon,
 * and sparkline slot metadata to their shared `Compute*Props` functions.
 */
export function ComputeStatTileProps(input: StatTileInputProps = {}): ComputedStatTileProps {
  const safeSize = SanitizeAxisSlug(input.Size, STAT_TILE_DEFAULTS.Size);
  const isCompact = safeSize === 'xs';
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, STAT_TILE_DEFAULTS.VisualRole);
  const safeTone = SanitizeAxisSlug(input.Tone, STAT_TILE_DEFAULTS.Tone);

  const card = ComputeCardProps({
    Level: input.Level ?? STAT_TILE_DEFAULTS.Level,
    Elevation: input.Elevation ?? STAT_TILE_DEFAULTS.Elevation,
    Interactive: input.Interactive,
    Selected: input.Selected,
    Hovered: input.Hovered,
    Pressed: input.Pressed,
    Disabled: input.Disabled,
    Padding: STAT_TILE_PADDING_MAP[safeSize] ?? 'md',
    Gap: STAT_TILE_GAP_MAP[safeSize] ?? 'sm',
    Tone: safeTone,
    VisualRole: safeVisualRole === STAT_TILE_DEFAULTS.VisualRole ? 'card' : safeVisualRole,
    AriaLabel: input.AriaLabel,
  });

  const metric = ComputeMetricProps({
    Label: input.Label,
    Value: input.Value,
    FormattedDelta: input.FormattedDelta,
    Trend: input.Trend,
    Unit: input.Unit,
    Size: safeSize,
    Density: isCompact ? 'xs' : safeSize === 'sm' ? 'sm' : 'md',
    Tone: safeTone,
  });

  const badgeText = SanitizeOptionalText(input.BadgeText);
  const badge = badgeText
    ? ComputeBadgeProps({
        Tone: input.BadgeTone ?? safeTone,
        Variant: input.BadgeVariant ?? 'subtle',
        Size: isCompact ? 'xs' : 'sm',
        Pill: true,
      })
    : null;

  const iconName = SanitizeOptionalText(input.IconName);
  const icon = iconName
    ? ComputeIconProps({
        Name: iconName,
        Size: isCompact ? 'sm' : 'md',
        Tone: input.IconTone ?? safeTone,
        Decorative: true,
      })
    : null;

  const sparkline = computeSparklineMetadata(input.HasSparkline, input.SparklineValues);
  const classes = resolveStatTileClasses({
    safeSize,
    isCompact,
    isInteractive: card.IsInteractive,
    isDisabled: card.IsDisabled,
    isSelected: card.IsSelected,
    isHovered: card.IsHovered,
    hasSparkline: sparkline.Enabled,
  });

  const {
    '--_mj-card-explicit-padding': _omittedCardPadding,
    '--_mj-card-explicit-gap': _omittedCardGap,
    ...cardHostVars
  } = card.CssVars;

  const cssVars: Record<string, string> = {
    ...cardHostVars,
  };
  if (safeSize !== STAT_TILE_DEFAULTS.Size) {
    cssVars['--_mj-stat-tile-padding'] =
      STAT_TILE_SIZE_PADDING_VAR_MAP[safeSize] ?? `var(--mj-stat-tile-${safeSize}-padding, var(--mj-space-4))`;
    cssVars['--_mj-stat-tile-gap'] =
      STAT_TILE_SIZE_GAP_VAR_MAP[safeSize] ?? `var(--mj-stat-tile-${safeSize}-gap, var(--mj-space-3))`;
    cssVars['--_mj-stat-tile-min-height'] =
      STAT_TILE_SIZE_MIN_HEIGHT_VAR_MAP[safeSize] ??
      `var(--mj-stat-tile-${safeSize}-min-height, var(--mj-control-height-md))`;
  }

  const ariaLabel = card.AriaLabel ?? metric.AriaLabel;
  const ariaRole: 'button' | 'region' = card.IsInteractive ? 'button' : 'region';

  return {
    Card: card,
    Metric: metric,
    Badge: badge,
    BadgeText: badgeText,
    Icon: icon,
    Sparkline: sparkline,
    SafeSize: safeSize,
    IsCompact: isCompact,
    IsInteractive: card.IsInteractive,
    IsSelected: card.IsSelected,
    IsHovered: card.IsHovered,
    IsDisabled: card.IsDisabled,
    AppRegion: card.AppRegion,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
    AriaRole: ariaRole,
    TabIndex: card.TabIndex,
    AriaPressed: card.AriaPressed,
    AriaDisabled: card.AriaDisabled,
    AriaLabel: ariaLabel,
  };
}
