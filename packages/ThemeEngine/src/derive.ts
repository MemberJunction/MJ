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
export interface OverlayOptions {
  /** Per-token overrides merged over the derived overlay vars (override wins). Keys are
   *  `--mj-*` custom-property names; applied in the same mode-agnostic overlay block. */
  overrides?: Record<string, string> | null;
  /** Raw CSS appended after the token block, auto-scoped under the overlay selector via
   *  native CSS nesting so it only applies when this theme is active. Escape hatch. */
  customCss?: string | null;
}

/** Allowed CSS custom-property key pattern for overlay token overrides. */
const SAFE_CSS_CUSTOM_PROP_KEY = /^--[A-Za-z0-9_-]+$/;

/** Allowed characters for a `themeId` interpolated into `[data-theme-overlay="..."]`. */
const UNSAFE_THEME_ID_CHARS = /[^A-Za-z0-9_.:-]/g;

/** Dangerous CSS constructs (checked after stripping comments and decoding CSS escapes). */
const DANGEROUS_CSS_VALUE_PATTERN = /(?:url\s*\(|image-set\s*\(|expression\s*\(|(?<![a-z0-9_-])-moz-binding\s*:|(?<![a-z0-9_-])behavior\s*:|@import\b|@font-face\b|@charset\b|@namespace\b|<\/style)/i;

/** Maximum valid Unicode scalar value (`U+10FFFF`) per Unicode Standard / CSS Syntax §4.3.7. */
const MAX_UNICODE_CODE_POINT = 0x10ffff; // Upper bound for String.fromCodePoint per CSS Syntax §4.3.7

/** Lookahead character window used when probing CSS-escaped vendor-prefixed at-rule names. */
const AT_RULE_PROBE_WINDOW = 64; // Sufficient for vendor prefix + CSS-escaped at-rule keyword (e.g. @-webkit-\66ont-face)

/**
 * Maximum hex digits in a single CSS Unicode escape sequence (`\XXXXXX` per CSS Syntax Level 3 §4.3.7).
 */
const MAX_CSS_HEX_ESCAPE_DIGITS = 6; // CSS Syntax Level 3 §4.3.7 specifies 1..6 hex digits per escape

/**
 * Decodes CSS backslash escape sequences (`\HHHHHH[ \t\r\n\f]?` and `\c`) and strips
 * `/* ... *\/` comments so escape-obfuscated tokens (e.g., `@\69mport`, `u\72l(...)`)
 * cannot bypass security checks.
 */
function decodeCssForInspection(input: string): string {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    // Strip CSS comments (replace with space so adjacent tokens cannot silently merge).
    if (input[i] === '/' && i + 1 < n && input[i + 1] === '*') {
      const close = input.indexOf('*/', i + 2);
      if (close === -1) {
        return out + ' ';
      }
      out += ' ';
      i = close + 2;
      continue;
    }
    if (input[i] === '\\' && i + 1 < n) {
      let hex = '';
      let j = i + 1;
      while (j < n && hex.length < MAX_CSS_HEX_ESCAPE_DIGITS && /[0-9a-fA-F]/.test(input[j])) {
        hex += input[j];
        j++;
      }
      if (hex.length > 0) {
        const cp = parseInt(hex, 16);
        if (cp > 0 && cp <= MAX_UNICODE_CODE_POINT) {
          out += String.fromCodePoint(cp);
        }
        // Per CSS Syntax §4.3.7, a single trailing whitespace (or CRLF) terminates the hex escape.
        if (j < n && input[j] === '\r' && j + 1 < n && input[j + 1] === '\n') {
          j += 2;
        } else if (j < n && /[ \t\r\n\f]/.test(input[j])) {
          j++;
        }
        i = j;
        continue;
      }
      // Single-character escape (e.g., `\i` -> `i`)
      if (input[i + 1] !== '\n' && input[i + 1] !== '\r' && input[i + 1] !== '\f') {
        out += input[i + 1];
        i += 2;
        continue;
      }
    }
    out += input[i];
    i++;
  }
  return out;
}

/** Sanitizes a theme ID for safe interpolation inside `[data-theme-overlay="..."]`. */
function sanitizeThemeId(themeId: string): string {
  const cleaned = String(themeId ?? '').replace(UNSAFE_THEME_ID_CHARS, '');
  return cleaned.length > 0 ? cleaned : 'default';
}

/** Returns true when a CSS custom-property value is safe against CSS breakout and remote fetches. */
function isSafeCssOverrideValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  // Block structural breakout characters, comments, newlines, NULs, and HTML close tags.
  if (/[;{}\r\n\0\\]/.test(trimmed) || trimmed.includes('/*') || trimmed.includes('*/')) {
    return false;
  }
  const decoded = decodeCssForInspection(trimmed);
  if (/[;{}\r\n\0]/.test(decoded) || DANGEROUS_CSS_VALUE_PATTERN.test(decoded)) {
    return false;
  }
  // Verify balanced single/double quotes and parentheses so a value cannot corrupt following rules.
  let quote: string | null = null;
  let parenDepth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth--;
      if (parenDepth < 0) return false;
    }
  }
  return quote === null && parenDepth === 0;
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
  const safeThemeId = sanitizeThemeId(themeId);
  const vars = { ...derived.overlayVars, ...(options.overrides ?? {}) };
  const body = Object.entries(vars)
    .filter(([k, v]) => SAFE_CSS_CUSTOM_PROP_KEY.test(k) && isSafeCssOverrideValue(v))
    .map(([k, v]) => `  ${k}: ${v.trim()};`)
    .join('\n');
  let css = `[data-theme-overlay="${safeThemeId}"] {\n${body}\n}\n`;
  const custom = (options.customCss ?? '').trim();
  if (custom) {
    const scopedCustom = EmitScopedCustomCss(`[data-theme-overlay="${safeThemeId}"]`, custom);
    if (scopedCustom) {
      css += '\n' + scopedCustom;
    }
  }
  return css;
}

/** @deprecated Use {@link EmitOverlayCss}. */
export function emitOverlayCss(themeId: string, derived: DerivedTheme, options: OverlayOptions = {}): string {
  return EmitOverlayCss(themeId, derived, options);
}

/**
 * Scope raw custom CSS under `selector`, hoisting only safe top-level at-rules
 * (`@keyframes`, `@property`) out of the wrapper — CSS nesting forbids them inside a
 * style rule, so nesting them would silently break animations/properties.
 *
 * Security hardening:
 * - Rejects CSS with unbalanced braces, unclosed quotes/comments, or `</style` (returns `''`
 *   so an attacker cannot break out of the scoping wrapper via an unmatched `}`).
 * - Decodes CSS backslash escapes before inspecting at-rules and property values so escaped
 *   `@\69mport`, `@\66ont-face`, `u\72l(...)`, or `ex\70ression(...)` cannot slip through.
 * - Strips `@import`, `@font-face`, `@charset`, and `@namespace` completely.
 * - Rejects any remaining stylesheet carrying external/unsafe `url(...)`, `image-set(...)`,
 *   `expression(...)`, `-moz-binding`, or `behavior:` constructs.
 */
export function EmitScopedCustomCss(selector: string, css: string): string {
  const trimmed = css.trim();
  if (!trimmed) return '';
  if (!hasBalancedCssStructure(trimmed)) {
    return '';
  }
  if (/<\/style/i.test(decodeCssForInspection(trimmed))) {
    return '';
  }
  const { hoisted, scoped } = splitAndSanitizeAtRules(trimmed);
  // Re-verify structural balance after stripping/hoisting so a malformed at-rule cannot leave an unmatched `}`.
  if (!hasBalancedCssStructure(scoped) || !hasBalancedCssStructure(hoisted)) {
    return '';
  }
  // After stripping forbidden at-rules, ensure no dangerous url()/expression()/escaped at-rules remain.
  const combinedDecoded = decodeCssForInspection(`${hoisted}\n${scoped}`);
  if (DANGEROUS_CSS_VALUE_PATTERN.test(combinedDecoded)) {
    return '';
  }
  let out = '';
  if (hoisted.trim()) out += `${hoisted.trim()}\n`;
  if (scoped.trim()) out += `${selector} {\n${scoped.trim()}\n}\n`;
  return out;
}

/** @deprecated Use {@link EmitScopedCustomCss}. */
export function emitScopedCustomCss(selector: string, css: string): string {
  return EmitScopedCustomCss(selector, css);
}

const HOIST_AT_RULE_DECODED = /^@(?:-webkit-|-moz-|-o-)?(?:keyframes|property)\b/i;
const STRIP_STATEMENT_AT_RULE_DECODED = /^@(?:-webkit-|-moz-|-o-)?(?:import|charset|namespace)\b/i;
const STRIP_BLOCK_AT_RULE_DECODED = /^@(?:-webkit-|-moz-|-o-)?font-face\b/i;

/**
 * Verifies that `css` has balanced `{`/`}` braces and no unclosed strings or comments.
 * Rejecting unbalanced braces prevents scope breakout (`} body { ... } {`) from `${selector} { ... }`.
 */
function hasBalancedCssStructure(css: string): boolean {
  let depth = 0;
  let i = 0;
  const n = css.length;
  let quote: string | null = null;
  while (i < n) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < n) {
        i += css[i + 1] === '\r' && i + 2 < n && css[i + 2] === '\n' ? 3 : 2;
        continue;
      }
      // CSS Syntax Level 3 §4.3.5: an unescaped newline inside a string produces <bad-string-token>
      // and terminates the string, which would let subsequent `}` tokens escape the overlay wrapper.
      if (ch === '\n' || ch === '\r' || ch === '\f') {
        return false;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close === -1) return false;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
    i++;
  }
  return quote === null && depth === 0;
}

/** Finds the end index (exclusive) of a CSS block starting at `{` (respecting strings/comments/escapes). */
function findMatchingBraceEnd(css: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  const n = css.length;
  let quote: string | null = null;
  while (i < n) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close === -1) return n;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return n;
}

/** Finds the end index (exclusive) of a statement at-rule ending at `;` (respecting strings/comments). */
function findStatementEnd(css: string, startIdx: number): number {
  let i = startIdx;
  const n = css.length;
  let quote: string | null = null;
  while (i < n) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close === -1) return n;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '{') return findMatchingBraceEnd(css, i);
    if (ch === ';') return i + 1;
    i++;
  }
  return n;
}

/** Finds the next `{` outside strings/comments starting at `startIdx`, stopping at `;` and returning `-1` if no block opens. */
function findNextOpenBrace(css: string, startIdx: number): number {
  let i = startIdx;
  const n = css.length;
  let quote: string | null = null;
  while (i < n) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < n) {
        i += css[i + 1] === '\r' && i + 2 < n && css[i + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      if (close === -1) return -1;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === ';') return -1;
    if (ch === '{') return i;
    i++;
  }
  return -1;
}

/** Separate safe top-level hoistable at-rules (`@keyframes`, `@property`), strip forbidden at-rules (including CSS-escaped forms), and keep scoped rules. */
function splitAndSanitizeAtRules(css: string): { hoisted: string; scoped: string } {
  const hoisted: string[] = [];
  let scoped = '';
  let i = 0;
  const n = css.length;
  let depth = 0;
  let quote: string | null = null;

  while (i < n) {
    const ch = css[i];
    if (quote) {
      scoped += ch;
      if (ch === '\\' && i + 1 < n) {
        if (css[i + 1] === '\r' && i + 2 < n && css[i + 2] === '\n') {
          scoped += css.slice(i + 1, i + 3);
          i += 3;
        } else {
          scoped += css[i + 1];
          i += 2;
        }
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && i + 1 < n && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      scoped += css.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      scoped += ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < n) {
      scoped += css.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
      scoped += ch;
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      scoped += ch;
      i++;
      continue;
    }
    if (ch === '@') {
      // Inspect the decoded at-rule keyword (up to next delimiter) so CSS escapes cannot bypass matching.
      const probe = decodeCssForInspection(css.slice(i, Math.min(n, i + AT_RULE_PROBE_WINDOW)));
      if (STRIP_STATEMENT_AT_RULE_DECODED.test(probe)) {
        i = findStatementEnd(css, i);
        continue;
      }
      if (STRIP_BLOCK_AT_RULE_DECODED.test(probe)) {
        const open = findNextOpenBrace(css, i);
        i = open === -1 ? findStatementEnd(css, i) : findMatchingBraceEnd(css, open);
        continue;
      }
      if (depth === 0 && HOIST_AT_RULE_DECODED.test(probe)) {
        const open = findNextOpenBrace(css, i);
        if (open === -1) {
          // Malformed semicolon-terminated or unclosed hoistable at-rule (e.g. `@keyframes x; body { ... }`):
          // strip the malformed statement instead of splicing a following rule into top-level `hoisted`.
          i = findStatementEnd(css, i);
          continue;
        }
        const end = findMatchingBraceEnd(css, open);
        hoisted.push(css.slice(i, end));
        i = end;
        continue;
      }
    }
    scoped += ch;
    i++;
  }
  return { hoisted: hoisted.join('\n'), scoped };
}
