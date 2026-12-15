/**
 * @fileoverview The brand "seed" set (org theming decision #2 / proposal 16.5):
 * a theme stores ~8 seeds, NOT tokens. The full --mj-* contract is derived from
 * these at load. A theme is a *brand*; light/dark is the user's mode layered under
 * it, so seeds carry no per-mode values.
 * @module @memberjunction/theme-engine
 */

/** The small set of brand inputs an org actually authors. Only `primary` is required. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ThemeSeeds {
  /** Primary brand hue anchor (hex). Placed at the brand-500 slot. */
  primary: string;
  /** Accent hue anchor (hex) — light highlights/emphasis. Defaults to `primary`. */
  accent?: string;
  /** Optional tertiary hue anchor (hex) — secondary actions/info. Defaults to `accent`. */
  tertiary?: string;
  /**
   * Neutral character (audit G2): OKLCH chroma of the mid-neutral, i.e. how much
   * brand hue bleeds into the gray stack. 0 = pure gray, ~0.08 = strongly tinted.
   * Default 0.037 reproduces MJ's slate neutrals.
   */
  neutralChroma?: number;
  /**
   * Vibrancy: global saturation multiplier for the brand/accent/tertiary ramps.
   * 1 = as-seeded; <1 muted, >1 punchier. Default 1.
   */
  vibrancy?: number;
  /** Shape: base corner radius in px, mapped to --mj-radius-md. Default 8. */
  radius?: number;
  /**
   * Depth (audit G3): elevation intensity 0..1 driving brand-tinted shadow
   * strength. 1 reproduces MJ's brand shadows. Default 1.
   */
  depth?: number;
  /** Type (audit G1): body font stack -> --mj-font-family. Default MJ Montserrat stack. */
  fontFamily?: string;
  /** Display / heading font stack -> --mj-font-family-display. Defaults to `fontFamily`. */
  fontFamilyDisplay?: string;
  /** Monospace font stack -> --mj-font-family-mono. */
  fontFamilyMono?: string;
  /**
   * Viz (audit G4): explicit categorical chart palette override. When omitted the
   * palette is derived by rotating hue around the brand.
   */
  vizPalette?: string[];
}

/** Seeds with every optional field resolved to its default. */
export type ResolvedSeeds = Required<Omit<ThemeSeeds, 'vizPalette'>> & Pick<ThemeSeeds, 'vizPalette'>;

const MJ_FONT = "'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MJ_FONT_MONO = "'JetBrains Mono', 'SF Mono', Consolas, 'Liberation Mono', Menlo, monospace";

/**
 * Legacy default font stack from before the Montserrat retoken. Saved `MJ: Themes` rows
 * that serialized `MJ_DEFAULT_SEEDS` verbatim without picking a custom font stored this
 * string; normalizing it to `MJ_FONT` upgrades persisted themes seamlessly at load.
 */
export const MJ_LEGACY_INTER_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

function normalizeDefaultFont(fontStack: string | undefined): string | undefined {
  const trimmed = fontStack?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === MJ_LEGACY_INTER_FONT || trimmed.replace(/"/g, "'") === MJ_LEGACY_INTER_FONT) {
    return MJ_FONT;
  }
  return fontStack;
}

/**
 * Seeds that, when derived, reproduce MJ's own default theme within tolerance.
 * Used as the fixture for the reproduction test and as the fallback theme.
 *
 * `fontFamilyDisplay` is intentionally omitted here so `{ ...MJ_DEFAULT_SEEDS, ...saved }`
 * never stamps Montserrat onto existing saved themes that only set a custom `fontFamily`:
 * `ResolveSeeds` falls back to `fontFamily`, so new themes using `MJ_DEFAULT_SEEDS` still
 * resolve both body and display fonts to Montserrat, while saved themes without an explicit
 * display font continue to match their body font across every load/save path.
 */
export const MJ_DEFAULT_SEEDS: ThemeSeeds = {
  primary: '#0076b6',
  accent: '#5cc0ed',
  tertiary: '#06b6d4',
  neutralChroma: 0.037,
  vibrancy: 1,
  radius: 8,
  depth: 1,
  fontFamily: MJ_FONT,
  fontFamilyMono: MJ_FONT_MONO,
};

/** Fill in seed defaults. */
export function ResolveSeeds(seeds: ThemeSeeds): ResolvedSeeds {
  const accent = seeds.accent ?? seeds.primary;
  const fontFamily = normalizeDefaultFont(seeds.fontFamily) ?? MJ_FONT;
  const fontFamilyDisplay = normalizeDefaultFont(seeds.fontFamilyDisplay) ?? fontFamily;
  return {
    primary: seeds.primary,
    accent,
    tertiary: seeds.tertiary ?? accent,
    neutralChroma: seeds.neutralChroma ?? 0.037,
    vibrancy: seeds.vibrancy ?? 1,
    radius: seeds.radius ?? 8,
    depth: seeds.depth ?? 1,
    fontFamily,
    fontFamilyDisplay,
    fontFamilyMono: seeds.fontFamilyMono ?? MJ_FONT_MONO,
    vizPalette: seeds.vizPalette,
  };
}

/** @deprecated Use {@link ResolveSeeds}. */
export function resolveSeeds(seeds: ThemeSeeds): ResolvedSeeds {
  return ResolveSeeds(seeds);
}

const SEED_HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
/** A font stack: names, quotes, commas, spaces, dashes, dots. Nothing that can end a CSS declaration. */
const SEED_FONT = /^[A-Za-z0-9 ,'"._-]{1,200}$/;

/**
 * Seeds from an untrusted source, reduced to what derivation can use safely: hex colors, finite numbers
 * clamped to sane ranges, and font stacks that cannot end the CSS declaration they are written into.
 * Anything else is dropped (the default takes its place); no usable `primary` means null.
 *
 * For a page that applies a theme before anyone signs in, where the seeds came over an unauthenticated
 * route: `derive` writes several of these values into CSS verbatim.
 */
export function SanitizeThemeSeeds(value: unknown): ThemeSeeds | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const hex = (x: unknown): string | undefined => (typeof x === 'string' && SEED_HEX.test(x) ? x : undefined);
  const num = (x: unknown, min: number, max: number): number | undefined =>
    (typeof x === 'number' && Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : undefined);
  const font = (x: unknown): string | undefined => (typeof x === 'string' && SEED_FONT.test(x) ? x : undefined);
  const primary = hex(v['primary']);
  if (!primary) return null;
  const out: ThemeSeeds = { primary };
  const set = <K extends keyof ThemeSeeds>(k: K, x: ThemeSeeds[K] | undefined): void => { if (x !== undefined) out[k] = x; };
  set('accent', hex(v['accent']));
  set('tertiary', hex(v['tertiary']));
  set('neutralChroma', num(v['neutralChroma'], 0, 0.4));
  set('vibrancy', num(v['vibrancy'], 0, 3));
  set('radius', num(v['radius'], 0, 64));
  set('depth', num(v['depth'], 0, 2));
  set('fontFamily', normalizeDefaultFont(font(v['fontFamily'])));
  set('fontFamilyDisplay', normalizeDefaultFont(font(v['fontFamilyDisplay'])));
  set('fontFamilyMono', font(v['fontFamilyMono']));
  if (Array.isArray(v['vizPalette'])) {
    const palette = v['vizPalette'].map(hex).filter((c): c is string => !!c).slice(0, 24);
    if (palette.length) out.vizPalette = palette;
  }
  return out;
}
