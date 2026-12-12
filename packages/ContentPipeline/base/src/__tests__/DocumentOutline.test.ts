import { describe, expect, it } from 'vitest';
import {
    BuildDocumentOutline,
    BuildHeadingPaths,
    FindOutlineSection,
    SectionChunkIDs,
    type OutlineChunkRow,
} from '../outline/DocumentOutline.js';

/** A chunk row; IDs are UUID-shaped so the UUID collections treat them as IDs. */
function chunk(n: number, title: string | null, parent: number | null, page: number | null, text?: string, description?: string): OutlineChunkRow {
    return {
        ID: id(n),
        Sequence: n,
        SegmentTitle: title,
        ParentChunkID: parent === null ? null : id(parent),
        PageNumber: page,
        Description: description ?? null,
        ...(text !== undefined ? { Text: text } : {}),
    };
}

function id(n: number): string {
    return `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
}

/**
 * A handbook: Welcome (pages 1-2, split across the page), Safety (page 2) with subsection Bite Response
 * (pages 2-3), then Scheduling (page 3).
 */
const HANDBOOK: OutlineChunkRow[] = [
    chunk(0, 'Welcome', null, 1, '# Welcome\nRead this first.', 'How to use the handbook.'),
    chunk(1, 'Welcome', null, 2, 'More welcome text.'),
    chunk(2, 'Safety', null, 2, '# Safety\nWear gloves.'),
    chunk(3, 'Bite Response', 2, 2, '## Bite Response\nWash the bite.'),
    chunk(4, 'Bite Response', 2, 3, 'Report it the same day.'),
    chunk(5, 'Scheduling', null, 3, '# Scheduling\nBook a week ahead.'),
];

describe('BuildDocumentOutline', () => {
    it('merges a section split across chunks back into one section and nests subsections', () => {
        const outline = BuildDocumentOutline(HANDBOOK);
        expect(outline.Sections.map((s) => [s.Number, s.Title, s.Depth, s.ChunkIDs.length])).toEqual([
            [1, 'Welcome', 0, 2],
            [2, 'Safety', 0, 1],
            [3, 'Bite Response', 1, 2],
            [4, 'Scheduling', 0, 1],
        ]);
        expect(outline.Roots.map((s) => s.Title)).toEqual(['Welcome', 'Safety', 'Scheduling']);
        expect(outline.Roots[1].Children.map((s) => s.Title)).toEqual(['Bite Response']);
        expect(outline.ChunkCount).toBe(6);
        expect(outline.PageCount).toBe(3);
        expect(outline.HasHeadings).toBe(true);
    });

    it('gives each section a page range that covers its subsections', () => {
        const pages = BuildDocumentOutline(HANDBOOK).Sections.map((s) => [s.Title, s.StartPage, s.EndPage]);
        expect(pages).toEqual([
            ['Welcome', 1, 2],
            ['Safety', 2, 3],
            ['Bite Response', 2, 3],
            ['Scheduling', 3, 3],
        ]);
    });

    it('builds heading paths from the top of the document down', () => {
        const outline = BuildDocumentOutline(HANDBOOK);
        expect(outline.Sections[2].HeadingPath).toBe('Safety > Bite Response');
        expect(outline.Sections[2].ParentSectionID).toBe(id(2));
    });

    it('takes the summary from the first chunk and a preview without the heading line', () => {
        const welcome = BuildDocumentOutline(HANDBOOK).Sections[0];
        expect(welcome.Summary).toBe('How to use the handbook.');
        expect(welcome.Preview).toBe('Read this first. More welcome text.');
        expect(welcome.CharacterCount).toBe('# Welcome\nRead this first.'.length + 'More welcome text.'.length);
    });

    it('cuts a long preview at a word boundary', () => {
        const long = BuildDocumentOutline([chunk(0, 'Long', null, null, 'alpha beta gamma delta epsilon')], { PreviewChars: 14 });
        expect(long.Sections[0].Preview).toBe('alpha beta…');
    });

    it('leaves previews null when chunk text was not loaded', () => {
        const outline = BuildDocumentOutline(HANDBOOK.map((r) => ({ ...r, Text: undefined })));
        expect(outline.Sections[0].Preview).toBeNull();
        expect(outline.Sections[0].CharacterCount).toBeNull();
    });

    it('treats a document with no headings as one untitled section spanning its pages', () => {
        const outline = BuildDocumentOutline([chunk(0, null, null, 1, 'p1'), chunk(1, null, null, 2, 'p2'), chunk(2, null, null, 3, 'p3')]);
        expect(outline.Sections).toHaveLength(1);
        expect(outline.Sections[0]).toMatchObject({ Title: null, HeadingPath: null, StartPage: 1, EndPage: 3 });
        expect(outline.HasHeadings).toBe(false);
    });

    it('keeps text before the first heading as its own untitled section', () => {
        const outline = BuildDocumentOutline([chunk(0, null, null, null, 'preamble'), chunk(1, 'Intro', null, null, '# Intro\nx')]);
        expect(outline.Sections.map((s) => s.Title)).toEqual([null, 'Intro']);
    });

    it('starts a new section when the same title appears under a different parent', () => {
        const outline = BuildDocumentOutline([
            chunk(0, 'Policy', null, null),
            chunk(1, 'Scope', 0, null),
            chunk(2, 'Procedure', null, null),
            chunk(3, 'Scope', 2, null),
        ]);
        expect(outline.Sections.map((s) => s.HeadingPath)).toEqual(['Policy', 'Policy > Scope', 'Procedure', 'Procedure > Scope']);
    });

    it('sorts rows by Sequence whatever order they arrive in', () => {
        const outline = BuildDocumentOutline([...HANDBOOK].reverse());
        expect(outline.Sections.map((s) => s.Title)).toEqual(['Welcome', 'Safety', 'Bite Response', 'Scheduling']);
    });
});

describe('outline lookups', () => {
    const outline = BuildDocumentOutline(HANDBOOK);

    it('finds a section by its ID, by any chunk inside it, or by number', () => {
        expect(FindOutlineSection(outline, id(3))?.Title).toBe('Bite Response');
        expect(FindOutlineSection(outline, id(4))?.Title).toBe('Bite Response');
        expect(FindOutlineSection(outline, id(4).toUpperCase())?.Title).toBe('Bite Response');
        expect(FindOutlineSection(outline, 4)?.Title).toBe('Scheduling');
        expect(FindOutlineSection(outline, id(99))).toBeNull();
    });

    it('lists a section’s chunks with or without its subsections', () => {
        const safety = outline.Sections[1];
        expect(SectionChunkIDs(safety, false)).toEqual([id(2)]);
        expect(SectionChunkIDs(safety, true)).toEqual([id(2), id(3), id(4)]);
    });

    it('maps every chunk to its heading path', () => {
        const paths = BuildHeadingPaths(HANDBOOK);
        expect(paths.Get(id(1))).toBe('Welcome');
        expect(paths.Get(id(4))).toBe('Safety > Bite Response');
    });
});
