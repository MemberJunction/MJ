// Generated deterministically from @memberjunction/ui-primitives-core descriptors.
// Zero timestamps. Regenerate via `pnpm run catalog:generate`.

/** Compact status, count, or category indicator with tone, variant, dot, icon, pill, and interactive states. */
export interface MJBadgeContract {
  /** Optional accessible label for screen readers. (default: null) */
  AriaLabel?: 'Status' | (string & Record<never, never>);
  /** Displays a leading status indicator dot. (default: false) */
  Dot?: boolean;
  /** Optional leading semantic icon slug. (default: null) */
  Icon?: 'check' | 'info' | 'alert-triangle' | (string & Record<never, never>);
  /** Enables button role, focus ring, and -webkit-app-region: no-drag for clickable badges. (default: false) */
  Interactive?: boolean;
  /** Applies full pill border radius. (default: false) */
  Pill?: boolean;
  /** Badge size step (xs, sm, md). (default: "sm") */
  Size?: 'xs' | 'sm' | 'md' | (string & Record<never, never>);
  /** Open semantic tone axis (--mj-tone-<name>-{text,border,bg}). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Visual variant treatment (subtle, solid, outline, or custom slug). (default: "subtle") */
  Variant?: 'subtle' | 'solid' | 'outline' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-*). (default: "badge") */
  VisualRole?: 'badge' | (string & Record<never, never>);
}
export type MJBadgeParts = 'icon' | 'indicator' | 'label';
export type MJBadgeTokens = '--mj-badge-bg' | '--mj-badge-border' | '--mj-badge-font-size' | '--mj-badge-gap' | '--mj-badge-md-font-size' | '--mj-badge-md-min-height' | '--mj-badge-min-height' | '--mj-badge-padding-inline' | '--mj-badge-radius' | '--mj-badge-text' | '--mj-badge-xs-font-size' | '--mj-badge-xs-min-height';

/** Elevated or interactive container primitive with header/body/footer parts, gap/padding tokens, and desktop no-drag. */
export interface MJCardContract {
  /** Accessible label for interactive button cards or landmark region cards. (default: null) */
  AriaLabel?: 'Card' | (string & Record<never, never>);
  /** Disables click/keyboard activation and exposes aria-disabled="true" when interactive. (default: false) */
  Disabled?: boolean;
  /** Shadow elevation step mapped to --mj-shadow-<step>. (default: "sm") */
  Elevation?: 'none' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Removes outer box border, background fill, shadow, and default padding so cards blend seamlessly inside host containers. (default: false) */
  Frameless?: boolean;
  /** Gap between card header/body/footer regions. (default: "md") */
  Gap?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Applies .is-hover state class programmatically. (default: false) */
  Hovered?: boolean;
  /** Enables clickable button role, focus ring, and -webkit-app-region: no-drag (ignored when sunken). (default: false) */
  Interactive?: boolean;
  /** Surface nesting level (sunken suppresses interactive and selected states). (default: "elevated") */
  Level?: 'sunken' | 'base' | 'elevated' | 'overlay' | 'bare' | (string & Record<never, never>);
  /** Card inner padding mapped to --mj-space-* tokens. (default: "md") */
  Padding?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Toggle button state mapped to aria-pressed; true also applies selected styling. Leave null when activating the card navigates or opens something. (default: null) */
  Pressed?: boolean | null;
  /** Card corner radius mapped to --mj-radius-* tokens. (default: "surface") */
  Radius?: 'none' | 'control' | 'surface' | 'overlay' | 'pill' | 'sm' | 'md' | 'lg' | 'full' | (string & Record<never, never>);
  /** Applies .is-selected state styling only (ignored when sunken). Bind Pressed for a toggle, since Selected never sets aria-pressed. (default: false) */
  Selected?: boolean;
  /** Open semantic tone axis (--mj-tone-<name>-*). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-*). (default: "card") */
  VisualRole?: 'card' | (string & Record<never, never>);
}
export type MJCardParts = 'body' | 'footer' | 'header';
export type MJCardTokens = '--mj-card-bg' | '--mj-card-bg-hover' | '--mj-card-bg-selected' | '--mj-card-border' | '--mj-card-border-selected' | '--mj-card-border-style' | '--mj-card-border-width' | '--mj-card-gap' | '--mj-card-padding' | '--mj-card-radius' | '--mj-card-shadow' | '--mj-card-shadow-focus' | '--mj-card-text';

/** Cross-surface semantic icon primitive supporting xs..xl scale steps, tones, and decorative vs labelled WCAG semantics. */
export interface MJIconContract {
  /** Accessible label promoting the icon to role="img" unless Decorative is true. (default: null) */
  AriaLabel?: 'Status icon' | (string & Record<never, never>);
  /** Forces decorative aria-hidden="true" when true or labelled role="img" when false. (default: null) */
  Decorative?: boolean | null;
  /** Sanitized semantic icon slug. (default: "circle") */
  Name?: 'circle' | 'check' | 'info' | 'alert-triangle' | 'arrow-up' | 'arrow-down' | 'minus' | 'chart-line' | 'activity' | 'user' | (string & Record<never, never>);
  /** Icon size scale mapped to --mj-icon-size-<size> (12/16/20/24/32px). (default: "md") */
  Size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | (string & Record<never, never>);
  /** Open semantic tone axis (--mj-tone-<name>-text). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-text). (default: "icon") */
  VisualRole?: 'icon' | (string & Record<never, never>);
}
export type MJIconParts = never;
export type MJIconTokens = '--mj-icon-color' | '--mj-icon-size';

/** KPI metric readout displaying label, formatted value, optional unit, delta, trend tone, and compact xs density. */
export interface MJMetricContract {
  /** Optional explicit ARIA summary override. (default: null) */
  AriaLabel?: 'KPI Metric' | (string & Record<never, never>);
  /** Compactness step mapped to --mj-control-height-* (xs triggers compact 28px mode). (default: "md") */
  Density?: 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Pre-formatted period-over-period delta string. (default: null) */
  FormattedDelta?: '+0%' | (string & Record<never, never>);
  /** Metric descriptive label. (default: "") */
  Label?: 'Metric' | (string & Record<never, never>);
  /** Typography scale step (xs, sm, md, lg). (default: "md") */
  Size?: 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Open semantic tone axis (--mj-tone-<name>-*). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Directional trend classification (up, down, flat). (default: "flat") */
  Trend?: 'up' | 'down' | 'flat';
  /** Optional unit suffix rendered beside the value. (default: null) */
  Unit?: 'ms' | '%' | 'USD' | (string & Record<never, never>);
  /** Primary formatted metric value. (default: "—") */
  Value?: '0' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-*). (default: "metric") */
  VisualRole?: 'metric' | (string & Record<never, never>);
}
export type MJMetricParts = 'delta' | 'label' | 'unit' | 'value';
export type MJMetricTokens = '--mj-metric-bg' | '--mj-metric-border' | '--mj-metric-delta-text' | '--mj-metric-font-size' | '--mj-metric-gap' | '--mj-metric-label-text' | '--mj-metric-lg-font-size' | '--mj-metric-min-height' | '--mj-metric-sm-font-size' | '--mj-metric-text' | '--mj-metric-xs-font-size' | '--mj-metric-xs-gap' | '--mj-metric-xs-min-height';

/** Horizontal flex item primitive for list rows, nav rows, menu items, and picker options. */
export interface MJRowContract {
  /** Density height step mapped to --mj-control-height-<step> (44px on coarse pointer for xs/sm/md). (default: "md") */
  Density?: 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Disables interaction and exposes aria-disabled="true" when interactive. (default: false) */
  Disabled?: boolean;
  /** Applies .is-hover programmatically when row is not disabled. (default: false) */
  Hovered?: boolean;
  /** Enables interactive ARIA role, tabindex, focus ring, and pointer/keyboard activation. (default: false) */
  Interactive?: boolean;
  /** Closed ARIA item role union for interactive rows. (default: "button") */
  ItemRole?: 'button' | 'option' | 'menuitem' | 'menuitemradio';
  /** Toggle button pressed state mapped to aria-pressed when ItemRole is button. (default: null) */
  Pressed?: boolean | null;
  /** Marks row as selected (.is-selected and aria-selected/aria-checked per ItemRole). (default: false) */
  Selected?: boolean;
  /** Open semantic tone axis (--mj-tone-<name>-{text,border,bg}). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-*). (default: "row") */
  VisualRole?: 'row' | (string & Record<never, never>);
}
export type MJRowParts = 'content' | 'leading' | 'trailing';
export type MJRowTokens = '--mj-row-bg' | '--mj-row-bg-hover' | '--mj-row-bg-selected' | '--mj-row-bg-selected-hover' | '--mj-row-border' | '--mj-row-border-selected' | '--mj-row-gap' | '--mj-row-min-height' | '--mj-row-padding-block' | '--mj-row-padding-inline' | '--mj-row-radius' | '--mj-row-radius-max' | '--mj-row-text';

/** Composite KPI tile combining card, metric, optional badge, icon, and sparkline slot metadata with compact desktop-widget support. */
export interface MJStatTileContract {
  /** Optional explicit ARIA label override. (default: null) */
  AriaLabel?: 'Stat Tile' | (string & Record<never, never>);
  /** Optional badge text rendered in the tile header. (default: null) */
  BadgeText?: 'Live' | (string & Record<never, never>);
  /** Disables interactive activation. (default: false) */
  Disabled?: boolean;
  /** Underlying card elevation step. (default: "sm") */
  Elevation?: 'none' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Composed metric delta label. (default: null) */
  FormattedDelta?: '+0%' | (string & Record<never, never>);
  /** Enables sparkline slot metadata and styling. (default: false) */
  HasSparkline?: boolean;
  /** Applies hover state programmatically. (default: false) */
  Hovered?: boolean;
  /** Optional decorative icon slug rendered in the tile header. (default: null) */
  IconName?: 'chart-line' | 'activity' | 'check' | (string & Record<never, never>);
  /** Enables interactive drill-down click/keyboard behavior and -webkit-app-region: no-drag. (default: false) */
  Interactive?: boolean;
  /** Composed metric label. (default: "") */
  Label?: 'Metric' | (string & Record<never, never>);
  /** Underlying card surface level. (default: "elevated") */
  Level?: 'sunken' | 'base' | 'elevated' | 'overlay' | 'bare' | (string & Record<never, never>);
  /** Toggle button state mapped to aria-pressed; true also applies selected styling. Leave null when activating the tile navigates or opens something. (default: null) */
  Pressed?: boolean | null;
  /** Applies selected card styling only. Bind Pressed for a toggle, since Selected never sets aria-pressed. (default: false) */
  Selected?: boolean;
  /** Tile scale (xs enables compact desktop-widget 28px control height floor). (default: "md") */
  Size?: 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Open semantic tone axis (--mj-tone-<name>-*). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Composed metric trend direction. (default: "flat") */
  Trend?: 'up' | 'down' | 'flat';
  /** Composed metric unit. (default: null) */
  Unit?: 'ms' | '%' | (string & Record<never, never>);
  /** Composed metric value. (default: "—") */
  Value?: '0' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-*). (default: "stat-tile") */
  VisualRole?: 'stat-tile' | (string & Record<never, never>);
}
export type MJStatTileParts = 'badge' | 'footer' | 'header' | 'icon' | 'metric' | 'sparkline';
export type MJStatTileTokens = '--mj-stat-tile-bg' | '--mj-stat-tile-border' | '--mj-stat-tile-gap' | '--mj-stat-tile-lg-gap' | '--mj-stat-tile-lg-min-height' | '--mj-stat-tile-lg-padding' | '--mj-stat-tile-min-height' | '--mj-stat-tile-padding' | '--mj-stat-tile-radius' | '--mj-stat-tile-shadow' | '--mj-stat-tile-sm-gap' | '--mj-stat-tile-sm-min-height' | '--mj-stat-tile-sm-padding' | '--mj-stat-tile-text' | '--mj-stat-tile-xs-gap' | '--mj-stat-tile-xs-min-height' | '--mj-stat-tile-xs-padding';

/** Passive or interactive structural surface establishing a level and re-pointing child text/border tokens. */
export interface MJSurfaceContract {
  /** Shadow elevation step mapped to --mj-shadow-<step>. (default: "none") */
  Elevation?: 'none' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Removes outer box border, background fill, shadow, and default padding so nested widgets blend seamlessly. (default: false) */
  Frameless?: boolean;
  /** Applies .is-hover state class programmatically (ignored when Level is sunken). (default: false) */
  Hovered?: boolean;
  /** Enables interactive pointer cursor and hover styling (ignored when Level is sunken). (default: false) */
  Interactive?: boolean;
  /** Surface nesting level. Sunken is a passive well and suppresses interactive and selected states. (default: "base") */
  Level?: 'sunken' | 'base' | 'elevated' | 'overlay' | 'bare' | (string & Record<never, never>);
  /** Surface inner padding mapped to --mj-space-* tokens. (default: "md") */
  Padding?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Surface corner radius mapped to --mj-radius-* tokens. (default: "surface") */
  Radius?: 'none' | 'control' | 'surface' | 'overlay' | 'pill' | 'sm' | 'md' | 'lg' | 'full' | (string & Record<never, never>);
  /** Applies .is-selected state styling (ignored when Level is sunken). (default: false) */
  Selected?: boolean;
  /** Open semantic tone axis (--mj-tone-<name>-{text,border,bg}). (default: "neutral") */
  Tone?: 'neutral' | 'success' | 'warning' | 'error' | 'info' | (string & Record<never, never>);
  /** Open visual treatment axis (--mj-visual-role-<name>-{bg,border,radius,padding}). (default: "surface") */
  VisualRole?: 'surface' | (string & Record<never, never>);
}
export type MJSurfaceParts = 'body' | 'footer' | 'header';
export type MJSurfaceTokens = '--mj-surface-bg' | '--mj-surface-bg-hover' | '--mj-surface-bg-selected' | '--mj-surface-bg-selected-hover' | '--mj-surface-border' | '--mj-surface-border-selected' | '--mj-surface-border-style' | '--mj-surface-border-width' | '--mj-surface-gap' | '--mj-surface-padding' | '--mj-surface-radius' | '--mj-surface-shadow' | '--mj-surface-shadow-focus';

export const MJ_PRIMITIVE_GRAMMAR_COMPONENTS = ["badge","card","icon","metric","row","stat-tile","surface"] as const;
export const MJ_PRIMITIVE_GRAMMAR_VARIANTS = ["bare","base","compact","disabled","dot","down","elevated","flat","frameless","interactive","lg","md","outline","overlay","pill","sm","solid","subtle","sunken","up","xl","xs"] as const;
export const MJ_PRIMITIVE_GRAMMAR_PARTS = ["badge","body","content","delta","footer","header","icon","indicator","label","leading","metric","sparkline","trailing","unit","value"] as const;
export const MJ_PRIMITIVE_GRAMMAR_PROPERTIES = ["bg","border","border-style","border-width","color","font-size","gap","min-height","padding","padding-block","padding-inline","radius","radius-max","shadow","size","text"] as const;
export const MJ_PRIMITIVE_GRAMMAR_STATES = ["active","checked","disabled","error","focus","hover","selected"] as const;
