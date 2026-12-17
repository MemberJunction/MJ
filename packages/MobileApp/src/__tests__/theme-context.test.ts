import { describe, expect, it } from 'vitest';
import { Derive, MJ_DEFAULT_SEEDS } from '@memberjunction/theme-engine';
import {
    DeriveMobileTheme,
    ResolveEffectiveColorScheme,
} from '@/theme/ThemeContext';
import { BuildMobileComponentStyles } from '@/interactive/component-styles';
import { ResolveNativeButtonStyle, ResolveNativeEmptyStateStyle } from '@/interactive/rn-primitives';
import { HighlightCode } from '@/components/markdown/highlight';
import { ChartColorAt } from '@/components/charts/chart-spec';
import {
    BuildColorPaletteFromThemeTokens,
    BuildNativeTokenThemeFromTokens,
    ColorForAgent,
    Colors,
    ColorsDark,
} from '@/theme/tokens';

describe('ThemeEngine & Reactive Dark Mode (Slice 2B)', () => {
    it('resolves effective color scheme from appearance preference and OS scheme', () => {
        expect(ResolveEffectiveColorScheme('light', 'dark')).toBe('light');
        expect(ResolveEffectiveColorScheme('dark', 'light')).toBe('dark');
        expect(ResolveEffectiveColorScheme('system', 'dark')).toBe('dark');
        expect(ResolveEffectiveColorScheme('system', 'light')).toBe('light');
        expect(ResolveEffectiveColorScheme('system', null)).toBe('light');
    });

    it('derives distinct light and dark palettes via ThemeEngine.Derive(...)', () => {
        const light = DeriveMobileTheme('light');
        const dark = DeriveMobileTheme('dark');
        const expected = Derive(MJ_DEFAULT_SEEDS);

        expect(light.IsDark).toBe(false);
        expect(dark.IsDark).toBe(true);
        expect(light.Colors.bg).toBe(expected.tokens.light['--mj-bg-page']);
        expect(dark.Colors.bg).toBe(expected.tokens.dark['--mj-bg-page']);
        expect(light.Colors.bg).not.toBe(dark.Colors.bg);
        expect(light.Colors.surface).not.toBe(dark.Colors.surface);
        expect(light.Colors.ink).not.toBe(dark.Colors.ink);
        expect(light.ChatColors.composerBg).toBe(light.Colors.surface);
        expect(dark.ChatColors.composerBg).toBe(dark.Colors.surface);
        expect(dark.NativeTokens.BgSurface).toBe(expected.tokens.dark['--mj-bg-surface']);
    });

    it('re-derives brand primary and hover tokens when custom white-label seeds are passed', () => {
        const customLight = DeriveMobileTheme('light', { ...MJ_DEFAULT_SEEDS, primary: '#15803d' });
        const defaultLight = DeriveMobileTheme('light', MJ_DEFAULT_SEEDS);

        expect(customLight.Colors.brand).not.toBe(defaultLight.Colors.brand);
        expect(customLight.ChatColors.bubbleUserBg).toBe(customLight.Colors.brand);
        expect(ColorForAgent('Sage', customLight.Colors)).toBe(customLight.Colors.agentDefault);
    });

    it('falls back cleanly to static Colors / ColorsDark when token maps are partial', () => {
        const partialLight = BuildColorPaletteFromThemeTokens({}, 'light');
        const partialDark = BuildColorPaletteFromThemeTokens({}, 'dark');
        expect(partialLight.bg).toBe(Colors.bg);
        expect(partialDark.bg).toBe(ColorsDark.bg);

        const native = BuildNativeTokenThemeFromTokens({}, 'dark');
        expect(native.BgSurface).toBe(ColorsDark.surface);
    });

    describe('P1-1 dark mode propagation to interactive component styles, primitives, highlight & charts', () => {
        it('builds dark surface and text styles when dark theme tokens are active', () => {
            const dark = DeriveMobileTheme('dark');
            const styles = BuildMobileComponentStyles(null, dark.Derived.tokens.dark);
            expect(styles.colors.background).toBe(dark.Colors.bg);
            expect(styles.colors.text).toBe(dark.Colors.ink);
            expect(styles.colors.surface).toBe(dark.Colors.surface);
        });

        it('propagates dark NativeTokenTheme to RN primitives and dark MobileColorPalette to syntax highlight & charts', () => {
            const dark = DeriveMobileTheme('dark');
            const emptyStyle = ResolveNativeEmptyStateStyle({ Title: 'Empty' }, dark.NativeTokens);
            expect(emptyStyle.ContainerStyle.backgroundColor).toBe(dark.NativeTokens.BgSurfaceSunken);
            expect(emptyStyle.TitleColor).toBe(dark.NativeTokens.TextPrimary);

            const btnStyle = ResolveNativeButtonStyle({ Label: 'Save', Variant: 'primary' }, dark.NativeTokens);
            expect(btnStyle.ContainerStyle.backgroundColor).toBe(dark.NativeTokens.BorderSelected);
            expect(btnStyle.LabelStyle.color).toBe(dark.NativeTokens.BgSurface);

            const runs = HighlightCode('const x = 1;', 'ts', dark.Colors);
            expect(runs.some((r) => r.Color === dark.Colors.agentResearch)).toBe(true);
            expect(ChartColorAt(0, dark.Colors)).toBe(dark.Colors.brand);
        });
    });
});
