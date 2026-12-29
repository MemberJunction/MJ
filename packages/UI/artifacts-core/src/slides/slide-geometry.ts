import type { SlideDeckSpec, SlideLayoutKind, SlideRegionSpec, SlideSpec } from './slide-deck-engine.js';
import type { SlideMotif } from './slide-visual-tokens.js';

export const SLIDE_LOGICAL_WIDTH_16_9 = 1280;
export const SLIDE_LOGICAL_WIDTH_4_3 = 960;
export const SLIDE_LOGICAL_HEIGHT = 720;
// Office uses 914400 EMU per inch, CSS uses 96 pixels per inch.
export const EMU_PER_LOGICAL_PIXEL = 914400 / 96;
export function LogicalPxToEmu(px: number): number { return Math.round(px * EMU_PER_LOGICAL_PIXEL); }
export function LogicalPxToHundredthsPt(px: number): number { return Math.round(px * 7200 / 96); }

type Aspect = SlideDeckSpec['AspectRatio'];
export function GetSlideLogicalPage(aspectRatio: Aspect) {
    return { Width: aspectRatio === '4:3' ? SLIDE_LOGICAL_WIDTH_4_3 : SLIDE_LOGICAL_WIDTH_16_9, Height: SLIDE_LOGICAL_HEIGHT };
}

export interface SlideRect { X: number; Y: number; Width: number; Height: number }
export type SlideRegionTreatment = 'editorial' | 'metric' | 'callout' | 'visual' | 'quote' | 'table';
export interface SlideRegionPlacement {
    RegionID: string;
    Bounds: SlideRect;
    ContentBounds: SlideRect;
    FitGroup: string;
    Treatment: SlideRegionTreatment;
}
export type SlideDecorationPrimitive =
    | { Kind: 'accent-rail' | 'top-ribbon' | 'rule' | 'timeline-track' | 'corner-accent'; Bounds: SlideRect }
    | { Kind: 'timeline-node'; Bounds: SlideRect; Number: number };
export interface SlideGeometry {
    Canvas: SlideRect;
    Master?: SlideRect;
    Logo?: SlideRect;
    Headline?: SlideRect;
    Subtitle?: SlideRect;
    Ordinal?: SlideRect;
    Footer?: SlideRect;
    VerticalAxis?: SlideRect;
    HorizontalAxis?: SlideRect;
    Regions: SlideRegionPlacement[];
    Decorations: SlideDecorationPrimitive[];
}
export interface SlideLayoutContext {
    Slide: SlideSpec;
    Frame: SlideGeometry;
    Body: SlideRect;
    ScaleX: number;
    Gap: number;
    Motif: SlideMotif;
}
export type SlideLayoutResolver = (context: SlideLayoutContext) => SlideGeometry;

function rect(x: number, y: number, width: number, height: number): SlideRect {
    return { X: x, Y: y, Width: width, Height: height };
}
function grid(area: SlideRect, count: number, columns: number, gutter: number, rowGap = 24): SlideRect[] {
    const rows = Math.max(1, Math.ceil(count / columns));
    const gap = Math.min(gutter, area.Width / (2 * columns));
    const vertical = Math.min(rowGap, area.Height / (2 * rows));
    const w = (area.Width - gap * (columns - 1)) / columns;
    const h = (area.Height - vertical * (rows - 1)) / rows;
    return Array.from({ length: count }, (_, i) =>
        rect(area.X + i % columns * (w + gap), area.Y + Math.floor(i / columns) * (h + vertical), w, h));
}
function treatment(region: SlideRegionSpec): SlideRegionTreatment {
    switch (region.Kind) {
        case 'big-number': return 'metric';
        case 'mj-block': case 'image': return 'visual';
        case 'rich-text': return 'editorial';
        default: return region.Kind;
    }
}
function place(context: SlideLayoutContext, slots: SlideRect[], padding = 0): SlideGeometry {
    const { Slide: slide, Frame: frame } = context;
    frame.Regions = slide.Regions.map((region, i) => {
        const bounds = slots[i];
        const inset = Math.min(padding, bounds.Height / 4, bounds.Width / 4);
        return {
            RegionID: region.RegionID, Bounds: bounds, Treatment: treatment(region),
            FitGroup: slide.Layout === 'BentoGrid' && !i ? 'hero' : slide.Layout,
            ContentBounds: rect(bounds.X + inset, bounds.Y + inset, bounds.Width - 2 * inset, bounds.Height - 2 * inset)
        };
    });
    return frame;
}

/** The same unscaled line box governs compact cover selection, pagination and scene CSS. */
export const SlideCoverBodyType = { Size: 17, Minimum: 15, LineHeight: 1.4 } as const;

/** Shared unscaled typography for region, block and Markdown headings. */
export const SlideRegionHeadingType = { Size: 24, Minimum: 19, LineHeight: 1.2, MarginBottom: 14 } as const;

function cover(context: SlideLayoutContext): SlideGeometry {
    const { Frame: frame, Slide: slide, ScaleX: k } = context;
    const section = slide.Layout === 'SectionHeader';
    frame.Master = rect(72*k, 56, 1136*k, 48);
    frame.Logo = rect(72*k, 56, 200*k, 48);
    frame.Footer = rect(72*k, 666, 1136*k, 32);
    // Pagination can turn a composition into a single paragraph. Only return to
    // the compact tagline layout if that paragraph still fits at the scene size.
    const tagline = rect(76*k, 564, 960*k, 72);
    const { Size, LineHeight } = SlideCoverBodyType;
    const extended = slide.Regions.length > 1 || slide.Regions.some(region => {
        const text = String(region.MarkdownContent ?? '');
        return region.Kind !== 'rich-text' || region.BlockSpec || /[|\n]|^\s*(?:#{1,6}|[-*+]|\d+[.)])\s/.test(text) ||
            EstimateSlideTextLines(text, tagline.Width, Size) * Math.ceil(Size * LineHeight) > tagline.Height;
    });
    // Reclaim the cover's whitespace when it carries a composition rather than one tagline.
    // Two 100px frames can each accommodate a three-row table at the 14px legibility floor.
    if (extended) {
        if (section) frame.Ordinal = rect(72*k, 114, 180*k, 84);
        frame.Headline = section ? rect(72*k, 206, 1080*k, 120) : rect(72*k, 126, 1080*k, 186);
        frame.Subtitle = slide.Subtitle ? rect(76*k, 336, 1080*k, 72) : undefined;
    } else {
        if (section) frame.Ordinal = rect(72*k, 156, 180*k, 84);
        frame.Headline = section ? rect(72*k, 270, 1080*k, 132) : rect(72*k, 208, 1000*k, 186);
        frame.Subtitle = !slide.Subtitle ? undefined :
            section ? rect(76*k, 430, 920*k, 80) : rect(76*k, 416, 880*k, 72);
    }
    if (!slide.Locked) expandCoverHeadings(slide, frame, extended ? 420 : 536);
    if (context.Motif !== 'minimal') {
        frame.Decorations.push({ Kind: 'rule', Bounds: rect(76*k, extended ? 420 : 536, (section ? 140 : 96)*k, 5) });
    }
    const body = extended ? rect(76*k, 440, 1128*k, 208) : tagline;
    return place(context, grid(body, slide.Regions.length, slide.Regions.length > 2 ? 2 : 1, context.Gap, 8));
}
const labeledLayouts: readonly SlideLayoutKind[] = ['Timeline', 'Quadrant', 'Comparison', 'BentoGrid', 'TwoColumn'];

/** Only visible, non-placeholder region headings consume extra space during pagination. */
export function GetSlideRegionHeading(layout: SlideLayoutKind, region: SlideRegionSpec): string {
    if (!labeledLayouts.includes(layout) || ['image', 'quote', 'big-number', 'mj-block'].includes(region.Kind)) return '';
    const label = String(region.Visual?.Role || region.Label || '').trim();
    if (/^(?:Primary Content|Left Column|Right Column|Region \d+)$/i.test(label)) return '';
    return /^\s*(?:#{1,6}\s|:::mj-block)/.test(String(region.MarkdownContent ?? '')) ? '' : label;
}

function editorial(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, ScaleX: k } = context;
    const area = slide.Layout === 'TitleAndBody' && slide.Regions[0]?.Kind === 'rich-text' &&
        !String(slide.Regions[0].MarkdownContent ?? '').includes('|') ? { ...body, Width: 1040*k } : body;
    return place(context, grid(area, slide.Regions.length, 1, 0));
}
function columns(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, Gap: gap } = context;
    if (slide.Layout === 'TwoColumn' && slide.Regions.length === 3 && slide.Regions[2].Kind === 'mj-block') {
        // A chart added below two columns uses the whole width. Allow the two leads
        // six prose lines with bullet gaps and leave the lower two fifths for the chart.
        const top = { ...body, Height: (body.Height - gap) * 0.6 };
        const bottom = { ...body, Y: body.Y + top.Height + gap, Height: body.Height - top.Height - gap };
        return place(context, [...grid(top, 2, 2, gap), bottom]);
    }
    return place(context, grid(context.Body, context.Slide.Regions.length, 2, context.Gap),
        context.Slide.Layout === 'Comparison' ? 28 : 0);
}
function visual(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, Gap: gap } = context;
    if (slide.Regions.length < 2) return editorial(context);
    const width = body.Width - gap;
    const first = { ...body, Width: width * 0.6 };
    const second = { ...body, X: body.X + first.Width + gap, Width: width * 0.4 };
    return place(context, [first, ...grid(second, slide.Regions.length - 1, 1, 0)]);
}
function metrics(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, Gap: gap } = context;
    const n = slide.Regions.length;
    const compact = context.ScaleX < 1 && n >= 4;
    const area = compact ? body : { ...body, Y: body.Y + 16, Height: body.Height - 64 };
    return place(context, grid(area, n, compact ? 2 : Math.max(1, Math.min(n, 4)), gap, 16), compact ? 16 : 24);
}
function timeline(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, Gap: gap, Frame: frame } = context;
    const n = slide.Regions.length;
    if (!n || n > 4) return columns(context);
    const shift = Math.max(0, body.Y - 256);
    const slots = grid({ ...body, Y: 330 + shift, Height: 302 - shift }, n, n, gap);
    const centers = slots.map(slot => slot.X + slot.Width / 2);
    if (n > 1) frame.Decorations.push({ Kind: 'timeline-track', Bounds: rect(centers[0], 276 + shift, centers[n - 1] - centers[0], 4) });
    centers.forEach((x, i) => frame.Decorations.push({ Kind: 'timeline-node', Bounds: rect(x - 22, 256 + shift, 44, 44), Number: i + 1 }));
    return place(context, slots);
}
function stacked(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, Slide: slide, Gap: gap } = context;
    const bento = slide.Layout === 'BentoGrid';
    const split = bento ? 1 : 2;
    const bottom = bento ? 216 : 144;
    const first = { ...body, Height: body.Height - bottom - 24 };
    const last = { ...body, Y: body.Y + body.Height - bottom, Height: bottom };
    return place(context, [
        ...grid(first, split, split, gap),
        ...grid(last, Math.max(0, slide.Regions.length - split), bento ? 3 : 1, gap)
    ], 18);
}
/** Keep axis names consistent across editable scenes and Office shapes. */
export function ResolveSlideAxisLabels(slide: SlideSpec): { Vertical: string; Horizontal: string } {
    const labels = slide.Visual?.AxisLabels;
    return {
        Vertical: typeof labels?.Vertical === 'string' && labels.Vertical.trim() || 'Vertical axis',
        Horizontal: typeof labels?.Horizontal === 'string' && labels.Horizontal.trim() || 'Horizontal axis'
    };
}

function matrix(context: SlideLayoutContext): SlideGeometry {
    const { Body: body, ScaleX: k, Frame: frame } = context;
    const area = rect(112*k, body.Y, 1104*k, body.Height - 32);
    frame.VerticalAxis = rect(64*k, area.Y, 40*k, area.Height);
    frame.HorizontalAxis = rect(area.X, 608, area.Width, 24);
    return place(context, grid(area, Math.max(4, context.Slide.Regions.length), 2, 16*k, 16), 16);
}
function quote(context: SlideLayoutContext): SlideGeometry {
    const top = Math.max(212, context.Body.Y);
    return place(context, grid(rect(176*context.ScaleX, top, 984*context.ScaleX, 600 - top), context.Slide.Regions.length, 1, 0));
}
// Three caption lines of 20px text at 1.4 line height.
const photoCaptionHeight = 84;

/** A full-bleed caption overlays the lower scrim. Other photos share a column with the caption. */
export function ComputeImageFrames(slide: SlideSpec, bounds: SlideRect): { Image: SlideRect; Caption: SlideRect } {
    if (slide.Layout === 'FullBleedImage' && slide.Regions.length === 1) {
        return { Image: bounds, Caption: rect(bounds.Width * 0.05, 560, bounds.Width * 0.9, photoCaptionHeight) };
    }
    const height = Math.min(photoCaptionHeight, bounds.Height * 0.3);
    return {
        Image: { ...bounds, Height: (bounds.Height - height) * 0.97 },
        Caption: { ...bounds, Y: bounds.Y + bounds.Height - height, Height: height }
    };
}

function fullBleed(context: SlideLayoutContext): SlideGeometry {
    const { Frame: frame, Slide: slide, ScaleX: k } = context;
    if (slide.Regions.length !== 1 || slide.Regions[0].Kind !== 'image') return editorial(context);
    const shift = String(slide.Regions[0].MarkdownContent ?? '').trim() ? photoCaptionHeight : 0;
    frame.Headline = rect(64*k, 442 - shift, 1050*k, 104);
    frame.Subtitle = slide.Subtitle ? rect(68*k, 560 - shift, 980*k, 64) : undefined;
    return place(context, [frame.Canvas]);
}
export const LayoutRegistry = {
    Title: cover, SectionHeader: cover, TitleAndBody: editorial, TwoColumn: columns, Comparison: columns,
    KpiStrip: metrics, BigNumber: visual, LiveDataSlide: visual, ChartAndText: visual,
    Timeline: timeline, BentoGrid: stacked, Quadrant: matrix, MetricComparison: stacked,
    Quote: quote, FullBleedImage: fullBleed, Blank: editorial
} satisfies Readonly<Record<SlideLayoutKind, SlideLayoutResolver>>;

const clusters = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : undefined;

/** Estimate line boxes in logical pixels. Use word wrapping first and break overlong tokens
 * anywhere, as in the scene. Preserve explicit newlines and allow extra space for wide glyphs. */
export function EstimateSlideTextLines(text: string, width: number, size: number): number {
    const capacity = Math.max(1, width) / size;
    return String(text ?? '').split(/\r\n?|\n/).reduce((total, line) => {
        let count = 1;
        let used = 0;
        for (const word of line.trim().split(/\s+/)) {
            let advance = 0;
            // Combining marks, flags and ZWJ emoji occupy one advance per grapheme.
            const glyphs = clusters && /[^\x00-\xff]/.test(word)
                ? Array.from(clusters.segment(word), item => item.segment) : word;
            for (const glyph of glyphs) {
                if (glyph.codePointAt(0)! > 255 || /[MW@]/.test(glyph)) advance++;
                else advance += /[iIl.,:;'!]/.test(glyph) ? 0.35 : 0.65;
            }
            if (used && used + 0.35 + advance > capacity) {
                count++;
                used = 0;
            }
            const wraps = Math.max(0, Math.ceil(advance / capacity) - 1);
            count += wraps;
            used += (used ? 0.35 : 0) + advance - wraps * capacity;
        }
        return total + count;
    }, 0);
}

/** Match the headline and subtitle sizes, line heights and readability floors in the scene. */
export function SlideHeadingTypography(slide: SlideSpec) {
    const hero = slide.Layout === 'Title' || slide.Layout === 'SectionHeader';
    const bleed = slide.Layout === 'FullBleedImage' && slide.Regions.length === 1 && slide.Regions[0].Kind === 'image';
    return {
        Headline: { Size: hero ? (slide.Layout === 'Title' ? 56 : 52) : bleed ? 46 : 34,
            Minimum: hero ? (slide.Layout === 'Title' ? 44 : 42) : bleed ? 36 : 28, LineHeight: hero ? 1.08 : 1.14 },
        Subtitle: { Size: hero ? 25 : 17, Minimum: hero ? 20 : 15, LineHeight: 1.4 }
    };
}

function expandCoverHeadings(slide: SlideSpec, frame: SlideGeometry, ruleY: number) {
    const title = frame.Headline!;
    const subtitle = frame.Subtitle;
    const above = frame.Ordinal ?? frame.Master!;
    const { Headline, Subtitle } = SlideHeadingTypography(slide);
    // Preserve a gap between text, the ordinal or master, and the decorative rule.
    const gap = 8;
    const minTop = above.Y + above.Height + gap;
    const bottom = ruleY - gap;
    if (subtitle) {
        const lines = EstimateSlideTextLines(slide.Subtitle ?? '', subtitle.Width, Subtitle.Size);
        const height = Math.max(subtitle.Height, Math.ceil(lines * Subtitle.Size * Subtitle.LineHeight));
        subtitle.Height = Math.min(height, bottom - minTop - title.Height - gap);
        subtitle.Y = Math.min(subtitle.Y, bottom - subtitle.Height);
    }
    const lines = EstimateSlideTextLines(slide.Title, title.Width, Headline.Size);
    const end = subtitle ? subtitle.Y - gap : bottom;
    const height = Math.max(title.Height, Math.ceil(lines * Headline.Size * Headline.LineHeight));
    title.Height = Math.min(height, end - minTop);
    title.Y = Math.min(title.Y, end - title.Height);
}

function reserveHeadingSpace(slide: SlideSpec, frame: SlideGeometry, bodyY: number): number {
    const cover = slide.Layout === 'Title' || slide.Layout === 'SectionHeader';
    const bleed = slide.Layout === 'FullBleedImage' && slide.Regions.length === 1 && slide.Regions[0].Kind === 'image';
    if (slide.Locked || cover || bleed) return bodyY;
    // Reserve the layout's fixed lower row(s), padding, and at least one readable body line.
    const reserve = slide.Layout === 'BentoGrid' ? 216 + 24 + 36 + 28 :
        slide.Layout === 'MetricComparison' ? 144 + 24 + 36 + 28 :
        slide.Layout === 'BigNumber' ? 160 : slide.Layout === 'KpiStrip' ? 64 + 48 + 160 : slide.Layout === 'Quadrant' ? 32 + 16 + 2 * (32 + 28) :
        slide.Layout === 'Timeline' ? 74 + 28 : slide.Layout === 'Quote' ? 32 + 48 : 28;
    const available = 632 - reserve - bodyY;
    const { Headline, Subtitle } = SlideHeadingTypography(slide);
    const extra = (text: string, box: SlideRect | undefined, type: typeof Headline, minimum: boolean) => {
        if (!box || !text) return 0;
        const size = minimum && slide.Visual?.FitPolicy !== 'fixed' ? type.Minimum : type.Size;
        return Math.max(0, Math.ceil(EstimateSlideTextLines(text, box.Width, size) * size * type.LineHeight) - box.Height);
    };
    const sizes = (minimum: boolean) => [
        extra(slide.Title, frame.Headline, Headline, minimum), extra(slide.Subtitle ?? '', frame.Subtitle, Subtitle, minimum)
    ];
    let [title, subtitle] = sizes(false);
    if (title + subtitle > available) [title, subtitle] = sizes(true);
    title = Math.min(title, available);
    subtitle = Math.min(subtitle, available - title);
    if (frame.Headline) frame.Headline.Height += title;
    if (frame.Subtitle) {
        frame.Subtitle.Y += title;
        frame.Subtitle.Height += subtitle;
    }
    return bodyY + title + subtitle;
}

export function ComputeSlideGeometry(slide: SlideSpec, aspectRatio: Aspect, options: { Motif?: SlideMotif; SingleLineHeadline?: boolean } = {}): SlideGeometry {
    const { Width: width, Height: height } = GetSlideLogicalPage(aspectRatio);
    const k = width / SLIDE_LOGICAL_WIDTH_16_9;
    const blank = slide.Layout === 'Blank' && !slide.Title;
    const hero = slide.Layout === 'Title' || slide.Layout === 'SectionHeader';
    const motif = options.Motif ?? slide.Visual?.Motif ?? (hero ? 'corner-glow' : slide.Layout === 'Blank' ? 'minimal' : 'top-ribbon');
    // Estimate one 34px heading line using a half-em average advance. Never depend on host size.
    const title = String(slide.Title ?? '');
    const short = options.SingleLineHeadline ?? (!title.includes('\n') && Array.from(title).length * 17 <= 1152*k);
    const master = rect(64*k, 28, 1152*k, 32);
    const blankY = slide.Subtitle ? master.Y + master.Height + 12 + 40 : 64;
    const y = blank ? blankY : 208 - (short ? 40 : 0) - (slide.Subtitle ? 0 : 32);
    const frame: SlideGeometry = {
        Canvas: rect(0, 0, width, height), Master: master, Logo: rect(64*k, 28, 180*k, 32),
        Headline: blank ? undefined : rect(64*k, 84, 1152*k, short ? 40 : 80),
        Subtitle: slide.Subtitle ? rect(64*k, y - 40, 1152*k, 24) : undefined,
        Footer: rect(64*k, 666, 1152*k, 32), Regions: [], Decorations: []
    };
    if (motif === 'top-ribbon') frame.Decorations.push({ Kind: motif, Bounds: rect(0, 0, width, 5) });
    if (motif === 'accent-rail') frame.Decorations.push({ Kind: motif, Bounds: rect(0, 0, 10, height) });
    if (motif === 'corner-glow') frame.Decorations.push({ Kind: 'corner-accent', Bounds: rect(840*k, 0, 440*k, height) });
    if (motif !== 'minimal') frame.Decorations.push({ Kind: 'rule', Bounds: rect(64*k, 656, 1152*k, 1) });
    const top = reserveHeadingSpace(slide, frame, y);
    return LayoutRegistry[slide.Layout]({ Slide: slide, Frame: frame, Body: rect(64*k, top, 1152*k, 632-top), ScaleX: k, Gap: 24*k, Motif: motif });
}

/** Individual text frames remain independently editable in PowerPoint. */
export interface SlideMetricFrames {
    Label: SlideRect;
    Value: SlideRect;
    Delta: SlideRect;
    Narrative: SlideRect;
    ValuePx: number;
}

export function ComputeMetricFrames(layout: SlideLayoutKind, bounds: SlideRect, count: number): SlideMetricFrames {
    const focal = layout === 'BigNumber';
    const compact = bounds.Height < 240;
    const frame = (top: number, height: number) => ({ ...bounds, Y: top, Height: height });
    if (focal && bounds.Y <= 242 && bounds.Y + bounds.Height >= 632) {
        return {
            Label: frame(424,64), Value: frame(242,160), Delta: frame(506,48),
            Narrative: frame(564,68), ValuePx: 88
        };
    }
    // Compact cover cards can be only 100px tall. Reserve complete line boxes for a
    // 13px label, 30px metric, 14px padded delta and the remaining narrative.
    if (bounds.Height >= 90 && bounds.Height < 144) {
        return {
            Label: frame(bounds.Y, 16), Value: frame(bounds.Y + 16, 32), Delta: frame(bounds.Y + 48, 21),
            Narrative: frame(bounds.Y + 69, bounds.Height - 69), ValuePx: 30
        };
    }
    const row = (start: number, end: number) =>
        frame(bounds.Y + start * bounds.Height, (end - start) * bounds.Height);
    const valuePx = focal ? 88 : compact ? 40 : count >= 4 ? 56 : 64;
    if (layout === 'KpiStrip' && !compact) {
        // Offsets are from the card edge, including its 24px inset.
        // 4+ narrow cards wrap uppercase labels to 3 lines and delta pills to 2 lines; allocate full descender headroom.
        if (count >= 4) {
            return {
                Label: frame(bounds.Y, 58), Value: frame(bounds.Y + 62, 72), Delta: frame(bounds.Y + 142, 54),
                Narrative: frame(bounds.Y + 206, bounds.Height - 206), ValuePx: valuePx
            };
        }
        return {
            Label: frame(bounds.Y+4,48), Value: frame(bounds.Y+54,88), Delta: frame(bounds.Y+150,52),
            Narrative: frame(bounds.Y+214,bounds.Height-214), ValuePx: valuePx
        };
    }
    return {
        Label: focal ? row(0.42,0.58) : row(0,0.15),
        Value: focal ? row(0,0.42) : row(0.15,0.47),
        Delta: focal ? row(0.58,0.7) : row(0.48,0.63),
        Narrative: row(0.7,1), ValuePx: valuePx
    };
}
