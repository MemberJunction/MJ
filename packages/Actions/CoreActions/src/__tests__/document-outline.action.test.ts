/**
 * Get Document Outline and Read Document Section are thin wrappers over the content-pipeline outline
 * reader. The reads are stubbed at `RunView.FromMetadataProvider`; the tests check what the actions
 * return to an agent, which parameters they insist on, and that every read runs as the caller.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import type { ActionResultSimple } from '@memberjunction/actions-base';
import {
    GetDocumentOutlineAction,
    ReadDocumentSectionAction,
    RenderOutlineText,
    type OutlineSectionOutput,
} from '../custom/data/document-outline.action';

const ITEM = '6B1E0E8A-1B0C-4D4E-9C2A-000000000001';
const S1 = '6B1E0E8A-1B0C-4D4E-9C2A-0000000000A1';
const S2 = '6B1E0E8A-1B0C-4D4E-9C2A-0000000000A2';
const S3 = '6B1E0E8A-1B0C-4D4E-9C2A-0000000000A3';
const caller = { ID: 'USER-1', Name: 'Reader' } as unknown as UserInfo;

interface ChunkRow {
    ID: string;
    Sequence: number;
    SegmentTitle: string | null;
    ParentChunkID: string | null;
    PageNumber: number | null;
    Description: string | null;
    Text: string;
}

const handbook: ChunkRow[] = [
    { ID: S1, Sequence: 1, SegmentTitle: 'Policies', ParentChunkID: null, PageNumber: 1, Description: 'The rules members follow.', Text: '# Policies\nThese apply to all.' },
    { ID: S2, Sequence: 2, SegmentTitle: 'Retention', ParentChunkID: S1, PageNumber: 2, Description: null, Text: '## Retention\nKeep records seven years.' },
    { ID: S3, Sequence: 3, SegmentTitle: 'Appeals', ParentChunkID: null, PageNumber: 3, Description: null, Text: '# Appeals\nFile within 30 days.' },
];

/** Answer each read from `rows`, recording the user each read ran as. */
function stubReads(rows: ChunkRow[], item: { ID: string; Name: string; URL: string } | null = { ID: ITEM, Name: 'Member Handbook', URL: 'u/handbook' }) {
    const users: Array<UserInfo | undefined> = [];
    const runViews = vi.fn(async (_params: unknown[], user?: UserInfo) => {
        users.push(user);
        return [
            { Success: true, Results: item ? [item] : [] },
            { Success: true, Results: rows },
        ];
    });
    const runView = vi.fn(async (_params: unknown, user?: UserInfo) => {
        users.push(user);
        return { Success: true, Results: rows.map((r) => ({ ID: r.ID, Text: r.Text })) };
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews, RunView: runView } as never);
    return users;
}

class TestOutline extends GetDocumentOutlineAction {
    public Run(params: RunActionParams): Promise<ActionResultSimple> {
        return this.InternalRunAction(params);
    }
}
class TestRead extends ReadDocumentSectionAction {
    public Run(params: RunActionParams): Promise<ActionResultSimple> {
        return this.InternalRunAction(params);
    }
}

function params(values: Record<string, unknown>): RunActionParams {
    return {
        ContextUser: caller,
        Provider: {},
        Params: Object.entries(values).map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const })),
    } as unknown as RunActionParams;
}

function output(p: RunActionParams, name: string): unknown {
    return p.Params.find((x) => x.Name === name && x.Type === 'Output')?.Value;
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('Get Document Outline', () => {
    it('returns the sections in reading order, numbered, with parents, pages and summaries', async () => {
        const users = stubReads(handbook);
        const p = params({ ContentItemID: ITEM });
        const result = await new TestOutline().Run(p);

        expect(result.ResultCode).toBe('SUCCESS');
        const outline = output(p, 'Outline') as OutlineSectionOutput[];
        expect(outline.map((s) => [s.Number, s.Title, s.ParentNumber, s.HeadingPath])).toEqual([
            [1, 'Policies', null, 'Policies'],
            [2, 'Retention', 1, 'Policies > Retention'],
            [3, 'Appeals', null, 'Appeals'],
        ]);
        expect(outline[0].StartPage).toBe(1);
        expect(outline[0].EndPage).toBe(2); // a section's pages cover its subsections
        expect(outline[0].Summary).toBe('The rules members follow.');
        expect(output(p, 'SectionCount')).toBe(3);
        expect(output(p, 'PageCount')).toBe(3);
        expect(result.Message).toContain('  2. Retention (p. 2)');
        expect(users.every((u) => u === caller)).toBe(true);
    });

    it('lists at most MaxSections and says so', async () => {
        stubReads(handbook);
        const p = params({ ContentItemID: ITEM, MaxSections: 2 });
        const result = await new TestOutline().Run(p);
        expect((output(p, 'Outline') as unknown[]).length).toBe(2);
        expect(output(p, 'Truncated')).toBe(true);
        expect(result.Message).toContain('1 more section(s)');
    });

    it('refuses a missing or malformed ContentItemID without reading anything', async () => {
        const spy = vi.spyOn(RunView, 'FromMetadataProvider');
        expect((await new TestOutline().Run(params({}))).ResultCode).toBe('MISSING_PARAMETER');
        expect((await new TestOutline().Run(params({ ContentItemID: "x' OR 1=1 --" }))).ResultCode).toBe('INVALID_PARAMETER');
        expect(spy).not.toHaveBeenCalled();
    });

    it('reports a document the caller cannot read as not found', async () => {
        stubReads([], null);
        const result = await new TestOutline().Run(params({ ContentItemID: ITEM }));
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ITEM_NOT_FOUND');
    });

    it('reports a document with no chunks', async () => {
        stubReads([]);
        expect((await new TestOutline().Run(params({ ContentItemID: ITEM }))).ResultCode).toBe('NO_CHUNKS');
    });
});

describe('Read Document Section', () => {
    it('reads a section by number, including its subsections', async () => {
        stubReads(handbook);
        const p = params({ ContentItemID: ITEM, Section: '1' });
        const result = await new TestRead().Run(p);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(output(p, 'Text')).toBe('# Policies\nThese apply to all.\n\n## Retention\nKeep records seven years.');
        expect(output(p, 'FirstPage')).toBe(1);
        expect(output(p, 'LastPage')).toBe(2);
        expect(output(p, 'SectionTitle')).toBe('Policies');
    });

    it('reads a section by ID without its subsections when asked', async () => {
        stubReads(handbook);
        const p = params({ ContentItemID: ITEM, Section: S1, IncludeSubsections: false });
        await new TestRead().Run(p);
        expect(output(p, 'Text')).toBe('# Policies\nThese apply to all.');
    });

    it('reads a page range', async () => {
        stubReads(handbook);
        const p = params({ ContentItemID: ITEM, StartPage: 2, EndPage: 3 });
        await new TestRead().Run(p);
        expect((output(p, 'Chunks') as Array<{ ChunkID: string }>).map((c) => c.ChunkID)).toEqual([S2, S3]);
    });

    it('stops at MaxCharacters and says where to continue', async () => {
        stubReads(handbook);
        const first = params({ ContentItemID: ITEM, StartPage: 1, EndPage: 3, MaxCharacters: 40 });
        const result = await new TestRead().Run(first);
        expect(output(first, 'Truncated')).toBe(true);
        expect(output(first, 'ContinueAfterChunkID')).toBe(S1);
        expect(result.Message).toContain(`ContinueAfterChunkID = ${S1}`);

        stubReads(handbook);
        const next = params({ ContentItemID: ITEM, StartPage: 1, EndPage: 3, MaxCharacters: 40, ContinueAfterChunkID: S1 });
        await new TestRead().Run(next);
        expect((output(next, 'Chunks') as Array<{ ChunkID: string }>)[0].ChunkID).toBe(S2);
    });

    it('truncates an oversized first chunk to stay within MaxCharacters', async () => {
        const giantChunk: ChunkRow = {
            ID: S1,
            Sequence: 1,
            SegmentTitle: 'Giant Section',
            ParentChunkID: null,
            PageNumber: 1,
            Description: null,
            Text: 'A'.repeat(20_000),
        };
        stubReads([giantChunk]);
        const p = params({ ContentItemID: ITEM, Section: '1', MaxCharacters: 500 });
        const result = await new TestRead().Run(p);
        expect(result.ResultCode).toBe('SUCCESS');
        const text = output(p, 'Text') as string;
        expect(text.length).toBeLessThanOrEqual(500);
        expect(text.endsWith('…')).toBe(true);
        expect(output(p, 'Truncated')).toBe(true);
    });

    it('asks for a section or a page range, and rejects a backwards range', async () => {
        expect((await new TestRead().Run(params({ ContentItemID: ITEM }))).ResultCode).toBe('MISSING_PARAMETER');
        expect((await new TestRead().Run(params({ ContentItemID: ITEM, StartPage: 5, EndPage: 2 }))).ResultCode).toBe('INVALID_PARAMETER');
    });

    it('reports an unknown section', async () => {
        stubReads(handbook);
        expect((await new TestRead().Run(params({ ContentItemID: ITEM, Section: '9' }))).ResultCode).toBe('SECTION_NOT_FOUND');
    });

    it('reports a page range on a document with no pages', async () => {
        stubReads(handbook.map((r) => ({ ...r, PageNumber: null })));
        expect((await new TestRead().Run(params({ ContentItemID: ITEM, StartPage: 1, EndPage: 2 }))).ResultCode).toBe('NO_PAGES');
    });
});

describe('RenderOutlineText', () => {
    it('indents by depth and shows page ranges and the summary or preview', () => {
        const text = RenderOutlineText('Guide', [
            { Number: 1, SectionID: S1, Title: 'Intro', HeadingPath: 'Intro', Depth: 0, ParentNumber: null, StartPage: 1, EndPage: 3, Summary: 'Why.', Preview: 'ignored', ChunkCount: 2 },
            { Number: 2, SectionID: S2, Title: null, HeadingPath: null, Depth: 1, ParentNumber: 1, StartPage: null, EndPage: null, Summary: null, Preview: 'Opening words', ChunkCount: 1 },
        ], 2, false);
        expect(text.split('\n')).toEqual(["Outline of 'Guide' (2 sections):", '1. Intro (pp. 1-3) — Why.', '  2. (untitled) — Opening words']);
    });
});
