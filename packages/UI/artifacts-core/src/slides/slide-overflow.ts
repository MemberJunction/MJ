import { RegisterOutputPage } from './slide-block-occurrences.js';
import { ParseDocumentBlocks, SerializeDocumentBlock, type DocumentBlockSpec } from '../docs/document-blocks.js';
import { EscapeMarkdownTableCell } from '../office/office-zip-util.js';
import { HasSlideChartConfiguration } from './slide-chart-model.js';
import { VerifyAndProjectFrozenBlockForExport, type FrozenBlockExportVerificationOptions, type SlideDeckSpec, type SlideRegionSpec, type SlideSpec } from './slide-deck-engine.js';
import { ComputeImageFrames, ComputeMetricFrames, ComputeSlideGeometry, GetSlideRegionHeading, type SlideRect } from './slide-geometry.js';
import { GetSlideMarkdownBreaks, ParseSlideMarkdown } from './slide-markdown.js';

interface Piece {
    Source: string;
    Height: number;
    Header?: string;
    HeaderHeight?: number;
}

// Corresponds to 14px at 1.25 line spacing, 6px padding per side and a 1–2px rule.
const tableLine = Math.ceil(14 * 1.25);
const tablePadding = 2 * 6 + 2;
const proseGap = 13; // .65em between sibling paragraphs at 20px

function lines(text: string, width: number, size: number) {
    // Reserve a full em for wide Unicode glyphs and 0.65em for Latin prose.
    return text.split('\n').reduce((sum, line) => {
        const length = Array.from(line).reduce((w, c) => w + (c.codePointAt(0)! > 255 ? 1 : 0.65), 0);
        return sum + Math.max(1, Math.ceil(length * size / Math.max(1, width)));
    }, 0);
}

/** Match the scene and native table row budgets, including wrapped cells. */
export function EstimateSlideTableRowHeight(cells: string[], width: number): number {
    const cellWidth = width / Math.max(1, cells.length) - 20;
    return tablePadding + tableLine * Math.max(1, ...cells.map(cell => lines(cell, cellWidth, 14)));
}

function tablePieces(source: string, width: number): Piece[] | undefined {
    if (!source.includes('|')) return;
    const [node] = ParseSlideMarkdown(source);
    if (node?.Type !== 'table') return;
    const raw = source.trim().split(/\r?\n/);
    if (raw.length !== node.Rows.length + 2) return;
    const header = raw.slice(0, 2).join('\n');
    const height = (row: typeof node.Header) => EstimateSlideTableRowHeight(
        row.map(cell => cell.map(run => run.Text).join('')), width);
    const headerHeight = height(node.Header);
    if (!node.Rows.length) return [{ Source: header, Height: headerHeight }];
    return node.Rows.map((row, i) => ({
        Header: header, HeaderHeight: headerHeight, Source: raw[i + 2], Height: height(row)
    }));
}

function textPieces(source: string, frame: SlideRect, font: number): Piece[] {
    const text = source.trim();
    if (!text) return [];
    const table = tablePieces(text, frame.Width);
    if (table) return table;
    const bullet = /^\s*(?:[-+*]|\d+[.)])\s+/.test(text);
    const heading = /^#{1,6}\s/.test(text);
    const width = frame.Width - (bullet ? 36 : 0);
    const size = heading ? 24 : font;
    const line = Math.ceil(size * 1.4);
    const spacing = bullet ? 12 : heading ? 14 : 0;
    const height = (value: string) => lines(value, width, size) * line + spacing;
    if (height(text) <= frame.Height) return [{ Source: text, Height: height(text) }];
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
                pieces.push({ Source: buffer.trim(), Height: height(buffer) });
                buffer = '';
            }
            buffer += fragment;
        }
    }
    if (buffer.trim()) pieces.push({ Source: buffer.trim(), Height: height(buffer) });
    return pieces;
}

function prosePieces(source: string, frame: SlideRect, font: number) {
    const breaks = [0, ...GetSlideMarkdownBreaks(source), source.length];
    return breaks.slice(1).flatMap((end, i) => textPieces(source.slice(breaks[i], end), frame, font));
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
    const row = (cells: string[]) => '| ' + cells.map(cell =>
        EscapeMarkdownTableCell(cell.replace(/[\r\n]+/g, ' ')).replace(/([*_`~<>[\]])/g, '\\$1')).join(' | ') + ' |';
    const table = [row(snapshot.Columns.map(c => c.DisplayName || c.Name)), row(snapshot.Columns.map(() => '---')),
        ...snapshot.Rows.map(item => row(snapshot.Columns.map(c => String(item[c.Name] ?? ''))))].join('\n');
    const pieces = tablePieces(table, frame.Width);
    if (!pieces) throw new Error(`Cannot paginate table in region ${region.RegionID}. Check the column headings.`);
    const height = 43 + (pieces[0]?.HeaderHeight ?? 0) + pieces.reduce((sum, part) => sum + part.Height, 0);
    if (height <= frame.Height && !region.MarkdownContent.replace(source, '').trim()) {
        return [{ Source: source, Height: height }];
    }
    const title = block.Title || region.Label || block.Kind;
    return [{ Source: '### ' + title.replace(/[\r\n]+/g, ' '), Height: 43 }, ...pieces];
}

function regionPieces(slide: SlideSpec, region: SlideRegionSpec, frame: SlideRect, options?: FrozenBlockExportVerificationOptions) {
    const font = slide.Layout === 'Quote' ? 40 : region.Kind === 'big-number' || slide.Layout === 'Title' ||
        slide.Layout === 'SectionHeader' ? 17 : 20;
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
    let header: string | undefined;
    let source = '';
    for (const part of pieces) {
        if (part.Header && part.Height + (part.HeaderHeight ?? 0) > frame.Height) {
            throw new Error(`A table row and header cannot fit in region "${region.RegionID}". Widen the region or divide the row.`);
        }
        const sameTable = part.Header && part.Header === header;
        const cost = part.Height + (sameTable ? 0 : (part.HeaderHeight ?? 0) + (source ? proseGap : 0));
        if (source && used + cost > frame.Height) {
            pages.push(source);
            source = '';
            used = 0;
            header = undefined;
        }
        const continuation = part.Header && part.Header === header;
        if (!continuation && source) { source += '\n\n'; used += proseGap; }
        if (part.Header && !continuation) {
            source += part.Header;
            used += part.HeaderHeight ?? 0;
        }
        source += (part.Header ? '\n' : '') + part.Source;
        used += part.Height;
        header = part.Header;
    }
    if (source) pages.push(source);
    return pages;
}

function pageRegion(slide: SlideSpec, region: SlideRegionSpec, bounds: SlideRect, options?: FrozenBlockExportVerificationOptions) {
    let frame = bounds;
    if (region.Kind === 'big-number') frame = ComputeMetricFrames(slide.Layout, bounds, slide.Regions.length).Narrative;
    if (region.Kind === 'image') frame = ComputeImageFrames(slide, bounds).Caption;
    const label = GetSlideRegionHeading(slide.Layout, region);
    if (label) frame = { ...frame, Height: frame.Height - 14 - 29 * lines(label, frame.Width, 24) };
    if (region.Kind === 'quote' && region.QuoteAttribution) {
        frame = { ...frame, Height: frame.Height - (slide.Layout === 'Quote' ? 32 : 12) - 27 * lines(region.QuoteAttribution, frame.Width, 19) };
    }
    if (region.Kind === 'callout') frame = { ...frame, Height: frame.Height - 36, Width: frame.Width - 36 };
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

function expandSlide(slide: SlideSpec, deck: SlideDeckSpec, options?: FrozenBlockExportVerificationOptions) {
    const geometry = ComputeSlideGeometry(slide, deck.AspectRatio, { SingleLineHeadline: false });
    const regions = slide.Regions.map((region, index) => pageRegion(slide, region, geometry.Regions[index].ContentBounds, options));
    const count = Math.max(1, ...regions.map(parts => parts.length));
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
export function ExpandSlidesForOverflowSafeOutput(deck: SlideDeckSpec, options?: FrozenBlockExportVerificationOptions & { IncludeHiddenSlides?: boolean }): SlideDeckSpec {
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
    return { ...deck, Slides: slides };
}
