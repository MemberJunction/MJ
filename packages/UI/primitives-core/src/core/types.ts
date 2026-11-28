/**
 * Core framework-agnostic TypeScript types for Project Lego `surface` and `row` primitives (P1).
 */

/**
 * Open string axis preserving autocomplete for built-in literals while allowing custom brand values.
 */
export type OpenAxisValue<TBuiltIn extends string> = TBuiltIn | (string & Record<never, never>);

/** Built-in surface elevation/nesting levels. */
export const BUILTIN_SURFACE_LEVELS = ['sunken', 'base', 'elevated', 'overlay'] as const;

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

/** Cancelable before-transition event payload for Lego primitives. */
export interface PrimitiveBeforeEvent<TReason extends string = string> {
  Cancel: boolean;
  Reason?: TReason;
}

/** Post-transition event payload for Lego primitives. */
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
