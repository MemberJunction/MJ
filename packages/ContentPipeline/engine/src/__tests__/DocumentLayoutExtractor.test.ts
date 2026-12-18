import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseDocumentParser, ParsePageParams, ParsePageResult } from '@memberjunction/ai';
import {
    DocumentLayoutService,
    NoDocumentParserConfiguredError,
} from '@memberjunction/ai-prompts';
import {
    PdfPageLimitExceededError,
} from '@memberjunction/document-parsing';
import {
    ExtractRequest,
    FatalStageError,
    ResolveTuning,
    TransientStageError,
} from '@memberjunction/content-pipeline-base';
import type { UserInfo } from '@memberjunction/core';
import {
    BuildSectionBlocksFromLayout,
    DOCUMENT_LAYOUT_EXTRACTOR,
    DocumentLayoutExtractor,
    DocumentLayoutRegion,
} from '../extractors/DocumentLayoutExtractor.js';

const FAKE_USER = { ID: 'USER-1', Name: 'Extractor User' } as unknown as UserInfo;
const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const SAMPLE_PDF_BYTES = new TextEncoder().encode('%PDF-1.4 scanned');

function makeRequest(overrides: Partial<ExtractRequest> = {}): ExtractRequest {
    return {
        Content: SAMPLE_PNG,
        FileType: 'png',
        URL: 'https://example.test/scan.png',
        Parameters: {},
        Tuning: ResolveTuning({ Tuning: { MaxDocumentLayoutPages: 10, DocumentLayoutConcurrency: 2 } }),
        Options: {},
        ContextUser: FAKE_USER,
        Signal: new AbortController().signal,
        ReportProgress: vi.fn(),
        ...overrides,
    };
}

class FakePageParser extends BaseDocumentParser {
    public Calls: ParsePageParams[] = [];

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        this.Calls.push(params);
        return {
            PageNumber: params.PageNumber,
            Elements: [
                {
                    Class: 'PageHeader',
                    VendorClass: 'Page-header',
                    Text: 'Running Header',
                    BoundingBox: { X: 0.1, Y: 0.02, Width: 0.8, Height: 0.03 },
                },
                {
                    Class: 'Title',
                    VendorClass: 'Title',
                    Text: '# Annual Budget',
                    BoundingBox: { X: 0.1, Y: 0.1, Width: 0.7, Height: 0.05 },
                },
                {
                    Class: 'Text',
                    VendorClass: 'Text',
                    Text: 'Summary paragraph.',
                    BoundingBox: { X: 0.1, Y: 0.2, Width: 0.8, Height: 0.1 },
                },
                {
                    Class: 'SectionHeader',
                    VendorClass: 'Section-header',
                    Text: '## Revenue Table',
                    BoundingBox: { X: 0.1, Y: 0.35, Width: 0.5, Height: 0.04 },
                },
                {
                    Class: 'Table',
                    VendorClass: 'Table',
                    Text: '| Year | Amount |\n| --- | --- |\n| 2026 | $5M |',
                    BoundingBox: { X: 0.1, Y: 0.42, Width: 0.8, Height: 0.2 },
                },
                {
                    Class: 'PageFooter',
                    VendorClass: 'Page-footer',
                    Text: 'Page 1 of 1',
                    BoundingBox: { X: 0.4, Y: 0.94, Width: 0.2, Height: 0.03 },
                },
            ],
            Markdown: '',
        };
    }
}

describe('BuildSectionBlocksFromLayout', () => {
    it('should drop PageHeader/PageFooter, split by Title/SectionHeader, preserve tables, assign stable keys, and keep regions', () => {
        const blocks = BuildSectionBlocksFromLayout([
            {
                PageNumber: 1,
                Class: 'PageHeader',
                VendorClass: 'Page-header',
                Text: 'Confidential',
                BoundingBox: { X: 0.1, Y: 0.02, Width: 0.3, Height: 0.03 },
            },
            {
                PageNumber: 1,
                Class: 'Title',
                VendorClass: 'Title',
                Text: '# Overview',
                BoundingBox: { X: 0.1, Y: 0.1, Width: 0.5, Height: 0.05 },
            },
            {
                PageNumber: 1,
                Class: 'Text',
                VendorClass: 'Text',
                Text: 'First section body.',
                BoundingBox: { X: 0.1, Y: 0.2, Width: 0.8, Height: 0.15 },
            },
            {
                PageNumber: 1,
                Class: 'SectionHeader',
                VendorClass: 'Section-header',
                Text: '## Financials',
                BoundingBox: { X: 0.1, Y: 0.4, Width: 0.4, Height: 0.04 },
            },
            {
                PageNumber: 1,
                Class: 'Table',
                VendorClass: 'Table',
                Text: '| Q | Rev |\n| --- | --- |\n| Q1 | 10 |',
                BoundingBox: { X: 0.1, Y: 0.46, Width: 0.8, Height: 0.2 },
            },
            {
                PageNumber: 2,
                Class: 'Text',
                VendorClass: 'Text',
                Text: 'Continuation on page 2.',
                BoundingBox: { X: 0.1, Y: 0.1, Width: 0.8, Height: 0.1 },
            },
            {
                PageNumber: 2,
                Class: 'SectionHeader',
                VendorClass: 'Section-header',
                Text: '## Appendix',
                BoundingBox: { X: 0.1, Y: 0.3, Width: 0.4, Height: 0.04 },
            },
            {
                PageNumber: 2,
                Class: 'Text',
                VendorClass: 'Text',
                Text: 'Appendix details.',
            },
            {
                PageNumber: 2,
                Class: 'PageFooter',
                VendorClass: 'Page-footer',
                Text: 'Page 2',
                BoundingBox: { X: 0.45, Y: 0.95, Width: 0.1, Height: 0.03 },
            },
        ]);

        expect(blocks).toHaveLength(3);

        expect(blocks[0].Key).toBe('p1-s1');
        expect(blocks[0].Title).toBe('Overview');
        expect(blocks[0].Text).toBe('# Overview\n\nFirst section body.');
        expect(blocks[0].Text).not.toContain('Confidential');
        const regions0 = blocks[0].Extensions?.[DOCUMENT_LAYOUT_EXTRACTOR]?.['regions'] as DocumentLayoutRegion[];
        expect(regions0).toHaveLength(2);
        expect(regions0[0].PageNumber).toBe(1);

        expect(blocks[1].Key).toBe('p1-s2');
        expect(blocks[1].Title).toBe('Financials');
        expect(blocks[1].Text).toContain('| Q1 | 10 |');
        expect(blocks[1].Text).toContain('Continuation on page 2.');
        const regions1 = blocks[1].Extensions?.[DOCUMENT_LAYOUT_EXTRACTOR]?.['regions'] as DocumentLayoutRegion[];
        expect(regions1.map((r) => r.PageNumber)).toEqual([1, 1, 2]);

        expect(blocks[2].Key).toBe('p2-s1');
        expect(blocks[2].Title).toBe('Appendix');
        expect(blocks[2].Text).not.toContain('Page 2');
    });

    it('should work cleanly when a local driver returns no bounding boxes (e.g. Ollama)', () => {
        const blocks = BuildSectionBlocksFromLayout([
            { PageNumber: 1, Class: 'Title', VendorClass: 'OllamaMarkdown', Text: '# Scanned Note' },
            { PageNumber: 1, Class: 'Text', VendorClass: 'OllamaMarkdown', Text: 'No coordinates available.' },
        ]);
        expect(blocks).toHaveLength(1);
        expect(blocks[0].Key).toBe('p1-s1');
        expect(blocks[0].Title).toBe('Scanned Note');
        expect(blocks[0].Extensions).toBeUndefined();
    });
});

describe('DocumentLayoutExtractor', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('should refuse extraction with FatalStageError when no page cap is configured', async () => {
        const extractor = new DocumentLayoutExtractor();
        const request = makeRequest({
            Tuning: ResolveTuning({}),
            Options: {},
        });

        await expect(extractor.Extract(request)).rejects.toBeInstanceOf(FatalStageError);
    });

    it('should return text-layer block in Fallback mode without invoking any model', async () => {
        const service = new DocumentLayoutService();
        const parseSpy = vi.spyOn(service, 'ParseDocument').mockResolvedValue({
            Markdown: 'Born-digital PDF text.',
            Elements: [],
            Pages: [{ PageNumber: 1, Elements: [], Markdown: 'Born-digital PDF text.' }],
            PageCount: 1,
            UsedTextLayer: true,
            DocumentTitle: 'Digital Spec',
        });

        const extractor = new DocumentLayoutExtractor(service);
        const result = await extractor.Extract(
            makeRequest({ Content: SAMPLE_PDF_BYTES, FileType: 'pdf', Options: { Mode: 'Fallback' } }),
        );

        expect(parseSpy).toHaveBeenCalledWith(expect.objectContaining({ Mode: 'Fallback', MaxPages: 10 }));
        expect(result.Blocks).toEqual([{ Text: 'Born-digital PDF text.', Title: 'Digital Spec' }]);
    });

    it('should pass Mode=Always and split returned elements into section blocks with regions', async () => {
        const fakeParser = new FakePageParser('test-key');
        const service = new DocumentLayoutService();
        const originalParse = service.ParseDocument.bind(service);
        vi.spyOn(service, 'ParseDocument').mockImplementation((params) =>
            originalParse({
                ...params,
                ParserOverride: { Driver: fakeParser, ModelName: 'Nemotron 3.5 Parse', DriverClass: 'Fake' },
            }),
        );

        const extractor = new DocumentLayoutExtractor(service);
        const result = await extractor.Extract(
            makeRequest({ Content: SAMPLE_PNG, FileType: 'png', Options: { Mode: 'Always' } }),
        );

        expect(fakeParser.Calls).toHaveLength(1);
        expect(result.Blocks).toHaveLength(2);
        expect(result.Blocks[0].Key).toBe('p1-s1');
        expect(result.Blocks[0].Title).toBe('Annual Budget');
        expect(result.Blocks[1].Key).toBe('p1-s2');
        expect(result.Blocks[1].Title).toBe('Revenue Table');
        expect(result.Blocks[1].Text).toContain('| 2026 | $5M |');
    });

    it('should surface per-page failures as TransientStageError rather than returning silent empty blocks', async () => {
        const service = new DocumentLayoutService();
        vi.spyOn(service, 'ParseDocument').mockRejectedValue(new Error('Failed to parse page 2: 503 upstream'));

        const extractor = new DocumentLayoutExtractor(service);
        await expect(extractor.Extract(makeRequest())).rejects.toBeInstanceOf(TransientStageError);
    });

    it('should surface page-cap exceeded and missing-parser errors as FatalStageError', async () => {
        const service = new DocumentLayoutService();
        const extractor = new DocumentLayoutExtractor(service);

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new PdfPageLimitExceededError(25, 10));
        await expect(extractor.Extract(makeRequest())).rejects.toBeInstanceOf(FatalStageError);

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new NoDocumentParserConfiguredError('no model'));
        await expect(extractor.Extract(makeRequest())).rejects.toBeInstanceOf(FatalStageError);
    });

    it('should throw TransientStageError when aborted before or during extraction', async () => {
        const controller = new AbortController();
        controller.abort();
        const extractor = new DocumentLayoutExtractor();

        await expect(extractor.Extract(makeRequest({ Signal: controller.signal }))).rejects.toBeInstanceOf(
            TransientStageError,
        );
    });

    it('should reject invalid Mode, out-of-range Dpi, and empty bytes with FatalStageError and advertise tif support', async () => {
        const extractor = new DocumentLayoutExtractor();
        expect(extractor.Supports('tif')).toBe(true);

        await expect(
            extractor.Extract(makeRequest({ Options: { Mode: 'InvalidMode' } })),
        ).rejects.toBeInstanceOf(FatalStageError);

        await expect(
            extractor.Extract(makeRequest({ Options: { Dpi: 10 } })),
        ).rejects.toBeInstanceOf(FatalStageError);

        await expect(
            extractor.Extract(makeRequest({ Content: new Uint8Array(0) })),
        ).rejects.toBeInstanceOf(FatalStageError);
    });
});
