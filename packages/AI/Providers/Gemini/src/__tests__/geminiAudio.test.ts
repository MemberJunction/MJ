import { beforeEach, describe, expect, it, vi } from 'vitest';

const generateContent = vi.hoisted(() => vi.fn());

const MockGoogleGenAI = vi.hoisted(() =>
    vi.fn().mockImplementation(function (this: Record<string, unknown>) {
        this.models = { generateContent };
    }),
);

vi.mock('@google/genai', () => ({
    GoogleGenAI: MockGoogleGenAI,
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: Function) => target,
    };
});

import { GeminiAudioGenerator, WrapPcmAsWav } from '../models/geminiAudio';

describe('GeminiAudioGenerator', () => {
    beforeEach(() => {
        generateContent.mockReset();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it('wraps raw L16 PCM output into a canonical RIFF/WAVE buffer with parsed sample rate', async () => {
        const rawPcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
        generateContent.mockResolvedValueOnce({
            candidates: [
                {
                    finishReason: 'STOP',
                    content: {
                        parts: [
                            {
                                inlineData: {
                                    mimeType: 'audio/L16;codec=pcm;rate=24000',
                                    data: rawPcm.toString('base64'),
                                },
                            },
                        ],
                    },
                },
            ],
            usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 120 },
        });

        const generator = new GeminiAudioGenerator('gemini-test-key');
        const res = await generator.CreateSpeech({
            text: 'Welcome to the executive briefing.',
            voice: 'Kore',
            model_id: 'gemini-3.1-flash-tts-preview',
            instructions: 'Calm, authoritative news anchor',
            voice_settings: { speed: 1.1 },
        });

        expect(res.success).toBe(true);
        expect(res.data).toBeDefined();
        expect(res.data!.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(res.data!.subarray(8, 12).toString('ascii')).toBe('WAVE');
        expect(res.data!.readUInt32LE(24)).toBe(24000);
        expect(res.data!.byteLength).toBe(44 + rawPcm.byteLength);
        expect(res.usage?.promptTokens).toBe(18);
        expect(res.usage?.completionTokens).toBe(120);

        const req = generateContent.mock.calls[0][0] as {
            model: string;
            contents: Array<{ parts: Array<{ text: string }> }>;
            config: {
                responseModalities: string[];
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
            };
        };
        expect(req.model).toBe('gemini-3.1-flash-tts-preview');
        expect(req.config.responseModalities).toEqual(['AUDIO']);
        expect(req.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
        expect(req.contents[0].parts[0].text).toContain('Calm, authoritative news anchor');
        expect(req.contents[0].parts[0].text).toContain('1.10x');
    });

    it('preserves already-encoded audio bytes when Gemini returns audio/mpeg or audio/wav', async () => {
        const fakeMp3 = Buffer.from('ID3FAKE-MP3-PAYLOAD');
        generateContent.mockResolvedValueOnce({
            candidates: [
                {
                    finishReason: 'STOP',
                    content: {
                        parts: [
                            {
                                inlineData: {
                                    mimeType: 'audio/mpeg',
                                    data: fakeMp3.toString('base64'),
                                },
                            },
                        ],
                    },
                },
            ],
        });

        const generator = new GeminiAudioGenerator('gemini-test-key');
        const res = await generator.CreateSpeech({ text: 'Hello world', voice: 'Aoede' });
        expect(res.success).toBe(true);
        expect(Buffer.compare(res.data!, fakeMp3)).toBe(0);
    });

    it('fails cleanly on empty text, blocked finishReason, or missing audio part', async () => {
        const generator = new GeminiAudioGenerator('gemini-test-key');
        const emptyRes = await generator.CreateSpeech({ text: '   ', voice: 'Kore' });
        expect(emptyRes.success).toBe(false);
        expect(emptyRes.errorMessage).toMatch(/non-empty text/i);

        generateContent.mockResolvedValueOnce({
            candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
        });
        const blockedRes = await generator.CreateSpeech({ text: 'Blocked test', voice: 'Kore' });
        expect(blockedRes.success).toBe(false);
        expect(blockedRes.errorMessage).toMatch(/SAFETY/);
    });

    it('lists prebuilt Gemini voices and TTS models', async () => {
        const generator = new GeminiAudioGenerator('gemini-test-key');
        const voices = await generator.GetVoices();
        const models = await generator.GetModels();
        expect(voices.map((v) => v.id)).toEqual(expect.arrayContaining(['Kore', 'Aoede', 'Sulafat', 'Charon']));
        expect(models[0].id).toBe('gemini-3.1-flash-tts-preview');
        expect(models[0].supportsTextToSpeech).toBe(true);
    });

    it('WrapPcmAsWav produces valid RIFF sizes', () => {
        const wav = WrapPcmAsWav(Buffer.alloc(100), 16000, 1);
        expect(wav.byteLength).toBe(144);
        expect(wav.readUInt32LE(4)).toBe(136);
        expect(wav.readUInt32LE(40)).toBe(100);
        expect(wav.readUInt32LE(24)).toBe(16000);
    });
});
