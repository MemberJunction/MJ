// Generated deterministically from @memberjunction/ui-primitives-core descriptors.
// Zero timestamps. Regenerate via `pnpm run catalog:generate`.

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

/** Passive or interactive structural surface establishing a level and re-pointing child text/border tokens. */
export interface MJSurfaceContract {
  /** Shadow elevation step mapped to --mj-shadow-<step>. (default: "none") */
  Elevation?: 'none' | 'sm' | 'md' | 'lg' | (string & Record<never, never>);
  /** Applies .is-hover state class programmatically (ignored when Level is sunken). (default: false) */
  Hovered?: boolean;
  /** Enables interactive pointer cursor and hover styling (ignored when Level is sunken). (default: false) */
  Interactive?: boolean;
  /** Surface nesting level. Sunken is a passive well and suppresses interactive and selected states. (default: "base") */
  Level?: 'sunken' | 'base' | 'elevated' | 'overlay' | (string & Record<never, never>);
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

export const MJ_PRIMITIVE_GRAMMAR_COMPONENTS = ["row","surface"] as const;
export const MJ_PRIMITIVE_GRAMMAR_VARIANTS = ["base","disabled","elevated","interactive","lg","md","overlay","sm","sunken","xs"] as const;
export const MJ_PRIMITIVE_GRAMMAR_PARTS = ["body","content","footer","header","leading","trailing"] as const;
export const MJ_PRIMITIVE_GRAMMAR_PROPERTIES = ["bg","border","border-style","border-width","gap","min-height","padding","padding-block","padding-inline","radius","radius-max","shadow","text"] as const;
export const MJ_PRIMITIVE_GRAMMAR_STATES = ["active","checked","disabled","error","focus","hover","selected"] as const;
