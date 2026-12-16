import { describe, expect, it } from 'vitest';
import { BuildFixturePdf } from '@memberjunction/unit-testing';
import {
    AssessPdfOutline,
    BuildStructuredPdfText,
    NormalizeHeadingText,
    PAGE_SEPARATOR,
    ParsePdf,
    ParsePdfPages,
    type PdfOutlineEntry,
} from '../index.js';

/** A three-page handbook with a two-level outline; section 2.1 starts mid-page. */
function handbookPdf(): Uint8Array {
    return BuildFixturePdf({
        Title: 'Volunteer Handbook',
        Pages: [
            ['1. Welcome', 'Volunteers help animals recover.', 'Read this handbook before your first shift.'],
            ['2. Safety', 'Wear gloves with every animal.', '2.1 Bite Response', 'Wash a bite for five minutes.'],
            ['3. Scheduling', 'Shifts are booked a week ahead.'],
        ],
        Outline: [
            { Title: 'Welcome', PageNumber: 1, Depth: 1 },
            { Title: 'Safety', PageNumber: 2, Depth: 1 },
            { Title: 'Bite Response', PageNumber: 2, Depth: 2 },
            { Title: 'Scheduling', PageNumber: 3, Depth: 1 },
        ],
    });
}

function entry(Title: string, PageNumber: number | null, Depth = 1): PdfOutlineEntry {
    return { Title, PageNumber, Depth };
}

describe('ParsePdfPages', () => {
    it('reads each page separately and the bookmark outline with resolved pages and depth', async () => {
        const parsed = await ParsePdfPages(handbookPdf());

        expect(parsed.Pages).toBe(3);
        expect(parsed.Title).toBe('Volunteer Handbook');
        expect(parsed.PageTexts).toHaveLength(3);
        expect(parsed.PageTexts[1]).toContain('2.1 Bite Response');
        expect(parsed.PageTexts[2]).not.toContain('Bite Response');
        expect(parsed.Outline).toEqual([
            entry('Welcome', 1),
            entry('Safety', 2),
            entry('Bite Response', 2, 2),
            entry('Scheduling', 3),
        ]);
    });

    it('returns the same flat text as ParsePdf, so callers that only need text see no change', async () => {
        const bytes = handbookPdf();
        const [pages, flat] = await Promise.all([ParsePdfPages(bytes), ParsePdf(bytes)]);
        expect(pages.Text).toBe(flat.Text);
    });

    it('reports an empty outline for a PDF without bookmarks', async () => {
        const parsed = await ParsePdfPages(BuildFixturePdf({ Pages: [['Only page']] }));
        expect(parsed.Outline).toEqual([]);
        expect(parsed.PageTexts).toEqual(['Only page']);
    });

    it('keeps a blank page as an empty string so page numbers stay aligned', async () => {
        const parsed = await ParsePdfPages(BuildFixturePdf({ Pages: [['First'], [], ['Third']] }));
        expect(parsed.PageTexts).toEqual(['First', '', 'Third']);
    });
});

describe('BuildStructuredPdfText', () => {
    it('separates pages with a form feed on its own line and turns trusted bookmarks into Markdown headings', async () => {
        const structured = BuildStructuredPdfText(await ParsePdfPages(handbookPdf()));

        expect(structured.OutlineVerdict).toBe('Trusted');
        expect(structured.PageCount).toBe(3);
        expect(structured.HeadingCount).toBe(4);
        expect(structured.HeadingsMatchedInText).toBe(4);
        const pages = structured.Text.split(PAGE_SEPARATOR);
        expect(pages).toHaveLength(3);
        expect(pages[0].split('\n')[0]).toBe('# Welcome');
        expect(pages[1]).toContain('# Safety');
        expect(pages[1]).toContain('## Bite Response');
        expect(pages[1].indexOf('## Bite Response')).toBeGreaterThan(pages[1].indexOf('Wear gloves'));
        expect(pages[2].split('\n')[0]).toBe('# Scheduling');
    });

    it('inserts the heading at the top of its page when the title is not printed there', () => {
        const structured = BuildStructuredPdfText({
            PageTexts: ['Intro text', 'Body text with no heading line'],
            Outline: [entry('Introduction', 1), entry('Procedures', 2)],
        });
        expect(structured.HeadingsMatchedInText).toBe(0);
        expect(structured.Text).toBe(`# Introduction\nIntro text${PAGE_SEPARATOR}# Procedures\nBody text with no heading line`);
    });

    it('ignores an untrusted outline but still keeps the page breaks', () => {
        const structured = BuildStructuredPdfText({
            PageTexts: ['a', 'b'],
            Outline: [entry('Later', 2), entry('Earlier', 1)],
        });
        expect(structured.OutlineVerdict).toBe('NonMonotonic');
        expect(structured.HeadingCount).toBe(0);
        expect(structured.Text).toBe(`a${PAGE_SEPARATOR}b`);
    });

    it('escapes page lines that would otherwise read as headings', () => {
        const structured = BuildStructuredPdfText({ PageTexts: ['# not a heading\nbody'], Outline: [] });
        expect(structured.Text).toBe('\\# not a heading\nbody');
    });

    it('returns empty text for a PDF with no text on any page (a scan)', () => {
        expect(BuildStructuredPdfText({ PageTexts: ['', '  '], Outline: [] }).Text).toBe('');
    });

    it('caps heading depth at Markdown level six', () => {
        const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'];
        const outline = names.map((name, i) => entry(name, 1, i + 1));
        const structured = BuildStructuredPdfText({ PageTexts: ['text'], Outline: outline });
        expect(structured.Text).toContain('###### Golf');
        expect(structured.Text).not.toContain('#######');
    });

    it('inserts the heading above a prefix-matched body line instead of overwriting trailing body text', () => {
        const structured = BuildStructuredPdfText({
            PageTexts: [
                'Volunteer roles vary by site.\nOrientation is required.',
                'Shift Scheduling\nShifts open on Mondays.',
            ],
            Outline: [entry('Volunteer Roles', 1), entry('Shift Scheduling', 2)],
        });
        expect(structured.OutlineVerdict).toBe('Trusted');
        expect(structured.Text).toContain('# Volunteer Roles\nVolunteer roles vary by site.');
        expect(structured.Text).toContain('Orientation is required.');
        // Exact match on page 2 still replaces the printed heading cleanly without duplicating it
        expect(structured.Text).toContain('# Shift Scheduling\nShifts open on Mondays.');
        expect(structured.Text).not.toContain('# Shift Scheduling\nShift Scheduling');
    });
});

describe('AssessPdfOutline', () => {
    it('trusts real section titles in page order, allowing several on one page', () => {
        const verdict = AssessPdfOutline([entry('A', 1), entry('B', 1), entry('C', 2)], 2);
        expect(verdict.Verdict).toBe('Trusted');
    });

    it('reports None for no outline and TooFewEntries for a single usable bookmark', () => {
        expect(AssessPdfOutline([], 3).Verdict).toBe('None');
        expect(AssessPdfOutline([entry('Title', 1), entry('Broken', null)], 3).Verdict).toBe('TooFewEntries');
    });

    it('drops bookmarks pointing outside the document before judging', () => {
        const verdict = AssessPdfOutline([entry('A', 1), entry('B', 9), entry('C', 2)], 2);
        expect(verdict.Entries.map((e) => e.Title)).toEqual(['A', 'C']);
        expect(verdict.Verdict).toBe('Trusted');
    });

    it('rejects an outline of page labels', () => {
        expect(AssessPdfOutline([entry('Page 1', 1), entry('Page 2', 2), entry('Intro', 2)], 2).Verdict).toBe('GenericTitles');
    });

    it('rejects an enumeration but keeps numbered chapters', () => {
        const slides = [1, 2, 3, 4].map((n) => entry(`Slide ${n}`, n));
        expect(AssessPdfOutline(slides, 4).Verdict).toBe('Enumeration');
        const chapters = [1, 2, 3, 4].map((n) => entry(`Chapter ${n}`, n));
        expect(AssessPdfOutline(chapters, 4).Verdict).toBe('Trusted');
    });
});

describe('NormalizeHeadingText', () => {
    it('removes section numbering and punctuation so a printed heading matches its bookmark', () => {
        expect(NormalizeHeadingText('2.1 Bite Response:')).toBe('bite response');
        expect(NormalizeHeadingText('IV. Release Criteria')).toBe('release criteria');
    });

    it('does not mistake an ordinary word for a roman numeral', () => {
        expect(NormalizeHeadingText('Did the release happen')).toBe('did the release happen');
    });
});
