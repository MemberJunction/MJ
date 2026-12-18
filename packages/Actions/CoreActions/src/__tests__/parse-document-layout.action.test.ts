import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import {
    DocumentLayoutService,
    NoDocumentParserConfiguredError,
    UnsupportedDocumentFileTypeError,
} from '@memberjunction/ai-prompts';
import { PdfPageLimitExceededError } from '@memberjunction/document-parsing';
import { ParseDocumentLayoutAction } from '../custom/files/parse-document-layout.action';
import { PDFExtractorAction } from '../custom/files/pdf-extractor.action';

const FAKE_USER = { ID: 'USER-1', Name: 'Action Tester', Email: 'tester@example.com' } as unknown as UserInfo;
const PNG_BASE64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString('base64');

/** Builds a minimal valid 1-page blank PDF (no text layer, simulating a scanned PDF). */
function buildBlankPdfBase64(): string {
    const objects = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n',
    ];
    let body = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
        offsets.push(Buffer.byteLength(body, 'utf8'));
        body += obj;
    }
    const xrefOffset = Buffer.byteLength(body, 'utf8');
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
        body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(body, 'utf8').toString('base64');
}

class TestableParseDocumentLayoutAction extends ParseDocumentLayoutAction {
    public RunForTest(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

class TestablePDFExtractorAction extends PDFExtractorAction {
    public RunForTest(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

function makeActionParams(
    inputs: Record<string, unknown>,
    contextUser: UserInfo | null = FAKE_USER,
): RunActionParams {
    return {
        ContextUser: contextUser ?? undefined,
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Type: 'Input', Value })),
    } as unknown as RunActionParams;
}

describe('ParseDocumentLayoutAction', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('should return MISSING_PARAMETER when no input source or ContextUser is provided', async () => {
        const action = new TestableParseDocumentLayoutAction();

        const noSource = await action.RunForTest(makeActionParams({}));
        expect(noSource.Success).toBe(false);
        expect(noSource.ResultCode).toBe('MISSING_PARAMETER');

        const noUser = await action.RunForTest(makeActionParams({ Content: PNG_BASE64 }, null));
        expect(noUser.Success).toBe(false);
        expect(noUser.ResultCode).toBe('MISSING_PARAMETER');

        const badMode = await action.RunForTest(makeActionParams({ Content: PNG_BASE64, Mode: 'Invalid' }));
        expect(badMode.Success).toBe(false);
        expect(badMode.ResultCode).toBe('MISSING_PARAMETER');

        const badMaxPagesZero = await action.RunForTest(makeActionParams({ Content: PNG_BASE64, MaxPages: 0 }));
        expect(badMaxPagesZero.Success).toBe(false);
        expect(badMaxPagesZero.ResultCode).toBe('MISSING_PARAMETER');

        const badMaxPagesHuge = await action.RunForTest(makeActionParams({ Content: PNG_BASE64, MaxPages: 999 }));
        expect(badMaxPagesHuge.Success).toBe(false);
        expect(badMaxPagesHuge.ResultCode).toBe('MISSING_PARAMETER');
    });

    it('should return SUCCESS and populate Markdown, Elements, PageCount, UsedModel, and UsedTextLayer outputs', async () => {
        const service = new DocumentLayoutService();
        const parseSpy = vi.spyOn(service, 'ParseDocument').mockResolvedValue({
            Markdown: '# Scanned Receipt\n\nTotal: $42.00',
            Elements: [
                {
                    PageNumber: 1,
                    Class: 'Title',
                    VendorClass: 'Title',
                    Text: '# Scanned Receipt',
                    BoundingBox: { X: 0.1, Y: 0.1, Width: 0.6, Height: 0.05 },
                },
            ],
            Pages: [{ PageNumber: 1, Elements: [], Markdown: '# Scanned Receipt\n\nTotal: $42.00' }],
            PageCount: 1,
            UsedTextLayer: false,
            UsedModel: 'Nemotron 3.5 Parse',
            UsedVendor: 'NVIDIA',
            UsedDriverClass: 'NvidiaNimDocumentParser',
        });

        const action = new TestableParseDocumentLayoutAction(service);
        const params = makeActionParams({
            Content: PNG_BASE64,
            Mode: 'Always',
            ModelName: 'Nemotron 3.5 Parse',
            IncludeBoundingBoxes: 'true',
            Pages: '1-3',
        });

        const result = await action.RunForTest(params);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(parseSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                FileType: 'png',
                Mode: 'Always',
                ModelName: 'Nemotron 3.5 Parse',
                IncludeBoundingBoxes: true,
                Pages: '1-3',
            }),
        );

        const output = (name: string) => params.Params.find((p) => p.Name === name && p.Type === 'Output')?.Value;
        expect(output('Markdown')).toBe('# Scanned Receipt\n\nTotal: $42.00');
        expect(output('Elements')).toHaveLength(1);
        expect(output('PageCount')).toBe(1);
        expect(output('UsedModel')).toBe('Nemotron 3.5 Parse');
        expect(output('UsedTextLayer')).toBe(false);
    });

    it('should map NO_PARSER_CONFIGURED, UNSUPPORTED_FILE_TYPE, PAGE_LIMIT_EXCEEDED, and PARSER_ERROR result codes', async () => {
        const service = new DocumentLayoutService();
        const action = new TestableParseDocumentLayoutAction(service);

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new NoDocumentParserConfiguredError('no parser'));
        const noParser = await action.RunForTest(makeActionParams({ Content: PNG_BASE64 }));
        expect(noParser.Success).toBe(false);
        expect(noParser.ResultCode).toBe('NO_PARSER_CONFIGURED');

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new UnsupportedDocumentFileTypeError('docx'));
        const unsupported = await action.RunForTest(makeActionParams({ Content: PNG_BASE64, FileType: 'docx' }));
        expect(unsupported.Success).toBe(false);
        expect(unsupported.ResultCode).toBe('UNSUPPORTED_FILE_TYPE');

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new PdfPageLimitExceededError(50, 25));
        const tooManyPages = await action.RunForTest(makeActionParams({ Content: PNG_BASE64 }));
        expect(tooManyPages.Success).toBe(false);
        expect(tooManyPages.ResultCode).toBe('PAGE_LIMIT_EXCEEDED');

        vi.spyOn(service, 'ParseDocument').mockRejectedValueOnce(new Error('upstream 500'));
        const parserError = await action.RunForTest(makeActionParams({ Content: PNG_BASE64 }));
        expect(parserError.Success).toBe(false);
        expect(parserError.ResultCode).toBe('PARSER_ERROR');
    });
});

describe('PDFExtractorAction — FallbackToLayoutParser', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('should preserve default empty-text behaviour on a scanned PDF when FallbackToLayoutParser is omitted', async () => {
        const parseSpy = vi.spyOn(DocumentLayoutService.prototype, 'ParseDocument');
        const action = new TestablePDFExtractorAction();
        const params = makeActionParams({
            PDFData: buildBlankPdfBase64(),
            ExtractType: 'text',
        });

        const result = await action.RunForTest(params);
        expect(result.Success).toBe(true);
        expect(parseSpy).not.toHaveBeenCalled();
        const extracted = params.Params.find((p) => p.Name === 'ExtractedText' && p.Type === 'Output')?.Value;
        expect(extracted).toBe('');
    });

    it('should invoke DocumentLayoutService when FallbackToLayoutParser is true and the PDF has no text layer', async () => {
        const parseSpy = vi.spyOn(DocumentLayoutService.prototype, 'ParseDocument').mockResolvedValue({
            Markdown: '# Scanned PDF Content\n\nRecovered by layout parser.',
            Elements: [],
            Pages: [{ PageNumber: 1, Elements: [], Markdown: '# Scanned PDF Content\n\nRecovered by layout parser.' }],
            PageCount: 1,
            UsedTextLayer: false,
            UsedModel: 'Nemotron 3.5 Parse',
        });

        const action = new TestablePDFExtractorAction();
        const params = makeActionParams({
            PDFData: buildBlankPdfBase64(),
            ExtractType: 'text',
            FallbackToLayoutParser: 'true',
        });

        const result = await action.RunForTest(params);
        expect(result.Success).toBe(true);
        expect(parseSpy).toHaveBeenCalledTimes(1);
        expect(parseSpy).toHaveBeenCalledWith(expect.objectContaining({ MaxPages: 25, Mode: 'Always' }));
        const extracted = params.Params.find((p) => p.Name === 'ExtractedText' && p.Type === 'Output')?.Value;
        expect(extracted).toBe('# Scanned PDF Content\n\nRecovered by layout parser.');
    });

    it('should refuse missing ContextUser and map NO_PARSER_CONFIGURED and PAGE_LIMIT_EXCEEDED during fallback', async () => {
        const action = new TestablePDFExtractorAction();

        const noUser = await action.RunForTest(
            makeActionParams({ PDFData: buildBlankPdfBase64(), FallbackToLayoutParser: 'true' }, null),
        );
        expect(noUser.Success).toBe(false);
        expect(noUser.ResultCode).toBe('EXTRACTION_FAILED');
        expect(noUser.Message).toMatch(/ContextUser/);

        vi.spyOn(DocumentLayoutService.prototype, 'ParseDocument').mockRejectedValueOnce(
            new NoDocumentParserConfiguredError('no parser'),
        );
        const noParser = await action.RunForTest(
            makeActionParams({ PDFData: buildBlankPdfBase64(), FallbackToLayoutParser: 'true' }),
        );
        expect(noParser.Success).toBe(false);
        expect(noParser.ResultCode).toBe('NO_PARSER_CONFIGURED');

        vi.spyOn(DocumentLayoutService.prototype, 'ParseDocument').mockRejectedValueOnce(
            new PdfPageLimitExceededError(40, 10),
        );
        const overLimit = await action.RunForTest(
            makeActionParams({ PDFData: buildBlankPdfBase64(), FallbackToLayoutParser: 'true', MaxPages: 10 }),
        );
        expect(overLimit.Success).toBe(false);
        expect(overLimit.ResultCode).toBe('PAGE_LIMIT_EXCEEDED');
    });
});
