import { describe, expect, it } from 'vitest';
import {
    BaseDocumentParser,
    BoundingBoxFromCorners,
    ClampBoundingBox,
    ConvertSimpleLatexTableToMarkdown,
    JoinParsedElementsMarkdown,
    NormalizeDocumentElementClass,
    ParseDocumentParserCredential,
    ParseMarkdownToLayoutElements,
    ParsePageParams,
    ParsePageResult,
} from '../index';

class FakeDocumentParser extends BaseDocumentParser {
    public LastParams: ParsePageParams | undefined;
    public NextResult: ParsePageResult = {
        PageNumber: 1,
        Elements: [
            {
                Class: 'Title',
                VendorClass: 'Title',
                Text: '# Sample Report',
                BoundingBox: { X: 0.1, Y: 0.05, Width: 0.8, Height: 0.08 },
            },
            {
                Class: 'Text',
                VendorClass: 'Paragraph',
                Text: 'Body paragraph text.',
                BoundingBox: { X: -0.05, Y: 0.2, Width: 1.2, Height: 0.3 },
            },
        ],
        Markdown: '',
        Usage: { InputTokens: 120, OutputTokens: 45, Milliseconds: 50 },
    };

    public get ExposedAPIKey(): string {
        return this.ResolvedAPIKey;
    }

    public get ExposedEndpoint(): string | undefined {
        return this.CredentialEndpoint;
    }

    protected async DoParse(params: ParsePageParams): Promise<ParsePageResult> {
        this.LastParams = params;
        return this.NextResult;
    }
}

class KeylessDocumentParser extends FakeDocumentParser {
    public static override readonly RequiresAPIKey = false;

    public override get SupportsBoundingBoxes(): boolean {
        return false;
    }
}

const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

describe('documentParser.types helpers', () => {
    describe('NormalizeDocumentElementClass', () => {
        it('should normalize Nemotron and NIM class labels', () => {
            expect(NormalizeDocumentElementClass('Title')).toBe('Title');
            expect(NormalizeDocumentElementClass('Section-header')).toBe('SectionHeader');
            expect(NormalizeDocumentElementClass('<class_Section-Header>')).toBe('SectionHeader');
            expect(NormalizeDocumentElementClass('List-item')).toBe('ListItem');
            expect(NormalizeDocumentElementClass('<class_Chart>')).toBe('Chart');
            expect(NormalizeDocumentElementClass('Page-header')).toBe('PageHeader');
            expect(NormalizeDocumentElementClass('Page-footer')).toBe('PageFooter');
            expect(NormalizeDocumentElementClass('Figure')).toBe('Picture');
            expect(NormalizeDocumentElementClass('Bibliography')).toBe('Text');
            expect(NormalizeDocumentElementClass('TOC')).toBe('Text');
            expect(NormalizeDocumentElementClass('Equation')).toBe('Formula');
            expect(NormalizeDocumentElementClass('UnknownVendorTag')).toBe('Other');
            expect(NormalizeDocumentElementClass(undefined)).toBe('Other');
        });
    });

    describe('ClampBoundingBox and BoundingBoxFromCorners', () => {
        it('should clamp out-of-range boxes to [0, 1] and reject degenerate boxes', () => {
            expect(ClampBoundingBox({ X: -0.1, Y: 0.2, Width: 1.3, Height: 0.5 })).toEqual({
                X: 0,
                Y: 0.2,
                Width: 1,
                Height: 0.5,
            });
            expect(ClampBoundingBox({ X: 0.5, Y: 0.5, Width: 0, Height: 0.2 })).toBeUndefined();
            expect(ClampBoundingBox({ X: Number.NaN, Y: 0.1, Width: 0.2, Height: 0.2 })).toBeUndefined();
        });

        it('should convert corner coordinates into clamped X/Y/Width/Height', () => {
            expect(BoundingBoxFromCorners(0.1, 0.2, 0.6, 0.7)).toEqual({
                X: 0.1,
                Y: 0.2,
                Width: 0.5,
                Height: 0.5,
            });
            expect(BoundingBoxFromCorners(0.6, 0.7, 0.1, 0.2)).toEqual({
                X: 0.1,
                Y: 0.2,
                Width: 0.5,
                Height: 0.5,
            });
        });
    });

    describe('ParseDocumentParserCredential', () => {
        it('should parse raw API keys and JSON credential payloads without leaking secrets on error', () => {
            expect(ParseDocumentParserCredential('nvapi-secret')).toEqual({ APIKey: 'nvapi-secret' });
            expect(
                ParseDocumentParserCredential(
                    JSON.stringify({ apiKey: 'nvapi-json', endpoint: 'https://nim.internal/v1', model: 'nvidia/nemotron-3.5-parse' }),
                ),
            ).toEqual({
                APIKey: 'nvapi-json',
                Endpoint: 'https://nim.internal/v1',
                Model: 'nvidia/nemotron-3.5-parse',
            });

            const bad = ParseDocumentParserCredential('{not-valid-secret-value');
            expect(bad.APIKey).toBe('');
            expect(bad.ParseError).toBeDefined();
            expect(bad.ParseError).not.toContain('not-valid-secret-value');
        });
    });

    describe('JoinParsedElementsMarkdown', () => {
        it('should join non-empty element texts in reading order', () => {
            const md = JoinParsedElementsMarkdown([
                { Class: 'Title', VendorClass: 'Title', Text: '# Heading' },
                { Class: 'Picture', VendorClass: 'Picture', Text: '   ' },
                { Class: 'Text', VendorClass: 'Text', Text: 'Paragraph body.' },
            ]);
            expect(md).toBe('# Heading\n\nParagraph body.');
        });
    });
});

describe('BaseDocumentParser', () => {
    it('should validate input, clamp bounding boxes, and synthesize Markdown when omitted', async () => {
        const parser = new FakeDocumentParser(JSON.stringify({ apiKey: 'k-1', endpoint: 'https://example.test/v1' }));
        expect(parser.ExposedAPIKey).toBe('k-1');
        expect(parser.ExposedEndpoint).toBe('https://example.test/v1');
        expect(parser.RequiresAPIKey).toBe(true);
        expect(parser.SupportsBoundingBoxes).toBe(true);

        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 3,
        });

        expect(result.PageNumber).toBe(3);
        expect(result.Elements).toHaveLength(2);
        expect(result.Elements[1].BoundingBox).toEqual({ X: 0, Y: 0.2, Width: 1, Height: 0.3 });
        expect(result.Markdown).toBe('# Sample Report\n\nBody paragraph text.');
        expect(result.Usage).toEqual({ InputTokens: 120, OutputTokens: 45, Milliseconds: 50 });
    });

    it('should strip bounding boxes when IncludeBoundingBoxes is false', async () => {
        const parser = new FakeDocumentParser('test-key');
        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
            Options: { IncludeBoundingBoxes: false },
        });
        expect(result.Elements[0].BoundingBox).toBeUndefined();
        expect(result.Elements[1].BoundingBox).toBeUndefined();
    });

    it('should reject invalid params and pre-aborted signals before calling DoParse', async () => {
        const parser = new FakeDocumentParser('test-key');
        await expect(
            parser.ParsePage({ Image: new Uint8Array(), MimeType: 'image/png', PageNumber: 1 }),
        ).rejects.toThrow(/non-empty Uint8Array/);

        await expect(
            parser.ParsePage({ Image: SAMPLE_PNG, MimeType: 'image/png', PageNumber: 0 }),
        ).rejects.toThrow(/positive integer/);

        const controller = new AbortController();
        controller.abort();
        await expect(
            parser.ParsePage({ Image: SAMPLE_PNG, MimeType: 'image/png', PageNumber: 1, Signal: controller.signal }),
        ).rejects.toThrow();
        expect(parser.LastParams).toBeUndefined();
    });

    it('should fail before DoParse when credential JSON is malformed', async () => {
        const parser = new FakeDocumentParser('{broken');
        await expect(
            parser.ParsePage({ Image: SAMPLE_PNG, MimeType: 'image/png', PageNumber: 1 }),
        ).rejects.toThrow(/not valid JSON/);
        expect(parser.LastParams).toBeUndefined();
    });

    it('should support keyless drivers overriding RequiresAPIKey and SupportsBoundingBoxes and strip boxes when unsupported', async () => {
        const parser = new KeylessDocumentParser('');
        expect(parser.RequiresAPIKey).toBe(false);
        expect(parser.SupportsBoundingBoxes).toBe(false);

        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });
        expect(result.Elements).toHaveLength(2);
        expect(result.Elements.every((el) => el.BoundingBox === undefined)).toBe(true);
    });
});

describe('documentParserFormats regressions', () => {
    it('should preserve multiple fenced code blocks without truncating content between them', () => {
        const multiBlock = [
            '```python',
            'x = 1',
            '```',
            '',
            'Important middle paragraph.',
            '',
            '```json',
            '{"ok": true}',
            '```',
        ].join('\n');

        const elements = ParseMarkdownToLayoutElements(multiBlock);
        const joined = JoinParsedElementsMarkdown(elements);
        expect(joined).toContain('x = 1');
        expect(joined).toContain('Important middle paragraph.');
        expect(joined).toContain('{"ok": true}');
    });

    it('should convert LaTeX tabular with nested column-spec braces and preserve surrounding caption/source text', () => {
        const latex = [
            'Table 1: Quarterly metrics.',
            '\\begin{tabular}{p{2cm}lr}',
            'Quarter & Region & Revenue \\\\',
            '\\hline',
            'Q1 & NA & \\$12M \\\\',
            '\\end{tabular}',
            'Source: Finance team.',
        ].join('\n');

        const converted = ConvertSimpleLatexTableToMarkdown(latex);
        expect(converted).toContain('Table 1: Quarterly metrics.');
        expect(converted).toContain('| Quarter | Region | Revenue |');
        expect(converted).toContain('| Q1 | NA | $12M |');
        expect(converted).toContain('Source: Finance team.');
    });

    it('should leave LaTeX tabular unchanged when column-spec braces are unbalanced', () => {
        const broken = '\\begin{tabular}{p{2cm}lr A & B \\\\ \\end{tabular}';
        expect(ConvertSimpleLatexTableToMarkdown(broken)).toBe(broken);
    });
});
