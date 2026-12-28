import { describe, expect, it } from 'vitest';
import {
    ComputeDiagramPortPlacements,
    DiagramRouteCache,
    type DiagramDocument,
    type DiagramMarkerKind,
    type DiagramNode,
    type DiagramShapeKind,
} from '../index.js';
import {
    BuildDiagramScene,
    DEFAULT_SCENE_PADDING_PX,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    type DiagramScene,
} from '../scene.js';
import {
    BuildDiagramMarkerGeometry,
    BuildDiagramShapePaths,
    ClipPolylineToRect,
    ClipRectToBounds,
    LayoutDiagramText,
    MeasureDiagramTextWidth,
    ResolveEffectiveMarkerKind,
} from '../scene-geometry.js';
import {
    AssertConcreteCssColor,
    ComputeDiagramContrastRatio,
    DARK_DIAGRAM_THEME,
    LIGHT_DIAGRAM_THEME,
    MIN_GRAPHICAL_CONTRAST_RATIO,
    MIN_TEXT_CONTRAST_RATIO,
    MixDiagramColors,
    ParseDiagramColorRgba,
    ResolveConcreteColor,
    ResolveDiagramExportTheme,
    ValidateDiagramFontStack,
    ValidateResolvedDiagramTheme,
    type DiagramResolvedTheme,
} from '../theme.js';

const ALL_SHAPES: readonly DiagramShapeKind[] = [
    'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
    'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
    'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
];

const ALL_MARKERS: readonly Exclude<DiagramMarkerKind, 'none'>[] = [
    'arrow', 'open-arrow', 'diamond', 'open-diamond', 'circle', 'triangle',
    'open-triangle', 'crow-foot', 'one', 'zero-or-one', 'one-or-many', 'zero-or-many',
];

const HEX_COLOR_RE = /^#[\da-f]{6}$/;

function assertNoCssExpressionsInScene(scene: DiagramScene): void {
    const { Theme, ...rest } = scene;
    const { CssTokens: _tokens, ...themeWithoutTokenKeys } = Theme;
    const serialized = JSON.stringify({ ...rest, Theme: themeWithoutTokenKeys });
    expect(serialized).not.toMatch(/var\(|currentColor|url\(|color-mix\(|light-dark\(|NaN/i);

    const checkColor = (value: string, allowNone = false) => {
        if (allowNone && value === 'none') return;
        expect(value).toMatch(HEX_COLOR_RE);
    };
    checkColor(scene.Background);
    for (const g of scene.Groups) {
        checkColor(g.AccentColor);
        for (const p of g.Paths) { checkColor(p.Fill, true); checkColor(p.Stroke, true); }
        for (const r of g.TextRuns) checkColor(r.Color);
    }
    for (const n of scene.Nodes) {
        checkColor(n.AccentColor);
        for (const p of n.Paths) { checkColor(p.Fill, true); checkColor(p.Stroke, true); }
        for (const r of [...n.TextRuns, ...n.SubtitleRuns]) checkColor(r.Color);
        for (const b of n.Badges) { checkColor(b.Fill); checkColor(b.Border); checkColor(b.TextColor); checkColor(b.TextRun.Color); }
    }
    for (const e of scene.Edges) {
        checkColor(e.Color);
        if (e.LabelFill) checkColor(e.LabelFill);
        if (e.LabelBorder) checkColor(e.LabelBorder);
        for (const m of [e.StartMarker, e.EndMarker]) {
            for (const p of m?.Paths ?? []) { checkColor(p.Fill, true); checkColor(p.Stroke, true); }
        }
        for (const r of e.LabelRuns) checkColor(r.Color);
    }
    for (const a of scene.Annotations) {
        for (const p of a.Paths) { checkColor(p.Fill, true); checkColor(p.Stroke, true); }
        for (const r of a.TextRuns) checkColor(r.Color);
    }
    for (const s of scene.CardSlots) {
        checkColor(s.Fill); checkColor(s.Border); checkColor(s.TextColor);
        for (const r of s.PlaceholderRuns) checkColor(r.Color);
    }
}

function assertThemeMeetsContrastTargets(theme: DiagramResolvedTheme): void {
    for (const bg of [theme.Background, theme.Surface, theme.SurfaceCard]) {
        expect(ComputeDiagramContrastRatio(theme.TextPrimary, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(theme.TextSecondary, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(theme.BorderStrong, bg)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
    for (const bg of [theme.Background, theme.Surface]) {
        expect(ComputeDiagramContrastRatio(theme.TextMuted, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(theme.Primary, bg)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(theme.Accent, bg)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(theme.EdgeStroke, bg)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
    for (const tone of Object.values(theme.Tones)) {
        expect(ComputeDiagramContrastRatio(tone.Text, tone.Fill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(tone.Border, theme.Surface)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
    for (const status of Object.values(theme.Statuses)) {
        expect(ComputeDiagramContrastRatio(status.Text, status.Fill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(status.Accent, theme.Surface)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
}

describe('ResolveDiagramExportTheme and concrete palette resolution (§3.3, §5.1)', () => {
    it('resolves stylesheet-free light and dark themes meeting WCAG 4.5:1 text and 3:1 graphical contrast', () => {
        expect(LIGHT_DIAGRAM_THEME.Appearance).toBe('light');
        expect(DARK_DIAGRAM_THEME.Appearance).toBe('dark');
        expect(LIGHT_DIAGRAM_THEME.Background).toBe('#f8fafc');
        expect(LIGHT_DIAGRAM_THEME.Surface).toBe('#ffffff');
        expect(DARK_DIAGRAM_THEME.Background).toBe('#0f172a');
        expect(DARK_DIAGRAM_THEME.Surface).toBe('#1e293b');
        expect(LIGHT_DIAGRAM_THEME.Background).not.toBe(DARK_DIAGRAM_THEME.Background);
        expect(LIGHT_DIAGRAM_THEME.TextPrimary).not.toBe(DARK_DIAGRAM_THEME.TextPrimary);

        assertThemeMeetsContrastTargets(LIGHT_DIAGRAM_THEME);
        assertThemeMeetsContrastTargets(DARK_DIAGRAM_THEME);

        const sysDark = ResolveDiagramExportTheme({ Appearance: 'system', SystemAppearance: 'dark' });
        expect(sysDark.Appearance).toBe('dark');
        expect(sysDark.Background).toBe(DARK_DIAGRAM_THEME.Background);
    });

    it('resolves browser-computed tokens, Brand Kit palettes, font substitutions, and enforces contrast on low-contrast brands', () => {
        const computed = ResolveDiagramExportTheme({
            Appearance: 'light',
            ComputedTokens: {
                '--mj-bg-canvas': 'rgb(250, 248, 245)',
                '--mj-brand-primary': '#0b5cad',
                '--mj-font-family': "'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
            },
        });
        expect(computed.Background).toBe('#faf8f5');
        expect(computed.Primary).toBe('#0b5cad');
        expect(computed.HeadingFont).toContain('Montserrat');
        expect(computed.FontSubstitutions).toEqual(['Montserrat -> Helvetica']);

        // Fictional ICF Artisan Heritage Brand Kit with compliant colors + serif heading font
        const icfBrand = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: {
                PrimaryColor: '#8B4513',
                AccentColor: '#9A5B13',
                BackgroundColor: '#FAF6F0',
                SurfaceColor: '#FFFFFF',
                TextColor: '#2C1810',
                MutedTextColor: '#5C4033',
                BorderColor: '#8A7968',
                HeadingFont: "'Playfair Display', Georgia, serif",
                BodyFont: "'Lato', Helvetica, sans-serif",
            },
        });
        expect(icfBrand.Primary).toBe('#8b4513');
        expect(icfBrand.TextPrimary).toBe('#2c1810');
        expect(icfBrand.FontSubstitutions).toEqual(['Playfair Display -> Times-Roman', 'Lato -> Helvetica']);
        assertThemeMeetsContrastTargets(icfBrand);

        // Low-contrast brand colors are adjusted deterministically to meet 4.5:1 text & 3:1 graphical targets
        const lowContrastLight = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: {
                BackgroundColor: '#ffffff',
                SurfaceColor: '#ffffff',
                TextColor: '#fef08a',
                MutedTextColor: '#e2e8f0',
                PrimaryColor: '#f1f5f9',
                AccentColor: '#fde047',
                BorderColor: '#f8fafc',
            },
        });
        assertThemeMeetsContrastTargets(lowContrastLight);

        const lowContrastDark = ResolveDiagramExportTheme({
            Appearance: 'dark',
            BrandTheme: {
                BackgroundColor: '#0f172a',
                SurfaceColor: '#1e293b',
                TextColor: '#1e1b4b',
                MutedTextColor: '#334155',
                PrimaryColor: '#1e293b',
                AccentColor: '#0f172a',
                BorderColor: '#1e293b',
            },
        });
        assertThemeMeetsContrastTargets(lowContrastDark);
    });

    it('resolves CSS color functions (var, color-mix, light-dark, rgb, hsl, inline var) to concrete hex', () => {
        const tokens = LIGHT_DIAGRAM_THEME.CssTokens;
        expect(ResolveConcreteColor('var(--mj-brand-primary)', 'light', tokens)).toBe('#0076b6');
        expect(ResolveConcreteColor('var(--missing-var, #1264ab)', 'light', tokens)).toBe('#1264ab');
        expect(ResolveConcreteColor('light-dark(#112233, #ddeeff)', 'light', tokens)).toBe('#112233');
        expect(ResolveConcreteColor('light-dark(#112233, #ddeeff)', 'dark', tokens)).toBe('#ddeeff');
        expect(ResolveConcreteColor('color-mix(in srgb, #ff0000 50%, #0000ff)', 'light', tokens)).toBe('#800080');
        expect(ResolveConcreteColor('color-mix(in srgb-linear, #1e293b 68%, #334155)', 'dark', DARK_DIAGRAM_THEME.CssTokens)).toMatch(HEX_COLOR_RE);
        expect(ResolveConcreteColor('rgba(var(--rgb, 0, 118, 182), 0.5)', 'light', tokens, '#ffffff')).toBe(MixDiagramColors('#0076b6', '#ffffff', 0.5));
        expect(
            ResolveConcreteColor('rgb(var(--r) var(--g) var(--b) / var(--a, 0.5))', 'light', { ...tokens, '--r': '0', '--g': '118', '--b': '182' }, '#ffffff'),
        ).toBe(MixDiagramColors('#0076b6', '#ffffff', 0.5));
        expect(ResolveConcreteColor('hsl(210deg 100% 50%)', 'light', tokens)).toBe('#0080ff');
        expect(ResolveConcreteColor('rgb(100% 0% 0% / 50%)', 'light', tokens, '#000000')).toBe('#800000');
        expect(ParseDiagramColorRgba('rgb(255,,0)')).toBeNull();
        expect(ParseDiagramColorRgba('rgb(255, 0, 0 / 0.5)')).toBeNull();
    });

    it('fails closed on unresolved var(), currentColor, URLs, cycles, and unsupported font stacks', () => {
        const tokens = LIGHT_DIAGRAM_THEME.CssTokens;
        for (const badColor of [
            'var(--unknown-token)',
            'currentColor',
            'CurrentColor',
            'inherit',
            'url(https://cdn.example/bg.png)',
            'expression(alert(1))',
            'color-mix(in oklch, red, blue)',
            'rgba(var(--unknown-rgb), 0.5)',
            '#12345',
            'red; fill: url(x)',
        ]) {
            expect(() => ResolveConcreteColor(badColor, 'light', tokens)).toThrow();
            expect(() => AssertConcreteCssColor(badColor)).toThrow();
        }
        expect(() =>
            ResolveConcreteColor('var(--a)', 'light', { '--a': 'var(--b)', '--b': 'var(--a)' }),
        ).toThrow(/cyclic/i);

        for (const badFont of [
            '',
            'var(--unknown-font)',
            'url(https://cdn.example/font.woff2)',
            'cursive',
            'fantasy',
            'currentColor',
            'inherit',
            'UnknownWebFontOnly',
            "'Unclosed, sans-serif",
            'Arial; color: red',
            '--mj-font-family',
            '12px, sans-serif',
            '100, sans-serif',
        ]) {
            expect(() => ValidateDiagramFontStack(badFont, tokens)).toThrow();
        }

        // Externally tampered DiagramResolvedTheme fails closed
        const badTheme = { ...LIGHT_DIAGRAM_THEME, Accent: 'var(--mj-brand-primary)' };
        expect(() => ValidateResolvedDiagramTheme(badTheme)).toThrow(/non-concrete/i);
        const badToneTheme = {
            ...LIGHT_DIAGRAM_THEME,
            Tones: { ...LIGHT_DIAGRAM_THEME.Tones, brand: { ...LIGHT_DIAGRAM_THEME.Tones.brand, Fill: 'currentColor' } },
        };
        expect(() => ValidateResolvedDiagramTheme(badToneTheme)).toThrow(/non-concrete/i);
    });
});

describe('Deterministic shape geometry, text wrapping, markers, and clipping (§3.3)', () => {
    it.each(ALL_SHAPES)('builds world-space M/L/C/Q/Z paths with zero NaN for shape kind %s', (kind) => {
        const paths = BuildDiagramShapePaths(kind, { X: 40, Y: 60, Width: 180, Height: 100 }, '#ffffff', '#64748b', '#0076b6', '#e6f3f9');
        expect(paths.length).toBeGreaterThan(0);
        for (const p of paths) {
            expect(p.PathD).toMatch(/^M /);
            expect(p.PathD).not.toMatch(/NaN|Infinity|[Aa]\s/);
            expect(p.StrokeWidth).toBeGreaterThanOrEqual(0);
        }
    });

    it('wraps multiline, accented, and long unbroken text safely without splitting surrogate pairs', () => {
        const box = { X: 10, Y: 20, Width: 90, Height: 48 };
        const wrapped = LayoutDiagramText('Résumé de Café\nSuperLongUnbrokenToken🧩🚀End', {
            Box: box,
            FontFamily: LIGHT_DIAGRAM_THEME.BodyFont,
            FontSize: 12,
            FontWeight: 600,
            Align: 'center',
            Color: LIGHT_DIAGRAM_THEME.TextPrimary,
        });
        expect(wrapped.Runs.length).toBeGreaterThanOrEqual(2);
        expect(wrapped.Runs.length).toBeLessThanOrEqual(3);
        expect(wrapped.Truncated).toBe(true);
        expect(wrapped.Runs[wrapped.Runs.length - 1]!.Text.endsWith('…')).toBe(true);
        // Verify no broken UTF-16 surrogates in any run
        for (const run of wrapped.Runs) {
            expect(run.Text).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
            expect(run.Width).toBeLessThanOrEqual(box.Width + 1);
        }
        // Baselines increase strictly
        for (let i = 1; i < wrapped.Runs.length; i++) {
            expect(wrapped.Runs[i]!.Y).toBeGreaterThan(wrapped.Runs[i - 1]!.Y);
        }
        expect(LayoutDiagramText('   \n\n  ', {
            Box: box, FontFamily: LIGHT_DIAGRAM_THEME.BodyFont, FontSize: 12, FontWeight: 400, Align: 'left', Color: '#1e293b',
        }).Runs).toEqual([]);
        expect(MeasureDiagramTextWidth('MMMM', 12, 400, false)).toBeGreaterThan(MeasureDiagramTextWidth('iiii', 12, 400, false));
        expect(MeasureDiagramTextWidth('MMMM', 12, 400, true)).toBe(MeasureDiagramTextWidth('iiii', 12, 400, true));
    });

    it.each(ALL_MARKERS)('computes oriented world-space marker paths for %s', (kind) => {
        const horiz = BuildDiagramMarkerGeometry(kind, 'end', { X: 300, Y: 100 }, { X: 200, Y: 100 }, '#64748b', '#ffffff', 2);
        const vert = BuildDiagramMarkerGeometry(kind, 'end', { X: 100, Y: 300 }, { X: 100, Y: 200 }, '#64748b', '#ffffff', 2);
        expect(horiz).toBeDefined();
        expect(vert).toBeDefined();
        expect(horiz!.AngleRad).toBe(0);
        expect(vert!.AngleRad).toBeCloseTo(Math.PI / 2, 2);
        expect(horiz!.Paths.length).toBeGreaterThan(0);
        expect(horiz!.Paths[0]!.PathD).not.toBe(vert!.Paths[0]!.PathD);
        for (const path of horiz!.Paths) expect(path.PathD).not.toMatch(/NaN|Infinity|[Aa]\s/);
    });

    it('honors cardinality precedence and clips rectangles and polylines accurately', () => {
        expect(ResolveEffectiveMarkerKind(undefined, 'none', 'zero-or-one')).toBe('zero-or-one');
        expect(ResolveEffectiveMarkerKind('arrow', 'arrow', 'one-or-many')).toBe('one-or-many');
        expect(ResolveEffectiveMarkerKind('diamond', 'arrow', 'one-or-many')).toBe('diamond');
        expect(ResolveEffectiveMarkerKind('none', 'none', undefined)).toBe('none');

        const page = { X: 0, Y: 0, Width: 200, Height: 100 };
        expect(ClipRectToBounds({ X: 250, Y: 10, Width: 50, Height: 40 }, page)).toBeNull();
        expect(ClipRectToBounds({ X: 150, Y: 50, Width: 100, Height: 80 }, page)).toEqual({ X: 150, Y: 50, Width: 50, Height: 50 });

        const segs = ClipPolylineToRect([{ X: -50, Y: 50 }, { X: 250, Y: 50 }], page);
        expect(segs).toEqual([[{ X: 0, Y: 50 }, { X: 200, Y: 50 }]]);
    });
});

describe('BuildDiagramScene end-to-end invariants (§3.3, §2.7.2)', () => {
    function buildRichDocument(): DiagramDocument {
        const pageMain = 'A1B2C3D4-E5F6-4789-ABCD-0123456789AB';
        const pageNotes = 'B1B2C3D4-E5F6-4789-ABCD-0123456789AB';
        return {
            SchemaVersion: 2,
            ID: 'icf-review-scene',
            Title: 'ICF Artisan Review',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Theme: {
                Appearance: 'light',
                Tokens: { Accent: 'var(--mj-brand-primary)' },
            },
            Pages: [
                { ID: pageNotes, Name: 'Appendix', Order: 2, Size: { Width: 500, Height: 400 } },
                { ID: pageMain, Name: 'Overview', Order: 1, BackgroundToken: '--mj-bg-canvas' },
            ],
            Layers: [
                { ID: 'layer-base', PageID: pageMain, Name: 'Base', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-locked', PageID: pageMain, Name: 'Reference', Order: 1, Visible: true, Locked: true },
                { ID: 'layer-hidden', PageID: pageMain, Name: 'Hidden', Order: 2, Visible: false, Locked: false },
                { ID: 'layer-p2', PageID: pageNotes, Name: 'Page 2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                {
                    ID: 'grp-intake', Kind: 'swimlane', Label: 'Phase 1: Intake', Subtitle: 'ICF Desk',
                    PageID: pageMain, LayerID: 'layer-base', Position: { X: 20, Y: 20 }, Size: { Width: 560, Height: 260 },
                    AccentColor: 'color-mix(in srgb, var(--mj-brand-primary) 70%, #ffffff)',
                },
                {
                    ID: 'grp-hidden', Kind: 'group', Label: 'Secret Hidden Group',
                    PageID: pageMain, LayerID: 'layer-hidden', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 120 },
                },
            ],
            Nodes: [
                {
                    ID: 'n-start', Kind: 'start-end', Label: 'Submit Entry', Subtitle: 'Fictional Claire',
                    PageID: pageMain, LayerID: 'layer-base', GroupID: 'grp-intake',
                    Position: { X: 50, Y: 90 }, Size: { Width: 170, Height: 76 },
                    Ports: [{ ID: 'n-start-out', Direction: 'output', Side: 'right' }],
                    Badges: [{ Label: 'SLA', Value: '2d', Tone: 'info' }, { Label: 'Tier', Value: 'Gold', Color: 'var(--mj-status-warning)' }],
                    Description: 'SECRET_DESC_DO_NOT_EXPORT',
                    Data: { internalSecret: 'SECRET_NODE_DATA_999' },
                },
                {
                    ID: 'n-card', Kind: 'card', Label: 'Membership KPI',
                    PageID: pageMain, LayerID: 'layer-base', GroupID: 'grp-intake',
                    Position: { X: 320, Y: 70 }, Size: { Width: 220, Height: 128 },
                    Ports: [{ ID: 'n-card-in', Direction: 'input', Side: 'left' }],
                    Card: {
                        Kind: 'SavedQuery',
                        QueryID: 'SECRET_QUERY_ID_42',
                        ValueField: 'SECRET_REVENUE_FIELD',
                        Parameters: { Region: 'SECRET_PARAM_EMEA', Year: 2026 },
                        Display: 'kpi',
                    },
                },
                {
                    ID: 'n-locked', Kind: 'page-reference', Label: 'See Appendix', TargetPageID: pageNotes,
                    PageID: pageMain, LayerID: 'layer-locked',
                    Position: { X: 620, Y: 90 }, Size: { Width: 150, Height: 84 },
                    Ports: [],
                },
                {
                    ID: 'n-hidden', Kind: 'process', Label: 'Hidden Layer Node',
                    PageID: pageMain, LayerID: 'layer-hidden',
                    Position: { X: 80, Y: 340 }, Size: { Width: 160, Height: 80 },
                    Ports: [],
                },
                {
                    ID: 'n-p2-in', Kind: 'process', Label: 'In-Bounds Node',
                    PageID: pageNotes, LayerID: 'layer-p2',
                    Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 80 },
                    Ports: [],
                },
                {
                    ID: 'n-p2-partial', Kind: 'card', Label: 'Partially Clipped Card',
                    PageID: pageNotes, LayerID: 'layer-p2',
                    Position: { X: 420, Y: 60 }, Size: { Width: 160, Height: 120 },
                    Ports: [],
                    Card: { Kind: 'EntityView', ViewID: 'SECRET_VIEW_ID', EntityName: 'SECRET_ENTITY_ORDERS', ValueField: 'SECRET_TOTAL', Display: 'summary' },
                },
                {
                    ID: 'n-p2-outside', Kind: 'process', Label: 'Completely Off-Page',
                    PageID: pageNotes, LayerID: 'layer-p2',
                    Position: { X: 640, Y: 80 }, Size: { Width: 160, Height: 80 },
                    Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-main', PageID: pageMain, LayerID: 'layer-base',
                    SourceNodeID: 'n-start', SourcePortID: 'n-start-out',
                    TargetNodeID: 'n-card', TargetPortID: 'n-card-in',
                    Label: 'Evaluate Résumé', Color: 'light-dark(#0076b6, #4dabd5)',
                    SourceCardinality: 'one', TargetCardinality: 'zero-or-many',
                },
                {
                    ID: 'e-hidden', PageID: pageMain, LayerID: 'layer-base',
                    SourceNodeID: 'n-start', TargetNodeID: 'n-hidden', Label: 'Must Be Culled',
                },
                {
                    ID: 'e-p2-cross', PageID: pageNotes, LayerID: 'layer-p2',
                    SourceNodeID: 'n-p2-in', TargetNodeID: 'n-p2-outside',
                    Routing: 'curved', Label: 'Crosses Boundary',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-callout', Kind: 'callout', Text: 'Review KPI safely', Tone: 'brand',
                    PageID: pageMain, LayerID: 'layer-base',
                    Position: { X: 320, Y: 290 }, Size: { Width: 220, Height: 110 },
                    Anchor: { Kind: 'node', PageID: pageMain, ElementID: 'n-card' },
                    Card: { Kind: 'Artifact', ArtifactID: 'SECRET_ARTIFACT_ID', VersionID: 'SECRET_VERSION_ID', Display: 'preview' },
                },
                {
                    ID: 'ann-hidden', Kind: 'sticky', Text: 'Hidden Note',
                    PageID: pageMain, LayerID: 'layer-hidden',
                    Position: { X: 20, Y: 300 }, Size: { Width: 120, Height: 80 },
                },
            ],
        };
    }

    it('builds identical, immutable, stylesheet-free scenes in both light and dark modes with zero card data leakage', () => {
        const doc = buildRichDocument();
        const snapshotBefore = JSON.stringify(doc);

        const lightScene = BuildDiagramScene(doc);
        const darkScene = BuildDiagramScene(doc, undefined, DARK_DIAGRAM_THEME);

        // Input document was never mutated; returned scene is deeply frozen and deterministic
        expect(JSON.stringify(doc)).toBe(snapshotBefore);
        expect(Object.isFrozen(lightScene)).toBe(true);
        expect(Object.isFrozen(lightScene.Nodes[0])).toBe(true);
        expect(BuildDiagramScene(doc)).toEqual(lightScene);

        // Default page selected by Order (Overview, not Appendix)
        expect(lightScene.PageName).toBe('Overview');
        expect(lightScene.Appearance).toBe('light');
        expect(darkScene.Appearance).toBe('dark');
        expect(lightScene.Background).toBe('#f8fafc');
        expect(darkScene.Background).toBe('#0f172a');

        // Zero CSS expressions anywhere in either scene
        assertNoCssExpressionsInScene(lightScene);
        assertNoCssExpressionsInScene(darkScene);

        // Hidden layer elements & edges to hidden nodes are excluded; locked visible layer is included
        expect(lightScene.Groups.map((g) => g.ID)).toEqual(['grp-intake']);
        expect(lightScene.Nodes.map((n) => n.ID)).toEqual(['n-card', 'n-locked', 'n-start']);
        expect(lightScene.Edges.map((e) => e.ID)).toEqual(['e-main']);
        expect(lightScene.Annotations.map((a) => a.ID)).toEqual(['ann-callout']);
        expect(lightScene.Nodes.find((n) => n.ID === 'n-locked')?.Locked).toBe(true);

        // Paint order: base layer group -> edge -> nodes -> annotation, then locked layer node
        expect(lightScene.PaintOrder.map((p) => `${p.Kind}:${p.ID}`)).toEqual([
            'group:grp-intake',
            'edge:e-main',
            'node:n-card',
            'node:n-start',
            'annotation:ann-callout',
            'node:n-locked',
        ]);

        // Ports match routing.ts ComputeDiagramPortPlacements identically
        const startNode = lightScene.Nodes.find((n) => n.ID === 'n-start')!;
        const expectedPorts = ComputeDiagramPortPlacements(doc.Nodes[0]!, undefined, 'horizontal');
        expect(startNode.Ports.map((p) => ({ ID: p.ID, Side: p.Side, Point: p.Point }))).toEqual(
            expectedPorts.map((p) => ({ ID: p.Port.ID, Side: p.Side, Point: p.Point })),
        );
        expect(startNode.Badges).toHaveLength(2);
        for (const b of startNode.Badges) {
            expect(ComputeDiagramContrastRatio(b.TextColor, b.Fill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(b.Bounds.X + b.Bounds.Width).toBeLessThanOrEqual(startNode.Bounds.X + startNode.Bounds.Width);
            expect(b.Bounds.Y + b.Bounds.Height).toBeLessThanOrEqual(startNode.Bounds.Y + startNode.Bounds.Height);
        }

        // Edge resolves light-dark() color cleanly per appearance and emits world-space cardinality markers
        const lightEdge = lightScene.Edges[0]!;
        const darkEdge = darkScene.Edges[0]!;
        expect(lightEdge.Color).toBe('#0076b6');
        expect(darkEdge.Color).toBe('#4dabd5');
        expect(lightEdge.StartMarker?.Kind).toBe('one');
        expect(lightEdge.EndMarker?.Kind).toBe('zero-or-many');
        expect(lightEdge.LabelRuns[0]?.Text).toBe('Evaluate Résumé');

        // Safe card slots exist for both node.Card and callout annotation.Card with masked placeholder only
        expect(lightScene.CardSlots).toHaveLength(2);
        for (const slot of lightScene.CardSlots) {
            expect(slot.PlaceholderText).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);
            expect(slot.PlaceholderRuns.map((r) => r.Text).join(' ')).toContain('Restricted');
            expect(ComputeDiagramContrastRatio(slot.TextColor, slot.Fill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        }

        // Zero card IDs, parameters, entity names, value fields, descriptions, or opaque Data leak into scene
        const dumped = JSON.stringify(lightScene);
        for (const sentinel of [
            'SECRET_QUERY_ID_42',
            'SECRET_REVENUE_FIELD',
            'SECRET_PARAM_EMEA',
            'SECRET_ARTIFACT_ID',
            'SECRET_VERSION_ID',
            'SECRET_DESC_DO_NOT_EXPORT',
            'SECRET_NODE_DATA_999',
        ]) {
            expect(dumped).not.toContain(sentinel);
        }
    });

    it('clips explicit page.Size bounds, culls off-page elements, clips crossing curved edges, and clamps card slots', () => {
        const doc = buildRichDocument();
        // Match page UUID case-insensitively
        const page2Lower = 'b1b2c3d4-e5f6-4789-abcd-0123456789ab';
        const clipped = BuildDiagramScene(doc, page2Lower);

        expect(clipped.HasExplicitPageSize).toBe(true);
        expect(clipped.ClipToPage).toBe(true);
        expect(clipped.ViewBox).toEqual({ X: 0, Y: 0, Width: 500, Height: 400 });
        expect(clipped.ClipRect).toEqual({ X: 0, Y: 0, Width: 500, Height: 400 });

        // Completely off-page node is culled; in-bounds and partially-crossing nodes remain
        expect(clipped.Nodes.map((n) => n.ID)).toEqual(['n-p2-in', 'n-p2-partial']);
        const inNode = clipped.Nodes.find((n) => n.ID === 'n-p2-in')!;
        const partialNode = clipped.Nodes.find((n) => n.ID === 'n-p2-partial')!;
        expect(inNode.Clipped).toBe(false);
        expect(partialNode.Clipped).toBe(true);
        expect(partialNode.ClippedBounds).toEqual({ X: 420, Y: 60, Width: 80, Height: 120 });

        // Partially clipped card slot is clamped strictly inside page ClipRect with zero secret leakage
        expect(clipped.CardSlots).toHaveLength(1);
        const slot = clipped.CardSlots[0]!;
        expect(slot.Bounds.X + slot.Bounds.Width).toBeLessThanOrEqual(500);
        expect(slot.PlaceholderText).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        expect(JSON.stringify(clipped)).not.toContain('SECRET_VIEW_ID');
        expect(JSON.stringify(clipped)).not.toContain('SECRET_ENTITY_ORDERS');
        expect(JSON.stringify(clipped)).not.toContain('SECRET_TOTAL');

        // Curved edge from in-bounds node to off-page node is still routed and clipped cleanly at x=500;
        // off-page target arrowhead at x=640 is culled while on-page start area remains clean
        expect(clipped.Edges).toHaveLength(1);
        const crossEdge = clipped.Edges[0]!;
        expect(crossEdge.Clipped).toBe(true);
        expect(crossEdge.EndMarker).toBeUndefined();
        expect(crossEdge.ClippedSegments.length).toBeGreaterThan(0);
        for (const seg of crossEdge.ClippedSegments) {
            for (const pt of seg) {
                expect(pt.X).toBeGreaterThanOrEqual(0);
                expect(pt.X).toBeLessThanOrEqual(500);
                expect(pt.Y).toBeGreaterThanOrEqual(0);
                expect(pt.Y).toBeLessThanOrEqual(400);
            }
        }

        // With ClipToPage: false, off-page nodes are retained and flagged Clipped: true
        const unclipped = BuildDiagramScene(doc, page2Lower, undefined, { ClipToPage: false });
        expect(unclipped.Nodes.map((n) => n.ID)).toEqual(['n-p2-in', 'n-p2-outside', 'n-p2-partial']);
        expect(unclipped.Nodes.find((n) => n.ID === 'n-p2-outside')?.Clipped).toBe(true);
    });

    it('encloses fractional coordinates outward on unbounded pages, handles empty pages, and rejects invalid inputs', () => {
        const emptyDoc: DiagramDocument = { ID: 'empty', Nodes: [], Edges: [], Groups: [] };
        const emptyScene = BuildDiagramScene(emptyDoc);
        expect(emptyScene.ViewBox).toEqual({
            X: -DEFAULT_SCENE_PADDING_PX,
            Y: -DEFAULT_SCENE_PADDING_PX,
            Width: 640 + DEFAULT_SCENE_PADDING_PX * 2,
            Height: 360 + DEFAULT_SCENE_PADDING_PX * 2,
        });

        const fracNode: DiagramNode = {
            ID: 'f', Kind: 'process', Label: 'Fractional',
            Position: { X: -0.4, Y: 0.5 }, Size: { Width: 100.2, Height: 60.4 }, Ports: [],
        };
        const fracScene = BuildDiagramScene({ ID: 'frac', Nodes: [fracNode], Edges: [], Groups: [] }, undefined, undefined, { Padding: 0 });
        expect(fracScene.ViewBox).toEqual({ X: -1, Y: 0, Width: 101, Height: 61 });

        expect(() => BuildDiagramScene(emptyDoc, 'missing-page')).toThrow(/Unknown diagram page/);
        expect(() => BuildDiagramScene(emptyDoc, undefined, undefined, { Padding: -5 })).toThrow(/padding/i);

        // Unresolved CSS variable on a visible compact node's badge fails closed
        const badBadgeDoc: DiagramDocument = {
            ID: 'bad-badge',
            Nodes: [{
                ID: 'n1', Kind: 'process', Label: 'Compact',
                Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 30 }, Ports: [],
                Badges: [{ Label: 'Bad', Value: '1', Color: 'var(--unresolved-badge)' }],
            }],
            Edges: [], Groups: [],
        };
        expect(() => BuildDiagramScene(badBadgeDoc)).toThrow(/unresolved CSS variable/i);
    });

    it('upgrades legacy v1 inputs, rejects future schema versions, and honors Page.BackgroundToken, MeasuredSizes, and RouteCache', () => {
        const legacyDoc: DiagramDocument = {
            SchemaVersion: 1,
            ID: 'legacy-1',
            Nodes: [
                { ID: 'a', Kind: 'process', Label: 'Alpha', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'b', Kind: 'process', Label: 'Beta', Position: { X: 260, Y: 0 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'a', TargetNodeID: 'b', Label: 'Next' }],
            Groups: [],
        };
        const cache = new DiagramRouteCache();
        const measured = new Map([['a', { Width: 180, Height: 90 }]]);
        const scene = BuildDiagramScene(legacyDoc, undefined, undefined, {
            MeasuredSizes: { Get: (id) => measured.get(id) },
            RouteCache: cache,
        });
        expect(scene.Nodes.find((n) => n.ID === 'a')?.Bounds).toEqual({ X: 0, Y: 0, Width: 180, Height: 90 });
        expect(cache.Size).toBe(1);
        expect(() => BuildDiagramScene({ ...legacyDoc, SchemaVersion: 3 })).toThrow(/version/i);
        expect(() => BuildDiagramScene(legacyDoc, undefined, undefined, { MaxTokens: 5 })).toThrow(/limit exceeded/i);

        // Page.BackgroundToken semantic role drives page background and frameless label annotation contrast
        const roleBgDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'bg-role',
            Pages: [{ ID: 'p1', Name: 'Dark Well', Order: 0, BackgroundToken: 'SurfaceSunken' }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Nodes: [],
            Edges: [],
            Groups: [],
            Annotations: [{
                ID: 'lbl', Kind: 'label', PageID: 'p1', LayerID: 'l1',
                Text: 'Canvas Heading', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 32 },
            }],
        };
        const darkWell = BuildDiagramScene(roleBgDoc, 'p1', DARK_DIAGRAM_THEME);
        expect(darkWell.Background).toBe(DARK_DIAGRAM_THEME.SurfaceSunken);
        expect(ComputeDiagramContrastRatio(darkWell.Annotations[0]!.TextRuns[0]!.Color, darkWell.Background)).toBeGreaterThanOrEqual(
            MIN_TEXT_CONTRAST_RATIO,
        );
        expect(() =>
            BuildDiagramScene({ ...roleBgDoc, Pages: [{ ID: 'p1', Name: 'Bad', Order: 0, BackgroundToken: 'InvalidRole' }] }),
        ).toThrow(/unknown semantic role/i);
    });
});
