/**
 * Core framework-agnostic TypeScript types for MJ UI Primitives `surface` and `row` (P1).
 */

/**
 * Open string axis preserving autocomplete for built-in literals while allowing custom brand values.
 */
export type OpenAxisValue<TBuiltIn extends string> = TBuiltIn | (string & Record<never, never>);

/** Built-in surface elevation/nesting levels. */
export const BUILTIN_SURFACE_LEVELS = ['sunken', 'base', 'elevated', 'overlay', 'bare'] as const;

/** Surface level axis (`sunken`, `base`, `elevated`, `overlay`, or custom brand slug). */
export type SurfaceLevel = OpenAxisValue<(typeof BUILTIN_SURFACE_LEVELS)[number]>;

/** Built-in elevation shadow steps. */
export const BUILTIN_ELEVATION_STEPS = ['none', 'sm', 'md', 'lg'] as const;

/** Surface elevation axis (`none`, `sm`, `md`, `lg`, or custom shadow step slug). */
export type SurfaceElevation = OpenAxisValue<(typeof BUILTIN_ELEVATION_STEPS)[number]>;

/** Built-in row density / control height steps (`xs`, `sm`, `md`, `lg`). */
export const BUILTIN_DENSITY_STEPS = ['xs', 'sm', 'md', 'lg'] as const;

/** Density axis (`xs`, `sm`, `md`, `lg`, or custom control-height step slug). */
export type PrimitiveDensity = OpenAxisValue<(typeof BUILTIN_DENSITY_STEPS)[number]>;

/** Built-in surface padding steps. */
export const BUILTIN_PADDING_STEPS = ['none', 'xs', 'sm', 'md', 'lg'] as const;

/** Surface padding axis (`none`, `xs`, `sm`, `md`, `lg`, or custom space step slug). */
export type SurfacePadding = OpenAxisValue<(typeof BUILTIN_PADDING_STEPS)[number]>;

/** Built-in radius roles and steps. */
export const BUILTIN_RADIUS_ROLES = ['none', 'control', 'surface', 'overlay', 'pill', 'sm', 'md', 'lg', 'full'] as const;

/** Surface radius axis (`surface`, `control`, `overlay`, `pill`, `none`, or custom radius slug). */
export type SurfaceRadius = OpenAxisValue<(typeof BUILTIN_RADIUS_ROLES)[number]>;

/** Built-in semantic tones. */
export const BUILTIN_TONES = ['neutral', 'success', 'warning', 'error', 'info'] as const;

/** Open semantic tone axis (`neutral`, `success`, `warning`, `error`, `info`, or custom `--mj-tone-<name>-*`). */
export type PrimitiveTone = OpenAxisValue<(typeof BUILTIN_TONES)[number]>;

/** Open visual-role axis for surfaces (`surface` or custom `--mj-visual-role-<name>-*`). */
export type SurfaceVisualRole = OpenAxisValue<'surface'>;

/** Open visual-role axis for rows (`row` or custom `--mj-visual-role-<name>-*`). */
export type RowVisualRole = OpenAxisValue<'row'>;

/** Supported ARIA roles for interactive `row` primitives. */
export const VALID_ROW_ITEM_ROLES = ['button', 'option', 'menuitem', 'menuitemradio'] as const;

/** Closed ARIA item role union for interactive rows. */
export type RowItemRole = (typeof VALID_ROW_ITEM_ROLES)[number];

/** Cancelable before-transition event payload for MJ UI Primitives. */
export interface PrimitiveBeforeEvent<TReason extends string = string> {
  Cancel: boolean;
  /** Optional user-facing or diagnostic reason explaining why the action was canceled (D7). */
  CancelReason?: string;
  /** Trigger source / cause of the transition (e.g. 'user'). */
  Reason?: TReason;
}

/** Post-transition event payload for MJ UI Primitives. */
export interface PrimitiveAfterEvent<TReason extends string = string> {
  Reason?: TReason;
}

/** Named layout part identifiers for `mj-surface`. */
export type SurfacePartName = 'header' | 'body' | 'footer';

/** Named layout part identifiers for `mj-row`. */
export type RowPartName = 'leading' | 'content' | 'trailing';

/** Input configuration accepted by {@link ComputeSurfaceProps}. */
export interface SurfaceInputProps {
  Level?: SurfaceLevel | null;
  Elevation?: SurfaceElevation | null;
  Interactive?: boolean | null;
  Selected?: boolean | null;
  Hovered?: boolean | null;
  Frameless?: boolean | null;
  Padding?: SurfacePadding | null;
  Radius?: SurfaceRadius | null;
  Tone?: PrimitiveTone | null;
  VisualRole?: SurfaceVisualRole | null;
}

/** Deterministic computed output produced by {@link ComputeSurfaceProps}. */
export interface ComputedSurfaceProps {
  SafeLevel: string;
  SafeElevation: string;
  SafePadding: string;
  SafeRadius: string;
  SafeTone: string;
  SafeVisualRole: string;
  IsSunken: boolean;
  IsFrameless: boolean;
  IsInteractive: boolean;
  IsSelected: boolean;
  IsHovered: boolean;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
}

/** Input configuration accepted by {@link ComputeRowProps}. */
export interface RowInputProps {
  Density?: PrimitiveDensity | null;
  Interactive?: boolean | null;
  Selected?: boolean | null;
  Hovered?: boolean | null;
  Pressed?: boolean | null;
  Disabled?: boolean | null;
  Tone?: PrimitiveTone | null;
  VisualRole?: RowVisualRole | null;
  ItemRole?: RowItemRole | string | null;
  RovingTabStop?: boolean | null;
}

/** Deterministic computed output produced by {@link ComputeRowProps}. */
export interface ComputedRowProps {
  SafeDensity: string;
  SafeTone: string;
  SafeVisualRole: string;
  SafeItemRole: RowItemRole;
  IsInteractive: boolean;
  IsSelected: boolean;
  IsHighlighted: boolean;
  IsHovered: boolean;
  IsDisabled: boolean;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
  AriaRole: RowItemRole | null;
  TabIndex: 0 | -1 | null;
  AriaSelected: 'true' | 'false' | null;
  AriaChecked: 'true' | 'false' | null;
  AriaPressed: 'true' | 'false' | null;
  AriaDisabled: 'true' | null;
}

/** Built-in badge visual variants. */
export const BUILTIN_BADGE_VARIANTS = ['subtle', 'solid', 'outline'] as const;

/** Badge visual variant axis (`subtle`, `solid`, `outline`, or custom slug). */
export type BadgeVariant = OpenAxisValue<(typeof BUILTIN_BADGE_VARIANTS)[number]>;

/** Built-in badge sizes. */
export const BUILTIN_BADGE_SIZES = ['xs', 'sm', 'md'] as const;

/** Badge size axis (`xs`, `sm`, `md`, or custom slug). */
export type BadgeSize = OpenAxisValue<(typeof BUILTIN_BADGE_SIZES)[number]>;

/** Open visual-role axis for badges (`badge` or custom `--mj-visual-role-<name>-*`). */
export type BadgeVisualRole = OpenAxisValue<'badge'>;

/** Named layout part identifiers for `mj-badge`. */
export type BadgePartName = 'indicator' | 'icon' | 'label';

/** Input configuration accepted by {@link ComputeBadgeProps}. */
export interface BadgeInputProps {
  Tone?: PrimitiveTone | null;
  Variant?: BadgeVariant | null;
  Size?: BadgeSize | null;
  Dot?: boolean | null;
  Icon?: string | null;
  Pill?: boolean | null;
  Interactive?: boolean | null;
  VisualRole?: BadgeVisualRole | null;
  AriaLabel?: string | null;
}

/** Deterministic computed output produced by {@link ComputeBadgeProps}. */
export interface ComputedBadgeProps {
  SafeTone: string;
  SafeVariant: string;
  SafeSize: string;
  SafeIcon: string | null;
  SafeVisualRole: string;
  HasDot: boolean;
  HasIcon: boolean;
  IsPill: boolean;
  IsInteractive: boolean;
  AppRegion: 'no-drag' | null;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
  AriaRole: 'button' | null;
  TabIndex: 0 | null;
  AriaLabel: string | null;
}

/** Supported directional trends for `mj-metric`. */
export const VALID_METRIC_TRENDS = ['up', 'down', 'flat'] as const;

/** Closed directional trend union for metrics. */
export type MetricTrend = (typeof VALID_METRIC_TRENDS)[number];

/** Built-in metric typography scale steps. */
export const BUILTIN_METRIC_SIZES = ['xs', 'sm', 'md', 'lg'] as const;

/** Metric size axis (`xs`, `sm`, `md`, `lg`, or custom slug). */
export type MetricSize = OpenAxisValue<(typeof BUILTIN_METRIC_SIZES)[number]>;

/** Open visual-role axis for metrics (`metric` or custom `--mj-visual-role-<name>-*`). */
export type MetricVisualRole = OpenAxisValue<'metric'>;

/** Named layout part identifiers for `mj-metric`. */
export type MetricPartName = 'label' | 'value' | 'unit' | 'delta';

/** Input configuration accepted by {@link ComputeMetricProps}. */
export interface MetricInputProps {
  Label?: string | null;
  Value?: string | number | null;
  FormattedDelta?: string | null;
  Trend?: MetricTrend | string | null;
  Unit?: string | null;
  Size?: MetricSize | null;
  Density?: PrimitiveDensity | null;
  Tone?: PrimitiveTone | null;
  VisualRole?: MetricVisualRole | null;
  AriaLabel?: string | null;
}

/** Deterministic computed output produced by {@link ComputeMetricProps}. */
export interface ComputedMetricProps {
  SafeLabel: string;
  FormattedValue: string;
  FormattedDelta: string | null;
  HasDelta: boolean;
  SafeTrend: MetricTrend;
  TrendIconName: 'arrow-up' | 'arrow-down' | 'minus';
  TrendTone: 'success' | 'error' | 'neutral';
  SafeUnit: string | null;
  HasUnit: boolean;
  SafeSize: string;
  SafeDensity: string;
  IsCompact: boolean;
  SafeTone: string;
  SafeVisualRole: string;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
  AriaLabel: string | null;
}

/** Built-in card layout gap steps. */
export const BUILTIN_CARD_GAPS = ['none', 'xs', 'sm', 'md', 'lg'] as const;

/** Card gap axis (`none`, `xs`, `sm`, `md`, `lg`, or custom space slug). */
export type CardGap = OpenAxisValue<(typeof BUILTIN_CARD_GAPS)[number]>;

/** Open visual-role axis for cards (`card` or custom `--mj-visual-role-<name>-*`). */
export type CardVisualRole = OpenAxisValue<'card'>;

/** Named layout part identifiers for `mj-card`. */
export type CardPartName = 'header' | 'body' | 'footer';

/** Input configuration accepted by {@link ComputeCardProps}. */
export interface CardInputProps {
  Level?: SurfaceLevel | null;
  Elevation?: SurfaceElevation | null;
  Interactive?: boolean | null;
  Selected?: boolean | null;
  Hovered?: boolean | null;
  /** Toggle state for `aria-pressed`. Leave unset when activation navigates or opens something. */
  Pressed?: boolean | null;
  Disabled?: boolean | null;
  Frameless?: boolean | null;
  Padding?: SurfacePadding | null;
  Gap?: CardGap | null;
  Radius?: SurfaceRadius | null;
  Tone?: PrimitiveTone | null;
  VisualRole?: CardVisualRole | null;
  AriaLabel?: string | null;
}

/** Deterministic computed output produced by {@link ComputeCardProps}. */
export interface ComputedCardProps {
  SafeLevel: string;
  SafeElevation: string;
  SafePadding: string;
  SafeGap: string;
  SafeRadius: string;
  SafeTone: string;
  SafeVisualRole: string;
  IsSunken: boolean;
  IsFrameless: boolean;
  IsInteractive: boolean;
  IsSelected: boolean;
  IsHovered: boolean;
  IsDisabled: boolean;
  AppRegion: 'no-drag' | null;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
  AriaRole: 'button' | 'region' | null;
  TabIndex: 0 | null;
  AriaPressed: 'true' | 'false' | null;
  AriaDisabled: 'true' | null;
  AriaLabel: string | null;
}

/** Built-in stat-tile sizes. */
export const BUILTIN_STAT_TILE_SIZES = ['xs', 'sm', 'md', 'lg'] as const;

/** Stat-tile size axis (`xs`, `sm`, `md`, `lg`, or custom slug). */
export type StatTileSize = OpenAxisValue<(typeof BUILTIN_STAT_TILE_SIZES)[number]>;

/** Open visual-role axis for stat-tiles (`stat-tile` or custom `--mj-visual-role-<name>-*`). */
export type StatTileVisualRole = OpenAxisValue<'stat-tile'>;

/** Named layout part identifiers for `mj-stat-tile`. */
export type StatTilePartName = 'header' | 'icon' | 'badge' | 'metric' | 'sparkline' | 'footer';

/** Pure sparkline slot geometry metadata computed for `mj-stat-tile`. */
export interface StatTileSparklineMetadata {
  Enabled: boolean;
  Values: readonly number[];
  NormalizedPoints: readonly { X: number; Y: number }[];
  SvgPolylinePoints: string;
}

/** Input configuration accepted by {@link ComputeStatTileProps}. */
export interface StatTileInputProps {
  Level?: SurfaceLevel | null;
  Elevation?: SurfaceElevation | null;
  Interactive?: boolean | null;
  Selected?: boolean | null;
  Hovered?: boolean | null;
  /** Toggle state for `aria-pressed`. Leave unset when activation navigates or opens something. */
  Pressed?: boolean | null;
  Disabled?: boolean | null;
  Size?: StatTileSize | null;
  Tone?: PrimitiveTone | null;
  VisualRole?: StatTileVisualRole | null;
  AriaLabel?: string | null;
  Label?: string | null;
  Value?: string | number | null;
  FormattedDelta?: string | null;
  Trend?: MetricTrend | string | null;
  Unit?: string | null;
  BadgeText?: string | null;
  BadgeTone?: PrimitiveTone | null;
  BadgeVariant?: BadgeVariant | null;
  IconName?: string | null;
  IconTone?: PrimitiveTone | null;
  HasSparkline?: boolean | null;
  SparklineValues?: readonly number[] | null;
}

/** Deterministic computed output produced by {@link ComputeStatTileProps}. */
export interface ComputedStatTileProps {
  Card: ComputedCardProps;
  Metric: ComputedMetricProps;
  Badge: ComputedBadgeProps | null;
  BadgeText: string | null;
  Icon: ComputedIconProps | null;
  Sparkline: StatTileSparklineMetadata;
  SafeSize: string;
  IsCompact: boolean;
  IsInteractive: boolean;
  IsSelected: boolean;
  IsHovered: boolean;
  IsDisabled: boolean;
  AppRegion: 'no-drag' | null;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
  AriaRole: 'button' | 'region' | null;
  TabIndex: 0 | null;
  AriaPressed: 'true' | 'false' | null;
  AriaDisabled: 'true' | null;
  AriaLabel: string | null;
}

/** Built-in icon size steps (`xs` = 12px, `sm` = 16px, `md` = 20px, `lg` = 24px, `xl` = 32px). */
export const BUILTIN_ICON_SIZES = ['xs', 'sm', 'md', 'lg', 'xl'] as const;

/** Icon size axis (`xs`, `sm`, `md`, `lg`, `xl`, or custom slug). */
export type IconSize = OpenAxisValue<(typeof BUILTIN_ICON_SIZES)[number]>;

/** Open visual-role axis for icons (`icon` or custom `--mj-visual-role-<name>-*`). */
export type IconVisualRole = OpenAxisValue<'icon'>;

/** Input configuration accepted by {@link ComputeIconProps}. */
export interface IconInputProps {
  Name?: string | null;
  Size?: IconSize | null;
  Tone?: PrimitiveTone | null;
  Decorative?: boolean | null;
  AriaLabel?: string | null;
  VisualRole?: IconVisualRole | null;
}

/** Deterministic computed output produced by {@link ComputeIconProps}. */
export interface ComputedIconProps {
  SafeName: string;
  SafeSize: string;
  SizePx: number;
  SafeTone: string;
  SafeVisualRole: string;
  IsDecorative: boolean;
  AriaHidden: 'true' | null;
  AriaRole: 'img' | null;
  AriaLabel: string | null;
  Classes: readonly string[];
  ClassName: string;
  CssVars: Readonly<Record<string, string>>;
}
