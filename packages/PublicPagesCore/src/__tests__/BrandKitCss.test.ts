import { describe, expect, it } from 'vitest';
import {
    ACCESSIBLE_DARK_FOREGROUND,
    ACCESSIBLE_LIGHT_FOREGROUND,
    CompileBrandKitCssVariables,
    ContrastRatio,
    DEFAULT_PAGE_PALETTE,
    FormatContrastRatio,
    IsBareHexColor,
    IsCssHexColor,
    NormalizeCssHexColor,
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
        expect(failing).toEqual(expect.arrayContaining(['Text on Background', 'Primary links on Background', 'Primary large text/UI on Background']));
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

describe('M1: ThemeTokenOverrides are merged before on-color derivation and the contrast audit', () => {
    it('derives an accessible on-primary from an overridden white primary and audits the effective colors', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': '#ffffff' } });
        expect(css.Variables['--mj-page-primary']).toBe('#ffffff');
        expect(css.Palette.Primary).toBe('#ffffff');
        expect(css.Variables['--mj-page-on-primary']).toBe(ACCESSIBLE_DARK_FOREGROUND);
        const onPrimary = css.Contrast.Checks.find((c) => c.Pair === 'On-primary on Primary');
        expect(onPrimary).toMatchObject({ Foreground: ACCESSIBLE_DARK_FOREGROUND, Background: '#ffffff', Passes: true });
        const primaryOnBg = css.Contrast.Checks.find((c) => c.Pair === 'Primary links on Background');
        expect(primaryOnBg).toMatchObject({ Foreground: '#ffffff', Background: '#ffffff', Ratio: 1, Passes: false });
        expect(css.Contrast.PassesAA).toBe(false);
        expect(css.Contrast.Warnings.some((w) => w.startsWith('Primary links on Background'))).toBe(true);
    });

    it('overrides a BrandKit palette color and keeps an explicit on-color override (audited)', () => {
        const css = CompileBrandKitCssVariables({
            Style: { Palette: [{ Name: 'Primary', Value: '#0b5fff' }] },
            ThemeTokenOverrides: { '--mj-page-primary': '#ffc94a', '--mj-page-on-accent': '#ffffff', '--mj-page-accent': '#000000' },
        });
        expect(css.Variables['--mj-page-on-primary']).toBe(ACCESSIBLE_DARK_FOREGROUND);
        expect(css.Variables['--mj-page-on-accent']).toBe(ACCESSIBLE_LIGHT_FOREGROUND);
        expect(css.Contrast.Checks.find((c) => c.Pair === 'On-accent on Accent')).toMatchObject({ Foreground: '#ffffff', Background: '#000000', Passes: true });
    });

    it('flags non-hex palette overrides as unverifiable instead of passing AA silently', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-text': 'var(--mj-brand-ink)' } });
        expect(css.Variables['--mj-page-text']).toBe('var(--mj-brand-ink)');
        expect(css.Contrast.PassesAA).toBe(false);
        expect(css.Contrast.Warnings.some((w) => w.includes('could not be verified'))).toBe(true);
    });
});

describe('R2 #13: unrounded WCAG classification, normal-size link threshold, and muted-on-surface audit', () => {
    const checkFor = (primary: string, pair: string) =>
        CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': primary } }).Contrast.Checks.find((c) => c.Pair === pair);

    it('returns the exact ratio and never rounds a failing ratio up to the threshold', () => {
        expect(ContrastRatio('#76767f', '#ffffff')).toBeCloseTo(4.498575, 6);
        expect(ContrastRatio('#76767f', '#ffffff')).toBeLessThan(4.5);
        expect(FormatContrastRatio(4.498575)).toBe('4.49');
        expect(FormatContrastRatio(4.5)).toBe('4.50');
        expect(FormatContrastRatio(21)).toBe('21.00');
    });

    it('fails #76767f primary links on white at 4.5:1 (4.498575 would round to a false 4.50 pass)', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': '#76767f' } });
        const links = css.Contrast.Checks.find((c) => c.Pair === 'Primary links on Background');
        expect(links).toMatchObject({ Required: 4.5, Usage: 'normal-text', RatioDisplay: '4.49', Passes: false });
        expect(links?.Ratio).toBeCloseTo(4.498575, 6);
        expect(css.Contrast.PassesAA).toBe(false);
        expect(css.Contrast.Warnings.some((w) => w.includes('Primary links on Background contrast 4.49:1'))).toBe(true);
    });

    it('fails #888888 primary for normal-size links overall even though it clears the 3:1 large-text/UI bar', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': '#888888' } });
        expect(checkFor('#888888', 'Primary links on Background')).toMatchObject({ Required: 4.5, Passes: false });
        expect(checkFor('#888888', 'Primary links on Surface')).toMatchObject({ Required: 4.5, Passes: false });
        const ui = checkFor('#888888', 'Primary large text/UI on Background');
        expect(ui).toMatchObject({ Required: 3, Usage: 'large-text-or-ui', Passes: true });
        expect(ui?.Ratio).toBeCloseTo(3.544886, 6);
        expect(css.Contrast.PassesAA).toBe(false);
    });

    it('audits muted text on the surface color, not just the background', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-text-muted': '#757575', '--mj-page-surface': '#eeeeee' } });
        expect(css.Contrast.Checks.find((c) => c.Pair === 'Muted text on Background')?.Passes).toBe(true);
        expect(css.Contrast.Checks.find((c) => c.Pair === 'Muted text on Surface')).toMatchObject({ Required: 4.5, Passes: false });
        expect(css.Contrast.PassesAA).toBe(false);
    });

    it('keeps the default palette passing every pair, including links and muted text on surface', () => {
        const checks = CompileBrandKitCssVariables().Contrast.Checks;
        expect(checks.map((c) => c.Pair)).toEqual(expect.arrayContaining(['Muted text on Surface', 'Primary links on Background', 'Primary links on Surface']));
        expect(checks.every((c) => c.Passes)).toBe(true);
    });
});

describe('R3 #13: the contrast audit only reads colors the emitted CSS actually renders', () => {
    const pair = (css: ReturnType<typeof CompileBrandKitCssVariables>, name: string) => css.Contrast.Checks.find((c) => c.Pair === name);

    it('classifies CSS hex syntax strictly: a leading # is required; 3/4/6/8 digits are valid', () => {
        for (const valid of ['#000', '#0000', '#000000', '#00000000', ' #ABCDEF ']) {
            expect(IsCssHexColor(valid)).toBe(true);
            expect(IsBareHexColor(valid)).toBe(false);
        }
        for (const bare of ['000', '000000', '00000000', 'ffc94a']) {
            expect(IsCssHexColor(bare)).toBe(false);
            expect(IsBareHexColor(bare)).toBe(true);
        }
        expect(NormalizeCssHexColor('000000')).toBeNull();
        expect(NormalizeCssHexColor('#000')).toBe('#000000');
        expect(NormalizeCssHexColor('#00000000')).toBeNull(); // alpha: valid CSS, but not auditable as an opaque color
        expect(NormalizeHexColor('000000')).toBe('#000000'); // BrandKit palette data is still read leniently and re-emitted with '#'
    });

    it('rejects a bare-hex primary override: not emitted, warned, and the audit uses the fallback', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': '000000' } });
        expect(css.CssText).not.toContain('000000');
        expect(css.Variables['--mj-page-primary']).toBe(DEFAULT_PAGE_PALETTE.Primary);
        expect(css.Palette.Primary).toBe(DEFAULT_PAGE_PALETTE.Primary);
        expect(css.Contrast.Warnings.some((w) => w.includes("'--mj-page-primary'") && w.includes("without a leading '#'"))).toBe(true);
        const links = pair(css, 'Primary links on Background');
        expect(links?.Foreground).toBe(DEFAULT_PAGE_PALETTE.Primary);
        expect(links?.Ratio).toBeCloseTo(ContrastRatio(DEFAULT_PAGE_PALETTE.Primary, DEFAULT_PAGE_PALETTE.Background), 9);
        expect(links?.Ratio).not.toBe(ContrastRatio('#000000', DEFAULT_PAGE_PALETTE.Background));
    });

    it('falls back to the BrandKit color (not the bare override) when a palette is supplied', () => {
        const css = CompileBrandKitCssVariables({ Style: { Palette: [{ Name: 'Primary', Value: '#0b5fff' }] }, ThemeTokenOverrides: { '--mj-page-primary': 'ffffff' } });
        expect(css.Variables['--mj-page-primary']).toBe('#0b5fff');
        expect(pair(css, 'Primary links on Background')?.Foreground).toBe('#0b5fff');
    });

    it('rejects a bare-hex on-color override and audits the derived accessible on-color instead', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-on-primary': '000' } });
        expect(css.Variables['--mj-page-on-primary']).toBe(PickAccessibleForeground(DEFAULT_PAGE_PALETTE.Primary));
        expect(css.CssText).not.toMatch(/--mj-page-on-primary: 000;/);
        expect(css.Contrast.Warnings.some((w) => w.includes("'--mj-page-on-primary'"))).toBe(true);
        expect(pair(css, 'On-primary on Primary')).toMatchObject({ Foreground: ACCESSIBLE_LIGHT_FOREGROUND, Passes: true });
    });

    it('passes valid #-prefixed overrides through to the CSS and audits them', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-primary': '#000000', '--mj-page-accent': '#000' } });
        expect(css.CssText).toContain('--mj-page-primary: #000000;');
        expect(css.CssText).toContain('--mj-page-accent: #000;');
        expect(css.Palette.Accent).toBe('#000000');
        expect(pair(css, 'Primary links on Background')).toMatchObject({ Foreground: '#000000', Ratio: 21, Passes: true });
        expect(css.Contrast.Warnings.some((w) => w.includes("without a leading '#'"))).toBe(false);
    });

    it('emits an 8-digit alpha hex override but reports it as unverifiable rather than auditing it as opaque', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-text': '#00000000' } });
        expect(css.CssText).toContain('--mj-page-text: #00000000;');
        expect(css.Contrast.PassesAA).toBe(false);
        expect(css.Contrast.Warnings.some((w) => w.includes("'--mj-page-text'") && w.includes('could not be verified'))).toBe(true);
    });

    it('scores an unparseable explicit on-color override as failing instead of reading it leniently', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-on-accent': 'var(--mj-brand-ink)' } });
        expect(css.CssText).toContain('--mj-page-on-accent: var(--mj-brand-ink);');
        expect(pair(css, 'On-accent on Accent')).toMatchObject({ Ratio: 1, Passes: false });
        expect(css.Contrast.PassesAA).toBe(false);
    });

    it('leaves bare numeric values alone on non-color tokens', () => {
        const css = CompileBrandKitCssVariables({ ThemeTokenOverrides: { '--mj-page-heading-weight': '600' } });
        expect(css.Variables['--mj-page-heading-weight']).toBe('600');
    });
});
