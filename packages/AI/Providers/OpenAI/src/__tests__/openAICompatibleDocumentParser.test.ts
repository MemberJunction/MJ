import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleDocumentParser } from '../models/openAICompatibleDocumentParser';

const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const VLLM_NEMOTRON_RESPONSE = {
    id: 'chatcmpl-vllm-nemotron-3.5',
    model: 'nvidia/Nemotron-3.5-Parse',
    choices: [
        {
            index: 0,
            message: {
                role: 'assistant',
                content:
                    '</s><s><predict_bbox><predict_classes><output_markdown><predict_no_text_in_pic>' +
                    '<x_0.0900><y_0.0300>Acme Policy Manual<x_0.4500><y_0.0550><class_Page-header>' +
                    '<x_0.0900><y_0.1000># Remote Work Policy<x_0.8000><y_0.1450><class_Title>' +
                    '<x_0.0900><y_0.1800>## Eligibility<x_0.4000><y_0.2150><class_Section-header>' +
                    '<x_0.0900><y_0.2400>All full-time employees after 90 days.<x_0.8500><y_0.2900><class_Text>',
            },
        },
    ],
    usage: {
        prompt_tokens: 960,
        completion_tokens: 112,
    },
};

const GENERIC_VISION_RESPONSE = {
    id: 'chatcmpl-vision-1',
    model: 'qwen2.5-vl-7b',
    choices: [
        {
            index: 0,
            message: {
                role: 'assistant',
                content: '```markdown\n# Invoice #1042\n\n| Item | Amount |\n| --- | --- |\n| Hosting | $200 |\n```',
            },
        },
    ],
    usage: {
        prompt_tokens: 820,
        completion_tokens: 45,
    },
};

describe('OpenAICompatibleDocumentParser', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        delete process.env['VLLM_BASE_URL'];
        delete process.env['OPENAI_COMPATIBLE_DOCUMENT_PARSER_BASE_URL'];
    });

    it('should send the Nemotron control-token prompt to vLLM and normalize raw token output', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify(VLLM_NEMOTRON_RESPONSE), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const parser = new OpenAICompatibleDocumentParser(
            JSON.stringify({ apiKey: '', endpoint: 'http://vllm.local:8000/v1' }),
            'nvidia/Nemotron-3.5-Parse',
        );
        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('http://vllm.local:8000/v1/chat/completions');
        const sentBody = JSON.parse(String(init.body)) as {
            messages: Array<{ content: Array<{ type: string; text?: string }> }>;
        };
        const textPart = sentBody.messages[0].content.find((c) => c.type === 'text');
        expect(textPart?.text).toContain('<predict_bbox><predict_classes><output_markdown>');

        expect(result.Elements.map((e) => e.Class)).toEqual([
            'PageHeader',
            'Title',
            'SectionHeader',
            'Text',
        ]);
        expect(result.Elements[1].BoundingBox).toEqual({ X: 0.09, Y: 0.1, Width: 0.71, Height: 0.045 });
        expect(result.Usage?.InputTokens).toBe(960);
    });

    it('should parse generic Markdown OCR output from non-Nemotron vision endpoints without bounding boxes', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify(GENERIC_VISION_RESPONSE), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );
        vi.stubGlobal('fetch', fetchMock);

        const parser = new OpenAICompatibleDocumentParser('sk-local', 'qwen2.5-vl-7b', 'http://localhost:8080/v1');
        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 2,
        });

        expect(result.PageNumber).toBe(2);
        expect(result.Elements.map((e) => e.Class)).toEqual(['Title', 'Table']);
        expect(result.Elements[0].BoundingBox).toBeUndefined();
        expect(result.Elements[1].Text).toContain('| Hosting | $200 |');
    });

    it('should refuse execution with a clear error when no endpoint URL is configured', async () => {
        const parser = new OpenAICompatibleDocumentParser('');
        await expect(
            parser.ParsePage({ Image: SAMPLE_PNG, MimeType: 'image/png', PageNumber: 1 }),
        ).rejects.toThrow(/requires an endpoint URL/);
    });
});
