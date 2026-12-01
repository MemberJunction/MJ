/**
 * Pure host-computation function for the MJ UI Primitives `metric` primitive (Wave 1).
 */

import { SanitizeAxisSlug, SanitizeOptionalText } from './axis.js';
import {
  BUILTIN_METRIC_SIZES,
  VALID_METRIC_TRENDS,
  type ComputedMetricProps,
  type MetricInputProps,
  type MetricTrend,
} from './types.js';

const VALID_METRIC_TREND_SET: ReadonlySet<string> = new Set(VALID_METRIC_TRENDS);
const BUILTIN_METRIC_SIZE_SET: ReadonlySet<string> = new Set(BUILTIN_METRIC_SIZES);

/** Default values for `mj-metric` inputs. */
export const METRIC_DEFAULTS = {
  Label: '',
  Value: '—',
  FormattedDelta: null as string | null,
  Trend: 'flat' as MetricTrend,
  Unit: null as string | null,
  Size: 'md',
  Density: 'md',
  Tone: 'neutral',
  VisualRole: 'metric',
  AriaLabel: null as string | null,
} as const;

const METRIC_SIZE_VALUE_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-metric-xs-font-size, var(--mj-text-base))',
  sm: 'var(--mj-metric-sm-font-size, var(--mj-text-xl))',
  lg: 'var(--mj-metric-lg-font-size, var(--mj-text-3xl))',
};

const METRIC_DENSITY_MIN_HEIGHT_VAR_MAP: Readonly<Record<string, string>> = {
  xs: 'var(--mj-metric-xs-min-height, var(--mj-control-height-xs))',
  sm: 'var(--mj-metric-sm-min-height, var(--mj-control-height-sm))',
  lg: 'var(--mj-metric-lg-min-height, var(--mj-control-height-lg))',
};

const TREND_ICON_MAP: Readonly<Record<MetricTrend, 'arrow-up' | 'arrow-down' | 'minus'>> = {
  up: 'arrow-up',
  down: 'arrow-down',
  flat: 'minus',
};

const TREND_TONE_MAP: Readonly<Record<MetricTrend, 'success' | 'error' | 'neutral'>> = {
  up: 'success',
  down: 'error',
  flat: 'neutral',
};

function formatMetricValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return METRIC_DEFAULTS.Value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : METRIC_DEFAULTS.Value;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : METRIC_DEFAULTS.Value;
}

function resolveSafeTrend(raw: string | null | undefined): MetricTrend {
  const candidate = (raw ?? '').trim().toLowerCase();
  return VALID_METRIC_TREND_SET.has(candidate) ? (candidate as MetricTrend) : METRIC_DEFAULTS.Trend;
}

function resolveMetricClasses(params: {
  safeSize: string;
  safeTrend: MetricTrend;
  isCompact: boolean;
}): readonly string[] {
  const sizeClass = BUILTIN_METRIC_SIZE_SET.has(params.safeSize) ? `mj-metric-${params.safeSize}` : 'mj-metric-md';
  const classes = ['mj-metric', sizeClass, `mj-metric-trend-${params.safeTrend}`];
  if (params.isCompact) {
    classes.push('mj-metric-compact');
  }
  return classes;
}

function appendMetricSizeAndDensityVars(
  vars: Record<string, string>,
  safeSize: string,
  safeDensity: string,
  isCompact: boolean,
): void {
  if (safeSize !== METRIC_DEFAULTS.Size) {
    vars['--_mj-metric-value-size'] =
      METRIC_SIZE_VALUE_VAR_MAP[safeSize] ?? `var(--mj-metric-${safeSize}-font-size, var(--mj-text-2xl))`;
  }
  if (safeDensity !== METRIC_DEFAULTS.Density || isCompact) {
    const effectiveDensity = safeDensity !== METRIC_DEFAULTS.Density ? safeDensity : 'xs';
    vars['--_mj-metric-min-height'] =
      METRIC_DENSITY_MIN_HEIGHT_VAR_MAP[effectiveDensity] ??
      `var(--mj-metric-${effectiveDensity}-min-height, var(--mj-control-height-${effectiveDensity}))`;
  }
  if (isCompact) {
    vars['--_mj-metric-gap'] = 'var(--mj-metric-xs-gap, var(--mj-space-0-5))';
  }
}

function appendMetricToneVars(
  vars: Record<string, string>,
  safeTone: string,
  trendTone: 'success' | 'error' | 'neutral',
): void {
  if (safeTone !== METRIC_DEFAULTS.Tone) {
    vars['--_mj-tone-text'] = `var(--mj-tone-${safeTone}-text, var(--mj-metric-text, var(--mj-text-primary)))`;
    vars['--_mj-tone-border'] =
      `var(--mj-tone-${safeTone}-border, var(--mj-metric-border, var(--mj-border-default)))`;
    vars['--_mj-tone-bg'] = `var(--mj-tone-${safeTone}-bg, var(--mj-metric-bg, transparent))`;
  }
  if (trendTone !== 'neutral') {
    vars['--_mj-metric-delta-color'] = `var(--mj-tone-${trendTone}-text)`;
  }
}

function appendMetricVisualRoleVars(vars: Record<string, string>, safeVisualRole: string): void {
  if (safeVisualRole === METRIC_DEFAULTS.VisualRole) {
    return;
  }
  vars['--_mj-visual-role-text'] =
    `var(--mj-visual-role-${safeVisualRole}-text, var(--_mj-tone-text, var(--mj-metric-text, var(--mj-text-primary))))`;
  vars['--_mj-visual-role-bg'] =
    `var(--mj-visual-role-${safeVisualRole}-bg, var(--_mj-tone-bg, var(--mj-metric-bg, transparent)))`;
}

function buildMetricAriaLabel(params: {
  explicitAriaLabel: string | null;
  safeLabel: string;
  formattedValue: string;
  safeUnit: string | null;
  formattedDelta: string | null;
}): string | null {
  if (params.explicitAriaLabel) {
    return params.explicitAriaLabel;
  }
  const valueWithUnit = params.safeUnit ? `${params.formattedValue} ${params.safeUnit}` : params.formattedValue;
  const parts: string[] = [];
  if (params.safeLabel.length > 0) {
    parts.push(`${params.safeLabel}: ${valueWithUnit}`);
  } else {
    parts.push(valueWithUnit);
  }
  if (params.formattedDelta) {
    parts.push(params.formattedDelta);
  }
  return parts.join(', ');
}

/**
 * Pure computation of metric formatting metadata, trend tone/icon, compact xs density vars, and ARIA summary.
 */
export function ComputeMetricProps(input: MetricInputProps = {}): ComputedMetricProps {
  const safeLabel = SanitizeOptionalText(input.Label) ?? METRIC_DEFAULTS.Label;
  const formattedValue = formatMetricValue(input.Value);
  const formattedDelta = SanitizeOptionalText(input.FormattedDelta);
  const safeTrend = resolveSafeTrend(input.Trend);
  const safeUnit = SanitizeOptionalText(input.Unit);
  const safeSize = SanitizeAxisSlug(input.Size, METRIC_DEFAULTS.Size);
  const safeDensity = SanitizeAxisSlug(input.Density, METRIC_DEFAULTS.Density);
  const safeTone = SanitizeAxisSlug(input.Tone, METRIC_DEFAULTS.Tone);
  const safeVisualRole = SanitizeAxisSlug(input.VisualRole, METRIC_DEFAULTS.VisualRole);
  const explicitAriaLabel = SanitizeOptionalText(input.AriaLabel);

  const isCompact = safeSize === 'xs' || safeDensity === 'xs';
  const trendTone = TREND_TONE_MAP[safeTrend];
  const trendIconName = TREND_ICON_MAP[safeTrend];

  const classes = resolveMetricClasses({ safeSize, safeTrend, isCompact });
  const cssVars: Record<string, string> = {};
  appendMetricSizeAndDensityVars(cssVars, safeSize, safeDensity, isCompact);
  appendMetricToneVars(cssVars, safeTone, trendTone);
  appendMetricVisualRoleVars(cssVars, safeVisualRole);

  return {
    SafeLabel: safeLabel,
    FormattedValue: formattedValue,
    FormattedDelta: formattedDelta,
    HasDelta: formattedDelta !== null,
    SafeTrend: safeTrend,
    TrendIconName: trendIconName,
    TrendTone: trendTone,
    SafeUnit: safeUnit,
    HasUnit: safeUnit !== null,
    SafeSize: safeSize,
    SafeDensity: safeDensity,
    IsCompact: isCompact,
    SafeTone: safeTone,
    SafeVisualRole: safeVisualRole,
    Classes: classes,
    ClassName: classes.join(' '),
    CssVars: cssVars,
    AriaLabel: buildMetricAriaLabel({
      explicitAriaLabel,
      safeLabel,
      formattedValue,
      safeUnit,
      formattedDelta,
    }),
  };
}
