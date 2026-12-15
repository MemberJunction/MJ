/**
 * @fileoverview The single derivation function shared by save, live preview, and
 * validation (org theming decision #4). Given ~8 brand seeds it produces the full
 * --mj-* token contract: generated OKLCH ramps, resolved light/dark semantic maps,
 * a brand-derived chart palette (G4), brand-tinted shadows (G3), the font token (G1),
 * shape radii, an a11y contrast report, and the minimal CSS overlay to emit at runtime.
 *
 * Overlay strategy: the emitted overlay only redefines the PRIMITIVE ramps (plus viz,
 * shadow, font, radius). Every semantic token and the entire [data-theme="dark"] block
 * in _tokens.scss are `var(--mj-color-*)` references, so overriding primitives cascades
 * into both modes automatically — the dark re-point and hover families come for free,
 * with no risk of a parallel mapping diverging from the base stylesheet.
 * @module @memberjunction/theme-engine
 */

import { HexToOKLCH, MixHex, MixHexSRGB, OklchToHex, ParseHex } from './color.js';
import { BuildContrastReport, ContrastReport } from './contrast.js';
import {
  ACCENT_SHAPE,
  BRAND_SHAPE,
  FAMILY_ANCHOR,
  GenerateBrandRamp,
  GenerateNeutralRamp,
  TERTIARY_SHAPE,
} from './ramps.js';
import { MJ_DEFAULT_SEEDS, ResolvedSeeds, ResolveSeeds, ThemeSeeds } from './seeds.js';

/** Fully derived theme: ramps, resolved per-mode maps, overlay vars, and a11y report. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DerivedTheme {
  seeds: ResolvedSeeds;
  /** Generated primitive ramps, keyed by full CSS var name (`--mj-color-brand-500`). */
  primitives: Record<string, string>;
  /** Resolved semantic tokens as hex, per user mode (the M2 token cache / preview feed). */
  tokens: { light: Record<string, string>; dark: Record<string, string> };
  /** Minimal token overrides emitted into the runtime overlay. */
  overlayVars: Record<string, string>;
  contrast: ContrastReport;
}

/**
 * Fixed (non-brand-derived) status ramp steps referenced by the semantic maps.
 * Dark `-text` uses the 300 step to match `[data-theme="dark"]` in `_tokens.scss` (MJ#4564).
 * Solid-fill hover (`--mj-status-*-hover`) steps lighter — 400 light, 300 dark — so the dark
 * `--mj-status-on-*` label stays legible (MJ#3372).
 * Keep the two in lockstep or ThemeStudio previews drift from the running app.
 */
const STATUS = {
  successBg: '#f0fdf4', success: '#22c55e', successText: '#166534', successText300: '#86efac', success400: '#4ade80',
  warningBg: '#fffbeb', warning: '#f59e0b', warningText: '#92400e', warningText300: '#fcd34d', warning400: '#fbbf24',
  errorBg: '#fef2f2', error: '#ef4444', errorText: '#b91c1c', errorText300: '#fca5a5', error400: '#f87171',
  infoBg: '#eff6ff', info: '#3b82f6', infoText: '#1d4ed8', infoText300: '#93c5fd',
};

/** Build the resolved semantic map for one mode from the generated primitive ramps. */
function resolveSemantics(
  brand: Record<number, string>,
  accent: Record<number, string>,
  tertiary: Record<number, string>,
  neutral: Record<number, string>,
  mode: 'light' | 'dark',
): Record<string, string> {
  if (mode === 'light') {
    return {
      '--mj-bg-page': neutral[50], '--mj-bg-canvas': neutral[100],
      '--mj-bg-surface': neutral[0], '--mj-bg-surface-elevated': neutral[0],
      '--mj-bg-surface-card': neutral[50], '--mj-bg-surface-sunken': neutral[100],
      '--mj-bg-surface-hover': neutral[100], '--mj-bg-surface-active': neutral[200],
      '--mj-text-primary': neutral[800], '--mj-text-secondary': neutral[600], '--mj-text-muted': neutral[500],
      '--mj-text-disabled': neutral[400], '--mj-text-inverse': neutral[0],
      '--mj-text-link': brand[500], '--mj-text-link-hover': brand[600],
      '--mj-border-default': neutral[200], '--mj-border-subtle': neutral[100], '--mj-border-strong': neutral[300],
      '--mj-border-focus': brand[500], '--mj-border-error': STATUS.error,
      '--mj-surface-sunken-bg': neutral[100], '--mj-surface-sunken-border': neutral[100],
      '--mj-surface-base-bg': neutral[0], '--mj-surface-base-bg-hover': neutral[100],
      '--mj-surface-base-bg-selected': MixHexSRGB(neutral[0], brand[500], 0.08),
      '--mj-surface-base-border': neutral[200], '--mj-surface-base-border-selected': brand[500],
      '--mj-surface-elevated-bg': neutral[0], '--mj-surface-elevated-bg-hover': neutral[100],
      '--mj-surface-elevated-bg-selected': MixHexSRGB(neutral[0], brand[500], 0.10),
      '--mj-surface-elevated-border': neutral[200], '--mj-surface-elevated-border-selected': brand[500],
      '--mj-surface-overlay-bg': neutral[0], '--mj-surface-overlay-bg-hover': neutral[100],
      '--mj-surface-overlay-bg-selected': MixHexSRGB(neutral[0], brand[500], 0.10),
      '--mj-surface-overlay-border': neutral[300], '--mj-surface-overlay-border-selected': brand[500],
      '--mj-surface-text-muted-selected': neutral[600],
      // Light sunken (neutral-100) steps text one primitive darker so muted (6.92:1)
      // and link (5.34:1) clear WCAG AA, mirroring how dark elevated steps brighter.
      '--mj-surface-sunken-text-secondary': neutral[700], '--mj-surface-sunken-text-muted': neutral[600],
      '--mj-surface-sunken-text-link': brand[600], '--mj-surface-sunken-text-link-hover': brand[700],
      '--mj-surface-base-text-secondary': neutral[600], '--mj-surface-base-text-muted': neutral[500],
      '--mj-surface-base-text-link': brand[500], '--mj-surface-base-text-link-hover': brand[600],
      '--mj-surface-elevated-text-secondary': neutral[600], '--mj-surface-elevated-text-muted': neutral[500],
      '--mj-surface-elevated-text-link': brand[500], '--mj-surface-elevated-text-link-hover': brand[600],
      '--mj-surface-overlay-text-secondary': neutral[600], '--mj-surface-overlay-text-muted': neutral[500],
      '--mj-surface-overlay-text-link': brand[500], '--mj-surface-overlay-text-link-hover': brand[600],
      '--mj-brand-primary': brand[500], '--mj-brand-primary-hover': brand[600], '--mj-brand-primary-active': brand[700],
      '--mj-brand-primary-light': brand[350], '--mj-brand-secondary': brand[900], '--mj-brand-on-primary': neutral[0],
      '--mj-brand-accent': accent[400], '--mj-brand-accent-hover': accent[500], '--mj-brand-accent-active': accent[600],
      '--mj-brand-accent-subtle': accent[50], '--mj-brand-on-accent': neutral[900],
      '--mj-brand-tertiary': tertiary[500], '--mj-brand-tertiary-hover': tertiary[600],
      '--mj-brand-tertiary-active': tertiary[700], '--mj-brand-tertiary-subtle': tertiary[50], '--mj-brand-on-tertiary': neutral[0],
      '--mj-status-success': STATUS.success, '--mj-status-success-bg': STATUS.successBg, '--mj-status-success-text': STATUS.successText,
      '--mj-status-warning': STATUS.warning, '--mj-status-warning-bg': STATUS.warningBg, '--mj-status-warning-text': STATUS.warningText,
      '--mj-status-error': STATUS.error, '--mj-status-error-bg': STATUS.errorBg, '--mj-status-error-text': STATUS.errorText,
      '--mj-status-info': STATUS.info, '--mj-status-info-bg': STATUS.infoBg, '--mj-status-info-text': STATUS.infoText,
      '--mj-status-on-success': neutral[900], '--mj-status-on-warning': neutral[900], '--mj-status-on-error': neutral[900], '--mj-status-on-info': neutral[900],
      '--mj-status-success-hover': STATUS.success400, '--mj-status-warning-hover': STATUS.warning400, '--mj-status-error-hover': STATUS.error400,
    };
  }
  return {
    '--mj-bg-page': neutral[900], '--mj-bg-canvas': neutral[900],
    '--mj-bg-surface': neutral[800], '--mj-bg-surface-elevated': neutral[700],
    // Card sits between surface (800) and elevated (700). The 0.32 weight is calibrated
    // so MJ's default neutrals reproduce the historical #253347 (ΔE ≈ 0.011); the base
    // stylesheet's dark block uses the equivalent color-mix(in srgb-linear, 800 68%, 700)
    // so preview and runtime stay in exact lockstep under a brand overlay.
    '--mj-bg-surface-card': MixHex(neutral[800], neutral[700], 0.32), '--mj-bg-surface-sunken': neutral[950],
    '--mj-bg-surface-hover': neutral[600], '--mj-bg-surface-active': neutral[500],
    '--mj-text-primary': neutral[100], '--mj-text-secondary': neutral[300], '--mj-text-muted': neutral[400],
    '--mj-text-disabled': neutral[600], '--mj-text-inverse': neutral[900],
    '--mj-text-link': brand[300], '--mj-text-link-hover': brand[200],
    '--mj-border-default': neutral[700], '--mj-border-subtle': neutral[800], '--mj-border-strong': neutral[600],
    '--mj-border-focus': brand[400], '--mj-border-error': STATUS.error400,
    '--mj-surface-sunken-bg': neutral[950], '--mj-surface-sunken-border': neutral[800],
    '--mj-surface-base-bg': neutral[800], '--mj-surface-base-bg-hover': neutral[600],
    '--mj-surface-base-bg-selected': MixHexSRGB(neutral[800], brand[400], 0.08),
    '--mj-surface-base-border': neutral[700], '--mj-surface-base-border-selected': brand[400],
    '--mj-surface-elevated-bg': neutral[700], '--mj-surface-elevated-bg-hover': neutral[600],
    '--mj-surface-elevated-bg-selected': MixHexSRGB(neutral[700], brand[400], 0.10),
    '--mj-surface-elevated-border': neutral[700], '--mj-surface-elevated-border-selected': brand[400],
    '--mj-surface-overlay-bg': neutral[700], '--mj-surface-overlay-bg-hover': neutral[600],
    '--mj-surface-overlay-bg-selected': MixHexSRGB(neutral[700], brand[400], 0.10),
    '--mj-surface-overlay-border': neutral[600], '--mj-surface-overlay-border-selected': brand[400],
    '--mj-surface-text-muted-selected': neutral[300],
    '--mj-surface-sunken-text-secondary': neutral[300], '--mj-surface-sunken-text-muted': neutral[400],
    '--mj-surface-sunken-text-link': brand[300], '--mj-surface-sunken-text-link-hover': brand[200],
    '--mj-surface-base-text-secondary': neutral[300], '--mj-surface-base-text-muted': neutral[400],
    '--mj-surface-base-text-link': brand[300], '--mj-surface-base-text-link-hover': brand[200],
    // Dark text tiers on elevated and overlay surfaces step one primitive brighter
    // (neutral-300 -> 200, neutral-400 -> 300, brand-300 -> 200, brand-200 -> 100)
    // to clear WCAG AA against neutral-700, in lockstep with _tokens.scss.
    '--mj-surface-elevated-text-secondary': neutral[200], '--mj-surface-elevated-text-muted': neutral[300],
    '--mj-surface-elevated-text-link': brand[200], '--mj-surface-elevated-text-link-hover': brand[100],
    '--mj-surface-overlay-text-secondary': neutral[200], '--mj-surface-overlay-text-muted': neutral[300],
    '--mj-surface-overlay-text-link': brand[200], '--mj-surface-overlay-text-link-hover': brand[100],
    // Dark primary moves UP the ramp (400 -> 300 -> 200), so its label is dark, not white (MJ#3372).
    '--mj-brand-primary': brand[400], '--mj-brand-primary-hover': brand[300], '--mj-brand-primary-active': brand[200],
    '--mj-brand-primary-light': brand[350], '--mj-brand-secondary': brand[900], '--mj-brand-on-primary': neutral[900],
    '--mj-brand-accent': accent[300], '--mj-brand-accent-hover': accent[200], '--mj-brand-accent-active': accent[100],
    '--mj-brand-accent-subtle': `color-mix(in srgb, ${accent[400]} 15%, transparent)`, '--mj-brand-on-accent': neutral[900],
    '--mj-brand-tertiary': tertiary[400], '--mj-brand-tertiary-hover': tertiary[300], '--mj-brand-tertiary-active': tertiary[200],
    '--mj-brand-tertiary-subtle': `color-mix(in srgb, ${tertiary[500]} 15%, transparent)`, '--mj-brand-on-tertiary': neutral[0],
    '--mj-status-success': STATUS.success, '--mj-status-success-bg': `rgba(${rgbTriplet(STATUS.success)}, 0.15)`, '--mj-status-success-text': STATUS.successText300,
    '--mj-status-warning': STATUS.warning, '--mj-status-warning-bg': `rgba(${rgbTriplet(STATUS.warning)}, 0.15)`, '--mj-status-warning-text': STATUS.warningText300,
    '--mj-status-error': STATUS.error, '--mj-status-error-bg': `rgba(${rgbTriplet(STATUS.error)}, 0.15)`, '--mj-status-error-text': STATUS.errorText300,
    '--mj-status-info': STATUS.info, '--mj-status-info-bg': `rgba(${rgbTriplet(STATUS.info)}, 0.15)`, '--mj-status-info-text': STATUS.infoText300,
    '--mj-status-on-success': neutral[900], '--mj-status-on-warning': neutral[900], '--mj-status-on-error': neutral[900], '--mj-status-on-info': neutral[900],
    '--mj-status-success-hover': STATUS.successText300, '--mj-status-warning-hover': STATUS.warningText300, '--mj-status-error-hover': STATUS.errorText300,
  };
}

/** Derive a categorical chart palette (G4) by rotating hue around the brand. */
function deriveVizPalette(brandHueDeg: number, override?: string[]): string[] {
  if (override && override.length) {
    const out = override.slice(0, 10);
    while (out.length < 10) out.push(out[out.length % override.length]);
    return out;
  }
  // Ten evenly-spaced hues at a categorical-friendly lightness/chroma, anchored at brand.
  return Array.from({ length: 10 }, (_, i) =>
    OklchToHex({ l: 0.63, c: 0.15, h: (brandHueDeg + i * 36) % 360 }),
  );
}

/** `#rrggbb` -> `r, g, b` for rgba() shadow emission. */
function rgbTriplet(hex: string): string {
  const { r, g, b } = ParseHex(hex);
  return `${r}, ${g}, ${b}`;
}

/** Round to at most 2 decimals and drop trailing zeros. */
const px = (n: number): string => `${Math.round(n)}px`;

/**
 * Derive the full theme from brand seeds. Feeding {@link MJ_DEFAULT_SEEDS} reproduces
 * MJ's default _tokens.scss within perceptual tolerance.
 */
export function Derive(seeds: ThemeSeeds = MJ_DEFAULT_SEEDS): DerivedTheme {
  const s = ResolveSeeds(seeds);
  const brandHue = HexToOKLCH(s.primary).h;

  const brand = GenerateBrandRamp(BRAND_SHAPE, FAMILY_ANCHOR.brand, s.primary, s.vibrancy);
  const accent = GenerateBrandRamp(ACCENT_SHAPE, FAMILY_ANCHOR.accent, s.accent, s.vibrancy);
  const tertiary = GenerateBrandRamp(TERTIARY_SHAPE, FAMILY_ANCHOR.tertiary, s.tertiary, s.vibrancy);
  const neutral = GenerateNeutralRamp(brandHue, s.neutralChroma);

  const primitives: Record<string, string> = {};
  const addRamp = (name: string, ramp: Record<number, string>) => {
    for (const step of Object.keys(ramp)) primitives[`--mj-color-${name}-${step}`] = ramp[Number(step)];
  };
  addRamp('brand', brand);
  addRamp('accent', accent);
  addRamp('tertiary', tertiary);
  addRamp('neutral', neutral);

  const viz = deriveVizPalette(brandHue, s.vizPalette);
  const vizVars: Record<string, string> = {};
  viz.forEach((hex, i) => (vizVars[`--mj-viz-${i + 1}`] = hex));

  // Brand-tinted shadows (G3): re-color MJ's brand shadow tokens; alpha scaled by depth.
  const brandRgb = rgbTriplet(brand[500]);
  const shadowVars: Record<string, string> = {
    '--mj-shadow-brand-sm': `0 2px 8px rgba(${brandRgb}, ${(0.3 * s.depth).toFixed(2)})`,
    '--mj-shadow-brand-md': `0 4px 12px rgba(${brandRgb}, ${(0.4 * s.depth).toFixed(2)})`,
  };

  // Shape (radius) and type (font, G1). Re-declare the Tier-2 radius role tokens here
  // so scoped previews (e.g. Theme Studio's preview canvas) re-resolve them against the
  // overlay's scale steps instead of inheriting :root's resolved 8px/12px values.
  const shapeVars: Record<string, string> = {
    '--mj-radius-sm': px(s.radius / 2),
    '--mj-radius-md': px(s.radius),
    '--mj-radius-lg': px(s.radius * 1.5),
    '--mj-radius-xl': px(s.radius * 2),
    '--mj-radius-2xl': px(s.radius * 3),
    '--mj-radius-control': 'var(--mj-radius-md)',
    '--mj-radius-surface': 'var(--mj-radius-lg)',
    '--mj-radius-overlay': 'var(--mj-radius-lg)',
    '--mj-radius-pill': 'var(--mj-radius-full)',
  };
  // Omit --mj-font-family-display when seeds.fontFamilyDisplay is unset ("Match body font")
  // so html[data-theme-overlay] does not shadow container-scoped --mj-font-family overrides;
  // headings fall back to --mj-font-family via _typography.scss.
  const typeVars: Record<string, string> = {
    '--mj-font-family': s.fontFamily,
    ...(seeds.fontFamilyDisplay?.trim() ? { '--mj-font-family-display': s.fontFamilyDisplay } : {}),
    '--mj-font-family-mono': s.fontFamilyMono,
  };

  const light = resolveSemantics(brand, accent, tertiary, neutral, 'light');
  const dark = resolveSemantics(brand, accent, tertiary, neutral, 'dark');

  const overlayVars: Record<string, string> = {
    ...primitives,
    ...vizVars,
    ...shadowVars,
    ...shapeVars,
    ...typeVars,
  };

  return {
    seeds: s,
    primitives,
    tokens: { light, dark },
    overlayVars,
    contrast: BuildContrastReport(light, dark),
  };
}

/** @deprecated Use {@link Derive}. */
export function derive(seeds: ThemeSeeds = MJ_DEFAULT_SEEDS): DerivedTheme {
  return Derive(seeds);
}

/** Alias for {@link Derive} matching Phase 0 WS6b spec naming. */
export const DeriveThemeVars = Derive;

/** Optional advanced-customization layer applied on top of the seed-derived tokens. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OverlayOptions {
  /** Per-token overrides merged over the derived overlay vars (override wins). Keys are
   *  `--mj-*` custom-property names; applied in the same mode-agnostic overlay block. */
  overrides?: Record<string, string> | null;
  /** Raw CSS appended after the token block, auto-scoped under the overlay selector via
   *  native CSS nesting so it only applies when this theme is active. Escape hatch. */
  customCss?: string | null;
}

/**
 * Serialize a derived theme into overlay CSS scoped to `[data-theme-overlay="<id>"]`.
 * A single block suffices: it overrides primitives that _tokens.scss's semantic and
 * dark blocks reference, so both modes re-point automatically.
 *
 * The optional advanced layer (decision: seed-first, with an escape hatch) is applied
 * last: `overrides` merge over the derived vars; `customCss` is appended, wrapped in the
 * overlay selector so raw rules stay scoped to this theme.
 */
export function EmitOverlayCss(themeId: string, derived: DerivedTheme, options: OverlayOptions = {}): string {
  const vars = { ...derived.overlayVars, ...(options.overrides ?? {}) };
  const body = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  let css = `[data-theme-overlay="${themeId}"] {\n${body}\n}\n`;
  const custom = (options.customCss ?? '').trim();
  if (custom) {
    css += '\n' + EmitScopedCustomCss(`[data-theme-overlay="${themeId}"]`, custom);
  }
  return css;
}

/** @deprecated Use {@link EmitOverlayCss}. */
export function emitOverlayCss(themeId: string, derived: DerivedTheme, options: OverlayOptions = {}): string {
  return EmitOverlayCss(themeId, derived, options);
}

/**
 * Scope raw custom CSS under `selector`, but hoist at-rules that MUST live at the
 * stylesheet top level (`@keyframes`, `@font-face`, `@property`) out of the wrapper —
 * CSS nesting forbids them inside a style rule, so nesting them would silently break
 * animations/fonts. Everything else is wrapped so it only applies to this theme.
 *
 * `@import` is STRIPPED entirely, not hoisted: a scoped theme overlay has no
 * legitimate need to pull another stylesheet, an org-wide `@import` of a remote URL
 * is a cross-origin request from every user's session (data-exfiltration surface),
 * and a hoisted `@import` would be dead anyway — CSS ignores `@import` after any
 * other rule, and the overlay Blob always begins with the token block.
 */
export function EmitScopedCustomCss(selector: string, css: string): string {
  const trimmed = css.trim();
  if (!trimmed) return '';
  const { hoisted, scoped } = splitHoistedAtRules(trimmed);
  let out = '';
  if (hoisted.trim()) out += `${hoisted.trim()}\n`;
  if (scoped.trim()) out += `${selector} {\n${scoped.trim()}\n}\n`;
  return out;
}

/** @deprecated Use {@link EmitScopedCustomCss}. */
export function emitScopedCustomCss(selector: string, css: string): string {
  return EmitScopedCustomCss(selector, css);
}

const HOIST_AT_RULE = /^@(?:-webkit-|-moz-|-o-)?(?:keyframes|font-face|property)\b/i;
const STRIP_AT_RULE = /^@(?:-webkit-|-moz-|-o-)?import\b/i;

/** Separate top-level hoistable at-rules from the rest of a custom-CSS string. */
function splitHoistedAtRules(css: string): { hoisted: string; scoped: string } {
  const hoisted: string[] = [];
  let scoped = '';
  let i = 0;
  const n = css.length;
  while (i < n) {
    if (css[i] === '@' && (HOIST_AT_RULE.test(css.slice(i)) || STRIP_AT_RULE.test(css.slice(i)))) {
      // @import is a statement ending at ';' — consumed and DISCARDED (see emitScopedCustomCss).
      if (STRIP_AT_RULE.test(css.slice(i))) {
        const semi = css.indexOf(';', i);
        const end = semi === -1 ? n : semi + 1;
        i = end;
        continue;
      }
      const open = css.indexOf('{', i);
      if (open === -1) {
        scoped += css.slice(i);
        break;
      }
      let depth = 0;
      let j = open;
      for (; j < n; j++) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}' && --depth === 0) {
          j++;
          break;
        }
      }
      hoisted.push(css.slice(i, j));
      i = j;
      continue;
    }
    scoped += css[i];
    i++;
  }
  return { hoisted: hoisted.join('\n'), scoped };
}
