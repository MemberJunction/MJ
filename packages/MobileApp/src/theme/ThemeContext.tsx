/**
 * @fileoverview Reactive theme context for MJ Mobile backed by `@memberjunction/theme-engine`.
 *
 * Calls `Derive(...)` from `@memberjunction/theme-engine` to generate light and dark semantic
 * palettes from brand seeds (`MJ_DEFAULT_SEEDS` by default, swappable at runtime for white-label
 * brand kits), resolves the active color scheme from the user's `Appearance` preference + OS
 * `useColorScheme()`, and exposes reactive tokens to every screen and component.
 */

import {
    createContext,
    useCallback,
    useContext,
    useMemo,
    useState,
    type PropsWithChildren,
} from 'react';
import { useColorScheme } from 'react-native';
import { useMMKVString } from 'react-native-mmkv';
import {
    Derive,
    MJ_DEFAULT_SEEDS,
    type DerivedTheme,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';
import type { NativeTokenTheme } from '@memberjunction/ui-primitives-core/react-native';
import {
    DEFAULT_MOBILE_BRAND_DISPLAY_NAME,
    DEFAULT_MOBILE_BRAND_SLUG,
    PickMobileLogoUrl,
    ReadStampedMobileBrandConfig,
    ResolveEffectiveMobileSeeds,
    type StampedMobileBrandConfig,
} from '@/brand/runtime-brand-hydration';
import {
    CycleAppearance as cycleStoredAppearance,
    PrefKeys,
    PrefsStorage,
    SetAppearance as setStoredAppearance,
    type AppearanceMode,
} from '@/data/preferences';
import {
    BuildChatColorsFromPalette,
    BuildColorPaletteFromThemeTokens,
    BuildNativeTokenThemeFromTokens,
    type MobileChatColorPalette,
    type MobileColorPalette,
} from '@/theme/tokens';

/** Resolved effective color scheme (`'light'` or `'dark'`). */
export type ResolvedColorMode = 'light' | 'dark';

/** Complete derived mobile theme snapshot for one color mode. */
export interface ResolvedMobileTheme {
    readonly Mode: ResolvedColorMode;
    readonly IsDark: boolean;
    readonly Colors: MobileColorPalette;
    readonly ChatColors: MobileChatColorPalette;
    readonly NativeTokens: NativeTokenTheme;
    readonly Derived: DerivedTheme;
}

/** Brand identity update accepted by {@link MobileThemeContextValue.SetBrandIdentity}. */
export interface MobileBrandIdentityUpdate {
    readonly DisplayName?: string | null;
    readonly Slug?: string | null;
    readonly Logos?: ThemeLogos | null;
    readonly Seeds?: ThemeSeeds | null;
}

/** Reactive value published by {@link ThemeProvider} / {@link UseTheme}. */
export interface MobileThemeContextValue extends ResolvedMobileTheme {
    readonly Appearance: AppearanceMode;
    readonly BrandDisplayName: string;
    readonly BrandSlug: string;
    readonly BrandLogos: ThemeLogos;
    readonly ActiveLogoUrl: string | null;
    readonly SetAppearance: (mode: AppearanceMode) => void;
    readonly CycleAppearance: () => AppearanceMode;
    readonly SetThemeSeeds: (seeds: ThemeSeeds) => void;
    readonly SetBrandIdentity: (identity: MobileBrandIdentityUpdate) => void;
}

/**
 * Resolves the effective `'light' | 'dark'` mode from the user's persisted
 * appearance preference and the OS color scheme.
 */
export function ResolveEffectiveColorScheme(
    appearance: AppearanceMode,
    systemScheme: string | null | undefined,
): ResolvedColorMode {
    if (appearance === 'dark') return 'dark';
    if (appearance === 'light') return 'light';
    return systemScheme === 'dark' ? 'dark' : 'light';
}

/**
 * Pure helper that derives a complete {@link ResolvedMobileTheme} for `mode` via
 * `@memberjunction/theme-engine`'s `Derive(...)`.
 */
export function DeriveMobileTheme(
    mode: ResolvedColorMode,
    seeds: ThemeSeeds = MJ_DEFAULT_SEEDS,
    preDerived?: DerivedTheme,
): ResolvedMobileTheme {
    const derived = preDerived ?? Derive(seeds);
    const tokenMap = mode === 'dark' ? derived.tokens.dark : derived.tokens.light;
    const colors = BuildColorPaletteFromThemeTokens(tokenMap, mode);
    const chatColors = BuildChatColorsFromPalette(colors);
    const nativeTokens = BuildNativeTokenThemeFromTokens(tokenMap, mode);
    return {
        Mode: mode,
        IsDark: mode === 'dark',
        Colors: colors,
        ChatColors: chatColors,
        NativeTokens: nativeTokens,
        Derived: derived,
    };
}

const DEFAULT_LIGHT_THEME = DeriveMobileTheme('light', MJ_DEFAULT_SEEDS);
let mountedMobileThemeSnapshot: ResolvedMobileTheme | null = null;

/**
 * Returns the live {@link ResolvedMobileTheme} published by a mounted {@link ThemeProvider},
 * or `null` when running outside a mounted provider (e.g., pure-Node unit tests).
 */
export function GetMountedMobileTheme(): ResolvedMobileTheme | null {
    return mountedMobileThemeSnapshot;
}

/**
 * Returns the most recently derived {@link ResolvedMobileTheme} published by {@link ThemeProvider}
 * (defaults to light `MJ_DEFAULT_SEEDS` before mount or in pure Node unit tests).
 */
export function GetActiveMobileTheme(): ResolvedMobileTheme {
    return mountedMobileThemeSnapshot ?? DEFAULT_LIGHT_THEME;
}

const FALLBACK_CONTEXT_VALUE: MobileThemeContextValue = {
    ...DEFAULT_LIGHT_THEME,
    Appearance: 'system',
    BrandDisplayName: DEFAULT_MOBILE_BRAND_DISPLAY_NAME,
    BrandSlug: DEFAULT_MOBILE_BRAND_SLUG,
    BrandLogos: {},
    ActiveLogoUrl: null,
    SetAppearance: (mode: AppearanceMode) => {
        setStoredAppearance(mode);
    },
    CycleAppearance: () => cycleStoredAppearance(),
    SetThemeSeeds: () => undefined,
    SetBrandIdentity: () => undefined,
};

const ThemeContext = createContext<MobileThemeContextValue>(FALLBACK_CONTEXT_VALUE);

/** Props for {@link ThemeProvider}. */
export type ThemeProviderProps = PropsWithChildren<{
    readonly InitialSeeds?: ThemeSeeds;
    readonly InitialBrand?: StampedMobileBrandConfig;
}>;

/**
 * Root theme provider. Observes OS `useColorScheme()` and the reactive MMKV
 * `appearance` preference, derives light & dark palettes via `ThemeEngine.Derive(...)`,
 * and publishes them through {@link UseTheme}.
 */
export function ThemeProvider({ InitialSeeds, InitialBrand, children }: ThemeProviderProps) {
    const systemScheme = useColorScheme();
    const [appearanceRaw] = useMMKVString(PrefKeys.appearance, PrefsStorage);
    const stampedBrand = useMemo(
        () => InitialBrand ?? ReadStampedMobileBrandConfig(),
        [InitialBrand],
    );
    const [seeds, setSeeds] = useState<ThemeSeeds>(
        () => InitialSeeds ?? ResolveEffectiveMobileSeeds(null, stampedBrand.ThemeFallback).Seeds,
    );
    const [brandDisplayName, setBrandDisplayName] = useState<string>(stampedBrand.DisplayName);
    const [brandSlug, setBrandSlug] = useState<string>(stampedBrand.Slug);
    const [brandLogos, setBrandLogos] = useState<ThemeLogos>(stampedBrand.Logos);

    const appearance: AppearanceMode =
        appearanceRaw === 'light' || appearanceRaw === 'dark' || appearanceRaw === 'system'
            ? appearanceRaw
            : 'system';

    const derived = useMemo(() => Derive(seeds), [seeds]);
    const effectiveMode = ResolveEffectiveColorScheme(appearance, systemScheme);

    const handleSetAppearance = useCallback((mode: AppearanceMode) => {
        setStoredAppearance(mode);
    }, []);

    const handleCycleAppearance = useCallback(() => cycleStoredAppearance(), []);

    const handleSetBrandIdentity = useCallback((identity: MobileBrandIdentityUpdate) => {
        if (identity.Seeds?.primary) {
            setSeeds(identity.Seeds);
        }
        if (typeof identity.DisplayName === 'string' && identity.DisplayName.trim().length > 0) {
            setBrandDisplayName(identity.DisplayName.trim());
        }
        if (typeof identity.Slug === 'string' && identity.Slug.trim().length > 0) {
            setBrandSlug(identity.Slug.trim().toLowerCase());
        }
        if (identity.Logos !== undefined && identity.Logos !== null) {
            setBrandLogos(identity.Logos);
        }
    }, []);

    const value = useMemo<MobileThemeContextValue>(() => {
        const resolved = DeriveMobileTheme(effectiveMode, seeds, derived);
        mountedMobileThemeSnapshot = resolved;
        return {
            ...resolved,
            Appearance: appearance,
            BrandDisplayName: brandDisplayName,
            BrandSlug: brandSlug,
            BrandLogos: brandLogos,
            ActiveLogoUrl: PickMobileLogoUrl(brandLogos, resolved.IsDark),
            SetAppearance: handleSetAppearance,
            CycleAppearance: handleCycleAppearance,
            SetThemeSeeds: setSeeds,
            SetBrandIdentity: handleSetBrandIdentity,
        };
    }, [
        effectiveMode,
        seeds,
        derived,
        appearance,
        brandDisplayName,
        brandSlug,
        brandLogos,
        handleSetAppearance,
        handleCycleAppearance,
        handleSetBrandIdentity,
    ]);

    return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** Access the reactive ThemeEngine-backed mobile theme context. */
export function UseTheme(): MobileThemeContextValue {
    try {
        return useContext(ThemeContext);
    } catch {
        // Pure-Node unit tests sometimes invoke function components directly outside a React render.
        return { ...GetActiveMobileTheme(), ...FALLBACK_CONTEXT_VALUE, ...GetActiveMobileTheme() };
    }
}

/** @deprecated Use {@link UseTheme}. */
export function useTheme(): MobileThemeContextValue {
    return UseTheme();
}

/**
 * Memoizes a `StyleSheet` factory against the active reactive theme palettes so
 * styles recompute cleanly whenever light/dark mode or brand seeds change.
 */
export function UseThemedStyles<T>(
    factory: (colors: MobileColorPalette, chatColors: MobileChatColorPalette) => T,
): T {
    try {
        const { Colors: colors, ChatColors: chatColors } = useContext(ThemeContext);
        return useMemo(() => factory(colors, chatColors), [factory, colors, chatColors]);
    } catch {
        // Pure-Node unit tests sometimes invoke function components directly outside a React render.
        const active = GetActiveMobileTheme();
        return factory(active.Colors, active.ChatColors);
    }
}

/** @deprecated Use {@link UseThemedStyles}. */
export function useThemedStyles<T>(
    factory: (colors: MobileColorPalette, chatColors: MobileChatColorPalette) => T,
): T {
    return UseThemedStyles(factory);
}
