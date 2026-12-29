/**
 * Pure L0 Pivot Conditional Formatting Engine.
 *
 * Resolves semantic color tones, normalized heatmap/bar intensity, and accessible
 * range icons for every Pivot cell and column header. Zero DOM, zero framework,
 * zero MemberJunction runtime dependencies.
 */

import type {
  PivotColorScalePreset,
  PivotColumnFormatRule,
  PivotFormatApplyTo,
  PivotIconPosition,
  PivotIconSetPreset,
  PivotRangeBasis,
  PivotSemanticTone,
  PivotValueRangeRule,
  PivotViewConfigSpec,
} from '../types/display-config.js';

/** Canonical option metadata shared by Angular and React Property Sheets. */
export interface PivotFormatCatalogOption<TValue extends string = string> {
  Value: TValue;
  Label: string;
  Description: string;
  Icon?: string;
  Tone?: PivotSemanticTone;
}

/** Input passed to {@link ResolvePivotCellFormat} for a single pivot data cell. */
export interface PivotCellFormatInput {
  Value: number | null;
  Bounds?: { Min: number; Max: number } | null;
  ColumnKey?: string | null;
  ColumnLabel?: string | null;
  ColumnIndex?: number;
  MetricField?: string | null;
  MetricLabel?: string | null;
  Config?: PivotViewConfigSpec | null;
}

/** Deterministic, framework-free visual formatting instruction for a pivot data cell. */
export interface ResolvedPivotCellFormat {
  Tone: PivotSemanticTone;
  CellTone: PivotSemanticTone;
  BarTone: PivotSemanticTone;
  IntensityPct: number;
  NormalizedRatio: number;
  IconClass: string | null;
  IconTone: PivotSemanticTone;
  IconPosition: PivotIconPosition;
  AriaLabel: string | null;
  MatchedRuleLabel: string | null;
}

/** Canonical built-in color scale catalog for Angular & React Property Sheets. */
export const PIVOT_COLOR_SCALE_OPTIONS: readonly PivotFormatCatalogOption<PivotColorScalePreset>[] = [
  { Value: 'brand', Label: 'Brand', Description: 'Monochrome brand intensity ramp.' },
  { Value: 'traffic-light', Label: 'Traffic Light', Description: 'Low danger, mid warning, high success.' },
  { Value: 'traffic-light-reverse', Label: 'Traffic Light (Reverse)', Description: 'Low success, mid warning, high danger.' },
  { Value: 'warm-heat', Label: 'Warm Heat', Description: 'Cool info to warm amber to hot danger.' },
  { Value: 'cool-blue', Label: 'Cool Blue', Description: 'Teal-cyan low to deep info blue high.' },
  { Value: 'diverging', Label: 'Diverging', Description: 'Below center info, neutral center, above center success.' },
  { Value: 'distinct-columns', Label: 'Distinct per Column', Description: 'Assigns harmonious semantic tones per column group.' },
];

/** Canonical built-in icon set catalog for Angular & React Property Sheets. */
export const PIVOT_ICON_SET_OPTIONS: readonly PivotFormatCatalogOption<PivotIconSetPreset>[] = [
  { Value: 'none', Label: 'None', Description: 'No cell icons.' },
  { Value: 'arrows', Label: 'Trend Arrows', Description: 'Down, flat, and up trend indicators.', Icon: 'fa-solid fa-arrow-trend-up' },
  { Value: 'dots', Label: 'Status Dots', Description: 'Semantic status dot indicators.', Icon: 'fa-solid fa-circle' },
  { Value: 'stars', Label: 'Stars', Description: 'Filled, half, and outline tier stars.', Icon: 'fa-solid fa-star' },
  { Value: 'medals', Label: 'Medals', Description: 'Trophy, medal, and award tier icons.', Icon: 'fa-solid fa-trophy' },
  { Value: 'check-warn-x', Label: 'Check / Warn / Alert', Description: 'Checkmark, caution triangle, and alert cross.', Icon: 'fa-solid fa-circle-check' },
];

/** Canonical semantic tone catalog mapped 1:1 to `--mj-*` tokens in L1 CSS. */
export const PIVOT_SEMANTIC_TONE_OPTIONS: readonly PivotFormatCatalogOption<PivotSemanticTone>[] = [
  { Value: 'brand', Label: 'Brand', Description: 'Primary brand accent.', Tone: 'brand' },
  { Value: 'info', Label: 'Info (Blue)', Description: 'Informational blue / silver.', Tone: 'info' },
  { Value: 'success', Label: 'Success (Green)', Description: 'Positive / passing green.', Tone: 'success' },
  { Value: 'warning', Label: 'Warning (Gold / Amber)', Description: 'Gold / amber highlight.', Tone: 'warning' },
  { Value: 'danger', Label: 'Danger (Red)', Description: 'Alert / low-performance red.', Tone: 'danger' },
  { Value: 'neutral', Label: 'Neutral (Slate)', Description: 'Subtle neutral slate.', Tone: 'neutral' },
  { Value: 'accent-1', Label: 'Accent 1 (Violet)', Description: 'Categorical violet accent.', Tone: 'accent-1' },
  { Value: 'accent-2', Label: 'Accent 2 (Teal)', Description: 'Categorical teal accent.', Tone: 'accent-2' },
  { Value: 'accent-3', Label: 'Accent 3 (Bronze / Copper)', Description: 'Warm copper-bronze accent.', Tone: 'accent-3' },
  { Value: 'accent-4', Label: 'Accent 4 (Rose)', Description: 'Categorical rose accent.', Tone: 'accent-4' },
  { Value: 'accent-5', Label: 'Accent 5 (Indigo)', Description: 'Categorical indigo accent.', Tone: 'accent-5' },
];

/** Canonical curated FontAwesome icon choices for custom value-range rules. */
export const PIVOT_PRESET_ICONS: readonly PivotFormatCatalogOption<string>[] = [
  { Value: '', Label: '(None)', Description: 'No icon override.' },
  { Value: 'fa-solid fa-trophy', Label: 'Trophy', Description: 'Top achievement / Gold.', Icon: 'fa-solid fa-trophy' },
  { Value: 'fa-solid fa-medal', Label: 'Medal', Description: 'Runner-up / Silver.', Icon: 'fa-solid fa-medal' },
  { Value: 'fa-solid fa-award', Label: 'Award', Description: 'Honoree / Bronze.', Icon: 'fa-solid fa-award' },
  { Value: 'fa-solid fa-star', Label: 'Star', Description: 'High rating / Featured.', Icon: 'fa-solid fa-star' },
  { Value: 'fa-solid fa-arrow-trend-up', Label: 'Trend Up', Description: 'High / Positive trend.', Icon: 'fa-solid fa-arrow-trend-up' },
  { Value: 'fa-solid fa-minus', Label: 'Flat / Mid', Description: 'Neutral / Mid band.', Icon: 'fa-solid fa-minus' },
  { Value: 'fa-solid fa-arrow-trend-down', Label: 'Trend Down', Description: 'Low / Downward trend.', Icon: 'fa-solid fa-arrow-trend-down' },
  { Value: 'fa-solid fa-circle-check', Label: 'Check', Description: 'Healthy / On target.', Icon: 'fa-solid fa-circle-check' },
  { Value: 'fa-solid fa-triangle-exclamation', Label: 'Warning', Description: 'Caution / Watch.', Icon: 'fa-solid fa-triangle-exclamation' },
  { Value: 'fa-solid fa-circle-xmark', Label: 'Alert', Description: 'Critical / Off target.', Icon: 'fa-solid fa-circle-xmark' },
  { Value: 'fa-solid fa-fire', Label: 'Flame', Description: 'Peak / Hot spot.', Icon: 'fa-solid fa-fire' },
  { Value: 'fa-solid fa-circle', Label: 'Dot', Description: 'Compact status dot.', Icon: 'fa-solid fa-circle' },
];

const VALID_TONE_SET: ReadonlySet<string> = new Set(PIVOT_SEMANTIC_TONE_OPTIONS.map((o) => o.Value));
const VALID_SCALE_SET: ReadonlySet<string> = new Set(PIVOT_COLOR_SCALE_OPTIONS.map((o) => o.Value));
const VALID_ICON_SET_SET: ReadonlySet<string> = new Set(PIVOT_ICON_SET_OPTIONS.map((o) => o.Value));
const VALID_BASIS_SET: ReadonlySet<string> = new Set<PivotRangeBasis>(['value', 'percent']);
const VALID_APPLY_TO_SET: ReadonlySet<string> = new Set<PivotFormatApplyTo>(['cell', 'bar', 'both']);

const SAFE_FA_ICON_PATTERN = /^fa-(?:solid|regular|brands)\s+fa-[a-z0-9-]+$/i;
const MIDPOINT_RATIO = 0.5; // Center ratio for balanced 2-band and flat-range evaluation
const LOW_TERTILE_CUTOFF = 1 / 3; // Lower third boundary for 3-band scales and icon sets
const HIGH_TERTILE_CUTOFF = 2 / 3; // Upper third boundary for 3-band scales and icon sets
const DIVERGING_LOW_CUTOFF = 0.45; // Lower edge of neutral midpoint band in diverging scale
const DIVERGING_HIGH_CUTOFF = 0.55; // Upper edge of neutral midpoint band in diverging scale
const DIVERGING_MID_INTENSITY_PCT = 18; // Subtle neutral intensity around diverging midpoint
const DIVERGING_EDGE_BASE_PCT = 18; // Minimum intensity just outside diverging midpoint
const DIVERGING_EDGE_SPAN_PCT = 82; // Additional intensity scaled toward diverging extremes
const TRAFFIC_BAND_FLOOR_PCT = 32; // Minimum intensity inside traffic-light bands so color hue reads clearly
const TRAFFIC_BAND_SPAN_PCT = 68; // Dynamic range within each traffic-light band
const WARM_HEAT_FLOOR_PCT = 20; // Floor intensity for warm-heat low values
const WARM_HEAT_SPAN_PCT = 80; // Dynamic range for warm-heat progression
const CUSTOM_RULE_MIN_INTENSITY_PCT = 55; // Ensures explicit value-range rules remain visible even near zero
const MIN_HEATMAP_NON_NULL_INTENSITY_PCT = 5; // Distinguishes lowest finite cell from null/empty cells
const PERCENT_MULTIPLIER = 100; // Converts 0..1 ratio to 0..100 percentage scale
const DEFAULT_HIGH_RANGE_MIN_PCT = 67; // Default upper-tertile threshold for first new range rule
const DEFAULT_MID_RANGE_MIN_PCT = 33; // Default middle-tertile lower threshold for second new range rule
const DEFAULT_MID_RANGE_MAX_PCT = 66; // Default middle-tertile upper threshold for second new range rule
const DEFAULT_LOW_RANGE_MAX_PCT = 32; // Default lower-tertile upper threshold for third new range rule

const DISTINCT_COLUMN_PALETTE: readonly PivotSemanticTone[] = [
  'brand',
  'accent-2',
  'accent-1',
  'success',
  'warning',
  'accent-4',
  'accent-5',
  'accent-3',
  'info',
];

const SEMANTIC_COLUMN_TONE_KEYWORDS: ReadonlyArray<{ Pattern: RegExp; Tone: PivotSemanticTone }> = [
  { Pattern: /\b(?:gold|champion|1st|platinum)\b/i, Tone: 'warning' },
  { Pattern: /\b(?:silver|2nd)\b/i, Tone: 'info' },
  { Pattern: /\b(?:bronze|3rd|copper)\b/i, Tone: 'accent-3' },
  { Pattern: /^(?:none|n\/a|na|blank|\(blank\)|unassigned|other|unknown|null|-)$/i, Tone: 'neutral' },
  { Pattern: /\b(?:pass|passed|active|won|approved|complete|completed|success|healthy|yes)\b/i, Tone: 'success' },
  { Pattern: /\b(?:fail|failed|error|lost|rejected|critical|blocked|overdue|cancel|cancelled|canceled)\b/i, Tone: 'danger' },
  { Pattern: /\b(?:pending|in progress|review|draft)\b/i, Tone: 'brand' },
];

/** Canonical L0 type guard for {@link PivotSemanticTone}. */
export function IsPivotSemanticTone(value: unknown): value is PivotSemanticTone {
  return typeof value === 'string' && VALID_TONE_SET.has(value);
}

/** Canonical L0 type guard for {@link PivotColorScalePreset}. */
export function IsPivotColorScalePreset(value: unknown): value is PivotColorScalePreset {
  return typeof value === 'string' && VALID_SCALE_SET.has(value);
}

/** Canonical L0 type guard for {@link PivotIconSetPreset}. */
export function IsPivotIconSetPreset(value: unknown): value is PivotIconSetPreset {
  return typeof value === 'string' && VALID_ICON_SET_SET.has(value);
}

/** Canonical L0 type guard for {@link PivotRangeBasis}. */
export function IsPivotRangeBasis(value: unknown): value is PivotRangeBasis {
  return typeof value === 'string' && VALID_BASIS_SET.has(value);
}

/** Canonical L0 type guard for {@link PivotFormatApplyTo}. */
export function IsPivotFormatApplyTo(value: unknown): value is PivotFormatApplyTo {
  return typeof value === 'string' && VALID_APPLY_TO_SET.has(value);
}

/**
 * Resolves the canonical effective color scale from `PivotViewConfigSpec` (single L0 source of truth
 * reconciling `colorScale` and the `colorByColumn` convenience flag).
 */
export function ResolveEffectivePivotColorScale(config?: PivotViewConfigSpec | null): PivotColorScalePreset {
  if (!config) return 'brand';
  if (IsPivotColorScalePreset(config.colorScale) && config.colorScale !== 'brand') {
    return config.colorScale;
  }
  if (config.colorByColumn) {
    return 'distinct-columns';
  }
  return IsPivotColorScalePreset(config.colorScale) ? config.colorScale : 'brand';
}

/**
 * Creates a non-overlapping default {@link PivotValueRangeRule} for Property Sheet "+ Range Rule"
 * buttons so newly added rules partition 0-100% into high / mid / low tertiles without shadowing.
 */
export function CreateDefaultPivotValueRangeRule(existingRuleCount: number): PivotValueRangeRule {
  if (existingRuleCount === 0) {
    return {
      min: DEFAULT_HIGH_RANGE_MIN_PCT,
      max: PERCENT_MULTIPLIER,
      basis: 'percent',
      tone: 'success',
      icon: 'fa-solid fa-arrow-trend-up',
      label: 'High',
      applyTo: 'both',
    };
  }
  if (existingRuleCount === 1) {
    return {
      min: DEFAULT_MID_RANGE_MIN_PCT,
      max: DEFAULT_MID_RANGE_MAX_PCT,
      basis: 'percent',
      tone: 'warning',
      icon: 'fa-solid fa-minus',
      label: 'Medium',
      applyTo: 'both',
    };
  }
  return {
    min: 0,
    max: DEFAULT_LOW_RANGE_MAX_PCT,
    basis: 'percent',
    tone: 'danger',
    icon: 'fa-solid fa-arrow-trend-down',
    label: 'Low',
    applyTo: 'both',
  };
}

/** Validates and normalizes a FontAwesome icon class string to prevent arbitrary class injection. */
export function SanitizePivotIconClass(icon: string | null | undefined): string | null {
  if (typeof icon !== 'string') return null;
  const normalized = icon.trim().replace(/\s+/g, ' ');
  return SAFE_FA_ICON_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Resolves a harmonious semantic tone for a pivot column group label using smart keyword
 * recognition (e.g., Gold -> warning, Silver -> info, Bronze -> accent-3, None -> neutral)
 * with deterministic palette cycling fallback.
 */
export function ResolveSemanticColumnTone(columnLabel: string | null | undefined, columnIndex = 0): PivotSemanticTone {
  const trimmed = (columnLabel ?? '').trim();
  if (trimmed.length > 0) {
    for (const entry of SEMANTIC_COLUMN_TONE_KEYWORDS) {
      if (entry.Pattern.test(trimmed)) {
        return entry.Tone;
      }
    }
  }
  const safeIndex = Number.isFinite(columnIndex) ? Math.abs(Math.trunc(columnIndex)) : 0;
  return DISTINCT_COLUMN_PALETTE[safeIndex % DISTINCT_COLUMN_PALETTE.length] ?? 'brand';
}

/**
 * Resolves an optional header accent tone for a pivot column when column-level coloring
 * (`colorByColumn`, `colorScale: 'distinct-columns'`, or a matching `columnRules` tone) is active.
 */
export function ResolvePivotColumnTone(params: {
  ColumnKey?: string | null;
  ColumnLabel?: string | null;
  ColumnIndex?: number;
  MetricField?: string | null;
  MetricLabel?: string | null;
  Config?: PivotViewConfigSpec | null;
}): PivotSemanticTone | null {
  const cfg = params.Config;
  if (!cfg) return null;

  const matchedRule = findBestColumnRule(
    cfg.columnRules,
    params.ColumnKey,
    params.ColumnLabel,
    params.MetricField,
    params.MetricLabel,
  );
  if (IsPivotSemanticTone(matchedRule?.tone)) {
    return matchedRule.tone;
  }
  const effectiveScale = IsPivotColorScalePreset(matchedRule?.colorScale)
    ? matchedRule.colorScale
    : ResolveEffectivePivotColorScale(cfg);
  if (effectiveScale === 'distinct-columns') {
    return ResolveSemanticColumnTone(params.ColumnLabel ?? params.ColumnKey, params.ColumnIndex ?? 0);
  }
  return null;
}

/**
 * Pure L0 resolver computing cell tone, bar tone, normalized intensity, icon, and accessible
 * status label for a single Pivot data cell.
 *
 * Precedence:
 * 1. Most-specific matching `columnRules` entry (`columnKey + metricField` > `columnKey` > `metricField`).
 *    When a matched column rule explicitly sets `tone` or `colorScale` (without its own `valueRanges`),
 *    that explicit column override takes precedence over top-level `valueRanges`.
 * 2. First matching `valueRanges` rule (column rule `valueRanges` override top-level `valueRanges`).
 * 3. Active `colorScale` preset (reconciled with `colorByColumn` via {@link ResolveEffectivePivotColorScale}).
 * 4. Active `iconSet` preset (when no matched range rule supplied an explicit `icon`). For red/green
 *    semantic scales (`traffic-light`, `traffic-light-reverse`, `diverging`) when `iconSet` is omitted,
 *    defaults to `'arrows'` to preserve WCAG 1.4.1 non-color-only affordance unless `iconSet: 'none'` is set.
 */
export function ResolvePivotCellFormat(input: PivotCellFormatInput): ResolvedPivotCellFormat {
  const cfg = input.Config ?? null;
  const iconPosition: PivotIconPosition = cfg?.iconPosition === 'end' ? 'end' : 'start';
  const columnLabel = input.ColumnLabel ?? input.ColumnKey ?? null;
  const columnIndex = input.ColumnIndex ?? 0;

  const matchedColumnRule = findBestColumnRule(
    cfg?.columnRules,
    input.ColumnKey,
    input.ColumnLabel,
    input.MetricField,
    input.MetricLabel,
  );

  const effectiveScale: PivotColorScalePreset = IsPivotColorScalePreset(matchedColumnRule?.colorScale)
    ? matchedColumnRule.colorScale
    : ResolveEffectivePivotColorScale(cfg);

  const explicitIconSet = IsPivotIconSetPreset(matchedColumnRule?.iconSet)
    ? matchedColumnRule.iconSet
    : IsPivotIconSetPreset(cfg?.iconSet)
      ? cfg.iconSet
      : undefined;
  const effectiveIconSet: PivotIconSetPreset =
    explicitIconSet ??
    (effectiveScale === 'traffic-light' || effectiveScale === 'traffic-light-reverse' || effectiveScale === 'diverging'
      ? 'arrows'
      : 'none');

  const safeRuleTone: PivotSemanticTone | null = IsPivotSemanticTone(matchedColumnRule?.tone)
    ? matchedColumnRule.tone
    : null;
  const columnOverridesColor = Boolean(safeRuleTone || IsPivotColorScalePreset(matchedColumnRule?.colorScale));
  const effectiveRanges: readonly PivotValueRangeRule[] | undefined =
    matchedColumnRule?.valueRanges && matchedColumnRule.valueRanges.length > 0
      ? matchedColumnRule.valueRanges
      : columnOverridesColor
        ? undefined
        : cfg?.valueRanges;

  if (input.Value === null || !Number.isFinite(input.Value)) {
    const emptyTone: PivotSemanticTone = safeRuleTone ?? 'neutral';
    return {
      Tone: emptyTone,
      CellTone: emptyTone,
      BarTone: emptyTone,
      IntensityPct: 0,
      NormalizedRatio: 0,
      IconClass: null,
      IconTone: emptyTone,
      IconPosition: iconPosition,
      AriaLabel: null,
      MatchedRuleLabel: null,
    };
  }

  const ratio = computeNormalizedRatio(input.Value, input.Bounds);
  const scaleResult = evaluateColorScale(effectiveScale, ratio, input.Value, input.Bounds, columnLabel, columnIndex);

  let baseTone: PivotSemanticTone = scaleResult.Tone;
  let intensityPct = scaleResult.IntensityPct;

  if (safeRuleTone && !IsPivotColorScalePreset(matchedColumnRule?.colorScale)) {
    baseTone = safeRuleTone;
    intensityPct = computeNonNegativeZeroAwareIntensity(input.Value, ratio, input.Bounds);
  }

  let cellTone: PivotSemanticTone = baseTone;
  let barTone: PivotSemanticTone = baseTone;
  let tone: PivotSemanticTone = baseTone;
  let iconClass: string | null = null;
  let iconTone: PivotSemanticTone = baseTone;
  let matchedRuleLabel: string | null = null;
  let ariaLabel: string | null = scaleResult.BandLabel;

  const matchedRange = matchValueRangeRule(effectiveRanges, input.Value, ratio);
  if (matchedRange && IsPivotSemanticTone(matchedRange.tone)) {
    const applyTo: PivotFormatApplyTo = IsPivotFormatApplyTo(matchedRange.applyTo) ? matchedRange.applyTo : 'both';
    if (applyTo === 'cell' || applyTo === 'both') {
      cellTone = matchedRange.tone;
      intensityPct = Math.max(intensityPct, CUSTOM_RULE_MIN_INTENSITY_PCT);
    }
    if (applyTo === 'bar' || applyTo === 'both') {
      barTone = matchedRange.tone;
    }
    if (applyTo !== 'bar') {
      tone = matchedRange.tone;
      iconTone = matchedRange.tone;
    }

    const sanitizedIcon = SanitizePivotIconClass(matchedRange.icon);
    if (sanitizedIcon) {
      iconClass = sanitizedIcon;
      iconTone = matchedRange.tone;
    }
    if (typeof matchedRange.label === 'string' && matchedRange.label.trim().length > 0) {
      matchedRuleLabel = matchedRange.label.trim();
      ariaLabel = matchedRuleLabel;
    }
  }

  if (!iconClass && effectiveIconSet !== 'none') {
    const presetIcon = evaluateIconSet(effectiveIconSet, ratio, input.Value, columnLabel, tone);
    if (presetIcon) {
      iconClass = presetIcon.IconClass;
      iconTone = presetIcon.Tone;
      if (!ariaLabel && presetIcon.Label) {
        ariaLabel = presetIcon.Label;
      }
    }
  }

  return {
    Tone: tone,
    CellTone: cellTone,
    BarTone: barTone,
    IntensityPct: clampPercentage(intensityPct),
    NormalizedRatio: ratio,
    IconClass: iconClass,
    IconTone: iconTone,
    IconPosition: iconPosition,
    AriaLabel: ariaLabel,
    MatchedRuleLabel: matchedRuleLabel,
  };
}

function clampPercentage(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(PERCENT_MULTIPLIER, Math.round(value)));
}

function computeNormalizedRatio(value: number, bounds?: { Min: number; Max: number } | null): number {
  if (!bounds || !Number.isFinite(bounds.Min) || !Number.isFinite(bounds.Max)) {
    return value > 0 ? 1 : value < 0 ? 0 : MIDPOINT_RATIO;
  }
  const span = bounds.Max - bounds.Min;
  if (span > 0) {
    return Math.max(0, Math.min(1, (value - bounds.Min) / span));
  }
  return value === 0 ? 0 : MIDPOINT_RATIO;
}

function computeNonNegativeZeroAwareIntensity(
  value: number,
  ratio: number,
  bounds?: { Min: number; Max: number } | null,
): number {
  const crossesZero = Boolean(bounds && bounds.Min < 0 && bounds.Max > 0);
  if (!crossesZero && value === 0) {
    return MIN_HEATMAP_NON_NULL_INTENSITY_PCT;
  }
  return Math.max(MIN_HEATMAP_NON_NULL_INTENSITY_PCT, Math.round(ratio * PERCENT_MULTIPLIER));
}

function normalizeMatchToken(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function findBestColumnRule(
  rules: readonly PivotColumnFormatRule[] | undefined,
  columnKey: string | null | undefined,
  columnLabel: string | null | undefined,
  metricField: string | null | undefined,
  metricLabel: string | null | undefined,
): PivotColumnFormatRule | null {
  if (!rules || rules.length === 0) return null;

  const colCandidates = new Set<string>();
  const normColKey = normalizeMatchToken(columnKey);
  const normColLabel = normalizeMatchToken(columnLabel);
  if (normColKey) colCandidates.add(normColKey);
  if (normColLabel) colCandidates.add(normColLabel);

  const metricCandidates = new Set<string>();
  const normMetricField = normalizeMatchToken(metricField);
  const normMetricLabel = normalizeMatchToken(metricLabel);
  if (normMetricField) metricCandidates.add(normMetricField);
  if (normMetricLabel) metricCandidates.add(normMetricLabel);

  let bestRule: PivotColumnFormatRule | null = null;
  let bestScore = 0;

  for (const rule of rules) {
    const ruleCol = normalizeMatchToken(rule.columnKey);
    const ruleMetric = normalizeMatchToken(rule.metricField);
    if (!ruleCol && !ruleMetric) continue;

    const colMatches = !ruleCol || colCandidates.has(ruleCol);
    const metricMatches = !ruleMetric || metricCandidates.has(ruleMetric);
    if (!colMatches || !metricMatches) continue;

    const score = (ruleCol ? 2 : 0) + (ruleMetric ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestRule = rule;
    }
  }

  return bestRule;
}

function matchValueRangeRule(
  rules: readonly PivotValueRangeRule[] | undefined,
  value: number,
  ratio: number,
): PivotValueRangeRule | null {
  if (!rules || rules.length === 0) return null;
  const pctValue = ratio * PERCENT_MULTIPLIER;

  for (const rule of rules) {
    const candidate = rule.basis === 'percent' ? pctValue : value;
    const minOk = rule.min === undefined || rule.min === null || candidate >= rule.min;
    const maxOk = rule.max === undefined || rule.max === null || candidate <= rule.max;
    if (minOk && maxOk) {
      return rule;
    }
  }
  return null;
}

function evaluateColorScale(
  scale: PivotColorScalePreset,
  ratio: number,
  value: number,
  bounds: { Min: number; Max: number } | null | undefined,
  columnLabel: string | null,
  columnIndex: number,
): { Tone: PivotSemanticTone; IntensityPct: number; BandLabel: string | null } {
  switch (scale) {
    case 'traffic-light':
      return evaluateTrafficLightScale(ratio, false);
    case 'traffic-light-reverse':
      return evaluateTrafficLightScale(ratio, true);
    case 'warm-heat': {
      const intensity = Math.round(WARM_HEAT_FLOOR_PCT + ratio * WARM_HEAT_SPAN_PCT);
      if (ratio < LOW_TERTILE_CUTOFF) return { Tone: 'info', IntensityPct: intensity, BandLabel: 'Cool' };
      if (ratio < HIGH_TERTILE_CUTOFF) return { Tone: 'warning', IntensityPct: intensity, BandLabel: 'Warm' };
      return { Tone: 'danger', IntensityPct: intensity, BandLabel: 'Hot' };
    }
    case 'cool-blue': {
      const intensity = computeNonNegativeZeroAwareIntensity(value, ratio, bounds);
      return {
        Tone: ratio < MIDPOINT_RATIO ? 'accent-2' : 'info',
        IntensityPct: intensity,
        BandLabel: null,
      };
    }
    case 'diverging': {
      // Center on 0 when data spans negative and positive values; otherwise split at bounds midpoint.
      if (bounds && bounds.Min < 0 && bounds.Max > 0) {
        if (value < 0) {
          const dist = Math.min(1, Math.abs(value) / Math.abs(bounds.Min));
          return {
            Tone: 'info',
            IntensityPct: Math.round(DIVERGING_EDGE_BASE_PCT + dist * DIVERGING_EDGE_SPAN_PCT),
            BandLabel: 'Below zero',
          };
        }
        if (value > 0) {
          const dist = Math.min(1, value / bounds.Max);
          return {
            Tone: 'success',
            IntensityPct: Math.round(DIVERGING_EDGE_BASE_PCT + dist * DIVERGING_EDGE_SPAN_PCT),
            BandLabel: 'Above zero',
          };
        }
        return { Tone: 'neutral', IntensityPct: DIVERGING_MID_INTENSITY_PCT, BandLabel: 'Zero' };
      }
      if (ratio < DIVERGING_LOW_CUTOFF) {
        const dist = (DIVERGING_LOW_CUTOFF - ratio) / DIVERGING_LOW_CUTOFF;
        return {
          Tone: 'info',
          IntensityPct: Math.round(DIVERGING_EDGE_BASE_PCT + dist * DIVERGING_EDGE_SPAN_PCT),
          BandLabel: 'Below midpoint',
        };
      }
      if (ratio > DIVERGING_HIGH_CUTOFF) {
        const dist = (ratio - DIVERGING_HIGH_CUTOFF) / (1 - DIVERGING_HIGH_CUTOFF);
        return {
          Tone: 'success',
          IntensityPct: Math.round(DIVERGING_EDGE_BASE_PCT + dist * DIVERGING_EDGE_SPAN_PCT),
          BandLabel: 'Above midpoint',
        };
      }
      return { Tone: 'neutral', IntensityPct: DIVERGING_MID_INTENSITY_PCT, BandLabel: 'Midpoint' };
    }
    case 'distinct-columns': {
      const colTone = ResolveSemanticColumnTone(columnLabel, columnIndex);
      return {
        Tone: colTone,
        IntensityPct: computeNonNegativeZeroAwareIntensity(value, ratio, bounds),
        BandLabel: null,
      };
    }
    case 'brand':
    default:
      return {
        Tone: 'brand',
        IntensityPct: computeNonNegativeZeroAwareIntensity(value, ratio, bounds),
        BandLabel: null,
      };
  }
}

function evaluateTrafficLightScale(
  ratio: number,
  reversed: boolean,
): { Tone: PivotSemanticTone; IntensityPct: number; BandLabel: string } {
  const lowTone: PivotSemanticTone = reversed ? 'success' : 'danger';
  const highTone: PivotSemanticTone = reversed ? 'danger' : 'success';

  if (ratio < LOW_TERTILE_CUTOFF) {
    const strength = 1 - ratio / LOW_TERTILE_CUTOFF;
    return {
      Tone: lowTone,
      IntensityPct: Math.round(TRAFFIC_BAND_FLOOR_PCT + strength * TRAFFIC_BAND_SPAN_PCT),
      BandLabel: reversed ? 'Favorable (Low)' : 'Low',
    };
  }
  if (ratio < HIGH_TERTILE_CUTOFF) {
    const bandHalfWidth = (HIGH_TERTILE_CUTOFF - LOW_TERTILE_CUTOFF) / 2;
    const strength = 1 - Math.abs(ratio - MIDPOINT_RATIO) / bandHalfWidth;
    return {
      Tone: 'warning',
      IntensityPct: Math.round(TRAFFIC_BAND_FLOOR_PCT + strength * (TRAFFIC_BAND_SPAN_PCT / 2)),
      BandLabel: 'Medium',
    };
  }
  const strength = (ratio - HIGH_TERTILE_CUTOFF) / (1 - HIGH_TERTILE_CUTOFF);
  return {
    Tone: highTone,
    IntensityPct: Math.round(TRAFFIC_BAND_FLOOR_PCT + strength * TRAFFIC_BAND_SPAN_PCT),
    BandLabel: reversed ? 'Alert (High)' : 'High',
  };
}

function evaluateIconSet(
  iconSet: PivotIconSetPreset,
  ratio: number,
  value: number,
  columnLabel: string | null,
  cellTone: PivotSemanticTone,
): { IconClass: string; Tone: PivotSemanticTone; Label: string } | null {
  switch (iconSet) {
    case 'arrows':
      if (ratio >= HIGH_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-arrow-trend-up', Tone: 'success', Label: 'High' };
      if (ratio >= LOW_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-minus', Tone: 'warning', Label: 'Medium' };
      return { IconClass: 'fa-solid fa-arrow-trend-down', Tone: 'danger', Label: 'Low' };

    case 'dots':
      if (ratio >= HIGH_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-circle', Tone: cellTone === 'brand' ? 'success' : cellTone, Label: 'High' };
      if (ratio >= LOW_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-circle', Tone: cellTone === 'brand' ? 'warning' : cellTone, Label: 'Medium' };
      return { IconClass: 'fa-solid fa-circle', Tone: cellTone === 'brand' ? 'danger' : cellTone, Label: 'Low' };

    case 'stars':
      if (value <= 0) return null;
      if (ratio >= HIGH_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-star', Tone: 'warning', Label: 'Top tier' };
      if (ratio >= LOW_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-star-half-stroke', Tone: 'info', Label: 'Mid tier' };
      return { IconClass: 'fa-regular fa-star', Tone: 'neutral', Label: 'Entry tier' };

    case 'medals': {
      if (value <= 0) return null;
      const colText = (columnLabel ?? '').trim();
      if (/\b(?:gold|1st|champion)\b/i.test(colText)) {
        return { IconClass: 'fa-solid fa-trophy', Tone: 'warning', Label: 'Gold' };
      }
      if (/\b(?:silver|2nd)\b/i.test(colText)) {
        return { IconClass: 'fa-solid fa-medal', Tone: 'info', Label: 'Silver' };
      }
      if (/\b(?:bronze|3rd|copper)\b/i.test(colText)) {
        return { IconClass: 'fa-solid fa-award', Tone: 'accent-3', Label: 'Bronze' };
      }
      if (/^(?:none|n\/a|blank|\(blank\))$/i.test(colText)) {
        return null;
      }
      if (ratio >= HIGH_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-trophy', Tone: 'warning', Label: 'Top rank' };
      if (ratio >= LOW_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-medal', Tone: 'info', Label: 'Mid rank' };
      return { IconClass: 'fa-solid fa-award', Tone: 'accent-3', Label: 'Entry rank' };
    }

    case 'check-warn-x':
      if (ratio >= HIGH_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-circle-check', Tone: 'success', Label: 'Good' };
      if (ratio >= LOW_TERTILE_CUTOFF) return { IconClass: 'fa-solid fa-triangle-exclamation', Tone: 'warning', Label: 'Caution' };
      return { IconClass: 'fa-solid fa-circle-xmark', Tone: 'danger', Label: 'Alert' };

    case 'none':
    default:
      return null;
  }
}
