/**
 * Single authoritative core descriptors driving the deterministic catalog generator,
 * NAMING.md grammar arrays, and Gates G1-G7 (P1, G1, G2, G4, G5, G7).
 */

import {
  BUILTIN_DENSITY_STEPS,
  BUILTIN_ELEVATION_STEPS,
  BUILTIN_PADDING_STEPS,
  BUILTIN_RADIUS_ROLES,
  BUILTIN_SURFACE_LEVELS,
  BUILTIN_TONES,
  VALID_ROW_ITEM_ROLES,
} from './types.js';
import { SURFACE_DEFAULTS } from './compute-surface.js';
import { ROW_DEFAULTS } from './compute-row.js';

/** Descriptor for a single primitive prop axis. */
export interface PrimitivePropDescriptor {
  Name: string;
  Kind: 'axis' | 'boolean' | 'nullable-boolean' | 'enum';
  DefaultValue: string | boolean | null;
  BuiltInValues: readonly string[];
  OpenAxis: boolean;
  Description: string;
}

/** Descriptor for a named layout part. */
export interface PrimitivePartDescriptor {
  Name: string;
  CssClass: string;
  AttributeSelector: string;
  AngularDirectiveSelector: string;
  Description: string;
}

/** Descriptor for a primitive component in the catalog. */
export interface PrimitiveComponentDescriptor {
  Name: string;
  TagName: string;
  BaseCssClass: string;
  Description: string;
  Props: readonly PrimitivePropDescriptor[];
  Parts: readonly PrimitivePartDescriptor[];
  CssClasses: readonly string[];
  PublicTokens: readonly string[];
  AriaRoles: readonly string[];
}

/** Descriptor for a public `--mj-*` CSS custom property. */
export interface PublicTokenDescriptor {
  Name: string;
  Tier: 'scale' | 'role' | 'component';
  Component: string | null;
  FallsBackTo: string | null;
  Description: string;
}

/** The 5 closed NAMING.md grammar arrays used to compile deterministic token & CSS lint rules. */
export interface NamingGrammarArrays {
  components: readonly string[];
  variants: readonly string[];
  parts: readonly string[];
  properties: readonly string[];
  states: readonly string[];
}

/** Authoritative 5 NAMING.md grammar arrays (sorted deterministically). */
export const CORE_GRAMMAR_ARRAYS: NamingGrammarArrays = {
  components: ['row', 'surface'],
  variants: ['base', 'disabled', 'elevated', 'interactive', 'lg', 'md', 'overlay', 'sm', 'sunken', 'xs'],
  parts: ['body', 'content', 'footer', 'header', 'leading', 'trailing'],
  properties: [
    'bg',
    'border',
    'border-style',
    'border-width',
    'gap',
    'min-height',
    'padding',
    'padding-block',
    'padding-inline',
    'radius',
    'radius-max',
    'shadow',
    'text',
  ],
  states: ['active', 'checked', 'disabled', 'error', 'focus', 'hover', 'selected'],
};

/** Authoritative descriptor for `mj-surface`. */
export const CORE_SURFACE_DESCRIPTOR: PrimitiveComponentDescriptor = {
  Name: 'surface',
  TagName: 'mj-surface',
  BaseCssClass: 'mj-surface',
  Description: 'Passive or interactive structural surface establishing a level and re-pointing child text/border tokens.',
  Props: [
    {
      Name: 'Level',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.Level,
      BuiltInValues: [...BUILTIN_SURFACE_LEVELS],
      OpenAxis: true,
      Description: 'Surface nesting level. Sunken is a passive well and suppresses interactive and selected states.',
    },
    {
      Name: 'Elevation',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.Elevation,
      BuiltInValues: [...BUILTIN_ELEVATION_STEPS],
      OpenAxis: true,
      Description: 'Shadow elevation step mapped to --mj-shadow-<step>.',
    },
    {
      Name: 'Interactive',
      Kind: 'boolean',
      DefaultValue: SURFACE_DEFAULTS.Interactive,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Enables interactive pointer cursor and hover styling (ignored when Level is sunken).',
    },
    {
      Name: 'Selected',
      Kind: 'boolean',
      DefaultValue: SURFACE_DEFAULTS.Selected,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Applies .is-selected state styling (ignored when Level is sunken).',
    },
    {
      Name: 'Hovered',
      Kind: 'boolean',
      DefaultValue: SURFACE_DEFAULTS.Hovered,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Applies .is-hover state class programmatically (ignored when Level is sunken).',
    },
    {
      Name: 'Padding',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.Padding,
      BuiltInValues: [...BUILTIN_PADDING_STEPS],
      OpenAxis: true,
      Description: 'Surface inner padding mapped to --mj-space-* tokens.',
    },
    {
      Name: 'Radius',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.Radius,
      BuiltInValues: [...BUILTIN_RADIUS_ROLES],
      OpenAxis: true,
      Description: 'Surface corner radius mapped to --mj-radius-* tokens.',
    },
    {
      Name: 'Tone',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.Tone,
      BuiltInValues: [...BUILTIN_TONES],
      OpenAxis: true,
      Description: 'Open semantic tone axis (--mj-tone-<name>-{text,border,bg}).',
    },
    {
      Name: 'VisualRole',
      Kind: 'axis',
      DefaultValue: SURFACE_DEFAULTS.VisualRole,
      BuiltInValues: ['surface'],
      OpenAxis: true,
      Description: 'Open visual treatment axis (--mj-visual-role-<name>-{bg,border,radius,padding}).',
    },
  ],
  Parts: [
    {
      Name: 'header',
      CssClass: 'mj-surface-header',
      AttributeSelector: '[mj-surface-header]',
      AngularDirectiveSelector: '[mjSurfaceHeader]',
      Description: 'Optional top header band of a surface.',
    },
    {
      Name: 'body',
      CssClass: 'mj-surface-body',
      AttributeSelector: '[mj-surface-body]',
      AngularDirectiveSelector: '[mjSurfaceBody]',
      Description: 'Optional flexible main content region of a surface.',
    },
    {
      Name: 'footer',
      CssClass: 'mj-surface-footer',
      AttributeSelector: '[mj-surface-footer]',
      AngularDirectiveSelector: '[mjSurfaceFooter]',
      Description: 'Optional bottom actions/summary band of a surface.',
    },
  ],
  CssClasses: [
    'is-hover',
    'is-selected',
    'mj-surface',
    'mj-surface-base',
    'mj-surface-body',
    'mj-surface-elevated',
    'mj-surface-footer',
    'mj-surface-header',
    'mj-surface-interactive',
    'mj-surface-overlay',
    'mj-surface-sunken',
  ],
  PublicTokens: [
    '--mj-surface-bg',
    '--mj-surface-bg-hover',
    '--mj-surface-bg-selected',
    '--mj-surface-bg-selected-hover',
    '--mj-surface-border',
    '--mj-surface-border-selected',
    '--mj-surface-border-style',
    '--mj-surface-border-width',
    '--mj-surface-gap',
    '--mj-surface-padding',
    '--mj-surface-radius',
    '--mj-surface-shadow',
    '--mj-surface-shadow-focus',
  ],
  AriaRoles: [],
};

/** Authoritative descriptor for `mj-row`. */
export const CORE_ROW_DESCRIPTOR: PrimitiveComponentDescriptor = {
  Name: 'row',
  TagName: 'mj-row',
  BaseCssClass: 'mj-row',
  Description: 'Horizontal flex item primitive for list rows, nav rows, menu items, and picker options.',
  Props: [
    {
      Name: 'Density',
      Kind: 'axis',
      DefaultValue: ROW_DEFAULTS.Density,
      BuiltInValues: [...BUILTIN_DENSITY_STEPS],
      OpenAxis: true,
      Description: 'Density height step mapped to --mj-control-height-<step> (44px on coarse pointer for xs/sm/md).',
    },
    {
      Name: 'Interactive',
      Kind: 'boolean',
      DefaultValue: ROW_DEFAULTS.Interactive,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Enables interactive ARIA role, tabindex, focus ring, and pointer/keyboard activation.',
    },
    {
      Name: 'Selected',
      Kind: 'boolean',
      DefaultValue: ROW_DEFAULTS.Selected,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Marks row as selected (.is-selected and aria-selected/aria-checked per ItemRole).',
    },
    {
      Name: 'Hovered',
      Kind: 'boolean',
      DefaultValue: ROW_DEFAULTS.Hovered,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Applies .is-hover programmatically when row is not disabled.',
    },
    {
      Name: 'Pressed',
      Kind: 'nullable-boolean',
      DefaultValue: ROW_DEFAULTS.Pressed,
      BuiltInValues: ['null', 'false', 'true'],
      OpenAxis: false,
      Description: 'Toggle button pressed state mapped to aria-pressed when ItemRole is button.',
    },
    {
      Name: 'Disabled',
      Kind: 'boolean',
      DefaultValue: ROW_DEFAULTS.Disabled,
      BuiltInValues: ['false', 'true'],
      OpenAxis: false,
      Description: 'Disables interaction and exposes aria-disabled="true" when interactive.',
    },
    {
      Name: 'Tone',
      Kind: 'axis',
      DefaultValue: ROW_DEFAULTS.Tone,
      BuiltInValues: [...BUILTIN_TONES],
      OpenAxis: true,
      Description: 'Open semantic tone axis (--mj-tone-<name>-{text,border,bg}).',
    },
    {
      Name: 'VisualRole',
      Kind: 'axis',
      DefaultValue: ROW_DEFAULTS.VisualRole,
      BuiltInValues: ['row'],
      OpenAxis: true,
      Description: 'Open visual treatment axis (--mj-visual-role-<name>-*).',
    },
    {
      Name: 'ItemRole',
      Kind: 'enum',
      DefaultValue: ROW_DEFAULTS.ItemRole,
      BuiltInValues: [...VALID_ROW_ITEM_ROLES],
      OpenAxis: false,
      Description: 'Closed ARIA item role union for interactive rows.',
    },
  ],
  Parts: [
    {
      Name: 'leading',
      CssClass: 'mj-row-leading',
      AttributeSelector: '[mj-row-leading]',
      AngularDirectiveSelector: '[mjRowLeading]',
      Description: 'Leading icon, avatar, or selection indicator.',
    },
    {
      Name: 'content',
      CssClass: 'mj-row-content',
      AttributeSelector: '[mj-row-content]',
      AngularDirectiveSelector: '[mjRowContent]',
      Description: 'Flexible primary and secondary text column.',
    },
    {
      Name: 'trailing',
      CssClass: 'mj-row-trailing',
      AttributeSelector: '[mj-row-trailing]',
      AngularDirectiveSelector: '[mjRowTrailing]',
      Description: 'Trailing metadata badge, action, or chevron.',
    },
  ],
  CssClasses: [
    'is-hover',
    'is-selected',
    'mj-row',
    'mj-row-content',
    'mj-row-disabled',
    'mj-row-interactive',
    'mj-row-leading',
    'mj-row-trailing',
  ],
  PublicTokens: [
    '--mj-row-bg',
    '--mj-row-bg-hover',
    '--mj-row-bg-selected',
    '--mj-row-bg-selected-hover',
    '--mj-row-border',
    '--mj-row-border-selected',
    '--mj-row-gap',
    '--mj-row-min-height',
    '--mj-row-padding-block',
    '--mj-row-padding-inline',
    '--mj-row-radius',
    '--mj-row-radius-max',
    '--mj-row-text',
  ],
  AriaRoles: [...VALID_ROW_ITEM_ROLES],
};

/** Authoritative public token definitions exported by `tokens.css` and consumed by `primitives.css`. */
export const CORE_PUBLIC_TOKENS: readonly PublicTokenDescriptor[] = [
  { Name: '--mj-bg-canvas', Tier: 'role', Component: null, FallsBackTo: null, Description: 'App canvas background' },
  { Name: '--mj-bg-page', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Page background' },
  { Name: '--mj-bg-surface', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Default surface background' },
  { Name: '--mj-bg-surface-elevated', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Elevated surface background' },
  { Name: '--mj-bg-surface-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Surface hover fill' },
  { Name: '--mj-bg-surface-sunken', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Sunken well background' },
  { Name: '--mj-border-default', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Standard border color' },
  { Name: '--mj-border-focus', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Focus ring border color' },
  { Name: '--mj-border-strong', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Strong border color' },
  { Name: '--mj-border-subtle', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Subtle divider border color' },
  { Name: '--mj-brand-on-primary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Foreground on brand primary' },
  { Name: '--mj-brand-primary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Primary brand color' },
  { Name: '--mj-brand-primary-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Primary brand hover color' },
  { Name: '--mj-control-height-lg', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Large control height (52px)' },
  { Name: '--mj-control-height-md', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Medium control height (40px, 44px coarse)' },
  { Name: '--mj-control-height-sm', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Small control height (32px, 44px coarse)' },
  { Name: '--mj-control-height-xs', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Extra-small control height (28px, 44px coarse)' },
  { Name: '--mj-focus-ring', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Composed focus box-shadow ring' },
  { Name: '--mj-font-family', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Primary sans-serif font stack' },
  { Name: '--mj-font-family-display', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Display heading font stack' },
  { Name: '--mj-font-semibold', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Semibold font weight (600)' },
  { Name: '--mj-leading-normal', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Normal body line height (1.5)' },
  { Name: '--mj-leading-tight', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Tight heading line height (1.25)' },
  { Name: '--mj-radius-control', Tier: 'role', Component: null, FallsBackTo: '--mj-radius-md', Description: 'Default interactive control radius' },
  { Name: '--mj-radius-full', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Full pill radius (9999px)' },
  { Name: '--mj-radius-lg', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Large radius step (12px)' },
  { Name: '--mj-radius-md', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Medium radius step (8px)' },
  { Name: '--mj-radius-overlay', Tier: 'role', Component: null, FallsBackTo: '--mj-radius-lg', Description: 'Default overlay radius' },
  { Name: '--mj-radius-pill', Tier: 'role', Component: null, FallsBackTo: '--mj-radius-full', Description: 'Default pill radius' },
  { Name: '--mj-radius-sm', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Small radius step (4px)' },
  { Name: '--mj-radius-surface', Tier: 'role', Component: null, FallsBackTo: '--mj-radius-lg', Description: 'Default surface radius' },
  { Name: '--mj-row-bg', Tier: 'component', Component: 'row', FallsBackTo: 'transparent', Description: 'Row resting background' },
  { Name: '--mj-row-bg-hover', Tier: 'component', Component: 'row', FallsBackTo: '--mj-bg-surface-hover', Description: 'Row hover background' },
  { Name: '--mj-row-bg-selected', Tier: 'component', Component: 'row', FallsBackTo: '--mj-surface-base-bg-selected', Description: 'Row selected background' },
  { Name: '--mj-row-bg-selected-hover', Tier: 'component', Component: 'row', FallsBackTo: null, Description: 'Row selected+hover background' },
  { Name: '--mj-row-border', Tier: 'component', Component: 'row', FallsBackTo: 'transparent', Description: 'Row resting border color' },
  { Name: '--mj-row-border-selected', Tier: 'component', Component: 'row', FallsBackTo: '--mj-brand-primary', Description: 'Row selected border color' },
  { Name: '--mj-row-gap', Tier: 'component', Component: 'row', FallsBackTo: '--mj-space-3', Description: 'Row flex gap' },
  { Name: '--mj-row-min-height', Tier: 'component', Component: 'row', FallsBackTo: '--mj-control-height-md', Description: 'Row minimum block height' },
  { Name: '--mj-row-padding-block', Tier: 'component', Component: 'row', FallsBackTo: '--mj-space-2-5', Description: 'Row vertical padding' },
  { Name: '--mj-row-padding-inline', Tier: 'component', Component: 'row', FallsBackTo: '--mj-space-3', Description: 'Row horizontal padding' },
  { Name: '--mj-row-radius', Tier: 'component', Component: 'row', FallsBackTo: '--mj-radius-control', Description: 'Row corner radius' },
  { Name: '--mj-row-radius-max', Tier: 'component', Component: 'row', FallsBackTo: null, Description: 'Row half-height corner radius cap' },
  { Name: '--mj-row-text', Tier: 'component', Component: 'row', FallsBackTo: '--mj-text-primary', Description: 'Row text color' },
  { Name: '--mj-shadow-lg', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Large elevation shadow' },
  { Name: '--mj-shadow-md', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Medium elevation shadow' },
  { Name: '--mj-shadow-none', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Zero shadow' },
  { Name: '--mj-shadow-sm', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Small elevation shadow' },
  { Name: '--mj-shadow-xl', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Extra-large overlay shadow' },
  { Name: '--mj-space-0', Tier: 'scale', Component: null, FallsBackTo: null, Description: '0px space step' },
  { Name: '--mj-space-0-5', Tier: 'scale', Component: null, FallsBackTo: null, Description: '2px space step' },
  { Name: '--mj-space-1', Tier: 'scale', Component: null, FallsBackTo: null, Description: '4px space step' },
  { Name: '--mj-space-1-5', Tier: 'scale', Component: null, FallsBackTo: null, Description: '6px space step' },
  { Name: '--mj-space-2', Tier: 'scale', Component: null, FallsBackTo: null, Description: '8px space step' },
  { Name: '--mj-space-2-5', Tier: 'scale', Component: null, FallsBackTo: null, Description: '10px space step' },
  { Name: '--mj-space-3', Tier: 'scale', Component: null, FallsBackTo: null, Description: '12px space step' },
  { Name: '--mj-space-4', Tier: 'scale', Component: null, FallsBackTo: null, Description: '16px space step' },
  { Name: '--mj-space-5', Tier: 'scale', Component: null, FallsBackTo: null, Description: '20px space step' },
  { Name: '--mj-space-6', Tier: 'scale', Component: null, FallsBackTo: null, Description: '24px space step' },
  { Name: '--mj-status-error-border', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Error tone border' },
  { Name: '--mj-status-error-bg', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Error tone background' },
  { Name: '--mj-status-error-text', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Error tone text' },
  { Name: '--mj-status-info-bg', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Info tone background' },
  { Name: '--mj-status-info-border', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Info tone border' },
  { Name: '--mj-status-info-text', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Info tone text' },
  { Name: '--mj-status-success-bg', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Success tone background' },
  { Name: '--mj-status-success-border', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Success tone border' },
  { Name: '--mj-status-success-text', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Success tone text' },
  { Name: '--mj-status-warning-bg', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Warning tone background' },
  { Name: '--mj-status-warning-border', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Warning tone border' },
  { Name: '--mj-status-warning-text', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Warning tone text' },
  { Name: '--mj-surface-base-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface', Description: 'Base surface fill' },
  { Name: '--mj-surface-base-bg-hover', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-hover', Description: 'Base surface hover fill' },
  { Name: '--mj-surface-base-bg-selected', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Base surface selected fill' },
  { Name: '--mj-surface-base-border', Tier: 'role', Component: null, FallsBackTo: '--mj-border-default', Description: 'Base surface border' },
  { Name: '--mj-surface-base-border-selected', Tier: 'role', Component: null, FallsBackTo: '--mj-brand-primary', Description: 'Base surface selected border' },
  { Name: '--mj-surface-base-border-style', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-style', Description: 'Base surface border style' },
  { Name: '--mj-surface-base-border-width', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-width', Description: 'Base surface border width' },
  { Name: '--mj-surface-base-shadow', Tier: 'role', Component: null, FallsBackTo: '--mj-shadow-none', Description: 'Base surface resting shadow' },
  { Name: '--mj-surface-base-text-link', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Link text on base surface' },
  { Name: '--mj-surface-base-text-link-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Hovered link text on base surface' },
  { Name: '--mj-surface-base-text-muted', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text on base surface' },
  { Name: '--mj-surface-base-text-secondary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Secondary text on base surface' },
  { Name: '--mj-surface-bg', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-surface-base-bg', Description: 'Surface instance background override' },
  { Name: '--mj-surface-bg-hover', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-bg-surface-hover', Description: 'Surface instance hover background override' },
  { Name: '--mj-surface-bg-selected', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-surface-base-bg-selected', Description: 'Surface instance selected background override' },
  { Name: '--mj-surface-bg-selected-hover', Tier: 'component', Component: 'surface', FallsBackTo: null, Description: 'Surface instance selected+hover background override' },
  { Name: '--mj-surface-border', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-border-default', Description: 'Surface instance border color override' },
  { Name: '--mj-surface-border-selected', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-brand-primary', Description: 'Surface instance selected border override' },
  { Name: '--mj-surface-border-style', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Default surface border style' },
  { Name: '--mj-surface-border-width', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Default surface border width' },
  { Name: '--mj-surface-elevated-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-elevated', Description: 'Elevated surface fill' },
  { Name: '--mj-surface-elevated-bg-hover', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-hover', Description: 'Elevated surface hover fill' },
  { Name: '--mj-surface-elevated-bg-selected', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Elevated surface selected fill' },
  { Name: '--mj-surface-elevated-border', Tier: 'role', Component: null, FallsBackTo: '--mj-border-default', Description: 'Elevated surface border' },
  { Name: '--mj-surface-elevated-border-selected', Tier: 'role', Component: null, FallsBackTo: '--mj-brand-primary', Description: 'Elevated surface selected border' },
  { Name: '--mj-surface-elevated-border-style', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-style', Description: 'Elevated surface border style' },
  { Name: '--mj-surface-elevated-border-width', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-width', Description: 'Elevated surface border width' },
  { Name: '--mj-surface-elevated-shadow', Tier: 'role', Component: null, FallsBackTo: '--mj-shadow-md', Description: 'Elevated surface resting shadow' },
  { Name: '--mj-surface-elevated-text-link', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Link text on elevated surface' },
  { Name: '--mj-surface-elevated-text-link-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Hovered link text on elevated surface' },
  { Name: '--mj-surface-elevated-text-muted', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text on elevated surface' },
  { Name: '--mj-surface-elevated-text-secondary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Secondary text on elevated surface' },
  { Name: '--mj-surface-gap', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-space-4', Description: 'Surface flex gap' },
  { Name: '--mj-surface-overlay-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-elevated', Description: 'Overlay surface fill' },
  { Name: '--mj-surface-overlay-bg-hover', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-hover', Description: 'Overlay surface hover fill' },
  { Name: '--mj-surface-overlay-bg-selected', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Overlay surface selected fill' },
  { Name: '--mj-surface-overlay-border', Tier: 'role', Component: null, FallsBackTo: '--mj-border-strong', Description: 'Overlay surface border' },
  { Name: '--mj-surface-overlay-border-selected', Tier: 'role', Component: null, FallsBackTo: '--mj-brand-primary', Description: 'Overlay surface selected border' },
  { Name: '--mj-surface-overlay-border-style', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-style', Description: 'Overlay surface border style' },
  { Name: '--mj-surface-overlay-border-width', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-width', Description: 'Overlay surface border width' },
  { Name: '--mj-surface-overlay-shadow', Tier: 'role', Component: null, FallsBackTo: '--mj-shadow-xl', Description: 'Overlay surface shadow' },
  { Name: '--mj-surface-overlay-text-link', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Link text on overlay surface' },
  { Name: '--mj-surface-overlay-text-link-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Hovered link text on overlay surface' },
  { Name: '--mj-surface-overlay-text-muted', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text on overlay surface' },
  { Name: '--mj-surface-overlay-text-secondary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Secondary text on overlay surface' },
  { Name: '--mj-surface-padding', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-space-5', Description: 'Surface instance padding override' },
  { Name: '--mj-surface-radius', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-radius-surface', Description: 'Surface instance radius override' },
  { Name: '--mj-surface-shadow', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-shadow-none', Description: 'Surface instance shadow override' },
  { Name: '--mj-surface-shadow-focus', Tier: 'component', Component: 'surface', FallsBackTo: '--mj-focus-ring', Description: 'Surface focus shadow' },
  { Name: '--mj-surface-sunken-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-bg-surface-sunken', Description: 'Sunken well fill' },
  { Name: '--mj-surface-sunken-border', Tier: 'role', Component: null, FallsBackTo: '--mj-border-subtle', Description: 'Sunken well border' },
  { Name: '--mj-surface-sunken-border-style', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-style', Description: 'Sunken well border style' },
  { Name: '--mj-surface-sunken-border-width', Tier: 'role', Component: null, FallsBackTo: '--mj-surface-border-width', Description: 'Sunken well border width' },
  { Name: '--mj-surface-sunken-shadow', Tier: 'role', Component: null, FallsBackTo: '--mj-shadow-none', Description: 'Sunken well shadow' },
  { Name: '--mj-surface-sunken-text-link', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Link text on sunken well' },
  { Name: '--mj-surface-sunken-text-link-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Hovered link text on sunken well' },
  { Name: '--mj-surface-sunken-text-muted', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text on sunken well' },
  { Name: '--mj-surface-sunken-text-secondary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Secondary text on sunken well' },
  { Name: '--mj-surface-text-muted-selected', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text on selected surface' },
  { Name: '--mj-text-disabled', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Disabled text color' },
  { Name: '--mj-text-link', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Link text color' },
  { Name: '--mj-text-link-hover', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Hovered link text color' },
  { Name: '--mj-text-muted', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Muted text color' },
  { Name: '--mj-text-primary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Primary body text color' },
  { Name: '--mj-text-secondary', Tier: 'role', Component: null, FallsBackTo: null, Description: 'Secondary text color' },
  { Name: '--mj-tone-error-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-status-error-bg', Description: 'Error tone fill' },
  { Name: '--mj-tone-error-border', Tier: 'role', Component: null, FallsBackTo: '--mj-status-error-border', Description: 'Error tone border' },
  { Name: '--mj-tone-error-text', Tier: 'role', Component: null, FallsBackTo: '--mj-status-error-text', Description: 'Error tone text' },
  { Name: '--mj-tone-info-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-status-info-bg', Description: 'Info tone fill' },
  { Name: '--mj-tone-info-border', Tier: 'role', Component: null, FallsBackTo: '--mj-status-info-border', Description: 'Info tone border' },
  { Name: '--mj-tone-info-text', Tier: 'role', Component: null, FallsBackTo: '--mj-status-info-text', Description: 'Info tone text' },
  { Name: '--mj-tone-success-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-status-success-bg', Description: 'Success tone fill' },
  { Name: '--mj-tone-success-border', Tier: 'role', Component: null, FallsBackTo: '--mj-status-success-border', Description: 'Success tone border' },
  { Name: '--mj-tone-success-text', Tier: 'role', Component: null, FallsBackTo: '--mj-status-success-text', Description: 'Success tone text' },
  { Name: '--mj-tone-warning-bg', Tier: 'role', Component: null, FallsBackTo: '--mj-status-warning-bg', Description: 'Warning tone fill' },
  { Name: '--mj-tone-warning-border', Tier: 'role', Component: null, FallsBackTo: '--mj-status-warning-border', Description: 'Warning tone border' },
  { Name: '--mj-tone-warning-text', Tier: 'role', Component: null, FallsBackTo: '--mj-status-warning-text', Description: 'Warning tone text' },
  { Name: '--mj-transition-fast', Tier: 'scale', Component: null, FallsBackTo: null, Description: 'Fast micro-interaction transition' },
];

/** Authoritative set of `.mj-*` and state CSS classes owned by `primitives-core`. */
export const CORE_OWNED_CSS_CLASSES: readonly string[] = Array.from(
  new Set([...CORE_SURFACE_DESCRIPTOR.CssClasses, ...CORE_ROW_DESCRIPTOR.CssClasses]),
).sort();
