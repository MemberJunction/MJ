import { describe, expect, it } from 'vitest';
import { BuildFixturePdf } from '@memberjunction/unit-testing';
import { WorkingRecord, WorkingRecordIdentity, type ExtractRequest, type StageContext } from '@memberjunction/content-pipeline-base';
import { PdfExtractor } from '../extractors/DocumentExtractor.js';
import { SegmentStage } from '../stages/SegmentStage.js';

/** A two-page safety handbook whose bookmarks name two sections and a subsection. */
const HANDBOOK = BuildFixturePdf({
    Title: 'Volunteer Safety Handbook',
    Pages: [
        ['1. Gloves', 'Wear gloves with every animal.'],
        ['2. Bites', 'Wash a bite for five minutes.', '2.1 Reporting', 'Report every bite the same day.'],
    ],
    Outline: [
        { Title: 'Gloves', PageNumber: 1, Depth: 1 },
        { Title: 'Bites', PageNumber: 2, Depth: 1 },
        { Title: 'Reporting', PageNumber: 2, Depth: 2 },
    ],
});

function request(content: Uint8Array, options?: Record<string, unknown>): ExtractRequest {
    const progress: string[] = [];
    return {
        Content: content,
        FileType: 'pdf',
        URL: 'file://handbook.pdf',
        Parameters: {},
        ...(options ? { Options: options } : {}),
        Signal: new AbortController().signal,
        ReportProgress: (message: string) => progress.push(message),
    };
}

function stageContext(): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {} as never,
        Configuration: {},
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

describe('PdfExtractor', () => {
    it('keeps pages as form feeds and bookmarks as Markdown headings', async () => {
        const result = await new PdfExtractor().Extract(request(HANDBOOK));
        expect(result.Blocks).toHaveLength(1);
        const [block] = result.Blocks;
        expect(block.Title).toBe('Volunteer Safety Handbook');
        expect(block.Text.split('\f')).toHaveLength(2);
        expect(block.Text).toContain('# Gloves');
        expect(block.Text).toContain('## Reporting');
    });

    it('returns the old flat text when PreserveStructure is false', async () => {
        const result = await new PdfExtractor().Extract(request(HANDBOOK, { PreserveStructure: false }));
        const [block] = result.Blocks;
        expect(block.Text).not.toContain('\f');
        expect(block.Text).not.toContain('# Gloves');
        expect(block.Text).toContain('1. Gloves');
    });

    it('returns no blocks for a PDF with no text, so a scan is not mistaken for success', async () => {
        const result = await new PdfExtractor().Extract(request(BuildFixturePdf({ Pages: [[], []] })));
        expect(result.Blocks).toEqual([]);
    });

    it('feeds Segment so every chunk records its section and page', async () => {
        const [block] = (await new PdfExtractor().Extract(request(HANDBOOK))).Blocks;
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'file://handbook.pdf', 'ITEM-PDF'));
        record.Propose('Text', block.Text, 6, 'Extract');

        await new SegmentStage().Run(record, stageContext());

        const chunks = record.Children.map((c) => ({
            Title: c.GetExtension<string>('Pipeline', 'segmentTitle'),
            Page: c.GetExtension<number>('Pipeline', 'pageNumber'),
            Parent: c.GetExtension<number>('Pipeline', 'parentSequence'),
        }));
        expect(chunks).toEqual([
            { Title: 'Gloves', Page: 1, Parent: undefined },
            { Title: 'Bites', Page: 2, Parent: undefined },
            { Title: 'Reporting', Page: 2, Parent: 1 },
        ]);
    });
});
