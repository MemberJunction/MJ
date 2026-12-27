import { PlanSlideTextFit, SlideBodyFontSize } from './slide-text-fit.js';
import { ResolveSlideTokens } from './slide-visual-tokens.js';
import { RegisterOutputPage } from './slide-block-occurrences.js';
import { DocumentBlockColumnLabel, ParseDocumentBlocks, ResolveDocumentBlockTitle, SerializeDocumentBlock, type DocumentBlockSpec } from '../docs/document-blocks.js';
import { HasSlideChartConfiguration } from './slide-chart-model.js';
import { VerifyAndProjectFrozenBlockForExport, type FrozenBlockExportVerificationOptions, type SlideDeckSpec, type SlideRegionSpec, type SlideSpec, type StandaloneHtmlDeckOptions } from './slide-deck-engine.js';
import { EstimateSlideTextLines as lines, ComputeImageFrames, ComputeMetricFrames, ComputeSlideGeometry, GetSlideRegionHeading, SlideRegionHeadingType, type SlideRect } from './slide-geometry.js';
import { ParseSlidePaginationBlocks, SerializeSlideTableRow, type SlideMarkdownNode } from './slide-markdown.js';

interface Piece {
    Source: string;
    Height: number;
    Bullet?: boolean;
    Heading?: boolean;
    /** Shared by one table only. Distinct tables can have identical headings. */
    Header?: { Source: string; Height: number };
}

// Corresponds to 14px at 1.25 line spacing, 6px padding per side and a 1–2px rule.
const tableLine = Math.ceil(14 * 1.25);
const tablePadding = 2 * 6 + 2;
const proseGap = 13; // .65em between sibling paragraphs at 20px

/** Match the scene and native table row budgets, including wrapped cells. */
export function EstimateSlideTableRowHeight(cells: string[], width: number): number {
    const cellWidth = width / Math.max(1, cells.length) - 20;
    return tablePadding + tableLine * Math.max(1, ...cells.map(cell => lines(cell, cellWidth, 14)));
}

function tablePieces(node: Extract<SlideMarkdownNode, { Type: 'table' }>, width: number): Piece[] {
    const header = SerializeSlideTableRow(node.Header) + '\n| ' + node.Header.map(() => '---').join(' | ') + ' |';
    const height = (row: typeof node.Header) => EstimateSlideTableRowHeight(
        row.map(cell => cell.map(run => run.Text).join('')), width);
    const heading = { Source: header, Height: height(node.Header) };
    if (!node.Rows.length) return [heading];
    return node.Rows.map(row => ({ Header: heading, Source: SerializeSlideTableRow(row), Height: height(row) }));
}

function headingHeight(title: string, width: number): number {
    const { Size, LineHeight, MarginBottom } = SlideRegionHeadingType;
    return Math.ceil(lines(title, width, Size) * Size * LineHeight) + MarginBottom;
}

function textPieces(source: string, frame: SlideRect, font: number, visible?: string): Piece[] {
    const text = source.trim();
    if (!text) return [];
    const bullet = /^\s*(?:[-+*]|\d+[.)])\s+/.test(text);
    const heading = /^#{1,6}\s/.test(text);
    const width = frame.Width - (bullet ? 36 : 0);
    const height = (value: string) => heading
        ? headingHeight(value.replace(/^#{1,6}\s+/, ''), width)
        : lines(value, width, font) * Math.ceil(font * 1.4) + (bullet ? Math.ceil(font * 0.4) : 0);
    const measured = height(visible || text);
    if (measured <= frame.Height) return [{ Source: text, Height: measured, Bullet: bullet, Heading: heading }];
    // A single long paragraph can exceed a complete slide. Prefer sentence ends, then word boundaries.
    const parts = text.split(/(?<=[.!?])(?=\s)|(?<=\n)/u);
    const pieces: Piece[] = [];
    let buffer = '';
    for (const part of parts) {
        const fragments = height(part) > frame.Height ? part.match(/\S+\s*|\s+/gu) ?? [part] : [part];
        for (const fragment of fragments) {
            if (height(fragment.trim()) > frame.Height) {
                throw new Error('A word or link cannot fit at readable size. Widen the region or add a line break.');
            }
            if (buffer && height(buffer + fragment) > frame.Height) {
                pieces.push({ Source: buffer.trim(), Height: height(buffer), Bullet: bullet });
                buffer = '';
            }
            buffer += fragment;
        }
    }
    if (buffer.trim()) pieces.push({ Source: buffer.trim(), Height: height(buffer), Bullet: bullet });
    return pieces;
}

function codePieces(text: string, language: string, frame: SlideRect, font: number): Piece[] {
    // Re-open the fence after a page break. Choose a delimiter longer than any
    // embedded run so even literal examples of fenced blocks stay inert.
    const fence = '~'.repeat(Math.max(3, ...Array.from(text.matchAll(/~+/g), match => match[0].length + 1)));
    const pieces: Piece[] = [];
    const buffer: string[] = [];
    let height = 0;
    const flush = () => {
        pieces.push({ Source: [fence + language, ...buffer, fence].join('\n'), Height: height });
        height = 0;
        buffer.length = 0;
    };
    for (const line of text.split('\n')) {
        const cost = lines(line, frame.Width - 8, font) * Math.ceil(font * 1.4);
        if (cost > frame.Height) throw new Error('A code line cannot fit. Widen the region or split the line.');
        if (height + cost > frame.Height) flush();
        buffer.push(line);
        height += cost;
    }
    flush();
    return pieces;
}

function prosePieces(source: string, frame: SlideRect, font: number) {
    return ParseSlidePaginationBlocks(source).flatMap(block => {
        switch (block.Type) {
            case 'table': return tablePieces(block, frame.Width);
            case 'code': return codePieces(block.Text, block.Language, frame, font);
            case 'text': return textPieces(block.Source, frame, font, block.Visible);
        }
    });
}

function blockPiece(slide: SlideSpec, region: SlideRegionSpec, block: DocumentBlockSpec,
    frame: SlideRect, options?: FrozenBlockExportVerificationOptions): Piece[] {
    const snapshot = VerifyAndProjectFrozenBlockForExport(slide, region, block, options).Snapshot;
    const source = SerializeDocumentBlock(block);
    if (!snapshot?.Columns.length) return [{ Source: source, Height: 56 }];
    if (HasSlideChartConfiguration({ ...block, FrozenSnapshot: snapshot })) {
        return [{ Source: source, Height: Math.min(frame.Height, 320) }];
    }
    // Materialize *only* the viewer's projected rows for a static continuation table.
    // Never slice a signed payload and then treat the changed payload as verified.
    const cell = (text: string) => [{ Text: text.replace(/[\r\n]+/g, ' ') }];
    const pieces = tablePieces({
        Type: 'table',
        Header: snapshot.Columns.map(column => cell(DocumentBlockColumnLabel(column))),
        Rows: snapshot.Rows.map(item => snapshot.Columns.map(column => cell(String(item[column.Name] ?? ''))))
    }, frame.Width);
    const title = ResolveDocumentBlockTitle(block, region.Label).replace(/[\r\n]+/g, ' ');
    const titleHeight = headingHeight(title, frame.Width);
    const height = titleHeight + (pieces[0]?.Header?.Height ?? 0) + pieces.reduce((sum, part) => sum + part.Height, 0);
    if (height <= frame.Height && !region.MarkdownContent.replace(source, '').trim()) {
        return [{ Source: source, Height: height }];
    }
    return [{ Source: '### ' + title, Height: titleHeight }, ...pieces];
}

function regionPieces(slide: SlideSpec, region: SlideRegionSpec, frame: SlideRect, options?: FrozenBlockExportVerificationOptions) {
    const font = SlideBodyFontSize(slide, region);
    const segments = ParseDocumentBlocks(region.MarkdownContent);
    let matched = false;
    const pieces = segments.flatMap(segment => {
        if (!segment.BlockSpec) return prosePieces(segment.RawText, frame, font);
        const mirror = !matched && region.BlockSpec?.BlockID === segment.BlockSpec.BlockID;
        if (mirror) matched = true;
        return blockPiece(slide, region, mirror ? region.BlockSpec! : segment.BlockSpec, frame, options);
    });
    if (!matched && region.BlockSpec) pieces.unshift(...blockPiece(slide, region, region.BlockSpec, frame, options));
    return pieces;
}

function paginate(pieces: Piece[], frame: SlideRect, region: SlideRegionSpec): string[] {
    const pages: string[] = [];
    let used = 0;
    let header: Piece['Header'];
    let prevBullet = false;
    let prevHeading = false;
    let source = '';
    for (const part of pieces) {
        if (part.Header && part.Height + (part.Header?.Height ?? 0) > frame.Height) {
            throw new Error(`A table row and header cannot fit in region "${region.RegionID}". Widen the region or divide the row.`);
        }
        const sameTable = part.Header && part.Header === header;
        const sameList = Boolean(part.Bullet && prevBullet);
        // Heading height already includes its bottom margin, which collapses with the next sibling's top margin in CSS.
        const gap = source && !sameTable && !sameList && !prevHeading ? proseGap : 0;
        const cost = part.Height + (sameTable ? 0 : (part.Header?.Height ?? 0) + gap);
        if (source && used + cost > frame.Height) {
            pages.push(source);
            source = '';
            used = 0;
            header = undefined;
            prevBullet = false;
            prevHeading = false;
        }
        const continuation = part.Header && part.Header === header;
        const listContinuation = Boolean(part.Bullet && prevBullet);
        const afterHeading = prevHeading;
        if (!continuation && source) {
            source += listContinuation ? '\n' : '\n\n';
            if (!listContinuation && !afterHeading) used += proseGap;
        }
        if (part.Header && !continuation) {
            source += part.Header.Source;
            used += part.Header?.Height ?? 0;
        }
        source += (part.Header ? '\n' : '') + part.Source;
        used += part.Height;
        header = part.Header;
        prevBullet = Boolean(part.Bullet);
        prevHeading = Boolean(part.Heading);
    }
    if (source) pages.push(source);
    return pages;
}

function pageRegion(slide: SlideSpec, region: SlideRegionSpec, bounds: SlideRect, options?: FrozenBlockExportVerificationOptions) {
    let frame = bounds;
    if (region.Kind === 'big-number') frame = ComputeMetricFrames(slide.Layout, bounds, slide.Regions.length).Narrative;
    if (region.Kind === 'image') frame = ComputeImageFrames(slide, bounds).Caption;
    const label = GetSlideRegionHeading(slide.Layout, region);
    if (label) frame = { ...frame, Height: frame.Height - headingHeight(label, frame.Width) };
    if (region.Kind === 'quote' && region.QuoteAttribution) {
        const required = (slide.Layout === 'Quote' ? 32 : 12) + 27 * lines('— ' + region.QuoteAttribution, frame.Width, 19);
        const firstLine = region.MarkdownContent?.trim() ? (slide.Layout === 'Quote' ? 56 : 28) : 0;
        if (required + firstLine > frame.Height) {
            throw new Error(`Quote attribution cannot fit in region "${region.RegionID}". Shorten the attribution or enlarge the region.`);
        }
        frame = { ...frame, Height: frame.Height - required };
    }
    if (slide.Layout === 'TitleAndBody' && region.Kind === 'callout') {
        frame = { ...frame, Height: frame.Height - 36, Width: frame.Width - 36 };
    }
    const pieces = regionPieces(slide, region, frame, options);
    if (pieces.some(piece => piece.Height > frame.Height && !piece.Header)) {
        throw new Error(`Content cannot fit in slide "${slide.Title}", region "${region.RegionID}". Enlarge the region or split the content.`);
    }
    const pages = paginate(pieces, frame, region);
    if (pages.length <= 1) return [region];
    return pages.map(MarkdownContent => ({
        ...region, MarkdownContent, BlockSpec: undefined,
        Kind: region.Kind === 'mj-block' ? 'rich-text' as const : region.Kind
    }));
}

function checkTextFrames(slide: SlideSpec, deck: SlideDeckSpec, options?: StandaloneHtmlDeckOptions) {
    const geometry = ComputeSlideGeometry(slide, deck.AspectRatio);
    const tokens = ResolveSlideTokens(slide, deck.Theme, deck.Master, options);
    const fit = PlanSlideTextFit(slide, deck, geometry, !!tokens.LogoSource, options?.PresentationDateLabel);
    if (fit.Overflow) {
        throw new Error(`Slide "${slide.SlideID}" ${fit.Overflow} cannot fit at readable size. Shorten the text or choose a roomier layout.`);
    }
    return geometry;
}

function expandSlide(slide: SlideSpec, deck: SlideDeckSpec, options?: StandaloneHtmlDeckOptions) {
    checkTextFrames(slide, deck, options);
    // Budget for the widest continuation suffix. Recompute when another digit is needed,
    // since the suffix itself can consume another line and reduce the available body height.
    let anticipated = 1;
    let regions: SlideRegionSpec[][];
    let count: number;
    do {
        const longest = anticipated === 1 ? slide : { ...slide, Title: `${slide.Title} (cont. ${anticipated}/${anticipated})` };
        const geometry = ComputeSlideGeometry(longest, deck.AspectRatio, anticipated > 1 ? { SingleLineHeadline: false } : {});
        regions = slide.Regions.map((region, index) => pageRegion(slide, region, geometry.Regions[index].ContentBounds, options));
        count = Math.max(1, ...regions.map(parts => parts.length));
        if (count <= anticipated || (anticipated > 1 && String(count).length === String(anticipated).length)) break;
        anticipated = count;
    } while (true);
    if (count === 1) return [slide];
    return Array.from({ length: count }, (_, page) => ({
        ...slide,
        SlideID: page ? `${slide.SlideID}-cont-${page + 1}` : slide.SlideID,
        Title: page ? `${slide.Title} (cont. ${page + 1}/${count})` : slide.Title,
        SpeakerNotes: page ? '' : slide.SpeakerNotes,
        Regions: regions.map((parts, index) => parts[page] ?? {
            RegionID: slide.Regions[index].RegionID, Label: '', Kind: 'rich-text' as const, MarkdownContent: ''
        })
    }));
}

/** Output-only pagination. Authored locks, IDs, notes and the original deck remain untouched. */
export function ExpandSlidesForOverflowSafeOutput(deck: SlideDeckSpec, options?: StandaloneHtmlDeckOptions): SlideDeckSpec {
    const ids = new Set(deck.Slides.map(s => s.SlideID.toLowerCase()));
    const slides: SlideSpec[] = [];
    for (const slide of deck.Slides) {
        const pages = slide.Hidden && !options?.IncludeHiddenSlides ? [slide] : expandSlide(slide, deck, options);
        pages.forEach((part, index) => {
            const page = { ...part, SlideNumber: slides.length + 1 };
            if (index) {
                let suffix = 1;
                while (ids.has(page.SlideID.toLowerCase())) page.SlideID = `${part.SlideID}-${suffix++}`;
                ids.add(page.SlideID.toLowerCase());
            }
            RegisterOutputPage(page, slide);
            slides.push(page);
        });
    }
    const expanded = { ...deck, Slides: slides };
    for (const page of slides) {
        if (page.Hidden && !options?.IncludeHiddenSlides) continue;
        const geometry = checkTextFrames(page, expanded, options);
        // Content-sensitive layouts can change after splitting. Recheck the actual
        // final frames, including the first page and its now-shorter body.
        page.Regions.forEach((region, index) => {
            if (pageRegion(page, region, geometry.Regions[index].ContentBounds, options).length > 1) {
                throw new Error(`Content cannot fit in slide "${page.Title}", region "${region.RegionID}" after pagination.`);
            }
        });
    }
    return expanded;
}
