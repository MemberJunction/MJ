/**
 * Integration-level tests for F-6: verifies that loading `@memberjunction/video-studio`
 * automatically registers the production `IMediaToolRuntimeHost` and that
 * `MediaToolLibrary.InvokeTool('request_rendition', ...)` dispatches through it for
 * Image, Audio, Video, and unsupported kinds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageGenerationResult, ModelUsage } from '@memberjunction/ai';
import {
    GetMediaToolRuntimeHost,
    LoadMediaToolLibrary,
    MediaToolLibrary,
    RegisterMediaToolRuntimeHost,
} from '@memberjunction/ai-agents';
import type { ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { BaseEntity, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { BrandKitEngine } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    type MediaProjectSpec,
} from '@memberjunction/artifacts-core';

const {
    mockStoreFile,
    mockLinkFileToEntityRecord,
    mockReadStoredFile,
    mockReadStoredFileWithType,
    mockRunImageGeneration,
} = vi.hoisted(() => ({
    mockStoreFile: vi.fn(),
    mockLinkFileToEntityRecord: vi.fn(),
    mockReadStoredFile: vi.fn(),
    mockReadStoredFileWithType: vi.fn(),
    mockRunImageGeneration: vi.fn(),
}));

vi.mock('../storage.js', () => ({
    StoreFile: mockStoreFile,
    LinkFileToEntityRecord: mockLinkFileToEntityRecord,
    ReadStoredFile: mockReadStoredFile,
    ReadStoredFileWithType: mockReadStoredFileWithType,
    IsTerminalStorageError: vi.fn(() => false),
    VerifyDurableStorageAvailable: vi.fn().mockResolvedValue({ Available: true }),
    IsEphemeralFileID: vi.fn(() => false),
    GetEphemeralFileMetadata: vi.fn(() => undefined),
}));

vi.mock('@memberjunction/ai-prompts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-prompts')>();
    return {
        ...actual,
        AIImageGenerationRunner: class {
            public Provider?: IMetadataProvider;
            public RunImageGeneration = mockRunImageGeneration;
            public RunImageEdit = vi.fn();
        },
    };
});

// Load the real package entry point so its production side-effect registration executes!
import {
    CreateServerMediaToolRuntimeHost,
    RegisterDefaultMediaToolRuntimeHost,
    ServerMediaToolRuntimeHost,
    type StandaloneAudioBriefingWorkerModule,
} from '../index.js';

LoadMediaToolLibrary();

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_ID = '22222222-2222-4222-8222-222222222222';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID_PRIMARY = '44444444-4444-4444-8444-444444444444';
const FILE_ID_PEAKS = '55555555-5555-4555-8555-555555555555';
const FILE_ID_VTT = '66666666-6666-4666-8666-666666666666';
const RENDITION_ID = '77777777-7777-4777-8777-777777777777';

function createPngBytes(width: number, height: number): Buffer {
    const buf = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
}

function buildMockProvider(savedRenditions: Array<Record<string, unknown>>): IMetadataProvider {
    let seq = 1;
    return {
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return { Success: true, Results: [{ ID: VERSION_ID }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: AI Prompt Runs') {
                return { Success: true, Results: [{ ID: 'pr-img-1', Cost: 0.05 }] };
            }
            return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async <T extends BaseEntity>(entityName: string) => {
            if (entityName !== 'MJ: Artifact Renditions') {
                throw new Error(`Unexpected entity ${entityName}`);
            }
            const id = seq === 1 ? RENDITION_ID : `77777777-7777-4777-8777-77777777777${seq}`;
            const state: Record<string, unknown> = {
                ID: id,
                LatestResult: { Success: true, CompleteMessage: '' },
                NewRecord: vi.fn(() => {
                    seq++;
                }),
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => {
                    savedRenditions.push({ ...state });
                    return true;
                }),
            };
            return new Proxy(state, {
                get(target, prop) {
                    return target[prop as string];
                },
                set(target, prop, value) {
                    target[prop as string] = value;
                    return true;
                },
            }) as unknown as T;
        }),
    } as unknown as IMetadataProvider;
}

describe('ServerMediaToolRuntimeHost production registration & request_rendition dispatch (F-6)', () => {
    const contextUser = { ID: USER_ID, Name: 'Media Producer' } as UserInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(BrandKitEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([]);
        vi.spyOn(BrandKitEngine.Instance, 'GetKitsForCompany').mockReturnValue([]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        // Restore default production registration after each test
        RegisterDefaultMediaToolRuntimeHost();
    });

    it('auto-registers ServerMediaToolRuntimeHost when @memberjunction/video-studio is imported and dispatches Image request_rendition', async () => {
        const registeredHost = GetMediaToolRuntimeHost();
        expect(registeredHost).toBeInstanceOf(ServerMediaToolRuntimeHost);

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        mockStoreFile.mockResolvedValue(FILE_ID_PRIMARY);
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: createPngBytes(1280, 720), format: 'png' }];
        imgRes.usage = ModelUsage.ForMedia('Images', 0, 1);
        mockRunImageGeneration.mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-img-1',
            ModelID: 'model-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 120,
        });

        const spec = CreateImageMediaProjectSpec('img-host-1', 'Server Host Hero', {
            Objective: 'Launch graphic',
            Audience: 'Developers',
            Subject: 'Clean studio diagram',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        spec.Image.IterationsById['iter-plan'] = {
            IterationID: 'iter-plan',
            OrderKey: 'V',
            ParentIterationID: null,
            Prompt: 'Clean editorial diagram of modular architecture',
            EditMode: 'generate',
            CreatedAt: new Date().toISOString(),
        };

        const lib = new MediaToolLibrary();
        const ctx: ArtifactToolExecutionContext = {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
        };

        const toolRes = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-plan', format: 'png' },
            JSON.stringify(spec),
            ctx,
        );

        expect(toolRes.success, toolRes.errorMessage).toBe(true);
        const data = toolRes.data as {
            Status: string;
            RenditionID: string;
            FileID: string;
            updatedContent: string;
        };
        expect(data.Status).toBe('Ready');
        expect(data.RenditionID).toBe(RENDITION_ID);
        expect(data.FileID).toBe(FILE_ID_PRIMARY);
        expect(savedRenditions).toHaveLength(1);
        expect(savedRenditions[0]).toMatchObject({
            SourceArtifactVersionID: VERSION_ID,
            MediaKind: 'Image',
            Format: 'png',
            Width: 1280,
            Height: 720,
            FileID: FILE_ID_PRIMARY,
        });
        const updated = JSON.parse(data.updatedContent) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(Object.keys(updated.Image.VariantsById)).toHaveLength(1);
        expect(updated.RenditionsById?.[RENDITION_ID]?.FileID).toBe(FILE_ID_PRIMARY);
    });

    it('dispatches standalone Audio Briefing rendition through RenderStandaloneAudioBriefing (zero Chromium) and links peaks + VTT sidecars', async () => {
        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);

        mockReadStoredFile.mockResolvedValue(Buffer.from('FAKE-NARRATION-MP3'));
        mockStoreFile
            .mockResolvedValueOnce(FILE_ID_PRIMARY)
            .mockResolvedValueOnce(FILE_ID_PEAKS)
            .mockResolvedValueOnce(FILE_ID_VTT);
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const renderAudioSpy = vi.fn().mockResolvedValue({
            OutputPath: '/tmp/out.mp3',
            Format: 'mp3',
            MimeType: 'audio/mpeg',
            AudioBytes: Buffer.from('FAKE-MP3-DELIVERED'),
            SizeBytes: 18,
            DurationSeconds: 4.5,
            WaveformPeaksJson: JSON.stringify({ Version: 1, Peaks: [0.2, 0.8] }),
            CaptionsVtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:04.500\nWelcome to the briefing.\n',
            UsedChromium: false,
        });
        const fakeWorker: StandaloneAudioBriefingWorkerModule = {
            CreateFfmpegRunner: vi.fn(() => vi.fn()),
            RenderStandaloneAudioBriefing: renderAudioSpy,
        };

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => fakeWorker,
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const audioSpec = CreateAudioMediaProjectSpec('aud-host-1', 'Q4 Executive Briefing', {
            Objective: 'Share highlights',
            Audience: 'Leadership',
            FormatStyle: 'briefing',
        });
        audioSpec.Audio.BeatsById['beat-1'] = {
            BeatID: 'beat-1',
            OrderKey: 'V',
            Label: 'Opening',
            DurationTicks: 4500,
        };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Welcome to the briefing.';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            AudioFileID: '88888888-8888-4888-8888-888888888888',
            DurationTicks: 4500,
        };

        const lib = new MediaToolLibrary();
        const res = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
        });

        expect(res.success, res.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledOnce();
        expect(res.data).toMatchObject({
            Status: 'Ready',
            RenditionID: RENDITION_ID,
            FileID: FILE_ID_PRIMARY,
            RecipeKey: 'audio-mp3-briefing',
        });
        expect(savedRenditions[0]).toMatchObject({
            MediaKind: 'Audio',
            Format: 'mp3',
            DurationSeconds: 4.5,
            FileID: FILE_ID_PRIMARY,
        });
        expect(mockLinkFileToEntityRecord).toHaveBeenCalledWith(
            expect.objectContaining({
                FileID: FILE_ID_PEAKS,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID,
            }),
        );
        expect(mockLinkFileToEntityRecord).toHaveBeenCalledWith(
            expect.objectContaining({
                FileID: FILE_ID_VTT,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID,
            }),
        );
    });

    it('returns a structured Unsupported result for Video when the Video Studio agent is not registered, and for unknown media kinds', async () => {
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'GetAgentByName').mockReturnValue(undefined);

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);

        const videoSpec = CreateVideoMediaProjectSpec('vid-host-1', 'Product Film', {
            OneSentence: 'Launch film',
            Audience: 'Buyers',
            Purpose: 'Announce product',
            TargetDurationTicks: 10000,
            Formats: ['16:9'],
        });

        const lib = new MediaToolLibrary();
        const videoRes = await lib.InvokeTool('request_rendition', {}, JSON.stringify(videoSpec), {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
        });
        expect(videoRes.success).toBe(true);
        expect(videoRes.data).toMatchObject({
            Queued: false,
            Status: 'Unsupported',
        });

        // Direct unknown kind check on the host itself
        const host = GetMediaToolRuntimeHost()!;
        const unknownOutcome = await host.RequestRendition({
            Spec: { ...videoSpec, MediaKind: 'hologram' as unknown as 'video' },
            ArtifactID: ARTIFACT_ID,
            ContextUser: contextUser,
            Provider: provider,
        });
        expect(unknownOutcome).toMatchObject({
            Queued: false,
            Status: 'Unsupported',
        });
        expect(unknownOutcome.Message).toContain('hologram');
    });
});
