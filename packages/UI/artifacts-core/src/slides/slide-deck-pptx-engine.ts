import { HasSlidePngSignature, ReadSlideRaster } from './slide-raster.js';
import { NormalizeUuid } from '../common/uuid.js';
import { SlideIdentityErrors } from './slide-json-input.js';
import {
    PptxPageIdentities, ReadPptxMetadata, type CustomPptxMeta, type CustomPptxMetaSlide, type CustomPptxRegion
} from './slide-pptx-metadata.js';
import { PlanSlideTextFit, SlideBodyFontSize } from './slide-text-fit.js';
import { EstimateSlideTableRowHeight, ExpandSlidesForOverflowSafeOutput } from './slide-overflow.js';
import { HasSlideChartConfiguration, ExtractSlideChartDataFromSnapshot, type ExtractedBlockChartData } from './slide-chart-model.js';
import { ParseColorRgb } from '../brand/brand-kit-theme.js';
import { NormalizeSlideRegionVisual, NormalizeSlideVisual, VerifyAndProjectFrozenBlockForExport } from './slide-deck-engine.js';
import {
    ComputeSlideGeometry,
    ComputeImageFrames,
    ResolveSlideAxisLabels,
    ComputeMetricFrames,
    EMU_PER_LOGICAL_PIXEL,
    LogicalPxToEmu,
    LogicalPxToHundredthsPt,
    SLIDE_LOGICAL_HEIGHT,
    SLIDE_LOGICAL_WIDTH_16_9,
    SLIDE_LOGICAL_WIDTH_4_3,
    SlideRegionHeadingType,
    type SlideGeometry,
    type SlideRect,
    type SlideRegionPlacement
} from './slide-geometry.js';
import { ResolveSlideTokens, type ResolvedSlideTokens } from './slide-visual-tokens.js';
import { GroupPptxRegionContent, PptxProseParagraphs, PptxProseShapeName } from './slide-pptx-content.js';
import { ExtractSlideMarkdownParagraphsForPptx, SerializeSlideMarkdownRun, type SlideMarkdownNode, type SlideMarkdownParagraph, type SlideMarkdownRun } from './slide-markdown.js';
import {
    DocumentBlockColumnLabel,
    ResolveDocumentBlockTitle,
    type DocumentBlockSpec
} from '../docs/document-blocks.js';
import {
    BuildSafeZipArchive,
    EscapeMarkdownTableCell,
    ReadOfficeXmlAttr,
    ExtractSafeZipArchive,
    type OfficeZipLimits
} from '../office/office-zip-util.js';
import type {
    FrozenBlockExportVerificationOptions,
    SlideMasterSpec,
    SlideDeckSpec,
    SlideDeckThemeSpec,
    SlideRegionSpec,
    SlideSpec
} from './slide-deck-engine.js';

/**
 * Options controlling headless `.pptx` export from {@link SlideDeckEngine.ExportDeckToPptxBytes}.
 */
export interface SlideDeckPptxExportOptions extends FrozenBlockExportVerificationOptions {
    /** When `true`, slides with `Hidden: true` are exported with `<p:sld show="0">`; defaults to `false` (excluded). */
    IncludeHiddenSlides?: boolean;
    /** Metadata order and native presentation positions, used only to patch an unchanged set of pages. */
    PatchPageOrder?: readonly { SlideID: string; Position: number }[];
    /** Function validating image/logo URLs; injected from `SlideDeckEngine.SanitizeImageUrl`. */
    SanitizeImageUrl?: (raw: string | undefined | null) => string | undefined;
}

interface PptxRelEntry {
    Id: string;
    Type: string;
    Target: string;
    External?: boolean;
}

const SLIDE_W_16_9 = LogicalPxToEmu(SLIDE_LOGICAL_WIDTH_16_9);
const SLIDE_W_4_3 = LogicalPxToEmu(SLIDE_LOGICAL_WIDTH_4_3);
const SLIDE_H_STD = LogicalPxToEmu(SLIDE_LOGICAL_HEIGHT);

const REL_TYPE_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const REL_TYPE_SLIDE_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout';
const REL_TYPE_SLIDE_MASTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster';
const REL_TYPE_NOTES_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide';
const REL_TYPE_NOTES_MASTER = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster';
const REL_TYPE_THEME = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme';
const REL_TYPE_CHART = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
const REL_TYPE_HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
const REL_TYPE_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const REL_TYPE_OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const REL_TYPE_CORE_PROPS = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const REL_TYPE_EXT_PROPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties';
const REL_TYPE_CUSTOM_PROPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties';

/**
 * Strips illegal XML 1.0 control characters (`U+0000`–`U+0008`, `U+000B`, `U+000C`,
 * `U+000E`–`U+001F`, `U+FFFE`, `U+FFFF`) and escapes XML predefined entities.
 */
function escapePptxXml(raw: string): string {
    const cleaned = String(raw ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
    return cleaned
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * Unescapes XML predefined entities, numeric entities (`&#10;`, `&#xA;`, etc.), and OOXML `_xHHHH_` escapes.
 */
function unescapePptxXml(raw: string): string {
    const withOoxml = String(raw ?? '').replace(/_x([0-9A-Fa-f]{4})_/g, (_m, hex: string) => {
        const code = parseInt(hex, 16);
        if (code === 0x005f) return '_';
        if (code === 0x0009 || code === 0x000a || code === 0x000d) {
            return String.fromCharCode(code);
        }
        return code >= 0x20 ? String.fromCharCode(code) : '';
    });
    const withNumeric = withOoxml
        .replace(/&#x([0-9A-Fa-f]+);/gi, (_m, hex: string) => {
            const cp = parseInt(hex, 16);
            if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
            if ((cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || cp === 0xfffe || cp === 0xffff) {
                return '';
            }
            return String.fromCodePoint(cp);
        })
        .replace(/&#(\d+);/g, (_m, dec: string) => {
            const cp = parseInt(dec, 10);
            if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
            if ((cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || cp === 0xfffe || cp === 0xffff) {
                return '';
            }
            return String.fromCodePoint(cp);
        });
    return withNumeric
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&gt;/g, '>')
        .replace(/&lt;/g, '<')
        .replace(/&amp;/g, '&');
}

function toDrawingHexColor(cssColor: string | undefined, fallbackHex: string): string {
    const trimmed = String(cssColor ?? '').trim();
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(trimmed);
    if (!m) return fallbackHex;
    const raw = m[1].toUpperCase();
    if (raw.length === 3) {
        return `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
    }
    return raw;
}

function hex(css: string): string {
    const rgb = ParseColorRgb(css);
    return rgb ? [rgb.R, rgb.G, rgb.B].map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase() : '000000';
}

interface DecodedPngMedia {
    Bytes: Uint8Array;
    Aspect: number;
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
    try {
        if (typeof globalThis.atob === 'function') {
            const binary = globalThis.atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return bytes;
        }
        if (typeof Buffer !== 'undefined') {
            return new Uint8Array(Buffer.from(base64, 'base64'));
        }
        return null;
    } catch {
        return null;
    }
}

function encodeBytesToBase64(bytes: Uint8Array): string | undefined {
    try {
        if (typeof globalThis.btoa === 'function') {
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
                binary += String.fromCharCode(bytes[i]);
            }
            return globalThis.btoa(binary);
        }
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(bytes).toString('base64');
        }
        return undefined;
    } catch {
        return undefined;
    }
}

/**
 * Checks whether `raw` is a syntactically valid `data:image/png;base64,...` URI whose decoded
 * bytes begin with the PNG magic signature.
 */
export function HasValidPngDataUriInternal(raw: string | undefined | null): boolean {
    return tryDecodePngDataUri(raw) !== null;
}

function tryDecodePngDataUri(raw: string | undefined | null): DecodedPngMedia | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    const prefix = 'data:image/png;base64,';
    if (!trimmed.toLowerCase().startsWith(prefix)) {
        return null;
    }
    const payload = trimmed.slice(prefix.length);
    if (!payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
        return null;
    }
    const bytes = decodeBase64ToBytes(payload);
    const media = bytes && ReadSlideRaster(bytes);
    return bytes && media?.Format === 'png' ? { Bytes: bytes, Aspect: media.Aspect } : null;
}

function containRect(bounds: SlideRect, aspect: number): SlideRect {
    const width = Math.min(bounds.Width, bounds.Height * aspect);
    const height = width / aspect;
    return {
        X: bounds.X,
        Y: bounds.Y + (bounds.Height - height) / 2,
        Width: width, Height: height
    };
}

// Keep the shape at the exact scene rectangle. Crop the source, or inset the picture fill, never stretch pixels.
function pictureFitXml(bounds: SlideRect, aspect: number, cover: boolean, focal?: { X: number; Y: number }): string {
    const target = bounds.Width / bounds.Height;
    const x = Math.round(Math.max(0, 1 - (cover ? target / aspect : aspect / target)) * 100000);
    const y = Math.round(Math.max(0, 1 - (cover ? aspect / target : target / aspect)) * 100000);
    const left = Math.round(x * (focal?.X ?? 0.5));
    const top = Math.round(y * (focal?.Y ?? 0.5));
    const offsets = `l="${left}" r="${x - left}" t="${top}" b="${y - top}"`;
    return cover ? `<a:srcRect ${offsets}/><a:stretch><a:fillRect/></a:stretch>`
        : `<a:stretch><a:fillRect ${offsets}/></a:stretch>`;
}

function buildPictureShapeXml(params: {
    fitXml: string;
    shapeId: number;
    name: string;
    relId: string;
    x: number;
    y: number;
    cx: number;
    cy: number;
}): string {
    return [
        '<p:pic>',
        '<p:nvPicPr>',
        `<p:cNvPr id="${params.shapeId}" name="${escapePptxXml(params.name)}"/>`,
        '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>',
        '<p:nvPr/>',
        '</p:nvPicPr>',
        '<p:blipFill>',
        `<a:blip r:embed="${escapePptxXml(params.relId)}"/>`,
        params.fitXml,
        '</p:blipFill>',
        '<p:spPr>',
        `<a:xfrm><a:off x="${Math.round(params.x)}" y="${Math.round(params.y)}"/><a:ext cx="${Math.round(params.cx)}" cy="${Math.round(params.cy)}"/></a:xfrm>`,
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
        '</p:spPr>',
        '</p:pic>'
    ].join('');
}

function buildAccentBarShapeXml(params: {
    shapeId: number;
    name: string;
    x: number;
    y: number;
    cx: number;
    cy: number;
    fillHex: string;
    alpha?: number;
    rounded?: boolean;
}): string {
    const alpha = params.alpha ? `<a:alpha val="${params.alpha}"/>` : '';
    return [
        '<p:sp>',
        '<p:nvSpPr>',
        `<p:cNvPr id="${params.shapeId}" name="${escapePptxXml(params.name)}"/>`,
        '<p:cNvSpPr/>',
        '<p:nvPr/>',
        '</p:nvSpPr>',
        '<p:spPr>',
        `<a:xfrm><a:off x="${Math.round(params.x)}" y="${Math.round(params.y)}"/><a:ext cx="${Math.round(params.cx)}" cy="${Math.round(params.cy)}"/></a:xfrm>`,
        `<a:prstGeom prst="${params.rounded ? 'roundRect' : 'rect'}"><a:avLst/></a:prstGeom>`,
        `<a:solidFill><a:srgbClr val="${params.fillHex}">${alpha}</a:srgbClr></a:solidFill>`,
        '<a:ln><a:noFill/></a:ln>',
        '</p:spPr>',
        '</p:sp>'
    ].join('');
}

function primaryFontName(fontStack: string | undefined, fallback: string): string {
    const first = String(fontStack ?? '')
        .split(',')[0]
        ?.trim()
        .replace(/^['"]|['"]$/g, '');
    return first && /^[A-Za-z0-9\s._-]+$/.test(first) ? first : fallback;
}

function normalizePptxRelTarget(baseDir: string, target: string): string | null {
    const cleaned = String(target ?? '').replace(/\\/g, '/').trim();
    if (!cleaned || /^https?:\/\//i.test(cleaned) || cleaned.startsWith('//')) {
        return null;
    }
    const rawSegments = cleaned.startsWith('/')
        ? cleaned.slice(1).split('/')
        : [...(baseDir ? baseDir.split('/').filter(Boolean) : []), ...cleaned.split('/')];
    const resolved: string[] = [];
    for (const seg of rawSegments) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (resolved.length === 0) {
                return null;
            }
            resolved.pop();
        } else {
            resolved.push(seg);
        }
    }
    return resolved.join('/');
}

function parseRelsXml(xml: string): PptxRelEntry[] {
    const rels: PptxRelEntry[] = [];
    const relRe = /<Relationship\b([^>]*?)\/?>(?:<\/Relationship>)?/gi;
    let m: RegExpExecArray | null;
    while ((m = relRe.exec(xml)) !== null) {
        const attrs = m[1];
        const id = /\bId="([^"]*)"/i.exec(attrs)?.[1] ?? '';
        const type = /\bType="([^"]*)"/i.exec(attrs)?.[1] ?? '';
        const target = /\bTarget="([^"]*)"/i.exec(attrs)?.[1] ?? '';
        if (id && target) {
            rels.push({
                Id: unescapePptxXml(id),
                Type: unescapePptxXml(type),
                Target: unescapePptxXml(target),
                External: /\bTargetMode="External"/i.test(attrs)
            });
        }
    }
    return rels;
}

function safeHyperlink(raw: string): boolean {
    if (!/^(https?:\/\/|mailto:)/i.test(raw) || /[\s\u0000-\u001f\u007f\\]/u.test(raw)) return false;
    try {
        const url = new URL(raw);
        return url.protocol === 'mailto:' ? !!url.pathname : !!url.hostname;
    } catch {
        return false;
    }
}

interface ParagraphOptions {
    fontSizeHundredthsPt: number;
    bold?: boolean;
    italic?: boolean;
    colorHex: string;
    fontFace: string;
    align?: 'l' | 'ctr' | 'r';
    markdown?: boolean;
    paragraphs?: SlideMarkdownParagraph[];
    registerLink?: (href: string) => string;
}

function buildRunXml(run: SlideMarkdownRun, options: ParagraphOptions): string {
    const bold = options.bold || run.Bold ? ' b="1"' : '';
    const italic = options.italic || run.Italic ? ' i="1"' : '';
    const strike = run.Strike ? ' strike="sngStrike"' : '';
    const id = run.Href && safeHyperlink(run.Href) ? options.registerLink?.(run.Href) : undefined;
    const click = id ? `<a:hlinkClick r:id="${id}"/>` : '';
    const face = run.Code ? 'Consolas' : options.fontFace;
    return '<a:r>' +
        `<a:rPr lang="en-US" sz="${options.fontSizeHundredthsPt}"${bold}${italic}${strike} dirty="0">` +
        `<a:solidFill><a:srgbClr val="${options.colorHex}"/></a:solidFill>` +
        `<a:latin typeface="${escapePptxXml(face)}"/>${click}</a:rPr>` +
        `<a:t>${escapePptxXml(run.Text)}</a:t></a:r>`;
}

// All Markdown heading levels share one DrawingML style.
const headingSize = LogicalPxToHundredthsPt(SlideRegionHeadingType.Size);
const headingSpacing = LogicalPxToHundredthsPt(SlideRegionHeadingType.MarginBottom);

function buildParagraphXml(paragraph: SlideMarkdownParagraph, options: ParagraphOptions): string {
    // DrawingML supports nine paragraph levels and a numbered-list start value from 1 to 32767.
    const level = Math.min(8, paragraph.Level);
    const indent = paragraph.Bullet ? ` marL="${LogicalPxToEmu(28 * (level + 1))}" indent="-${LogicalPxToEmu(24)}"` : '';
    const bullet = paragraph.Bullet === 'ordered'
        ? `<a:buAutoNum type="arabicPeriod" startAt="${Math.max(1, Math.min(32767, paragraph.Ordinal ?? 1))}"/>`
        : paragraph.Bullet ? '<a:buChar char="•"/>' : '<a:buNone/>';
    const style = {
        ...options,
        fontSizeHundredthsPt: paragraph.Attribution ? LogicalPxToHundredthsPt(19) :
            paragraph.Heading ? headingSize : options.fontSizeHundredthsPt,
        bold: options.bold || !!paragraph.Heading || paragraph.Header, italic: options.italic || paragraph.Quote
    };
    // Mixed prose and tables retain row boundaries even when they cannot occupy a separate frame.
    const spacing = paragraph.Heading ? `<a:spcAft><a:spcPts val="${headingSpacing}"/></a:spcAft>` : '';
    const runs = paragraph.TableRow ? [{ Text: paragraph.TableRow.join('    ') }] : paragraph.Runs;
    return `<a:p><a:pPr lvl="${level}" algn="${options.align ?? 'l'}"${indent}>${spacing}${bullet}</a:pPr>` +
        runs.map(run => buildRunXml(run, style)).join('') +
        `<a:endParaRPr lang="en-US" sz="${style.fontSizeHundredthsPt}"/></a:p>`;
}

function buildTextParagraphsXml(text: string, options: ParagraphOptions): string {
    if (options.paragraphs) return options.paragraphs.map(p => buildParagraphXml(p, options)).join('') || '<a:p/>';
    const paragraphs: SlideMarkdownParagraph[] = options.markdown
        ? ExtractSlideMarkdownParagraphsForPptx(text)
        : text.split(/\r?\n/).map(line => ({ Level: 0, Runs: [{ Text: line }] }));
    return paragraphs.map(paragraph => buildParagraphXml(paragraph, options)).join('') || '<a:p/>';
}

interface EmuRect {
    x: number;
    y: number;
    cx: number;
    cy: number;
}

function emuBounds(rect: SlideRect): EmuRect {
    return {
        x: LogicalPxToEmu(rect.X), y: LogicalPxToEmu(rect.Y),
        cx: LogicalPxToEmu(rect.Width), cy: LogicalPxToEmu(rect.Height)
    };
}

interface TextShapeOptions extends EmuRect {
    shapeId: number;
    name: string;
    text: string;
    fontSizePx: number;
    bold?: boolean;
    italic?: boolean;
    colorHex: string;
    fontFace: string;
    fillHex?: string;
    placeholderType?: 'title' | 'subTitle' | 'body';
    align?: 'l' | 'ctr' | 'r';
    markdown?: boolean;
    paragraphs?: SlideMarkdownParagraph[];
    registerLink?: (href: string) => string;
    geometry?: 'ellipse' | 'roundRect';
    vertical?: boolean;
}

function buildTextShapeXml(params: TextShapeOptions): string {
    const phXml = params.placeholderType ? `<p:nvPr><p:ph type="${params.placeholderType}"/></p:nvPr>` : '<p:nvPr/>';
    const fill = params.fillHex
        ? `<a:solidFill><a:srgbClr val="${params.fillHex}"/></a:solidFill>`
        : '<a:noFill/>';
    const direction = params.vertical ? ' vert="vert270"' : '';
    const body = buildTextParagraphsXml(params.text, {
        ...params, fontSizeHundredthsPt: LogicalPxToHundredthsPt(params.fontSizePx)
    });
    return [
        '<p:sp><p:nvSpPr>',
        `<p:cNvPr id="${params.shapeId}" name="${escapePptxXml(params.name)}"/>`,
        '<p:cNvSpPr/>', phXml, '</p:nvSpPr><p:spPr>',
        `<a:xfrm><a:off x="${params.x}" y="${params.y}"/><a:ext cx="${params.cx}" cy="${params.cy}"/></a:xfrm>`,
        `<a:prstGeom prst="${params.geometry ?? 'rect'}"><a:avLst/></a:prstGeom>`,
        fill, '<a:ln><a:noFill/></a:ln></p:spPr><p:txBody>',
        `<a:bodyPr wrap="square"${direction} anchor="${params.geometry || params.vertical ? 'ctr' : 't'}" lIns="0" tIns="0" rIns="0" bIns="0"><a:normAutofit/></a:bodyPr>`,
        '<a:lstStyle/>', body, '</p:txBody></p:sp>'
    ].join('');
}

interface TableOptions extends EmuRect {
    shapeId: number;
    name: string;
    headers: string[];
    rows: string[][];
    runs?: SlideMarkdownRun[][][];
    registerLink: (href: string) => string;
    tokens: ResolvedSlideTokens;
    fontFace: string;
}

function tableCellXml(params: TableOptions, text: string, row: number, col: number, cellWidth: number, rowHeight: number): string {
    const tokens = params.tokens;
    const background = row === 0 ? tokens.Primary : row % 2 ? tokens.Background : tokens.Surface;
    const ink = row === 0 ? tokens.OnPrimary : row % 2 ? tokens.OnBackground : tokens.OnSurface;
    // Disable Office shrink-to-fit so the 10pt floor holds on open.
    const px = Math.min(row ? 16 : 17, 0.68 * rowHeight, cellWidth / (Math.max(1, Array.from(text).length) * 0.65));
    const runs = params.runs?.[row]?.[col];
    const paragraph = buildTextParagraphsXml(text, {
        registerLink: params.registerLink,
        paragraphs: runs ? [{ Level: 0, Runs: runs }] : undefined,
        fontSizeHundredthsPt: Math.max(1000, LogicalPxToHundredthsPt(px)),
        bold: row === 0 || /^(sub)?total\b/i.test(params.rows[row - 1]?.[0] ?? ''),
        colorHex: hex(ink), fontFace: params.fontFace,
        align: /^[\s(+$£€¥−-]*\d/.test(text) ? 'r' : 'l'
    });
    return '<a:tc>' +
        `<a:txBody><a:bodyPr wrap="square"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraph}</a:txBody>` +
        `<a:tcPr marL="${LogicalPxToEmu(5)}" marR="${LogicalPxToEmu(5)}" marT="${LogicalPxToEmu(3)}" marB="${LogicalPxToEmu(3)}" anchor="ctr"><a:solidFill><a:srgbClr val="${hex(background)}"/></a:solidFill></a:tcPr>` +
        '</a:tc>';
}

function buildTableGraphicFrameXml(params: TableOptions): string {
    const colCount = Math.max(1, params.headers.length);
    const colWidth = Math.floor(params.cx / colCount);
    const gridColsXml = Array.from({ length: colCount }, (_, col) =>
        `<a:gridCol w="${colWidth + (col === 0 ? params.cx % colCount : 0)}"/>`
    ).join('');
    const allRows = [params.headers, ...params.rows];
    const rowHeights = allRows.map(row => EstimateSlideTableRowHeight(row, params.cx / EMU_PER_LOGICAL_PIXEL));
    const total = rowHeights.reduce((sum, height) => sum + height, 0);
    let offset = 0, progress = 0;
    const rowsXml = allRows.map((row, rowIndex) => {
        // Round cumulative EMU offsets to avoid one rounding error per row.
        progress += rowHeights[rowIndex];
        const end = Math.round(progress * params.cy / total);
        const height = end - offset;
        offset = end;
        const cells = Array.from({ length: colCount }, (_, col) =>
            tableCellXml(params, row[col] ?? '', rowIndex, col, colWidth / EMU_PER_LOGICAL_PIXEL, height / EMU_PER_LOGICAL_PIXEL)
        );
        return `<a:tr h="${height}">${cells.join('')}</a:tr>`;
    }).join('');

    return [
        '<p:graphicFrame>',
        '<p:nvGraphicFramePr>',
        `<p:cNvPr id="${params.shapeId}" name="${escapePptxXml(params.name)}"/>`,
        '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>',
        '<p:nvPr/>',
        '</p:nvGraphicFramePr>',
        `<p:xfrm><a:off x="${Math.round(params.x)}" y="${Math.round(params.y)}"/><a:ext cx="${Math.round(params.cx)}" cy="${Math.round(params.cy)}"/></p:xfrm>`,
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">',
        `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridColsXml}</a:tblGrid>${rowsXml}</a:tbl>`,
        '</a:graphicData></a:graphic>',
        '</p:graphicFrame>'
    ].join('');
}

function buildDrawingMlChartXml(chart: ExtractedBlockChartData, paletteHex: string[]): string {
    const chartTag =
        chart.ChartType === 'line'
            ? 'lineChart'
            : chart.ChartType === 'pie'
              ? 'pieChart'
              : chart.ChartType === 'area'
                ? 'areaChart'
                : 'barChart';

    const catPts = chart.Categories.map(
        (cat, idx) => `<c:pt idx="${idx}"><c:v>${escapePptxXml(cat)}</c:v></c:pt>`
    ).join('');
    const catCount = chart.Categories.length;

    const seriesXml = chart.Series.map((ser, sIdx) => {
        const colorHex = paletteHex[sIdx % paletteHex.length];
        const seriesFill = `<a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill>`;
        const slices = chartTag === 'pieChart' ? ser.Values.map((value, i) => value == null ? '' :
            `<c:dPt><c:idx val="${i}"/><c:spPr><a:solidFill><a:srgbClr val="${paletteHex[i % paletteHex.length]}"/></a:solidFill></c:spPr></c:dPt>`).join('') : '';
        const valPts = ser.Values.map((v, idx) => v === null ? '' : `<c:pt idx="${idx}"><c:v>${v}</c:v></c:pt>`).join('');
        return [
            '<c:ser>',
            `<c:idx val="${sIdx}"/>`,
            `<c:order val="${sIdx}"/>`,
            `<c:tx><c:v>${escapePptxXml(ser.Name)}</c:v></c:tx>`,
            `<c:spPr>${chartTag === 'lineChart' ? '<a:ln>' + seriesFill + '</a:ln>' : seriesFill}</c:spPr>`,
            slices,
            `<c:cat><c:strLit><c:ptCount val="${catCount}"/>${catPts}</c:strLit></c:cat>`,
            `<c:val><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${ser.Values.length}"/>${valPts}</c:numLit></c:val>`,
            '</c:ser>'
        ].join('');
    }).join('');

    const barExtra = chartTag === 'barChart' ? '<c:barDir val="col"/><c:grouping val="clustered"/>' : '';
    const lineAreaExtra = chartTag === 'lineChart' || chartTag === 'areaChart' ? '<c:grouping val="standard"/>' : '';
    const axesDecl =
        chartTag === 'pieChart'
            ? ''
            : '<c:axId val="1001"/><c:axId val="1002"/>';
    const axesXml =
        chartTag === 'pieChart'
            ? ''
            : '<c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="1002"/></c:catAx>' +
              '<c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="1001"/></c:valAx>';

    return [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
        '<c:lang val="en-US"/>',
        '<c:chart>',
        `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapePptxXml(chart.Title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`,
        '<c:plotArea>',
        '<c:layout/>',
        `<c:${chartTag}>${barExtra}${lineAreaExtra}${seriesXml}${axesDecl}</c:${chartTag}>`,
        axesXml,
        '</c:plotArea>',
        '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>',
        '<c:dispBlanksAs val="gap"/></c:chart>',
        '</c:chartSpace>'
    ].join('');
}

function buildChartGraphicFrameXml(params: {
    shapeId: number;
    name: string;
    relId: string;
    x: number;
    y: number;
    cx: number;
    cy: number;
}): string {
    return [
        '<p:graphicFrame>',
        '<p:nvGraphicFramePr>',
        `<p:cNvPr id="${params.shapeId}" name="${escapePptxXml(params.name)}"/>`,
        '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>',
        '<p:nvPr/>',
        '</p:nvGraphicFramePr>',
        `<p:xfrm><a:off x="${Math.round(params.x)}" y="${Math.round(params.y)}"/><a:ext cx="${Math.round(params.cx)}" cy="${Math.round(params.cy)}"/></p:xfrm>`,
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">',
        `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${escapePptxXml(params.relId)}"/>`,
        '</a:graphicData></a:graphic>',
        '</p:graphicFrame>'
    ].join('');
}

function buildTheme1Xml(theme: SlideDeckThemeSpec, palette: readonly string[]): string {
    const primary = toDrawingHexColor(theme.PrimaryColor, '4F46E5');
    const accent = toDrawingHexColor(theme.AccentColor, '0EA5E9');
    const bg = toDrawingHexColor(theme.BackgroundColor, 'FFFFFF');
    const surface = toDrawingHexColor(theme.SurfaceColor, 'F8FAFC');
    const text = toDrawingHexColor(theme.TextColor, '0F172A');
    const muted = toDrawingHexColor(theme.MutedTextColor, '475569');
    const headingFont = primaryFontName(theme.HeadingFont, 'Calibri');
    const bodyFont = primaryFontName(theme.BodyFont, 'Calibri');

    return [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${escapePptxXml(theme.Name || 'MJTheme')}">`,
        '<a:themeElements>',
        `<a:clrScheme name="${escapePptxXml(theme.ThemeID || 'MJColors')}">`,
        `<a:dk1><a:srgbClr val="${text}"/></a:dk1>`,
        `<a:lt1><a:srgbClr val="${bg}"/></a:lt1>`,
        `<a:dk2><a:srgbClr val="${muted}"/></a:dk2>`,
        `<a:lt2><a:srgbClr val="${surface}"/></a:lt2>`,
        `<a:accent1><a:srgbClr val="${primary}"/></a:accent1>`,
        `<a:accent2><a:srgbClr val="${accent}"/></a:accent2>`,
        ...palette.slice(2).map((color, index) =>
            `<a:accent${index + 3}><a:srgbClr val="${hex(color)}"/></a:accent${index + 3}>`
        ),
        `<a:hlink><a:srgbClr val="${accent}"/></a:hlink>`,
        `<a:folHlink><a:srgbClr val="${primary}"/></a:folHlink>`,
        '</a:clrScheme>',
        '<a:fontScheme name="MJFonts">',
        `<a:majorFont><a:latin typeface="${escapePptxXml(headingFont)}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>`,
        `<a:minorFont><a:latin typeface="${escapePptxXml(bodyFont)}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>`,
        '</a:fontScheme>',
        // ECMA-376 requires exactly 3 items in each fmtScheme list (fill, ln, effect, bgFill)
        '<a:fmtScheme name="MJFormat">',
        '<a:fillStyleLst>',
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
        '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>',
        '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="80000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="30000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>',
        '</a:fillStyleLst>',
        '<a:lnStyleLst>',
        '<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>',
        '<a:ln w="25400" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>',
        '<a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>',
        '</a:lnStyleLst>',
        '<a:effectStyleLst>',
        '<a:effectStyle><a:effectLst/></a:effectStyle>',
        '<a:effectStyle><a:effectLst/></a:effectStyle>',
        '<a:effectStyle><a:effectLst/></a:effectStyle>',
        '</a:effectStyleLst>',
        '<a:bgFillStyleLst>',
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',
        '<a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill>',
        '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="40000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="60000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>',
        '</a:bgFillStyleLst>',
        '</a:fmtScheme>',
        '</a:themeElements>',
        '</a:theme>'
    ].join('');
}

interface MediaPart {
    Path: string;
    Aspect: number;
}

interface PackageWriter {
    Media: (src: string | undefined, logo: boolean) => MediaPart | undefined;
    Chart: (xml: string) => string;
}

interface SlidePosition {
    Index: number;
    Count: number;
    Section: number;
}

/** Each picture has exactly one media owner, even when a logo is used on every slide. */
function mediaWriter(
    entries: Array<{ Name: string; Data: Uint8Array }>,
    options: SlideDeckPptxExportOptions | undefined,
    formats: Set<string>
): PackageWriter['Media'] {
    const cache = new Map<string, MediaPart>();
    let logoCount = 0;
    let imageCount = 0;
    return (src, logo) => {
        if (!src) return undefined;
        const cached = cache.get(src);
        if (cached && (!logo || cached.Path.startsWith('brand-logo'))) return cached;
        const sanitized = options?.SanitizeImageUrl ? options.SanitizeImageUrl(src) : src;
        const media = decodeRaster(sanitized);
        if (!media) return undefined;
        const name = logo ? (logoCount++ ? `brand-logo-${logoCount}` : 'brand-logo') : `image${++imageCount}`;
        const part = { Path: `${name}.${media.Format}`, Aspect: media.Aspect };
        entries.push({ Name: `ppt/media/${part.Path}`, Data: media.Bytes });
        formats.add(media.Format);
        cache.set(src, part);
        return part;
    };
}

export function IsSupportedPptxImageDataUri(raw?: string): boolean {
    return !!decodeRaster(raw);
}

function decodeRaster(src?: string): (DecodedPngMedia & { Format: string }) | undefined {
    const png = tryDecodePngDataUri(src);
    if (png) return { ...png, Format: 'png' };
    const match = /^data:image\/(jpe?g|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(src ?? '');
    if (!match) return undefined;
    const bytes = decodeBase64ToBytes(match[2]);
    const media = bytes && ReadSlideRaster(bytes);
    const format = match[1].toLowerCase() === 'gif' ? 'gif' : 'jpeg';
    return bytes && media?.Format === format ? { ...media, Bytes: bytes } : undefined;
}

type TextStyle = Partial<Pick<TextShapeOptions,
    'vertical' | 'paragraphs' | 'fontFace' | 'bold' | 'italic' | 'colorHex' | 'fillHex' | 'placeholderType' | 'align' | 'markdown' | 'geometry'>>;

/** One shape tree per slide. Only the XML writers receive EMUs, all placement uses logical pixels. */
class PptxSlideCanvas {
    public readonly Relationships: PptxRelEntry[] = [
        { Id: 'rId1', Type: REL_TYPE_SLIDE_LAYOUT, Target: '../slideLayouts/slideLayout1.xml' }
    ];
    public readonly Regions: CustomPptxRegion[];
    private readonly parts: string[] = [];
    private readonly geometry: SlideGeometry;
    private readonly textFit: ReturnType<typeof PlanSlideTextFit>;
    private readonly tokens: ResolvedSlideTokens;
    private readonly bodyFont: string;
    private readonly headingFont: string;
    private nextShapeId = 2;

    public constructor(
        private readonly slide: SlideSpec,
        private readonly deck: SlideDeckSpec,
        private readonly writer: PackageWriter,
        private readonly options?: SlideDeckPptxExportOptions
    ) {
        // Keep only layout metadata here. Viewer data is read back exclusively from emitted Office parts.
        this.Regions = slide.Regions.map(({ RegionID, Kind, Label, ImageAlt, Visual, CalloutTone }) => ({
            RegionID, Kind, Label, ImageAlt, Visual: NormalizeSlideRegionVisual(Visual), CalloutTone, ShapeIds: []
        }));
        this.tokens = ResolveSlideTokens(slide, deck.Theme, deck.Master, { StrictOffline: true });
        this.geometry = ComputeSlideGeometry(slide, deck.AspectRatio, { Motif: this.tokens.Motif });
        this.textFit = PlanSlideTextFit(slide, deck, this.geometry, !!this.tokens.LogoSource);
        this.bodyFont = primaryFontName(this.tokens.BodyFont, 'Calibri');
        this.headingFont = primaryFontName(this.tokens.HeadingFont, 'Calibri');
    }

    public AddRelationship(type: string, target: string): string {
        const id = `rId${this.Relationships.length + 1}`;
        this.Relationships.push({ Id: id, Type: type, Target: target, External: type === REL_TYPE_HYPERLINK });
        return id;
    }

    private mapShapes(index: number, render: () => void): void {
        const first = this.nextShapeId;
        render();
        for (let id = first; id < this.nextShapeId; id++) this.Regions[index].ShapeIds.push(id);
    }

    public Render(position: SlidePosition): string {
        const fullBleed = this.slide.Layout === 'FullBleedImage' && this.slide.Regions.length === 1 &&
            this.slide.Regions[0].Kind === 'image';
        if (fullBleed) {
            const region = this.slide.Regions[0];
            this.mapShapes(0, () => this.renderImage(region, this.geometry.Canvas, 0));
            const { Width: width, Height: height } = this.geometry.Canvas;
            const top = region.MarkdownContent ? 350 : 420;
            this.fill('ImageCaptionScrim', { X: 0, Y: top, Width: width, Height: height - top }, '#070b14', 95000);
            if (region.MarkdownContent) {
                const caption = ComputeImageFrames(this.slide, this.geometry.Canvas).Caption;
                this.mapShapes(0, () => this.caption(region, caption));
            }
            this.fill('ImageHeaderScrim', { X: 0, Y: 0, Width: width, Height: 76 }, '#070b14', 95000);
        }
        this.decorate();
        this.titles(position);
        this.master(position);
        if (!fullBleed) this.slide.Regions.forEach((region, i) =>
            this.mapShapes(i, () => this.renderRegion(region, this.geometry.Regions[i], i)));
        return this.parts.join('');
    }

    public BackgroundXml(): string {
        const color = hex(this.tokens.Background);
        const gradient = this.tokens.SurfaceRole === 'brand-hero' ||
            this.deck.Theme.BackgroundStyle === 'gradient' || this.deck.Theme.BackgroundStyle === 'mesh';
        // Shade away from text, keeping both ends on the same side of the contrast threshold.
        const shade = this.tokens.IsDarkSurface ? '<a:shade val="75000"/>' : '<a:tint val="75000"/>';
        const fill = gradient
            ? `<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="${color}"/></a:gs><a:gs pos="100000"><a:srgbClr val="${color}">${shade}</a:srgbClr></a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill>`
            : `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
        return `<p:bg><p:bgPr>${fill}<a:effectLst/></p:bgPr></p:bg>`;
    }

    private text(name: string, bounds: SlideRect, value: string, size: number, style: TextStyle = {}): void {
        this.parts.push(buildTextShapeXml({
            shapeId: this.nextShapeId++, name, ...emuBounds(bounds), text: value, fontSizePx: size,
            colorHex: hex(this.tokens.OnBackground), fontFace: this.bodyFont, ...style,
            registerLink: href => this.AddRelationship(REL_TYPE_HYPERLINK, href)
        }));
    }

    private fill(name: string, bounds: SlideRect, color: string, alpha?: number, rounded = false): void {
        this.parts.push(buildAccentBarShapeXml({
            shapeId: this.nextShapeId++, name: `mj:decor:${name}`, ...emuBounds(bounds), fillHex: hex(color), alpha, rounded
        }));
    }

    private decorate(): void {
        const { VerticalAxis, HorizontalAxis } = this.geometry;
        if (VerticalAxis && HorizontalAxis) {
            const axes = ResolveSlideAxisLabels(this.slide);
            const style = { colorHex: hex(this.tokens.MutedText), align: 'ctr' } as const;
            this.text('mj:decor:vertical-axis', VerticalAxis, axes.Vertical, 16, { ...style, vertical: true });
            this.text('mj:decor:horizontal-axis', HorizontalAxis, axes.Horizontal, 16, style);
        }
        for (const decoration of this.geometry.Decorations) {
            const { Kind: kind, Bounds: bounds } = decoration;
            if (decoration.Kind === 'timeline-node') {
                const label = String(decoration.Number).padStart(2, '0');
                this.text(`mj:decor:TimelineNode-${label}`, bounds, label, 17, {
                    geometry: 'ellipse', align: 'ctr', bold: true,
                    fillHex: hex(this.tokens.Primary), colorHex: hex(this.tokens.OnPrimary)
                });
            } else if (kind === 'corner-accent') {
                this.fill('CornerAccent', bounds, this.tokens.Accent, 4500);
            } else {
                const muted = kind === 'rule' && bounds.Height <= 1;
                this.fill(kind === 'timeline-track' ? 'TimelineTrack' : kind, bounds, muted ? this.tokens.Rule : this.tokens.Accent);
            }
        }
    }

    private titles(position: SlidePosition): void {
        const { Headline: title, Subtitle: subtitle, Ordinal: ordinal } = this.geometry;
        const heading = { fontFace: this.headingFont, bold: true };
        if (ordinal) {
            const value = this.slide.Visual?.SectionOrdinal || String(position.Section).padStart(2, '0');
            this.text('mj:decor:SectionOrdinal', ordinal, value, 72, { ...heading, colorHex: hex(this.tokens.Accent) });
        }
        if (title && this.slide.Title) {
            this.text('Title', title, this.slide.Title, this.textFit.Headline.Size, { ...heading, placeholderType: 'title' });
        }
        if (subtitle && this.slide.Subtitle) {
            this.text('Subtitle', subtitle, this.slide.Subtitle, this.textFit.Subtitle.Size, {
                placeholderType: 'subTitle', colorHex: hex(this.tokens.MutedText)
            });
        }
    }

    private master(position: SlidePosition): void {
        const { Logo: logo, Master: header, Footer: footer } = this.geometry;
        const master = this.deck.Master;
        const fit = this.textFit.Master;
        const style = { colorHex: hex(this.tokens.MutedText) };
        if (logo) {
            const image = this.writer.Media(this.tokens.LogoSource, true) ??
                this.writer.Media(this.deck.Theme.LogoDataUri, true) ?? this.writer.Media(master.LogoUrl, true);
            const wordmark = master.OrganizationName || this.deck.Theme.BrandName;
            if (image) {
                if (this.tokens.LogoBacking) {
                    const inner = containRect(
                        { X: logo.X + 12, Y: logo.Y + 5, Width: Math.max(16, logo.Width - 24), Height: Math.max(16, logo.Height - 10) },
                        image.Aspect
                    );
                    const plate = { X: logo.X, Y: logo.Y, Width: Math.min(logo.Width, inner.Width + 24), Height: logo.Height };
                    this.fill('LogoPlate', plate, this.tokens.LogoBacking === 'light' ? '#FFFFFF' : '#0E1A2B', 94000, true);
                    this.picture('BrandLogo', image, { ...inner, X: plate.X + 12 });
                } else {
                    this.picture('BrandLogo', image, containRect(logo, image.Aspect));
                }
            }
            else if (wordmark) this.text('mj:master:wordmark', { ...logo, Width: fit.WordmarkWidth }, wordmark, fit.Wordmark.Size, { ...style, bold: true });
        }
        if (header && master.HeaderText) {
            const offset = fit.WordmarkWidth + 12;
            this.text('mj:master:header', { ...header, X: header.X + offset, Width: header.Width - offset },
                master.HeaderText, fit.Header.Size, { ...style, align: 'r' });
        }
        if (!footer) return;
        const bits = [master.FooterText?.trim(), master.LegalFooterText?.trim()].filter((bit): bit is string => !!bit);
        const org = master.OrganizationName?.trim();
        if (org && bits.length && !bits.some(bit => bit.toLowerCase().includes(org.toLowerCase()))) bits.unshift(org);
        if (master.ShowDate) bits.push(new Date().toISOString().slice(0, 10));
        if (master.ShowSlideNumbers) {
            bits.push([position.Index, position.Count].map(n => String(n).padStart(2, '0')).join(' / '));
        }
        if (bits.length) this.text('mj:footer:line', footer, [...new Set(bits)].join('   •   '), fit.Footer.Size, { ...style, align: 'r' });
    }

    private picture(name: string, image: MediaPart, bounds: SlideRect): string {
        const relId = this.AddRelationship(REL_TYPE_IMAGE, `../media/${image.Path}`);
        const cover = this.slide.Layout === 'FullBleedImage' && bounds.Width === this.geometry.Canvas.Width;
        const point = cover ? NormalizeSlideVisual(this.slide.Visual)?.ImageFocalPoint : undefined;
        const fitXml = pictureFitXml(bounds, image.Aspect, cover, point);
        this.parts.push(buildPictureShapeXml({ shapeId: this.nextShapeId++, name, relId, fitXml, ...emuBounds(bounds) }));
        return relId;
    }

    private renderImage(region: SlideRegionSpec, bounds: SlideRect, index: number): void {
        const image = this.writer.Media(region.ImageUrl, false);
        if (image) this.Regions[index].ImageRelId = this.picture(region.ImageAlt || region.Label || 'Image', image, bounds);
        else this.text(`MJImage-${index}`, bounds, region.ImageAlt || region.Label, 16);
    }

    private caption(region: SlideRegionSpec, bounds: SlideRect): void {
        this.text(`mj:region:${region.RegionID}`, bounds, region.MarkdownContent, 17, { markdown: true });
    }

    private renderRegion(region: SlideRegionSpec, placement: SlideRegionPlacement, index: number): void {
        const { Bounds: box, ContentBounds: bounds } = placement;
        const card = box.Width > bounds.Width || region.Kind === 'callout';
        if (card) {
            const tinted = region.Visual?.Emphasis === 'primary' || (this.slide.Layout !== 'KpiStrip' && index % 2 === 1);
            const surface = tinted ? this.tokens.SurfaceMuted : this.tokens.Surface;
            this.fill(`Card-${region.RegionID}`, box, surface, undefined, true);
            if (['Comparison', 'KpiStrip', 'MetricComparison'].includes(this.slide.Layout)) {
                this.fill(`CardAccent-${region.RegionID}`, { ...box, Height: Math.min(5, box.Height) },
                    index % 2 ? this.tokens.Accent : this.tokens.Primary);
            }
        }

        if (!region.BlockSpec && region.Kind === 'image') {
            if (!region.MarkdownContent) return this.renderImage(region, bounds, index);
            const frames = ComputeImageFrames(this.slide, bounds);
            this.renderImage(region, frames.Image, index);
            return this.caption(region, frames.Caption);
        }
        if (!region.BlockSpec && region.Kind === 'big-number') return this.renderMetric(region, bounds, index);
        const groups = GroupPptxRegionContent(region);
        // Inline data and its surrounding prose each own a distinct slice of the same logical region.
        const weights = groups.map((group, part) => this.contentHeight(region, group, part, groups.length, bounds));
        const total = weights.reduce((sum, weight) => sum + weight, 0);
        let y = bounds.Y;
        let blockIndex = 0;
        groups.forEach((group, part) => {
            const area = { ...bounds, Y: y, Height: bounds.Height * weights[part] / total };
            y += area.Height;
            const first = group[0];
            if (first.Type === 'mj-block') {
                const name = groups.length === 1 ? `MJBlock-${index}` : `InlineBlock-${index}-${blockIndex++}`;
                if (first.BlockSpec) this.renderBlock(first.BlockSpec, region, area, name);
            } else {
                this.renderProse(region, area, group, part, groups.length, index);
            }
        });
    }

    private contentHeight(region: SlideRegionSpec, nodes: SlideMarkdownNode[], part: number, count: number, bounds: SlideRect): number {
        if (count === 1) return bounds.Height;
        const node = nodes[0];
        if (node.Type === 'mj-block') {
            const block = node.BlockSpec;
            const snapshot = block && VerifyAndProjectFrozenBlockForExport(this.slide, region, block, this.options).Snapshot;
            if (!snapshot || !block) return 56;
            if (HasSlideChartConfiguration({ ...block, FrozenSnapshot: snapshot })) return Math.min(bounds.Height, 320);
            const headers = snapshot.Columns.map(DocumentBlockColumnLabel);
            return snapshot.Rows.reduce((sum, row) => sum + EstimateSlideTableRowHeight(
                snapshot.Columns.map(col => String(row[col.Name] ?? '')), bounds.Width
            ), EstimateSlideTableRowHeight(headers, bounds.Width));
        }
        const { paragraphs } = PptxProseParagraphs(this.slide, region, nodes, !part, part === count - 1);
        return paragraphs.reduce((sum, p) => {
            if (p.TableRow) return sum + EstimateSlideTableRowHeight(p.TableRow, bounds.Width);
            const width = Math.max(1, bounds.Width - (p.Bullet ? 36 : 0));
            const size = p.Heading ? SlideRegionHeadingType.Size : SlideBodyFontSize(this.slide, region);
            const lines = Math.max(1, Math.ceil(p.Runs.reduce((n, r) => n + r.Text.length, 0) * size * 0.65 / width));
            return sum + lines * size * 1.4 + (p.Heading || p.Bullet ? 12 : 0);
        }, 1);
    }

    private renderProse(region: SlideRegionSpec, bounds: SlideRect, nodes: SlideMarkdownNode[], part: number, count: number, index: number): void {
        const first = part === 0, last = part === count - 1;
        const { paragraphs, generatedLabel } = PptxProseParagraphs(this.slide, region, nodes, first, last);
        if (generatedLabel) this.Regions[index].GeneratedLabelShapeId = this.nextShapeId;
        const table = paragraphs.flatMap(p => p.TableRow ? [p.TableRow] : []);
        if (table.length && table.length === paragraphs.length) {
            const node = nodes[0];
            const runs = node.Type === 'table' ? [node.Header, ...node.Rows] : undefined;
            return this.table(region.RegionID, bounds, table[0], table.slice(1), runs);
        }
        const quote = region.Kind === 'quote';
        const align = region.Visual?.Alignment === 'center' || this.slide.Layout === 'Timeline' ? 'ctr'
            : region.Visual?.Alignment === 'end' ? 'r' : 'l';
        const name = PptxProseShapeName(region, part, count);
        this.text(name, bounds, '', SlideBodyFontSize(this.slide, region), {
            align, paragraphs, placeholderType: 'body', italic: quote
        });
    }

    private renderMetric(region: SlideRegionSpec, bounds: SlideRect, index: number): void {
        const fit = this.textFit.Metrics[index]!;
        const focal = this.slide.Layout === 'BigNumber';
        const key = region.RegionID;
        const label = region.BigNumberLabel || region.Label;
        const frames = ComputeMetricFrames(this.slide.Layout, bounds, this.slide.Regions.length);
        this.text(`MetricLabel-${key}`, frames.Label, label, fit.Label.Size, {
            bold: true, colorHex: hex(this.tokens.MutedText)
        });
        this.text(`MetricValue-${key}`, frames.Value, region.BigNumberValue ?? '', fit.Value.Size, {
            bold: true, fontFace: this.headingFont, colorHex: hex(this.tokens.MetricInk)
        });
        const pill = frames.Delta;
        if (region.BigNumberDelta) {
            const color = /^[-−↓]/.test(region.BigNumberDelta) ? this.tokens.Warning : this.tokens.Positive;
            this.text(`MetricDelta-${key}`, { ...pill, Width: Math.min(180, pill.Width) }, region.BigNumberDelta, fit.Delta.Size, {
                fillHex: hex(this.tokens.SurfaceMuted), colorHex: hex(color), align: 'ctr', geometry: 'roundRect'
            });
        }
        if (region.MarkdownContent) this.text(`MetricNarrative-${key}`, frames.Narrative, region.MarkdownContent, 17, {
            markdown: true, colorHex: hex(focal ? this.tokens.OnBackground : this.tokens.OnSurface)
        });
    }

    private renderBlock(block: DocumentBlockSpec, region: SlideRegionSpec, bounds: SlideRect, name: string): void {
        const check = VerifyAndProjectFrozenBlockForExport(this.slide, region, block, this.options);
        const snapshot = check.Verified && check.FlsAllowed ? check.Snapshot : undefined;
        if (snapshot?.Columns.length) {
            const chart = ExtractSlideChartDataFromSnapshot({ ...block, FrozenSnapshot: snapshot }, region.Label);
            if (chart) {
                const path = this.writer.Chart(buildDrawingMlChartXml(chart, this.tokens.ChartPalette.map(hex)));
                const relId = this.AddRelationship(REL_TYPE_CHART, path);
                this.parts.push(buildChartGraphicFrameXml({ shapeId: this.nextShapeId++, name, relId, ...emuBounds(bounds) }));
                return;
            }
            if (HasSlideChartConfiguration({ ...block, FrozenSnapshot: snapshot })) {
                this.text(name, bounds, 'No visible chart series', 18);
                return;
            }
            const headers = snapshot.Columns.map(DocumentBlockColumnLabel);
            const rows = snapshot.Rows.map(row => snapshot.Columns.map(c => String(row[c.Name] ?? '')));
            return this.table(name, bounds, headers, rows);
        }
        const status = !check.HasSnapshot ? block.Mode :
            !check.Verified ? 'Frozen snapshot unverified' : !check.FlsAllowed ? 'Frozen snapshot restricted' : block.Mode;
        this.text(name, bounds, `${ResolveDocumentBlockTitle(block, region.Label)}\n[${block.Kind} • ${status}]`, 18);
    }

    private table(name: string, bounds: SlideRect, headers: string[], rows: string[][], runs?: SlideMarkdownRun[][][]): void {
        this.parts.push(buildTableGraphicFrameXml({
            shapeId: this.nextShapeId++, name, ...emuBounds(bounds), headers, rows, runs,
            registerLink: href => this.AddRelationship(REL_TYPE_HYPERLINK, href), tokens: this.tokens, fontFace: this.bodyFont
        }));
    }
}

// PowerPoint can reorder individual continuation pages. Assign their source identities before
// applying that permutation, then render and number the actual physical presentation.
function orderedExportPages(deck: SlideDeckSpec, options?: SlideDeckPptxExportOptions) {
    const slides = deck.Slides.filter(slide => options?.IncludeHiddenSlides || !slide.Hidden);
    const identities = PptxPageIdentities(slides);
    const order = options?.PatchPageOrder;
    if (!order || order.length !== slides.length ||
        order.some((page, i) => page.SlideID !== slides[i].SlideID)) return { slides, identities };
    const indices = slides.map((_, i) => i).sort((a, b) => order[a].Position - order[b].Position);
    return {
        slides: indices.map(i => slides[i]),
        identities: indices.map((i, j) => ({ ...identities[i], PartPath: identities[j].PartPath }))
    };
}

/**
 * Exports a {@link SlideDeckSpec} headlessly to valid ECMA-376 `.pptx` archive bytes (`NW-4`).
 */
export function ExportDeckToPptxBytesInternal(
    deck: SlideDeckSpec,
    options?: SlideDeckPptxExportOptions
): Uint8Array {
    deck = ExpandSlidesForOverflowSafeOutput(deck, { ...options, StrictOffline: true });
    const encoder = new TextEncoder();
    const isFourByThree = deck.AspectRatio === '4:3';
    const slideW = isFourByThree ? SLIDE_W_4_3 : SLIDE_W_16_9;
    const slideH = SLIDE_H_STD;
    const sldSzType = isFourByThree ? 'screen4x3' : 'screen16x9';

    const { slides: slidesToExport, identities } = orderedExportPages(deck, options);

    const bodyFont = primaryFontName(deck.Theme?.BodyFont, 'Calibri');

    const entries: Array<{ Name: string; Data: Uint8Array }> = [];
    const chartPartNames: string[] = [];
    const notesPartNames: string[] = [];
    let chartCounter = 0;

    const addXmlEntry = (name: string, xml: string): void => {
        entries.push({ Name: name, Data: encoder.encode(xml) });
    };

    const formats = new Set<string>();
    const writer: PackageWriter = {
        Media: mediaWriter(entries, options, formats),
        Chart: xml => {
            const path = `charts/chart${++chartCounter}.xml`;
            chartPartNames.push(`ppt/${path}`);
            addXmlEntry(`ppt/${path}`, xml);
            return `../${path}`;
        }
    };
    const defaultLogo = writer.Media(deck.Theme.LogoDataUri, true) ?? writer.Media(deck.Master.LogoUrl, true);
    const palette = slidesToExport.length
        ? ResolveSlideTokens(slidesToExport[0], deck.Theme, deck.Master).ChartPalette : [];
    addXmlEntry('ppt/theme/theme1.xml', buildTheme1Xml(deck.Theme, palette));

    addXmlEntry(
        'ppt/slideLayouts/slideLayout1.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">',
            '<p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>',
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
            '</p:sldLayout>'
        ].join('')
    );
    addXmlEntry(
        'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            `<Relationship Id="rId1" Type="${REL_TYPE_SLIDE_MASTER}" Target="../slideMasters/slideMaster1.xml"/>`,
            '</Relationships>'
        ].join('')
    );

    addXmlEntry(
        'ppt/slideMasters/slideMaster1.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
            '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>',
            '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
            '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>',
            '</p:sldMaster>'
        ].join('')
    );
    addXmlEntry(
        'ppt/slideMasters/_rels/slideMaster1.xml.rels',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            `<Relationship Id="rId1" Type="${REL_TYPE_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout1.xml"/>`,
            `<Relationship Id="rId2" Type="${REL_TYPE_THEME}" Target="../theme/theme1.xml"/>`,
            '</Relationships>'
        ].join('')
    );

    const mappings: CustomPptxRegion[][] = [];
    let section = 0;
    slidesToExport.forEach((slide, slideIdx) => {
        const slideOrd = slideIdx + 1;
        if (slide.Layout === 'SectionHeader') section++;
        const canvas = new PptxSlideCanvas(slide, deck, writer, options);
        const shapes = canvas.Render({ Index: slideOrd, Count: slidesToExport.length, Section: section });

        mappings.push(canvas.Regions);

        // Speaker notes part if non-empty
        if (slide.SpeakerNotes && slide.SpeakerNotes.trim().length > 0) {
            const notesPath = `ppt/notesSlides/notesSlide${slideOrd}.xml`;
            canvas.AddRelationship(REL_TYPE_NOTES_SLIDE, `../notesSlides/notesSlide${slideOrd}.xml`);
            notesPartNames.push(notesPath);
            addXmlEntry(
                notesPath,
                [
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                    '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
                    '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
                    buildTextShapeXml({
                        shapeId: 2,
                        name: 'Notes',
                        x: 685800,
                        y: 4343400,
                        cx: 5486400,
                        cy: 4114800,
                        text: slide.SpeakerNotes,
                        fontSizePx: 16,
                        colorHex: '000000',
                        fontFace: bodyFont,
                        placeholderType: 'body'
                    }),
                    '</p:spTree></p:cSld>',
                    '</p:notes>'
                ].join('')
            );
            addXmlEntry(
                `ppt/notesSlides/_rels/notesSlide${slideOrd}.xml.rels`,
                [
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
                    `<Relationship Id="rId1" Type="${REL_TYPE_SLIDE}" Target="../slides/slide${slideOrd}.xml"/>`,
                    '</Relationships>'
                ].join('')
            );
        }

        const showAttr = slide.Hidden ? ' show="0"' : '';
        const slideXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"${showAttr}>`,
            '<p:cSld>',
            canvas.BackgroundXml(),
            '<p:spTree>',
            '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>',
            '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>',
            shapes,
            '</p:spTree>',
            '</p:cSld>',
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>',
            '</p:sld>'
        ].join('');

        addXmlEntry(`ppt/slides/slide${slideOrd}.xml`, slideXml);
        addXmlEntry(
            `ppt/slides/_rels/slide${slideOrd}.xml.rels`,
            [
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
                ...canvas.Relationships.map(
                    (rel) =>
                        `<Relationship Id="${escapePptxXml(rel.Id)}" Type="${escapePptxXml(rel.Type)}" Target="${escapePptxXml(rel.Target)}"${rel.External ? ' TargetMode="External"' : ''}/>`
                ),
                '</Relationships>'
            ].join('')
        );
    });

    // ppt/presentation.xml + rels
    const sldIdListXml = slidesToExport
        .map((_s, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 3}"/>`)
        .join('');
    addXmlEntry(
        'ppt/presentation.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">',
            '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>',
            `<p:sldIdLst>${sldIdListXml}</p:sldIdLst>`,
            `<p:sldSz cx="${slideW}" cy="${slideH}" type="${sldSzType}"/>`,
            '<p:notesSz cx="6858000" cy="9144000"/>',
            '</p:presentation>'
        ].join('')
    );
    addXmlEntry(
        'ppt/_rels/presentation.xml.rels',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            `<Relationship Id="rId1" Type="${REL_TYPE_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/>`,
            `<Relationship Id="rId2" Type="${REL_TYPE_THEME}" Target="theme/theme1.xml"/>`,
            ...slidesToExport.map(
                (_s, idx) => `<Relationship Id="rId${idx + 3}" Type="${REL_TYPE_SLIDE}" Target="slides/slide${idx + 1}.xml"/>`
            ),
            '</Relationships>'
        ].join('')
    );

    // Metadata properties (core, app, custom); avoid duplicating an inline PNG logo already stored in ppt/media/brand-logo.png.
    const masterLogoUrlTrimmed = deck.Master?.LogoUrl?.trim() ?? '';
    const themeLogoTrimmed = deck.Theme?.LogoDataUri?.trim() ?? '';
    const omitRedundantMasterLogo =
        Boolean(defaultLogo) &&
        masterLogoUrlTrimmed.toLowerCase().startsWith('data:image/png;base64,') &&
        (!themeLogoTrimmed || masterLogoUrlTrimmed === themeLogoTrimmed);
    const customMetaMaster =
        omitRedundantMasterLogo && deck.Master
            ? { ...deck.Master, LogoUrl: undefined }
            : deck.Master;
    // Store variant media paths so a shared image only occupies the archive once.
    const variantPath = (url?: string) => {
        const media = writer.Media(url, true);
        return media ? `ppt/media/${media.Path}` : options?.SanitizeImageUrl?.(url);
    };
    const customMeta: CustomPptxMeta = {
        DeckID: deck.DeckID,
        Subtitle: deck.Subtitle,
        Master: customMetaMaster,
        Theme: {
            ThemeID: deck.Theme?.ThemeID,
            LogoVariants: deck.Theme.LogoVariants && {
                ForLightSurface: variantPath(deck.Theme.LogoVariants.ForLightSurface),
                ForDarkSurface: variantPath(deck.Theme.LogoVariants.ForDarkSurface)
            },
            Name: deck.Theme?.Name,
            ...(deck.Theme?.BrandKitID ? { BrandKitID: deck.Theme.BrandKitID } : {}),
            ...(deck.Theme?.BrandKitVersionID ? { BrandKitVersionID: deck.Theme.BrandKitVersionID } : {}),
            ...(deck.Theme?.BrandName ? { BrandName: deck.Theme.BrandName } : {}),
            ...(deck.Theme?.BrandSeedSource ? { BrandSeedSource: deck.Theme.BrandSeedSource } : {}),
            ...(deck.Theme?.LogoAssetID ? { LogoAssetID: deck.Theme.LogoAssetID } : {}),
            ...(deck.Theme?.SecondaryGradientColor ? { SecondaryGradientColor: deck.Theme.SecondaryGradientColor } : {}),
            ...(deck.Theme?.BackgroundStyle ? { BackgroundStyle: deck.Theme.BackgroundStyle } : {}),
            ...(typeof deck.Theme?.CardRadiusPx === 'number' ? { CardRadiusPx: deck.Theme.CardRadiusPx } : {}),
            ...(deck.Theme?.CardElevation ? { CardElevation: deck.Theme.CardElevation } : {})
        },
        Slides: slidesToExport.map((s, i) => ({
            ...identities[i],
            Regions: mappings[i],
            EmptyTitle: !s.Title,
            SlideID: s.SlideID,
            Layout: s.Layout,
            Visual: NormalizeSlideVisual(s.Visual),
            Transition: s.Transition,
            Hidden: Boolean(s.Hidden)
        }))
    };

    addXmlEntry(
        'docProps/core.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
            `<dc:title>${escapePptxXml(deck.Title || 'Presentation')}</dc:title>`,
            `<dc:creator>${escapePptxXml(deck.Master?.OrganizationName || 'MemberJunction')}</dc:creator>`,
            '</cp:coreProperties>'
        ].join('')
    );
    addXmlEntry(
        'docProps/app.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">',
            '<Application>MemberJunction SlideDeckEngine</Application>',
            `<Slides>${slidesToExport.length}</Slides>`,
            '</Properties>'
        ].join('')
    );
    addXmlEntry(
        'docProps/custom.xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
            '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="MJSlideDeckMeta">',
            `<vt:lpwstr>${escapePptxXml(JSON.stringify(customMeta))}</vt:lpwstr>`,
            '</property>',
            '</Properties>'
        ].join('')
    );

    addXmlEntry(
        '_rels/.rels',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
            `<Relationship Id="rId1" Type="${REL_TYPE_OFFICE_DOC}" Target="ppt/presentation.xml"/>`,
            `<Relationship Id="rId2" Type="${REL_TYPE_CORE_PROPS}" Target="docProps/core.xml"/>`,
            `<Relationship Id="rId3" Type="${REL_TYPE_EXT_PROPS}" Target="docProps/app.xml"/>`,
            `<Relationship Id="rId4" Type="${REL_TYPE_CUSTOM_PROPS}" Target="docProps/custom.xml"/>`,
            '</Relationships>'
        ].join('')
    );

    const overrides: string[] = [
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
        '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
        '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
        '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
        '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
        '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
    ];
    slidesToExport.forEach((_s, idx) => {
        overrides.push(
            `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
        );
    });
    for (const notesPart of notesPartNames) {
        overrides.push(
            `<Override PartName="/${notesPart}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        );
    }
    for (const chartPart of chartPartNames) {
        overrides.push(
            `<Override PartName="/${chartPart}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
        );
    }

    addXmlEntry(
        '[Content_Types].xml',
        [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
            '<Default Extension="xml" ContentType="application/xml"/>',
            ...Array.from(formats, format => `<Default Extension="${format}" ContentType="image/${format}"/>`),
            ...overrides,
            '</Types>'
        ].join('')
    );

    return BuildSafeZipArchive(entries);
}

type SlideRelationships = ReadonlyMap<string, PptxRelEntry>;

interface ListState {
    Next: number;
    Width: number;
}

/** Indent children to their parent's content column, including multi-digit startAt values. */
function listPrefix(paragraph: string, levels: ListState[]): string {
    const properties = /<a:pPr\b[^>]*>/i.exec(paragraph)?.[0] ?? '';
    const rawLevel = Number(ReadOfficeXmlAttr(properties, 'lvl'));
    // DrawingML has nine levels. Reject forged levels before allocating any indentation.
    const level = Number.isInteger(rawLevel) && rawLevel >= 0 && rawLevel <= 8 ? rawLevel : 0;
    const auto = /<a:buAutoNum\b[^>]*>/i.exec(paragraph)?.[0];
    if (!auto && !/<a:buChar\b/i.test(paragraph)) {
        levels.length = 0;
        return '';
    }
    const start = Number(ReadOfficeXmlAttr(auto ?? '', 'startAt'));
    const current = Number.isInteger(start) && start >= 1 && start <= 32767 ? start : levels[level]?.Next ?? 1;
    const marker = auto ? `${current}. ` : '- ';
    levels.length = level;
    let indent = '';
    for (let i = 0; i < level; i++) indent += ' '.repeat(levels[i]?.Width ?? 3);
    levels.push({ Next: auto ? current + 1 : 1, Width: marker.length });
    return indent + marker;
}

function escapeNativeMarkdown(text: string): string {
    return text.replace(/[\\*_`~<>[\]]/g, '\\$&');
}

/** A heading/list marker may straddle multiple styled runs. Escape the complete line once. */
function escapeNativeLineStarts(text: string): string {
    return text.replace(/^(\s*)(#{1,6}|[-+])(?=\s|$)/gm, '$1\\$2')
        .replace(/^(\s*)([-=])(?=\2+\s*$)/gm, '$1\\$2')
        .replace(/^(\s*\d+)([.)])(?=\s)/gm, '$1\\$2');
}

// Keep the semantic styles that an author can change. Native-only decoration
// stays in the source archive and is preserved by the patcher.
export function ReadPptxRunStyle(xml: string) {
    const properties = /<a:rPr\b[^>]*>/i.exec(xml)?.[0] ?? '';
    const flag = (key: string) => /^(1|true)$/.test(ReadOfficeXmlAttr(properties, key));
    return {
        Bold: flag('b'), Italic: flag('i'), Strike: ReadOfficeXmlAttr(properties, 'strike') === 'sngStrike',
        Code: ReadOfficeXmlAttr(/<a:latin\b[^>]*>/i.exec(xml)?.[0] ?? '', 'typeface') === 'Consolas'
    };
}

function isPptxHeading(xml: string): boolean {
    // An arbitrary native font size or paragraph gap alone isn't an authored heading.
    const spacing = /<a:spcAft\b[^>]*>\s*(<a:spcPts\b[^>]*>)/i.exec(xml)?.[1];
    const size = /<a:endParaRPr\b[^>]*>/i.exec(xml)?.[0] ?? /<a:rPr\b[^>]*>/i.exec(xml)?.[0];
    return Number(ReadOfficeXmlAttr(spacing ?? '', 'val')) === headingSpacing &&
        Number(ReadOfficeXmlAttr(size ?? '', 'sz')) === headingSize;
}

const nativeMarks = ['Href', 'Strike', 'Bold', 'Italic'] as const;
const emphasis = { Strike: '~~', Bold: '**', Italic: '*' };

// Open each mark once across compatible runs, even when a nested style changes.
// Recursion is bounded by the four supported marks, independent of the input size.
function nativeMarkdown(runs: SlideMarkdownRun[], depth = 0): string {
    if (depth === nativeMarks.length) {
        return runs.map(({ Text, Code }) => SerializeSlideMarkdownRun({ Text, Code })).join('');
    }
    const mark = nativeMarks[depth];
    let source = '';
    for (let start = 0, end = 0; start < runs.length; start = end) {
        const value = runs[start][mark];
        while (end < runs.length && runs[end][mark] === value) end++;
        const inner = nativeMarkdown(runs.slice(start, end), depth + 1);
        if (!value || !inner.trim()) source += inner;
        else if (mark === 'Href') source += '[' + inner + '](' + runs[start].Href!.replace(/[()]/g, '\\$&') + ')';
        else {
            // Whitespace inside a delimiter can prevent Markdown from opening/closing emphasis.
            const content = inner.trim();
            const delimiter = emphasis[mark];
            source += inner.replace(content, () => delimiter + content + delimiter);
        }
    }
    return source;
}

function nativeRuns(xml: string, rels?: SlideRelationships): SlideMarkdownRun[] {
    const runs: SlideMarkdownRun[] = [];
    for (const run of xml.matchAll(/<a:(?:r|fld)\b[^>]*>([\s\S]*?)<\/a:(?:r|fld)>|<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)) {
        const props = run[1] ?? '';
        const text = unescapePptxXml(run[2] ?? /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/i.exec(props)?.[1] ?? '');
        if (!text) continue;
        const link = ReadOfficeXmlAttr(/<a:hlinkClick\b[^>]*>/i.exec(props)?.[0] ?? '', 'r:id');
        const rel = link ? rels?.get(link) : undefined;
        // During patch comparison relationship IDs have already been remapped to the original part.
        const href = !rels ? encodeURIComponent(link) : rel?.External && rel.Type === REL_TYPE_HYPERLINK && safeHyperlink(rel.Target)
            ? rel.Target : undefined;
        const style = ReadPptxRunStyle(props);
        const previous = runs.at(-1);
        if (previous && previous.Href === href && previous.Bold === style.Bold && previous.Italic === style.Italic &&
            previous.Strike === style.Strike && previous.Code === style.Code) previous.Text += text;
        else runs.push({ Text: text, Href: href, ...style });
    }
    return runs;
}

function readPptxParagraph(xml: string, rels?: SlideRelationships, preserveStyle = true, quote = false) {
    const runs = nativeRuns(xml, rels);
    const heading = preserveStyle && isPptxHeading(xml);
    const text = runs.map(run => run.Text).join('');
    if (!rels && !preserveStyle) return { Text: text, Heading: false, Markdown: '' };
    // The writer supplies bold headings and italic quote bodies independently of inline styles.
    const editable = runs.map(({ Text, Href, Bold, Italic, Strike, Code }) => preserveStyle
        ? { Text, Href, Bold: Bold && !heading, Italic: Italic && !quote, Strike, Code }
        : { Text, Href });
    let markdown = escapeNativeLineStarts(nativeMarkdown(editable));
    if (preserveStyle && runs.some(run => run.Bold || run.Italic || run.Strike || run.Code)) {
        // Some native spans (e.g. bold punctuation inside a word) cannot use Markdown
        // delimiters. Keep the original decoration in the archive without inserting literal marks.
        const visible = ExtractSlideMarkdownParagraphsForPptx(markdown).flatMap(p => p.Runs).map(r => r.Text).join('');
        if (visible.trim() !== text.trim()) {
            markdown = escapeNativeLineStarts(nativeMarkdown(runs.map(({ Text, Href }) => ({ Text, Href }))));
        }
    }
    return { Text: text, Heading: heading, Markdown: markdown };
}

/** Compare the same editable projection that import produces, keeping native text separately.
 * PowerPoint can split a run for decoration that Markdown cannot represent. */
export function ReadPptxParagraphSemantics(xml: string) {
    return readPptxParagraph(xml);
}

function extractParagraphsFromXmlBlock(
    xmlFragment: string, rels?: SlideRelationships, bodyStyle?: { GeneratedLabel: boolean; Quote: boolean }
): string {
    const paragraphs: string[] = [];
    const levels: ListState[] = [];
    for (const p of xmlFragment.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
        const preserveStyle = !!bodyStyle && (!bodyStyle.GeneratedLabel || paragraphs.length > 0);
        const paragraph = readPptxParagraph(p[1], rels, preserveStyle, bodyStyle?.Quote);
        const joined = rels ? paragraph.Markdown : paragraph.Text;
        const afterList = levels.length > 0;
        const prefix = rels && joined.trim() ? listPrefix(p[1], levels) : '';
        // Without a block boundary Markdown treats ordinary prose as a lazy list continuation.
        if (afterList && !prefix && joined.trim() && paragraphs.at(-1)?.trim()) paragraphs.push('');
        paragraphs.push(prefix + (paragraph.Heading ? '## ' : '') + joined);
    }
    return paragraphs.join('\n').trim();
}

function markdownRow(cells: string[]): string {
    return `| ${cells.map(cell => EscapeMarkdownTableCell(cell.replace(/[\r\n]+/g, ' '))).join(' | ')} |`;
}

function parseChartPoints(xml: string) {
    let count = Number(/<c:ptCount\b[^>]*\bval="(\d+)"/i.exec(xml)?.[1] ?? 0);
    const values = new Map<number, string>();
    for (const pt of xml.matchAll(/<c:pt\b[^>]*\bidx="(\d+)"[^>]*>([\s\S]*?)<\/c:pt>/gi)) {
        const index = Number(pt[1]);
        count = Math.max(count, index + 1);
        const raw = /<c:v\b[^>]*>([^<]*)<\/c:v>/i.exec(pt[2])?.[1] ?? '';
        if (raw) values.set(index, unescapePptxXml(raw));
    }
    return { count, values };
}

function parseChartXmlToRegion(chartXml: string, regionId: string): SlideRegionSpec {
    const titleMatch = /<c:title\b[\s\S]*?<a:t\b[^>]*>([\s\S]*?)<\/a:t>/i.exec(chartXml);
    const title = titleMatch ? unescapePptxXml(titleMatch[1]) : 'Imported Chart';
    const categories = new Map<number, string>();
    const headers = ['Category'];
    // Ordinal keys keep duplicate series names and even a series named "Category" independent.
    const series = new Map<number, Map<number, string>>();
    let rowCount = 0;
    for (const entry of chartXml.matchAll(/<c:ser\b[^>]*>([\s\S]*?)<\/c:ser>/gi)) {
        const body = entry[1];
        const name = /<c:tx\b[\s\S]*?<c:v\b[^>]*>([\s\S]*?)<\/c:v>/i.exec(body)?.[1];
        headers.push(name ? unescapePptxXml(name) : `Series ${headers.length}`);
        const cat = parseChartPoints(/<c:cat\b[^>]*>([\s\S]*?)<\/c:cat>/i.exec(body)?.[1] ?? '');
        const vals = parseChartPoints(/<c:val\b[^>]*>([\s\S]*?)<\/c:val>/i.exec(body)?.[1] ?? '');
        for (const [index, label] of cat.values) if (!categories.has(index)) categories.set(index, label);
        series.set(series.size, vals.values);
        rowCount = Math.max(rowCount, cat.count, vals.count);
    }

    // A forged index must not amplify a tiny chart into an unbounded dense table.
    if (rowCount * (headers.length * 3 + 2) > PPTX_IMPORT_ZIP_LIMITS.MaxSingleEntryBytes) {
        throw new Error('Expanded chart table exceeds the PowerPoint import size limit.');
    }
    const lines = [`### ${title}`, '', markdownRow(headers), markdownRow(headers.map(() => '---'))];
    for (let index = 0; index < rowCount; index++) {
        const cells = [categories.get(index) ?? ''];
        for (const values of series.values()) cells.push(values.get(index) ?? '');
        lines.push(markdownRow(cells));
    }
    return { RegionID: regionId, Label: title, Kind: 'rich-text', MarkdownContent: lines.join('\n') };
}

function importedTable(body: string, rels: SlideRelationships): string {
    const lines: string[] = [];
    for (const row of body.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi)) {
        const cells = Array.from(row[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi),
            match => extractParagraphsFromXmlBlock(match[1], rels));
        if (!cells.length) continue;
        // Native runs have already been escaped. Only delimit cells here.
        lines.push('| ' + cells.map(cell => cell.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|')).join(' | ') + ' |');
        if (lines.length === 1) lines.push(markdownRow(cells.map(() => '---')));
    }
    return lines.join('\n');
}

function rasterUri(bytes: Uint8Array | undefined): string | undefined {
    if (!bytes || bytes.length < 8) return;
    const type = HasSlidePngSignature(bytes) ? 'png' :
        bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpeg' : 'gif';
    const payload = encodeBytesToBase64(bytes);
    const uri = `data:image/${type};base64,${payload}`;
    return IsSupportedPptxImageDataUri(uri) ? uri : undefined;
}

interface ImportContext {
    Files: ReadonlyMap<string, Uint8Array>;
    Directory: string;
    Relationships: SlideRelationships;
    Metadata?: CustomPptxMetaSlide;
}

function readPart(context: ImportContext, relId: string, type: string): Uint8Array | undefined {
    const rel = context.Relationships.get(relId);
    if (!rel || rel.External || rel.Type !== type) return;
    const path = normalizePptxRelTarget(context.Directory, rel.Target);
    return path ? context.Files.get(path) : undefined;
}

/** Only static slot metadata crosses the trust boundary, never block specs or authorizations. */
function mappedRegions(slide?: CustomPptxMetaSlide) {
    const regions: SlideRegionSpec[] = [];
    const shapes = new Map<number, SlideRegionSpec>();
    const pictures = new Map<string, SlideRegionSpec>();
    const labels = new Set<number>();
    for (const item of Array.isArray(slide?.Regions) ? slide.Regions : []) {
        if (typeof item?.RegionID !== 'string' || !Array.isArray(item.ShapeIds)) continue;
        const region: SlideRegionSpec = {
            RegionID: item.RegionID, Label: typeof item.Label === 'string' ? item.Label : '',
            Kind: ['callout', 'table', 'image', 'big-number', 'quote'].includes(item.Kind) ? item.Kind : 'rich-text',
            ImageAlt: typeof item.ImageAlt === 'string' ? item.ImageAlt : undefined,
            CalloutTone: item.CalloutTone, Visual: NormalizeSlideRegionVisual(item.Visual), MarkdownContent: ''
        };
        regions.push(region);
        for (const id of item.ShapeIds) shapes.set(id, region);
        if (item.GeneratedLabelShapeId != null) labels.add(item.GeneratedLabelShapeId);
        if (item.ImageRelId) pictures.set(item.ImageRelId, region);
    }
    return { regions, shapes, pictures, labels };
}

function appendStaticText(region: SlideRegionSpec, text: string): void {
    // An Office text box may literally contain directive markup. It is never an executable MJ source.
    const safe = text.replace(/^([ \t]*):::mj-block/gim, '$1\\:::mj-block');
    if (safe) region.MarkdownContent += (region.MarkdownContent ? '\n\n' : '') + safe;
}

function readGraphicFrame(body: string, context: ImportContext, region: SlideRegionSpec): void {
    const chartRef = /<c:chart\b[^>]*r:id="([^"]+)"/i.exec(body)?.[1];
    if (chartRef) {
        const data = readPart(context, chartRef, REL_TYPE_CHART);
        if (!data) return;
        const chart = parseChartXmlToRegion(new TextDecoder().decode(data), region.RegionID);
        if (!region.Label) region.Label = chart.Label;
        appendStaticText(region, chart.MarkdownContent);
    } else if (/<a:tbl\b/i.test(body)) {
        if (!region.MarkdownContent && region.Kind === 'rich-text') region.Kind = 'table';
        appendStaticText(region, importedTable(body, context.Relationships));
    }
}

function applyMetric(region: SlideRegionSpec, field: string, text: string): void {
    region.Kind = 'big-number';
    if (field === 'Value') region.BigNumberValue = text;
    if (field === 'Label') region.BigNumberLabel = text;
    if (field === 'Delta') region.BigNumberDelta = text;
    if (field === 'Narrative') appendStaticText(region, text);
}

// Keep positional IDs where possible, reserving all metadata-owned names before assigning
// IDs to new native slides or shapes. The monotonic counter avoids scanning from one per part.
function fallbackIdentity(prefix: string, reserved: Set<string>) {
    let next = 1;
    return (position: number) => {
        next = Math.max(next, position);
        while (reserved.has(prefix + next)) next++;
        const id = prefix + next++;
        reserved.add(id);
        return id;
    };
}

function importShapes(slideXml: string, context: ImportContext, index: number) {
    const { regions, shapes, pictures, labels } = mappedRegions(context.Metadata);
    const metrics = new Map<string, SlideRegionSpec>();
    let slideTitle = context.Metadata?.EmptyTitle ? '' : `Slide ${index + 1}`;
    let slideSubtitle: string | undefined;
    const reserved = new Set(regions.map(region => NormalizeUuid(region.RegionID)));
    const newRegionID = fallbackIdentity('region-', reserved);
    function extra(label: string, preferred?: string): SlideRegionSpec {
        const id = preferred && !reserved.has(NormalizeUuid(preferred)) ? preferred : newRegionID(regions.length + 1);
        reserved.add(NormalizeUuid(id));
        const region: SlideRegionSpec = { RegionID: id, Kind: 'rich-text', Label: label, MarkdownContent: '' };
        regions.push(region);
        return region;
    }
    // Traverse a single shape tree to retain external z-order as the fallback for unmapped files.
    for (const shape of slideXml.matchAll(/<p:(sp|graphicFrame|pic)\b[^>]*>([\s\S]*?)<\/p:\1>/gi)) {
        const body = shape[2];
        const props = /<p:cNvPr\b[^>]*>/i.exec(body)?.[0] ?? '';
        const name = ReadOfficeXmlAttr(props, 'name');
        const shapeId = Number(ReadOfficeXmlAttr(props, 'id'));
        const mapped = shapes.get(shapeId);
        if (shape[1] === 'pic') {
            const id = /<a:blip\b[^>]*r:embed="([^"]+)"/i.exec(body)?.[1];
            if (!id || (!mapped && name === 'BrandLogo')) continue;
            const src = rasterUri(readPart(context, id, REL_TYPE_IMAGE));
            if (!src) continue;
            const region = pictures.get(id) ?? mapped ?? extra(name);
            region.Kind = 'image';
            region.ImageUrl = src;
            region.ImageAlt ??= ReadOfficeXmlAttr(props, 'descr') || name;
        } else if (shape[1] === 'graphicFrame') {
            if (/<(?:a:tbl|c:chart)\b/i.test(body)) readGraphicFrame(body, context, mapped ?? extra(name));
        } else {
            if (/^(?:mj:(?:decor|footer|master):|TimelineNode-|MasterHeader$|SectionOrdinal$|BrandWordmark$|Footer$)/.test(name)) continue;
            const ph = /<p:ph\b[^>]*\btype="([^"]*)"/i.exec(body)?.[1];
            const plain = ph === 'title' || ph === 'ctrTitle' || ph === 'subTitle' || name === 'Title' ||
                name === 'Subtitle' || /^Metric(Label|Value|Delta)-/.test(name);
            const bodyStyle = !plain && (ph === 'body' || /^(?:MetricNarrative-|mj:(?:part|region):)/.test(name))
                ? { GeneratedLabel: labels.has(shapeId), Quote: mapped?.Kind === 'quote' } : undefined;
            const text = extractParagraphsFromXmlBlock(body, plain ? undefined : context.Relationships, bodyStyle);
            if (ph === 'title' || ph === 'ctrTitle' || name === 'Title') slideTitle = text;
            else if (ph === 'subTitle' || name === 'Subtitle') slideSubtitle = text;
            else if (text) {
                const metric = context.Metadata && !ph && /^Metric(Label|Value|Delta|Narrative)-(.+)$/.exec(name);
                if (metric) {
                    const region = mapped ?? metrics.get(metric[2]) ?? extra(metric[2], metric[2]);
                    metrics.set(metric[2], region);
                    applyMetric(region, metric[1], text);
                } else {
                    const region = mapped ?? extra(name);
                    const label = region.Visual?.Role || region.Label;
                    const prefix = escapeNativeLineStarts(escapeNativeMarkdown(label)) + '\n';
                    appendStaticText(region, labels.has(shapeId) && text.startsWith(prefix) ? text.slice(prefix.length) : text);
                }
            }
        }
    }
    return { slideTitle, slideSubtitle, regions };
}

/**
 * ZIP extraction limits for `.pptx` import, preserving the pre-lift limits originally enforced
 * via `SpreadsheetEngine.ExtractZipArchive`:
 * - 15 MiB max compressed archive size
 * - 64 MiB max cumulative uncompressed size
 * - 32 MiB max single entry size
 * - 12 MiB minimum expansion allowance floor (permitting highly compressible sparse XML parts)
 * - 64 KiB compressed-entry threshold allowing declared uncompressed sizes up to 32 MiB
 *   (matching legacy `declaredValidLargeSheet` for large compressible BMP/XML parts)
 * - 65,535 max entries (PKZIP 16-bit EOCD ceiling, supporting 255+ slide decks with notes/charts)
 */
export const PPTX_IMPORT_ZIP_LIMITS: Readonly<OfficeZipLimits> = {
    MaxCompressedBytes: 15 * 1024 * 1024, // 15 MiB compressed PPTX ceiling matching legacy MAX_XLSX_COMPRESSED_BYTES
    MaxEntries: 65535, // PKZIP 16-bit EOCD ceiling (previously uncapped; supports large decks with notes & charts)
    MaxSingleEntryBytes: 32 * 1024 * 1024, // 32 MiB single-entry ceiling matching legacy MAX_XLSX_ENTRY_BYTES
    MaxTotalUncompressedBytes: 64 * 1024 * 1024, // 64 MiB cumulative uncompressed ceiling matching legacy MAX_XLSX_UNCOMPRESSED_TOTAL_BYTES
    MaxCompressionRatio: 150, // 150:1 expansion ratio ceiling above the 12 MiB floor against zip bombs
    MinExpansionAllowanceBytes: 12 * 1024 * 1024, // 12 MiB expansion allowance floor matching legacy extractZipArchive
    MinCompressedBytesForDeclaredSizeAllowance: 64 * 1024, // 64 KiB compressed-size floor matching legacy extractZipArchive declared-size allowance up to 32 MiB
};

/**
 * Imports a `.pptx` archive (`Uint8Array`) headlessly into a normalized {@link SlideDeckSpec} (`NW-4`).
 */
export function ImportDeckFromPptxBytesInternal(
    pptxBytes: Uint8Array,
    fallbackTitle = 'Imported Presentation'
): SlideDeckSpec {
    const decoder = new TextDecoder();
    const files = ExtractSafeZipArchive(pptxBytes, PPTX_IMPORT_ZIP_LIMITS);

    const readText = (path: string): string | null => {
        const bytes = files.get(path);
        return bytes ? decoder.decode(bytes) : null;
    };

    const customMeta = ReadPptxMetadata(readText('docProps/custom.xml') ?? '');
    const metadataByPart = new Map<string, CustomPptxMetaSlide>();
    const reserved = new Set<string>();
    const newSlideID = fallbackIdentity('slide-', reserved);
    customMeta.Slides?.forEach((slide, index) => {
        // Legacy MJ packages wrote slideN.xml in original metadata order, even after native reorder.
        if (typeof slide?.SlideID !== 'string' || !slide.SlideID.trim()) return;
        reserved.add(NormalizeUuid(slide.SlideID));
        const path = slide.PartPath ?? `ppt/slides/slide${index + 1}.xml`;
        metadataByPart.set(path, slide);
    });

    // Parse core title
    const coreXml = readText('docProps/core.xml') ?? '';
    const coreTitleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(coreXml);
    const title = coreTitleMatch ? unescapePptxXml(coreTitleMatch[1]).trim() || fallbackTitle : fallbackTitle;

    // Parse presentation.xml (size + ordered slide rel IDs)
    const presXml = readText('ppt/presentation.xml') ?? '';
    if (!presXml) {
        throw new Error('Invalid .pptx archive: missing ppt/presentation.xml.');
    }
    const sldSzTag = /<p:sldSz\b([^>]*)/i.exec(presXml)?.[1] ?? '';
    const cxAttr = Number(/\bcx="(\d+)"/i.exec(sldSzTag)?.[1] ?? SLIDE_W_16_9);
    const cyAttr = Number(/\bcy="(\d+)"/i.exec(sldSzTag)?.[1] ?? SLIDE_H_STD);
    const typeAttr = /\btype="([^"]*)"/i.exec(sldSzTag)?.[1] ?? '';
    const aspectRatio: '16:9' | '4:3' =
        typeAttr === 'screen4x3' || (cxAttr > 0 && cyAttr > 0 && cxAttr / cyAttr <= 1.45) ? '4:3' : '16:9';

    // Map presentation rels safely (rejecting '..' escape outside archive root)
    const presRelsXml = readText('ppt/_rels/presentation.xml.rels') ?? '';
    const presRelMap = new Map<string, PptxRelEntry>();
    for (const rel of parseRelsXml(presRelsXml)) {
        presRelMap.set(rel.Id, rel);
    }

    const slidePaths: string[] = [];
    const sldIdRe = /<p:sldId\b[^>]*r:id="([^"]+)"/gi;
    let sidMatch: RegExpExecArray | null;
    while ((sidMatch = sldIdRe.exec(presXml)) !== null) {
        const rel = presRelMap.get(sidMatch[1]);
        if (!rel) continue;
        const normalized = normalizePptxRelTarget('ppt', rel.Target);
        if (normalized && files.has(normalized)) {
            slidePaths.push(normalized);
        }
    }

    // Fallback: collect ppt/slides/slide*.xml sorted numerically if sldIdLst missing
    if (slidePaths.length === 0) {
        const fallbackPaths = Array.from(files.keys())
            .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
            .sort((a, b) => {
                const na = parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? '0', 10);
                const nb = parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? '0', 10);
                return na - nb;
            });
        slidePaths.push(...fallbackPaths);
    }

    // Parse theme1.xml colors & fonts
    const themeXml = readText('ppt/theme/theme1.xml') ?? '';
    const readSchemeHex = (tag: string, fallback: string): string => {
        const block = new RegExp(`<a:${tag}\\b[^>]*>([\\s\\S]*?)<\\/a:${tag}>`, 'i').exec(themeXml)?.[1] ?? '';
        const hex = /<a:srgbClr\s+val="([0-9a-fA-F]{6})"/i.exec(block)?.[1];
        return hex ? `#${hex}` : fallback;
    };
    const majorFontMatch = /<a:majorFont\b[^>]*>[\s\S]*?<a:latin\s+typeface="([^"]+)"/i.exec(themeXml);
    const minorFontMatch = /<a:minorFont\b[^>]*>[\s\S]*?<a:latin\s+typeface="([^"]+)"/i.exec(themeXml);

    const rehydratedLogoDataUri = rasterUri(files.get('ppt/media/brand-logo.png') ??
        files.get('ppt/media/brand-logo.jpeg') ?? files.get('ppt/media/brand-logo.gif'));

    const variantUri = (src?: string) => typeof src === 'string' && /^ppt\/media\/brand-logo(?:-\d+)?\.(?:png|jpeg|gif)$/.test(src)
        ? rasterUri(files.get(src)) : src;
    const variants = customMeta.Theme?.LogoVariants;
    const theme: SlideDeckThemeSpec = {
        LogoVariants: variants && {
            ForLightSurface: variantUri(variants.ForLightSurface),
            ForDarkSurface: variantUri(variants.ForDarkSurface)
        },
        ThemeID: customMeta.Theme?.ThemeID || 'imported-pptx',
        Name: customMeta.Theme?.Name || 'Imported PPTX Theme',
        PrimaryColor: readSchemeHex('accent1', '#4F46E5'),
        AccentColor: readSchemeHex('accent2', '#0EA5E9'),
        BackgroundColor: readSchemeHex('lt1', '#FFFFFF'),
        SurfaceColor: readSchemeHex('lt2', '#F8FAFC'),
        TextColor: readSchemeHex('dk1', '#0F172A'),
        MutedTextColor: readSchemeHex('dk2', '#475569'),
        HeadingFont: majorFontMatch ? `${unescapePptxXml(majorFontMatch[1])}, sans-serif` : 'Inter, system-ui, sans-serif',
        BodyFont: minorFontMatch ? `${unescapePptxXml(minorFontMatch[1])}, sans-serif` : 'Inter, system-ui, sans-serif',
        ...(customMeta.Theme?.BrandSeedSource ? { BrandSeedSource: customMeta.Theme.BrandSeedSource } : {}),
        ...(customMeta.Theme?.SecondaryGradientColor ? { SecondaryGradientColor: customMeta.Theme.SecondaryGradientColor } : {}),
        ...(customMeta.Theme?.BackgroundStyle ? { BackgroundStyle: customMeta.Theme.BackgroundStyle } : {}),
        ...(typeof customMeta.Theme?.CardRadiusPx === 'number' ? { CardRadiusPx: customMeta.Theme.CardRadiusPx } : {}),
        ...(customMeta.Theme?.CardElevation ? { CardElevation: customMeta.Theme.CardElevation } : {}),
        ...(customMeta.Theme?.BrandKitID ? { BrandKitID: customMeta.Theme.BrandKitID } : {}),
        ...(customMeta.Theme?.BrandKitVersionID ? { BrandKitVersionID: customMeta.Theme.BrandKitVersionID } : {}),
        ...(customMeta.Theme?.BrandName ? { BrandName: customMeta.Theme.BrandName } : {}),
        ...(customMeta.Theme?.LogoAssetID ? { LogoAssetID: customMeta.Theme.LogoAssetID } : {}),
        ...(rehydratedLogoDataUri ? { LogoDataUri: rehydratedLogoDataUri } : {})
    };

    const slides: SlideSpec[] = slidePaths.map((slidePath, idx) => {
        const slideXml = readText(slidePath) ?? '';
        const slideDir = slidePath.includes('/') ? slidePath.slice(0, slidePath.lastIndexOf('/')) : '';
        const slideBaseName = slidePath.includes('/') ? slidePath.slice(slidePath.lastIndexOf('/') + 1) : slidePath;
        const relsPath = slideDir ? `${slideDir}/_rels/${slideBaseName}.rels` : `_rels/${slideBaseName}.rels`;
        const slideRelEntries = parseRelsXml(readText(relsPath) ?? '');
        const slideRelById = new Map<string, PptxRelEntry>();
        for (const r of slideRelEntries) {
            slideRelById.set(r.Id, r);
        }

        const showZero = /<p:sld\b[^>]*\bshow\s*=\s*["'](?:0|false)["']/i.test(slideXml);
        const metaSlide = metadataByPart.get(slidePath);

        const { slideTitle, slideSubtitle, regions } = importShapes(slideXml, {
            Files: files, Directory: slideDir, Metadata: metaSlide, Relationships: slideRelById
        }, idx);

        // Speaker notes via notesSlide relationship
        let speakerNotes = '';
        const notesRel = slideRelEntries.find((r) => r.Type === REL_TYPE_NOTES_SLIDE);
        if (notesRel) {
            const notesPath = normalizePptxRelTarget(slideDir, notesRel.Target);
            const notesXml = notesPath ? readText(notesPath) : null;
            if (notesXml) {
                speakerNotes = extractParagraphsFromXmlBlock(notesXml);
            }
        }

        return {
            SlideID: metaSlide?.SlideID ?? newSlideID(idx + 1),
            SlideNumber: idx + 1,
            Layout: metaSlide?.Layout || 'TitleAndBody',
            Visual: NormalizeSlideVisual(metaSlide?.Visual),
            Title: slideTitle,
            Subtitle: slideSubtitle,
            Regions:
                regions.length > 0
                    ? regions
                    : [{ RegionID: 'main', Label: 'Content', Kind: 'rich-text', MarkdownContent: '' }],
            SpeakerNotes: speakerNotes,
            Transition: metaSlide?.Transition || 'fade',
            Hidden: showZero
        };
    });

    const errors = SlideIdentityErrors(slides);
    if (errors.length) throw new Error('Invalid .pptx identities: ' + errors.join('; '));

    const master: SlideMasterSpec = customMeta.Master ?? {
        HeaderText: '',
        FooterText: '',
        ShowSlideNumbers: true,
        ShowDate: true,
        OrganizationName: 'MemberJunction'
    };

    return {
        SchemaVersion: '1.0',
        DeckID: customMeta.DeckID || 'imported-pptx',
        Title: title,
        Subtitle: customMeta.Subtitle,
        AspectRatio: aspectRatio,
        Theme: theme,
        Master: master,
        Slides: slides.length > 0 ? slides : [{ SlideID: 'slide-1', SlideNumber: 1, Layout: 'TitleAndBody', Title: title, Regions: [{ RegionID: 'main', Label: 'Content', Kind: 'rich-text', MarkdownContent: '' }], SpeakerNotes: '' }],
        UpdatedAt: new Date().toISOString()
    };
}
