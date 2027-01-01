/**
 * Pure L0 deterministic multi-page vector PDF 1.4 writer consuming `DiagramScene`.
 *
 * Emits exact media boxes at 72/96 pt per CSS pixel, local CTM transforms,
 * vector paths (M/L/C/Q/Z), strokes, fills, opacity ExtGStates, standard Type1
 * fonts with explicit WinAnsi encoding, byte-accurate xref tables, and trailers.
 * Rejects unsupported glyphs with an explicit page-identifying error rather than
 * emitting broken text or falling back to a bitmap.
 */
import { DiagramIdsEqual } from '../ids.js';
import { NormalizeDiagramDocument } from '../model-validation.js';
import {
    BuildDiagramScene,
    type BuildDiagramSceneOptions,
    type DiagramScene,
    type DiagramSceneAnnotation,
    type DiagramSceneBadge,
    type DiagramSceneCardSlot,
    type DiagramSceneEdge,
    type DiagramSceneGroup,
    type DiagramSceneNode,
} from '../scene.js';
import { BuildRoundedRectPath, type DiagramScenePath, type DiagramSceneTextRun } from '../scene-geometry.js';
import {
    AssertConcreteCssColor,
    ParseDiagramColorRgba,
    ResolveDiagramExportTheme,
    ValidateDiagramFontStack,
    ValidateResolvedDiagramTheme,
    type DiagramResolvedTheme,
    type DiagramStandardFontFace,
    type DiagramThemeResolutionOptions,
} from '../theme.js';
import type { DiagramDocument, DiagramEdgeLineStyle, DiagramSize } from '../types.js';

/** Exact CSS pixel (96 px/in) to PDF point (72 pt/in) conversion factor (§3.3). */
export const PDF_POINTS_PER_CSS_PIXEL = 72 / 96; // 0.75 pt per CSS pixel (72 pt/in ÷ 96 px/in).
/** Bold font-weight threshold selecting bold standard PDF Type1 faces. */
const PDF_BOLD_WEIGHT_THRESHOLD = 600; // CSS font-weight >= 600 maps to bold Type1 face.
/** Precision multiplier for PDF stream numeric coordinates and colors. */
const PDF_NUM_PRECISION = 1000; // Three decimal places keep vector paths crisp and deterministic.
/** Quadratic-to-cubic Bézier elevation ratio (2/3). */
const QUAD_TO_CUBIC_WEIGHT = 2 / 3; // Exact algebraic conversion from quadratic to cubic Bézier control points.
/** Minimum ASCII printable code point in WinAnsiEncoding. */
const WINANSI_ASCII_MIN = 0x20; // Space (U+0020) is the lowest printable ASCII character.
/** Maximum ASCII printable code point in WinAnsiEncoding. */
const WINANSI_ASCII_MAX = 0x7e; // Tilde (U+007E) is the highest printable ASCII character.
/** Minimum Latin-1 supplement code point mapped 1:1 in WinAnsiEncoding. */
const WINANSI_LATIN1_MIN = 0xa0; // Non-breaking space (U+00A0) starts the 1:1 Latin-1 block.
/** Maximum Latin-1 supplement code point mapped 1:1 in WinAnsiEncoding. */
const WINANSI_LATIN1_MAX = 0xff; // ÿ (U+00FF) ends the 1:1 Latin-1 block.
/** Maximum 8-bit RGB channel value used to normalize PDF 0..1 color components. */
const RGB_CHANNEL_MAX = 255; // 8-bit sRGB channel divisor for PDF rg/RG operators.
/** PDF 1.4 header with high-bit binary comment line per PDF Reference §3.4.1. */
const PDF_BINARY_HEADER = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // "%PDF-1.4\n"
    0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // "%\xE2\xE3\xCF\xD3\n"
]);

/** Windows-1252 (WinAnsiEncoding) code points in the 0x80..0x9F range. */
const WINANSI_SPECIAL_MAP: Readonly<Record<number, number>> = Object.freeze({
    0x20ac: 0x80, // €
    0x201a: 0x82, // ‚
    0x0192: 0x83, // ƒ
    0x201e: 0x84, // „
    0x2026: 0x85, // …
    0x2020: 0x86, // †
    0x2021: 0x87, // ‡
    0x02c6: 0x88, // ˆ
    0x2030: 0x89, // ‰
    0x0160: 0x8a, // Š
    0x2039: 0x8b, // ‹
    0x0152: 0x8c, // Œ
    0x017d: 0x8e, // Ž
    0x2018: 0x91, // ‘
    0x2019: 0x92, // ’
    0x201c: 0x93, // “
    0x201d: 0x94, // ”
    0x2022: 0x95, // •
    0x2013: 0x96, // –
    0x2014: 0x97, // —
    0x02dc: 0x98, // ˜
    0x2122: 0x99, // ™
    0x0161: 0x9a, // š
    0x203a: 0x9b, // ›
    0x0153: 0x9c, // œ
    0x017e: 0x9e, // ž
    0x0178: 0x9f, // Ÿ
});

const STANDARD_PDF_FONTS: ReadonlyArray<{ Key: string; BaseFont: string }> = [
    { Key: 'F1', BaseFont: 'Helvetica' },
    { Key: 'F2', BaseFont: 'Helvetica-Bold' },
    { Key: 'F3', BaseFont: 'Times-Roman' },
    { Key: 'F4', BaseFont: 'Times-Bold' },
    { Key: 'F5', BaseFont: 'Courier' },
    { Key: 'F6', BaseFont: 'Courier-Bold' },
];

/** Diagnostic warning surfaced before or alongside PDF serialization (e.g. font substitution). */
export interface DiagramPdfWarning {
    Code: 'FONT_SUBSTITUTION';
    PageID?: string;
    Message: string;
}

/** Explicit typed error thrown when a diagram contains a glyph not representable in WinAnsi PDF fonts. */
export class DiagramPdfUnsupportedGlyphError extends Error {
    public readonly Code = 'UNSUPPORTED_PDF_GLYPH';
    public constructor(
        public readonly PageID: string,
        public readonly PageName: string,
        public readonly Character: string,
        public readonly CodePoint: string,
    ) {
        super(
            `PDF export cannot safely render character "${Character}" (${CodePoint}) on page "${PageName}" (${PageID}) using standard WinAnsi PDF fonts.`,
        );
        this.name = 'DiagramPdfUnsupportedGlyphError';
    }
}

/** Preflight report surfacing font substitutions and unsupported glyph errors before export. */
export interface DiagramPdfPreflightResult {
    Supported: boolean;
    FontSubstitutions: readonly string[];
    Warnings: readonly DiagramPdfWarning[];
    UnsupportedGlyphError?: DiagramPdfUnsupportedGlyphError;
}

/** Options for `ExportDiagramScenesToPdf`. */
export interface DiagramPdfExportOptions {
    Title?: string;
}

/** Options for `ExportDiagramToPdf`. */
export interface DiagramDocumentPdfExportOptions extends BuildDiagramSceneOptions, DiagramPdfExportOptions {
    /** Subset of page IDs to export in listed order. Defaults to all pages in document order. */
    PageIDs?: readonly string[];
    Theme?: DiagramResolvedTheme;
    ThemeOptions?: DiagramThemeResolutionOptions;
}

/** Output payload produced by the deterministic L0 PDF writer. */
export interface DiagramPdfExportResult {
    Bytes: Uint8Array;
    PageCount: number;
    PageSizesPt: readonly DiagramSize[];
    FontSubstitutions: readonly string[];
    Warnings: readonly DiagramPdfWarning[];
}

function encodeAsciiBytes(value: string): Uint8Array {
    const out = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code > 0x7f) {
            throw new Error(`Unexpected non-ASCII byte (0x${code.toString(16)}) in PDF structure`);
        }
        out[i] = code;
    }
    return out;
}

function fmt(n: number): string {
    const rounded = Math.round(n * PDF_NUM_PRECISION) / PDF_NUM_PRECISION;
    if (Object.is(rounded, -0)) return '0';
    return String(rounded);
}

/**
 * Encodes a string into a PDF literal string using explicit WinAnsiEncoding.
 * Normalizes combining accents (NFC) first and throws `DiagramPdfUnsupportedGlyphError`
 * on any unsupported code point.
 */
export function EncodeWinAnsiPdfString(text: string, pageID: string, pageName: string): string {
    const normalized = text.normalize('NFC');
    const out: string[] = ['('];
    for (const ch of normalized) {
        const cp = ch.codePointAt(0)!;
        const byte = mapCodePointToWinAnsi(cp);
        if (byte === undefined) {
            const hex = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
            throw new DiagramPdfUnsupportedGlyphError(pageID, pageName, ch, hex);
        }
        if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
            out.push('\\', String.fromCharCode(byte));
        } else if (byte >= WINANSI_ASCII_MIN && byte <= WINANSI_ASCII_MAX) {
            out.push(String.fromCharCode(byte));
        } else {
            out.push(`\\${byte.toString(8).padStart(3, '0')}`);
        }
    }
    out.push(')');
    return out.join('');
}

function mapCodePointToWinAnsi(cp: number): number | undefined {
    if (cp >= WINANSI_ASCII_MIN && cp <= WINANSI_ASCII_MAX) return cp;
    if (cp >= WINANSI_LATIN1_MIN && cp <= WINANSI_LATIN1_MAX) return cp;
    return WINANSI_SPECIAL_MAP[cp];
}

function resolvePdfFontKey(face: DiagramStandardFontFace, weight: number): string {
    const bold = weight >= PDF_BOLD_WEIGHT_THRESHOLD;
    if (face === 'Times-Roman') return bold ? 'F4' : 'F3';
    if (face === 'Courier') return bold ? 'F6' : 'F5';
    return bold ? 'F2' : 'F1';
}

interface PdfPageBuilderContext {
    PageID: string;
    PageName: string;
    Commands: string[];
    AlphaStates: Map<string, string>;
    Substitutions: Set<string>;
}

function ensureAlphaState(ctx: PdfPageBuilderContext, fillAlpha: number, strokeAlpha: number): string {
    const fa = fmt(Math.max(0, Math.min(1, fillAlpha)));
    const sa = fmt(Math.max(0, Math.min(1, strokeAlpha)));
    const sig = `${fa}|${sa}`;
    let key = ctx.AlphaStates.get(sig);
    if (!key) {
        key = `GS${ctx.AlphaStates.size + 1}`;
        ctx.AlphaStates.set(sig, key);
    }
    return key;
}

function emitPdfColor(color: string, path: string): { R: string; G: string; B: string; A: number } {
    const concrete = AssertConcreteCssColor(color, path);
    const rgba = ParseDiagramColorRgba(concrete);
    if (!rgba) throw new Error(`${path}: unable to parse concrete color "${color}"`);
    return {
        R: fmt(rgba.R / RGB_CHANNEL_MAX),
        G: fmt(rgba.G / RGB_CHANNEL_MAX),
        B: fmt(rgba.B / RGB_CHANNEL_MAX),
        A: rgba.A,
    };
}

function emitPathCommands(pathD: string, out: string[]): void {
    const tokens = pathD.match(/[MLCQZmlcqz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g);
    if (!tokens) return;
    let i = 0;
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    let cmd = '';

    const nextNum = (): number => {
        const val = Number(tokens[i++]);
        if (!Number.isFinite(val)) throw new Error(`Invalid numeric coordinate in scene path "${pathD}"`);
        return val;
    };

    while (i < tokens.length) {
        const tok = tokens[i]!;
        if (/^[MLCQZmlcqz]$/.test(tok)) {
            cmd = tok;
            i++;
            if (cmd === 'Z' || cmd === 'z') {
                out.push('h');
                curX = startX;
                curY = startY;
                continue;
            }
        }
        if (cmd === 'M' || cmd === 'm') {
            const x = nextNum() + (cmd === 'm' ? curX : 0);
            const y = nextNum() + (cmd === 'm' ? curY : 0);
            out.push(`${fmt(x)} ${fmt(y)} m`);
            curX = x;
            curY = y;
            startX = x;
            startY = y;
            cmd = cmd === 'm' ? 'l' : 'L';
        } else if (cmd === 'L' || cmd === 'l') {
            const x = nextNum() + (cmd === 'l' ? curX : 0);
            const y = nextNum() + (cmd === 'l' ? curY : 0);
            out.push(`${fmt(x)} ${fmt(y)} l`);
            curX = x;
            curY = y;
        } else if (cmd === 'C' || cmd === 'c') {
            const rel = cmd === 'c';
            const x1 = nextNum() + (rel ? curX : 0);
            const y1 = nextNum() + (rel ? curY : 0);
            const x2 = nextNum() + (rel ? curX : 0);
            const y2 = nextNum() + (rel ? curY : 0);
            const x = nextNum() + (rel ? curX : 0);
            const y = nextNum() + (rel ? curY : 0);
            out.push(`${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)} ${fmt(x)} ${fmt(y)} c`);
            curX = x;
            curY = y;
        } else if (cmd === 'Q' || cmd === 'q') {
            const rel = cmd === 'q';
            const cx = nextNum() + (rel ? curX : 0);
            const cy = nextNum() + (rel ? curY : 0);
            const x = nextNum() + (rel ? curX : 0);
            const y = nextNum() + (rel ? curY : 0);
            const x1 = curX + QUAD_TO_CUBIC_WEIGHT * (cx - curX);
            const y1 = curY + QUAD_TO_CUBIC_WEIGHT * (cy - curY);
            const x2 = x + QUAD_TO_CUBIC_WEIGHT * (cx - x);
            const y2 = y + QUAD_TO_CUBIC_WEIGHT * (cy - y);
            out.push(`${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)} ${fmt(x)} ${fmt(y)} c`);
            curX = x;
            curY = y;
        } else {
            throw new Error(`Unsupported path command "${cmd}" in scene path`);
        }
    }
}

function lineCapCode(cap: DiagramScenePath['StrokeLinecap']): number {
    if (cap === 'round') return 1;
    if (cap === 'square') return 2;
    return 0;
}

function lineJoinCode(join: DiagramScenePath['StrokeLinejoin']): number {
    if (join === 'round') return 1;
    if (join === 'bevel') return 2;
    return 0;
}

function renderPdfPath(ctx: PdfPageBuilderContext, path: DiagramScenePath, diagPath: string): void {
    const hasFill = path.Fill !== 'none';
    const hasStroke = path.Stroke !== 'none' && path.StrokeWidth > 0;
    if (!hasFill && !hasStroke) return;

    const fillColor = hasFill ? emitPdfColor(path.Fill, `${diagPath}.Fill`) : null;
    const strokeColor = hasStroke ? emitPdfColor(path.Stroke, `${diagPath}.Stroke`) : null;
    const fillAlpha = fillColor ? fillColor.A * (path.FillOpacity ?? 1) : 1;
    const strokeAlpha = strokeColor ? strokeColor.A : 1;

    ctx.Commands.push('q');
    if (fillAlpha < 1 || strokeAlpha < 1) {
        const gsKey = ensureAlphaState(ctx, fillAlpha, strokeAlpha);
        ctx.Commands.push(`/${gsKey} gs`);
    }
    if (fillColor) {
        ctx.Commands.push(`${fillColor.R} ${fillColor.G} ${fillColor.B} rg`);
    }
    if (strokeColor) {
        ctx.Commands.push(`${strokeColor.R} ${strokeColor.G} ${strokeColor.B} RG`);
        ctx.Commands.push(`${fmt(path.StrokeWidth)} w`);
        if (path.StrokeLinecap) ctx.Commands.push(`${lineCapCode(path.StrokeLinecap)} J`);
        if (path.StrokeLinejoin) ctx.Commands.push(`${lineJoinCode(path.StrokeLinejoin)} j`);
        if (path.StrokeDasharray) {
            const nums = path.StrokeDasharray.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
            if (nums.length > 0) ctx.Commands.push(`[${nums.map(fmt).join(' ')}] 0 d`);
        }
    }
    emitPathCommands(path.PathD, ctx.Commands);
    ctx.Commands.push(hasFill && hasStroke ? 'B' : hasFill ? 'f' : 'S');
    ctx.Commands.push('Q');
}

function renderPdfTextRun(ctx: PdfPageBuilderContext, run: DiagramSceneTextRun, diagPath: string): void {
    if (!run.Text) return;
    const resolvedFont = ValidateDiagramFontStack(run.FontFamily, {}, `${diagPath}.FontFamily`);
    if (resolvedFont.Substitution) ctx.Substitutions.add(resolvedFont.Substitution);
    const fontKey = resolvePdfFontKey(resolvedFont.StandardFace, run.FontWeight);
    const color = emitPdfColor(run.Color, `${diagPath}.Color`);
    const encoded = EncodeWinAnsiPdfString(run.Text, ctx.PageID, ctx.PageName);

    let startX = run.X;
    if (run.Align === 'center') startX = run.X - run.Width / 2;
    else if (run.Align === 'right') startX = run.X - run.Width;

    ctx.Commands.push('q');
    if (color.A < 1) {
        const gsKey = ensureAlphaState(ctx, color.A, 1);
        ctx.Commands.push(`/${gsKey} gs`);
    }
    ctx.Commands.push(`${color.R} ${color.G} ${color.B} rg`);
    // The page CTM flips Y (0.75 0 0 -0.75 ...), so text matrix 1 0 0 -1 renders glyphs upright.
    ctx.Commands.push(`BT /${fontKey} ${fmt(run.FontSize)} Tf 1 0 0 -1 ${fmt(startX)} ${fmt(run.Y)} Tm ${encoded} Tj ET`);
    ctx.Commands.push('Q');
}

function renderPdfCardSlot(ctx: PdfPageBuilderContext, slot: DiagramSceneCardSlot): void {
    const { X, Y, Width, Height } = slot.Bounds;
    renderPdfPath(
        ctx,
        {
            PathD: BuildRoundedRectPath(X, Y, Width, Height, slot.BorderRadius),
            Fill: slot.Fill,
            Stroke: slot.Border,
            StrokeWidth: 1,
        },
        `CardSlot.${slot.OwnerID}`,
    );
    slot.PlaceholderRuns.forEach((run, i) => renderPdfTextRun(ctx, run, `CardSlot.${slot.OwnerID}.Text[${i}]`));
}

function renderPdfBadge(ctx: PdfPageBuilderContext, badge: DiagramSceneBadge, ownerID: string, index: number): void {
    const { X, Y, Width, Height } = badge.Bounds;
    renderPdfPath(
        ctx,
        {
            PathD: BuildRoundedRectPath(X, Y, Width, Height, badge.BorderRadius),
            Fill: badge.Fill,
            Stroke: badge.Border,
            StrokeWidth: 1,
        },
        `Node.${ownerID}.Badge[${index}]`,
    );
    renderPdfTextRun(ctx, badge.TextRun, `Node.${ownerID}.Badge[${index}].Text`);
}

function renderPdfGroup(ctx: PdfPageBuilderContext, group: DiagramSceneGroup): void {
    group.Paths.forEach((p, i) => renderPdfPath(ctx, p, `Group.${group.ID}.Path[${i}]`));
    group.TextRuns.forEach((t, i) => renderPdfTextRun(ctx, t, `Group.${group.ID}.Text[${i}]`));
}

function resolveDashPattern(style: DiagramEdgeLineStyle): string | undefined {
    if (style === 'dashed') return '7 4';
    if (style === 'dotted') return '2.5 3.5';
    return undefined;
}

function renderPdfEdge(ctx: PdfPageBuilderContext, edge: DiagramSceneEdge): void {
    renderPdfPath(
        ctx,
        {
            PathD: edge.LinePathD || edge.PathD,
            Fill: 'none',
            Stroke: edge.Color,
            StrokeWidth: edge.StrokeWidth,
            StrokeDasharray: resolveDashPattern(edge.LineStyle),
            StrokeLinecap: 'round',
            StrokeLinejoin: 'round',
        },
        `Edge.${edge.ID}.Stroke`,
    );
    edge.StartMarker?.Paths.forEach((p, i) => renderPdfPath(ctx, p, `Edge.${edge.ID}.StartMarker[${i}]`));
    edge.EndMarker?.Paths.forEach((p, i) => renderPdfPath(ctx, p, `Edge.${edge.ID}.EndMarker[${i}]`));
    if (edge.LabelBounds && edge.LabelRuns.length > 0) {
        const lb = edge.LabelBounds;
        renderPdfPath(
            ctx,
            {
                PathD: BuildRoundedRectPath(lb.X, lb.Y, lb.Width, lb.Height, Math.min(14, lb.Height / 2)),
                Fill: edge.LabelFill ?? '#ffffff',
                Stroke: edge.LabelBorder ?? edge.Color,
                StrokeWidth: 1.2,
            },
            `Edge.${edge.ID}.LabelBox`,
        );
        edge.LabelRuns.forEach((r, i) => renderPdfTextRun(ctx, r, `Edge.${edge.ID}.Label[${i}]`));
    }
}

function renderPdfNode(ctx: PdfPageBuilderContext, node: DiagramSceneNode): void {
    node.Paths.forEach((p, i) => renderPdfPath(ctx, p, `Node.${node.ID}.Path[${i}]`));
    node.TextRuns.forEach((t, i) => renderPdfTextRun(ctx, t, `Node.${node.ID}.Text[${i}]`));
    node.SubtitleRuns.forEach((t, i) => renderPdfTextRun(ctx, t, `Node.${node.ID}.Subtitle[${i}]`));
    node.Badges.forEach((b, i) => renderPdfBadge(ctx, b, node.ID, i));
    if (node.CardSlot) renderPdfCardSlot(ctx, node.CardSlot);
}

function renderPdfAnnotation(ctx: PdfPageBuilderContext, ann: DiagramSceneAnnotation): void {
    ann.Paths.forEach((p, i) => renderPdfPath(ctx, p, `Annotation.${ann.ID}.Path[${i}]`));
    ann.TextRuns.forEach((t, i) => renderPdfTextRun(ctx, t, `Annotation.${ann.ID}.Text[${i}]`));
    if (ann.CardSlot) renderPdfCardSlot(ctx, ann.CardSlot);
}

interface BuiltPdfPage {
    WidthPt: number;
    HeightPt: number;
    Stream: string;
    AlphaStates: ReadonlyMap<string, string>;
}

function buildPdfPage(scene: DiagramScene, substitutions: Set<string>, warnings: DiagramPdfWarning[]): BuiltPdfPage {
    ValidateResolvedDiagramTheme(scene.Theme);
    for (const sub of scene.Theme.FontSubstitutions) {
        if (!substitutions.has(sub)) {
            substitutions.add(sub);
            warnings.push({ Code: 'FONT_SUBSTITUTION', PageID: scene.PageID, Message: sub });
        }
    }
    const vb = scene.ViewBox;
    const widthPt = Math.max(1, Math.round(vb.Width * PDF_POINTS_PER_CSS_PIXEL * PDF_NUM_PRECISION) / PDF_NUM_PRECISION);
    const heightPt = Math.max(1, Math.round(vb.Height * PDF_POINTS_PER_CSS_PIXEL * PDF_NUM_PRECISION) / PDF_NUM_PRECISION);
    const tx = -vb.X * PDF_POINTS_PER_CSS_PIXEL;
    const ty = (vb.Y + vb.Height) * PDF_POINTS_PER_CSS_PIXEL;

    const ctx: PdfPageBuilderContext = {
        PageID: scene.PageID,
        PageName: scene.PageName,
        Commands: [],
        AlphaStates: new Map<string, string>(),
        Substitutions: new Set<string>(),
    };

    ctx.Commands.push('q');
    ctx.Commands.push(`${fmt(PDF_POINTS_PER_CSS_PIXEL)} 0 0 ${fmt(-PDF_POINTS_PER_CSS_PIXEL)} ${fmt(tx)} ${fmt(ty)} cm`);

    const bgColor = emitPdfColor(scene.Background, 'Scene.Background');
    ctx.Commands.push(`${bgColor.R} ${bgColor.G} ${bgColor.B} rg`);
    ctx.Commands.push(`${fmt(vb.X)} ${fmt(vb.Y)} ${fmt(vb.Width)} ${fmt(vb.Height)} re f`);

    if (scene.ClipToPage) {
        const cr = scene.ClipRect;
        ctx.Commands.push(`${fmt(cr.X)} ${fmt(cr.Y)} ${fmt(cr.Width)} ${fmt(cr.Height)} re W n`);
    }

    for (const item of scene.PaintOrder) {
        if (item.Kind === 'group') {
            const g = scene.Groups[item.Index];
            if (g) renderPdfGroup(ctx, g);
        } else if (item.Kind === 'edge') {
            const e = scene.Edges[item.Index];
            if (e) renderPdfEdge(ctx, e);
        } else if (item.Kind === 'node') {
            const n = scene.Nodes[item.Index];
            if (n) renderPdfNode(ctx, n);
        } else if (item.Kind === 'annotation') {
            const a = scene.Annotations[item.Index];
            if (a) renderPdfAnnotation(ctx, a);
        }
    }

    ctx.Commands.push('Q');
    for (const sub of ctx.Substitutions) {
        if (!substitutions.has(sub)) {
            substitutions.add(sub);
            warnings.push({ Code: 'FONT_SUBSTITUTION', PageID: scene.PageID, Message: sub });
        }
    }
    return {
        WidthPt: widthPt,
        HeightPt: heightPt,
        Stream: ctx.Commands.join('\n'),
        AlphaStates: ctx.AlphaStates,
    };
}

function assemblePdfBytes(pages: readonly BuiltPdfPage[], title: string): Uint8Array {
    // Object ID allocation:
    // 1: Catalog, 2: Pages, 3..8: Standard Type1 Fonts, 9..: Page + Content (+ optional ExtGState) objects.
    const objects: string[] = [];
    const addObject = (body: string): number => {
        objects.push(body);
        return objects.length;
    };

    const catalogId = addObject(''); // placeholder 1
    const pagesId = addObject(''); // placeholder 2

    const fontObjIds = new Map<string, number>();
    for (const font of STANDARD_PDF_FONTS) {
        const id = addObject(`<< /Type /Font /Subtype /Type1 /BaseFont /${font.BaseFont} /Encoding /WinAnsiEncoding >>`);
        fontObjIds.set(font.Key, id);
    }
    const fontResources = STANDARD_PDF_FONTS.map((f) => `/${f.Key} ${fontObjIds.get(f.Key)} 0 R`).join(' ');

    const pageObjIds: number[] = [];
    for (const page of pages) {
        const streamBytes = encodeAsciiBytes(page.Stream);
        const contentId = addObject(`<< /Length ${streamBytes.length} >>\nstream\n${page.Stream}\nendstream`);

        let extGStateEntry = '';
        if (page.AlphaStates.size > 0) {
            const gsPairs: string[] = [];
            for (const [sig, gsKey] of page.AlphaStates.entries()) {
                const [fa, sa] = sig.split('|') as [string, string];
                const gsId = addObject(`<< /Type /ExtGState /ca ${fa} /CA ${sa} >>`);
                gsPairs.push(`/${gsKey} ${gsId} 0 R`);
            }
            extGStateEntry = ` /ExtGState << ${gsPairs.join(' ')} >>`;
        }

        const pageId = addObject(
            `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${fmt(page.WidthPt)} ${fmt(page.HeightPt)}] ` +
                `/Resources << /Font << ${fontResources} >>${extGStateEntry} >> /Contents ${contentId} 0 R >>`,
        );
        pageObjIds.push(pageId);
    }

    const safeTitle = encodeTitleAsciiFallback(title);
    const infoId = addObject(`<< /Title ${safeTitle} /Producer (MemberJunction Diagram Core) >>`);
    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`;

    const chunks: Uint8Array[] = [PDF_BINARY_HEADER];
    let byteOffset = PDF_BINARY_HEADER.length;
    const offsets: number[] = [0]; // Object 0 free entry

    for (let i = 0; i < objects.length; i++) {
        offsets.push(byteOffset);
        const objBytes = encodeAsciiBytes(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
        chunks.push(objBytes);
        byteOffset += objBytes.length;
    }

    const xrefOffset = byteOffset;
    const xrefLines: string[] = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
    for (let i = 1; i <= objects.length; i++) {
        xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    xrefLines.push(
        `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\n`,
        `startxref\n${xrefOffset}\n%%EOF\n`,
    );
    chunks.push(encodeAsciiBytes(xrefLines.join('')));

    const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
    const merged = new Uint8Array(totalLen);
    let cursor = 0;
    for (const chunk of chunks) {
        merged.set(chunk, cursor);
        cursor += chunk.length;
    }
    return merged;
}

function encodeTitleAsciiFallback(title: string): string {
    const normalized = title.normalize('NFC');
    const out: string[] = ['('];
    for (const ch of normalized) {
        const cp = ch.codePointAt(0)!;
        const byte = mapCodePointToWinAnsi(cp);
        if (byte === undefined) continue;
        if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out.push('\\', String.fromCharCode(byte));
        else if (byte >= WINANSI_ASCII_MIN && byte <= WINANSI_ASCII_MAX) out.push(String.fromCharCode(byte));
        else out.push(`\\${byte.toString(8).padStart(3, '0')}`);
    }
    out.push(')');
    return out.join('');
}

/**
 * Inspects one or more `DiagramScene`s before PDF export to report font substitutions
 * and detect unsupported WinAnsi glyphs without generating output bytes.
 */
export function PreflightDiagramPdfExport(scenes: readonly DiagramScene[]): DiagramPdfPreflightResult {
    if (scenes.length === 0) throw new Error('At least one diagram scene is required for PDF export');
    const substitutions = new Set<string>();
    const warnings: DiagramPdfWarning[] = [];
    try {
        for (const scene of scenes) {
            buildPdfPage(scene, substitutions, warnings);
        }
        return {
            Supported: true,
            FontSubstitutions: [...substitutions],
            Warnings: warnings,
        };
    } catch (err) {
        if (err instanceof DiagramPdfUnsupportedGlyphError) {
            return {
                Supported: false,
                FontSubstitutions: [...substitutions],
                Warnings: warnings,
                UnsupportedGlyphError: err,
            };
        }
        throw err;
    }
}

/**
 * Serializes one or more immutable `DiagramScene`s into a deterministic, multi-page
 * vector PDF 1.4 `Uint8Array`.
 */
export function ExportDiagramScenesToPdf(
    scenes: readonly DiagramScene[],
    options?: DiagramPdfExportOptions,
): DiagramPdfExportResult {
    if (scenes.length === 0) throw new Error('At least one diagram scene is required for PDF export');
    const substitutions = new Set<string>();
    const warnings: DiagramPdfWarning[] = [];
    const builtPages = scenes.map((scene) => buildPdfPage(scene, substitutions, warnings));
    const title = options?.Title ?? scenes[0]!.Title;
    const bytes = assemblePdfBytes(builtPages, title);
    return {
        Bytes: bytes,
        PageCount: builtPages.length,
        PageSizesPt: builtPages.map((p) => ({ Width: p.WidthPt, Height: p.HeightPt })),
        FontSubstitutions: [...substitutions],
        Warnings: warnings,
    };
}

/**
 * Resolves the diagram theme, builds scenes for the requested pages (or all pages
 * in document order), and returns a deterministic multi-page vector PDF.
 */
export function ExportDiagramToPdf(
    doc: DiagramDocument,
    options?: DiagramDocumentPdfExportOptions,
): DiagramPdfExportResult {
    const normalized = NormalizeDiagramDocument(doc, { wire: true, maxTokens: options?.MaxTokens });
    const theme = options?.Theme ?? ResolveDiagramExportTheme({
        ThemeBinding: normalized.Theme,
        ...options?.ThemeOptions,
    });
    const pages = normalized.Pages!;
    const selectedPages = options?.PageIDs
        ? options.PageIDs.map((pid) => {
              const found = pages.find((p) => DiagramIdsEqual(p.ID, pid));
              if (!found) throw new Error(`Unknown diagram page "${pid}"`);
              return found;
          })
        : pages;
    if (selectedPages.length === 0) throw new Error('Diagram has no pages to export');
    const scenes = selectedPages.map((page) => BuildDiagramScene(normalized, page, theme, options));
    return ExportDiagramScenesToPdf(scenes, { Title: options?.Title ?? normalized.Title ?? 'Diagram' });
}
