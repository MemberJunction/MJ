import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaDocumentParser } from '../models/ollama-document-parser';

const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** Synthetic fixture modeled on the documented Ollama `/api/chat` response shape for `glm-ocr`. */
const OLLAMA_GLM_OCR_FIXTURE = {
    model: 'glm-ocr',
    created_at: '2026-12-17T12:00:00.000Z',
    message: {
        role: 'assistant',
        content: [
            '# Scanned Lab Report',
            '',
            '## Summary',
            '',
            'All water samples tested below detection thresholds.',
            '',
            '| Sample | pH | Turbidity |',
            '| --- | --- | --- |',
            '| S-1 | 7.2 | 0.4 NTU |',
            '| S-2 | 7.1 | 0.3 NTU |',
        ].join('\n'),
    },
    done: true,
    prompt_eval_count: 640,
    eval_count: 74,
};

describe('OllamaDocumentParser', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        delete process.env['OLLAMA_BASE_URL'];
        delete process.env['OLLAMA_HOST'];
    });

    it('should advertise keyless local execution and SupportsBoundingBoxes=false', () => {
        const parser = new OllamaDocumentParser('');
        expect(parser.RequiresAPIKey).toBe(false);
        expect(parser.SupportsBoundingBoxes).toBe(false);
        expect(parser.BaseURL).toBe('http://localhost:11434');
    });

    it('should parse an Ollama glm-ocr response into structured elements with no bounding boxes', async () => {
        const parser = new OllamaDocumentParser(
            JSON.stringify({ endpoint: 'http://ollama.internal:11434' }),
            'glm-ocr',
        );
        expect(parser.BaseURL).toBe('http://ollama.internal:11434');

        const chatSpy = vi.spyOn(parser.OllamaClient, 'chat').mockResolvedValue(OLLAMA_GLM_OCR_FIXTURE as never);

        const result = await parser.ParsePage({
            Image: SAMPLE_PNG,
            MimeType: 'image/png',
            PageNumber: 1,
        });

        expect(chatSpy).toHaveBeenCalledTimes(1);
        const sent = chatSpy.mock.calls[0][0] as { model: string; messages: Array<{ images?: string[] }> };
        expect(sent.model).toBe('glm-ocr');
        expect(sent.messages[0].images).toEqual([Buffer.from(SAMPLE_PNG).toString('base64')]);

        expect(result.PageNumber).toBe(1);
        expect(result.Elements.map((e) => e.Class)).toEqual(['Title', 'SectionHeader', 'Text', 'Table']);
        expect(result.Elements.every((e) => e.BoundingBox === undefined)).toBe(true);
        expect(result.Markdown).toContain('| S-1 | 7.2 | 0.4 NTU |');
        expect(result.Usage?.InputTokens).toBe(640);
        expect(result.Usage?.OutputTokens).toBe(74);
    });
});
