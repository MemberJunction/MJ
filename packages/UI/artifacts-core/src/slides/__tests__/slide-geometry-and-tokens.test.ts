import { describe, it, expect } from 'vitest';
import { SlideDeckEngine, SLIDE_LAYOUT_CATALOG, SLIDE_DECK_THEME_PRESETS } from '../slide-deck-engine.js';
import { ComputeMetricFrames, ComputeSlideGeometry, GetSlideLogicalPage, LogicalPxToEmu, LogicalPxToHundredthsPt } from '../slide-geometry.js';
import { SelectReadableInk, ResolveSlideTokens } from '../slide-visual-tokens.js';
import { BuildSlideRenderPlan, RenderSlideSceneHtml, BuildSlideSceneStyles } from '../slide-scene-renderer.js';
import { ComputeWcagContrastRatio } from '../../brand/brand-kit-theme.js';

const engine = new SlideDeckEngine();
const deck = engine.CreateDefaultDeck();

describe('Shared logical canvas', () => {
    it('converts CSS pixels to exact Office units', () => {
        expect(LogicalPxToEmu(1)).toBe(9525);
        expect(LogicalPxToEmu(1280)).toBe(12192000);
        expect(LogicalPxToHundredthsPt(56)).toBe(4200);
        expect(SLIDE_LAYOUT_CATALOG).toHaveLength(16);
    });

    it('keeps the KPI text frames at the same offsets in the scene and Office exports', () => {
        const frames = ComputeMetricFrames('KpiStrip', { X: 88, Y: 248, Width: 320, Height: 312 }, 3);
        expect([frames.Label.Y, frames.Value.Y, frames.Delta.Y, frames.Narrative.Y]).toEqual([252, 302, 398, 462]);
        expect(frames.Narrative.Y + frames.Narrative.Height).toBe(560);
    });

    for (const aspect of ['16:9', '4:3'] as const) {
        it.each(SLIDE_LAYOUT_CATALOG)(`${aspect} $Kind stays on the page with non-overlapping regions`, ({ Kind }) => {
            const slide = engine.CreateSlide(Kind);
            for (const extra of [0, 1, 4]) {
                for (let i = 0; i < extra; i++) slide.Regions.push({ ...slide.Regions[0], RegionID: `slot-${i}-${extra}` });
                const g = ComputeSlideGeometry(slide, aspect);
                expect(g.Canvas).toMatchObject(GetSlideLogicalPage(aspect));
                expect(g.Regions).toHaveLength(slide.Regions.length);
                g.Regions.forEach(({ Bounds: b, ContentBounds: c }, index) => {
                    expect(Math.min(b.X, b.Y, c.X - b.X, c.Y - b.Y)).toBeGreaterThanOrEqual(0);
                    expect(Math.min(c.Width, c.Height)).toBeGreaterThan(0);
                    expect(b.X + b.Width).toBeLessThanOrEqual(g.Canvas.Width + 0.001);
                    expect(b.Y + b.Height).toBeLessThanOrEqual(g.Canvas.Height + 0.001);
                    for (const { Bounds: a } of g.Regions.slice(0,index)) {
                        expect(a.X + a.Width <= b.X || b.X + b.Width <= a.X ||
                            a.Y + a.Height <= b.Y || b.Y + b.Height <= a.Y).toBe(true);
                    }
                });
            }
            const plan = BuildSlideRenderPlan(slide, { ...deck, AspectRatio: aspect });
            for (const mode of ['thumbnail','print','offline','present','preview'] as const) {
                const html = RenderSlideSceneHtml(plan, { Mode: mode });
                expect(html).toContain(`data-layout="${Kind}"`);
                expect(html).not.toMatch(/contenteditable|data-testid|onclick|Brand Kit|fa-layer-group|Primary Content/i);
            }
        });
    }
    it('reclaims one heading line and the absent subtitle, and plans a 60/40 visual', () => {
        const slide = engine.CreateSlide('ChartAndText');
        slide.Subtitle = 'Evidence';
        expect(ComputeSlideGeometry(slide, '16:9', { SingleLineHeadline: false }).Regions[0].Bounds)
            .toEqual({ X: 64, Y: 208, Width: 676.8, Height: 424 });
        slide.Subtitle = '';
        expect(ComputeSlideGeometry(slide, '16:9').Regions[0].Bounds.Y).toBe(136);
    });
    it('uses precise node centers, 4:3 KPI wrapping and dedicated axes', () => {
        const slide = engine.CreateSlide('Timeline');
        for (const centers of [[248,640,1032],[199,493,787,1081]]) {
            const g = ComputeSlideGeometry(slide,'16:9');
            expect(g.Decorations.filter(d => d.Kind === 'timeline-node').map(d => d.Bounds.X+22)).toEqual(centers);
            expect(g.Decorations.some(d => d.Kind === 'timeline-track')).toBe(true);
            slide.Regions.push({ ...slide.Regions[0], RegionID: 'extra' });
        }
        slide.Regions.length = 4;
        const kpis = ComputeSlideGeometry({ ...slide, Layout:'KpiStrip' }, '4:3').Regions;
        expect(kpis[2].Bounds.X).toBe(kpis[0].Bounds.X);
        expect(kpis[2].Bounds.Y).toBeGreaterThan(kpis[1].Bounds.Y);
        const matrix = ComputeSlideGeometry({ ...slide, Layout:'Quadrant' }, '16:9');
        expect(matrix.HorizontalAxis?.Y).toBe(608);
        expect(matrix.VerticalAxis?.X).toBe(64);
    });
});

describe('Editorial colors', () => {
    it.each(SLIDE_DECK_THEME_PRESETS)('$Name has readable text, accent and chart series', theme => {
        expect(SLIDE_DECK_THEME_PRESETS).toHaveLength(8);
        expect(ComputeWcagContrastRatio(theme.TextColor, theme.SurfaceColor)).toBeGreaterThanOrEqual(4.5);
        expect(ComputeWcagContrastRatio(theme.AccentColor, theme.SurfaceColor)).toBeGreaterThanOrEqual(3);
        for (const slide of deck.Slides) {
            const tokens = ResolveSlideTokens(slide, theme, deck.Master);
            expect(new Set(tokens.ChartPalette).size).toBe(6);
            for (const bg of [tokens.Background, tokens.Surface, tokens.SurfaceMuted]) {
                for (const normal of [tokens.OnBackground,tokens.OnSurface,tokens.AccentText,tokens.MutedText,tokens.Warning,tokens.Positive])
                    expect(ComputeWcagContrastRatio(normal, bg)).toBeGreaterThanOrEqual(4.5);
                for (const large of [tokens.Accent,tokens.Primary,tokens.MetricInk,...tokens.ChartPalette])
                    expect(ComputeWcagContrastRatio(large,bg)).toBeGreaterThanOrEqual(3);
            }
        }
    });
    it('recovers from indistinguishable ink and selects a safe surface logo', () => {
        for (const bg of ['#777777','#ffffff','#111111']) {
            expect(ComputeWcagContrastRatio(bg,SelectReadableInk(bg,[bg]))).toBeGreaterThanOrEqual(4.5);
        }
        const theme = { ...deck.Theme, LogoVariants: { ForDarkSurface: '/white.png', ForLightSurface: '/navy.png' } };
        const cover = ResolveSlideTokens(deck.Slides[0],theme,deck.Master);
        expect(cover.SurfaceRole).toBe('brand-hero');
        expect(cover.LogoSource).toBe('/white.png');
        expect(ResolveSlideTokens(deck.Slides[1],theme,deck.Master).LogoSource).toBe('/navy.png');
        expect(ResolveSlideTokens(deck.Slides[1],theme,deck.Master,{ StrictOffline:true }).LogoSource).toBeUndefined();
        theme.LogoVariants.ForDarkSurface='javascript:bad()';
        expect(ResolveSlideTokens(deck.Slides[0],theme,deck.Master).LogoSource).toBeUndefined();
    });

    it('adds a subtle logo backing plate only when a single-variant logo crosses light/dark surface polarity', () => {
        const lightTheme = { ...deck.Theme, BackgroundColor: '#FFFFFF', LogoDataUri: '/icf-navy.png', LogoVariants: undefined };
        const darkCover = ResolveSlideTokens(deck.Slides[0], lightTheme, deck.Master);
        const lightContent = ResolveSlideTokens(deck.Slides[1], lightTheme, deck.Master);
        expect(darkCover.IsDarkSurface).toBe(true);
        expect(darkCover.LogoBacking).toBe('light');
        expect(lightContent.IsDarkSurface).toBe(false);
        expect(lightContent.LogoBacking).toBeUndefined();
        expect(RenderSlideSceneHtml(BuildSlideRenderPlan(deck.Slides[0], { ...deck, Theme: lightTheme })))
            .toContain('mj-logo-plate mj-logo-plate-light');

        // Dark-theme default logos (e.g. white text on dark navy) must not receive a box on dark covers.
        const darkTheme = { ...deck.Theme, BackgroundColor: '#0E1A2B', LogoDataUri: '/icf-white.png', LogoVariants: undefined };
        expect(ResolveSlideTokens(deck.Slides[0], darkTheme, deck.Master).LogoBacking).toBeUndefined();
        const explicitLight = { ...deck.Slides[1], Visual: { Surface: 'light' as const } };
        expect(ResolveSlideTokens(explicitLight, darkTheme, deck.Master).LogoBacking).toBe('dark');

        // Explicit surface-matched LogoVariants never receive a backing plate.
        const pairedTheme = { ...lightTheme, LogoVariants: { ForDarkSurface: '/icf-white.png', ForLightSurface: '/icf-navy.png' } };
        expect(ResolveSlideTokens(deck.Slides[0], pairedTheme, deck.Master).LogoBacking).toBeUndefined();
    });
});

describe('Scene parity', () => {
    it('H07 places a Blank subtitle below the master and above content', () => {
        const slide = { ...engine.CreateSlide('Blank'), Title: '', Subtitle: 'Cash flow' };
        const g = ComputeSlideGeometry(slide, '16:9');
        expect(g.Subtitle!.Y).toBeGreaterThanOrEqual(g.Master!.Y + g.Master!.Height + 12);
        expect(g.Regions[0].Bounds.Y).toBeGreaterThan(g.Subtitle!.Y + g.Subtitle!.Height);
    });

    it('H07 labels both Quadrant axes with escaped text', () => {
        const slide = engine.CreateSlide('Quadrant');
        slide.Visual = { AxisLabels: { Vertical: 'Value & urgency', Horizontal: 'Effort' } };
        const html = RenderSlideSceneHtml(BuildSlideRenderPlan(slide, deck));
        expect(html).toContain('Value &amp; urgency');
        expect(html).toContain('Effort');
    });

    it('C07 reserves a visible image caption frame', () => {
        const slide = engine.CreateSlide('FullBleedImage');
        slide.Regions[0].MarkdownContent = 'Caption';
        const html = RenderSlideSceneHtml(BuildSlideRenderPlan(slide, deck));
        expect(html).toMatch(/mj-photo-caption[^>]+height:84px[^>]*>.*Caption/);
    });

    it.each(['#ffffff', '#000000', '#1e293b'])('H06 maintains contrast over %s photography', photo => {
        const slide = engine.CreateSlide('FullBleedImage');
        slide.Visual = { Surface: 'light' };
        const tokens = ResolveSlideTokens(slide, { ...deck.Theme, AccentColor: '#1e293b' }, deck.Master);
        const css = BuildSlideSceneStyles();
        for (const alpha of [0.72, 0.84]) {
            expect(css).toContain(`rgba(7,11,20,${alpha})`);
            const background = '#' + [7,11,20].map((v,i) =>
                Math.round(v * alpha + parseInt(photo.slice(i*2+1,i*2+3),16) * (1-alpha)).toString(16).padStart(2,'0')
            ).join('');
            for (const ink of [tokens.AccentText, tokens.MutedText, tokens.OnBackground]) {
                expect(ComputeWcagContrastRatio(ink, background)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('H06 resolves overview ink on the actual dark card and panel', () => {
        const source = engine.CreateDefaultDeck();
        source.Theme = { ...source.Theme, AccentColor: '#1e293b' };
        const html = engine.BuildStandaloneHtmlDeck(source).Html;
        const ink = html.match(/--overview-ink:\s*(#[a-f0-9]{6})/i)?.[1];
        expect(ink).toBeTruthy();
        expect(html).toMatch(/deck-overview-num\s*\{[^}]+var\(--overview-ink\)/);
        for (const bg of ['#1e293b','#0f172a']) expect(ComputeWcagContrastRatio(ink!,bg)).toBeGreaterThanOrEqual(4.5);
    });
});

it('C09 leaves room for cover prose and a three-row table at 4:3', () => {
    const slide = engine.CreateDefaultDeck().Slides[0];
    slide.Regions.push({
        Kind: 'table', RegionID: 'data', Label: 'Mix',
        MarkdownContent: '| Region | Revenue |\n| --- | --- |\n| NA | 120 |\n| EMEA | 85 |'
    });
    const geometry = ComputeSlideGeometry(slide, '4:3');
    const [prose, table] = geometry.Regions;
    expect(prose.Bounds.Height).toBeGreaterThanOrEqual(50);
    expect(table.Bounds.Height).toBeGreaterThanOrEqual(3 * 32);
    expect(prose.Bounds.Y).toBeGreaterThan(geometry.Subtitle!.Y + geometry.Subtitle!.Height);
    expect(table.Bounds.Y + table.Bounds.Height).toBeLessThan(geometry.Footer!.Y);
});
