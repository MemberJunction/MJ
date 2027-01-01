/**
 * @fileoverview Synchronizes a Theme with a linked `MJ: Brand Kits` snapshot (`Theme.BrandKitID`)
 * by resolving the Brand Kit through a registered resolver (such as `BrandKitEngine.Instance`)
 * and deriving deterministic `--mj-*` CSS token overrides, theme seeds, and logo overlays.
 * @module @memberjunction/theme-engine
 */

import { Derive, type DerivedTheme, EmitOverlayCss } from './derive.js';
import { EmitLogoOverlayCss, type ThemeLogos } from './logo.js';
import { MJ_DEFAULT_SEEDS, ResolveSeeds, type ThemeSeeds } from './seeds.js';

const BRAND_KIT_RESOLVER_KEY = Symbol.for('@memberjunction/theme-engine/BrandKitResolver');

// Caps imported WebTokens.BorderRadiusPx at 64px (4rem), matching ThemeEngine's largest radius ramp slot before pill fallback.
const MAX_BORDER_RADIUS_PX = 64;
const RADIUS_SCALE_SM = 0.5;
const RADIUS_SCALE_LG = 1.5;
const RADIUS_SCALE_XL = 2;
const RADIUS_SCALE_2XL = 3;
const PILL_RADIUS_CSS = '9999px';
const SQUARE_RADIUS_CSS = '0px';

const DENSITY_CONTROL_HEIGHTS: Readonly<Record<'compact' | 'comfortable' | 'spacious', string>> = {
  compact: '32px',
  comfortable: '40px',
  spacious: '48px',
};

const VALID_HEX_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const VALID_FONT_REGEX = /^[A-Za-z0-9 ,'"._-]{1,200}$/;
const SAFE_LOGO_URL_REGEX = /^(https?:\/\/|\/|data:image\/(png|jpeg|webp|svg\+xml);)/i;

/** Named color entry inside a BrandKit style palette. */
export interface BrandKitColorToken {
  Name: string;
  Value: string;
  Usage?: string;
}

/** Typography assignment entry inside a BrandKit style configuration. */
export interface BrandKitTypefaceToken {
  Role: string;
  FontFamily: string;
  FontAssetID?: string;
  Weight?: number;
  Notes?: string;
}

/** BrandKit visual style subset consumed by ThemeEngine. */
export interface BrandKitStyleSnapshot {
  Palette?: BrandKitColorToken[];
  Typography?: BrandKitTypefaceToken[];
}

/** BrandKit web presentation tokens consumed by ThemeEngine. */
export interface BrandKitWebTokensSnapshot {
  BorderRadiusPx?: number;
  ButtonStyle?: 'rounded' | 'pill' | 'square';
  Density?: 'compact' | 'comfortable' | 'spacious';
  LightMarkFileID?: string;
  DarkMarkFileID?: string;
  WordmarkFileID?: string;
  FaviconFileID?: string;
  LightMarkExternalURL?: string;
  DarkMarkExternalURL?: string;
  WordmarkExternalURL?: string;
  FaviconExternalURL?: string;
}

/** Frozen asset snapshot item emitted on a BrandKitVersion. */
export interface BrandKitAssetSnapshotEntry {
  AssetID: string;
  FileID?: string | null;
  ExternalURL?: string | null;
  Name: string;
  AssetType: string;
  IsPrimary: boolean;
  PublicURL?: string;
  AltText?: string;
}

/** Structural contract satisfied by `BrandKitEngine.Instance.ResolveBrandKit(...)`. */
export interface BrandKitResolvedSnapshot {
  BrandKit?: { ID: string; Name?: string };
  BrandKitVersion?: { ID: string; VersionNumber?: number } | null;
  IsPinnedVersion?: boolean;
  VersionNumber?: number | null;
  Configuration?: {
    Style?: BrandKitStyleSnapshot;
    WebTokens?: BrandKitWebTokensSnapshot;
  };
  Style?: BrandKitStyleSnapshot | null;
  WebTokens?: BrandKitWebTokensSnapshot | null;
  AssetSnapshot?: BrandKitAssetSnapshotEntry[];
}

/** Structural resolver contract enabling `@memberjunction/theme-engine` to call `BrandKitEngine` without a circular package dependency. */
export interface BrandKitResolver {
  ResolveBrandKit(options: {
    brandId?: string | null;
    brandKitId?: string | null;
    brandKitVersionId?: string | null;
  }): Promise<BrandKitResolvedSnapshot | null>;
}

/** Subset of `MJ: Themes` fields required to derive CSS tokens and BrandKit overrides. */
export interface ThemeBrandKitInput {
  ID?: string;
  Name?: string;
  Seeds: ThemeSeeds | string;
  Overrides?: Record<string, string> | string | null;
  CustomCSS?: string | null;
  BrandKitID?: string | null;
  LightMarkURL?: string | null;
  DarkMarkURL?: string | null;
  WordmarkURL?: string | null;
  MonochromeURL?: string | null;
}

/** Deterministic token overrides and seed updates extracted from a resolved BrandKit snapshot. */
export interface BrandKitThemeOverrides {
  seedsPatch: Partial<ThemeSeeds>;
  semanticOverrides: Record<string, string>;
  logos: ThemeLogos;
}

/** Options controlling `ThemeEngine.ResolveThemeWithBrandKit`. */
export interface ResolveThemeWithBrandKitOptions {
  /** Explicit resolver override (defaults to the registered global BrandKit resolver). */
  brandKitResolver?: BrandKitResolver | null;
  /** Optional pinned BrandKitVersion ID when resolving a version-pinned surface. */
  brandKitVersionId?: string | null;
  /** Overlay selector ID (defaults to `theme.ID ?? 'brand-theme'`). */
  overlayId?: string;
}

/** Full resolved theme payload including derived OKLCH ramps, deterministic BrandKit overrides, and emitted overlay CSS. */
export interface ResolvedThemeWithBrandKit {
  derived: DerivedTheme;
  seeds: ThemeSeeds;
  brandKitOverrides: Record<string, string>;
  overrides: Record<string, string>;
  logos: ThemeLogos;
  overlayCss: string;
  brandKit: BrandKitResolvedSnapshot | null;
}

type BrandKitResolverProvider = BrandKitResolver | (() => BrandKitResolver);

function sanitizeHex(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return VALID_HEX_REGEX.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

function sanitizeFont(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return VALID_FONT_REGEX.test(trimmed) ? trimmed : undefined;
}

function sanitizeLogoUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return SAFE_LOGO_URL_REGEX.test(trimmed) ? trimmed : undefined;
}

function sanitizeThemeSeedsObject(candidate: Partial<ThemeSeeds>): ThemeSeeds | null {
  const primary = sanitizeHex(candidate.primary);
  if (!primary) {
    return null;
  }
  const accent = sanitizeHex(candidate.accent);
  const tertiary = sanitizeHex(candidate.tertiary);
  const { accent: _rawAccent, tertiary: _rawTertiary, ...rest } = candidate;
  return {
    ...rest,
    primary,
    ...(accent ? { accent } : {}),
    ...(tertiary ? { tertiary } : {}),
  };
}

function parseThemeSeeds(raw: ThemeSeeds | string | null | undefined): ThemeSeeds {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const sanitized = sanitizeThemeSeedsObject(raw);
    if (sanitized) {
      return sanitized;
    }
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const sanitized = sanitizeThemeSeedsObject(parsed as Partial<ThemeSeeds>);
        if (sanitized) {
          return sanitized;
        }
      }
    } catch {
      // Fall back to MJ_DEFAULT_SEEDS on malformed JSON
    }
  }
  return { ...MJ_DEFAULT_SEEDS };
}

function parseOverridesMap(raw: Record<string, string> | string | null | undefined): Record<string, string> {
  if (!raw) {
    return {};
  }
  let record: unknown = raw;
  if (typeof raw === 'string') {
    try {
      record = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return {};
  }
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(record).sort(([a], [b]) => a.localeCompare(b))) {
    if (key.startsWith('--mj-') && typeof val === 'string' && val.trim().length > 0) {
      clean[key] = val.trim();
    }
  }
  return clean;
}

function sortRecordKeys(record: Record<string, string>): Record<string, string> {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = record[key];
  }
  return sorted;
}

function formatPx(value: number): string {
  return `${Math.round(value)}px`;
}

/**
 * Coordinates Theme seed derivation with `BrandKitEngine.ResolveBrandKit` so themes linked via
 * `Theme.BrandKitID` deterministically import palette, typography, shape, density, and logo
 * overrides while themes without `BrandKitID` behave identically to pure seed derivation.
 */
export class ThemeEngine {
  /**
   * Registers the process-wide `BrandKitResolver` (typically `BrandKitEngine.Instance` or a lazy accessor)
   * on `globalThis` so `ThemeEngine` can resolve `Theme.BrandKitID` without creating a circular package dependency.
   */
  public static RegisterBrandKitResolver(resolver: BrandKitResolverProvider): void {
    Reflect.set(globalThis, BRAND_KIT_RESOLVER_KEY, resolver);
  }

  /**
   * Clears the registered process-wide `BrandKitResolver`. Intended for isolated test teardown.
   */
  public static ClearBrandKitResolver(): void {
    Reflect.deleteProperty(globalThis, BRAND_KIT_RESOLVER_KEY);
  }

  /**
   * Returns the active process-wide `BrandKitResolver`, or `null` if none has been registered.
   */
  public static GetBrandKitResolver(): BrandKitResolver | null {
    const entry: unknown = Reflect.get(globalThis, BRAND_KIT_RESOLVER_KEY);
    if (!entry) {
      return null;
    }
    if (typeof entry === 'function') {
      const factory = entry as () => BrandKitResolver;
      return factory();
    }
    if (typeof entry === 'object' && 'ResolveBrandKit' in entry && typeof entry.ResolveBrandKit === 'function') {
      return entry as BrandKitResolver;
    }
    return null;
  }

  /**
   * Deterministically converts a resolved BrandKit snapshot (`Style`, `WebTokens`, `AssetSnapshot`)
   * into `ThemeSeeds` updates, semantic `--mj-*` CSS custom property overrides, and `ThemeLogos`.
   */
  public static DeriveBrandKitTokenOverrides(snapshot: BrandKitResolvedSnapshot): BrandKitThemeOverrides {
    const rawStyle = snapshot.Style ?? snapshot.Configuration?.Style ?? null;
    const style = rawStyle && typeof rawStyle === 'object' && !Array.isArray(rawStyle) ? rawStyle : null;
    const rawWebTokens = snapshot.WebTokens ?? snapshot.Configuration?.WebTokens ?? null;
    const webTokens = rawWebTokens && typeof rawWebTokens === 'object' && !Array.isArray(rawWebTokens) ? rawWebTokens : null;
    const assets = Array.isArray(snapshot.AssetSnapshot)
      ? snapshot.AssetSnapshot.filter(
          (item): item is BrandKitAssetSnapshotEntry => Boolean(item) && typeof item === 'object' && !Array.isArray(item),
        )
      : [];

    const seedsPatch: Partial<ThemeSeeds> = {};
    const overrides: Record<string, string> = {};

    if (style && Array.isArray(style.Palette)) {
      const paletteByRole = new Map<string, string>();
      for (const entry of style.Palette) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          continue;
        }
        const hex = sanitizeHex(entry.Value);
        const role = typeof entry.Name === 'string' ? entry.Name.trim().toLowerCase() : '';
        if (hex && role && !paletteByRole.has(role)) {
          paletteByRole.set(role, hex);
        }
      }

      const primary = paletteByRole.get('primary') ?? paletteByRole.get('brand');
      const accent = paletteByRole.get('accent');
      const tertiary = paletteByRole.get('tertiary');
      const secondary = paletteByRole.get('secondary');

      if (primary) {
        seedsPatch.primary = primary;
        overrides['--mj-brand-primary'] = primary;
      }
      if (accent) {
        seedsPatch.accent = accent;
        overrides['--mj-brand-accent'] = accent;
      }
      if (tertiary) {
        seedsPatch.tertiary = tertiary;
        overrides['--mj-brand-tertiary'] = tertiary;
      }
      if (secondary) {
        overrides['--mj-brand-secondary'] = secondary;
      }
    }

    if (style && Array.isArray(style.Typography)) {
      for (const typeface of style.Typography) {
        if (!typeface || typeof typeface !== 'object' || Array.isArray(typeface)) {
          continue;
        }
        const role = typeof typeface.Role === 'string' ? typeface.Role.trim().toLowerCase() : '';
        const font = sanitizeFont(typeface.FontFamily);
        if (!role || !font) {
          continue;
        }
        if (role === 'body' || role === 'base' || role === 'default') {
          seedsPatch.fontFamily = font;
          overrides['--mj-font-family'] = font;
        } else if (role === 'headline' || role === 'display' || role === 'heading') {
          seedsPatch.fontFamilyDisplay = font;
          overrides['--mj-font-family-display'] = font;
        } else if (role === 'monospace' || role === 'mono' || role === 'code') {
          seedsPatch.fontFamilyMono = font;
          overrides['--mj-font-family-mono'] = font;
        }
      }
    }

    if (webTokens) {
      if (typeof webTokens.BorderRadiusPx === 'number' && Number.isFinite(webTokens.BorderRadiusPx)) {
        const clamped = Math.max(0, Math.min(MAX_BORDER_RADIUS_PX, webTokens.BorderRadiusPx));
        seedsPatch.radius = clamped;
        overrides['--mj-radius-sm'] = formatPx(clamped * RADIUS_SCALE_SM);
        overrides['--mj-radius-md'] = formatPx(clamped);
        overrides['--mj-radius-lg'] = formatPx(clamped * RADIUS_SCALE_LG);
        overrides['--mj-radius-xl'] = formatPx(clamped * RADIUS_SCALE_XL);
        overrides['--mj-radius-2xl'] = formatPx(clamped * RADIUS_SCALE_2XL);
      }

      if (webTokens.ButtonStyle === 'pill') {
        overrides['--mj-radius-control'] = PILL_RADIUS_CSS;
      } else if (webTokens.ButtonStyle === 'square') {
        overrides['--mj-radius-control'] = SQUARE_RADIUS_CSS;
      } else if (webTokens.ButtonStyle === 'rounded') {
        overrides['--mj-radius-control'] = 'var(--mj-radius-md)';
      }

      if (webTokens.Density && webTokens.Density in DENSITY_CONTROL_HEIGHTS) {
        overrides['--mj-control-height-md'] = DENSITY_CONTROL_HEIGHTS[webTokens.Density];
      }
    }

    const logos: ThemeLogos = {};
    if (webTokens) {
      const lightExt = sanitizeLogoUrl(webTokens.LightMarkExternalURL);
      const darkExt = sanitizeLogoUrl(webTokens.DarkMarkExternalURL);
      const wordmarkExt = sanitizeLogoUrl(webTokens.WordmarkExternalURL);
      if (lightExt) logos.lightMarkURL = lightExt;
      if (darkExt) logos.darkMarkURL = darkExt;
      if (wordmarkExt) logos.wordmarkURL = wordmarkExt;
    }

    const orderedAssets = [...assets].sort((a, b) => {
      if (a.IsPrimary !== b.IsPrimary) {
        return a.IsPrimary ? -1 : 1;
      }
      return (a.Name ?? '').localeCompare(b.Name ?? '');
    });

    for (const asset of orderedAssets) {
      const url = sanitizeLogoUrl(asset.PublicURL) ?? sanitizeLogoUrl(asset.ExternalURL);
      if (!url) {
        continue;
      }
      const assetType = asset.AssetType?.trim().toLowerCase();
      if ((assetType === 'logomark' || assetType === 'logo') && !logos.lightMarkURL) {
        logos.lightMarkURL = url;
      } else if (assetType === 'logo' && !logos.wordmarkURL && logos.lightMarkURL !== url) {
        logos.wordmarkURL = url;
      }
    }

    return {
      seedsPatch,
      semanticOverrides: sortRecordKeys(overrides),
      logos,
    };
  }

  /**
   * Resolves a Theme's full derived contract and emitted overlay CSS. When `theme.BrandKitID` is
   * set and a `BrandKitResolver` is available, calls `ResolveBrandKit` and imports deterministic
   * BrandKit semantic token overrides underneath any explicit `theme.Overrides`. Themes lacking
   * `BrandKitID` are resolved purely from their `Seeds`, `Overrides`, `CustomCSS`, and logo URLs.
   */
  public static async ResolveThemeWithBrandKit(
    theme: ThemeBrandKitInput,
    options: ResolveThemeWithBrandKitOptions = {},
  ): Promise<ResolvedThemeWithBrandKit> {
    const baseSeeds = parseThemeSeeds(theme.Seeds);
    const explicitOverrides = parseOverridesMap(theme.Overrides);
    const themeLogos: ThemeLogos = {
      ...(sanitizeLogoUrl(theme.LightMarkURL) ? { lightMarkURL: sanitizeLogoUrl(theme.LightMarkURL) } : {}),
      ...(sanitizeLogoUrl(theme.DarkMarkURL) ? { darkMarkURL: sanitizeLogoUrl(theme.DarkMarkURL) } : {}),
      ...(sanitizeLogoUrl(theme.WordmarkURL) ? { wordmarkURL: sanitizeLogoUrl(theme.WordmarkURL) } : {}),
      ...(sanitizeLogoUrl(theme.MonochromeURL) ? { monochromeURL: sanitizeLogoUrl(theme.MonochromeURL) } : {}),
    };

    let brandKit: BrandKitResolvedSnapshot | null = null;
    let brandKitOverrides: Record<string, string> = {};
    let mergedSeeds: ThemeSeeds = baseSeeds;
    let mergedLogos: ThemeLogos = themeLogos;

    const brandKitId = typeof theme.BrandKitID === 'string' ? theme.BrandKitID.trim() : '';
    if (brandKitId.length > 0) {
      const resolver = options.brandKitResolver === undefined
        ? ThemeEngine.GetBrandKitResolver()
        : options.brandKitResolver;
      if (resolver) {
        brandKit = await resolver.ResolveBrandKit({
          brandKitId,
          brandKitVersionId: options.brandKitVersionId ?? undefined,
        });
        if (brandKit) {
          const derivedFromBrand = ThemeEngine.DeriveBrandKitTokenOverrides(brandKit);
          brandKitOverrides = derivedFromBrand.semanticOverrides;
          mergedSeeds = {
            ...baseSeeds,
            ...derivedFromBrand.seedsPatch,
          };
          mergedLogos = {
            ...derivedFromBrand.logos,
            ...themeLogos,
          };
        }
      }
    }

    const resolvedSeeds = ResolveSeeds(mergedSeeds);
    const derived = Derive(resolvedSeeds);
    const effectiveOverrides = sortRecordKeys({
      ...brandKitOverrides,
      ...explicitOverrides,
    });

    const overlayId = options.overlayId ?? theme.ID ?? 'brand-theme';
    const hasLogo = Boolean(
      mergedLogos.lightMarkURL ||
      mergedLogos.darkMarkURL ||
      mergedLogos.wordmarkURL ||
      mergedLogos.monochromeURL,
    );
    const overlayCss =
      EmitOverlayCss(overlayId, derived, {
        overrides: Object.keys(effectiveOverrides).length > 0 ? effectiveOverrides : null,
        customCss: theme.CustomCSS ?? null,
      }) + (hasLogo ? EmitLogoOverlayCss(overlayId, mergedLogos) : '');

    return {
      derived,
      seeds: mergedSeeds,
      brandKitOverrides,
      overrides: effectiveOverrides,
      logos: mergedLogos,
      overlayCss,
      brandKit,
    };
  }
}
