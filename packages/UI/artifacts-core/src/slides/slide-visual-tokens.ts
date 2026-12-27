import { ComputeWcagContrastRatio, ParseColorRgb, SanitizeBrandColorToken, SanitizeBrandFontStack,
    SanitizeBrandImageUrl, SanitizeRasterDataUri } from '../brand/brand-kit-theme.js';
import type { SlideDeckThemeSpec, SlideMasterSpec, SlideSpec, StandaloneHtmlDeckOptions } from './slide-deck-engine.js';
import { HasValidPngDataUri, MAX_STANDALONE_HTML_DATA_URI_CHARS } from './slide-deck-engine.js';

export type SlideSurfaceRole = 'light' | 'dark' | 'brand-hero' | 'tinted';
export type SlideMotif = 'accent-rail' | 'top-ribbon' | 'corner-glow' | 'editorial-rule' | 'minimal';
export interface ResolvedSlideTokens {
    Background: string;
    Surface: string;
    SurfaceMuted: string;
    Primary: string;
    Accent: string;
    AccentText: string;
    OnBackground: string;
    OnSurface: string;
    OnPrimary: string;
    OnAccent: string;
    MutedText: string;
    MetricInk: string;
    Positive: string;
    Warning: string;
    Rule: string;
    HeadingFont: string;
    BodyFont: string;
    BorderRadiusPx: number;
    ChartPalette: readonly string[];
    SurfaceRole: SlideSurfaceRole;
    IsDarkSurface: boolean;
    Motif: SlideMotif;
    LogoSource?: string;
    /** Subtle surface-matched backing plate applied only when a single-variant logo crosses light/dark surface polarity. */
    LogoBacking?: 'light' | 'dark';
}
type AssetOptions = Pick<StandaloneHtmlDeckOptions, 'StrictOffline' | 'EmbedAssetsAsDataUri'>;
export function ResolveSlideImage(raw: string | undefined, options: AssetOptions): string | undefined {
    const url = SanitizeBrandImageUrl(raw, MAX_STANDALONE_HTML_DATA_URI_CHARS);
    if (!url) return undefined;
    const map = options.EmbedAssetsAsDataUri;
    const mapped = map && ('get' in map && typeof map.get === 'function' ? map.get(url) :
        (map as Record<string, string>)[url]);
    return SanitizeRasterDataUri(SanitizeBrandImageUrl(mapped, MAX_STANDALONE_HTML_DATA_URI_CHARS))
        ?? (options.StrictOffline ? SanitizeRasterDataUri(url) : url);
}
function resolveLogo(
    theme: SlideDeckThemeSpec, master: SlideMasterSpec, dark: boolean, authoredDark: boolean, options: AssetOptions
): { Source?: string; Backing?: 'light' | 'dark' } {
    const valid = (raw: string | undefined) => {
        const url = ResolveSlideImage(raw, options);
        return url && (!/^data:image\/png;/i.test(url) || HasValidPngDataUri(url)) ? url : undefined;
    };
    const explicit = valid(dark ? theme.LogoVariants?.ForDarkSurface : theme.LogoVariants?.ForLightSurface);
    if (explicit) return { Source: explicit };
    for (const raw of [theme.LogoDataUri, master.LogoUrl]) {
        const url = valid(raw);
        if (url) {
            const backing = dark !== authoredDark ? (dark ? 'light' : 'dark') : undefined;
            return { Source: url, Backing: backing };
        }
    }
    return {};
}

function hex(channels: number[]): string {
    return '#' + channels.map(channel => Math.min(255, Math.max(0, Math.round(channel))).toString(16).padStart(2, '0')).join('');
}
// Resolve to opaque RGB before checking contrast, including CSS variable fallbacks.
function color(value: string, fallback: string): string {
    const css = SanitizeBrandColorToken(value, false);
    const rgb = css && ParseColorRgb(css);
    return rgb ? hex([rgb.R, rgb.G, rgb.B]) : fallback;
}
function mix(a: string, b: string, weight: number) {
    const x = ParseColorRgb(a)!;
    const y = ParseColorRgb(b)!;
    return hex([x.R + (y.R-x.R)*weight, x.G + (y.G-x.G)*weight, x.B + (y.B-x.B)*weight]);
}
function ratio(a: string, b: string) { return ComputeWcagContrastRatio(a,b) ?? 0; }
function darkSurface(bg: string) { return ratio(bg, '#ffffff') >= ratio(bg, '#000000'); }

/** Find the nearest readable tone in the preferred palette, checking both card and page backgrounds. */
function readable(backgrounds: string[], candidates: readonly string[], minimum: number): string {
    const inks = candidates.map(ink => color(ink, '')).filter(Boolean);
    const endpoint = darkSurface(backgrounds[0]) ? '#ffffff' : '#000000';
    for (let i = 0; i < 20; i++) {
        for (const ink of inks) {
            const shade = i ? mix(ink, endpoint, i/20) : ink;
            if (backgrounds.every(bg => ratio(bg, shade) >= minimum)) return shade;
        }
    }
    return endpoint;
}
export function SelectReadableInk(background: string, candidates: readonly string[], minimumRatio = 4.5): string {
    return readable([color(background, '#ffffff')], candidates, minimumRatio);
}

function surfaces(slide: SlideSpec, theme: SlideDeckThemeSpec, primary: string) {
    // A photograph can be white at every pixel, irrespective of the requested slide surface.
    if (slide.Layout === 'FullBleedImage') {
        return { role: 'dark' as const, dark: true, background: '#070b14', card: '#070b14', muted: '#070b14' };
    }
    const base = color(theme.BackgroundColor, '#ffffff');
    const authoredDark = darkSurface(base);
    const role = slide.Visual?.Surface ?? (slide.Layout === 'Title' ? 'brand-hero' :
        slide.Layout === 'SectionHeader' ? 'dark' :
        authoredDark ? 'dark' : 'light');
    const background = role === 'brand-hero' ? mix(primary, '#060f20', 0.64) :
        role === 'dark' ? (authoredDark ? base : mix(primary, '#081122', 0.82)) :
        role === 'tinted' ? mix(base, primary, 0.1) : authoredDark ? '#ffffff' : base;
    const dark = darkSurface(background);
    const surface = color(theme.SurfaceColor, background);
    // All three must accept the same high-contrast endpoint, even for inverted customer palettes.
    const card = darkSurface(surface) === dark && role !== 'brand-hero' ? surface : background;
    const tint = mix(card, primary, 0.07);
    return { role, dark, background, card, muted: darkSurface(tint) === dark ? tint : card };
}

export function ResolveSlideTokens(slide: SlideSpec, theme: SlideDeckThemeSpec, master: SlideMasterSpec, options: AssetOptions = {}): ResolvedSlideTokens {
    const primary = color(theme.PrimaryColor, '#4f46e5');
    const accent = color(theme.AccentColor, '#0277a5');
    const base = color(theme.BackgroundColor, '#ffffff');
    const authoredDark = darkSurface(base);
    const { role, dark, background, card, muted } = surfaces(slide, theme, primary);
    const logo = resolveLogo(theme, master, dark, authoredDark, options);
    // The header is the lightest possible composite (white image behind 72% dark scrim).
    const bleed = slide.Layout === 'FullBleedImage';
    const backgrounds = [background, card, muted];
    if (bleed) backgrounds.push(mix('#ffffff', background, 0.72));
    const ink = (candidate: string, minimum = 4.5) => readable(backgrounds, [candidate], minimum);
    const main = ink(primary, 3);
    const highlight = ink(accent, 3);
    const hero = slide.Layout === 'Title' || slide.Layout === 'SectionHeader';
    const text = ink((hero || bleed) && dark ? '#ffffff' : theme.TextColor);
    const rgb = ParseColorRgb(primary)!;
    const palette = [main, highlight, hex([rgb.G,rgb.B,rgb.R]), hex([rgb.B,rgb.R,rgb.G]),
        mix(primary, accent, 0.5), hex([255-rgb.R,255-rgb.G,255-rgb.B])];
    const chart = new Set<string>();
    for (const seed of palette) {
        let tone = ink(seed, 3);
        // Grayscale or identical brand seeds still need distinct series.
        for (let i = 1; chart.has(tone) && i <= palette.length; i++) {
            const gray = dark ? 255 - i*5 : i*5;
            tone = hex([gray, gray, gray]);
        }
        chart.add(tone);
    }
    return {
        Background: background, Surface: card, SurfaceMuted: muted, Primary: main, Accent: highlight, AccentText: ink(accent),
        OnBackground: text, OnSurface: text, OnPrimary: SelectReadableInk(main, [text]), OnAccent: SelectReadableInk(highlight, [text]),
        MutedText: ink((hero || bleed) && dark ? '#cdd6e5' : theme.MutedTextColor), MetricInk: ink(primary, 3), Rule: ink(theme.MutedTextColor, 3),
        Positive: ink('#08775d'), Warning: ink('#ad4d16'), ChartPalette: [...chart],
        HeadingFont: SanitizeBrandFontStack(theme.HeadingFont) ?? 'Inter, system-ui, sans-serif',
        BodyFont: SanitizeBrandFontStack(theme.BodyFont) ?? 'Inter, system-ui, sans-serif',
        BorderRadiusPx: Math.max(0, Math.min(32, Math.round(theme.CardRadiusPx ?? 14) || 0)),
        SurfaceRole: role, IsDarkSurface: dark, LogoSource: logo.Source, LogoBacking: logo.Backing,
        Motif: slide.Visual?.Motif ?? (hero ? 'corner-glow' : slide.Layout === 'Blank' ? 'minimal' : 'top-ribbon')
    };
}
