import { describe, expect, it, vi } from 'vitest';
import { GeminiEmbedding } from '../geminiEmbedding';

describe('GeminiEmbedding.GetFileCapabilities', () => {
    it('declares MaxVideoDurationSeconds (120), MaxAudioDurationSeconds (80), and MaxPdfPages (6) for gemini-embedding-2', () => {
        const driver = new GeminiEmbedding('test-api-key');
        const caps = driver.GetFileCapabilities('gemini-embedding-2-exp');
        expect(caps?.MaxVideoDurationSeconds).toBe(120);
        expect(caps?.MaxAudioDurationSeconds).toBe(80);
        expect(caps?.MaxPdfPages).toBe(6);
        expect(caps?.SupportedMimeTypes).toContain('video/mp4');
        expect(caps?.SupportedMimeTypes).toContain('audio/mpeg');
        expect(caps?.SupportedMimeTypes).toContain('application/pdf');
    });

    it('preserves 0-arg backwards compatibility by returning gemini-embedding-2 caps when modelName is omitted', () => {
        const driver = new GeminiEmbedding('test-api-key');
        const caps = driver.GetFileCapabilities();
        expect(caps?.MaxVideoDurationSeconds).toBe(120);
        expect(caps?.MaxAudioDurationSeconds).toBe(80);
        expect(caps?.MaxPdfPages).toBe(6);
    });

    it('returns null (text-only) for text-only Gemini models like gemini-embedding-001 and rejects media in EmbedContent before calling the API', async () => {
        const driver = new GeminiEmbedding('test-api-key');
        expect(driver.GetFileCapabilities('gemini-embedding-001')).toBeNull();
        expect(driver.GetFileCapabilities('text-embedding-004')).toBeNull();

        const apiSpy = vi.spyOn(driver.GeminiClient.models, 'embedContent');
        const res = await driver.EmbedContent({
            model: 'gemini-embedding-001',
            content: [{ type: 'video_url', content: 'data:video/mp4;base64,AAAA', mimeType: 'video/mp4' }],
        });
        expect(res.vector).toEqual([]);
        expect(apiSpy).not.toHaveBeenCalled();
    });
});
