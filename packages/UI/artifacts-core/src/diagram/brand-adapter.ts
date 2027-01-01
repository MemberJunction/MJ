/**
 * Pure L0 Brand Kit adapter bridging `brand-kit-theme.ts` (`DeriveThemeFromBrandKit`,
 * sanitized colors/fonts, WCAG contrast) into `@memberjunction/diagram-core` themes
 * (`DiagramThemeBinding` and `DiagramResolvedTheme`) per §5.1.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import {
    ResolveDiagramExportTheme,
    type DiagramAppearance,
    type DiagramBrandThemeInput,
    type DiagramResolvedTheme,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';
import {
    ComputeWcagContrastRatio,
    DeriveThemeFromBrandKit,
    IsDarkColorValue,
    SanitizeBrandColorToken,
    SanitizeBrandFontStack,
    type BrandKitThemeInput,
    type DerivedBrandKitTheme,
} from '../brand/brand-kit-theme.js';

/** Minimum WCAG 2.1 AA contrast ratio for normal diagram text (§5.1). */
export const DIAGRAM_BRAND_TEXT_CONTRAST_MIN = 4.5; // WCAG 2.1 AA normal text requirement per §5.1.
/** Minimum WCAG 2.1 AA contrast ratio for graphical strokes and borders (§5.1). */
export const DIAGRAM_BRAND_GRAPHICAL_CONTRAST_MIN = 3.0; // WCAG 2.1 AA graphical object requirement per §5.1.

/** Result of adapting a Brand Kit snapshot to a Diagram theme binding and resolved palette. */
export interface AdaptedDiagramBrandTheme {
    ThemeBinding: DiagramThemeBinding;
    BrandThemeInput: DiagramBrandThemeInput;
    ResolvedTheme: DiagramResolvedTheme;
    TextContrastRatio: number | null;
    GraphicalContrastRatio: number | null;
}

/**
 * Converts a `DerivedBrandKitTheme` into the L0 structural `DiagramBrandThemeInput`
 * consumed by `ResolveDiagramExportTheme`, stripping CSS variables or unsafe tokens.
 */
export function MapDerivedBrandThemeToDiagramInput(
    derived: DerivedBrandKitTheme,
): DiagramBrandThemeInput {
    const primary = SanitizeBrandColorToken(derived.PrimaryColor, false);
    const accent = SanitizeBrandColorToken(derived.AccentColor, false);
    const background = SanitizeBrandColorToken(derived.BackgroundColor, false);
    const surface = SanitizeBrandColorToken(derived.SurfaceColor, false);
    const text = SanitizeBrandColorToken(derived.TextColor, false);
    const muted = SanitizeBrandColorToken(derived.MutedTextColor, false);
    const headingFont = SanitizeBrandFontStack(derived.HeadingFont);
    const bodyFont = SanitizeBrandFontStack(derived.BodyFont);

    return {
        ...(primary ? { PrimaryColor: primary } : {}),
        ...(accent ? { AccentColor: accent } : {}),
        ...(background ? { BackgroundColor: background } : {}),
        ...(surface ? { SurfaceColor: surface } : {}),
        ...(text ? { TextColor: text } : {}),
        ...(muted ? { MutedTextColor: muted } : {}),
        ...(headingFont ? { HeadingFont: headingFont } : {}),
        ...(bodyFont ? { BodyFont: bodyFont } : {}),
    };
}

/**
 * Derives a pinned, contrast-checked `DiagramThemeBinding` and concrete `DiagramResolvedTheme`
 * from a published Brand Kit snapshot and requested appearance (§5.1).
 */
export function AdaptBrandKitToDiagramTheme(
    brandKit: BrandKitThemeInput,
    options?: {
        Appearance?: 'system' | DiagramAppearance;
        SystemAppearance?: DiagramAppearance;
        ComputedTokens?: Readonly<Record<string, string>>;
    },
): AdaptedDiagramBrandTheme {
    const requestedAppearance = options?.Appearance ?? 'system';
    const effectiveColorMode: 'auto' | 'light' | 'dark' =
        requestedAppearance === 'light' || requestedAppearance === 'dark'
            ? requestedAppearance
            : (options?.SystemAppearance ?? 'auto');

    const derived = DeriveThemeFromBrandKit(brandKit, {
        ColorMode: effectiveColorMode,
    });
    const resolvedAppearance: DiagramAppearance =
        requestedAppearance === 'light' || requestedAppearance === 'dark'
            ? requestedAppearance
            : options?.SystemAppearance ?? (IsDarkColorValue(derived.BackgroundColor) ? 'dark' : 'light');

    const brandThemeInput = MapDerivedBrandThemeToDiagramInput(derived);
    const resolvedTheme = ResolveDiagramExportTheme({
        Appearance: resolvedAppearance,
        BrandTheme: brandThemeInput,
        ComputedTokens: options?.ComputedTokens,
        EnforceContrast: true,
    });

    const themeBinding: DiagramThemeBinding = {
        BrandKitID: brandKit.BrandKit.ID,
        ...(brandKit.BrandKitVersion?.ID ? { BrandKitVersionID: brandKit.BrandKitVersion.ID } : {}),
        Appearance: requestedAppearance,
        Tokens: {
            Background: resolvedTheme.Background,
            Surface: resolvedTheme.Surface,
            SurfaceCard: resolvedTheme.SurfaceCard,
            Border: resolvedTheme.Border,
            BorderStrong: resolvedTheme.BorderStrong,
            TextPrimary: resolvedTheme.TextPrimary,
            TextSecondary: resolvedTheme.TextSecondary,
            Accent: resolvedTheme.Accent,
            EdgeStroke: resolvedTheme.EdgeStroke,
        },
    };

    return {
        ThemeBinding: themeBinding,
        BrandThemeInput: brandThemeInput,
        ResolvedTheme: resolvedTheme,
        TextContrastRatio: ComputeWcagContrastRatio(resolvedTheme.TextPrimary, resolvedTheme.Surface),
        GraphicalContrastRatio: ComputeWcagContrastRatio(resolvedTheme.EdgeStroke, resolvedTheme.Background),
    };
}
