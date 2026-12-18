import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParseNemotronTokenOutput } from '@memberjunction/ai';
import { NvidiaNimDocumentParser } from '../models/nvidiaNimDocumentParser';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, 'fixtures');
const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function loadFixture(name: string): string {
    return readFileSync(join(FIXTURES_DIR, name), 'utf8');
}

describe('NvidiaNimDocumentParser', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        delete process.env['NVIDIA_NIM_BASE_URL'];
    });

    it('should parse NIM v2.0 chat-completions markdown_bbox fixture including LaTeX table and Chart class', async () => {
        const fixture = JSON.parse(loadFixture('nim-v2-chat-completions.json')) as unknown;
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify(fixture), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const parser = new NvidiaNimDocumentParser('nvapi-test-key', 'nvidia/nemotron-parse-2.0');
        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
        expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer nvapi-test-key');

        expect(result.PageNumber).toBe(1);
        expect(result.Elements).toHaveLength(6);
        expect(result.Elements.map((e) => e.Class)).toEqual([
            'PageHeader',
            'Title',
            'SectionHeader',
            'Table',
            'Chart',
            'PageFooter',
        ]);
        // LaTeX tabular converted to Markdown table
        expect(result.Elements[3].Text).toContain('| Quarter | Revenue | Margin |');
        expect(result.Elements[3].Text).toContain('| Q1 | $12.4M | 42% |');
        expect(result.Elements[4].VendorClass).toBe('Chart');
        expect(result.Elements[1].BoundingBox).toEqual({ X: 0.1, Y: 0.09, Width: 0.78, Height: 0.05 });
        expect(result.Usage?.InputTokens).toBe(1152);
        expect(result.Usage?.OutputTokens).toBe(238);
    });

    it('should fall back to POST /v1/parse when a self-hosted NIM container returns 404 on /chat/completions', async () => {
        const parseFixture = JSON.parse(loadFixture('nim-v35-parse-endpoint.json')) as unknown;
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify(parseFixture), { status: 200, headers: { 'Content-Type': 'application/json' } }),
            );
        vi.stubGlobal('fetch', fetchMock);

        const parser = new NvidiaNimDocumentParser(
            JSON.stringify({ apiKey: 'self-hosted-token', endpoint: 'http://nim.local:8000/v1' }),
        );
        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 2,
        });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect((fetchMock.mock.calls[0] as [string])[0]).toBe('http://nim.local:8000/v1/chat/completions');
        expect((fetchMock.mock.calls[1] as [string])[0]).toBe('http://nim.local:8000/v1/parse');
        expect(result.PageNumber).toBe(2);
        expect(result.Elements.map((e) => e.Class)).toEqual(['Title', 'Text', 'ListItem', 'Footnote']);
        expect(result.Markdown).toContain('# 2026 Operations Brief');
    });

    it('should parse Nemotron 3.5 raw control-token fixture cleanly with normalized boxes', async () => {
        const rawTokens = loadFixture('nemotron-v35-raw-tokens.txt');
        const direct = ParseNemotronTokenOutput(rawTokens);
        expect(direct).toHaveLength(6);
        expect(direct.map((e) => e.Class)).toEqual([
            'PageHeader',
            'Title',
            'Text',
            'SectionHeader',
            'Table',
            'PageFooter',
        ]);
        expect(direct[1].Text).toBe('# Executive Summary');
        expect(direct[1].BoundingBox).toEqual({ X: 0.1152, Y: 0.12, Width: 0.7647, Height: 0.045 });
        expect(direct[4].Text).toContain('| Enterprise | $4,800 |');
    });

    it('should surface HTTP status on error responses for ErrorAnalyzer failover classification', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response('Rate limit exceeded', { status: 429 }));
        vi.stubGlobal('fetch', fetchMock);

        const parser = new NvidiaNimDocumentParser('nvapi-test');
        await expect(
            parser.ParsePage({ Image: SAMPLE_PNG, MimeType: 'image/png', PageNumber: 1 }),
        ).rejects.toMatchObject({ status: 429 });
    });
});
