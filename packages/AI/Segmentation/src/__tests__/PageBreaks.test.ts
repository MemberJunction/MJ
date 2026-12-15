import { describe, it, expect } from 'vitest';
import '../index';
import {
    CountLeadingPageBreaks,
    DetectTextStructure,
    SplitSegmentAtPageBreaks,
    SplitSegmentsAtPageBreaks,
    SplitTextIntoPages,
} from '../generic/PageBreaks';
import { StructuralTextSegmenter } from '../generic/StructuralTextSegmenter';
import { FixedWindowSegmenter } from '../generic/FixedWindowSegmenter';
import type { RawSegment } from '../generic/Segmentation.types';

/** Pages joined the way the PDF extractor joins them: the form feed on its own line. */
const pages = (...texts: string[]): string => texts.join('\n\f\n');

describe('DetectTextStructure', () => {
    it('finds Markdown headings, HTML headings and page breaks independently', () => {
        expect(DetectTextStructure('# Title\nbody')).toEqual({ HasMarkdownHeadings: true, HasHtmlHeadings: false, HasPageBreaks: false });
        expect(DetectTextStructure('<h2>Title</h2>')).toMatchObject({ HasHtmlHeadings: true, HasMarkdownHeadings: false });
        expect(DetectTextStructure(pages('a', 'b'))).toMatchObject({ HasPageBreaks: true, HasMarkdownHeadings: false });
    });

    it('does not treat a hashtag or an escaped hash as a heading', () => {
        expect(DetectTextStructure('#hashtag\n\\# escaped').HasMarkdownHeadings).toBe(false);
    });
});

describe('CountLeadingPageBreaks and SplitTextIntoPages', () => {
    it('counts the breaks a trim would remove, so blank leading pages keep page numbers aligned', () => {
        expect(CountLeadingPageBreaks(`\n\f\n\f\nfirst text`)).toBe(2);
        expect(CountLeadingPageBreaks('text\f')).toBe(0);
    });

    it('numbers pages from the first page number and drops blank pages', () => {
        expect(SplitTextIntoPages(pages('one', '', 'three'), 3)).toEqual([
            { PageNumber: 3, Text: 'one' },
            { PageNumber: 5, Text: 'three' },
        ]);
    });
});

describe('SplitSegmentAtPageBreaks', () => {
    const source = pages('alpha body', 'beta body', 'gamma body');

    it('splits a segment that crosses pages into one piece per page with offsets into the source', () => {
        const segment: RawSegment = { Modality: 'text', Text: source, StartOffset: 0, EndOffset: source.length, Title: 'All' };
        const pieces = SplitSegmentAtPageBreaks(segment, source);
        expect(pieces.map((p) => [p.PageNumber, p.Text, p.Title])).toEqual([
            [1, 'alpha body', 'All'],
            [2, 'beta body', 'All'],
            [3, 'gamma body', 'All'],
        ]);
        expect(source.slice(pieces[1].StartOffset, pieces[1].EndOffset).trim()).toBe('beta body');
    });

    it('starts numbering at the page where the segment begins', () => {
        const start = source.indexOf('beta');
        const segment: RawSegment = { Modality: 'text', Text: 'beta body', StartOffset: start, EndOffset: start + 9 };
        expect(SplitSegmentAtPageBreaks(segment, source, 10)).toEqual([{ ...segment, PageNumber: 11 }]);
    });

    it('skips blank pages but still advances the page number', () => {
        const text = pages('one', '', 'three');
        const pieces = SplitSegmentAtPageBreaks({ Modality: 'text', Text: text, StartOffset: 0, EndOffset: text.length }, text);
        expect(pieces.map((p) => [p.PageNumber, p.Text])).toEqual([[1, 'one'], [3, 'three']]);
    });

    it('skips blank pages without double-counting leading page breaks', () => {
        const text = `\n\f\n\f${pages('one', '', 'three')}`;
        const pieces = SplitSegmentAtPageBreaks({ Modality: 'text', Text: text, StartOffset: 0, EndOffset: text.length }, text);
        expect(pieces.map((p) => [p.PageNumber, p.Text])).toEqual([[3, 'one'], [5, 'three']]);
        expect(text.slice(pieces[1].StartOffset, pieces[1].EndOffset).trim()).toBe('three');
    });

    it('leaves a segment that already has a page number alone, and strips breaks from one it cannot place', () => {
        const placed: RawSegment = { Modality: 'text', Text: 'x', PageNumber: 4 };
        expect(SplitSegmentAtPageBreaks(placed, 'x')).toEqual([placed]);
        expect(SplitSegmentAtPageBreaks({ Modality: 'text', Text: 'a\fb' }, 'a\fb')).toEqual([{ Modality: 'text', Text: 'a\nb' }]);
    });
});

describe('SplitSegmentsAtPageBreaks', () => {
    it('re-points children at the first piece of their parent', () => {
        const text = pages('# Parent\nfirst page', 'still parent\n## Child\nchild body');
        const childAt = text.indexOf('## Child');
        const raw: RawSegment[] = [
            { Modality: 'text', Text: text.slice(0, childAt).trim(), StartOffset: 0, EndOffset: childAt, Title: 'Parent' },
            { Modality: 'text', Text: text.slice(childAt), StartOffset: childAt, EndOffset: text.length, Title: 'Child', ParentIndex: 0 },
        ];
        const out = SplitSegmentsAtPageBreaks(raw, text);
        expect(out.map((s) => [s.Title, s.PageNumber, s.ParentIndex])).toEqual([
            ['Parent', 1, undefined],
            ['Parent', 2, undefined],
            ['Child', 2, 0],
        ]);
    });
});

describe('page-aware segmentation through BaseSegmenter', () => {
    it('gives StructuralText sections exact page numbers and never lets a chunk cross a page', async () => {
        const text = pages('# Intake\nWeigh every animal.', 'Record the weight.\n## Triage\nStabilize first.', '# Release\nRelease at dawn.');
        const result = await new StructuralTextSegmenter().Segment({ Text: text });
        expect(result.Success).toBe(true);
        expect(result.Segments.map((s) => [s.Title, s.PageNumber])).toEqual([
            ['Intake', 1],
            ['Intake', 2],
            ['Triage', 2],
            ['Release', 3],
        ]);
        expect(result.Segments.every((s) => !(s.Text ?? '').includes('\f'))).toBe(true);
        const triage = result.Segments.find((s) => s.Title === 'Triage');
        expect(triage?.ParentSequence).toBe(0);
    });

    it('honours FirstPageNumber, for text whose leading blank pages were trimmed away', async () => {
        const result = await new StructuralTextSegmenter().Segment({ Text: pages('# A\nbody', '# B\nbody'), FirstPageNumber: 3 });
        expect(result.Segments.map((s) => s.PageNumber)).toEqual([3, 4]);
    });

    it('applies to FixedWindow too', async () => {
        const text = pages('first page words', 'second page words');
        const result = await new FixedWindowSegmenter().Segment({ Text: text });
        expect(result.Segments.map((s) => [s.PageNumber, s.Text])).toEqual([[1, 'first page words'], [2, 'second page words']]);
    });

    it('does not merge undersized pieces across a page break', async () => {
        const text = pages('# A\nshort', 'tiny');
        const result = await new StructuralTextSegmenter().Segment({ Text: text, Options: { MinSegmentTokens: 50 } });
        expect(result.Segments.map((s) => s.PageNumber)).toEqual([1, 2]);
    });

    it('leaves text without page breaks exactly as before (no page numbers)', async () => {
        const result = await new StructuralTextSegmenter().Segment({ Text: '# A\nbody\n# B\nbody' });
        expect(result.Segments.every((s) => s.PageNumber === undefined)).toBe(true);
    });
});
