import { describe, expect, it } from 'vitest';
import {
    ACCESSIBLE_DARK_FOREGROUND,
    ACCESSIBLE_LIGHT_FOREGROUND,
    CompileBrandKitCssVariables,
    ContrastRatio,
    DEFAULT_PAGE_PALETTE,
    NormalizeHexColor,
    ParseHexColor,
    PickAccessibleForeground,
    RelativeLuminance,
    ResolvePagePalette,
} from '../index.js';

describe('WCAG 2.1 contrast math', () => {
    it('computes reference luminance and ratios', () => {
        expect(RelativeLuminance({ R: 255, G: 255, B: 255 })).toBeCloseTo(1, 5);
        expect(RelativeLuminance({ R: 0, G: 0, B: 0 })).toBe(0);
        expect(ContrastRatio('#000000', '#ffffff')).toBe(21);
        expect(ContrastRatio('#fff', '#fff')).toBe(1);
        expect(ContrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 1);
        expect(ContrastRatio('not-a-color', '#fff')).toBe(1);
    });

    it('parses and normalizes hex colors', () => {
        expect(ParseHexColor('#0af')).toEqual({ R: 0, G: 170, B: 255 });
        expect(NormalizeHexColor('#ABCDEF')).toBe('#abcdef');
        expect(ParseHexColor('red')).toBeNull();
        expect(ParseHexColor('#12345')).toBeNull();
    });

    it('chooses accessible on-colors automatically', () => {
        expect(PickAccessibleForeground('#1f5fbf')).toBe(ACCESSIBLE_LIGHT_FOREGROUND);
        expect(PickAccessibleForeground('#ffd400')).toBe(ACCESSIBLE_DARK_FOREGROUND);
        expect(ContrastRatio(PickAccessibleForeground('#ffd400'), '#ffd400')).toBeGreaterThanOrEqual(4.5);
    });
});

describe('CompileBrandKitCssVariables', () => {
    it('maps palette names and synonyms onto semantic roles', () => {
        const palette = ResolvePagePalette([
            { Name: 'Brand Primary', Value: '#0B5FFF' },
            { Name: 'Secondary', Value: '#C2410C' },
            { Name: 'Ink', Value: '#111827' },
            { Name: 'Canvas', Value: '#FFFFFF' },
            { Name: 'Primary', Value: '#000000' },
            { Name: 'Border', Value: 'not-hex' },
        ]);
        expect(palette.Primary).toBe('#0b5fff');
        expect(palette.Accent).toBe('#c2410c');
        expect(palette.Text).toBe('#111827');
        expect(palette.Border).toBe(DEFAULT_PAGE_PALETTE.Border);
    });

    it('compiles palette, typography, and web tokens into --mj-page-* variables', () => {
        const css = CompileBrandKitCssVariables({
            Style: { Palette: [{ Name: 'Primary', Value: '#0B5FFF' }], Typography: [{ Role: 'Headline', FontFamily: 'Fraunces' }, { Role: 'Body', FontFamily: 'Inter; } body { x' }] },
            WebTokens: { BorderRadiusPx: 500, ButtonStyle: 'pill', Density: 'spacious' },
        });
        expect(css.Variables['--mj-page-primary']).toBe('#0b5fff');
        expect(css.Variables['--mj-page-on-primary']).toBe('#ffffff');
        expect(css.Variables['--mj-page-font-heading']).toMatch(/^"Fraunces", system-ui/);
        expect(css.Variables['--mj-page-font-body']).toMatch(/^system-ui/);
        expect(css.Variables['--mj-page-radius']).toBe('64px');
        expect(css.Variables['--mj-page-button-radius']).toBe('999px');
        expect(css.Variables['--mj-page-section-spacing']).toBe('5rem');
        expect(css.CssText.startsWith(':root { --mj-page-primary: #0b5fff;')).toBe(true);
        expect(css.CssText).not.toMatch(/[<>{}]\s*body|;\s*}\s*body/);
    });

    it('remediates low-contrast on-colors and reports failing pairs', () => {
        const css = CompileBrandKitCssVariables({ Style: { Palette: [{ Name: 'Primary', Value: '#FFE066' }, { Name: 'Accent', Value: '#A3E635' }, { Name: 'Text', Value: '#BBBBBB' }] } });
        expect(css.Variables['--mj-page-on-primary']).toBe(ACCESSIBLE_DARK_FOREGROUND);
        expect(css.Variables['--mj-page-on-accent']).toBe(ACCESSIBLE_DARK_FOREGROUND);
        expect(css.Contrast.PassesAA).toBe(false);
        const failing = css.Contrast.Checks.filter((c) => !c.Passes).map((c) => c.Pair);
        expect(failing).toEqual(expect.arrayContaining(['Text on Background', 'Primary on Background (links/UI)']));
        expect(css.Contrast.Checks.find((c) => c.Pair === 'On-primary on Primary')?.Passes).toBe(true);
        expect(css.Contrast.Warnings.some((w) => w.includes('switched to #111111'))).toBe(true);
    });

    it('passes AA with the default palette', () => {
        expect(CompileBrandKitCssVariables().Contrast.PassesAA).toBe(true);
    });

    it('layers safe theme overrides last and rejects unsafe ones', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-radius': '2px', '--mj-page-bg': 'url(https://evil)', '--other': 'x' }, Selector: '.page; } body {' });
        expect(css.Variables['--mj-page-radius']).toBe('2px');
        expect(css.Variables['--mj-page-bg']).toBe(DEFAULT_PAGE_PALETTE.Background);
        expect(css.CssText.startsWith(':root {')).toBe(true);
        expect(css.Contrast.Warnings.filter((w) => w.includes('rejected'))).toHaveLength(2);
    });
});
