import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    ComputeDiagramPortPlacements,
    DiagramRouteCache,
    ImportDiagramFromJson,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramEdgeRouting,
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
    ComputeCubicExtrema1D,
    ComputeDiagramMarkerClipRadius,
    ComputeDiagramMarkerScale,
    ComputeDiagramPathsBounds,
    ComputeShapeContentBoxes,
    IsRectInsideBounds,
    LayoutDiagramText,
    MARKER_CLIP_RADIUS_PX,
    MeasureDiagramTextWidth,
    ResolveEffectiveMarkerKind,
    SampleEdgePathPoints,
    TrimDiagramEdgePath,
} from '../scene-geometry.js';
import {
    AssertConcreteCssColor,
    BuildDiagramCssTokenTable,
    CloneResolvedDiagramTheme,
    ComputeDiagramContrastRatio,
    DARK_DIAGRAM_THEME,
    FormatDiagramHexColor,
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
    const serialized = JSON.stringify(scene);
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
        expect(ComputeDiagramContrastRatio(tone.Border, tone.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
    for (const status of Object.values(theme.Statuses)) {
        expect(ComputeDiagramContrastRatio(status.Text, status.Fill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(status.Accent, theme.Surface)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    }
    expect(ComputeDiagramContrastRatio(theme.Statuses.default.Border, theme.SurfaceCard)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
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
            'color-mix(in unknown-space, red, blue)',
            'color-mix(in srgb longer hue, red, blue)',
            'color(unknown-space 1 0 0)',
            'notacolor',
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

    it('samples curved Bézier routes accurately for on-page curves and analytic page-boundary crossings (F-1)', () => {
        const page = { ID: 'p1', Name: 'Curved', Order: 0, Size: { Width: 500, Height: 400 } };
        const layer = { ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false };
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'curved-clip',
            Pages: [page],
            Layers: [layer],
            Groups: [],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'Top', PageID: 'p1', LayerID: 'l1', Position: { X: 370, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'n2', Kind: 'process', Label: 'Bottom', PageID: 'p1', LayerID: 'l1', Position: { X: 370, Y: 280 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'n3', Kind: 'process', Label: 'Left', PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 60 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'n4', Kind: 'process', Label: 'Mid', PageID: 'p1', LayerID: 'l1', Position: { X: 200, Y: 220 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e-clip', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', SourceSide: 'right', TargetNodeID: 'n2', TargetSide: 'right', Routing: 'curved' },
                { ID: 'e-inside', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n3', SourceSide: 'right', TargetNodeID: 'n4', TargetSide: 'left', Routing: 'curved' },
            ],
        };
        const scene = BuildDiagramScene(doc, 'p1');
        const evalCubic = (pathD: string, t: number) => {
            const nums = pathD.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
            const [x0, y0, cx1, cy1, cx2, cy2, x3, y3] = nums as [number, number, number, number, number, number, number, number];
            const mt = 1 - t;
            return {
                X: mt ** 3 * x0 + 3 * mt ** 2 * t * cx1 + 3 * mt * t ** 2 * cx2 + t ** 3 * x3,
                Y: mt ** 3 * y0 + 3 * mt ** 2 * t * cy1 + 3 * mt * t ** 2 * cy2 + t ** 3 * y3,
            };
        };
        const distToCubic = (pathD: string, pt: { X: number; Y: number }): number => {
            let best = Infinity;
            for (let i = 0; i <= 2000; i++) {
                const c = evalCubic(pathD, i / 2000);
                best = Math.min(best, Math.hypot(c.X - pt.X, c.Y - pt.Y));
            }
            return best;
        };

        const clippedEdge = scene.Edges.find((e) => e.ID === 'e-clip')!;
        expect(clippedEdge.PathD).toBe('M 490 70 C 590.8 70, 590.8 310, 490 310');
        expect(clippedEdge.ClippedSegments).toHaveLength(2);

        // Analytic crossing of x(t) = 490 + 3*t*(1-t)*100.8 = 500
        const tCross = (1 - Math.sqrt(1 - (4 * 10) / 302.4)) / 2;
        const yCrossTop = 70 + (3 * tCross ** 2 - 2 * tCross ** 3) * 240;
        const yCrossBottom = 310 - (3 * tCross ** 2 - 2 * tCross ** 3) * 240;
        const exitPt = clippedEdge.ClippedSegments[0]![clippedEdge.ClippedSegments[0]!.length - 1]!;
        const enterPt = clippedEdge.ClippedSegments[1]![0]!;
        expect(exitPt.X).toBe(500);
        expect(exitPt.Y).toBeCloseTo(yCrossTop, 1);
        expect(enterPt.X).toBe(500);
        expect(enterPt.Y).toBeCloseTo(yCrossBottom, 1);

        for (const seg of clippedEdge.ClippedSegments) {
            for (const pt of seg) {
                expect(pt.X).toBeGreaterThanOrEqual(0);
                expect(pt.X).toBeLessThanOrEqual(500);
                expect(pt.Y).toBeGreaterThanOrEqual(0);
                expect(pt.Y).toBeLessThanOrEqual(400);
                expect(distToCubic(clippedEdge.PathD, pt)).toBeLessThan(0.1);
            }
        }

        // Fully on-page curved edge is also sampled along the cubic (not a 3-point chord)
        const insideEdge = scene.Edges.find((e) => e.ID === 'e-inside')!;
        expect(insideEdge.ClippedSegments).toHaveLength(1);
        expect(insideEdge.ClippedSegments[0]!.length).toBeGreaterThan(10);
        for (const pt of insideEdge.ClippedSegments[0]!) {
            expect(distToCubic(insideEdge.PathD, pt)).toBeLessThan(0.1);
        }
    });

    it('resolves full CSS Color 4 named colors, none components, color spaces, and color-mix modes through BuildDiagramScene (F-2)', () => {
        const concreteColors = [
            'tomato',
            'rebeccapurple',
            'cornflowerblue',
            'papayawhip',
            'darkslategray',
            'darkslategrey',
            'transparent',
            'oklch(0.7 0.1 200)',
            'oklch(70% 0.1 200deg / 50%)',
            'oklab(0.6 -0.1 0.1)',
            'hwb(200 10% 20%)',
            'lab(50% 20 30)',
            'lch(50% 40 120)',
            'color(display-p3 1 0 0)',
            'color(srgb 0.2 0.4 0.8)',
            'color(srgb-linear 0.5 0.5 0.5)',
            'color(a98-rgb 0.4 0.6 0.8)',
            'color(prophoto-rgb 0.5 0.4 0.3)',
            'color(rec2020 0.5 0.3 0.2)',
            'color(xyz 0.2 0.2 0.2)',
            'color(xyz-d65 0.2 0.2 0.2)',
            'color(xyz-d50 0.2 0.2 0.2)',
            'rgb(none 0 0)',
            'hsl(none 50% 50%)',
            'oklch(0.7 none 200)',
            'rgb(255 0 0 / none)',
            'hsl(210deg 50% 50%)',
            'light-dark(#fff,#000)',
            'color-mix(in srgb, red 50%, blue)',
            'color-mix(in srgb, 40% red, blue)',
            'color-mix(in oklab, red, blue)',
            'color-mix(in oklch, red, blue)',
            'color-mix(in oklch longer hue, 40% #fff, #0076b6 60%)',
            'color-mix(in oklch shorter hue, red, blue)',
            'color-mix(in oklch longer hue, red, blue)',
            'color-mix(in lab, #ff0000 30%, #0000ff)',
            'color-mix(in lch increasing hue, red, blue)',
            'color-mix(in hsl decreasing hue, red, blue)',
            'color-mix(in hwb, red, blue)',
            'color-mix(in display-p3, red 50%, blue)',
        ];
        const s03VarColors = [
            'var(--a, var(--b))',
            'var(--a, rgb(1,2,3))',
            'var(--a, white)',
            'rgba(var(--x), 0.5)',
            'rgb(var(--r) var(--g) var(--b) / var(--a, 0.5))',
            'rgba(var(--rgb, 0, 118, 182), 0.5)',
            'hsl(var(--h, 210deg), 50%, 50%)',
            'color(display-p3 var(--p3rgb) / 0.5)',
            'light-dark(rgba(var(--x), 0.5), color-mix(in srgb, 40% red, blue))',
            'color-mix(in oklch longer hue, 40% var(--a, #fff), var(--b) 60%)',
        ];
        const boundTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            ComputedTokens: {
                '--b': '#0076b6',
                '--x': '10, 20, 30',
                '--r': '0',
                '--g': '118',
                '--b-ch': '182',
                '--p3rgb': '1 0 0',
            },
        });
        // Spot-check exact conversions
        expect(ResolveConcreteColor('tomato', 'light', boundTheme.CssTokens)).toBe('#ff6347');
        expect(ResolveConcreteColor('rebeccapurple', 'light', boundTheme.CssTokens)).toBe('#663399');
        expect(ResolveConcreteColor('rgb(none 0 0)', 'light', boundTheme.CssTokens)).toBe('#000000');
        expect(ResolveConcreteColor('color(display-p3 1 0 0)', 'light', boundTheme.CssTokens)).toBe('#ff0000');
        expect(ResolveConcreteColor('hwb(240 20% 20%)', 'light', boundTheme.CssTokens)).toBe('#3333cc');
        expect(ResolveConcreteColor('hwb(200 10% 20%)', 'light', boundTheme.CssTokens)).toBe('#1a90cc');
        expect(ResolveConcreteColor('oklch(0.7 0.1 200)', 'light', boundTheme.CssTokens)).toBe('#40b1b7');
        expect(ResolveConcreteColor('lab(50% 20 30)', 'light', boundTheme.CssTokens)).toBe('#a16945');
        expect(ResolveConcreteColor('color-mix(in oklch shorter hue, red, blue)', 'light', boundTheme.CssTokens)).not.toBe(
            ResolveConcreteColor('color-mix(in oklch longer hue, red, blue)', 'light', boundTheme.CssTokens),
        );

        const allColors = [...concreteColors, ...s03VarColors.map((c) => c.replace('var(--b) /', 'var(--b-ch) /'))];
        for (const AccentColor of allColors) {
            const doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: 'css4-color-rt',
                Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Color', AccentColor, Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 }, Ports: [] }],
                Edges: [],
                Groups: [],
            };
            expect(ValidateDiagramDocument(doc)).toEqual([]);
            const scene = BuildDiagramScene(doc, undefined, boundTheme);
            expect(scene.Nodes[0]!.AccentColor).toMatch(HEX_COLOR_RE);
            assertNoCssExpressionsInScene(scene);
        }
    });

    it('enforces text and graphical contrast against resolved Page.BackgroundToken, group fills, and mixed dark/light themes (F-3)', () => {
        for (const bgToken of ['--mj-brand-secondary', '--mj-text-primary', '--mj-brand-primary']) {
            const doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: 'contrast-bg',
                Pages: [{ ID: 'p1', Name: 'Bg', Order: 0, BackgroundToken: bgToken }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
                Groups: [
                    { ID: 'g1', Kind: 'group', Label: 'Zone', PageID: 'p1', LayerID: 'l1', Position: { X: 220, Y: 20 }, Size: { Width: 200, Height: 180 } },
                ],
                Nodes: [
                    { ID: 'a-page', Kind: 'actor', Label: 'Reviewer', Subtitle: 'External', PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 40 }, Size: { Width: 100, Height: 120 }, Ports: [] },
                    { ID: 'a-group', Kind: 'actor', Label: 'Member', Subtitle: 'Grouped', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Position: { X: 260, Y: 60 }, Size: { Width: 100, Height: 120 }, Ports: [] },
                    { ID: 'p-node', Kind: 'process', Label: 'Step', PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 220 }, Size: { Width: 140, Height: 60 }, Ports: [] },
                ],
                Edges: [
                    { ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a-page', TargetNodeID: 'p-node', StartMarker: 'zero-or-one', EndMarker: 'open-diamond' },
                ],
            };
            const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);
            const pageActor = scene.Nodes.find((n) => n.ID === 'a-page')!;
            const groupActor = scene.Nodes.find((n) => n.ID === 'a-group')!;
            const grp = scene.Groups[0]!;
            const edge = scene.Edges[0]!;

            // Top-level actor label, subtitle, and strokes contrast against page background
            expect(ComputeDiagramContrastRatio(pageActor.TextRuns[0]!.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(pageActor.SubtitleRuns[0]!.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const p of pageActor.Paths) {
                expect(ComputeDiagramContrastRatio(p.Stroke, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // Default edge stroke and marker strokes contrast against page background
            expect(ComputeDiagramContrastRatio(edge.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            for (const m of [edge.StartMarker, edge.EndMarker]) {
                for (const p of m!.Paths) {
                    if (p.Stroke !== 'none') {
                        expect(ComputeDiagramContrastRatio(p.Stroke, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
                    }
                    if (p.Fill !== 'none' && p.Stroke !== 'none') {
                        expect(ComputeDiagramContrastRatio(p.Stroke, p.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
                    }
                }
            }

            // Grouped actor contrasts against both raw group body fill and composited fill
            const grpRawFill = grp.Paths[0]!.Fill;
            const grpComposited = MixDiagramColors(grpRawFill, scene.Background, grp.Paths[0]!.FillOpacity ?? 1);
            for (const bg of [grpRawFill, grpComposited]) {
                expect(ComputeDiagramContrastRatio(groupActor.TextRuns[0]!.Color, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
                expect(ComputeDiagramContrastRatio(groupActor.SubtitleRuns[0]!.Color, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
                for (const p of groupActor.Paths) {
                    expect(ComputeDiagramContrastRatio(p.Stroke, bg)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
                }
            }
        }

        // Mixed dark-background / light-surface BrandTheme
        const mixedTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: { BackgroundColor: '#0f172a', SurfaceColor: '#ffffff' },
        });
        const mixedDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'mixed-theme',
            Nodes: [
                { ID: 'act', Kind: 'actor', Label: 'Operator', Subtitle: 'On Dark Canvas', Position: { X: 20, Y: 20 }, Size: { Width: 110, Height: 120 }, Ports: [] },
                { ID: 'proc', Kind: 'process', Label: 'Light Card', Subtitle: 'On White Surface', Position: { X: 220, Y: 40 }, Size: { Width: 150, Height: 70 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'act', TargetNodeID: 'proc' }],
            Groups: [],
        };
        const mixedScene = BuildDiagramScene(mixedDoc, undefined, mixedTheme);
        const mixedActor = mixedScene.Nodes.find((n) => n.ID === 'act')!;
        const mixedProc = mixedScene.Nodes.find((n) => n.ID === 'proc')!;
        expect(ComputeDiagramContrastRatio(mixedActor.TextRuns[0]!.Color, '#0f172a')).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(mixedActor.SubtitleRuns[0]!.Color, '#0f172a')).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        for (const p of mixedActor.Paths) {
            expect(ComputeDiagramContrastRatio(p.Stroke, '#0f172a')).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }
        expect(ComputeDiagramContrastRatio(mixedScene.Edges[0]!.Color, '#0f172a')).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(mixedProc.TextRuns[0]!.Color, '#ffffff')).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
    });

    it('strictly encloses TextBox, CardSlotBox, and text baselines inside all 19 shape kinds at small sizes (F-4)', () => {
        const smallSizes = [
            { Width: 40, Height: 24 },
            { Width: 80, Height: 30 },
            { Width: 100, Height: 40 },
            { Width: 120, Height: 30 },
            { Width: 120, Height: 40 },
            { Width: 120, Height: 60 },
            { Width: 80, Height: 100 },
        ];
        for (const kind of ALL_SHAPES) {
            for (const sz of smallSizes) {
                const rect = { X: 15, Y: 25, Width: sz.Width, Height: sz.Height };
                for (const hasCard of [false, true]) {
                    const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(kind, rect, hasCard);
                    expect(IsRectInsideBounds(TextBox, rect)).toBe(true);
                    if (CardSlotBox) {
                        expect(IsRectInsideBounds(CardSlotBox, rect)).toBe(true);
                        expect(CardSlotBox.Width).toBeGreaterThanOrEqual(24);
                        expect(CardSlotBox.Height).toBeGreaterThanOrEqual(18);
                        expect(CardSlotBox.Y).toBeGreaterThanOrEqual(TextBox.Y + TextBox.Height);
                    }
                }
            }
        }

        // Exact F-4 repro shapes with a card: slot must be omitted rather than overflowing
        const reproCases: Array<{ Kind: DiagramShapeKind; Width: number; Height: number }> = [
            { Kind: 'process', Width: 120, Height: 40 },
            { Kind: 'card', Width: 120, Height: 30 },
            { Kind: 'sticky', Width: 100, Height: 40 },
            { Kind: 'actor', Width: 80, Height: 100 },
            { Kind: 'database', Width: 120, Height: 60 },
        ];
        for (const c of reproCases) {
            const doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: `short-${c.Kind}`,
                Nodes: [{
                    ID: 'n1', Kind: c.Kind, Label: 'Short Node', Subtitle: 'Sub',
                    Position: { X: 0, Y: 0 }, Size: { Width: c.Width, Height: c.Height }, Ports: [],
                    Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'Orders', Display: 'kpi' },
                }],
                Edges: [], Groups: [],
            };
            const scene = BuildDiagramScene(doc);
            const node = scene.Nodes[0]!;
            expect(node.CardSlot).toBeUndefined();
            for (const run of [...node.TextRuns, ...node.SubtitleRuns]) {
                expect(run.Y).toBeGreaterThanOrEqual(node.Bounds.Y);
                expect(run.Y).toBeLessThanOrEqual(node.Bounds.Y + node.Bounds.Height);
            }
        }

        // End-to-end enclosure check across all 19 shapes at compact 110x44 with card and subtitle, plus compact callout annotation
        const allSmallDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'all-19-small',
            Pages: [
                { ID: 'p1', Name: 'Main', Order: 0 },
                { ID: 'p2', Name: 'Target', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Base', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: ALL_SHAPES.map((kind, idx) => ({
                ID: `n-${idx}`, Kind: kind, Label: `Label ${kind}`, Subtitle: 'Sub',
                PageID: 'p1', LayerID: 'l1',
                ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}),
                Position: { X: (idx % 5) * 140, Y: Math.floor(idx / 5) * 70 },
                Size: { Width: 110, Height: 44 }, Ports: [],
                Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'Orders', Display: 'summary' },
            })),
            Edges: [],
            Groups: [],
            Annotations: [{
                ID: 'ann-short', Kind: 'callout', Text: 'Short callout', PageID: 'p1', LayerID: 'l1',
                Position: { X: 0, Y: 350 }, Size: { Width: 100, Height: 40 },
                Card: { Kind: 'Artifact', ArtifactID: 'a1', Display: 'link' },
            }],
        };
        const allSmallScene = BuildDiagramScene(allSmallDoc);
        expect(allSmallScene.Annotations[0]!.CardSlot).toBeUndefined();
        for (const run of allSmallScene.Annotations[0]!.TextRuns) {
            expect(run.Y).toBeGreaterThanOrEqual(350);
            expect(run.Y).toBeLessThanOrEqual(390);
        }
        for (const node of allSmallScene.Nodes) {
            if (node.CardSlot) {
                expect(IsRectInsideBounds(node.CardSlot.Bounds, node.Bounds)).toBe(true);
                for (const run of node.CardSlot.PlaceholderRuns) {
                    expect(run.Y).toBeGreaterThanOrEqual(node.CardSlot.Bounds.Y);
                    expect(run.Y).toBeLessThanOrEqual(node.CardSlot.Bounds.Y + node.CardSlot.Bounds.Height);
                }
            }
            for (const run of [...node.TextRuns, ...node.SubtitleRuns]) {
                expect(run.Y).toBeGreaterThanOrEqual(node.Bounds.Y);
                expect(run.Y).toBeLessThanOrEqual(node.Bounds.Y + node.Bounds.Height);
            }
        }
    });

    it('deep-freezes exported themes and clones caller themes without freezing or aliasing them (F-5)', () => {
        for (const exportedTheme of [LIGHT_DIAGRAM_THEME, DARK_DIAGRAM_THEME]) {
            expect(Object.isFrozen(exportedTheme)).toBe(true);
            expect(Object.isFrozen(exportedTheme.Tones)).toBe(true);
            expect(Object.isFrozen(exportedTheme.Tones.brand)).toBe(true);
            expect(Object.isFrozen(exportedTheme.Statuses)).toBe(true);
            expect(Object.isFrozen(exportedTheme.Statuses.default)).toBe(true);
            expect(Object.isFrozen(exportedTheme.FontSubstitutions)).toBe(true);
            expect(Object.isFrozen(exportedTheme.CssTokens)).toBe(true);
        }

        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'theme-freeze',
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Alpha', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 }, Ports: [] }],
            Edges: [], Groups: [],
        };

        const darkScene = BuildDiagramScene(doc, undefined, DARK_DIAGRAM_THEME);
        expect(darkScene.Theme).not.toBe(DARK_DIAGRAM_THEME);
        expect(Object.isFrozen(darkScene.Theme)).toBe(true);
        expect(Object.isFrozen(darkScene.Theme.Tones)).toBe(true);
        expect(Object.isFrozen(darkScene.Theme.Tones.brand)).toBe(true);
        expect(Object.isFrozen(darkScene.Theme.Statuses)).toBe(true);
        expect(Object.isFrozen(darkScene.Theme.CssTokens)).toBe(true);

        const callerTheme = ResolveDiagramExportTheme({ Appearance: 'light' });
        const origAccent = callerTheme.Accent;
        const origBrandFill = callerTheme.Tones.brand.Fill;
        const callerScene = BuildDiagramScene(doc, undefined, callerTheme);

        expect(callerScene.Theme).not.toBe(callerTheme);
        expect(Object.isFrozen(callerTheme)).toBe(false);
        expect(Object.isFrozen(callerTheme.Tones)).toBe(false);
        expect(Object.isFrozen(callerTheme.Tones.brand)).toBe(false);
        expect(Object.isFrozen(callerTheme.CssTokens)).toBe(false);

        callerTheme.Accent = '#123456';
        callerTheme.Tones.brand.Fill = '#654321';
        expect(callerScene.Theme.Accent).toBe(origAccent);
        expect(callerScene.Theme.Tones.brand.Fill).toBe(origBrandFill);
        expect(Object.isFrozen(callerScene.Theme)).toBe(true);
        expect(Object.isFrozen(callerScene.Theme.Tones)).toBe(true);
        expect(Object.isFrozen(callerScene.Theme.Tones.brand)).toBe(true);
        expect(Object.isFrozen(callerScene.Theme.CssTokens)).toBe(true);
    });

    it('appends portable sans/mono fallbacks for bare brand fonts like MJ Sans, MJ Mono, and Poppins while keeping ValidateDiagramFontStack strict (Cycle 3 F-1)', () => {
        // Exact palette & typography emitted by DeriveThemeFromBrandKit for metadata/brand-kits/.brand-kits.json
        const mjBrandTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: {
                PrimaryColor: '#0076B6',
                AccentColor: '#5CC0ED',
                BackgroundColor: '#ffffff',
                SurfaceColor: '#f8fafc',
                TextColor: '#0f172a',
                MutedTextColor: '#475569',
                HeadingFont: 'MJ Sans',
                BodyFont: 'MJ Sans',
                MonoFont: 'MJ Mono',
            },
        });
        expect(mjBrandTheme.HeadingFont).toBe("'MJ Sans', Helvetica, Arial, sans-serif");
        expect(mjBrandTheme.BodyFont).toBe("'MJ Sans', Helvetica, Arial, sans-serif");
        expect(mjBrandTheme.MonoFont).toBe("'MJ Mono', 'Courier New', Courier, monospace");
        expect(mjBrandTheme.FontSubstitutions).toEqual(['MJ Sans -> Helvetica', 'MJ Mono -> Courier']);
        expect(() => ValidateResolvedDiagramTheme(mjBrandTheme)).not.toThrow();
        assertThemeMeetsContrastTargets(mjBrandTheme);

        // Bare non-KNOWN family like Poppins and explicit MonoFont option
        const poppinsTheme = ResolveDiagramExportTheme({
            Appearance: 'dark',
            BrandTheme: { HeadingFont: 'Poppins', BodyFont: 'Plus Jakarta Sans' },
            MonoFont: 'MJ Mono',
        });
        expect(poppinsTheme.HeadingFont).toBe('Poppins, Helvetica, Arial, sans-serif');
        expect(poppinsTheme.BodyFont).toBe("'Plus Jakarta Sans', Helvetica, Arial, sans-serif");
        expect(poppinsTheme.MonoFont).toBe("'MJ Mono', 'Courier New', Courier, monospace");
        expect(poppinsTheme.FontSubstitutions).toEqual([
            'Poppins -> Helvetica',
            'Plus Jakarta Sans -> Helvetica',
            'MJ Mono -> Courier',
        ]);

        // Builds a full scene with the shipped MemberJunction Brand Kit without throwing
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'mj-brand-scene',
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Branded Step', Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 70 }, Ports: [] }],
            Edges: [],
            Groups: [],
        };
        const scene = BuildDiagramScene(doc, undefined, mjBrandTheme);
        expect(scene.Theme.HeadingFont).toBe("'MJ Sans', Helvetica, Arial, sans-serif");
        assertNoCssExpressionsInScene(scene);

        // Unsafe or malformed stacks are still rejected by ResolveDiagramExportTheme
        for (const unsafeFont of [
            '',
            '   ',
            'url(https://cdn.example/font.woff2)',
            "'Unclosed",
            'cursive',
            'fantasy',
            'Arial; color: red',
            '12px',
            'var(--missing-brand-font)',
        ]) {
            expect(() => ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: unsafeFont } })).toThrow();
        }

        // Serialization validator remains strict for bare families without portable fallbacks
        expect(() => ValidateDiagramFontStack('MJ Sans')).toThrow(/portable fallback/i);
        expect(() => ValidateDiagramFontStack('MJ Mono')).toThrow(/portable fallback/i);
        expect(() => ValidateDiagramFontStack('Poppins')).toThrow(/portable fallback/i);
        expect(() => ValidateResolvedDiagramTheme({ ...LIGHT_DIAGRAM_THEME, HeadingFont: 'MJ Sans' })).toThrow(/portable fallback/i);
    });

    it('strictly encloses all four card-slot and text-box corners inside the drawn outline path of every closed shape at normal and large sizes (Cycle 3 F-2)', () => {
        // Flatten world-space M/L/C/Z path string to dense polygon vertices
        const flattenPathToPolygon = (pathD: string): Array<{ X: number; Y: number }> => {
            const tokens = pathD.match(/[MLCZmlcz]|-?\d+(?:\.\d+)?/g) ?? [];
            const pts: Array<{ X: number; Y: number }> = [];
            let i = 0;
            let cx = 0;
            let cy = 0;
            let sx = 0;
            let sy = 0;
            while (i < tokens.length) {
                const cmd = tokens[i++]!;
                if (cmd === 'M') {
                    cx = Number(tokens[i++]!);
                    cy = Number(tokens[i++]!);
                    sx = cx;
                    sy = cy;
                    pts.push({ X: cx, Y: cy });
                } else if (cmd === 'L') {
                    cx = Number(tokens[i++]!);
                    cy = Number(tokens[i++]!);
                    pts.push({ X: cx, Y: cy });
                } else if (cmd === 'C') {
                    const x1 = Number(tokens[i++]!), y1 = Number(tokens[i++]!);
                    const x2 = Number(tokens[i++]!), y2 = Number(tokens[i++]!);
                    const x3 = Number(tokens[i++]!), y3 = Number(tokens[i++]!);
                    const steps = 48;
                    for (let s = 1; s <= steps; s++) {
                        const t = s / steps;
                        const mt = 1 - t;
                        pts.push({
                            X: mt ** 3 * cx + 3 * mt ** 2 * t * x1 + 3 * mt * t ** 2 * x2 + t ** 3 * x3,
                            Y: mt ** 3 * cy + 3 * mt ** 2 * t * y1 + 3 * mt * t ** 2 * y2 + t ** 3 * y3,
                        });
                    }
                    cx = x3;
                    cy = y3;
                } else if (cmd === 'Z') {
                    if (pts.length > 0 && (cx !== sx || cy !== sy)) pts.push({ X: sx, Y: sy });
                    cx = sx;
                    cy = sy;
                }
            }
            return pts;
        };

        const pointStrictlyInsidePolygon = (px: number, py: number, poly: ReadonlyArray<{ X: number; Y: number }>): boolean => {
            let inside = false;
            let minDist = Infinity;
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                const a = poly[j]!;
                const b = poly[i]!;
                const dx = b.X - a.X;
                const dy = b.Y - a.Y;
                const lenSq = dx * dx + dy * dy;
                const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - a.X) * dx + (py - a.Y) * dy) / lenSq)) : 0;
                minDist = Math.min(minDist, Math.hypot(px - (a.X + t * dx), py - (a.Y + t * dy)));
                const intersects = (a.Y > py) !== (b.Y > py) && px < ((b.X - a.X) * (py - a.Y)) / (b.Y - a.Y) + a.X;
                if (intersects) inside = !inside;
            }
            return inside && minDist > 0.25;
        };

        const rectCorners = (r: { X: number; Y: number; Width: number; Height: number }) => [
            { X: r.X, Y: r.Y },
            { X: r.X + r.Width, Y: r.Y },
            { X: r.X, Y: r.Y + r.Height },
            { X: r.X + r.Width, Y: r.Y + r.Height },
        ];

        const closedShapes: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'table', 'card', 'custom',
        ];
        const sizes = [
            { Width: 220, Height: 140 },
            { Width: 440, Height: 280 },
            { Width: 600, Height: 160 },
            { Width: 176, Height: 112 },
            { Width: 160, Height: 260 },
        ];

        for (const kind of closedShapes) {
            for (const sz of sizes) {
                const doc: DiagramDocument = {
                    SchemaVersion: 2,
                    ID: `silhouette-${kind}-${sz.Width}x${sz.Height}`,
                    Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }, { ID: 'p2', Name: 'Ref', Order: 1 }],
                    Layers: [
                        { ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false },
                        { ID: 'l2', PageID: 'p2', Name: 'Base', Order: 0, Visible: true, Locked: false },
                    ],
                    Nodes: [{
                        ID: 'n1', Kind: kind, Label: `Shape ${kind}`, PageID: 'p1', LayerID: 'l1',
                        ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}),
                        Position: { X: 0, Y: 0 }, Size: sz, Ports: [],
                        Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'Orders', Display: 'kpi' },
                    }],
                    Edges: [], Groups: [],
                };
                const scene = BuildDiagramScene(doc, 'p1');
                const node = scene.Nodes[0]!;
                const outlinePoly = flattenPathToPolygon(node.Paths[0]!.PathD);
                const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(kind, node.Bounds, true);

                // At 220x140 and 440x280, every closed shape fits a non-empty card slot strictly inside its outline
                if ((sz.Width === 220 && sz.Height === 140) || (sz.Width === 440 && sz.Height === 280)) {
                    expect(node.CardSlot, `${kind} at ${sz.Width}x${sz.Height} should fit a card slot`).toBeDefined();
                }

                for (const box of [TextBox, ...(CardSlotBox ? [CardSlotBox] : []), ...(node.CardSlot ? [node.CardSlot.Bounds] : [])]) {
                    for (const corner of rectCorners(box)) {
                        expect(
                            pointStrictlyInsidePolygon(corner.X, corner.Y, outlinePoly),
                            `${kind} ${sz.Width}x${sz.Height} corner (${corner.X},${corner.Y}) must be strictly inside outline`,
                        ).toBe(true);
                    }
                    // Verify fold clearance on sticky (above fy or left of fx) and note (left of x2-f)
                    if (kind === 'sticky') {
                        const aboveFold = box.Y + box.Height < sz.Height * 0.75;
                        const leftOfFold = box.X + box.Width < sz.Width * 0.8;
                        expect(aboveFold || leftOfFold).toBe(true);
                    }
                    if (kind === 'note') {
                        const f = Math.min(16, sz.Width * 0.25, sz.Height * 0.25);
                        expect(box.X + box.Width).toBeLessThan(sz.Width - f);
                    }
                }
            }
        }

        // Wide short sticky (220x60) falls back to left-of-fold slot strictly inside outline
        const shortWideSticky: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'sticky-left-fold',
            Nodes: [{
                ID: 's1', Kind: 'sticky', Label: 'Sticky',
                Position: { X: 0, Y: 0 }, Size: { Width: 220, Height: 60 }, Ports: [],
                Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'Orders', Display: 'kpi' },
            }],
            Edges: [], Groups: [],
        };
        const stickyScene = BuildDiagramScene(shortWideSticky);
        const stickyNode = stickyScene.Nodes[0]!;
        expect(stickyNode.CardSlot).toBeDefined();
        expect(stickyNode.CardSlot!.Bounds.X + stickyNode.CardSlot!.Bounds.Width).toBeLessThan(220 * 0.8);
        const stickyPoly = flattenPathToPolygon(stickyNode.Paths[0]!.PathD);
        for (const c of rectCorners(stickyNode.CardSlot!.Bounds)) {
            expect(pointStrictlyInsidePolygon(c.X, c.Y, stickyPoly)).toBe(true);
        }

        // Small decision (100x60) omits slot rather than poking outside diamond
        const smallDecision = ComputeShapeContentBoxes('decision', { X: 0, Y: 0, Width: 100, Height: 60 }, true);
        expect(smallDecision.CardSlotBox).toBeUndefined();
    });

    it('lays out multi-row badges on default, table, lifeline, and card-slot nodes and signals overflow explicitly (Cycle 3 F-3)', () => {
        const threeBadges = [
            { Label: 'Owner', Value: 'Claire', Tone: 'neutral' as const },
            { Label: 'SLA', Value: '2d', Tone: 'info' as const },
            { Label: 'Risk', Value: 'High', Tone: 'error' as const },
        ];
        const sixBadges = [
            ...threeBadges,
            { Label: 'Region', Value: 'EMEA', Tone: 'brand' as const },
            { Label: 'Audit', Value: 'Pass', Tone: 'success' as const },
            { Label: 'Queue', Value: 'P1', Tone: 'warning' as const },
        ];

        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'badges-suite',
            Nodes: [
                // Default 220x92 process node with Owner, SLA, and error-toned Risk
                {
                    ID: 'proc-220', Kind: 'process', Label: 'Approve Invoice', Subtitle: 'Finance review',
                    Position: { X: 0, Y: 0 }, Size: { Width: 220, Height: 92 }, Ports: [],
                    Badges: threeBadges,
                },
                // 180x92 process node wraps Owner/SLA/Risk cleanly across 2 rows
                {
                    ID: 'proc-180', Kind: 'process', Label: 'Verify PO', Subtitle: 'Ops check',
                    Position: { X: 260, Y: 0 }, Size: { Width: 180, Height: 92 }, Ports: [],
                    Badges: threeBadges,
                },
                // Tall 220x180 process node renders all 6 badges across multiple rows
                {
                    ID: 'proc-multi', Kind: 'process', Label: 'Full Audit',
                    Position: { X: 480, Y: 0 }, Size: { Width: 220, Height: 180 }, Ports: [],
                    Badges: sixBadges,
                },
                // Compact 180x92 process node with 6 badges overflows explicitly with +N badge & HiddenBadgeCount
                {
                    ID: 'proc-overflow', Kind: 'process', Label: 'Tight Node', Subtitle: 'Many tags',
                    Position: { X: 0, Y: 140 }, Size: { Width: 180, Height: 92 }, Ports: [],
                    Badges: sixBadges,
                },
                // Default 168x64 start-end keeps badges cleanly without reserve/draw mismatch
                {
                    ID: 'se-default', Kind: 'start-end', Label: 'Start',
                    Position: { X: 220, Y: 140 }, Size: { Width: 168, Height: 64 }, Ports: [],
                    Badges: [{ Label: 'SLA', Value: '2d', Tone: 'info' }, { Label: 'Risk', Value: 'Low', Tone: 'success' }],
                },
                // Tiny 100x34 process node cannot fit any badge: reserves 0 height and reports HiddenBadgeCount
                {
                    ID: 'tiny-none', Kind: 'process', Label: 'Tiny',
                    Position: { X: 420, Y: 140 }, Size: { Width: 100, Height: 34 }, Ports: [],
                    Badges: threeBadges,
                },
                // Table node keeps multi-row badges in table body
                {
                    ID: 'tbl-badges', Kind: 'table', Label: 'Invoices',
                    Position: { X: 0, Y: 280 }, Size: { Width: 240, Height: 150 }, Ports: [],
                    Badges: sixBadges,
                },
                // Lifeline node keeps badges in head box
                {
                    ID: 'life-badges', Kind: 'lifeline', Label: 'Billing API',
                    Position: { X: 280, Y: 280 }, Size: { Width: 200, Height: 200 }, Ports: [],
                    Badges: [{ Label: 'SLA', Value: '99.9%', Tone: 'success' }],
                },
                // Node with BOTH a CardSlot and Badges renders both cleanly without overlap
                {
                    ID: 'card-and-badges', Kind: 'card', Label: 'Revenue KPI',
                    Position: { X: 520, Y: 280 }, Size: { Width: 220, Height: 140 }, Ports: [],
                    Badges: [{ Label: 'Owner', Value: 'Claire', Tone: 'brand' }, { Label: 'Risk', Value: 'High', Tone: 'error' }],
                    Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'Orders', Display: 'kpi' },
                },
                // Process node with BOTH a CardSlot and Badges renders both cleanly without overlap
                {
                    ID: 'proc-card-badges', Kind: 'process', Label: 'Review Deal',
                    Position: { X: 780, Y: 280 }, Size: { Width: 220, Height: 140 }, Ports: [],
                    Badges: [{ Label: 'SLA', Value: '1d', Tone: 'info' }, { Label: 'Risk', Value: 'High', Tone: 'error' }],
                    Card: { Kind: 'SavedQuery', QueryID: 'q1', Display: 'summary' },
                },
            ],
            Edges: [], Groups: [],
        };

        const scene = BuildDiagramScene(doc);
        const byId = (id: string) => scene.Nodes.find((n) => n.ID === id)!;

        // 220x92 default process keeps Owner, SLA, and error-toned Risk
        const p220 = byId('proc-220');
        expect(p220.Badges.map((b) => b.Label)).toEqual(['Owner', 'SLA', 'Risk']);
        expect(p220.Badges.find((b) => b.Label === 'Risk')?.Tone).toBe('error');
        expect(p220.HiddenBadgeCount).toBe(0);
        expect(p220.BadgesTruncated).toBe(false);

        // 180x92 process wraps across 2 rows and keeps all 3 badges
        const p180 = byId('proc-180');
        expect(p180.Badges.map((b) => b.Label)).toEqual(['Owner', 'SLA', 'Risk']);
        expect(new Set(p180.Badges.map((b) => b.Bounds.Y)).size).toBe(2);
        expect(p180.HiddenBadgeCount).toBe(0);
        expect(p180.BadgesTruncated).toBe(false);

        // Multi-row tall node renders all 6 badges on >= 2 distinct rows
        const pMulti = byId('proc-multi');
        expect(pMulti.Badges).toHaveLength(6);
        expect(new Set(pMulti.Badges.map((b) => b.Bounds.Y)).size).toBeGreaterThanOrEqual(2);
        expect(pMulti.HiddenBadgeCount).toBe(0);
        expect(pMulti.BadgesTruncated).toBe(false);

        // Overflow node renders +N pill, exposes HiddenBadgeCount & BadgesTruncated, and preserves exact count
        const pOver = byId('proc-overflow');
        expect(pOver.BadgesTruncated).toBe(true);
        expect(pOver.HiddenBadgeCount).toBeGreaterThan(0);
        const overflowPill = pOver.Badges[pOver.Badges.length - 1]!;
        expect(overflowPill.IsOverflow).toBe(true);
        expect(overflowPill.Text).toBe(`+${pOver.HiddenBadgeCount}`);
        expect(pOver.Badges.filter((b) => !b.IsOverflow).length + pOver.HiddenBadgeCount).toBe(sixBadges.length);

        // Default 168x64 start-end renders badges (no reserve/draw mismatch)
        const se = byId('se-default');
        expect(se.Badges.length).toBeGreaterThanOrEqual(2);
        expect(se.HiddenBadgeCount).toBe(0);
        expect(se.BadgesTruncated).toBe(false);

        // Tiny node reserves 0 height for badges and reports all 3 as hidden
        const tiny = byId('tiny-none');
        expect(tiny.Badges).toEqual([]);
        expect(tiny.HiddenBadgeCount).toBe(3);
        expect(tiny.BadgesTruncated).toBe(true);
        expect(tiny.TextRuns.length).toBe(1);

        // Table renders all 6 badges across rows inside table body below header
        const tbl = byId('tbl-badges');
        expect(tbl.Badges).toHaveLength(6);
        expect(tbl.HiddenBadgeCount).toBe(0);
        expect(tbl.BadgesTruncated).toBe(false);
        for (const b of tbl.Badges) {
            expect(b.Bounds.Y).toBeGreaterThanOrEqual(tbl.Bounds.Y + 34);
            expect(IsRectInsideBounds(b.Bounds, tbl.Bounds)).toBe(true);
        }

        // Lifeline renders badge cleanly inside head box
        const life = byId('life-badges');
        expect(life.Badges).toHaveLength(1);
        expect(life.HiddenBadgeCount).toBe(0);
        expect(life.Badges[0]!.Bounds.Y + life.Badges[0]!.Bounds.Height).toBeLessThanOrEqual(life.Bounds.Y + 44);

        // Card-slot nodes keep BOTH CardSlot and Badges with zero overlap
        for (const id of ['card-and-badges', 'proc-card-badges']) {
            const cn = byId(id);
            expect(cn.CardSlot).toBeDefined();
            expect(cn.Badges).toHaveLength(2);
            expect(cn.HiddenBadgeCount).toBe(0);
            expect(cn.BadgesTruncated).toBe(false);
            for (const b of cn.Badges) {
                expect(IsRectInsideBounds(b.Bounds, cn.Bounds)).toBe(true);
                expect(ClipRectToBounds(b.Bounds, cn.CardSlot!.Bounds)).toBeNull();
            }
        }
    });

    it('splits group header width between title and subtitle without overlap, truncating or omitting subtitle first (Cycle 3 F-4)', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'group-header-split',
            Groups: [
                // 300px swimlane repro from F-4
                {
                    ID: 'g-300', Kind: 'swimlane',
                    Label: 'Human Resources Operations',
                    Subtitle: 'Weekly approvals and exceptions',
                    Position: { X: 0, Y: 0 }, Size: { Width: 300, Height: 180 },
                },
                // 440px default palette swimlane repro from F-4
                {
                    ID: 'g-440', Kind: 'swimlane',
                    Label: 'Accounts Payable Processing and Review',
                    Subtitle: 'Owner: Claire Whitmore, Finance Operations',
                    Position: { X: 0, Y: 220 }, Size: { Width: 440, Height: 240 },
                },
                // Narrow 180px group omits subtitle so title stays legible
                {
                    ID: 'g-narrow', Kind: 'group',
                    Label: 'Human Resources Operations',
                    Subtitle: 'Weekly approvals',
                    Position: { X: 480, Y: 0 }, Size: { Width: 180, Height: 140 },
                },
                // Wide 600px group fits both without truncation
                {
                    ID: 'g-wide', Kind: 'swimlane',
                    Label: 'Intake',
                    Subtitle: 'ICF Desk',
                    Position: { X: 480, Y: 220 }, Size: { Width: 600, Height: 180 },
                },
            ],
            Nodes: [], Edges: [],
        };

        const scene = BuildDiagramScene(doc);
        const byId = (id: string) => scene.Groups.find((g) => g.ID === id)!;

        for (const id of ['g-300', 'g-440']) {
            const g = byId(id);
            expect(g.TextRuns).toHaveLength(2);
            expect(g.TextTruncated).toBe(true);
            const titleRun = g.TextRuns[0]!;
            const subRun = g.TextRuns[1]!;
            // Title is preserved intact; subtitle is truncated first
            expect(titleRun.Text.endsWith('…')).toBe(false);
            expect(subRun.Text.endsWith('…')).toBe(true);
            const titleRight = titleRun.X + titleRun.Width;
            const subLeft = subRun.X - subRun.Width;
            expect(subLeft - titleRight).toBeGreaterThanOrEqual(11.5);
        }

        // Narrow group omits subtitle and flags TextTruncated
        const narrow = byId('g-narrow');
        expect(narrow.TextRuns).toHaveLength(1);
        expect(narrow.TextTruncated).toBe(true);

        // Wide group renders both intact with TextTruncated: false
        const wide = byId('g-wide');
        expect(wide.TextRuns).toHaveLength(2);
        expect(wide.TextTruncated).toBe(false);
        expect(wide.TextRuns[0]!.Text).toBe('Intake');
        expect(wide.TextRuns[1]!.Text).toBe('ICF Desk');
        expect((wide.TextRuns[1]!.X - wide.TextRuns[1]!.Width) - (wide.TextRuns[0]!.X + wide.TextRuns[0]!.Width)).toBeGreaterThanOrEqual(12);
    });

    it('checks label annotations and default edge strokes against painted groups and nodes, adding opaque label backing on mixed backdrops (Cycle 3 F-5)', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'mixed-backdrop-contrast',
            Pages: [{ ID: 'p1', Name: 'Dark Canvas', Order: 0, BackgroundToken: '--mj-brand-secondary' }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [{
                ID: 'g-light', Kind: 'group', Label: 'Light Zone',
                PageID: 'p1', LayerID: 'l1',
                Position: { X: 20, Y: 20 }, Size: { Width: 380, Height: 240 },
            }],
            Nodes: [
                { ID: 'n-in-1', Kind: 'process', Label: 'In 1', PageID: 'p1', LayerID: 'l1', GroupID: 'g-light', Position: { X: 40, Y: 70 }, Size: { Width: 110, Height: 50 }, Ports: [] },
                { ID: 'n-in-2', Kind: 'process', Label: 'In 2', PageID: 'p1', LayerID: 'l1', GroupID: 'g-light', Position: { X: 250, Y: 70 }, Size: { Width: 110, Height: 50 }, Ports: [] },
                { ID: 'n-out', Kind: 'process', Label: 'Out', PageID: 'p1', LayerID: 'l1', Position: { X: 480, Y: 70 }, Size: { Width: 110, Height: 50 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e-inside', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n-in-1', TargetNodeID: 'n-in-2', Routing: 'straight' },
                { ID: 'e-cross', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n-in-2', TargetNodeID: 'n-out', Routing: 'straight', StartMarker: 'zero-or-one', EndMarker: 'open-diamond' },
            ],
            Annotations: [
                // Completely over the light group body
                { ID: 'lbl-in-group', Kind: 'label', Text: 'Inside Group Label', PageID: 'p1', LayerID: 'l1', Position: { X: 60, Y: 160 }, Size: { Width: 180, Height: 30 } },
                // Straddles light group body and dark #092340 page -> must receive opaque backing
                { ID: 'lbl-straddle', Kind: 'label', Text: 'Straddling Label', PageID: 'p1', LayerID: 'l1', Position: { X: 320, Y: 160 }, Size: { Width: 180, Height: 30 } },
                // Completely on dark #092340 page
                { ID: 'lbl-on-page', Kind: 'label', Text: 'On Dark Page', PageID: 'p1', LayerID: 'l1', Position: { X: 480, Y: 160 }, Size: { Width: 140, Height: 30 } },
            ],
        };

        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);
        const grp = scene.Groups[0]!;
        const grpRawFill = grp.Paths[0]!.Fill;
        const grpComposited = MixDiagramColors(grpRawFill, scene.Background, grp.Paths[0]!.FillOpacity ?? 1);
        expect(scene.Background).toBe('#092340');

        // 1. Label completely inside light group contrasts >= 4.5:1 against composited & raw group body
        const lblIn = scene.Annotations.find((a) => a.ID === 'lbl-in-group')!;
        expect(lblIn.Paths).toHaveLength(0);
        expect(ComputeDiagramContrastRatio(lblIn.TextRuns[0]!.Color, grpComposited)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(lblIn.TextRuns[0]!.Color, grpRawFill)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);

        // 2. Label straddling dark page + light group gets an opaque backing with >= 4.5:1 text contrast
        const lblStraddle = scene.Annotations.find((a) => a.ID === 'lbl-straddle')!;
        expect(lblStraddle.Paths).toHaveLength(1);
        expect(lblStraddle.Paths[0]!.Fill).toMatch(HEX_COLOR_RE);
        expect(lblStraddle.Paths[0]!.FillOpacity).toBeUndefined();
        expect(ComputeDiagramContrastRatio(lblStraddle.TextRuns[0]!.Color, lblStraddle.Paths[0]!.Fill)).toBeGreaterThanOrEqual(
            MIN_TEXT_CONTRAST_RATIO,
        );

        // 3. Label completely on dark page contrasts >= 4.5:1 against page background
        const lblPage = scene.Annotations.find((a) => a.ID === 'lbl-on-page')!;
        expect(lblPage.Paths).toHaveLength(0);
        expect(ComputeDiagramContrastRatio(lblPage.TextRuns[0]!.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);

        // 4. Edge inside group contrasts >= 3:1 against group body; edge crossing dark page + light group contrasts >= 3:1 against BOTH
        const edgeIn = scene.Edges.find((e) => e.ID === 'e-inside')!;
        expect(ComputeDiagramContrastRatio(edgeIn.Color, grpComposited)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(edgeIn.Color, grpRawFill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        const edgeCross = scene.Edges.find((e) => e.ID === 'e-cross')!;
        expect(ComputeDiagramContrastRatio(edgeCross.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(edgeCross.Color, grpComposited)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(edgeCross.Color, grpRawFill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        // Even with a light EdgeStroke override on the theme, crossing edge is adjusted to meet 3:1 on BOTH dark page and light group
        const lightStrokeTheme = ResolveDiagramExportTheme({ Appearance: 'light', TokenOverrides: { EdgeStroke: '#cbd5e1' }, EnforceContrast: false });
        const crossScene = BuildDiagramScene(doc, 'p1', lightStrokeTheme);
        const adjustedCross = crossScene.Edges.find((e) => e.ID === 'e-cross')!;
        expect(ComputeDiagramContrastRatio(adjustedCross.Color, crossScene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(adjustedCross.Color, grpComposited)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    });

    it('rejects translucent and CSS-function colors in AssertConcreteCssColor and ValidateResolvedDiagramTheme, and composites alpha in ResolveDiagramExportTheme without dropping it (Cycle 3 F-6)', () => {
        // AssertConcreteCssColor rejects transparent, translucent hex, and all CSS color functions / named colors
        for (const nonOpaqueHex of [
            'transparent',
            'rgba(255,0,0,.1)',
            'rgba(255, 0, 0, 1)',
            'rgb(255, 0, 0)',
            'oklch(0.9 0.1 20 / 0.3)',
            'oklch(0.9 0.1 20)',
            'hsl(210 100% 50%)',
            'red',
            '#ff000080',
            '#f004',
            '#ff0000ff',
        ]) {
            expect(() => AssertConcreteCssColor(nonOpaqueHex), `Expected AssertConcreteCssColor("${nonOpaqueHex}") to throw`).toThrow();
        }
        expect(AssertConcreteCssColor('#FFF')).toBe('#ffffff');
        expect(AssertConcreteCssColor('#0076B6')).toBe('#0076b6');

        // Caller-crafted DiagramResolvedTheme with transparent or translucent oklch fails closed in both ValidateResolvedDiagramTheme and BuildDiagramScene
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'theme-alpha-guard',
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Box', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 }, Ports: [] }],
            Edges: [], Groups: [],
        };
        const transparentTheme: DiagramResolvedTheme = { ...LIGHT_DIAGRAM_THEME, Background: 'transparent' };
        const translucentSurfaceTheme: DiagramResolvedTheme = { ...LIGHT_DIAGRAM_THEME, Surface: 'oklch(0.9 0.1 20 / 0.3)' };
        const rgbaAccentTheme: DiagramResolvedTheme = { ...LIGHT_DIAGRAM_THEME, Accent: 'rgba(255,0,0,.1)' };

        expect(() => ValidateResolvedDiagramTheme(transparentTheme)).toThrow(/translucent/i);
        expect(() => ValidateResolvedDiagramTheme(translucentSurfaceTheme)).toThrow(/non-concrete|non-hex/i);
        expect(() => ValidateResolvedDiagramTheme(rgbaAccentTheme)).toThrow(/non-concrete|non-hex/i);
        expect(() => BuildDiagramScene(doc, undefined, transparentTheme)).toThrow();
        expect(() => BuildDiagramScene(doc, undefined, translucentSurfaceTheme)).toThrow();
        expect(() => BuildDiagramScene(doc, undefined, rgbaAccentTheme)).toThrow();

        // Valid uppercase / 3-digit opaque hex in caller theme is normalized to lowercase #rrggbb on the cloned scene theme without mutating caller
        const shortHexTheme = CloneResolvedDiagramTheme(LIGHT_DIAGRAM_THEME);
        shortHexTheme.Background = '#FFF';
        shortHexTheme.Surface = '#F8FAFC';
        const normalizedScene = BuildDiagramScene(doc, undefined, shortHexTheme);
        expect(normalizedScene.Background).toBe('#ffffff');
        expect(normalizedScene.Theme.Background).toBe('#ffffff');
        expect(normalizedScene.Theme.Surface).toBe('#f8fafc');
        expect(shortHexTheme.Background).toBe('#FFF');
        assertNoCssExpressionsInScene(normalizedScene);

        // ResolveDiagramExportTheme composites translucent inputs over the backdrop instead of silently dropping alpha
        const compositedTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            TokenOverrides: {
                Background: 'transparent',
                Surface: 'rgba(255, 0, 0, 0.1)',
            },
            EnforceContrast: false,
        });
        expect(compositedTheme.Background).toBe('#ffffff');
        expect(compositedTheme.Surface).toBe('#ffe6e6');

        const compositedOklch = ResolveDiagramExportTheme({
            Appearance: 'light',
            TokenOverrides: { Surface: 'oklch(0.9 0.1 20 / 0.3)' },
            EnforceContrast: false,
        });
        expect(compositedOklch.Surface).toMatch(HEX_COLOR_RE);
        expect(compositedOklch.Surface).not.toBe(
            ResolveDiagramExportTheme({ Appearance: 'light', TokenOverrides: { Surface: 'oklch(0.9 0.1 20)' }, EnforceContrast: false }).Surface,
        );
    });

    it('uses monospace advance metrics across all scene text when heading or body theme fonts resolve to Courier (Cycle 4 F-1)', () => {
        const monoTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            HeadingFont: 'Courier New',
            BodyFont: 'JetBrains Mono',
        });
        expect(monoTheme.HeadingFont).toBe("'Courier New'");
        expect(monoTheme.BodyFont).toBe("'JetBrains Mono', 'Courier New', Courier, monospace");

        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'mono-metrics',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g-mono', Kind: 'swimlane',
                    Label: 'Utility Operations', Subtitle: 'Billing review queue',
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 0, Y: 0 }, Size: { Width: 360, Height: 260 },
                },
            ],
            Nodes: [
                // Exact F-1 repro: 200x80 process node labelled 'Utility billing list fulfillment'
                {
                    ID: 'n-repro', Kind: 'process',
                    Label: 'Utility billing list fulfillment',
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 0, Y: 300 }, Size: { Width: 200, Height: 80 }, Ports: [],
                },
                // Monospace title, subtitle, and badges with overflow pill
                {
                    ID: 'n-sub-badges', Kind: 'process',
                    Label: 'Billing validation step',
                    Subtitle: 'Manual exception verification queue',
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 20, Y: 52 }, Size: { Width: 200, Height: 120 }, Ports: [],
                    Badges: [
                        { Label: 'Owner', Value: 'Claire', Tone: 'info' },
                        { Label: 'SLA', Value: '24h', Tone: 'warning' },
                        { Label: 'Risk', Value: 'High', Tone: 'error' },
                        { Label: 'Queue', Value: 'Primary', Tone: 'brand' },
                    ],
                },
                // Compact card slot with monospace placeholder
                {
                    ID: 'n-card-mono', Kind: 'card',
                    Label: 'KPI Card',
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 240, Y: 52 }, Size: { Width: 112, Height: 120 }, Ports: [],
                    Card: { Kind: 'SavedQuery', QueryID: 'q-mono', Display: 'kpi' },
                },
            ],
            Edges: [
                {
                    ID: 'e-mono', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-repro', TargetNodeID: 'n-sub-badges',
                    Label: 'Utility billing fulfillment approval',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-mono', Kind: 'callout',
                    Text: 'Utility billing list fulfillment verification note',
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 240, Y: 300 }, Size: { Width: 160, Height: 90 },
                },
            ],
        };

        const scene = BuildDiagramScene(doc, undefined, monoTheme);

        // 1. Exact F-1 repro wraps onto >= 2 runs and every run fits TextBox at Courier 0.6em advance
        const repro = scene.Nodes.find((n) => n.ID === 'n-repro')!;
        const reproBox = ComputeShapeContentBoxes('process', repro.Bounds, false).TextBox;
        expect(repro.TextRuns.length).toBeGreaterThanOrEqual(2);
        expect(repro.TextTruncated).toBe(false);
        expect(repro.TextRuns.map((r) => r.Text).join(' ')).toBe('Utility billing list fulfillment');
        for (const run of repro.TextRuns) {
            const courierW = run.Text.length * 0.6 * run.FontSize;
            expect(courierW).toBeLessThanOrEqual(reproBox.Width);
            expect(run.X - courierW / 2).toBeGreaterThanOrEqual(repro.Bounds.X);
            expect(run.X + courierW / 2).toBeLessThanOrEqual(repro.Bounds.X + repro.Bounds.Width);
        }

        // Also confirm JetBrains Mono as HeadingFont triggers monospace measurement identically
        const jbTheme = ResolveDiagramExportTheme({ Appearance: 'light', HeadingFont: 'JetBrains Mono' });
        const jbScene = BuildDiagramScene(doc, undefined, jbTheme);
        const jbRepro = jbScene.Nodes.find((n) => n.ID === 'n-repro')!;
        expect(jbRepro.TextRuns.length).toBeGreaterThanOrEqual(2);
        for (const run of jbRepro.TextRuns) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(reproBox.Width);
        }

        // 2. Node title, subtitle, and badge runs fit their respective boxes at 0.6em
        const subNode = scene.Nodes.find((n) => n.ID === 'n-sub-badges')!;
        const subBox = ComputeShapeContentBoxes('process', subNode.Bounds, false).TextBox;
        for (const run of [...subNode.TextRuns, ...subNode.SubtitleRuns]) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(subBox.Width);
        }
        expect(subNode.Badges.length).toBeGreaterThan(0);
        for (const badge of subNode.Badges) {
            const innerW = badge.Bounds.Width - 12;
            expect(badge.TextRun.Text.length * 0.6 * badge.TextRun.FontSize).toBeLessThanOrEqual(innerW + 0.01);
            expect(IsRectInsideBounds(badge.Bounds, subNode.Bounds)).toBe(true);
        }

        // 3. Group header runs do not overlap and fit header width at 0.6em
        const grp = scene.Groups[0]!;
        const grpHeaderInnerW = grp.HeaderBounds.Width - 28;
        for (const run of grp.TextRuns) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(grpHeaderInnerW);
        }
        if (grp.TextRuns.length === 2) {
            const titleRight = grp.TextRuns[0]!.X + grp.TextRuns[0]!.Text.length * 0.6 * grp.TextRuns[0]!.FontSize;
            const subLeft = grp.TextRuns[1]!.X - grp.TextRuns[1]!.Text.length * 0.6 * grp.TextRuns[1]!.FontSize;
            expect(subLeft - titleRight).toBeGreaterThanOrEqual(11);
        }

        // 4. Edge label fits inside its pill inner box at Courier 0.6em advance
        const edge = scene.Edges[0]!;
        expect(edge.LabelBounds).toBeDefined();
        for (const run of edge.LabelRuns) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(edge.LabelBounds!.Width - 16 + 0.01);
        }

        // 5. Annotation text fits its text box at Courier 0.6em advance
        const ann = scene.Annotations[0]!;
        const annBox = ComputeShapeContentBoxes('callout', ann.Bounds, false).TextBox;
        for (const run of ann.TextRuns) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(annBox.Width);
        }

        // 6. Card slot placeholder wraps cleanly inside its narrow slot at Courier 0.6em advance
        const cardNode = scene.Nodes.find((n) => n.ID === 'n-card-mono')!;
        expect(cardNode.CardSlot).toBeDefined();
        expect(cardNode.CardSlot!.PlaceholderRuns.length).toBe(2);
        const slotPadX = Math.min(8, cardNode.CardSlot!.Bounds.Width * 0.12);
        const slotInnerW = cardNode.CardSlot!.Bounds.Width - slotPadX * 2;
        for (const run of cardNode.CardSlot!.PlaceholderRuns) {
            expect(run.Text.length * 0.6 * run.FontSize).toBeLessThanOrEqual(slotInnerW + 0.01);
        }
    });

    it('wraps multi-line, leading-newline, CJK, and over-300px edge labels accurately and sets LabelTruncated (Cycle 4 F-2)', () => {
        const longWrapLabel =
            'Approved by the regional finance review committee after quarterly audit verification and compliance sign-off';
        const extremeTruncLabel =
            'Line one exceeds the pill width with extensive approval justification text\n' +
            'Line two adds compliance review context and audit committee sign-off notes\n' +
            'Line three documents secondary escalation rules for high value exceptions\n' +
            'Line four explains downstream notification triggers and SLA tracking\n' +
            'Line five overflows the maximum edge label line budget and triggers truncation';

        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'edge-labels-f2',
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n2', Kind: 'process', Label: 'B', Position: { X: 420, Y: 0 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n3', Kind: 'process', Label: 'C', Position: { X: 0, Y: 160 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n4', Kind: 'process', Label: 'D', Position: { X: 420, Y: 160 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n5', Kind: 'process', Label: 'E', Position: { X: 0, Y: 320 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n6', Kind: 'process', Label: 'F', Position: { X: 420, Y: 320 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n7', Kind: 'process', Label: 'G', Position: { X: 0, Y: 480 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n8', Kind: 'process', Label: 'H', Position: { X: 420, Y: 480 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n9', Kind: 'process', Label: 'I', Position: { X: 0, Y: 660 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'n10', Kind: 'process', Label: 'J', Position: { X: 420, Y: 660 }, Size: { Width: 100, Height: 50 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e-newline', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Approved\nover $5,000' },
                { ID: 'e-leading', SourceNodeID: 'n3', TargetNodeID: 'n4', Label: '\nYes' },
                { ID: 'e-cjk', SourceNodeID: 'n5', TargetNodeID: 'n6', Label: '変更管理の承認ワークフロー' },
                { ID: 'e-over300', SourceNodeID: 'n7', TargetNodeID: 'n8', Label: longWrapLabel },
                { ID: 'e-extreme', SourceNodeID: 'n9', TargetNodeID: 'n10', Label: extremeTruncLabel },
            ],
            Groups: [],
        };

        const scene = BuildDiagramScene(doc);
        const byId = (id: string) => scene.Edges.find((e) => e.ID === id)!;

        // 1. Explicit newline preserves every word across 2 runs with LabelTruncated: false
        const eNewline = byId('e-newline');
        expect(eNewline.LabelRuns.map((r) => r.Text)).toEqual(['Approved', 'over $5,000']);
        expect(eNewline.LabelTruncated).toBe(false);
        expect(eNewline.LabelBounds!.Height).toBeGreaterThan(30);
        expect(eNewline.LabelRuns[1]!.Y).toBeGreaterThan(eNewline.LabelRuns[0]!.Y);

        // 2. Leading newline produces 'Yes' without emitting '…'
        const eLeading = byId('e-leading');
        expect(eLeading.LabelRuns.map((r) => r.Text)).toEqual(['Yes']);
        expect(eLeading.LabelTruncated).toBe(false);

        // 3. CJK label is measured with full-width metrics and never truncated
        const eCjk = byId('e-cjk');
        expect(eCjk.LabelRuns.map((r) => r.Text)).toEqual(['変更管理の承認ワークフロー']);
        expect(eCjk.LabelTruncated).toBe(false);
        expect(eCjk.LabelBounds!.Width).toBeGreaterThanOrEqual(eCjk.LabelRuns[0]!.Width + 16);

        // 4. Over-300px single-line label wraps onto multiple lines inside <= 300px pill without dropping words
        const eOver = byId('e-over300');
        expect(MeasureDiagramTextWidth(longWrapLabel, 11.5, 500)).toBeGreaterThan(300);
        expect(eOver.LabelBounds!.Width).toBeLessThanOrEqual(300);
        expect(eOver.LabelRuns.length).toBeGreaterThanOrEqual(2);
        expect(eOver.LabelRuns.map((r) => r.Text).join(' ')).toBe(longWrapLabel);
        expect(eOver.LabelTruncated).toBe(false);
        for (const run of eOver.LabelRuns) {
            expect(run.Width).toBeLessThanOrEqual(eOver.LabelBounds!.Width - 16 + 0.01);
        }

        // 5. Extreme label exceeding max wrapped lines ellipsizes cleanly and sets LabelTruncated: true
        const eExtreme = byId('e-extreme');
        expect(eExtreme.LabelTruncated).toBe(true);
        expect(eExtreme.LabelBounds!.Width).toBeLessThanOrEqual(300);
        expect(eExtreme.LabelRuns[eExtreme.LabelRuns.length - 1]!.Text.endsWith('…')).toBe(true);
        for (const run of eExtreme.LabelRuns) {
            expect(run.Width).toBeLessThanOrEqual(eExtreme.LabelBounds!.Width - 16 + 0.01);
        }
    });

    it('enforces 3:1 contrast on authored edge colors and outline-shape AccentColors in both light and dark themes (Cycle 4 F-3)', () => {
        const outlineShapes: readonly DiagramShapeKind[] = [
            'decision', 'start-end', 'database', 'subprocess', 'data', 'document',
            'manual-operation', 'callout', 'page-reference', 'lifeline', 'sticky',
        ];
        const buildAuthoredColorDoc = (authoredColor: string): DiagramDocument => ({
            SchemaVersion: 2,
            ID: `authored-contrast-${authoredColor}`,
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }, { ID: 'p2', Name: 'Ref', Order: 1 }],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Base', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                ...outlineShapes.map((kind, idx) => ({
                    ID: `n-${kind}`, Kind: kind, Label: kind, AccentColor: authoredColor,
                    PageID: 'p1', LayerID: 'l1',
                    ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}),
                    Position: { X: (idx % 4) * 180, Y: Math.floor(idx / 4) * 120 },
                    Size: { Width: 140, Height: 80 }, Ports: [],
                })),
                {
                    ID: 'n-actor', Kind: 'actor', Label: 'Actor', AccentColor: authoredColor,
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 540, Y: 240 }, Size: { Width: 100, Height: 100 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-authored', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-decision', TargetNodeID: 'n-start-end',
                    Color: authoredColor, StartMarker: 'open-diamond', EndMarker: 'arrow',
                },
            ],
            Groups: [],
        });

        // Authored dark slate '#1e293b' passes untouched in light mode and is corrected to >= 3:1 in dark mode
        const darkColorDoc = buildAuthoredColorDoc('#1e293b');
        const lightScene = BuildDiagramScene(darkColorDoc, 'p1', LIGHT_DIAGRAM_THEME);
        const darkScene = BuildDiagramScene(darkColorDoc, 'p1', DARK_DIAGRAM_THEME);

        expect(lightScene.Edges[0]!.Color).toBe('#1e293b');
        expect(lightScene.Nodes.find((n) => n.ID === 'n-decision')!.AccentColor).toBe('#1e293b');

        // Dark mode: authored '#1e293b' on edge, arrowhead, actor, and all 11 outline shapes meets >= 3:1 against canvas & fill
        const darkEdge = darkScene.Edges[0]!;
        expect(ComputeDiagramContrastRatio(darkEdge.Color, darkScene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(darkEdge.EndMarker!.Paths[0]!.Fill, darkScene.Background)).toBeGreaterThanOrEqual(
            MIN_GRAPHICAL_CONTRAST_RATIO,
        );
        expect(ComputeDiagramContrastRatio(darkEdge.StartMarker!.Paths[0]!.Stroke, darkScene.Background)).toBeGreaterThanOrEqual(
            MIN_GRAPHICAL_CONTRAST_RATIO,
        );
        for (const kind of outlineShapes) {
            const node = darkScene.Nodes.find((n) => n.ID === `n-${kind}`)!;
            const outlinePath = node.Paths[0]!;
            expect(
                ComputeDiagramContrastRatio(outlinePath.Stroke, darkScene.Background),
                `${kind} dark stroke vs canvas`,
            ).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(
                ComputeDiagramContrastRatio(outlinePath.Stroke, outlinePath.Fill),
                `${kind} dark stroke vs fill`,
            ).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }

        // Converse: authored light slate '#f1f5f9' passes untouched in dark mode and is corrected to >= 3:1 in light mode
        const lightColorDoc = buildAuthoredColorDoc('#f1f5f9');
        const lightColorInDark = BuildDiagramScene(lightColorDoc, 'p1', DARK_DIAGRAM_THEME);
        const lightColorInLight = BuildDiagramScene(lightColorDoc, 'p1', LIGHT_DIAGRAM_THEME);

        expect(lightColorInDark.Edges[0]!.Color).toBe('#f1f5f9');
        expect(lightColorInDark.Nodes.find((n) => n.ID === 'n-decision')!.AccentColor).toBe('#f1f5f9');

        expect(ComputeDiagramContrastRatio(lightColorInLight.Edges[0]!.Color, lightColorInLight.Background)).toBeGreaterThanOrEqual(
            MIN_GRAPHICAL_CONTRAST_RATIO,
        );
        for (const kind of outlineShapes) {
            const node = lightColorInLight.Nodes.find((n) => n.ID === `n-${kind}`)!;
            const outlinePath = node.Paths[0]!;
            expect(
                ComputeDiagramContrastRatio(outlinePath.Stroke, lightColorInLight.Background),
                `${kind} light stroke vs canvas`,
            ).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(
                ComputeDiagramContrastRatio(outlinePath.Stroke, outlinePath.Fill),
                `${kind} light stroke vs fill`,
            ).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }
    });

    it('flags dropped subtitles with TextTruncated and dropped card slots with CardSlotOmitted without leaking card secrets (Cycle 4 F-4)', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'omission-signals-f4',
            Pages: [{ ID: 'p1', Name: 'Clipped', Order: 0, Size: { Width: 500, Height: 400 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                // Exact F-4 repro 1: 160x30 process node with Subtitle 'important'
                {
                    ID: 'n-sub-dropped', Kind: 'process', Label: 'Short', Subtitle: 'important',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 30 }, Ports: [],
                },
                // Control: 160x30 process node without subtitle -> TextTruncated stays false
                {
                    ID: 'n-no-sub', Kind: 'process', Label: 'Short',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 200, Y: 20 }, Size: { Width: 160, Height: 30 }, Ports: [],
                },
                // Exact F-4 repro 2: 140x48 process node with a valid SavedQuery Card
                {
                    ID: 'n-card-too-small', Kind: 'process', Label: 'Compact KPI',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 80 }, Size: { Width: 140, Height: 48 }, Ports: [],
                    Card: {
                        Kind: 'SavedQuery',
                        QueryID: 'SENTINEL_OMITTED_QUERY_ID',
                        Parameters: { Region: 'SENTINEL_REGION_PARAM', Year: 2026 },
                        Display: 'kpi',
                    },
                },
                // Node with a card whose slot fits inside the shape but is lost to page clipping at y=400
                {
                    ID: 'n-card-clipped', Kind: 'card', Label: 'Bottom Edge KPI',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 365 }, Size: { Width: 200, Height: 120 }, Ports: [],
                    Card: {
                        Kind: 'EntityView',
                        ViewID: 'SENTINEL_CLIPPED_VIEW_ID',
                        EntityName: 'SENTINEL_CLIPPED_ENTITY',
                        Display: 'summary',
                    },
                },
                // Control: card node that fits and stays on-page -> CardSlot emitted, CardSlotOmitted: false
                {
                    ID: 'n-card-ok', Kind: 'card', Label: 'Visible KPI',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 240, Y: 80 }, Size: { Width: 200, Height: 120 }, Ports: [],
                    Card: { Kind: 'SavedQuery', QueryID: 'SENTINEL_OK_QUERY_ID', Display: 'kpi' },
                },
            ],
            Edges: [],
            Groups: [],
            Annotations: [
                // Compact callout annotation with Card that does not fit
                {
                    ID: 'ann-card-small', Kind: 'callout', Text: 'Tight note',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 160 }, Size: { Width: 100, Height: 40 },
                    Card: { Kind: 'Artifact', ArtifactID: 'SENTINEL_ANN_SMALL_ID', Display: 'link' },
                },
                // Callout annotation with Card whose slot is lost to page clipping at y=400
                {
                    ID: 'ann-card-clipped', Kind: 'callout', Text: 'Clipped note',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 250, Y: 368 }, Size: { Width: 180, Height: 110 },
                    Card: { Kind: 'Artifact', ArtifactID: 'SENTINEL_ANN_CLIPPED_ID', Display: 'preview' },
                },
                // Control: annotation with no card
                {
                    ID: 'ann-no-card', Kind: 'sticky', Text: 'Plain note',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 220 }, Size: { Width: 140, Height: 80 },
                },
            ],
        };

        const scene = BuildDiagramScene(doc, 'p1');
        const node = (id: string) => scene.Nodes.find((n) => n.ID === id)!;
        const ann = (id: string) => scene.Annotations.find((a) => a.ID === id)!;

        // Dropped subtitle sets TextTruncated: true; absent subtitle stays false
        expect(node('n-sub-dropped').SubtitleRuns).toEqual([]);
        expect(node('n-sub-dropped').TextTruncated).toBe(true);
        expect(node('n-no-sub').TextTruncated).toBe(false);
        expect(node('n-no-sub').CardSlotOmitted).toBe(false);

        // Card dropped due to small shape sets CardSlotOmitted: true
        expect(node('n-card-too-small').CardSlot).toBeUndefined();
        expect(node('n-card-too-small').CardSlotOmitted).toBe(true);

        // Card dropped due to page clipping sets CardSlotOmitted: true
        expect(node('n-card-clipped').CardSlot).toBeUndefined();
        expect(node('n-card-clipped').CardSlotOmitted).toBe(true);

        // Card emitted cleanly sets CardSlotOmitted: false
        expect(node('n-card-ok').CardSlot).toBeDefined();
        expect(node('n-card-ok').CardSlotOmitted).toBe(false);
        expect(scene.CardSlots).toHaveLength(1);

        // Annotations signal omitted card slots for both small size and page clipping
        expect(ann('ann-card-small').CardSlot).toBeUndefined();
        expect(ann('ann-card-small').CardSlotOmitted).toBe(true);
        expect(ann('ann-card-clipped').CardSlot).toBeUndefined();
        expect(ann('ann-card-clipped').CardSlotOmitted).toBe(true);
        expect(ann('ann-no-card').CardSlot).toBeUndefined();
        expect(ann('ann-no-card').CardSlotOmitted).toBe(false);

        // Zero card IDs, entity names, or parameters leak into the scene
        const dumped = JSON.stringify(scene);
        for (const sentinel of [
            'SENTINEL_OMITTED_QUERY_ID',
            'SENTINEL_REGION_PARAM',
            'SENTINEL_CLIPPED_VIEW_ID',
            'SENTINEL_CLIPPED_ENTITY',
            'SENTINEL_OK_QUERY_ID',
            'SENTINEL_ANN_SMALL_ID',
            'SENTINEL_ANN_CLIPPED_ID',
        ]) {
            expect(dumped).not.toContain(sentinel);
        }
    });

    it('appends matching portable fallbacks for bare known sans, serif, and mono brand fonts (Cycle 4 F-5)', () => {
        const sansTheme = ResolveDiagramExportTheme({ HeadingFont: 'Montserrat', BodyFont: 'Inter' });
        expect(sansTheme.HeadingFont).toBe('Montserrat, Helvetica, Arial, sans-serif');
        expect(sansTheme.BodyFont).toBe('Inter, Helvetica, Arial, sans-serif');
        expect(sansTheme.FontSubstitutions).toEqual(['Montserrat -> Helvetica', 'Inter -> Helvetica']);

        const serifTheme = ResolveDiagramExportTheme({ HeadingFont: 'Georgia', BodyFont: 'Lora' });
        expect(serifTheme.HeadingFont).toBe("Georgia, 'Times New Roman', Times, serif");
        expect(serifTheme.BodyFont).toBe("Lora, 'Times New Roman', Times, serif");
        expect(serifTheme.FontSubstitutions).toEqual(['Georgia -> Times-Roman', 'Lora -> Times-Roman']);

        const monoTheme = ResolveDiagramExportTheme({ HeadingFont: 'JetBrains Mono', MonoFont: 'Consolas' });
        expect(monoTheme.HeadingFont).toBe("'JetBrains Mono', 'Courier New', Courier, monospace");
        expect(monoTheme.MonoFont).toBe("Consolas, 'Courier New', Courier, monospace");
        expect(monoTheme.FontSubstitutions).toEqual(['JetBrains Mono -> Courier', 'Consolas -> Courier']);

        // Stacks that already include a direct PDF face or generic are not duplicated
        const alreadyPortable = ResolveDiagramExportTheme({
            HeadingFont: 'Montserrat, sans-serif',
            BodyFont: 'Georgia, serif',
            MonoFont: 'Courier New',
        });
        expect(alreadyPortable.HeadingFont).toBe('Montserrat, sans-serif');
        expect(alreadyPortable.BodyFont).toBe('Georgia, serif');
        expect(alreadyPortable.MonoFont).toBe("'Courier New'");
        expect(alreadyPortable.FontSubstitutions).toEqual(['Montserrat -> Helvetica', 'Georgia -> Times-Roman']);

        // Strict serialization validator rejects bare non-portable known fonts too
        expect(() => ValidateDiagramFontStack('Montserrat')).toThrow(/portable fallback/i);
        expect(() => ValidateDiagramFontStack('Georgia')).toThrow(/portable fallback/i);
        expect(() => ValidateDiagramFontStack('JetBrains Mono')).toThrow(/portable fallback/i);
        expect(() => ValidateDiagramFontStack('Courier New')).not.toThrow();
    });

    it('derives node backdrops from painted groups and lower-z nodes across light, dark, and brand themes with opaque text backing on mixed backdrops (Cycle 5 F-1)', () => {
        const brandTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: { BackgroundColor: '#101820', SurfaceColor: '#ffffff' },
        });
        const cases: ReadonlyArray<{ Name: string; Theme: DiagramResolvedTheme; PageBgToken?: string }> = [
            { Name: 'light', Theme: LIGHT_DIAGRAM_THEME, PageBgToken: '--mj-text-primary' },
            { Name: 'dark', Theme: DARK_DIAGRAM_THEME, PageBgToken: '--mj-text-primary' },
            { Name: 'brand', Theme: brandTheme, PageBgToken: undefined },
        ];

        for (const tc of cases) {
            const doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: `node-geom-backdrop-${tc.Name}`,
                Pages: [{ ID: 'p1', Name: 'Main', Order: 0, ...(tc.PageBgToken ? { BackgroundToken: tc.PageBgToken } : {}) }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
                Groups: [
                    {
                        ID: 'g', Kind: 'swimlane', Label: 'Operations', HeaderHeight: 110,
                        PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 20 }, Size: { Width: 460, Height: 300 },
                    },
                ],
                Nodes: [
                    // 1. GroupID set to 'g', but positioned OUTSIDE the swimlane on the page background
                    {
                        ID: 'a-outside-with-gid', Kind: 'actor', Label: 'Dragged Out', Subtitle: 'Stale GroupID',
                        PageID: 'p1', LayerID: 'l1', GroupID: 'g',
                        Position: { X: 540, Y: 60 }, Size: { Width: 110, Height: 120 }, Ports: [],
                    },
                    // 2. Positioned INSIDE the swimlane body with NO GroupID
                    {
                        ID: 'a-inside-no-gid', Kind: 'actor', Label: 'Dragged In', Subtitle: 'No GroupID',
                        PageID: 'p1', LayerID: 'l1',
                        Position: { X: 40, Y: 160 }, Size: { Width: 110, Height: 120 }, Ports: [],
                    },
                    // 3. Positioned OVER the group header (completely inside HeaderBounds)
                    {
                        ID: 'a-over-header', Kind: 'actor', Label: 'Header Actor', Subtitle: 'In Strip',
                        PageID: 'p1', LayerID: 'l1',
                        Position: { X: 200, Y: 25 }, Size: { Width: 110, Height: 95 }, Ports: [],
                    },
                    // 4. Lower-z filled node on the page background, plus higher-z actor completely inside it
                    {
                        ID: 'n-lower-filled', Kind: 'process', Label: 'Container Card',
                        PageID: 'p1', LayerID: 'l1', ZIndex: 0,
                        Position: { X: 540, Y: 220 }, Size: { Width: 240, Height: 180 }, Ports: [],
                    },
                    {
                        ID: 'a-over-lower-node', Kind: 'actor', Label: 'Layered Actor', Subtitle: 'Over Filled',
                        PageID: 'p1', LayerID: 'l1', ZIndex: 2,
                        Position: { X: 600, Y: 240 }, Size: { Width: 120, Height: 130 }, Ports: [],
                    },
                    // 5. Higher-z filled node painted OVER a lower-z actor must NOT alter the lower-z actor's backdrop
                    {
                        ID: 'a-under-higher-node', Kind: 'actor', Label: 'Under Actor', Subtitle: 'Lower Z',
                        PageID: 'p1', LayerID: 'l1', ZIndex: 0,
                        Position: { X: 940, Y: 240 }, Size: { Width: 120, Height: 130 }, Ports: [],
                    },
                    {
                        ID: 'n-higher-filled', Kind: 'process', Label: 'Overlay Card',
                        PageID: 'p1', LayerID: 'l1', ZIndex: 5,
                        Position: { X: 920, Y: 220 }, Size: { Width: 180, Height: 170 }, Ports: [],
                    },
                    // 6. Actor straddling swimlane body and contrasting page background -> opaque text backing
                    {
                        ID: 'a-straddle', Kind: 'actor', Label: 'Border Actor', Subtitle: 'Mixed Bg',
                        PageID: 'p1', LayerID: 'l1',
                        Position: { X: 430, Y: 160 }, Size: { Width: 110, Height: 120 }, Ports: [],
                    },
                    // 7. Actor straddling lower-z filled node and contrasting page background -> opaque text backing + >= 3:1 strokes
                    {
                        ID: 'a-straddle-node', Kind: 'actor', Label: 'Edge Actor', Subtitle: 'Half Card',
                        PageID: 'p1', LayerID: 'l1', ZIndex: 2,
                        Position: { X: 730, Y: 240 }, Size: { Width: 110, Height: 120 }, Ports: [],
                    },
                    // 8. Outline-accent shape with stale GroupID outside swimlane checks page background, not swimlane
                    {
                        ID: 'd-outside-with-gid', Kind: 'decision', Label: 'Gate', AccentColor: tc.Theme.TextPrimary,
                        PageID: 'p1', LayerID: 'l1', GroupID: 'g',
                        Position: { X: 700, Y: 60 }, Size: { Width: 130, Height: 80 }, Ports: [],
                    },
                ],
                Edges: [],
            };

            const scene = BuildDiagramScene(doc, 'p1', tc.Theme);
            assertNoCssExpressionsInScene(scene);

            const grp = scene.Groups[0]!;
            const grpRawBody = grp.Paths[0]!.Fill;
            const grpCompBody = MixDiagramColors(grpRawBody, scene.Background, grp.Paths[0]!.FillOpacity ?? 1);
            const grpHeaderFill = grp.Paths[1]!.Fill;
            const byId = (id: string) => scene.Nodes.find((n) => n.ID === id)!;

            // (a) GroupID set, outside swimlane -> contrasts against page background
            const outside = byId('a-outside-with-gid');
            expect(outside.Paths).toHaveLength(2);
            expect(ComputeDiagramContrastRatio(outside.TextRuns[0]!.Color, scene.Background), `${tc.Name} outside label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(outside.SubtitleRuns[0]!.Color, scene.Background), `${tc.Name} outside subtitle`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const p of outside.Paths) {
                expect(ComputeDiagramContrastRatio(p.Stroke, scene.Background), `${tc.Name} outside stroke`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // (b)/(c)/(d) Inside swimlane body without GroupID -> contrasts against both raw & composited swimlane body
            const inside = byId('a-inside-no-gid');
            expect(inside.Paths).toHaveLength(2);
            for (const bg of [grpRawBody, grpCompBody]) {
                expect(ComputeDiagramContrastRatio(inside.TextRuns[0]!.Color, bg), `${tc.Name} inside label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
                expect(ComputeDiagramContrastRatio(inside.SubtitleRuns[0]!.Color, bg), `${tc.Name} inside subtitle`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
                for (const p of inside.Paths) {
                    expect(ComputeDiagramContrastRatio(p.Stroke, bg), `${tc.Name} inside stroke`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
                }
            }

            // Over group header -> contrasts against headerFill
            const overHeader = byId('a-over-header');
            expect(overHeader.Paths).toHaveLength(2);
            expect(ComputeDiagramContrastRatio(overHeader.TextRuns[0]!.Color, grpHeaderFill), `${tc.Name} header label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(overHeader.SubtitleRuns[0]!.Color, grpHeaderFill), `${tc.Name} header subtitle`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const p of overHeader.Paths) {
                expect(ComputeDiagramContrastRatio(p.Stroke, grpHeaderFill), `${tc.Name} header stroke`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // Over lower-z filled node -> contrasts against lower-z node fill (not occluded page background)
            const lowerNode = byId('n-lower-filled');
            const lowerFill = lowerNode.Paths[0]!.Fill;
            const overLower = byId('a-over-lower-node');
            expect(overLower.Paths).toHaveLength(2);
            expect(ComputeDiagramContrastRatio(overLower.TextRuns[0]!.Color, lowerFill), `${tc.Name} lower-z label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(overLower.SubtitleRuns[0]!.Color, lowerFill), `${tc.Name} lower-z subtitle`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const p of overLower.Paths) {
                expect(ComputeDiagramContrastRatio(p.Stroke, lowerFill), `${tc.Name} lower-z stroke`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // Lower-z actor underneath a higher-z filled node still contrasts against page background
            const underHigher = byId('a-under-higher-node');
            expect(ComputeDiagramContrastRatio(underHigher.TextRuns[0]!.Color, scene.Background), `${tc.Name} under-higher label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const p of underHigher.Paths) {
                expect(ComputeDiagramContrastRatio(p.Stroke, scene.Background), `${tc.Name} under-higher stroke`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // Straddling swimlane body and contrasting page background -> opaque backing added for text
            const straddle = byId('a-straddle');
            expect(straddle.Paths).toHaveLength(3);
            const backing = straddle.Paths[2]!;
            expect(backing.Fill).toMatch(HEX_COLOR_RE);
            expect(backing.FillOpacity).toBeUndefined();
            expect(ComputeDiagramContrastRatio(straddle.TextRuns[0]!.Color, backing.Fill), `${tc.Name} straddle label vs backing`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(straddle.SubtitleRuns[0]!.Color, backing.Fill), `${tc.Name} straddle sub vs backing`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            const straddleBgs = [scene.Background, grpRawBody, grpCompBody];
            const maxSpanContrast = Math.max(
                ...straddleBgs.flatMap((a) => straddleBgs.map((b) => ComputeDiagramContrastRatio(a, b))),
            );
            // Mathematical ceiling for any single ink spanning two backdrops is sqrt(contrast(bgA, bgB))
            const minSpanStroke = Math.min(
                MIN_GRAPHICAL_CONTRAST_RATIO,
                Math.sqrt(Math.min(...straddleBgs.map((bg) => Math.max(...straddleBgs.map((other) => ComputeDiagramContrastRatio(bg, other)))))) - 0.05,
            );
            expect(maxSpanContrast).toBeGreaterThan(MIN_GRAPHICAL_CONTRAST_RATIO);
            for (const bg of straddleBgs) {
                expect(ComputeDiagramContrastRatio(straddle.Paths[0]!.Stroke, bg), `${tc.Name} straddle stroke vs ${bg}`).toBeGreaterThanOrEqual(
                    tc.Name === 'dark' ? minSpanStroke : MIN_GRAPHICAL_CONTRAST_RATIO,
                );
                expect(ComputeDiagramContrastRatio(backing.Stroke, bg), `${tc.Name} straddle backing border vs ${bg}`).toBeGreaterThanOrEqual(
                    tc.Name === 'dark' ? minSpanStroke : MIN_GRAPHICAL_CONTRAST_RATIO,
                );
            }

            // Straddling lower-z filled node and contrasting page -> opaque backing + >= 3:1 strokes in light, dark, and brand
            const straddleNode = byId('a-straddle-node');
            expect(straddleNode.Paths).toHaveLength(3);
            const nodeBacking = straddleNode.Paths[2]!;
            expect(ComputeDiagramContrastRatio(straddleNode.TextRuns[0]!.Color, nodeBacking.Fill), `${tc.Name} straddle-node label`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
            for (const bg of [scene.Background, lowerFill]) {
                expect(ComputeDiagramContrastRatio(straddleNode.Paths[0]!.Stroke, bg), `${tc.Name} straddle-node stroke vs ${bg}`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
                expect(ComputeDiagramContrastRatio(nodeBacking.Stroke, bg), `${tc.Name} straddle-node backing border vs ${bg}`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            }

            // Outline-accent shape outside its GroupID contrasts against actual page background AND own fill
            const decision = byId('d-outside-with-gid');
            expect(ComputeDiagramContrastRatio(decision.Paths[0]!.Stroke, scene.Background), `${tc.Name} decision vs page`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(decision.Paths[0]!.Stroke, decision.Paths[0]!.Fill), `${tc.Name} decision vs fill`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }
    });

    it('scales marker geometry with StrokeWidth, trims line paths to marker bases, and expands clip radius and route bounds (Cycle 5 F-2)', () => {
        expect(ComputeDiagramMarkerScale(1)).toBe(1);
        expect(ComputeDiagramMarkerScale(2)).toBe(1);
        expect(ComputeDiagramMarkerScale(4)).toBe(2);
        expect(ComputeDiagramMarkerScale(12)).toBe(6);
        expect(ComputeDiagramMarkerClipRadius(2)).toBe(MARKER_CLIP_RADIUS_PX);
        expect(ComputeDiagramMarkerClipRadius(4)).toBe(MARKER_CLIP_RADIUS_PX * 2);
        expect(ComputeDiagramMarkerClipRadius(12)).toBe(MARKER_CLIP_RADIUS_PX * 6);

        // 1. Direct marker scaling & base trim at StrokeWidth 2, 4, and 12 across all marker kinds
        for (const sw of [2, 4, 12]) {
            const scale = sw / 2;
            const arrow = BuildDiagramMarkerGeometry('arrow', 'end', { X: 400, Y: 45 }, { X: 100, Y: 45 }, '#334155', '#ffffff', sw)!;
            expect(arrow.Scale).toBe(scale);
            expect(arrow.TrimDistance).toBe(10 * scale);
            expect(arrow.Base).toEqual({ X: 400 - 10 * scale, Y: 45 });
            expect(arrow.Paths[0]!.PathD).toBe(`M ${400 - 10 * scale} ${45 - 4.5 * scale} L 400 45 L ${400 - 10 * scale} ${45 + 4.5 * scale} Z`);
            const arrowBox = ComputeDiagramPathsBounds(arrow.Paths)!;
            expect(arrowBox.Height).toBeGreaterThan(sw);
            expect(arrowBox.Width).toBe(10 * scale);

            for (const kind of ALL_MARKERS) {
                const m = BuildDiagramMarkerGeometry(kind, 'end', { X: 400, Y: 45 }, { X: 100, Y: 45 }, '#334155', '#ffffff', sw)!;
                expect(m.Scale).toBe(scale);
                const box = ComputeDiagramPathsBounds(m.Paths)!;
                expect(box.Height, `${kind} at sw=${sw} must remain wider than stroke`).toBeGreaterThan(sw);
            }
        }

        // 2. Scene edges at StrokeWidth 2, 4, and 12: arrow, hollow markers, dual markers, orthogonal, and curved
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'thick-markers-f2',
            Nodes: [
                { ID: 'a1', Kind: 'process', Label: 'A1', Position: { X: 0, Y: 25 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'b1', Kind: 'process', Label: 'B1', Position: { X: 400, Y: 25 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 'a2', Kind: 'process', Label: 'A2', Position: { X: 0, Y: 145 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'b2', Kind: 'process', Label: 'B2', Position: { X: 400, Y: 145 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 'a3', Kind: 'process', Label: 'A3', Position: { X: 0, Y: 265 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'b3', Kind: 'process', Label: 'B3', Position: { X: 400, Y: 265 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 'a4', Kind: 'process', Label: 'A4', Position: { X: 0, Y: 400 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'b4', Kind: 'process', Label: 'B4', Position: { X: 400, Y: 500 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 'a5', Kind: 'process', Label: 'A5', Position: { X: 0, Y: 600 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'b5', Kind: 'process', Label: 'B5', Position: { X: 140, Y: 600 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
            ],
            Edges: [
                { ID: 'e-sw2', SourceNodeID: 'a1', SourcePortID: 'o', TargetNodeID: 'b1', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 2, EndMarker: 'arrow' },
                { ID: 'e-sw4', SourceNodeID: 'a2', SourcePortID: 'o', TargetNodeID: 'b2', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 4, StartMarker: 'open-diamond', EndMarker: 'open-triangle' },
                { ID: 'e-sw12', SourceNodeID: 'a3', SourcePortID: 'o', TargetNodeID: 'b3', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' },
                { ID: 'e-curved12', SourceNodeID: 'a4', SourcePortID: 'o', TargetNodeID: 'b4', TargetPortID: 'i', Routing: 'curved', StrokeWidth: 12, StartMarker: 'open-diamond', EndMarker: 'arrow' },
                { ID: 'e-short12', SourceNodeID: 'a5', SourcePortID: 'o', TargetNodeID: 'b5', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' },
            ],
            Groups: [],
        };

        const scene = BuildDiagramScene(doc, undefined, undefined, { Padding: 0 });
        const edge = (id: string) => scene.Edges.find((e) => e.ID === id)!;

        // StrokeWidth 2: 10x9 arrow, trimmed LinePathD ends at x=390
        const e2 = edge('e-sw2');
        expect(e2.PathD).toBe('M 100 45 L 400 45');
        expect(e2.LinePathD).toBe('M 100 45 L 390 45');
        expect(e2.LinePoints[e2.LinePoints.length - 1]).toEqual({ X: 390, Y: 45 });
        expect(e2.EndMarker!.Base).toEqual({ X: 390, Y: 45 });
        expect(e2.EndMarker!.Paths[0]!.PathD).toBe('M 390 40.5 L 400 45 L 390 49.5 Z');

        // StrokeWidth 4 with hollow start (open-diamond: 12*2=24) & hollow end (open-triangle: 11*2=22)
        const e4 = edge('e-sw4');
        expect(e4.StartMarker!.Scale).toBe(2);
        expect(e4.StartMarker!.TrimDistance).toBe(24);
        expect(e4.EndMarker!.Scale).toBe(2);
        expect(e4.EndMarker!.TrimDistance).toBe(22);
        expect(e4.LinePathD).toBe('M 124 165 L 378 165');
        expect(e4.Bounds.MinY).toBeLessThanOrEqual(165 - 11);
        expect(e4.Bounds.MaxY).toBeGreaterThanOrEqual(165 + 11);

        // StrokeWidth 12: 60x54 arrow, LinePathD ends at x=340, route Bounds cover [258, 312]
        const e12 = edge('e-sw12');
        expect(e12.EndMarker!.Scale).toBe(6);
        expect(e12.EndMarker!.TrimDistance).toBe(60);
        expect(e12.EndMarker!.Paths[0]!.PathD).toBe('M 340 258 L 400 285 L 340 312 Z');
        expect(e12.LinePathD).toBe('M 100 285 L 340 285');
        expect(e12.Bounds.MinY).toBeLessThanOrEqual(258);
        expect(e12.Bounds.MaxY).toBeGreaterThanOrEqual(312);

        // Curved edge at StrokeWidth 12 trims BOTH cubic ends cleanly without NaN
        const eCurved = edge('e-curved12');
        expect(eCurved.LinePathD).toMatch(/^M .+ C /);
        expect(eCurved.LinePathD).not.toMatch(/NaN|Infinity/);
        expect(eCurved.LinePoints[0]!.X).toBeGreaterThan(100);
        expect(eCurved.LinePoints[eCurved.LinePoints.length - 1]!.X).toBeLessThan(400);
        expect(eCurved.ClippedLineSegments.length).toBeGreaterThan(0);

        // Very short 40px edge with 60px arrow degrades cleanly to empty LinePathD
        const eShort = edge('e-short12');
        expect(eShort.LinePathD).toBe('');
        expect(eShort.LinePoints).toEqual([]);
        expect(eShort.ClippedLineSegments).toEqual([]);
        expect(eShort.EndMarker).toBeDefined();

        // 3. Unbounded page ContentBounds & ViewBox expand to enclose thick StrokeWidth=12 arrowhead protruding outside short nodes
        const unboundedDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'thick-unbounded-bounds',
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'N1', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 'n2', Kind: 'process', Label: 'N2', Position: { X: 300, Y: 0 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
            ],
            Edges: [{ ID: 'e-top', SourceNodeID: 'n1', SourcePortID: 'o', TargetNodeID: 'n2', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' }],
            Groups: [],
        };
        const unboundedScene = BuildDiagramScene(unboundedDoc, undefined, undefined, { Padding: 0 });
        expect(unboundedScene.Edges[0]!.Bounds.MinY).toBe(-7);
        expect(unboundedScene.Edges[0]!.Bounds.MaxY).toBe(47);
        expect(unboundedScene.ContentBounds.MinY).toBe(-7);
        expect(unboundedScene.ContentBounds.MaxY).toBe(47);
        expect(unboundedScene.ViewBox.Y).toBe(-7);
        expect(unboundedScene.ViewBox.Y + unboundedScene.ViewBox.Height).toBe(47);

        // 4. Explicit page clipping retains a thick marker whose tip is off-page at x=540 but whose wings reach x=480 inside the 500px page,
        //    culls the same tip at StrokeWidth=2 ([530,540]) and at x=580 for StrokeWidth=12 ([520,580]), and retains edges whose thick marker enters from below.
        const clippedDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'thick-marker-clip',
            Pages: [{ ID: 'p1', Name: 'Clip', Order: 0, Size: { Width: 500, Height: 400 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 's1', Kind: 'process', Label: 'S1', PageID: 'p1', LayerID: 'l1', Position: { X: 260, Y: 80 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 't540', Kind: 'process', Label: 'T540', PageID: 'p1', LayerID: 'l1', Position: { X: 540, Y: 80 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 't580', Kind: 'process', Label: 'T580', PageID: 'p1', LayerID: 'l1', Position: { X: 580, Y: 180 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
                { ID: 's-below', Kind: 'process', Label: 'SB', PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 395 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'o', Direction: 'output', Side: 'right' }] },
                { ID: 't-below', Kind: 'process', Label: 'TB', PageID: 'p1', LayerID: 'l1', Position: { X: 300, Y: 395 }, Size: { Width: 100, Height: 40 }, Ports: [{ ID: 'i', Direction: 'input', Side: 'left' }] },
            ],
            Edges: [
                { ID: 'e-540-sw2', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's1', SourcePortID: 'o', TargetNodeID: 't540', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 2, EndMarker: 'arrow' },
                { ID: 'e-540-sw12', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's1', SourcePortID: 'o', TargetNodeID: 't540', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' },
                { ID: 'e-580-sw12', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's1', SourcePortID: 'o', TargetNodeID: 't580', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' },
                { ID: 'e-below-sw12', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's-below', SourcePortID: 'o', TargetNodeID: 't-below', TargetPortID: 'i', Routing: 'straight', StrokeWidth: 12, EndMarker: 'arrow' },
            ],
            Groups: [],
        };
        const clippedScene = BuildDiagramScene(clippedDoc, 'p1');
        const cEdge = (id: string) => clippedScene.Edges.find((e) => e.ID === id);
        expect(cEdge('e-540-sw2')!.EndMarker).toBeUndefined();
        expect(cEdge('e-540-sw12')!.EndMarker).toBeDefined();
        expect(cEdge('e-540-sw12')!.ClippedLineSegments[0]![1]).toEqual({ X: 480, Y: 100 });
        expect(cEdge('e-580-sw12')!.EndMarker).toBeUndefined();
        expect(cEdge('e-below-sw12')).toBeDefined();
        expect(cEdge('e-below-sw12')!.EndMarker).toBeDefined();
        expect(cEdge('e-below-sw12')!.Bounds.MinY).toBe(388);

        // 5. Orthogonal rounded-elbow path trimming preserves Q corners cleanly
        const orthoTrim = TrimDiagramEdgePath('M 100 45 L 240 45 Q 250 45 250 55 L 250 135 Q 250 145 260 145 L 400 145', [], 0, 60);
        expect(orthoTrim.PathD).toBe('M 100 45 L 240 45 Q 250 45 250 55 L 250 135 Q 250 145 260 145 L 340 145');
        expect(orthoTrim.Points[orthoTrim.Points.length - 1]).toEqual({ X: 340, Y: 145 });
    });

    it('measures, wraps, and truncates Unicode grapheme clusters (combining marks, ZWJ emoji, flags, keycaps) without tearing clusters', () => {
        // Precomposed vs decomposed accented letters yield identical width and NFC-normalized runs
        expect(MeasureDiagramTextWidth('e\u0301', 12)).toBe(MeasureDiagramTextWidth('\u00e9', 12));
        expect(MeasureDiagramTextWidth('Resume\u0301', 12)).toBe(MeasureDiagramTextWidth('Resum\u00e9', 12));
        // Non-precomposable combining marks add zero extra width
        expect(MeasureDiagramTextWidth('q\u0308', 12)).toBe(MeasureDiagramTextWidth('q', 12));
        expect(MeasureDiagramTextWidth('a\u0301\u0323', 12)).toBe(MeasureDiagramTextWidth('a', 12));

        // Multi-codepoint emoji clusters (ZWJ family, regional flag, keycap, skin-tone modifier, VS16 heart) each occupy 1.0em
        for (const cluster of ['👨‍👩‍👧‍👦', '🇫🇷', '1️⃣', '👍🏽', '❤️']) {
            expect(MeasureDiagramTextWidth(cluster, 12)).toBe(12);
        }

        // Hard-breaking and ellipsis truncation preserve whole grapheme clusters (no orphan combining marks or torn ZWJ sequences)
        const complexToken = 'q\u0308👨‍👩‍👧‍👦🇫🇷1️⃣👍🏽q\u0308';
        const wrapped = LayoutDiagramText(complexToken, {
            Box: { X: 0, Y: 0, Width: 30, Height: 48 },
            FontFamily: LIGHT_DIAGRAM_THEME.BodyFont,
            FontSize: 12,
            FontWeight: 400,
            Align: 'left',
            Color: LIGHT_DIAGRAM_THEME.TextPrimary,
            MaxLines: 2,
        });
        expect(wrapped.Truncated).toBe(true);
        const recombined = wrapped.Runs.map((r) => r.Text.replace(/…$/, '')).join('');
        // No standalone combining mark, zero-width joiner, variation selector, or lone UTF-16 surrogates
        for (const run of wrapped.Runs) {
            expect(run.Text).not.toMatch(/^[\u0300-\u036f\u200d\ufe0f\u20e3]/);
            expect(run.Text).not.toMatch(/[\u200d](?:…)?$/);
            expect(run.Text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        }
        expect(wrapped.Runs[0]!.Text).toContain('q\u0308');
        expect(wrapped.Runs[0]!.Text).toContain('👨‍👩‍👧‍👦');
        expect(complexToken.normalize('NFC').startsWith(recombined)).toBe(true);
    });

    it('samples Q and C segments directly on the emitted curve in SampleEdgePathPoints, TrimDiagramEdgePath, and page-clipped orthogonal elbows', () => {
        // Quadratic elbow crossing x=248 clip boundary produces exact on-curve crossing points
        const qPath = 'M 100 40 L 240 40 Q 250 40 250 50 L 250 150';
        const clipRect = { X: 0, Y: 0, Width: 248, Height: 200 };
        const sampledQ = SampleEdgePathPoints(qPath, clipRect);
        expect(sampledQ.length).toBeGreaterThan(10);
        // Untrimmed TrimDiagramEdgePath also derives curved points from PathD rather than sharp fallback corners
        const untrimmedQ = TrimDiagramEdgePath(qPath, [{ X: 100, Y: 40 }, { X: 250, Y: 40 }, { X: 250, Y: 150 }], 0, 0);
        expect(untrimmedQ.PathD).toBe(qPath);
        expect(untrimmedQ.Points.length).toBeGreaterThan(10);
        expect(untrimmedQ.Points.some((pt) => pt.X > 240 && pt.X < 250 && pt.Y > 40 && pt.Y < 50)).toBe(true);

        // Verify exact crossing of x(t) = 240 + 20t - 10t^2 = 248 => t = 1 - sqrt(0.2), y = 40 + 10t^2
        const tCross = 1 - Math.sqrt(0.2);
        const yExpected = 40 + 10 * tCross * tCross;
        const clippedQ = ClipPolylineToRect(sampledQ, clipRect);
        expect(clippedQ).toHaveLength(1);
        const exitPt = clippedQ[0]![clippedQ[0]!.length - 1]!;
        expect(exitPt.X).toBe(248);
        expect(exitPt.Y).toBeCloseTo(yExpected, 1);

        // ComputeCubicExtrema1D handles both quadratic-derivative and degenerate linear-derivative cubics
        expect(ComputeCubicExtrema1D(0, 100, 100, 0)).toEqual([0.5]);
        expect(ComputeCubicExtrema1D(0, 10, 20, 30)).toEqual([]);
    });

    it('collapses groups to header height, omits hidden descendants/internal edges, and re-anchors crossing edges and annotations', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'collapsed-groups',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g-outer', Kind: 'swimlane', Label: 'Collapsed Phase', HeaderHeight: 40, Collapsed: true,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 220, Y: 40 }, Size: { Width: 300, Height: 260 },
                },
                {
                    ID: 'g-inner', Kind: 'group', Label: 'Nested Child Group', ParentGroupID: 'g-outer',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 240, Y: 100 }, Size: { Width: 240, Height: 160 },
                },
                {
                    ID: 'g-open', Kind: 'group', Label: 'Expanded Zone', Collapsed: false,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 580, Y: 40 }, Size: { Width: 220, Height: 180 },
                },
            ],
            Nodes: [
                {
                    ID: 'n-ext-left', Kind: 'process', Label: 'Start', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 20, Y: 40 }, Size: { Width: 120, Height: 60 },
                    Ports: [{ ID: 'out-1', Direction: 'output', Side: 'right' }],
                },
                {
                    ID: 'n-hidden-1', Kind: 'card', Label: 'Hidden Step 1', PageID: 'p1', LayerID: 'l1', GroupID: 'g-outer',
                    Position: { X: 250, Y: 110 }, Size: { Width: 120, Height: 60 },
                    Ports: [{ ID: 'h1-in', Direction: 'input', Side: 'left' }, { ID: 'h1-out', Direction: 'output', Side: 'right' }],
                    Card: { Kind: 'SavedQuery', QueryID: 'SECRET_HIDDEN_CARD', Display: 'kpi' },
                },
                {
                    ID: 'n-hidden-2', Kind: 'process', Label: 'Hidden Nested Step', PageID: 'p1', LayerID: 'l1', GroupID: 'g-inner',
                    Position: { X: 360, Y: 180 }, Size: { Width: 100, Height: 50 },
                    Ports: [{ ID: 'h2-in', Direction: 'input', Side: 'left' }, { ID: 'h2-out', Direction: 'output', Side: 'right' }],
                },
                {
                    ID: 'n-open', Kind: 'process', Label: 'Visible Member', PageID: 'p1', LayerID: 'l1', GroupID: 'g-open',
                    Position: { X: 620, Y: 90 }, Size: { Width: 140, Height: 60 },
                    Ports: [{ ID: 'open-in', Direction: 'input', Side: 'left' }],
                },
            ],
            Edges: [
                {
                    ID: 'e-enter', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-ext-left', SourcePortID: 'out-1',
                    TargetNodeID: 'n-hidden-1', TargetPortID: 'h1-in',
                    EndMarker: 'open-diamond',
                },
                {
                    ID: 'e-internal', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-hidden-1', SourcePortID: 'h1-out',
                    TargetNodeID: 'n-hidden-2', TargetPortID: 'h2-in',
                },
                {
                    ID: 'e-exit', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-hidden-2', SourcePortID: 'h2-out',
                    TargetNodeID: 'n-open', TargetPortID: 'open-in',
                    StartMarker: 'zero-or-one',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-node', Kind: 'sticky', Text: 'Anchored to hidden node', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 220, Y: 340 }, Size: { Width: 140, Height: 60 },
                    Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n-hidden-2' },
                },
                {
                    ID: 'ann-group', Kind: 'sticky', Text: 'Anchored to hidden child group', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 380, Y: 340 }, Size: { Width: 140, Height: 60 },
                    Anchor: { Kind: 'group', PageID: 'p1', ElementID: 'g-inner' },
                },
                {
                    ID: 'ann-edge', Kind: 'sticky', Text: 'Anchored to hidden internal edge', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 540, Y: 340 }, Size: { Width: 140, Height: 60 },
                    Anchor: { Kind: 'edge', PageID: 'p1', ElementID: 'e-internal' },
                },
            ],
        };

        const cache = new DiagramRouteCache();
        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME, { RouteCache: cache });
        assertNoCssExpressionsInScene(scene);

        // Nested child group and hidden nodes/internal edge/hidden card slot are omitted
        expect(scene.Groups.map((g) => g.ID)).toEqual(['g-open', 'g-outer']);
        expect(scene.Nodes.map((n) => n.ID)).toEqual(['n-ext-left', 'n-open']);
        expect(scene.Edges.map((e) => e.ID)).toEqual(['e-enter', 'e-exit']);
        expect(scene.CardSlots).toEqual([]);
        expect(JSON.stringify(scene)).not.toContain('SECRET_HIDDEN_CARD');

        // Collapsed outer group renders at header height with single rounded rect and contrasted border
        const collapsed = scene.Groups.find((g) => g.ID === 'g-outer')!;
        expect(collapsed.Collapsed).toBe(true);
        expect(collapsed.Bounds).toEqual({ X: 220, Y: 40, Width: 300, Height: 40 });
        expect(collapsed.HeaderBounds).toEqual({ X: 220, Y: 40, Width: 300, Height: 40 });
        expect(collapsed.Paths).toHaveLength(1);
        expect(ComputeDiagramContrastRatio(collapsed.Paths[0]!.Stroke, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(collapsed.Paths[0]!.Stroke, collapsed.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        // Visible member node carries GroupID
        expect(scene.Nodes.find((n) => n.ID === 'n-open')?.GroupID).toBe('g-open');

        // Crossing edges keep original endpoints, expose Reanchored*GroupID, clear re-anchored port IDs, and land on collapsed header
        const enterEdge = scene.Edges.find((e) => e.ID === 'e-enter')!;
        expect(enterEdge.SourceNodeID).toBe('n-ext-left');
        expect(enterEdge.SourcePortID).toBe('out-1');
        expect(enterEdge.TargetNodeID).toBe('n-hidden-1');
        expect(enterEdge.TargetPortID).toBeUndefined();
        expect(enterEdge.ReanchoredTargetGroupID).toBe('g-outer');
        expect(enterEdge.ReanchoredSourceGroupID).toBeUndefined();
        const enterEnd = enterEdge.Points[enterEdge.Points.length - 1]!;
        expect(enterEnd.X).toBeGreaterThanOrEqual(220);
        expect(enterEnd.X).toBeLessThanOrEqual(520);
        expect(enterEnd.Y).toBeGreaterThanOrEqual(40);
        expect(enterEnd.Y).toBeLessThanOrEqual(80);
        // Hollow marker at collapsed group boundary uses exterior page background fill, not collapsed group header fill
        expect(enterEdge.EndMarker?.Paths[0]?.Fill).toBe(scene.Background);

        const exitEdge = scene.Edges.find((e) => e.ID === 'e-exit')!;
        expect(exitEdge.SourceNodeID).toBe('n-hidden-2');
        expect(exitEdge.SourcePortID).toBeUndefined();
        expect(exitEdge.ReanchoredSourceGroupID).toBe('g-outer');
        expect(exitEdge.TargetNodeID).toBe('n-open');
        expect(exitEdge.TargetPortID).toBe('open-in');

        // All three annotations anchored to hidden descendants re-anchor to the collapsed outer group header center
        const expectedHeaderCenter = { X: 370, Y: 60 };
        for (const annID of ['ann-node', 'ann-group', 'ann-edge']) {
            expect(scene.Annotations.find((a) => a.ID === annID)?.AnchorPoint).toEqual(expectedHeaderCenter);
        }

        // Expanding the group on the same RouteCache restores all descendants, ParentGroupID, and internal edge cleanly
        const expandedDoc: DiagramDocument = {
            ...doc,
            Groups: doc.Groups.map((g) => (g.ID === 'g-outer' ? { ...g, Collapsed: false } : g)),
        };
        const expandedScene = BuildDiagramScene(expandedDoc, 'p1', LIGHT_DIAGRAM_THEME, { RouteCache: cache });
        expect(expandedScene.Groups.map((g) => g.ID)).toEqual(['g-inner', 'g-open', 'g-outer']);
        expect(expandedScene.Groups.find((g) => g.ID === 'g-inner')?.ParentGroupID).toBe('g-outer');
        expect(expandedScene.Nodes).toHaveLength(4);
        expect(expandedScene.Edges).toHaveLength(3);
        expect(expandedScene.Edges.every((e) => !e.ReanchoredSourceGroupID && !e.ReanchoredTargetGroupID)).toBe(true);
    });

    it('sanitizes ComputedTokens in ResolveDiagramExportTheme and fails closed on non-concrete CssTokens or Font var() in ValidateResolvedDiagramTheme', () => {
        const sanitized = ResolveDiagramExportTheme({
            Appearance: 'light',
            ComputedTokens: {
                '--custom-rgb': 'rgb(10, 20, 30)',
                '--custom-mix': 'color-mix(in srgb, #ff0000 50%, #0000ff)',
                '--custom-alias': 'var(--mj-brand-primary)',
                '--custom-channels': '10, 20, 30',
                '--custom-font': "'Montserrat', Arial, sans-serif",
                '--drop-unresolved': 'var(--does-not-exist)',
                '--drop-url': 'url(https://cdn.example/bg.png)',
                '--drop-keyword': 'currentColor',
                '--drop-bare-font': 'UnknownBareFont',
            },
        });
        expect(sanitized.CssTokens['--custom-rgb']).toBe('#0a141e');
        expect(sanitized.CssTokens['--custom-mix']).toBe('#800080');
        expect(sanitized.CssTokens['--custom-alias']).toBe('#0076b6');
        expect(sanitized.CssTokens['--custom-channels']).toBe('10, 20, 30');
        expect(sanitized.CssTokens['--custom-font']).toBe('Montserrat, Arial, sans-serif');
        expect(sanitized.CssTokens['--drop-unresolved']).toBeUndefined();
        expect(sanitized.CssTokens['--drop-url']).toBeUndefined();
        expect(sanitized.CssTokens['--drop-keyword']).toBeUndefined();
        expect(sanitized.CssTokens['--drop-bare-font']).toBeUndefined();
        expect(() => ValidateResolvedDiagramTheme(sanitized)).not.toThrow();

        const badThemes: Array<{ Label: string; Theme: DiagramResolvedTheme }> = [
            { Label: 'invalid token name', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, badKey: '#ffffff' } } },
            { Label: 'var() inside CssTokens', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, '--x': 'var(--mj-brand-primary)' } } },
            { Label: 'url() inside CssTokens', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, '--x': 'url(https://x)' } } },
            { Label: 'currentColor inside CssTokens', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, '--x': 'currentColor' } } },
            { Label: 'rgba() inside CssTokens', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, '--x': 'rgba(1,2,3,0.5)' } } },
            { Label: 'empty CssTokens value', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: { ...LIGHT_DIAGRAM_THEME.CssTokens, '--x': '   ' } } },
            { Label: 'array CssTokens', Theme: { ...LIGHT_DIAGRAM_THEME, CssTokens: [] as unknown as Record<string, string> } },
            { Label: 'var() in resolved HeadingFont', Theme: { ...LIGHT_DIAGRAM_THEME, HeadingFont: 'var(--mj-font-family)' } },
            { Label: 'var() in resolved BodyFont', Theme: { ...LIGHT_DIAGRAM_THEME, BodyFont: 'var(--mj-font-family)' } },
            { Label: 'var() in resolved MonoFont', Theme: { ...LIGHT_DIAGRAM_THEME, MonoFont: 'var(--mj-font-family-mono)' } },
        ];
        for (const tc of badThemes) {
            expect(() => ValidateResolvedDiagramTheme(tc.Theme), `Expected ${tc.Label} to throw`).toThrow();
        }
    });

    it('enforces >= 3:1 border contrast on groups, header-band nodes, badges, card slots, edge labels, annotations, and spatial-grid DDA backdrops', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'border-contrast-and-spatial',
            Pages: [{ ID: 'p1', Name: 'Dark', Order: 0, BackgroundToken: '--mj-brand-secondary' }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                // Huge oversized group (> 64 grid cells) spanning the top band
                {
                    ID: 'g-huge', Kind: 'swimlane', Label: 'Oversized Band', ZIndex: 0,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 0, Y: 0 }, Size: { Width: 3600, Height: 600 },
                },
                // Higher-z group overlapping a lower-z filled node
                {
                    ID: 'g-over-node', Kind: 'group', Label: 'Foreground Group', ZIndex: 5,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 80, Y: 720 }, Size: { Width: 260, Height: 160 },
                },
            ],
            Nodes: [
                {
                    ID: 'n-under-group', Kind: 'process', Label: 'Underneath', ZIndex: 1,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 700 }, Size: { Width: 200, Height: 120 }, Ports: [],
                },
                {
                    ID: 'n-card-band', Kind: 'card', Label: 'Header Band Card', ZIndex: 2,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 400, Y: 700 }, Size: { Width: 220, Height: 140 }, Ports: [],
                    Badges: [{ Label: 'Custom', Value: 'Low', Color: '#f8fafc' }],
                    Card: { Kind: 'EntityView', ViewID: 'v-border', EntityName: 'Accounts', Display: 'kpi' },
                },
                {
                    ID: 'n-start-badge', Kind: 'start-end', Label: 'Tinted Pill', AccentColor: '#0076b6', ZIndex: 2,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 680, Y: 700 }, Size: { Width: 200, Height: 100 }, Ports: [],
                    Badges: [{ Label: 'Tag', Value: '1', Color: '#e2e8f0' }],
                },
                // Distant node for long diagonal straight edge triggering SpatialRectGrid DDA traversal
                {
                    ID: 'n-far', Kind: 'process', Label: 'Far Corner', ZIndex: 2,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 3200, Y: 2600 }, Size: { Width: 140, Height: 70 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-long-diag', PageID: 'p1', LayerID: 'l1', ZIndex: 3,
                    SourceNodeID: 'n-card-band', TargetNodeID: 'n-far',
                    Routing: 'straight', Label: 'Cross-Canvas Link',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-callout-border', Kind: 'callout', Text: 'Callout', Tone: 'neutral', ZIndex: 4,
                    PageID: 'p1', LayerID: 'l1', Position: { X: 400, Y: 900 }, Size: { Width: 200, Height: 120 },
                    Card: { Kind: 'Artifact', ArtifactID: 'a-border', Display: 'preview' },
                },
            ],
        };

        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);
        assertNoCssExpressionsInScene(scene);

        // Foreground group border contrasts against exterior backdrops, body fill, and header fill
        const fgGroup = scene.Groups.find((g) => g.ID === 'g-over-node')!;
        expect(ComputeDiagramContrastRatio(fgGroup.Paths[0]!.Stroke, fgGroup.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(fgGroup.Paths[0]!.Stroke, fgGroup.Paths[1]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        // Card node border, badge border, and card-slot border all meet >= 3:1
        const cardNode = scene.Nodes.find((n) => n.ID === 'n-card-band')!;
        expect(ComputeDiagramContrastRatio(cardNode.Paths[0]!.Stroke, cardNode.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(cardNode.Paths[0]!.Stroke, cardNode.Paths[1]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(cardNode.Paths[0]!.Stroke, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(cardNode.CardSlot!.Border, cardNode.CardSlot!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(cardNode.CardSlot!.Border, cardNode.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        for (const badge of cardNode.Badges) {
            expect(ComputeDiagramContrastRatio(badge.Border, badge.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(badge.Border, cardNode.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }

        // Badge on tinted start-end fill meets >= 3:1 against both pill fill and node fill
        const startPill = scene.Nodes.find((n) => n.ID === 'n-start-badge')!;
        expect(startPill.Badges).toHaveLength(1);
        expect(ComputeDiagramContrastRatio(startPill.Badges[0]!.Border, startPill.Badges[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(startPill.Badges[0]!.Border, startPill.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        // Long diagonal edge (DDA traversal) and its label pill border meet >= 3:1 contrast
        const longEdge = scene.Edges.find((e) => e.ID === 'e-long-diag')!;
        expect(ComputeDiagramContrastRatio(longEdge.Color, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(longEdge.LabelBorder!, longEdge.LabelFill!)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(longEdge.LabelBorder!, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);

        // Callout annotation border & card-slot border meet >= 3:1 against dark canvas and callout fill
        const callout = scene.Annotations.find((a) => a.ID === 'ann-callout-border')!;
        expect(ComputeDiagramContrastRatio(callout.Paths[0]!.Stroke, callout.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(callout.Paths[0]!.Stroke, scene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(callout.CardSlot!.Border, callout.CardSlot!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(callout.CardSlot!.Border, callout.Paths[0]!.Fill)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
    });

    it('bounds backdrop compositing on 1,000 coincident groups and 300 nested groups while preserving shallow-stack contrast', () => {
        // 1. 1,000 coincident groups + top actor, label annotation, and crossing edge complete quickly without cubic blowup
        const coincidentDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'coincident-1000-groups',
            Pages: [{ ID: 'p1', Name: 'Coincident', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: Array.from({ length: 1000 }, (_, i) => ({
                ID: `cg-${String(i).padStart(4, '0')}`,
                Kind: 'group',
                Label: `Group ${i}`,
                PageID: 'p1',
                LayerID: 'l1',
                Position: { X: 0, Y: 0 },
                Size: { Width: 400, Height: 300 },
            })),
            Nodes: [
                {
                    ID: 'n-actor-over-coincident', Kind: 'actor', Label: 'Operator', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 140, Y: 100 }, Size: { Width: 110, Height: 90 }, Ports: [],
                },
                {
                    ID: 'n-outside', Kind: 'process', Label: 'Outside', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 520, Y: 110 }, Size: { Width: 120, Height: 60 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-coincident', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-actor-over-coincident', TargetNodeID: 'n-outside',
                    Routing: 'straight', StartMarker: 'open-diamond', Label: 'Link',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-coincident-label', Kind: 'label', Text: 'Overlay Label', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 60, Y: 220 }, Size: { Width: 160, Height: 30 },
                },
            ],
        };
        const tCoincidentStart = performance.now();
        const coincidentScene = BuildDiagramScene(coincidentDoc, 'p1', LIGHT_DIAGRAM_THEME);
        const coincidentMs = performance.now() - tCoincidentStart;
        expect(coincidentMs).toBeLessThan(5000);
        expect(coincidentScene.Groups).toHaveLength(1000);
        assertNoCssExpressionsInScene(coincidentScene);
        const topActor = coincidentScene.Nodes.find((n) => n.ID === 'n-actor-over-coincident')!;
        expect(ComputeDiagramContrastRatio(topActor.AccentColor, LIGHT_DIAGRAM_THEME.SurfaceCard)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        expect(ComputeDiagramContrastRatio(topActor.TextRuns[0]!.Color, LIGHT_DIAGRAM_THEME.SurfaceCard)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);

        // 2. 300 properly nested groups + deep actor + crossing edge stay fast and exercise memoized ancestor compositing
        const nestedDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'nested-300-groups',
            Pages: [{ ID: 'p1', Name: 'Nested', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: Array.from({ length: 300 }, (_, i) => ({
                ID: `ng-${String(i).padStart(4, '0')}`,
                Kind: i % 2 === 0 ? 'swimlane' : 'group',
                Label: `Nested ${i}`,
                ParentGroupID: i > 0 ? `ng-${String(i - 1).padStart(4, '0')}` : undefined,
                PageID: 'p1',
                LayerID: 'l1',
                Position: { X: i * 2, Y: i * 2 },
                Size: { Width: 2000 - i * 4, Height: 2000 - i * 4 },
            })),
            Nodes: [
                {
                    ID: 'n-deep', Kind: 'actor', Label: 'Deep Actor', GroupID: 'ng-0299', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 860, Y: 860 }, Size: { Width: 120, Height: 80 }, Ports: [],
                },
                {
                    ID: 'n-ext', Kind: 'process', Label: 'External', PageID: 'p1', LayerID: 'l1',
                    Position: { X: 2150, Y: 870 }, Size: { Width: 120, Height: 60 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-nested-cross', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-deep', TargetNodeID: 'n-ext',
                    Routing: 'straight', StartMarker: 'open-diamond', Label: 'Deep Cross',
                },
            ],
        };
        const tNestedStart = performance.now();
        const nestedScene = BuildDiagramScene(nestedDoc, 'p1', LIGHT_DIAGRAM_THEME);
        const nestedMs = performance.now() - tNestedStart;
        expect(nestedMs).toBeLessThan(5000);
        expect(nestedScene.Groups).toHaveLength(300);
        assertNoCssExpressionsInScene(nestedScene);

        // Collapsing an outer group in the 300-deep chain still resolves collapsed ancestors quickly
        const collapsedNestedDoc: DiagramDocument = {
            ...nestedDoc,
            Groups: nestedDoc.Groups.map((g, idx) => (idx === 10 ? { ...g, Collapsed: true } : g)),
        };
        const collapsedNestedScene = BuildDiagramScene(collapsedNestedDoc, 'p1', LIGHT_DIAGRAM_THEME);
        expect(collapsedNestedScene.Groups).toHaveLength(11);
        expect(collapsedNestedScene.Nodes.map((n) => n.ID)).toEqual(['n-ext']);

        // 3. Shallow stacks (1, 2, 3 translucent groups) composite exact Source-Over colors including page background
        const sourceOverExact = (fillsTopToBottom: readonly string[], pageBg: string): string => {
            let r = 0;
            let g = 0;
            let b = 0;
            let t = 1;
            for (const hex of fillsTopToBottom) {
                const c = ParseDiagramColorRgba(hex)!;
                r += t * 0.88 * c.R;
                g += t * 0.88 * c.G;
                b += t * 0.88 * c.B;
                t *= 0.12;
            }
            const bg = ParseDiagramColorRgba(pageBg)!;
            return FormatDiagramHexColor({ R: r + t * bg.R, G: g + t * bg.G, B: b + t * bg.B });
        };

        const accentSwatches = ['#dc2626', '#15803d', '#2563eb'];
        for (const depth of [1, 2, 3] as const) {
            const shallowDoc: DiagramDocument = {
                SchemaVersion: 2,
                ID: `shallow-stack-${depth}`,
                Pages: [{ ID: 'p1', Name: 'Dark', Order: 0, BackgroundToken: '--mj-brand-secondary' }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
                Groups: Array.from({ length: depth }, (_, i) => ({
                    ID: `sg-${i}`,
                    Kind: 'swimlane',
                    Label: `Layer ${i}`,
                    AccentColor: accentSwatches[i]!,
                    ParentGroupID: i > 0 ? `sg-${i - 1}` : undefined,
                    PageID: 'p1',
                    LayerID: 'l1',
                    Position: { X: 20 + i * 20, Y: 20 + i * 44 },
                    Size: { Width: 560 - i * 40, Height: 420 - i * 54 },
                })),
                Nodes: [
                    {
                        ID: 'n-shallow-actor', Kind: 'actor', Label: 'Shallow', GroupID: `sg-${depth - 1}`,
                        PageID: 'p1', LayerID: 'l1',
                        Position: { X: 220, Y: 220 }, Size: { Width: 110, Height: 80 }, Ports: [],
                    },
                    {
                        ID: 'n-shallow-out', Kind: 'process', Label: 'Out', PageID: 'p1', LayerID: 'l1',
                        Position: { X: 680, Y: 230 }, Size: { Width: 110, Height: 60 }, Ports: [],
                    },
                ],
                Edges: [
                    {
                        ID: 'e-shallow', PageID: 'p1', LayerID: 'l1',
                        SourceNodeID: 'n-shallow-out', TargetNodeID: 'n-shallow-actor',
                        Routing: 'straight', EndMarker: 'open-diamond',
                    },
                ],
                Annotations: [
                    {
                        ID: 'ann-shallow', Kind: 'label', Text: 'Check', PageID: 'p1', LayerID: 'l1',
                        Position: { X: 210, Y: 315 }, Size: { Width: 120, Height: 28 },
                    },
                ],
            };
            const shallowScene = BuildDiagramScene(shallowDoc, 'p1', LIGHT_DIAGRAM_THEME);
            const orderedBodiesTopToBottom = Array.from({ length: depth }, (_, i) =>
                shallowScene.Groups.find((g) => g.ID === `sg-${depth - 1 - i}`)!.Paths[0]!.Fill,
            );
            const expectedComposite = sourceOverExact(orderedBodiesTopToBottom, shallowScene.Background);
            const edge = shallowScene.Edges.find((e) => e.ID === 'e-shallow')!;
            expect(edge.EndMarker?.Paths[0]?.Fill).toBe(expectedComposite);

            const actor = shallowScene.Nodes.find((n) => n.ID === 'n-shallow-actor')!;
            expect(ComputeDiagramContrastRatio(actor.AccentColor, expectedComposite)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(actor.TextRuns[0]!.Color, expectedComposite)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);

            const label = shallowScene.Annotations.find((a) => a.ID === 'ann-shallow')!;
            const labelBg = label.Paths[0]?.Fill ?? expectedComposite;
            expect(ComputeDiagramContrastRatio(label.TextRuns[0]!.Color, labelBg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
        }

        // 4+ overlays at 0.88 opacity reduce page transmittance to 0.053/255, yielding identical backdrop over black vs white canvas
        const buildDepth4MarkerFill = (pageBgToken: string): string => {
            const d4Doc: DiagramDocument = {
                SchemaVersion: 2,
                ID: 'depth-4-opaque',
                Pages: [{ ID: 'p1', Name: 'P1', Order: 0, BackgroundToken: pageBgToken }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
                Groups: Array.from({ length: 4 }, (_, i) => ({
                    ID: `d4-${i}`, Kind: 'group', Label: `D${i}`,
                    ParentGroupID: i > 0 ? `d4-${i - 1}` : undefined,
                    PageID: 'p1', LayerID: 'l1',
                    Position: { X: 10 + i * 10, Y: 10 + i * 40 },
                    Size: { Width: 500 - i * 20, Height: 460 - i * 50 },
                })),
                Nodes: [
                    { ID: 'n-d4-in', Kind: 'actor', Label: 'In', GroupID: 'd4-3', PageID: 'p1', LayerID: 'l1', Position: { X: 200, Y: 250 }, Size: { Width: 80, Height: 70 }, Ports: [] },
                    { ID: 'n-d4-out', Kind: 'process', Label: 'Out', PageID: 'p1', LayerID: 'l1', Position: { X: 620, Y: 255 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                ],
                Edges: [{ ID: 'e-d4', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n-d4-out', TargetNodeID: 'n-d4-in', Routing: 'straight', EndMarker: 'open-diamond' }],
            };
            return BuildDiagramScene(d4Doc, 'p1', LIGHT_DIAGRAM_THEME).Edges[0]!.EndMarker!.Paths[0]!.Fill;
        };
        expect(buildDepth4MarkerFill('--mj-bg-surface')).toBe(buildDepth4MarkerFill('--mj-brand-secondary'));
    });

    it('covers all published MJ semantic --mj-bg/text/border/brand/status color tokens in light and dark Node tables while failing closed on unknown tokens', () => {
        const tokensCssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../primitives-core/styles/tokens.css');
        const css = readFileSync(tokensCssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const nonColorTextSizeTokens = new Set([
            '--mj-text-xs', '--mj-text-sm', '--mj-text-base', '--mj-text-lg', '--mj-text-xl',
            '--mj-text-2xl', '--mj-text-3xl', '--mj-text-4xl', '--mj-text-5xl', '--mj-text-6xl', '--mj-text-display',
        ]);
        const publishedColorTokens = new Set<string>();
        for (const match of css.matchAll(/(--mj-(?:bg|text|border|brand|status)-[\w-]+)\s*:/g)) {
            const name = match[1]!;
            if (!nonColorTextSizeTokens.has(name)) publishedColorTokens.add(name);
        }
        expect(publishedColorTokens.size).toBeGreaterThanOrEqual(63);

        const lightRaw = BuildDiagramCssTokenTable('light');
        const darkRaw = BuildDiagramCssTokenTable('dark');
        for (const token of publishedColorTokens) {
            expect(lightRaw[token], `Missing light raw token ${token}`).toMatch(HEX_COLOR_RE);
            expect(darkRaw[token], `Missing dark raw token ${token}`).toMatch(HEX_COLOR_RE);
            expect(LIGHT_DIAGRAM_THEME.CssTokens[token], `Missing light resolved token ${token}`).toMatch(HEX_COLOR_RE);
            expect(DARK_DIAGRAM_THEME.CssTokens[token], `Missing dark resolved token ${token}`).toMatch(HEX_COLOR_RE);
            expect(ResolveConcreteColor(`var(${token})`, 'light', LIGHT_DIAGRAM_THEME.CssTokens)).toMatch(HEX_COLOR_RE);
            expect(ResolveConcreteColor(`var(${token})`, 'dark', DARK_DIAGRAM_THEME.CssTokens)).toMatch(HEX_COLOR_RE);
        }

        // End-to-end scene build in both appearances using previously missing semantic tokens across page, group, node, badge, and edge
        const tokenDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'semantic-token-coverage',
            Pages: [{ ID: 'p1', Name: 'Hover Surface', Order: 0, BackgroundToken: '--mj-bg-surface-hover' }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g-tok', Kind: 'swimlane', Label: 'Violet Group', AccentColor: 'var(--mj-text-violet)',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 20, Y: 20 }, Size: { Width: 460, Height: 200 },
                },
            ],
            Nodes: [
                {
                    ID: 'n-tertiary', Kind: 'process', Label: 'Tertiary Node', AccentColor: 'var(--mj-brand-tertiary)',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 40, Y: 80 }, Size: { Width: 160, Height: 80 }, Ports: [],
                    Badges: [{ Label: 'Hover', Value: 'Active', Color: 'var(--mj-bg-surface-active)' }],
                },
                {
                    ID: 'n-link', Kind: 'decision', Label: 'Link Node', AccentColor: 'var(--mj-text-link)',
                    PageID: 'p1', LayerID: 'l1', Position: { X: 540, Y: 80 }, Size: { Width: 160, Height: 80 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-disabled', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n-tertiary', TargetNodeID: 'n-link',
                    Color: 'var(--mj-text-disabled)', Label: 'Inactive link',
                },
            ],
        };
        expect(ValidateDiagramDocument(tokenDoc)).toEqual([]);
        for (const theme of [LIGHT_DIAGRAM_THEME, DARK_DIAGRAM_THEME]) {
            const built = BuildDiagramScene(tokenDoc, 'p1', theme);
            assertNoCssExpressionsInScene(built);
            expect(built.Background).toBe(theme.CssTokens['--mj-bg-surface-hover']);
            expect(built.Edges[0]!.Color).toMatch(HEX_COLOR_RE);
            expect(ComputeDiagramContrastRatio(built.Edges[0]!.Color, built.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }

        // Unknown tokens and non-color font-size tokens must still fail closed
        for (const invalidToken of ['--mj-brand-does-not-exist', '--mj-bg-unknown', '--mj-text-xs', '--mj-text-display']) {
            expect(() => ResolveConcreteColor(`var(${invalidToken})`, 'light', LIGHT_DIAGRAM_THEME.CssTokens)).toThrow(/unresolved CSS variable/);
            expect(() => ResolveConcreteColor(`var(${invalidToken})`, 'dark', DARK_DIAGRAM_THEME.CssTokens)).toThrow(/unresolved CSS variable/);
        }
        const badBgDoc: DiagramDocument = {
            ...tokenDoc,
            Pages: [{ ID: 'p1', Name: 'Bad', Order: 0, BackgroundToken: '--mj-bg-does-not-exist' }],
        };
        expect(() => BuildDiagramScene(badBgDoc, 'p1', LIGHT_DIAGRAM_THEME)).toThrow(/unresolved CSS variable/);
    });

    it('bounds edge backdrop grid queries for huge flat, vertical, and diagonal spans across all routings and ClipToPage:false (Cycle 4 F-1)', () => {
        // Exact F-1 repro: 339-byte valid JSON document with nodes at X=0 and X=1e12, default edge, no page Size
        const reproJson = JSON.stringify({
            SchemaVersion: 2,
            ID: 'huge-span-repro',
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                { ID: 'n2', Kind: 'process', Label: 'Far', Position: { X: 1e12, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2' }],
            Groups: [],
        });
        const imported = ImportDiagramFromJson(reproJson);
        expect(ValidateDiagramDocument(imported)).toEqual([]);
        const tRepro = performance.now();
        const reproScene = BuildDiagramScene(imported, undefined, LIGHT_DIAGRAM_THEME);
        expect(performance.now() - tRepro).toBeLessThan(500);
        expect(reproScene.Nodes).toHaveLength(2);
        expect(reproScene.Edges).toHaveLength(1);
        assertNoCssExpressionsInScene(reproScene);

        // Matrix: spans 1e12, 1e17 (and 1e20 > 2^53 cells), flat/vertical/diagonal, straight/curved/orthogonal, unbounded + ClipToPage:false
        const routings: readonly DiagramEdgeRouting[] = ['straight', 'curved', 'orthogonal'];
        const spans = [1e12, 1e17, 1e20] as const;
        const orientations = [
            { Name: 'flat', Direction: 'horizontal' as const, Target: (s: number) => ({ X: s, Y: 0 }) },
            { Name: 'vertical', Direction: 'vertical' as const, Target: (s: number) => ({ X: 0, Y: s }) },
            { Name: 'diagonal', Direction: 'horizontal' as const, Target: (s: number) => ({ X: s, Y: s }) },
        ] as const;
        const pageModes = [
            { Name: 'unbounded', Size: undefined, ClipToPage: undefined },
            { Name: 'explicit-unclipped', Size: { Width: 800, Height: 600 }, ClipToPage: false },
        ] as const;

        for (const span of spans) {
            for (const orient of orientations) {
                for (const routing of routings) {
                    for (const pageMode of pageModes) {
                        const doc: DiagramDocument = {
                            SchemaVersion: 2,
                            ID: `span-${span}-${orient.Name}-${routing}-${pageMode.Name}`,
                            Direction: orient.Direction,
                            DefaultRouting: routing,
                            Pages: [{ ID: 'p1', Name: 'Span', Order: 0, ...(pageMode.Size ? { Size: pageMode.Size } : {}) }],
                            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
                            Nodes: [
                                { ID: 'a', Kind: 'process', Label: 'A', PageID: 'p1', LayerID: 'l1', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                                { ID: 'b', Kind: 'process', Label: 'B', PageID: 'p1', LayerID: 'l1', Position: orient.Target(span), Size: { Width: 160, Height: 80 }, Ports: [] },
                            ],
                            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b', Routing: routing }],
                            Groups: [],
                        };
                        const t0 = performance.now();
                        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME, {
                            ...(pageMode.ClipToPage === false ? { ClipToPage: false } : {}),
                        });
                        const elapsedMs = performance.now() - t0;
                        expect(elapsedMs, `${doc.ID} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(500);
                        expect(scene.Nodes).toHaveLength(2);
                        expect(scene.Edges).toHaveLength(1);
                        expect(scene.ClipToPage).toBe(false);
                        assertNoCssExpressionsInScene(scene);
                    }
                }
            }
        }

        // 300 edges at span 1e8 must stay fast instead of paying per-edge DDA span cost
        const multiEdgeDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'many-long-edges-1e8',
            Pages: [{ ID: 'p1', Name: 'Many', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n-left', Kind: 'process', Label: 'Left', PageID: 'p1', LayerID: 'l1', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                { ID: 'n-right', Kind: 'process', Label: 'Right', PageID: 'p1', LayerID: 'l1', Position: { X: 1e8, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
            ],
            Edges: Array.from({ length: 300 }, (_, i) => ({
                ID: `e-${i}`, PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n-left', TargetNodeID: 'n-right', Routing: 'straight' as const,
            })),
            Groups: [],
        };
        const tMulti = performance.now();
        const multiScene = BuildDiagramScene(multiEdgeDoc, 'p1', LIGHT_DIAGRAM_THEME);
        expect(performance.now() - tMulti).toBeLessThan(1000);
        expect(multiScene.Edges).toHaveLength(300);

        // Correctness check: direct-scan fallback still detects a crossed lower-layer obstacle and enforces contrast
        const obstacleCases = [
            { Name: 'flat', Dir: 'horizontal' as const, BPos: { X: 1e12, Y: 0 }, ObsPos: { X: 5e11 - 200, Y: -60 } },
            { Name: 'vertical', Dir: 'vertical' as const, BPos: { X: 0, Y: 1e12 }, ObsPos: { X: -60, Y: 5e11 - 200 } },
            { Name: 'diagonal', Dir: 'horizontal' as const, BPos: { X: 1e12, Y: 1e12 }, ObsPos: { X: 5e11 - 200, Y: 5e11 - 200 } },
        ] as const;
        for (const oc of obstacleCases) {
            const crossDoc: DiagramDocument = {
                SchemaVersion: 2,
                ID: `huge-span-obstacle-${oc.Name}`,
                Direction: oc.Dir,
                Pages: [{ ID: 'p1', Name: 'Light', Order: 0, BackgroundToken: '--mj-text-primary' }],
                Layers: [
                    { ID: 'l0', PageID: 'p1', Name: 'Obstacle', Order: 0, Visible: true, Locked: false },
                    { ID: 'l1', PageID: 'p1', Name: 'Graph', Order: 1, Visible: true, Locked: false },
                ],
                Nodes: [
                    { ID: 'obs', Kind: 'custom', Label: 'Dark Obstacle', PageID: 'p1', LayerID: 'l0', Position: oc.ObsPos, Size: { Width: 400, Height: 400 }, Ports: [] },
                    { ID: 'a', Kind: 'process', Label: 'A', PageID: 'p1', LayerID: 'l1', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                    { ID: 'b', Kind: 'process', Label: 'B', PageID: 'p1', LayerID: 'l1', Position: oc.BPos, Size: { Width: 160, Height: 80 }, Ports: [] },
                ],
                Edges: [
                    {
                        ID: 'e-cross', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b',
                        Routing: 'straight', Color: DARK_DIAGRAM_THEME.Surface,
                    },
                ],
                Groups: [],
            };
            const crossScene = BuildDiagramScene(crossDoc, 'p1', DARK_DIAGRAM_THEME);
            const edge = crossScene.Edges[0]!;
            // Against page background (#f1f5f9) alone, DARK_DIAGRAM_THEME.Surface (#1e293b) already has >12:1 contrast;
            // detecting the crossed obstacle (#1e293b) forces adjustment to contrast >= 3:1 against BOTH backgrounds.
            expect(edge.Color).not.toBe(DARK_DIAGRAM_THEME.Surface);
            expect(ComputeDiagramContrastRatio(edge.Color, DARK_DIAGRAM_THEME.Surface)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
            expect(ComputeDiagramContrastRatio(edge.Color, crossScene.Background)).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST_RATIO);
        }
    });

    it('resolves ordinary Brand Kit font stacks with unsupported generics, Data-prefixed names, and near-limit stacks while keeping ValidateDiagramFontStack strict (Cycle 4 F-2)', () => {
        // 1. Named families paired with unsupported CSS generic families (cursive, fantasy, emoji, math, fangsong)
        const genericCases = [
            { Input: 'Pacifico, cursive', ExpectedStack: 'Pacifico, Helvetica, Arial, sans-serif', ExpectedSub: 'Pacifico -> Helvetica' },
            { Input: 'Brush Script MT, cursive', ExpectedStack: "'Brush Script MT', Helvetica, Arial, sans-serif", ExpectedSub: 'Brush Script MT -> Helvetica' },
            { Input: 'Papyrus, fantasy', ExpectedStack: 'Papyrus, Helvetica, Arial, sans-serif', ExpectedSub: 'Papyrus -> Helvetica' },
            { Input: 'Noto Color Emoji, emoji', ExpectedStack: "'Noto Color Emoji', Helvetica, Arial, sans-serif", ExpectedSub: 'Noto Color Emoji -> Helvetica' },
            { Input: 'STIX Two Math, math', ExpectedStack: "'STIX Two Math', Helvetica, Arial, sans-serif", ExpectedSub: 'STIX Two Math -> Helvetica' },
            { Input: 'STFangsong, fangsong', ExpectedStack: 'STFangsong, Helvetica, Arial, sans-serif', ExpectedSub: 'STFangsong -> Helvetica' },
            { Input: 'Playfair Display, Georgia, fantasy', ExpectedStack: "'Playfair Display', Georgia, 'Times New Roman', Times, serif", ExpectedSub: 'Playfair Display -> Times-Roman' },
            { Input: 'cursive, Arial', ExpectedStack: 'Arial', ExpectedSub: 'cursive -> Helvetica' },
        ] as const;

        for (const tc of genericCases) {
            const theme = ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: tc.Input, BodyFont: tc.Input } });
            expect(theme.HeadingFont).toBe(tc.ExpectedStack);
            expect(theme.BodyFont).toBe(tc.ExpectedStack);
            expect(theme.FontSubstitutions).toContain(tc.ExpectedSub);
            expect(() => ValidateResolvedDiagramTheme(theme)).not.toThrow();
            expect(() => ValidateDiagramFontStack(theme.HeadingFont)).not.toThrow();
            // ValidateDiagramFontStack remains strict for unresolved stacks containing unsupported generics
            expect(() => ValidateDiagramFontStack(tc.Input)).toThrow(/unsupported font family/i);
            expect(() => ValidateResolvedDiagramTheme({ ...LIGHT_DIAGRAM_THEME, HeadingFont: tc.Input })).toThrow(/unsupported font family/i);
        }

        // Stacks with ONLY unsupported generics or invalid CSS keywords still fail closed in ResolveDiagramExportTheme
        for (const rejected of ['cursive', 'fantasy', 'emoji', 'math', 'fangsong', 'cursive, fantasy', 'Pacifico, inherit', 'Arial, currentColor']) {
            expect(() => ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: rejected } })).toThrow(/unsupported font family/i);
        }

        // 2. Family names containing plain words like "Data", "Expression", "Var", "URL" are allowed; scheme/function forms stay rejected
        const safeNamedCases = [
            { Input: '"Data Sans", sans-serif', Expected: "'Data Sans', sans-serif", ExpectedSub: 'Data Sans -> Helvetica', Face: 'Helvetica' as const },
            { Input: 'Data Mono, monospace', Expected: "'Data Mono', monospace", ExpectedSub: 'Data Mono -> Courier', Face: 'Courier' as const },
            { Input: 'Expression Pro, sans-serif', Expected: "'Expression Pro', sans-serif", ExpectedSub: 'Expression Pro -> Helvetica', Face: 'Helvetica' as const },
            { Input: 'Var Grotesk, sans-serif', Expected: "'Var Grotesk', sans-serif", ExpectedSub: 'Var Grotesk -> Helvetica', Face: 'Helvetica' as const },
            { Input: 'URL Mono, monospace', Expected: "'URL Mono', monospace", ExpectedSub: 'URL Mono -> Courier', Face: 'Courier' as const },
        ] as const;
        for (const tc of safeNamedCases) {
            const theme = ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: tc.Input, BodyFont: tc.Input } });
            expect(theme.HeadingFont).toBe(tc.Expected);
            expect(theme.FontSubstitutions).toContain(tc.ExpectedSub);
            expect(() => ValidateResolvedDiagramTheme(theme)).not.toThrow();
            const direct = ValidateDiagramFontStack(tc.Input);
            expect(direct.Stack).toBe(tc.Expected);
            expect(direct.StandardFace).toBe(tc.Face);
        }
        const dataCursive = ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: 'Data Sans, cursive' } });
        expect(dataCursive.HeadingFont).toBe("'Data Sans', Helvetica, Arial, sans-serif");
        expect(dataCursive.FontSubstitutions).toContain('Data Sans -> Helvetica');

        for (const unsafe of [
            'data:text/css, sans-serif',
            'data:image/png;base64,abc',
            'javascript:alert, sans-serif',
            'vbscript:msgbox, sans-serif',
            'url(https://cdn.example/font.woff2)',
            'expression(alert(1))',
            'Data:Sans, sans-serif',
        ]) {
            expect(() => ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: unsafe } })).toThrow(/unsafe|unsupported/i);
            expect(() => ValidateDiagramFontStack(unsafe)).toThrow(/unsafe|unsupported/i);
        }

        // 3. Stacks within the 256-char limit that grow past 256 when quoted or given fallbacks trim cleanly and validate
        const nineteenFamiliesEndingInArial = [
            ...Array.from({ length: 18 }, (_, i) => `Font Fam ${String(i + 1).padStart(2, '0')}`),
            'Arial',
        ].join(', ');
        expect(nineteenFamiliesEndingInArial.length).toBeLessThanOrEqual(256);
        // Naive quoting of all 18 multi-word families adds 36 chars, pushing past 256
        expect(nineteenFamiliesEndingInArial.length + 36).toBeGreaterThan(256);

        const longArialTheme = ResolveDiagramExportTheme({
            BrandTheme: { HeadingFont: nineteenFamiliesEndingInArial, BodyFont: nineteenFamiliesEndingInArial },
        });
        expect(longArialTheme.HeadingFont.length).toBeLessThanOrEqual(256);
        expect(longArialTheme.HeadingFont.startsWith("'Font Fam 01',")).toBe(true);
        expect(longArialTheme.HeadingFont.endsWith(', Arial')).toBe(true);
        expect(longArialTheme.FontSubstitutions).toContain('Font Fam 01 -> Helvetica');
        expect(() => ValidateResolvedDiagramTheme(longArialTheme)).not.toThrow();
        expect(() => ValidateDiagramFontStack(longArialTheme.HeadingFont)).not.toThrow();

        // Near-256 stack without a direct face (needs fallback appended too)
        const sixteenCustomFamilies = Array.from({ length: 16 }, (_, i) => `Custom Sans ${String(i + 1).padStart(2, '0')}`).join(', ');
        expect(sixteenCustomFamilies.length).toBeLessThanOrEqual(256);
        expect(sixteenCustomFamilies.length + 32 + 30).toBeGreaterThan(256);
        const longNoFallbackTheme = ResolveDiagramExportTheme({ BrandTheme: { BodyFont: sixteenCustomFamilies } });
        expect(longNoFallbackTheme.BodyFont.length).toBeLessThanOrEqual(256);
        expect(longNoFallbackTheme.BodyFont.startsWith("'Custom Sans 01',")).toBe(true);
        expect(longNoFallbackTheme.BodyFont.endsWith('Helvetica, Arial, sans-serif')).toBe(true);
        expect(longNoFallbackTheme.FontSubstitutions).toContain('Custom Sans 01 -> Helvetica');
        expect(() => ValidateResolvedDiagramTheme(longNoFallbackTheme)).not.toThrow();

        // Near-256 stack ending in Georgia, Arial preserves serif standard face and direct fallback
        const serifTailStack = [
            ...Array.from({ length: 17 }, (_, i) => `Serif Fam ${String(i + 1).padStart(2, '0')}`),
            'Georgia',
            'Arial',
        ].join(', ');
        expect(serifTailStack.length).toBeLessThanOrEqual(256);
        expect(serifTailStack.length + 34).toBeGreaterThan(256);
        const serifTailTheme = ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: serifTailStack } });
        expect(serifTailTheme.HeadingFont.length).toBeLessThanOrEqual(256);
        expect(ValidateDiagramFontStack(serifTailTheme.HeadingFont).StandardFace).toBe('Times-Roman');
        expect(serifTailTheme.FontSubstitutions).toContain('Serif Fam 01 -> Times-Roman');
        expect(() => ValidateResolvedDiagramTheme(serifTailTheme)).not.toThrow();

        // Full BuildDiagramScene works end-to-end with these resolved Brand Kit themes
        const brandDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'brand-font-compat-scene',
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Brand Step', Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 70 }, Ports: [] }],
            Edges: [],
            Groups: [],
        };
        const brandScene = BuildDiagramScene(brandDoc, undefined, longArialTheme);
        expect(brandScene.Theme.HeadingFont).toBe(longArialTheme.HeadingFont);
        assertNoCssExpressionsInScene(brandScene);

        // Inputs strictly over 256 chars still fail closed in both resolver and validator
        const oversizedStack = `${Array.from({ length: 22 }, (_, i) => `Brand Font ${String(i + 1).padStart(2, '0')}`).join(', ')}, Arial`;
        expect(oversizedStack.length).toBeGreaterThan(256);
        expect(() => ResolveDiagramExportTheme({ BrandTheme: { HeadingFont: oversizedStack } })).toThrow(/unsafe|unsupported/i);
        expect(() => ValidateDiagramFontStack(oversizedStack)).toThrow(/unsafe|unsupported/i);
    });
});
