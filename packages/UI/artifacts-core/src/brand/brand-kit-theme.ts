/**
 * Pure L0 Brand Kit theme tokens, CSS value sanitization, and canonical MJ Slide theme presets.
 * Zero framework, zero DOM, zero MJ runtime dependencies.
 */

export type ArtifactBackgroundStyle = 'solid' | 'gradient' | 'mesh' | 'accent-strip';
export type ArtifactCardElevation = 'flat' | 'soft' | 'glass';

/**
 * Pure L0 Brand Kit visual identity tokens applicable across MJ Docs, MJ Sheets, and MJ Slides.
 */
export interface ArtifactBrandKitTokens {
    BrandName?: string;
    BrandKitID?: string;
    BrandKitVersionID?: string;
    PrimaryColor?: string;
    AccentColor?: string;
    BackgroundColor?: string;
    SurfaceColor?: string;
    TextColor?: string;
    MutedTextColor?: string;
    HeadingFont?: string;
    BodyFont?: string;
    LogoUrl?: string;
    LogoDataUri?: string;
    LegalFooterText?: string;
    BackgroundStyle?: ArtifactBackgroundStyle;
    CardRadiusPx?: number;
    CardElevation?: ArtifactCardElevation;
}

/** Canonical theme descriptor matching `@memberjunction/core-entities` `SlideDeckThemeSpec`. */
export interface ArtifactSlideThemeSpec {
    ThemeID: string;
    Name: string;
    PrimaryColor: string;
    AccentColor: string;
    BackgroundColor: string;
    SurfaceColor: string;
    TextColor: string;
    MutedTextColor: string;
    HeadingFont: string;
    BodyFont: string;
    BrandSeedSource?: string;
    SecondaryGradientColor?: string;
    BackgroundStyle?: ArtifactBackgroundStyle;
    CardRadiusPx?: number;
    CardElevation?: ArtifactCardElevation;
    BrandKitID?: string;
    BrandKitVersionID?: string;
    BrandName?: string;
    LogoAssetID?: string;
    LogoDataUri?: string;
}

const SAFE_COLOR_RE =
    /^(?:#[0-9a-fA-F]{3,8}|var\(--mj-[a-zA-Z0-9-]+(?:,\s*#[0-9a-fA-F]{3,8})?\)|(?:rgb|hsl)a?\([0-9.,\s%/+-]+\)|transparent|currentColor)$/;
const SAFE_FONT_RE = /^[a-zA-Z0-9\s,'"-]{1,120}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_HTTP_URL_RE = /^https:\/\/[^\s"'<>]+$/i;
const SAFE_RELATIVE_URL_RE = /^\/[^\s"'<>]*$/;

/** All CSS custom properties managed by {@link BuildBrandKitCssVariables}. */
export const BRAND_KIT_CSS_VAR_KEYS: readonly string[] = Object.freeze([
    '--mj-art-brand-primary',
    '--mj-art-brand-accent',
    '--mj-art-brand-bg',
    '--mj-art-brand-surface',
    '--mj-art-brand-text',
    '--mj-art-brand-muted',
    '--mj-art-heading-font',
    '--mj-art-body-font',
    '--mj-art-card-radius',
]);

/** Canonical L0 slide deck theme presets (defaulting to `--mj-*` tokens for theme-adaptive mode). */
export const ARTIFACT_SLIDE_THEME_PRESETS: ReadonlyArray<ArtifactSlideThemeSpec> = [
    {
        ThemeID: 'mj-semantic',
        Name: 'MemberJunction Semantic',
        PrimaryColor: 'var(--mj-brand-primary)',
        AccentColor: 'var(--mj-status-info)',
        BackgroundColor: 'var(--mj-bg-surface)',
        SurfaceColor: 'var(--mj-bg-surface-card)',
        TextColor: 'var(--mj-text-primary)',
        MutedTextColor: 'var(--mj-text-secondary)',
        HeadingFont: 'var(--mj-font-family)',
        BodyFont: 'var(--mj-font-family)',
        BackgroundStyle: 'accent-strip',
        CardRadiusPx: 12,
        CardElevation: 'soft',
    },
    {
        ThemeID: 'executive-navy',
        Name: 'Executive Navy',
        PrimaryColor: '#1d4ed8',
        AccentColor: '#0ea5e9',
        BackgroundColor: '#0f172a',
        SurfaceColor: '#1e293b',
        TextColor: '#f8fafc',
        MutedTextColor: '#94a3b8',
        HeadingFont: "'Inter', system-ui, sans-serif",
        BodyFont: "'Inter', system-ui, sans-serif",
        SecondaryGradientColor: '#1e3a8a',
        BackgroundStyle: 'gradient',
        CardRadiusPx: 14,
        CardElevation: 'glass',
    },
    {
        ThemeID: 'editorial-light',
        Name: 'Editorial Light',
        PrimaryColor: '#264faf',
        AccentColor: '#0f766e',
        BackgroundColor: '#ffffff',
        SurfaceColor: '#f8fafc',
        TextColor: '#0f172a',
        MutedTextColor: '#475569',
        HeadingFont: "'Georgia', serif",
        BodyFont: "'Inter', system-ui, sans-serif",
        BackgroundStyle: 'accent-strip',
        CardRadiusPx: 10,
        CardElevation: 'soft',
    },
];

/** Validates a CSS color or `--mj-*` custom property; falls back safely on untrusted input. */
export function SanitizeCssColor(raw: string | null | undefined, fallback: string): string {
    if (typeof raw !== 'string') {
        return fallback;
    }
    const trimmed = raw.trim();
    if (!trimmed || /[;{}()\\<>]/.test(trimmed.replace(/^(?:var|rgba?|hsla?)\([^()]*\)$/, ''))) {
        return fallback;
    }
    return SAFE_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

/** Validates a CSS font-family stack or `--mj-font-*` token; falls back safely on untrusted input. */
export function SanitizeCssFont(raw: string | null | undefined, fallback = 'var(--mj-font-family)'): string {
    if (typeof raw !== 'string') {
        return fallback;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return fallback;
    }
    if (/^var\(--mj-font-[a-zA-Z0-9-]+\)$/.test(trimmed)) {
        return trimmed;
    }
    if (/[;{}()<>\\]/.test(trimmed)) {
        return fallback;
    }
    return SAFE_FONT_RE.test(trimmed) ? trimmed : fallback;
}

/** Validates a safe raster data URI, relative path, or https URL for images and Brand Kit logos. */
export function SanitizeMediaUrl(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    if (SAFE_DATA_IMAGE_RE.test(trimmed) || SAFE_HTTP_URL_RE.test(trimmed) || SAFE_RELATIVE_URL_RE.test(trimmed)) {
        return trimmed;
    }
    return null;
}

/** Merges an optional Brand Kit override onto a Slide Deck theme specification. */
export function ResolveSlideTheme(
    deckTheme?: Partial<ArtifactSlideThemeSpec> | null,
    brandKit?: ArtifactBrandKitTokens | null,
): ArtifactSlideThemeSpec {
    const base = ARTIFACT_SLIDE_THEME_PRESETS[0];
    return {
        ThemeID: brandKit?.BrandKitID ? `brand-${brandKit.BrandKitID}` : deckTheme?.ThemeID ?? base.ThemeID,
        Name: brandKit?.BrandName ?? deckTheme?.Name ?? base.Name,
        PrimaryColor: SanitizeCssColor(brandKit?.PrimaryColor ?? deckTheme?.PrimaryColor, base.PrimaryColor),
        AccentColor: SanitizeCssColor(brandKit?.AccentColor ?? deckTheme?.AccentColor, base.AccentColor),
        BackgroundColor: SanitizeCssColor(brandKit?.BackgroundColor ?? deckTheme?.BackgroundColor, base.BackgroundColor),
        SurfaceColor: SanitizeCssColor(brandKit?.SurfaceColor ?? deckTheme?.SurfaceColor, base.SurfaceColor),
        TextColor: SanitizeCssColor(brandKit?.TextColor ?? deckTheme?.TextColor, base.TextColor),
        MutedTextColor: SanitizeCssColor(brandKit?.MutedTextColor ?? deckTheme?.MutedTextColor, base.MutedTextColor),
        HeadingFont: SanitizeCssFont(brandKit?.HeadingFont ?? deckTheme?.HeadingFont, base.HeadingFont),
        BodyFont: SanitizeCssFont(brandKit?.BodyFont ?? deckTheme?.BodyFont, base.BodyFont),
        SecondaryGradientColor: deckTheme?.SecondaryGradientColor
            ? SanitizeCssColor(deckTheme.SecondaryGradientColor, base.PrimaryColor)
            : undefined,
        BackgroundStyle: brandKit?.BackgroundStyle ?? deckTheme?.BackgroundStyle ?? base.BackgroundStyle,
        CardRadiusPx: clampRadius(brandKit?.CardRadiusPx ?? deckTheme?.CardRadiusPx ?? base.CardRadiusPx ?? 12),
        CardElevation: brandKit?.CardElevation ?? deckTheme?.CardElevation ?? base.CardElevation,
        BrandKitID: brandKit?.BrandKitID ?? deckTheme?.BrandKitID,
        BrandKitVersionID: brandKit?.BrandKitVersionID ?? deckTheme?.BrandKitVersionID,
        BrandName: brandKit?.BrandName ?? deckTheme?.BrandName,
        LogoAssetID: deckTheme?.LogoAssetID,
        LogoDataUri: SanitizeMediaUrl(brandKit?.LogoDataUri ?? deckTheme?.LogoDataUri) ?? undefined,
    };
}

/** Builds a safe CSS custom-property dictionary applied onto an artifact viewer root element. */
export function BuildBrandKitCssVariables(
    themeOrBrand: Partial<ArtifactSlideThemeSpec> | ArtifactBrandKitTokens | null | undefined,
): Record<string, string> {
    if (!themeOrBrand) {
        return {};
    }
    const vars: Record<string, string> = {};
    if (themeOrBrand.PrimaryColor) {
        vars['--mj-art-brand-primary'] = SanitizeCssColor(themeOrBrand.PrimaryColor, 'var(--mj-brand-primary)');
    }
    if (themeOrBrand.AccentColor) {
        vars['--mj-art-brand-accent'] = SanitizeCssColor(themeOrBrand.AccentColor, 'var(--mj-status-info)');
    }
    if (themeOrBrand.BackgroundColor) {
        vars['--mj-art-brand-bg'] = SanitizeCssColor(themeOrBrand.BackgroundColor, 'var(--mj-bg-surface)');
    }
    if (themeOrBrand.SurfaceColor) {
        vars['--mj-art-brand-surface'] = SanitizeCssColor(themeOrBrand.SurfaceColor, 'var(--mj-bg-surface-card)');
    }
    if (themeOrBrand.TextColor) {
        vars['--mj-art-brand-text'] = SanitizeCssColor(themeOrBrand.TextColor, 'var(--mj-text-primary)');
    }
    if (themeOrBrand.MutedTextColor) {
        vars['--mj-art-brand-muted'] = SanitizeCssColor(themeOrBrand.MutedTextColor, 'var(--mj-text-secondary)');
    }
    if (themeOrBrand.HeadingFont) {
        vars['--mj-art-heading-font'] = SanitizeCssFont(themeOrBrand.HeadingFont, 'var(--mj-font-family)');
    }
    if (themeOrBrand.BodyFont) {
        vars['--mj-art-body-font'] = SanitizeCssFont(themeOrBrand.BodyFont, 'var(--mj-font-family)');
    }
    if (typeof themeOrBrand.CardRadiusPx === 'number') {
        vars['--mj-art-card-radius'] = `${clampRadius(themeOrBrand.CardRadiusPx)}px`;
    }
    return vars;
}

function clampRadius(px: number): number {
    if (!Number.isFinite(px)) {
        return 12;
    }
    return Math.max(0, Math.min(32, Math.round(px)));
}
