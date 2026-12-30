import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import { BaseTextToSpeech, SpeechResult } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';

const mockModels = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const mockPrompts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const mockRunTextToSpeech = vi.hoisted(() => vi.fn());
const mockHasCredentials = vi.hoisted(() => vi.fn());
const mockResolveCredential = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Models() {
                return mockModels;
            },
            get Prompts() {
                return mockPrompts;
            },
            IsInferenceProvider: () => true,
        },
    },
}));

vi.mock('@memberjunction/ai-prompts', () => {
    class MockAITextToSpeechRunner {
        public static readonly DEFAULT_PROMPT_NAME = 'Default Text To Speech';
        public Provider: unknown;

        protected HasCredentialsAvailable(
            driverClass: string,
            promptId: string | undefined,
            modelId: string | undefined,
            vendorId: string | undefined,
        ): boolean {
            return Boolean(mockHasCredentials(driverClass, promptId, modelId, vendorId));
        }

        protected async ResolveCredentialForExecution(
            driverClass: string,
            promptId: string | undefined,
            modelId: string | undefined,
            vendorId: string | undefined,
        ): Promise<string> {
            return String(await mockResolveCredential(driverClass, promptId, modelId, vendorId));
        }

        public async RunTextToSpeech(params: Record<string, unknown>): Promise<Record<string, unknown>> {
            return mockRunTextToSpeech(params);
        }
    }
    return {
        AITextToSpeechRunner: MockAITextToSpeechRunner,
    };
});

import {
    MediaStudioGetTTSCatalogServerOperation,
    MediaStudioPreviewTTSVoiceServerOperation,
    ResetMediaStudioTTSVoiceCache,
} from '../operations/tts-catalog.operation.js';

const OPENAI_MODEL_ID = 'F2B9433E-F36B-1410-8DA0-00021F8B792E';
const ELEVEN_MODEL_ID = '76D7649A-8C1D-4E54-9680-1141CF7EB26B';
const GEMINI_MODEL_ID = 'B7CF86E7-F3AF-4A15-9A7D-D038D7D36EFB';

const mockUser = { ID: 'user-1', Name: 'Studio User', Email: 'studio@example.com' } as UserInfo;
const mockProvider = {} as IMetadataProvider;
const makeServerContext = (): RemoteOpServerContext => ({
    provider: mockProvider,
    user: mockUser,
    emitProgress: () => undefined,
});

describe('MediaStudio TTS Catalog & Preview Remote Operations', () => {
    beforeEach(() => {
        ResetMediaStudioTTSVoiceCache();
        mockModels.length = 0;
        mockPrompts.length = 0;
        mockRunTextToSpeech.mockReset();
        mockHasCredentials.mockReset();
        mockResolveCredential.mockReset();

        mockPrompts.push({ ID: 'prompt-tts', Name: 'Default Text To Speech' });
        mockModels.push(
            {
                ID: ELEVEN_MODEL_ID,
                Name: 'Eleven v4',
                Description: 'Expressive studio voice synthesis',
                APIName: 'eleven_v4',
                AIModelType: 'TTS',
                IsActive: true,
                PowerRank: 95,
                SpeedRank: 60,
                ModelVendors: [
                    {
                        VendorID: 'vendor-eleven',
                        Vendor: 'Eleven Labs',
                        DriverClass: 'ElevenLabsAudioGenerator',
                        APIName: 'eleven_v4',
                        Priority: 10,
                        Status: 'Active',
                    },
                ],
            },
            {
                ID: OPENAI_MODEL_ID,
                Name: 'OpenAI TTS',
                Description: 'Instruction-steerable modern voice synthesis',
                APIName: 'gpt-4o-mini-tts',
                AIModelType: 'TTS',
                IsActive: true,
                PowerRank: 85,
                SpeedRank: 85,
                ModelVendors: [
                    {
                        VendorID: 'vendor-openai',
                        Vendor: 'OpenAI',
                        DriverClass: 'OpenAIAudioGenerator',
                        APIName: 'gpt-4o-mini-tts',
                        Priority: 10,
                        Status: 'Active',
                    },
                ],
            },
            {
                ID: GEMINI_MODEL_ID,
                Name: 'Gemini 3.1 Flash TTS',
                Description: 'Fast Google native speech synthesis',
                APIName: 'gemini-3.1-flash-tts-preview',
                AIModelType: 'TTS',
                IsActive: true,
                PowerRank: 80,
                SpeedRank: 92,
                ModelVendors: [
                    {
                        VendorID: 'vendor-google',
                        Vendor: 'Google',
                        DriverClass: 'GeminiAudioGenerator',
                        APIName: 'gemini-3.1-flash-tts-preview',
                        Priority: 10,
                        Status: 'Active',
                    },
                ],
            },
            {
                ID: 'llm-ignored',
                Name: 'Claude Opus',
                AIModelType: 'LLM',
                IsActive: true,
                PowerRank: 100,
                SpeedRank: 50,
                ModelVendors: [],
            },
        );
    });

    it('lists active TTS catalog models sorted by configured status then PowerRank and merges live driver voices', async () => {
        mockHasCredentials.mockImplementation((driverClass: string) => driverClass === 'OpenAIAudioGenerator');
        mockResolveCredential.mockResolvedValue('sk-test');
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'TryCreateInstance').mockImplementation((base, key) => {
            if (base === BaseTextToSpeech && key === 'OpenAIAudioGenerator') {
                return {
                    Resolved: true,
                    Instance: {
                        GetVoices: async () => [
                            { id: 'coral', name: 'Coral Live', description: 'Live broadcast host', previewUrl: 'https://cdn.example/coral.mp3' },
                            { id: 'custom-studio', name: 'Custom Studio', description: 'Brand custom voice' },
                        ],
                    } as unknown as BaseTextToSpeech,
                };
            }
            return { Resolved: false, Instance: undefined as unknown as BaseTextToSpeech };
        });

        const op = new MediaStudioGetTTSCatalogServerOperation();
        const opRes = await op.ExecuteServer({ IncludeUnconfigured: true, RefreshVoices: true }, makeServerContext());
        expect(opRes.Success).toBe(true);
        const result = opRes.Output!;

        expect(result.Success).toBe(true);
        expect(result.Models).toHaveLength(3);
        // Configured OpenAI model sorts ahead of unconfigured higher-PowerRank Eleven v4
        expect(result.Models[0].ModelID).toBe(OPENAI_MODEL_ID);
        expect(result.Models[0].Vendors.some((v) => v.IsConfigured)).toBe(true);
        expect(result.Models[0].Capabilities.SupportsInstructions).toBe(true);
        expect(result.Models[0].Voices[0].VoiceID).toBe('coral');
        expect(result.Models[0].Voices[0].PreviewUrl).toBe('https://cdn.example/coral.mp3');
        expect(result.Models[0].Voices.some((v) => v.VoiceID === 'custom-studio')).toBe(true);
        // Unconfigured models still carry curated default voices & provider-specific capabilities
        const eleven = result.Models.find((m) => m.ModelID === ELEVEN_MODEL_ID);
        expect(eleven?.Capabilities.SupportsStability).toBe(true);
        expect(eleven?.Voices.length).toBeGreaterThan(0);

        vi.restoreAllMocks();
    });

    it('synthesizes a clamped voice preview via AITextToSpeechRunner and detects WAV/MP3 MIME type', async () => {
        const fakeMp3 = Buffer.concat([Buffer.from('ID3'), Buffer.from('PREVIEW-AUDIO')]);
        const speech = new SpeechResult();
        speech.success = true;
        speech.data = fakeMp3;
        speech.content = fakeMp3.toString('base64');

        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            SpeechResult: speech,
            ModelName: 'OpenAI TTS',
            DriverClass: 'OpenAIAudioGenerator',
        });

        const op = new MediaStudioPreviewTTSVoiceServerOperation();
        const opRes = await op.ExecuteServer(
            {
                ModelID: OPENAI_MODEL_ID,
                VendorID: 'vendor-openai',
                VoiceID: 'coral',
                Text: 'A'.repeat(300),
                Speed: 1.15,
                Stability: 0.7, // unsupported by OpenAI; should be stripped by capability clamping
                Instructions: 'Warm executive tone',
            },
            makeServerContext(),
        );
        expect(opRes.Success).toBe(true);
        const result = opRes.Output!;

        expect(result.Success).toBe(true);
        expect(result.MimeType).toBe('audio/mpeg');
        expect(result.AudioBase64).toBe(fakeMp3.toString('base64'));
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        const sent = mockRunTextToSpeech.mock.calls[0][0] as Record<string, unknown>;
        expect((sent['text'] as string).length).toBe(240);
        expect(sent['ModelID']).toBe(OPENAI_MODEL_ID);
        expect(sent['VendorID']).toBe('vendor-openai');
        expect(sent['instructions']).toBe('Warm executive tone');
        expect(sent['voice_settings']).toEqual({ speed: 1.15 });
    });

    it('rejects preview requests for unknown or inactive TTS models and mismatched vendors', async () => {
        const op = new MediaStudioPreviewTTSVoiceServerOperation();
        const opRes = await op.ExecuteServer(
            { ModelID: '00000000-0000-0000-0000-000000000000', VoiceID: 'coral' },
            makeServerContext(),
        );
        expect(opRes.Success).toBe(true);
        const res = opRes.Output!;
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/not found or is inactive/i);

        const badVendorRes = await op.ExecuteServer(
            { ModelID: OPENAI_MODEL_ID, VendorID: 'vendor-nonexistent', VoiceID: 'coral' },
            makeServerContext(),
        );
        expect(badVendorRes.Success).toBe(true);
        expect(badVendorRes.Output?.Success).toBe(false);
        expect(badVendorRes.Output?.ErrorMessage).toMatch(/not an active inference vendor/i);
        expect(mockRunTextToSpeech).not.toHaveBeenCalled();
    });
});
