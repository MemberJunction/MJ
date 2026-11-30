import { describe, expect, it } from 'vitest';
import type { ChatMessageContentBlock } from '@memberjunction/ai';
import { GeminiLLM } from '../index.js';

describe('GeminiLLM.GetFileCapabilities', () => {
    it('advertises audio/mpeg, audio/flac, video/mpeg, and video/quicktime alongside image/pdf types so AIPromptRunner preserves them', () => {
        const llm = new GeminiLLM('test-key');
        const caps = llm.GetFileCapabilities();
        expect(caps).not.toBeNull();
        expect(caps!.SupportedMimeTypes).toEqual(
            expect.arrayContaining([
                'application/pdf',
                'image/png',
                'image/jpeg',
                'image/webp',
                'audio/mp3',
                'audio/mpeg',
                'audio/wav',
                'audio/ogg',
                'audio/flac',
                'video/mp4',
                'video/mpeg',
                'video/webm',
                'video/quicktime',
            ]),
        );
    });

    it('maps image_url, audio_url, video_url, and file_url data URIs to Gemini inlineData parts', () => {
        const payload = Buffer.from('sample-media-bytes').toString('base64');
        const blocks: ChatMessageContentBlock[] = [
            { type: 'text', content: 'Untrusted media header' },
            { type: 'image_url', content: `data:image/png;base64,${payload}`, mimeType: 'image/png' },
            { type: 'audio_url', content: `data:audio/mpeg;base64,${payload}`, mimeType: 'audio/mpeg' },
            { type: 'video_url', content: `data:video/mp4;base64,${payload}`, mimeType: 'video/mp4' },
            { type: 'file_url', content: `data:application/pdf;base64,${payload}`, mimeType: 'application/pdf' },
        ];
        const parts = GeminiLLM.MapMJContentToGeminiParts(blocks);
        expect(parts).toHaveLength(5);
        expect(parts[0]).toEqual({ text: 'Untrusted media header' });
        expect(parts[1]).toEqual({ inlineData: { mimeType: 'image/png', data: payload } });
        expect(parts[2]).toEqual({ inlineData: { mimeType: 'audio/mpeg', data: payload } });
        expect(parts[3]).toEqual({ inlineData: { mimeType: 'video/mp4', data: payload } });
        expect(parts[4]).toEqual({ inlineData: { mimeType: 'application/pdf', data: payload } });
    });
});
