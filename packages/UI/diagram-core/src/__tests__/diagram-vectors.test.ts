import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    ApplyDiagramOperations,
    BuildDiagramScene,
    ComputeDiagramRevision,
    DARK_DIAGRAM_THEME,
    ExportDiagramSceneToSvg,
    ExportDiagramToJson,
    ExportDiagramToMermaid,
    ExportDiagramToSvg,
    ImportDiagramFromJson,
    LIGHT_DIAGRAM_THEME,
    MaterializeDiagram,
    RenderDiagramSceneToSvg,
    ResolveDiagramExportTheme,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramScene,
} from '../index.js';
import {
    DiagramPdfUnsupportedGlyphError,
    EncodeWinAnsiPdfString,
    ExportDiagramScenesToPdf,
    ExportDiagramToPdf,
    PDF_POINTS_PER_CSS_PIXEL,
    PreflightDiagramPdfExport,
} from '../formats/pdf.js';

function createIcfMultiPageDocument(): DiagramDocument {
    return {
        ID: 'icf-board-review-doc',
        Title: 'ICF — Claire Dubois Évaluation & Café Crème',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Pages: [
            { ID: 'page-intake', Name: 'Intake — Entrée', Order: 0, Size: { Width: 800, Height: 480 } },
            { ID: 'page-jury', Name: 'Jury — Délibération', Order: 1, Size: { Width: 960, Height: 540 } },
        ],
        Layers: [
            { ID: 'layer-intake-main', PageID: 'page-intake', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-intake-hidden', PageID: 'page-intake', Name: 'Hidden Drafts', Order: 1, Visible: false, Locked: false },
            { ID: 'layer-jury-main', PageID: 'page-jury', Name: 'Jury Main', Order: 0, Visible: true, Locked: false },
        ],
        Groups: [
            {
                ID: 'grp-intake',
                PageID: 'page-intake',
                LayerID: 'layer-intake-main',
                Kind: 'swimlane',
                Label: 'Phase 1 — Réception',
                Subtitle: 'Claire Dubois',
                Position: { X: 24, Y: 24 },
                Size: { Width: 720, Height: 260 },
                AccentColor: 'var(--mj-brand-primary)',
            },
        ],
        Nodes: [
            {
                ID: 'n-start',
                PageID: 'page-intake',
                LayerID: 'layer-intake-main',
                Kind: 'start-end',
                Label: 'Entrée ICF',
                Subtitle: 'Café & Fromage',
                Position: { X: 56, Y: 96 },
                Size: { Width: 170, Height: 68 },
                GroupID: 'grp-intake',
                Ports: [{ ID: 'n-start-out', Direction: 'output', Side: 'right', Multiple: true }],
            },
            {
                ID: 'n-card',
                PageID: 'page-intake',
                LayerID: 'layer-intake-main',
                Kind: 'card',
                Label: 'Budget €250 — “2026”',
                Position: { X: 320, Y: 84 },
                Size: { Width: 240, Height: 140 },
                GroupID: 'grp-intake',
                Badges: [{ Label: 'Tier', Value: 'Or', Tone: 'brand' }],
                Card: {
                    Kind: 'EntityView',
                    ViewID: 'secret-view-id-999',
                    EntityName: 'ICF: Confidential Grants',
                    ValueField: 'SecretAmount',
                    Display: 'kpi',
                },
                Ports: [{ ID: 'n-card-in', Direction: 'input', Side: 'left', Multiple: true }],
            },
            {
                ID: 'n-hidden',
                PageID: 'page-intake',
                LayerID: 'layer-intake-hidden',
                Kind: 'process',
                Label: 'Hidden Layer Sentinel',
                Position: { X: 600, Y: 96 },
                Size: { Width: 140, Height: 64 },
                Ports: [],
            },
            {
                ID: 'n-jury',
                PageID: 'page-jury',
                LayerID: 'layer-jury-main',
                Kind: 'decision',
                Label: 'Comité Côte d’Or?',
                Position: { X: 140, Y: 120 },
                Size: { Width: 200, Height: 120 },
                Ports: [],
            },
        ],
        Edges: [
            {
                ID: 'e-1',
                PageID: 'page-intake',
                LayerID: 'layer-intake-main',
                SourceNodeID: 'n-start',
                SourcePortID: 'n-start-out',
                TargetNodeID: 'n-card',
                TargetPortID: 'n-card-in',
                Label: 'Vérifier dossier',
                LineStyle: 'dashed',
                EndMarker: 'arrow',
            },
        ],
        Annotations: [
            {
                ID: 'ann-1',
                PageID: 'page-intake',
                LayerID: 'layer-intake-main',
                Kind: 'callout',
                Text: 'Note: Claire révise l’archive',
                Position: { X: 56, Y: 310 },
                Size: { Width: 240, Height: 90 },
                Tone: 'warning',
            },
        ],
    };
}

interface ParsedPdfStructure {
    Header: string;
    ObjectCount: number;
    PageCount: number;
    MediaBoxes: Array<[number, number, number, number]>;
    ObjectOffsetsValid: boolean;
    FontEncodings: string[];
    ContentStreams: string[];
}

/** Independent lightweight PDF 1.4 structural & xref byte-offset verifier. */
function parsePdfIndependently(bytes: Uint8Array): ParsedPdfStructure {
    const latin1 = new TextDecoder('latin1').decode(bytes);
    const headerEnd = latin1.indexOf('\n');
    const header = latin1.slice(0, headerEnd);

    const startxrefMatch = /startxref\n(\d+)\n%%EOF\n?$/.exec(latin1);
    if (!startxrefMatch) throw new Error('Missing startxref / %%EOF trailer');
    const xrefOffset = Number(startxrefMatch[1]);
    const xrefSection = latin1.slice(xrefOffset);
    const xrefHeader = /^xref\n0 (\d+)\n/.exec(xrefSection);
    if (!xrefHeader) throw new Error('Invalid xref table header');
    const objectCount = Number(xrefHeader[1]) - 1;

    const entryMatches = [...xrefSection.matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)];
    if (entryMatches.length !== objectCount + 1) {
        throw new Error(`Expected ${objectCount + 1} xref entries, found ${entryMatches.length}`);
    }

    let allOffsetsValid = true;
    for (let id = 1; id <= objectCount; id++) {
        const entry = entryMatches[id]!;
        const offset = Number(entry[1]);
        const expectedPrefix = `${id} 0 obj\n`;
        const actualPrefix = latin1.slice(offset, offset + expectedPrefix.length);
        if (actualPrefix !== expectedPrefix) {
            allOffsetsValid = false;
        }
    }

    const pagesCountMatch = /\/Type \/Pages \/Kids \[[^\]]+\] \/Count (\d+)/.exec(latin1);
    const pageCount = pagesCountMatch ? Number(pagesCountMatch[1]) : 0;

    const mediaBoxes: Array<[number, number, number, number]> = [];
    for (const m of latin1.matchAll(/\/MediaBox \[([0-9.-]+) ([0-9.-]+) ([0-9.-]+) ([0-9.-]+)\]/g)) {
        mediaBoxes.push([Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]);
    }

    const fontEncodings = [...latin1.matchAll(/\/BaseFont \/([^\s/]+)\s+\/Encoding \/([^\s>]+)/g)].map(
        (m) => `${m[1]}:${m[2]}`,
    );

    const contentStreams = [...latin1.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]!);

    return {
        Header: header,
        ObjectCount: objectCount,
        PageCount: pageCount,
        MediaBoxes: mediaBoxes,
        ObjectOffsetsValid: allOffsetsValid,
        FontEncodings: fontEncodings,
        ContentStreams: contentStreams,
    };
}

describe('PR1-S06: root exports, standalone scene SVG, and deterministic vector PDF', () => {
    it('publishes local operations, materialization, theme, and scene APIs while keeping legacy root exports callable', () => {
        const doc = createIcfMultiPageDocument();
        expect(ValidateDiagramDocument(doc)).toEqual([]);

        const rev = ComputeDiagramRevision(doc);
        const applied = ApplyDiagramOperations(doc, [{ Type: 'update_document', Changes: { Title: 'Updated ICF Title' } }], {
            ExpectedRevision: rev,
        });
        expect(applied.Success).toBe(true);
        if (applied.Success) {
            expect(applied.Document.Title).toBe('Updated ICF Title');
        }

        const materialized = MaterializeDiagram(doc);
        expect(materialized.Document.ID).toBe(doc.ID);

        // Existing root export APIs stay callable
        const json = ExportDiagramToJson(doc);
        const roundTrip = ImportDiagramFromJson(json);
        expect(roundTrip.ID).toBe(doc.ID);
        expect(ExportDiagramToSvg(doc)).toContain('<svg');
        expect(ExportDiagramToMermaid(doc)).toContain('flowchart LR');
    });

    it('keeps XML parser and PDF writer out of the root canvas entry graph', () => {
        const indexSource = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
        expect(indexSource).not.toContain('./formats');
        expect(indexSource).not.toContain('saxes');
        expect(indexSource).not.toContain('pdf');
    });

    it('renders standalone scene SVG in both light and dark themes without stylesheets or card leaks', () => {
        const doc = createIcfMultiPageDocument();
        const lightSvg = ExportDiagramSceneToSvg(doc, { PageID: 'page-intake', Theme: LIGHT_DIAGRAM_THEME });
        const darkSvg = ExportDiagramSceneToSvg(doc, { PageID: 'page-intake', Theme: DARK_DIAGRAM_THEME });

        for (const svg of [lightSvg, darkSvg]) {
            expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
            expect(svg).toContain('viewBox="0 0 800 480"');
            expect(svg).toContain('<clipPath id="mj-scene-clip">');
            expect(svg).toContain('Entrée ICF');
            expect(svg).toContain('Café &amp; Fromage');
            expect(svg).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
            // No unresolved CSS variables, currentColor, stylesheets, hidden layers, or card secrets
            expect(svg).not.toContain('var(');
            expect(svg).not.toContain('currentColor');
            expect(svg).not.toContain('<style');
            expect(svg).not.toContain('Hidden Layer Sentinel');
            expect(svg).not.toContain('secret-view-id-999');
            expect(svg).not.toContain('Confidential Grants');
            expect(svg).not.toContain('SecretAmount');
        }

        // Light and dark appearances produce distinct concrete backgrounds
        expect(lightSvg).toContain(`fill="${LIGHT_DIAGRAM_THEME.Background}"`);
        expect(darkSvg).toContain(`fill="${DARK_DIAGRAM_THEME.Background}"`);
        expect(LIGHT_DIAGRAM_THEME.Background).not.toBe(DARK_DIAGRAM_THEME.Background);
    });

    it('rejects unresolved var() or currentColor tokens when serializing a tampered scene', () => {
        const doc = createIcfMultiPageDocument();
        const scene = BuildDiagramScene(doc, 'page-intake', LIGHT_DIAGRAM_THEME);
        const tampered = { ...scene, Background: 'var(--mj-bg-canvas)' } as DiagramScene;
        expect(() => RenderDiagramSceneToSvg(tampered)).toThrow();

        const tamperedCurrentColor = { ...scene, Background: 'currentColor' } as DiagramScene;
        expect(() => RenderDiagramSceneToSvg(tamperedCurrentColor)).toThrow();
    });

    it('emits deterministic multi-page vector PDF with exact 72/96 MediaBox, valid xref offsets, and WinAnsi accented labels', () => {
        const doc = createIcfMultiPageDocument();
        const run1 = ExportDiagramToPdf(doc, { Theme: LIGHT_DIAGRAM_THEME });
        const run2 = ExportDiagramToPdf(doc, { Theme: LIGHT_DIAGRAM_THEME });

        // Byte-for-byte determinism
        expect(run1.Bytes.length).toBeGreaterThan(500);
        expect(Buffer.from(run1.Bytes).equals(Buffer.from(run2.Bytes))).toBe(true);
        expect(run1.PageCount).toBe(2);
        expect(run1.PageSizesPt).toEqual([
            { Width: 800 * PDF_POINTS_PER_CSS_PIXEL, Height: 480 * PDF_POINTS_PER_CSS_PIXEL },
            { Width: 960 * PDF_POINTS_PER_CSS_PIXEL, Height: 540 * PDF_POINTS_PER_CSS_PIXEL },
        ]);

        const parsed = parsePdfIndependently(run1.Bytes);
        expect(parsed.Header).toBe('%PDF-1.4');
        expect(parsed.ObjectOffsetsValid).toBe(true);
        expect(parsed.PageCount).toBe(2);
        expect(parsed.MediaBoxes).toEqual([
            [0, 0, 600, 360],
            [0, 0, 720, 405],
        ]);
        expect(parsed.FontEncodings).toContain('Helvetica:WinAnsiEncoding');
        expect(parsed.FontEncodings).toContain('Helvetica-Bold:WinAnsiEncoding');
        expect(parsed.ContentStreams).toHaveLength(2);

        const page1Stream = parsed.ContentStreams[0]!;
        const page2Stream = parsed.ContentStreams[1]!;

        // Local CTM transform at 0.75 pt/px
        expect(page1Stream).toContain('0.75 0 0 -0.75 0 360 cm');
        expect(page2Stream).toContain('0.75 0 0 -0.75 0 405 cm');
        // Accented French labels and WinAnsi punctuation encoded cleanly as octal bytes
        expect(page1Stream).toContain(EncodeWinAnsiPdfString('Entrée ICF', 'page-intake', 'Intake'));
        expect(page1Stream).toContain(EncodeWinAnsiPdfString('Café & Fromage', 'page-intake', 'Intake'));
        expect(page1Stream).toContain(EncodeWinAnsiPdfString(RESTRICTED_CARD_PLACEHOLDER_LABEL, 'page-intake', 'Intake'));
        expect(page2Stream).toContain(EncodeWinAnsiPdfString('Comité Côte', 'page-jury', 'Jury'));
        expect(page2Stream).toContain(EncodeWinAnsiPdfString('d’Or?', 'page-jury', 'Jury'));

        // Zero card secrets or hidden layer text in PDF bytes
        const fullText = new TextDecoder('latin1').decode(run1.Bytes);
        expect(fullText).not.toContain('secret-view-id-999');
        expect(fullText).not.toContain('Confidential Grants');
        expect(fullText).not.toContain('Hidden Layer Sentinel');
    });

    it('normalizes NFD combining accents into WinAnsi cleanly', () => {
        const nfd = 'Cafe\u0301 Cre\u0300me';
        const encoded = EncodeWinAnsiPdfString(nfd, 'p1', 'Page 1');
        expect(encoded).toBe('(Caf\\351 Cr\\350me)');
    });

    it('reports font substitutions during preflight and export for custom Brand Kit fonts', () => {
        const doc = createIcfMultiPageDocument();
        const brandTheme = ResolveDiagramExportTheme({
            Appearance: 'light',
            BrandTheme: {
                HeadingFont: 'Playfair Display, Georgia, serif',
                BodyFont: 'Montserrat, Helvetica, sans-serif',
            },
        });
        const scenes = doc.Pages!.map((p) => BuildDiagramScene(doc, p, brandTheme));
        const preflight = PreflightDiagramPdfExport(scenes);
        expect(preflight.Supported).toBe(true);
        expect(preflight.FontSubstitutions.length).toBeGreaterThan(0);
        expect(preflight.Warnings.some((w) => w.Code === 'FONT_SUBSTITUTION')).toBe(true);

        const pdf = ExportDiagramScenesToPdf(scenes);
        expect(pdf.FontSubstitutions).toEqual(preflight.FontSubstitutions);
    });

    it('throws DiagramPdfUnsupportedGlyphError identifying the page for non-WinAnsi glyphs', () => {
        const doc = createIcfMultiPageDocument();
        doc.Nodes[3]!.Label = 'Jury 奶酪 Review';
        let caught: unknown;
        try {
            ExportDiagramToPdf(doc, { Theme: LIGHT_DIAGRAM_THEME });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(DiagramPdfUnsupportedGlyphError);
        const err = caught as DiagramPdfUnsupportedGlyphError;
        expect(err.Code).toBe('UNSUPPORTED_PDF_GLYPH');
        expect(err.PageID).toBe('page-jury');
        expect(err.PageName).toBe('Jury — Délibération');
        expect(err.Character).toBe('奶');
        expect(err.CodePoint).toBe('U+5976');

        // Preflight surfaces the same error before export without producing broken bytes
        const scenes = doc.Pages!.map((p) => BuildDiagramScene(doc, p, LIGHT_DIAGRAM_THEME));
        const preflight = PreflightDiagramPdfExport(scenes);
        expect(preflight.Supported).toBe(false);
        expect(preflight.UnsupportedGlyphError?.PageID).toBe('page-jury');
    });

    it('F-2: preserves Safe: Masked and all 144 ordinary badge label/value pairs without floating-point truncation in scene, SVG, and PDF', () => {
        const labels = ['Safe', 'Tier', 'Status', 'Step', 'Path', 'Owner', 'Rows', 'SLA', 'Risk', 'Stage', 'Batch', 'Lot'];
        const values = ['Masked', 'Pending', 'Main', 'Sealed', 'Active', 'Claire', '24', '2d', 'Low', 'Jury', 'AOC', 'Or'];
        const pairs = labels.flatMap((Label) => values.map((Value) => ({ Label, Value, Tone: 'brand' as const })));

        // Verify 'Safe: Masked', 'Tier: Pending', 'Status: Main', and 'Step: Sealed' specifically across scene, SVG, and PDF
        const criticalBadges = [
            { Label: 'Safe', Value: 'Masked', Tone: 'neutral' as const },
            { Label: 'Tier', Value: 'Pending', Tone: 'warning' as const },
            { Label: 'Status', Value: 'Main', Tone: 'brand' as const },
            { Label: 'Step', Value: 'Sealed', Tone: 'success' as const },
        ];
        const criticalDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'icf-f2-badge-rounding',
            Title: 'ICF Badge Precision Verification',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-kpi',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'card',
                    Label: 'ICF Jury KPI',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 400, Height: 180 },
                    Card: { Kind: 'EntityView', ViewID: 'v-icf-jury', EntityName: 'ICF: Scores', Display: 'kpi' },
                    Badges: criticalBadges,
                    Ports: [],
                },
                {
                    ID: 'n-narrow',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Tight',
                    Position: { X: 480, Y: 40 },
                    Size: { Width: 88, Height: 92 },
                    Badges: [{ Label: 'Provenance', Value: 'UnverifiedLongBadge', Tone: 'warning' }],
                    Ports: [],
                },
            ],
            Edges: [],
        };

        const scene = BuildDiagramScene(criticalDoc, 'p1', LIGHT_DIAGRAM_THEME);
        const kpiNode = scene.Nodes.find((n) => n.ID === 'n-kpi')!;
        expect(kpiNode.BadgesTruncated).toBe(false);
        expect(kpiNode.Badges.map((b) => b.TextRun.Text)).toEqual([
            'Safe: Masked',
            'Tier: Pending',
            'Status: Main',
            'Step: Sealed',
        ]);

        // Genuinely narrow node still truncates cleanly
        const narrowNode = scene.Nodes.find((n) => n.ID === 'n-narrow')!;
        expect(narrowNode.BadgesTruncated).toBe(true);
        expect(narrowNode.Badges[0]!.TextRun.Text).toContain('…');

        const svg = ExportDiagramSceneToSvg(criticalDoc, { PageID: 'p1', Theme: LIGHT_DIAGRAM_THEME });
        const pdf = ExportDiagramToPdf(criticalDoc, { PageIDs: ['p1'], Theme: LIGHT_DIAGRAM_THEME });
        const parsedPdf = parsePdfIndependently(pdf.Bytes);
        const pdfStream = parsedPdf.ContentStreams[0]!;

        for (const expectedText of ['Safe: Masked', 'Tier: Pending', 'Status: Main', 'Step: Sealed']) {
            expect(svg).toContain(`>${expectedText}</text>`);
            expect(pdfStream).toContain(EncodeWinAnsiPdfString(expectedText, 'p1', 'Main'));
        }

        // Sweep all 144 ordinary pairs in wide nodes to ensure zero IEEE-754 subtraction truncations
        const sweepNodes = pairs.map((badge, idx) => ({
            ID: `sweep-${idx}`,
            PageID: 'p1',
            LayerID: 'l1',
            Kind: 'process' as const,
            Label: `Node ${idx}`,
            Position: { X: (idx % 6) * 420, Y: Math.floor(idx / 6) * 120 },
            Size: { Width: 400, Height: 100 },
            Badges: [badge],
            Ports: [],
        }));
        const sweepScene = BuildDiagramScene(
            {
                SchemaVersion: 2,
                ID: 'icf-f2-badge-sweep',
                Pages: [{ ID: 'p1', Name: 'Sweep', Order: 0 }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: sweepNodes,
                Edges: [],
            },
            'p1',
            LIGHT_DIAGRAM_THEME,
        );
        const sweepById = new Map(sweepScene.Nodes.map((n) => [n.ID, n]));
        const truncatedPairs: string[] = [];
        for (let i = 0; i < pairs.length; i++) {
            const expected = `${pairs[i]!.Label}: ${pairs[i]!.Value}`;
            const node = sweepById.get(`sweep-${i}`)!;
            const rendered = node.Badges[0]?.TextRun.Text;
            if (node.BadgesTruncated || rendered !== expected) {
                truncatedPairs.push(`${expected} -> ${String(rendered)}`);
            }
        }
        expect(truncatedPairs).toEqual([]);
    });
});
