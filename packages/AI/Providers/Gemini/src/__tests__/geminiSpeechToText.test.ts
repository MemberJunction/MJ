import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const googleGenAIConstructorSpy = vi.hoisted(() => vi.fn());
const generateContentMock = vi.hoisted(() => vi.fn());
const filesUploadMock = vi.hoisted(() => vi.fn());
const filesGetMock = vi.hoisted(() => vi.fn());
const filesDeleteMock = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
    GoogleGenAI: class {
        constructor(options: { apiKey?: string }) {
            googleGenAIConstructorSpy(options);
        }
        models = { generateContent: generateContentMock };
        files = {
            upload: filesUploadMock,
            get: filesGetMock,
            delete: filesDeleteMock,
        };
    },
}));

import { MJGlobal } from '@memberjunction/global';
import { BaseSpeechToText, BaseTextToSpeech, SpeechToTextParams } from '@memberjunction/ai';
import {
    DetectAudioMimeType,
    GeminiSpeechToText,
    MAX_INLINE_AUDIO_BYTES,
} from '../models/geminiSpeechToText';

interface GenerateContentCallArg {
    model: string;
    contents: Array<{
        text?: string;
        inlineData?: { mimeType: string; data: string };
        fileData?: { fileUri: string; mimeType: string };
    }>;
    config: {
        responseMimeType?: string;
        responseJsonSchema?: Record<string, unknown>;
        temperature?: number;
        abortSignal?: AbortSignal;
    };
}

interface CatalogVendorRow {
    fields: { VendorID?: string; TypeID?: string; APIName?: string; DriverClass?: string; Status?: string };
}

interface CatalogModel {
    fields: { Name: string; IsActive?: boolean };
    relatedEntities?: { 'MJ: AI Model Vendors'?: CatalogVendorRow[] };
}

function buildWavBuffer(payloadBytes = 16): Buffer {
    const buf = Buffer.alloc(12 + payloadBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(4 + payloadBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    return buf;
}

function buildId3Mp3Buffer(): Buffer {
    return Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
}

function makeJsonResponse(
    payload: Record<string, unknown>,
    usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        cachedContentTokenCount?: number;
    }
) {
    return {
        candidates: [
            {
                finishReason: 'STOP',
                content: { parts: [{ text: JSON.stringify(payload) }] },
            },
        ],
        usageMetadata,
    };
}

function findCatalogFile(): string {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (;;) {
        const candidate = join(dir, 'metadata', 'ai-models', '.ai-models.json');
        if (existsSync(candidate)) {
            return candidate;
        }
        const parent = dirname(dir);
        if (parent === dir) {
            throw new Error('metadata/ai-models/.ai-models.json not found above the Gemini package');
        }
        dir = parent;
    }
}

function catalogGeminiSttApiNames(): Set<string> {
    const models = JSON.parse(readFileSync(findCatalogFile(), 'utf8')) as CatalogModel[];
    const names = new Set<string>();
    for (const model of models) {
        if (!model.fields.IsActive) continue;
        for (const row of model.relatedEntities?.['MJ: AI Model Vendors'] ?? []) {
            const f = row.fields;
            if (
                f.VendorID === '@lookup:MJ: AI Vendors.Name=Google' &&
                f.TypeID === '@lookup:MJ: AI Vendor Type Definitions.Name=Inference Provider' &&
                f.DriverClass === 'GeminiSpeechToText' &&
                f.Status === 'Active' &&
                f.APIName
            ) {
                names.add(f.APIName);
            }
        }
    }
    return names;
}

describe('GeminiSpeechToText', () => {
    let driver: GeminiSpeechToText;

    beforeEach(() => {
        googleGenAIConstructorSpy.mockReset();
        generateContentMock.mockReset();
        filesUploadMock.mockReset();
        filesGetMock.mockReset();
        filesDeleteMock.mockReset();
        filesDeleteMock.mockResolvedValue({});
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        driver = new GeminiSpeechToText('AIza-test-secret-key-99999');
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('ClassFactory registration', () => {
        it('resolves through ClassFactory under BaseSpeechToText with key GeminiSpeechToText', () => {
            const resolved = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseSpeechToText>(
                BaseSpeechToText,
                'GeminiSpeechToText',
                'test-key'
            );

            expect(resolved.Resolved).toBe(true);
            expect(resolved.Instance).toBeInstanceOf(GeminiSpeechToText);
        });

        it('is not registered under BaseTextToSpeech', () => {
            expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseTextToSpeech, 'GeminiSpeechToText')).toBeNull();
        });
    });

    describe('DetectAudioMimeType', () => {
        it('detects MIME type from file extensions and magic bytes', () => {
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'meeting.wav')).toBe('audio/wav');
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'clip.MP3')).toBe('audio/mpeg');
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'memo.m4a')).toBe('audio/mp4');
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'voice.ogg')).toBe('audio/ogg');
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'capture.webm')).toBe('audio/webm');
            expect(DetectAudioMimeType(Buffer.from([0x00]), 'studio.flac')).toBe('audio/flac');

            expect(DetectAudioMimeType(buildWavBuffer())).toBe('audio/wav');
            expect(DetectAudioMimeType(buildId3Mp3Buffer())).toBe('audio/mpeg');
            expect(DetectAudioMimeType(Buffer.from('fLaC\x00\x00\x00\x22', 'ascii'))).toBe('audio/flac');
            expect(DetectAudioMimeType(Buffer.from('OggS\x00\x02', 'ascii'))).toBe('audio/ogg');
            expect(DetectAudioMimeType(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]))).toBe('audio/webm');
            expect(DetectAudioMimeType(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBe('audio/mp4');
            expect(DetectAudioMimeType(Buffer.from([0x01, 0x02, 0x03]), undefined, 'audio/ogg')).toBe('audio/ogg');
        });
    });

    describe('input formats & non-diarized transcription', () => {
        it('transcribes WAV Buffer inline and maps non-diarized segments, Cloud locality, and token usage', async () => {
            generateContentMock.mockResolvedValue(
                makeJsonResponse(
                    {
                        text: 'Hello team, welcome to the sync.',
                        durationSeconds: 4.2,
                        segments: [
                            { startMs: 0, endMs: 1800, text: 'Hello team,' },
                            { startMs: 1800, endMs: 4200, text: 'welcome to the sync.' },
                        ],
                    },
                    {
                        promptTokenCount: 1200,
                        candidatesTokenCount: 80,
                        thoughtsTokenCount: 20,
                        cachedContentTokenCount: 200,
                    }
                )
            );

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            params.fileName = 'standup.wav';
            params.language = 'en';
            params.prompt = 'MemberJunction, MJAPI';

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(true);
            expect(result.content).toBe('Hello team, welcome to the sync.');
            expect(result.ExecutionLocation).toBe('Cloud');
            expect(result.DiarizationMethod).toBe('None');
            expect(result.Segments).toEqual([
                { StartMs: 0, EndMs: 1800, Text: 'Hello team,', IsFinal: true },
                { StartMs: 1800, EndMs: 4200, Text: 'welcome to the sync.', IsFinal: true },
            ]);
            expect(result.usage?.promptTokens).toBe(1000);
            expect(result.usage?.cacheReadTokens).toBe(200);
            expect(result.usage?.completionTokens).toBe(100);
            expect(result.usage?.thinkingTokens).toBe(20);
            expect(result.DurationSeconds).toBe(4.2);

            const call = generateContentMock.mock.calls[0][0] as GenerateContentCallArg;
            expect(call.model).toBe('gemini-3.8-flash');
            expect(call.contents[0].inlineData?.mimeType).toBe('audio/wav');
            expect(call.contents[1].text).toContain('Primary spoken language (ISO 639-1): en.');
            expect(call.contents[1].text).toContain('MemberJunction, MJAPI');
            expect(call.contents[1].text).toContain('If the audio contains only silence');
            expect(call.config.responseMimeType).toBe('application/json');
            expect(call.config.responseJsonSchema).toBeDefined();
        });

        it('transcribes MP3 Uint8Array and base64 audioFile (including data-URL with MIME parameters) without fabricating Seconds usage', async () => {
            generateContentMock.mockResolvedValue(
                makeJsonResponse({ text: 'Quick voice memo.', durationSeconds: 2.5, segments: [] })
            );

            const uint8Params = new SpeechToTextParams();
            uint8Params.audioData = new Uint8Array(buildId3Mp3Buffer()) as unknown as Buffer;
            const res1 = await driver.SpeechToText(uint8Params);
            expect(res1.success).toBe(true);
            // Token-billed Gemini models leave usage undefined when usageMetadata is absent;
            // duration is reported via SpeechResult.DurationSeconds instead.
            expect(res1.usage).toBeUndefined();
            expect(res1.DurationSeconds).toBe(2.5);
            const call1 = generateContentMock.mock.calls[0][0] as GenerateContentCallArg;
            expect(call1.contents[0].inlineData?.mimeType).toBe('audio/mpeg');

            const b64Params = new SpeechToTextParams();
            b64Params.audioFile = `data:audio/webm;codecs=opus;base64,${Buffer.from('webm-bytes').toString('base64')}`;
            const res2 = await driver.SpeechToText(b64Params);
            expect(res2.success).toBe(true);
            const call2 = generateContentMock.mock.calls[1][0] as GenerateContentCallArg;
            expect(call2.contents[0].inlineData?.mimeType).toBe('audio/webm');
            expect(call2.contents[0].inlineData?.data).toBe(Buffer.from('webm-bytes').toString('base64'));
        });

        it('returns success with empty transcript and empty segments when Gemini reports silent audio as structured JSON', async () => {
            generateContentMock.mockResolvedValue(
                makeJsonResponse(
                    { text: '', segments: [] },
                    { promptTokenCount: 300, candidatesTokenCount: 10 }
                )
            );

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(true);
            expect(result.content).toBe('');
            expect(result.Segments).toEqual([]);
            expect(result.DiarizationMethod).toBe('None');
            expect(result.ExecutionLocation).toBe('Cloud');
            expect(result.usage?.promptTokens).toBe(300);
            expect(result.usage?.completionTokens).toBe(10);
        });
    });

    describe('speaker diarization', () => {
        it('prompts for speaker diarization, honors SpeakerCountHint, and sets CloudDiarization', async () => {
            generateContentMock.mockResolvedValue(
                makeJsonResponse(
                    {
                        text: 'Hi Alice. Hey Bob, ready to review?',
                        durationSeconds: 6.0,
                        segments: [
                            { startMs: 0, endMs: 2100, speakerKey: 'SPEAKER_00', speakerLabel: 'Speaker 1', text: 'Hi Alice.' },
                            { startMs: 2200, endMs: 6000, speakerLabel: 'Speaker 2', text: 'Hey Bob, ready to review?' },
                        ],
                    },
                    { promptTokenCount: 500, candidatesTokenCount: 60 }
                )
            );

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            params.Diarize = true;
            params.SpeakerCountHint = 2;

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(true);
            expect(result.DiarizationMethod).toBe('CloudDiarization');
            expect(result.ExecutionLocation).toBe('Cloud');
            expect(result.Segments).toEqual([
                {
                    StartMs: 0,
                    EndMs: 2100,
                    SpeakerKey: 'SPEAKER_00',
                    SpeakerLabel: 'Speaker 1',
                    Text: 'Hi Alice.',
                    IsFinal: true,
                },
                {
                    StartMs: 2200,
                    EndMs: 6000,
                    SpeakerKey: 'SPEAKER_01',
                    SpeakerLabel: 'Speaker 2',
                    Text: 'Hey Bob, ready to review?',
                    IsFinal: true,
                },
            ]);

            const call = generateContentMock.mock.calls[0][0] as GenerateContentCallArg;
            expect(call.contents[1].text).toContain('speaker diarization');
            expect(call.contents[1].text).toContain('Expected number of distinct speakers: approximately 2.');
        });
    });

    describe('version-gated temperature sampling', () => {
        it('omits temperature on Gemini 3.8+ models and includes it on pre-3.6 models', async () => {
            generateContentMock.mockResolvedValue(makeJsonResponse({ text: 'Sample', segments: [] }));

            const p38 = new SpeechToTextParams();
            p38.model = 'gemini-3.8-flash';
            p38.audioData = buildWavBuffer();
            p38.temperature = 0.2;
            await driver.SpeechToText(p38);

            const p35 = new SpeechToTextParams();
            p35.model = 'gemini-3.5-flash-lite';
            p35.audioData = buildWavBuffer();
            p35.temperature = 0.2;
            await driver.SpeechToText(p35);

            const call38 = generateContentMock.mock.calls[0][0] as GenerateContentCallArg;
            const call35 = generateContentMock.mock.calls[1][0] as GenerateContentCallArg;
            expect(call38.config.temperature).toBeUndefined();
            expect(call35.config.temperature).toBe(0.2);
        });
    });

    describe('plain-text fallback and fenced JSON', () => {
        it('returns success with raw text when Gemini responds with non-JSON prose', async () => {
            generateContentMock.mockResolvedValue({
                candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Plain text transcript fallback.' }] } }],
            });

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            params.Diarize = true;

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(true);
            expect(result.content).toBe('Plain text transcript fallback.');
            expect(result.Segments).toBeUndefined();
            expect(result.DiarizationMethod).toBe('None');
            expect(result.ExecutionLocation).toBe('Cloud');
        });

        it('parses JSON wrapped in markdown code fences', async () => {
            generateContentMock.mockResolvedValue({
                candidates: [
                    {
                        finishReason: 'STOP',
                        content: {
                            parts: [
                                {
                                    text: '```json\n{"text":"Fenced transcript","segments":[{"startMs":0,"endMs":1000,"text":"Fenced transcript"}]}\n```',
                                },
                            ],
                        },
                    },
                ],
            });

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(true);
            expect(result.content).toBe('Fenced transcript');
            expect(result.Segments).toHaveLength(1);
        });
    });

    describe('large audio Files API path', () => {
        it('uploads payloads over 18 MiB via Files API and deletes the remote file in finally even on error', async () => {
            const oversizedAudio = Buffer.alloc(MAX_INLINE_AUDIO_BYTES + 1024);
            oversizedAudio.write('RIFF', 0, 'ascii');
            oversizedAudio.write('WAVE', 8, 'ascii');

            filesUploadMock.mockResolvedValue({
                name: 'files/audio-123',
                uri: 'https://generativelanguage.googleapis.com/v1beta/files/audio-123',
                mimeType: 'audio/wav',
                state: 'ACTIVE',
            });
            generateContentMock.mockResolvedValueOnce(
                makeJsonResponse({ text: 'Long recording transcript.', segments: [] })
            );

            const params = new SpeechToTextParams();
            params.audioData = oversizedAudio;
            params.fileName = 'long-meeting.wav';

            const okResult = await driver.SpeechToText(params);
            expect(okResult.success).toBe(true);
            expect(okResult.content).toBe('Long recording transcript.');
            expect(filesUploadMock).toHaveBeenCalledTimes(1);
            expect(filesDeleteMock).toHaveBeenCalledWith({ name: 'files/audio-123' });
            const call = generateContentMock.mock.calls[0][0] as GenerateContentCallArg;
            expect(call.contents[0].fileData?.fileUri).toBe('https://generativelanguage.googleapis.com/v1beta/files/audio-123');

            // Verify cleanup still runs when generateContent fails
            filesDeleteMock.mockClear();
            generateContentMock.mockRejectedValueOnce(new Error('503 Service Unavailable'));
            const failResult = await driver.SpeechToText(params);
            expect(failResult.success).toBe(false);
            expect(filesDeleteMock).toHaveBeenCalledWith({ name: 'files/audio-123' });
        });
    });

    describe('error handling, secret redaction, and cancellation', () => {
        it('returns failure on empty audio without calling SDK', async () => {
            const params = new SpeechToTextParams();
            params.audioFile = '';

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(false);
            expect(result.errorMessage).toContain('audioData');
            expect(generateContentMock).not.toHaveBeenCalled();
        });

        it('returns failure on blank non-JSON output or safety block', async () => {
            generateContentMock.mockResolvedValueOnce({
                candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '   ' }] } }],
            });
            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();

            const emptyRes = await driver.SpeechToText(params);
            expect(emptyRes.success).toBe(false);
            expect(emptyRes.errorMessage).toContain('no text');

            generateContentMock.mockResolvedValueOnce({
                candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
            });
            const blockedRes = await driver.SpeechToText(params);
            expect(blockedRes.success).toBe(false);
            expect(blockedRes.errorMessage).toContain('SAFETY');
        });

        it('parses MJ Platform Credentials JSON ({"apiKey":"..."}) and redacts both inner and raw keys on errors', async () => {
            const innerSecret = 'AIza-platform-secret-77777';
            const rawJsonCred = JSON.stringify({ apiKey: innerSecret });
            const jsonDriver = new GeminiSpeechToText(rawJsonCred);

            generateContentMock.mockResolvedValueOnce(
                makeJsonResponse({ text: 'Credential works.', segments: [] })
            );
            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();

            const okRes = await jsonDriver.SpeechToText(params);
            expect(okRes.success).toBe(true);
            expect(googleGenAIConstructorSpy).toHaveBeenCalledWith({ apiKey: innerSecret });

            generateContentMock.mockRejectedValueOnce(
                new Error(`Auth failed for key ${innerSecret} and raw ${rawJsonCred}`)
            );
            const errRes = await jsonDriver.SpeechToText(params);
            expect(errRes.success).toBe(false);
            expect(errRes.errorMessage).not.toContain(innerSecret);
            expect(errRes.errorMessage).not.toContain(rawJsonCred);
            expect(errRes.errorMessage).toContain('[redacted]');
        });

        it('returns Authentication failure when MJ Platform Credentials JSON is malformed or missing apiKey', async () => {
            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();

            const malformedDriver = new GeminiSpeechToText('{"apiKey": "AIza-unterminated');
            const malformedRes = await malformedDriver.SpeechToText(params);
            expect(malformedRes.success).toBe(false);
            expect(malformedRes.errorInfo?.errorType).toBe('Authentication');
            expect(malformedRes.errorInfo?.canFailover).toBe(true);
            expect(malformedRes.errorMessage).not.toContain('AIza-unterminated');
            expect(generateContentMock).not.toHaveBeenCalled();

            const missingKeyDriver = new GeminiSpeechToText('{"endpoint": "https://example.test"}');
            const missingKeyRes = await missingKeyDriver.SpeechToText(params);
            expect(missingKeyRes.success).toBe(false);
            expect(missingKeyRes.errorInfo?.errorType).toBe('Authentication');
            expect(missingKeyRes.errorInfo?.canFailover).toBe(true);
            expect(missingKeyRes.errorMessage).toContain('apiKey');
            expect(generateContentMock).not.toHaveBeenCalled();
        });

        it('redacts the API key if an upstream error message echoes it', async () => {
            generateContentMock.mockRejectedValueOnce(
                new Error('Request failed for key AIza-test-secret-key-99999 with HTTP 403')
            );
            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();

            const result = await driver.SpeechToText(params);

            expect(result.success).toBe(false);
            expect(result.errorMessage).not.toContain('AIza-test-secret-key-99999');
            expect(result.errorMessage).toContain('[redacted]');
        });

        it('never calls SDK when CancellationToken is already aborted and classifies as Cancelled', async () => {
            const controller = new AbortController();
            controller.abort('user cancelled');

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            params.CancellationToken = controller.signal;

            const result = await driver.SpeechToText(params);

            expect(generateContentMock).not.toHaveBeenCalled();
            expect(result.success).toBe(false);
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.canFailover).toBe(false);
        });

        it('forwards CancellationToken as abortSignal and classifies mid-flight abort as Cancelled', async () => {
            const controller = new AbortController();
            generateContentMock.mockImplementationOnce(
                ({ config }: { config: { abortSignal?: AbortSignal } }) =>
                    new Promise((_, reject) => {
                        config.abortSignal?.addEventListener('abort', () =>
                            reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
                        );
                    })
            );

            const params = new SpeechToTextParams();
            params.audioData = buildWavBuffer();
            params.CancellationToken = controller.signal;

            const pending = driver.SpeechToText(params);
            await vi.waitFor(() => expect(generateContentMock).toHaveBeenCalledTimes(1));
            controller.abort('cancelled mid-flight');
            const result = await pending;

            expect(result.success).toBe(false);
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.canFailover).toBe(false);
        });
    });

    describe('GetModels, GetSupportedMethods, and AI model catalog parity', () => {
        it('advertises SpeechToText and GetModels', async () => {
            expect(await driver.GetSupportedMethods()).toEqual(['SpeechToText', 'GetModels']);
        });

        it('matches active Google GeminiSpeechToText rows in metadata/ai-models/.ai-models.json', async () => {
            const catalog = catalogGeminiSttApiNames();
            const advertised = (await driver.GetModels()).map((m) => m.id);

            expect(advertised.length).toBeGreaterThan(0);
            expect(advertised.filter((id) => !catalog.has(id))).toEqual([]);
        });
    });
});
