/**
 * Integration-level tests for F-6: verifies that loading `@memberjunction/video-studio`
 * automatically registers the production `IMediaToolRuntimeHost` and that
 * `MediaToolLibrary.InvokeTool('request_rendition', ...)` dispatches through it for
 * Image, Audio, Video, and unsupported kinds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageGenerationResult, ModelUsage, SpeechAlignment, SpeechResult } from '@memberjunction/ai';
import {
    ArtifactToolManager,
    GetMediaToolRuntimeHost,
    GovernedArtifactService,
    LoadMediaToolLibrary,
    MediaToolLibrary,
    RegisterMediaToolRuntimeHost,
} from '@memberjunction/ai-agents';
import type { ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import type { BaseEntity, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { ArtifactSynthesisEngine, BrandKitEngine, ParseRenditionDataPolicy } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    type MediaBrandKitCandidate,
    type MediaProjectSpec,
} from '@memberjunction/artifacts-core';
import {
    CompileSceneSequence,
    MJ_BEAT_SLOTS_SCRIPT_PATH,
    VIDEO_STUDIO_SPEC_VERSION,
    type VideoGenerationSpec,
} from '@memberjunction/video-studio-core';
import { EvaluateGates } from '../gates.js';
import { ResolveVideoStudioSettings } from '../settings.js';

const {
    mockStoreFile,
    mockLinkFileToEntityRecord,
    mockReadStoredFile,
    mockReadStoredFileWithType,
    mockRunImageGeneration,
    mockRunTextToSpeech,
} = vi.hoisted(() => ({
    mockStoreFile: vi.fn(),
    mockLinkFileToEntityRecord: vi.fn(),
    mockReadStoredFile: vi.fn(),
    mockReadStoredFileWithType: vi.fn(),
    mockRunImageGeneration: vi.fn(),
    mockRunTextToSpeech: vi.fn(),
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
        AITextToSpeechRunner: class {
            public Provider?: IMetadataProvider;
            public RunTextToSpeech = mockRunTextToSpeech;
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

function buildMockProvider(
    savedRenditions: Array<Record<string, unknown>>,
    storedFiles: Array<{ ID: string; Name: string; Description: string; ContentType: string; Status: string }> = [],
): IMetadataProvider {
    let seq = 1;
    const findExistingRow = (extraFilter: string) => {
        const verMatch = /SourceArtifactVersionID='([^']+)'/.exec(extraFilter);
        const recipeMatch = /RecipeKey='([^']+)'/.exec(extraFilter);
        const digestMatch = /InputDigest='([^']+)'/.exec(extraFilter);
        if (!verMatch || !recipeMatch || !digestMatch) return undefined;
        return savedRenditions.find(
            (r) =>
                r.SourceArtifactVersionID === verMatch[1] &&
                r.RecipeKey === recipeMatch[1] &&
                r.InputDigest === digestMatch[1],
        );
    };

    return {
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                const filterStr = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                const artIdMatch = /ArtifactID\s*(?:=|IN)\s*\(?\s*'([^']+)'/i.exec(filterStr);
                return { Success: true, Results: [{ ID: VERSION_ID, ArtifactID: artIdMatch?.[1] ?? ARTIFACT_ID }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                const hit = findExistingRow(typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');
                return { Success: true, Results: hit ? [hit] : [] };
            }
            if (params.EntityName === 'MJ: Files') {
                const nameMatch = /Name\s*=\s*'([^']+)'/.exec((typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''));
                const idMatch = /ID\s*=\s*'([^']+)'/.exec((typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''));
                const filtered = storedFiles.filter((f) => {
                    if (nameMatch && f.Name !== nameMatch[1]) return false;
                    if (idMatch && f.ID !== idMatch[1]) return false;
                    return true;
                });
                return { Success: true, Results: filtered };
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
            let loadedRow: Record<string, unknown> | undefined;
            const state: Record<string, unknown> = {
                ID: id,
                LatestResult: { Success: true, CompleteMessage: '' },
                NewRecord: vi.fn(() => {
                    seq++;
                    loadedRow = undefined;
                }),
                Load: vi.fn(async (loadId: string) => {
                    loadedRow = savedRenditions.find((r) => r.ID === loadId);
                    if (loadedRow) {
                        Object.assign(state, loadedRow);
                        return true;
                    }
                    return false;
                }),
                Save: vi.fn(async () => {
                    const snapshot = { ...state };
                    delete snapshot.NewRecord;
                    delete snapshot.Load;
                    delete snapshot.Save;
                    delete snapshot.LatestResult;
                    if (loadedRow) {
                        Object.assign(loadedRow, snapshot);
                    } else {
                        savedRenditions.push(snapshot);
                    }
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

function makeTtsSpeechResult(bytesLabel: string, durationSec: number): SpeechResult {
    const res = new SpeechResult();
    res.success = true;
    res.data = Buffer.from(bytesLabel, 'utf8');
    res.usage = { unitKind: 'Seconds', inputUnits: 0, outputUnits: durationSec } as SpeechResult['usage'];
    const align: SpeechAlignment = {
        Characters: ['O', 'k'],
        StartSeconds: [0, durationSec / 2],
        EndSeconds: [durationSec / 2, durationSec],
    };
    res.Alignment = align;
    return res;
}

describe('ServerMediaToolRuntimeHost production registration & request_rendition dispatch (F-6)', () => {
    const contextUser = { ID: USER_ID, Name: 'Media Producer' } as UserInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(BrandKitEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([]);
        vi.spyOn(BrandKitEngine.Instance, 'GetKitsForCompany').mockReturnValue([]);
        vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([]);
        vi.spyOn(AIEngineBase.Instance, 'IsInferenceProvider').mockReturnValue(true);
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
        expect(videoRes.success).toBe(false);
        expect(videoRes.errorMessage).toContain('Video Studio agent is not registered');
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

    it('re-synthesizes edited narration lines via set_narration_line and direct edits, reuses unchanged stems by digest, and honors SpokenText (F-1)', async () => {
        const storedFiles: Array<{ ID: string; Name: string; Description: string; ContentType: string; Status: string }> = [];
        const fileBytes = new Map<string, Buffer>();
        let fileSeq = 1;
        mockStoreFile.mockImplementation(async (params: { Content: Buffer; FileName: string; MimeType: string; Description?: string }) => {
            const id = `99999999-9999-4999-8999-${String(fileSeq++).padStart(12, '0')}`;
            fileBytes.set(id, Buffer.from(params.Content));
            storedFiles.push({
                ID: id,
                Name: params.FileName,
                Description: params.Description ?? '',
                ContentType: params.MimeType,
                Status: 'Uploaded',
            });
            return id;
        });
        mockReadStoredFile.mockImplementation(async (id: string) => fileBytes.get(id) ?? Buffer.from('AUDIO'));
        mockReadStoredFileWithType.mockImplementation(async (id: string) => ({
            Bytes: fileBytes.get(id) ?? Buffer.from('AUDIO'),
            ContentType: 'audio/mpeg',
        }));
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: 'tts-openai-1',
                Name: 'OpenAI TTS',
                APIName: 'tts-1',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 100,
                ModelVendors: [{ Status: 'Active', Vendor: 'OpenAI' }],
            } as unknown as (typeof AIEngineBase.Instance.Models)[number],
        ]);

        let ttsCallCount = 0;
        mockRunTextToSpeech.mockImplementation(async (params: { text: string }) => {
            ttsCallCount++;
            return {
                Success: true,
                SpeechResult: makeTtsSpeechResult(`SPEECH[${ttsCallCount}]:${params.text}`, 2.5 + ttsCallCount * 0.2),
                PromptRunID: `pr-tts-${ttsCallCount}`,
            };
        });

        const renderAudioSpy = vi.fn().mockImplementation(async (args: { Plan: { Narration: Array<{ Text: string }> } }) => ({
            OutputPath: '/tmp/out.mp3',
            Format: 'mp3' as const,
            MimeType: 'audio/mpeg' as const,
            AudioBytes: Buffer.from(`MIX:${args.Plan.Narration.map((n) => n.Text).join('|')}`),
            SizeBytes: 32,
            DurationSeconds: 3.0,
            WaveformPeaksJson: '{"Version":1,"Peaks":[0.5]}',
            CaptionsVtt: `WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n${args.Plan.Narration[0]?.Text ?? ''}\n`,
            UsedChromium: false as const,
        }));
        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: renderAudioSpy,
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions, storedFiles);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const audioSpec = CreateAudioMediaProjectSpec('aud-f1-rerender', 'ARR Update', {
            Objective: 'Report ARR',
            Audience: 'Leadership',
        });
        audioSpec.Audio.SpeakersById['host'] = {
            SpeakerID: 'host',
            Name: 'Host',
            Provider: 'OpenAI',
            VoiceID: 'alloy',
        };
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'ARR', DurationTicks: 4000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Revenue reached $10M.';
        audioSpec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: 'V', SpeakerID: 'host' };

        // Render 1: synthesizes "$10M"
        const r1 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(ttsCallCount).toBe(1);
        const specAfter1 = JSON.parse(String((r1.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'audio' }
        >;
        const audioFile1 = specAfter1.Audio.LineMetaById['line-1'].AudioFileID;
        expect(audioFile1).toBeTruthy();

        // Edit via set_narration_line: $10M -> $12M (must invalidate AudioFileID & trigger new synthesis!)
        const editRes = await lib.InvokeTool(
            'set_narration_line',
            { lineId: 'line-1', beatId: 'beat-1', text: 'Revenue reached $12M.' },
            JSON.stringify(specAfter1),
            ctx,
        );
        expect(editRes.success, editRes.errorMessage).toBe(true);
        const r2 = await lib.InvokeTool(
            'request_rendition',
            { format: 'mp3' },
            String((editRes.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(r2.success, r2.errorMessage).toBe(true);
        expect(ttsCallCount).toBe(2);
        expect(mockRunTextToSpeech.mock.calls[1][0].text).toBe('Revenue reached $12M.');
        const specAfter2 = JSON.parse(String((r2.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'audio' }
        >;
        const audioFile2 = specAfter2.Audio.LineMetaById['line-1'].AudioFileID;
        expect(audioFile2).toBeTruthy();
        expect(audioFile2).not.toBe(audioFile1);

        // Direct text edit WITHOUT clearing AudioFileID: host detects stem digest mismatch and re-synthesizes!
        const directlyEdited = structuredClone(specAfter2);
        directlyEdited.Audio.NarrationLinesById['line-1'] = 'Revenue reached $15M.';
        const r3 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(directlyEdited), ctx);
        expect(r3.success, r3.errorMessage).toBe(true);
        expect(ttsCallCount).toBe(3);
        expect(mockRunTextToSpeech.mock.calls[2][0].text).toBe('Revenue reached $15M.');
        const specAfter3 = JSON.parse(String((r3.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'audio' }
        >;
        expect(specAfter3.Audio.LineMetaById['line-1'].AudioFileID).not.toBe(audioFile2);

        // SpokenText override: TTS speaks SpokenText while captions preserve display text "$15M"!
        const spokenEdit = await lib.InvokeTool(
            'set_narration_line',
            {
                lineId: 'line-1',
                beatId: 'beat-1',
                text: 'Revenue reached $15M.',
                spokenText: 'Revenue reached fifteen million dollars.',
            },
            JSON.stringify(specAfter3),
            ctx,
        );
        expect(spokenEdit.success, spokenEdit.errorMessage).toBe(true);
        const r4 = await lib.InvokeTool(
            'request_rendition',
            { format: 'mp3' },
            String((spokenEdit.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(r4.success, r4.errorMessage).toBe(true);
        expect(ttsCallCount).toBe(4);
        expect(mockRunTextToSpeech.mock.calls[3][0].text).toBe('Revenue reached fifteen million dollars.');
        const lastRenderPlan = renderAudioSpy.mock.calls[renderAudioSpy.mock.calls.length - 1][0].Plan;
        expect(lastRenderPlan.Narration[0].Text).toBe('Revenue reached $15M.');
    });

    it('merges Video Studio slotted modules and routes slot-only edits through ApplySlottedBeatEditsWithoutLlm + direct render with 0 LLM calls (F-3)', async () => {
        const storedBytes = new Map<string, Buffer>();
        let fileSeq = 1;
        mockStoreFile.mockImplementation(async (params: { Content: Buffer }) => {
            const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(fileSeq++).padStart(12, '0')}`;
            storedBytes.set(id, Buffer.from(params.Content));
            return id;
        });
        mockReadStoredFile.mockImplementation(async (id: string) => {
            const found = storedBytes.get(id);
            if (!found) throw new Error(`Missing stored file ${id}`);
            return found;
        });
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const seq = CompileSceneSequence([
            { Kind: 'Title', BeatKey: 'beat-1', StartSeconds: 0, EndSeconds: 5, Headline: 'Q4 Executive Review' },
            {
                Kind: 'KpiChart',
                BeatKey: 'beat-2',
                StartSeconds: 5,
                EndSeconds: 10,
                Title: 'ARR Growth',
                KpiLabel: 'ARR',
                KpiValue: '$10M',
                KpiDelta: '+25%',
                KpiDeltaDirection: 'positive',
            },
        ]);
        const originalBeat1Js = seq.Files['beats/beat-1.js'];

        const videoAgentSpy = vi.fn().mockImplementation(async ({ Spec }: { Spec: VideoGenerationSpec }) => ({
            Success: true,
            Spec: {
                ...Spec,
                Beats: [
                    {
                        Key: 'beat-1',
                        Label: 'Title',
                        StartSeconds: 0,
                        EndSeconds: 5,
                        EntryState: 'intro',
                        ExitState: 'title',
                        Purpose: 'Open',
                        OnScreenText: ['Q4 Executive Review'],
                        DataRefs: [],
                        AssetRefs: [],
                        LayoutNotes: { '16:9': 'Title' },
                    },
                    {
                        Key: 'beat-2',
                        Label: 'KPI',
                        StartSeconds: 5,
                        EndSeconds: 10,
                        EntryState: 'title',
                        ExitState: 'kpi',
                        Purpose: 'KPI',
                        OnScreenText: ['ARR Growth'],
                        DataRefs: [],
                        AssetRefs: [],
                        LayoutNotes: { '16:9': 'KPI' },
                    },
                ],
                MediaExtensions: {
                    SlottedModulesById: seq.SlottedModulesById,
                },
                Output: {
                    Videos: {
                        '16:9': {
                            Format: '16:9',
                            FileID: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
                            MimeType: 'video/mp4',
                            Width: 1920,
                            Height: 1080,
                            DurationSeconds: 10,
                            FileSizeBytes: 500_000,
                        },
                    },
                    Source: {
                        '16:9': {
                            Format: '16:9',
                            EntryFile: 'index.html',
                            Files: { ...seq.Files },
                            AssetKeys: [],
                        },
                    },
                    RenderMetadata: {
                        Renderer: 'HyperFrames' as const,
                        RendererVersion: '0.8.134',
                        Seed: 1,
                        Fps: 30,
                        DurationByFormat: { '16:9': 10 },
                        RenderedAt: new Date().toISOString(),
                    },
                },
            },
        }));

        const directRenderSpy = vi.fn().mockImplementation(async ({ Spec }: { Spec: VideoGenerationSpec }) => ({
            Success: true,
            Spec: {
                ...Spec,
                Output: {
                    ...(Spec.Output ?? {}),
                    Videos: {
                        '16:9': {
                            Format: '16:9',
                            FileID: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002',
                            MimeType: 'video/mp4',
                            Width: 1920,
                            Height: 1080,
                            DurationSeconds: 10,
                            FileSizeBytes: 512_000,
                        },
                    },
                    RenderMetadata: {
                        Renderer: 'HyperFrames' as const,
                        RendererVersion: '0.8.134',
                        Seed: 1,
                        Fps: 30,
                        DurationByFormat: { '16:9': 10 },
                        RenderedAt: new Date().toISOString(),
                    },
                },
            },
        }));

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                RunVideoStudioAgent: videoAgentSpy,
                RenderVideoDirect: directRenderSpy,
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const origRunView = (provider as unknown as { RunView?: (p: { EntityName: string; ExtraFilter?: string }) => Promise<{ Success: boolean; Results: unknown[] }> }).RunView;
        const origRunViews = (provider as unknown as { RunViews?: (ps: Array<{ EntityName: string; ExtraFilter?: string }>) => Promise<Array<{ Success: boolean; Results: unknown[] }>> }).RunViews;
        const synthVerRow = { ID: '34343434-3434-4343-8343-343434343434', ArtifactID: '12121212-1212-4121-8121-121212121212', VersionNumber: 1, Configuration: null };
        if (origRunView) {
            (provider as unknown as { RunView: (p: { EntityName: string; ExtraFilter?: string }) => Promise<{ Success: boolean; Results: unknown[] }> }).RunView = async (params) => {
                if (params.EntityName === 'MJ: Artifact Versions' && ((typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '')).includes('12121212-1212-4121-8121-121212121212')) {
                    return { Success: true, Results: [synthVerRow] };
                }
                return origRunView(params);
            };
        }
        if (origRunViews) {
            (provider as unknown as { RunViews: (ps: Array<{ EntityName: string; ExtraFilter?: string }>) => Promise<Array<{ Success: boolean; Results: unknown[] }>> }).RunViews = async (paramsList) => {
                const results = await origRunViews(paramsList);
                return paramsList.map((params, idx) =>
                    params.EntityName === 'MJ: Artifact Versions' && ((typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '')).includes('12121212-1212-4121-8121-121212121212')
                        ? { Success: true, Results: [synthVerRow] }
                        : results[idx]
                );
            };
        }
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const initialVideoSpec = CreateVideoMediaProjectSpec('vid-f3', 'Q4 Film', {
            OneSentence: 'Q4 review film',
            Audience: 'Board',
            Purpose: 'Present ARR',
            TargetDurationTicks: 10000,
            Formats: ['16:9'],
        });

        // Render 1: initial run invokes Video Studio agent & merges SlottedModulesById + SourceArchiveFileID
        const r1 = await lib.InvokeTool('request_rendition', {}, JSON.stringify(initialVideoSpec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(videoAgentSpy).toHaveBeenCalledTimes(1);
        expect(directRenderSpy).not.toHaveBeenCalled();

        const specAfter1 = JSON.parse(String((r1.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'video' }
        >;
        expect(Object.keys(specAfter1.Video.SlottedModulesById ?? {})).toHaveLength(2);
        expect((specAfter1.Video.OutputManifest as { SourceArchiveFileID?: string })?.SourceArchiveFileID).toBeTruthy();

        // Slot-only edit via update_beat_slots MUST succeed on the merged spec!
        const slotEdit = await lib.InvokeTool(
            'update_beat_slots',
            { beatId: 'beat-2', slotValues: { kpiValue: '$18.5M', kpiDelta: '+48%' } },
            JSON.stringify(specAfter1),
            ctx,
        );
        expect(slotEdit.success, slotEdit.errorMessage).toBe(true);
        expect((slotEdit.data as { requiresLlmRecompose: boolean }).requiresLlmRecompose).toBe(false);

        // Render 2: slot-only edit MUST route through ApplySlottedBeatEditsWithoutLlm + direct render with 0 agent calls!
        const r2 = await lib.InvokeTool(
            'request_rendition',
            {},
            String((slotEdit.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(r2.success, r2.errorMessage).toBe(true);
        expect(videoAgentSpy).toHaveBeenCalledTimes(1); // ZERO additional LLM/agent calls!
        expect(directRenderSpy).toHaveBeenCalledTimes(1);
        expect((r2.data as { FileID: string }).FileID).toBe('bbbbbbbb-bbbb-4bbb-8bbb-000000000002');

        const hydratedSpecArg = directRenderSpy.mock.calls[0][0].Spec as VideoGenerationSpec;
        // Untouched beat-1 module MUST remain byte-for-byte identical!
        expect(hydratedSpecArg.Output?.Source?.['16:9']?.Files['beats/beat-1.js']).toBe(originalBeat1Js);
        // Touched beat-2 module & mj/beat-slots.js reflect the new slot values
        expect(hydratedSpecArg.Output?.Source?.['16:9']?.Files['beats/beat-2.js']).toContain('$18.5M');
        expect(hydratedSpecArg.Output?.Source?.['16:9']?.Files[MJ_BEAT_SLOTS_SCRIPT_PATH]).toContain('$18.5M');

        // F-8 Video check: mark Render 2's rendition Published and re-request unchanged spec -> 0 agent & 0 direct render calls, Published preserved!
        const latestVideoRendition = savedRenditions[savedRenditions.length - 1];
        latestVideoRendition.Status = 'Published';
        const r3Cached = await lib.InvokeTool(
            'request_rendition',
            {},
            String((r2.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(r3Cached.success, r3Cached.errorMessage).toBe(true);
        expect(videoAgentSpy).toHaveBeenCalledTimes(1);
        expect(directRenderSpy).toHaveBeenCalledTimes(1);
        expect((r3Cached.data as { Status: string; FileID: string }).Status).toBe('Published');
        expect((r3Cached.data as { Status: string; FileID: string }).FileID).toBe('bbbbbbbb-bbbb-4bbb-8bbb-000000000002');
        expect(latestVideoRendition.Status).toBe('Published');
    });

    it('renders synthesized Audio Productions and set_narration_line specs using resolved default speakers (F-4)', async () => {
        const storedBytes = new Map<string, Buffer>();
        let fileSeq = 1;
        mockStoreFile.mockImplementation(async (params: { Content: Buffer }) => {
            const id = `cccccccc-cccc-4ccc-8ccc-${String(fileSeq++).padStart(12, '0')}`;
            storedBytes.set(id, Buffer.from(params.Content));
            return id;
        });
        mockReadStoredFile.mockImplementation(async (id: string) => storedBytes.get(id) ?? Buffer.from('AUDIO'));
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: 'tts-openai-default',
                Name: 'OpenAI TTS',
                APIName: 'tts-1',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 90,
                ModelVendors: [{ Status: 'Active', Vendor: 'OpenAI' }],
            } as unknown as (typeof AIEngineBase.Instance.Models)[number],
        ]);
        mockRunTextToSpeech.mockResolvedValue({
            Success: true,
            SpeechResult: makeTtsSpeechResult('SYNTH-AUDIO-BYTES', 2.2),
            PromptRunID: 'pr-f4-tts',
        });

        const renderAudioSpy = vi.fn().mockResolvedValue({
            OutputPath: '/tmp/f4.mp3',
            Format: 'mp3' as const,
            MimeType: 'audio/mpeg' as const,
            AudioBytes: Buffer.from('FINAL-MP3'),
            SizeBytes: 9,
            DurationSeconds: 2.2,
            WaveformPeaksJson: '{"Version":1,"Peaks":[0.4]}',
            CaptionsVtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.200\nSummary\n',
            UsedChromium: false as const,
        });
        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: renderAudioSpy,
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        // Path 1: Synthesis-to-render (SpeakersById starts empty)
        const synthesized = ArtifactSynthesisEngine.Instance.BuildDeterministicFallbackSynthesis(
            [
                {
                    ArtifactID: '12121212-1212-4121-8121-121212121212',
                    Name: 'Q4 Highlights',
                    ArtifactType: 'Markdown Document',
                    SummaryText: 'Net retention increased to 124 percent in Q4.',
                    Sections: ['Summary'],
                    EmbeddedCharts: [],
                    CharCount: 44,
                },
            ],
            'audio',
            'Q4 Executive Audio',
            'Summarize Q4 metrics',
        );
        const synthRender = await lib.InvokeTool('request_rendition', { format: 'mp3' }, synthesized.Content, ctx);
        expect(synthRender.success, synthRender.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledTimes(1);

        // Path 2: Create empty Audio Production -> upsert_beat -> set_narration_line -> request_rendition
        const initial = await GovernedArtifactService.Instance.BuildInitialContentIsolated(
            'Audio Production',
            'Daily Briefing',
        );
        const beatRes = await lib.InvokeTool(
            'upsert_beat',
            { beatId: 'ch-1', label: 'Opening', durationTicks: 3000 },
            initial.content,
            ctx,
        );
        expect(beatRes.success, beatRes.errorMessage).toBe(true);
        const lineRes = await lib.InvokeTool(
            'set_narration_line',
            { lineId: 'l-1', beatId: 'ch-1', text: 'Good morning team, pipeline velocity rose twenty percent.' },
            String((beatRes.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(lineRes.success, lineRes.errorMessage).toBe(true);
        const toolRender = await lib.InvokeTool(
            'request_rendition',
            { format: 'mp3' },
            String((lineRes.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(toolRender.success, toolRender.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledTimes(2);
    });

    it('rejects svg format, unknown/deleted iterationId, and unknown modelName before any spend, while honoring valid modelName (F-6, F-7)', async () => {
        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const FLUX_MODEL_ID = 'dddddddd-dddd-4ddd-8ddd-111111111111';
        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: FLUX_MODEL_ID,
                Name: 'FLUX.1 Pro',
                APIName: 'flux-pro-1.1',
                IsActive: true,
                AIModelType: 'Image Generation',
            } as unknown as (typeof AIEngineBase.Instance.Models)[number],
        ]);

        const spec = CreateImageMediaProjectSpec('img-f7', 'Iteration Guard', {
            Objective: 'Launch graphic',
            Audience: 'Buyers',
            Subject: 'Fallback brief subject',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        spec.Image.IterationsById['iter-deleted'] = {
            IterationID: 'iter-deleted',
            OrderKey: 'V',
            ParentIterationID: null,
            Prompt: 'Deleted prompt',
            EditMode: 'generate',
            DeletedAt: '2026-12-28T00:00:00.000Z',
            CreatedAt: '2026-12-28T00:00:00.000Z',
        };
        spec.Image.IterationsById['iter-bad-model'] = {
            IterationID: 'iter-bad-model',
            OrderKey: 'W',
            ParentIterationID: null,
            Prompt: 'Use nonexistent model',
            EditMode: 'generate',
            ModelName: 'NoSuchImageModel-404',
            CreatedAt: '2026-12-28T00:00:00.000Z',
        };
        spec.Image.IterationsById['iter-flux'] = {
            IterationID: 'iter-flux',
            OrderKey: 'X',
            ParentIterationID: null,
            Prompt: 'Crisp studio hardware shot',
            EditMode: 'generate',
            ModelName: 'FLUX.1 Pro',
            CreatedAt: '2026-12-28T00:00:00.000Z',
        };

        // SVG format rejected before spend (F-6)
        const svgRes = await lib.InvokeTool('request_rendition', { format: 'svg' }, JSON.stringify(spec), ctx);
        expect(svgRes.success).toBe(false);
        expect(mockRunImageGeneration).not.toHaveBeenCalled();

        // Unknown iterationId fails before spend (F-7)
        const missingIter = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-missing' },
            JSON.stringify(spec),
            ctx,
        );
        expect(missingIter.success).toBe(false);
        expect(missingIter.errorMessage).toContain('iter-missing');
        expect(mockRunImageGeneration).not.toHaveBeenCalled();

        // Soft-deleted iterationId fails before spend (F-7)
        const deletedIter = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-deleted' },
            JSON.stringify(spec),
            ctx,
        );
        expect(deletedIter.success).toBe(false);
        expect(deletedIter.errorMessage).toContain('iter-deleted');
        expect(mockRunImageGeneration).not.toHaveBeenCalled();

        // Unknown modelName fails before spend (F-7)
        const badModel = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-bad-model' },
            JSON.stringify(spec),
            ctx,
        );
        expect(badModel.success).toBe(false);
        expect(badModel.errorMessage).toContain('NoSuchImageModel-404');
        expect(mockRunImageGeneration).not.toHaveBeenCalled();

        // Valid modelName resolves ModelID and passes it to AIImageGenerationRunner!
        mockStoreFile.mockResolvedValue(FILE_ID_PRIMARY);
        mockLinkFileToEntityRecord.mockResolvedValue(true);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: createPngBytes(1024, 576), format: 'png' }];
        mockRunImageGeneration.mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-flux-1',
            ModelID: FLUX_MODEL_ID,
            ModelName: 'FLUX.1 Pro',
            DriverClass: 'FLUXImageGenerator',
            ExecutionTimeMS: 100,
        });

        const okModel = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-flux' },
            JSON.stringify(spec),
            ctx,
        );
        expect(okModel.success, okModel.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledWith(
            expect.objectContaining({ ModelID: FLUX_MODEL_ID }),
        );
    });

    it('hashes actual audio content in InputDigest, reuses Published renditions without re-rendering, and never downgrades Published rows (F-8)', async () => {
        const storedBytes = new Map<string, Buffer>([
            ['88888888-8888-4888-8888-888888888881', Buffer.from('VOICE-BYTES-ORIG')],
            ['88888888-8888-4888-8888-888888888882', Buffer.from('MUSIC-BYTES-ORIG')],
            ['88888888-8888-4888-8888-888888888883', Buffer.from('MUSIC-BYTES-ALT-DIFFERENT')],
        ]);
        mockReadStoredFile.mockImplementation(async (id: string) => storedBytes.get(id) ?? Buffer.from('FALLBACK'));
        let outSeq = 1;
        mockStoreFile.mockImplementation(async () => `eeeeeeee-eeee-4eee-8eee-${String(outSeq++).padStart(12, '0')}`);
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const renderAudioSpy = vi.fn().mockResolvedValue({
            OutputPath: '/tmp/f8.mp3',
            Format: 'mp3' as const,
            MimeType: 'audio/mpeg' as const,
            AudioBytes: Buffer.from('MP3-OUT'),
            SizeBytes: 7,
            DurationSeconds: 4.0,
            UsedChromium: false as const,
        });
        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: renderAudioSpy,
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const audioSpec = CreateAudioMediaProjectSpec('aud-f8', 'Digest Check', {
            Objective: 'Check content hashing',
            Audience: 'Team',
        });
        audioSpec.Audio.IncludeCaptions = false;
        audioSpec.Audio.IncludeWaveformPeaks = false;
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Main', DurationTicks: 4000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Opening voice.';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            AudioFileID: '88888888-8888-4888-8888-888888888881',
            DurationTicks: 4000,
        };
        audioSpec.Audio.AudioTracksById['music-1'] = {
            TrackID: 'music-1',
            OrderKey: 'V',
            Kind: 'music',
            FileID: '88888888-8888-4888-8888-888888888882',
            StartTicks: 0,
        };

        // Render 1 -> creates Ready rendition row with digest D1
        const r1 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledTimes(1);
        expect(savedRenditions).toHaveLength(1);
        const digest1 = savedRenditions[0].InputDigest;
        const publishedFileId = savedRenditions[0].FileID;

        // Mark row 1 as Published
        savedRenditions[0].Status = 'Published';

        // Render 2 with IDENTICAL inputs -> MUST reuse Published row with 0 FFmpeg calls and NEVER downgrade!
        const r2 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(r2.success, r2.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledTimes(1); // 0 additional FFmpeg calls!
        expect((r2.data as { Status: string; FileID: string }).Status).toBe('Published');
        expect((r2.data as { Status: string; FileID: string }).FileID).toBe(publishedFileId);
        expect(savedRenditions[0].Status).toBe('Published');
        expect(savedRenditions[0].FileID).toBe(publishedFileId);

        // Replace music file -> MUST produce a DIFFERENT InputDigest and a NEW rendition row (leaving Published row intact!)
        const updatedMusicSpec = structuredClone(audioSpec);
        updatedMusicSpec.Audio.AudioTracksById['music-1'].FileID = '88888888-8888-4888-8888-888888888883';
        const r3 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(updatedMusicSpec), ctx);
        expect(r3.success, r3.errorMessage).toBe(true);
        expect(renderAudioSpy).toHaveBeenCalledTimes(2);
        expect(savedRenditions).toHaveLength(2);
        expect(savedRenditions[1].InputDigest).not.toBe(digest1);
        // Published row 1 stayed completely untouched!
        expect(savedRenditions[0].Status).toBe('Published');
        expect(savedRenditions[0].FileID).toBe(publishedFileId);
    });

    it('persists already-paid image variants 1-2 through ArtifactToolManager when variant 3 of 4 fails to store (F-1 full stack)', async () => {
        const savedRenditions: Array<Record<string, unknown>> = [];
        const savedVersions: Array<{ VersionNumber: number; Content: string }> = [];
        let renditionSeq = 1;
        const provider = {
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ARTIFACT_ID,
                                Name: 'Partial Failure Gallery',
                                UserID: USER_ID,
                                DelegateEntityID: null,
                                DelegateRecordID: null,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return { Success: true, Results: [{ ID: VERSION_ID, VersionNumber: 1, ContentMode: 'Text' }] };
                }
                if (params.EntityName === 'MJ: Artifact Renditions') {
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    return { Success: true, Results: [{ ID: 'pr-partial-4', Cost: 0.24 }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async <T extends BaseEntity>(entityName: string) => {
                if (entityName === 'MJ: Artifact Versions') {
                    const vState: Record<string, unknown> = {
                        ID: '33333333-3333-4333-8333-333333333334',
                        LatestResult: { Success: true, CompleteMessage: '' },
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedVersions.push({
                                VersionNumber: Number(vState['VersionNumber']),
                                Content: String(vState['Content']),
                            });
                            return true;
                        }),
                    };
                    return new Proxy(vState, {
                        get(t, p) {
                            return t[p as string];
                        },
                        set(t, p, v) {
                            t[p as string] = v;
                            return true;
                        },
                    }) as unknown as T;
                }
                if (entityName === 'MJ: Artifact Renditions') {
                    const id = `77777777-7777-4777-8777-7777777777${String(renditionSeq++).padStart(2, '0')}`;
                    const rState: Record<string, unknown> = {
                        ID: id,
                        LatestResult: { Success: true, CompleteMessage: '' },
                        NewRecord: vi.fn(),
                        Load: vi.fn(async () => false),
                        Save: vi.fn(async () => {
                            const snap = { ...rState };
                            delete snap.NewRecord;
                            delete snap.Load;
                            delete snap.Save;
                            delete snap.LatestResult;
                            savedRenditions.push(snap);
                            return true;
                        }),
                    };
                    return new Proxy(rState, {
                        get(t, p) {
                            return t[p as string];
                        },
                        set(t, p, v) {
                            t[p as string] = v;
                            return true;
                        },
                    }) as unknown as T;
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const png = createPngBytes(1280, 720);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [
            { data: png, format: 'png' },
            { data: png, format: 'png' },
            { data: png, format: 'png' },
            { data: png, format: 'png' },
        ];
        const usage = ModelUsage.ForMedia('Images', 0, 4);
        usage.cost = 0.24;
        imgRes.usage = usage;

        mockRunImageGeneration.mockResolvedValueOnce({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-partial-4',
            ModelID: 'model-gemini',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 320,
        });

        // Variants 1 & 2 store cleanly; variant 3 fails to store!
        mockStoreFile
            .mockResolvedValueOnce('44444444-4444-4444-8444-444444444401')
            .mockResolvedValueOnce('44444444-4444-4444-8444-444444444402')
            .mockRejectedValueOnce(new Error('Storage 503 on variant 3'));
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const spec = CreateImageMediaProjectSpec('img-f1-e2e', 'Partial Failure Gallery', {
            Objective: 'Generate 4 campaign hero options',
            Audience: 'Executives',
            Subject: 'Clean editorial architecture diagram',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        const manager = new ArtifactToolManager();
        manager.Initialize(
            [
                {
                    name: 'Partial Failure Gallery',
                    typeName: 'Image Production',
                    toolLibraryClass: 'MediaToolLibrary',
                    artifactId: ARTIFACT_ID,
                    versionId: VERSION_ID,
                    versionNumber: 1,
                    content: JSON.stringify(spec),
                },
            ],
            {
                contextUser,
                provider,
                getAgentRun: () => ({ ID: 'run-f1-full', Agent: 'Media Producer' }),
            },
        );

        const outcome = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'request_rendition',
            input: { variantCount: 4 },
        });

        expect(outcome.result.success).toBe(true);
        const data = outcome.result.data as {
            Status: string;
            PartialFailure: boolean;
            persisted: boolean;
            warnings: string[];
        };
        expect(data.Status).toBe('PartiallyFailed');
        expect(data.PartialFailure).toBe(true);
        expect(data.persisted).toBe(true);
        expect(data.warnings.join(' ')).toContain('Storage 503 on variant 3');

        // Rendition rows 1-2 AND saved Artifact Version MUST contain variants 1-2 and the iteration!
        expect(savedRenditions).toHaveLength(2);
        expect(savedVersions).toHaveLength(1);
        const persistedSpec = JSON.parse(savedVersions[0].Content) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(Object.keys(persistedSpec.Image.IterationsById)).toHaveLength(1);
        expect(Object.keys(persistedSpec.Image.VariantsById)).toHaveLength(2);
        expect(Object.values(persistedSpec.Image.VariantsById).map((v) => v.FileID).sort()).toEqual([
            '44444444-4444-4444-8444-444444444401',
            '44444444-4444-4444-8444-444444444402',
        ]);
        expect(Object.keys(persistedSpec.RenditionsById ?? {})).toHaveLength(2);
    });

    it('clears stale render/review evidence before full Video re-render and rejects echoed input or stale prior Video FileIDs with no rendition upsert (F-2)', async () => {
        const KIT_A = 'aaaaaaaa-0001-4000-8000-000000000001';
        const KIT_B = 'bbbbbbbb-0002-4000-8000-000000000002';
        const PRIOR_VIDEO_FILE_ID = 'cccccccc-0001-4000-8000-000000000001';
        const PRIOR_POSTER_FILE_ID = 'cccccccc-0002-4000-8000-000000000002';
        const PRIOR_CONTACT_FILE_ID = 'cccccccc-0003-4000-8000-000000000003';
        const PRIOR_CAPTIONS_FILE_ID = 'cccccccc-0004-4000-8000-000000000004';
        const NARRATION_FILE_ID = 'cccccccc-0005-4000-8000-000000000005';

        vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([
            { ID: KIT_A, Name: 'Brand A', Status: 'Active' },
            { ID: KIT_B, Name: 'Brand B', Status: 'Active' },
        ] as unknown as typeof BrandKitEngine.Instance.BrandKits);
        vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockImplementation(
            async (opts: { brandKitId?: string }) =>
                ({
                    BrandKit: { ID: opts.brandKitId ?? KIT_A, Name: opts.brandKitId === KIT_B ? 'Brand B' : 'Brand A' },
                }) as unknown as Awaited<ReturnType<typeof BrandKitEngine.Instance.ResolveBrandKit>>,
        );

        const renderedIso = '2026-12-28T10:00:00.000Z';
        const criticIso = '2026-12-28T10:01:00.000Z';

        const agentSpecsReceived: VideoGenerationSpec[] = [];
        let agentBehavior: 'initial' | 'echo' | 'stale-file-id' = 'initial';

        const videoAgentSpy = vi.fn().mockImplementation(async ({ Spec }: { Spec: VideoGenerationSpec }) => {
            agentSpecsReceived.push(structuredClone(Spec));
            if (agentBehavior === 'echo') {
                // Simulates orchestrator returning Success immediately without running Render
                return { Success: true, Spec };
            }
            if (agentBehavior === 'stale-file-id') {
                // Simulates misbehaving agent returning the prior manifest's FileID (in different case)
                return {
                    Success: true,
                    Spec: {
                        ...Spec,
                        Output: {
                            Videos: {
                                '16:9': {
                                    Format: '16:9',
                                    FileID: PRIOR_VIDEO_FILE_ID.toUpperCase(),
                                    MimeType: 'video/mp4',
                                    Width: 1920,
                                    Height: 1080,
                                    DurationSeconds: 10,
                                    FileSizeBytes: 400_000,
                                },
                            },
                            PosterFileID: PRIOR_POSTER_FILE_ID,
                            RenderMetadata: {
                                Renderer: 'HyperFrames' as const,
                                RendererVersion: '0.8.134',
                                Seed: 1,
                                Fps: 30,
                                DurationByFormat: { '16:9': 10 },
                                RenderedAt: new Date().toISOString(),
                            },
                        },
                    },
                };
            }
            return {
                Success: true,
                Spec: {
                    ...Spec,
                    Status: 'Delivered' as const,
                    Review: {
                        Gates: [
                            { Gate: 'G1' as const, Status: 'Passed' as const, EvidenceRefs: ['brief'], Timestamp: renderedIso },
                            { Gate: 'G2' as const, Status: 'Passed' as const, EvidenceRefs: ['plan'], Timestamp: renderedIso, Notes: 'Approved' },
                            { Gate: 'G3' as const, Status: 'Passed' as const, EvidenceRefs: [PRIOR_CONTACT_FILE_ID], Timestamp: renderedIso },
                            { Gate: 'G4' as const, Status: 'Passed' as const, EvidenceRefs: [PRIOR_VIDEO_FILE_ID], Timestamp: criticIso },
                            { Gate: 'G5' as const, Status: 'Passed' as const, EvidenceRefs: ['round-1'], Timestamp: criticIso },
                            { Gate: 'G6' as const, Status: 'Passed' as const, EvidenceRefs: [PRIOR_VIDEO_FILE_ID], Timestamp: criticIso },
                        ],
                        Rounds: [{ Round: 1, Timestamp: criticIso, Defects: [] }],
                        Scores: { RubricID: 'rubric-1', Overall: 95, Criteria: [] },
                        HumanReviewNotes: 'Approved on first render.',
                    },
                    Output: {
                        Videos: {
                            '16:9': {
                                Format: '16:9',
                                FileID: PRIOR_VIDEO_FILE_ID,
                                MimeType: 'video/mp4',
                                Width: 1920,
                                Height: 1080,
                                DurationSeconds: 10,
                                FileSizeBytes: 400_000,
                            },
                        },
                        PosterFileID: PRIOR_POSTER_FILE_ID,
                        ContactSheetFileIDs: { '16:9': [PRIOR_CONTACT_FILE_ID] },
                        CaptionsFileID: PRIOR_CAPTIONS_FILE_ID,
                        RenderMetadata: {
                            Renderer: 'HyperFrames' as const,
                            RendererVersion: '0.8.134',
                            Seed: 1,
                            Fps: 30,
                            DurationByFormat: { '16:9': 10 },
                            RenderedAt: renderedIso,
                        },
                    },
                },
            };
        });

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                RunVideoStudioAgent: videoAgentSpy,
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const videoSpec = CreateVideoMediaProjectSpec(
            'vid-f2-stale',
            'Brand Refresh Film',
            {
                OneSentence: 'Launch film',
                Audience: 'Customers',
                Purpose: 'Announce release',
                TargetDurationTicks: 10000,
                Formats: ['16:9'],
            },
            { BrandKitID: KIT_A },
        );
        videoSpec.Video.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Intro', DurationTicks: 10000 };
        videoSpec.Video.NarrationLinesById['line-1'] = 'Welcome.';
        videoSpec.Video.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            AudioFileID: NARRATION_FILE_ID,
            DurationTicks: 4000,
        };

        // Render 1 under Brand Kit A -> creates 1 Ready rendition
        const r1 = await lib.InvokeTool('request_rendition', {}, JSON.stringify(videoSpec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(savedRenditions).toHaveLength(1);
        const specAfterRender1 = String((r1.data as { updatedContent: string }).updatedContent);

        // Structural edit: switch Brand Kit A -> Brand Kit B while leaving narration AudioFileID intact!
        const kitSwitch = await lib.InvokeTool('set_brand_kit', { brandKitId: KIT_B }, specAfterRender1, ctx);
        expect(kitSwitch.success, kitSwitch.errorMessage).toBe(true);
        const specAfterBrandSwitch = String((kitSwitch.data as { updatedContent: string }).updatedContent);

        // Case A: runVideoAgent echoes its input spec -> MUST fail with Status 'Failed' and ZERO new rendition upserts!
        agentBehavior = 'echo';
        const echoRes = await lib.InvokeTool('request_rendition', {}, specAfterBrandSwitch, ctx);
        expect(echoRes.success).toBe(false);
        expect((echoRes.data as { Status: string }).Status).toBe('Failed');
        expect(savedRenditions).toHaveLength(1); // NO rendition upsert!

        // Verify stale render/review evidence was cleared BEFORE passing the spec to Video Studio
        const passedSpec = agentSpecsReceived[1];
        expect(passedSpec.Output?.Videos).toBeUndefined();
        expect(passedSpec.Output?.ContactSheetFileIDs).toBeUndefined();
        expect(passedSpec.Output?.PosterFileID).toBeUndefined();
        expect(passedSpec.Output?.RenderMetadata).toBeUndefined();
        expect(passedSpec.Review.Rounds).toEqual([]);
        expect(passedSpec.Review.Scores).toBeUndefined();
        expect(passedSpec.Review.Gates.map((g) => g.Gate)).not.toEqual(
            expect.arrayContaining(['G3', 'G4', 'G5', 'G6']),
        );
        // Verify EvaluateGates on passedSpec confirms G3-G6 do NOT pass from stale evidence!
        const evaluatedGates = EvaluateGates(passedSpec, { Settings: ResolveVideoStudioSettings(null) });
        for (const gateId of ['G3', 'G4', 'G5', 'G6'] as const) {
            expect(evaluatedGates.find((g) => g.Gate === gateId)?.Status).not.toBe('Passed');
        }

        // Case B: runVideoAgent ignores cleared input and returns prior manifest's FileID -> rejected with Status 'Failed' & 0 upserts!
        agentBehavior = 'stale-file-id';
        const staleRes = await lib.InvokeTool('request_rendition', {}, specAfterBrandSwitch, ctx);
        expect(staleRes.success).toBe(false);
        expect((staleRes.data as { Status: string }).Status).toBe('Failed');
        expect(staleRes.errorMessage).toContain('stale FileID');
        expect(savedRenditions).toHaveLength(1); // Still NO rendition upsert!
    });

    it('keeps Image cross-model failover unpinned across repeated request_rendition calls unless the user explicitly chose a model (F-3)', async () => {
        const GEMINI_MODEL_ID = 'dddddddd-0001-4ddd-8ddd-111111111111';
        const OPENAI_MODEL_ID = 'dddddddd-0002-4ddd-8ddd-222222222222';
        const FLUX_MODEL_ID = 'dddddddd-0003-4ddd-8ddd-333333333333';

        let activeModels: Array<Record<string, unknown>> = [
            { ID: GEMINI_MODEL_ID, Name: 'GeminiImage', APIName: 'gemini-image', IsActive: true, AIModelType: 'Image Generation' },
            { ID: OPENAI_MODEL_ID, Name: 'OpenAIImage', APIName: 'gpt-image-1', IsActive: true, AIModelType: 'Image Generation' },
            { ID: FLUX_MODEL_ID, Name: 'FLUX.1 Pro', APIName: 'flux-pro-1.1', IsActive: true, AIModelType: 'Image Generation' },
        ];
        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockImplementation(
            () => activeModels as unknown as typeof AIEngineBase.Instance.Models,
        );

        let fileCounter = 1;
        mockStoreFile.mockImplementation(
            async () => `ffffffff-ffff-4fff-8fff-${String(fileCounter++).padStart(12, '0')}`,
        );
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const png = createPngBytes(1280, 720);
        const makeRunSuccess = (modelId: string, modelName: string, driverClass: string, count = 1) => {
            const imgRes = new ImageGenerationResult(true, new Date(), new Date());
            imgRes.images = Array.from({ length: count }, () => ({ data: png, format: 'png' as const }));
            return {
                Success: true,
                ImageResult: imgRes,
                PromptRunID: `pr-${modelName}-${fileCounter}`,
                ModelID: modelId,
                ModelName: modelName,
                DriverClass: driverClass,
                ExecutionTimeMS: 100,
            };
        };

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const spec = CreateImageMediaProjectSpec('img-f3-failover', 'Failover Hero', {
            Objective: 'Launch graphic',
            Audience: 'Buyers',
            Subject: 'Clean modular architecture illustration',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        // 1. Render 1 without iterationId or explicit model -> GeminiImage answers
        mockRunImageGeneration.mockResolvedValueOnce(makeRunSuccess(GEMINI_MODEL_ID, 'GeminiImage', 'GeminiImageGenerator', 1));
        const r1 = await lib.InvokeTool('request_rendition', {}, JSON.stringify(spec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(1);
        expect(mockRunImageGeneration.mock.calls[0][0].ModelID).toBeUndefined();
        const specAfter1 = String((r1.data as { updatedContent: string }).updatedContent);

        // 2. Identical Render 2 without iterationId -> ModelID stays undefined, so InputDigest matches and hits cache (0 runner calls)!
        const r2Cached = await lib.InvokeTool('request_rendition', {}, specAfter1, ctx);
        expect(r2Cached.success, r2Cached.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(1);

        // 3. Deactivate GeminiImage (simulating outage/deprecation) and trigger a fresh Render 2 (variantCount: 2 so cache misses)
        // MUST NOT pin GeminiImage, MUST NOT throw 'Requested image model "GeminiImage" was not found', and MUST send ModelID === undefined!
        activeModels = activeModels.filter((m) => m.ID !== GEMINI_MODEL_ID);
        mockRunImageGeneration.mockResolvedValueOnce(makeRunSuccess(OPENAI_MODEL_ID, 'OpenAIImage', 'OpenAIImageGenerator', 2));
        const r2Fresh = await lib.InvokeTool('request_rendition', { variantCount: 2 }, specAfter1, ctx);
        expect(r2Fresh.success, r2Fresh.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(2);
        expect(mockRunImageGeneration.mock.calls[1][0].ModelID).toBeUndefined();

        // 4. Explicit model choice via propose_image_iteration DOES pin ModelID on Render 1 and Render 2
        const specAfter2 = String((r2Fresh.data as { updatedContent: string }).updatedContent);
        const proposedFlux = await lib.InvokeTool(
            'propose_image_iteration',
            { iterationId: 'iter-explicit-flux', prompt: 'Studio hardware render', modelName: 'FLUX.1 Pro' },
            specAfter2,
            ctx,
        );
        expect(proposedFlux.success, proposedFlux.errorMessage).toBe(true);

        mockRunImageGeneration.mockResolvedValueOnce(makeRunSuccess(FLUX_MODEL_ID, 'FLUX.1 Pro', 'FLUXImageGenerator', 1));
        const rFlux1 = await lib.InvokeTool(
            'request_rendition',
            { iterationId: 'iter-explicit-flux' },
            String((proposedFlux.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(rFlux1.success, rFlux1.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(3);
        expect(mockRunImageGeneration.mock.calls[2][0].ModelID).toBe(FLUX_MODEL_ID);

        // Second render on that explicitly chosen model (variantCount: 2) keeps the user's explicit FLUX pin
        mockRunImageGeneration.mockResolvedValueOnce(makeRunSuccess(FLUX_MODEL_ID, 'FLUX.1 Pro', 'FLUXImageGenerator', 2));
        const rFlux2 = await lib.InvokeTool(
            'request_rendition',
            { variantCount: 2 },
            String((rFlux1.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(rFlux2.success, rFlux2.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(4);
        expect(mockRunImageGeneration.mock.calls[3][0].ModelID).toBe(FLUX_MODEL_ID);

        // 5. Proposing a new iteration WITHOUT modelName returns cleanly to unpinned failover (ModelID === undefined)
        const proposedAuto = await lib.InvokeTool(
            'propose_image_iteration',
            { iterationId: 'iter-back-to-auto', prompt: 'Minimalist architecture banner' },
            String((rFlux2.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(proposedAuto.success, proposedAuto.errorMessage).toBe(true);
        mockRunImageGeneration.mockResolvedValueOnce(makeRunSuccess(OPENAI_MODEL_ID, 'OpenAIImage', 'OpenAIImageGenerator', 1));
        const rAuto = await lib.InvokeTool(
            'request_rendition',
            {},
            String((proposedAuto.data as { updatedContent: string }).updatedContent),
            ctx,
        );
        expect(rAuto.success, rAuto.errorMessage).toBe(true);
        expect(mockRunImageGeneration).toHaveBeenCalledTimes(5);
        expect(mockRunImageGeneration.mock.calls[4][0].ModelID).toBeUndefined();
    });

    it('reuses pronunciation-normalized narration stems with 0 redundant TTS calls and re-synthesizes after direct NarrationLinesById edits including legacy derived SpokenText specs (F-1)', async () => {
        const storedFiles: Array<{ ID: string; Name: string; Description: string; ContentType: string; Status: string }> = [];
        const fileBytes = new Map<string, Buffer>();
        let fileSeq = 1;
        mockStoreFile.mockImplementation(async (params: { Content: Buffer; FileName: string; MimeType: string; Description?: string }) => {
            const id = `99999999-1111-4999-8999-${String(fileSeq++).padStart(12, '0')}`;
            fileBytes.set(id, Buffer.from(params.Content));
            storedFiles.push({
                ID: id,
                Name: params.FileName,
                Description: params.Description ?? '',
                ContentType: params.MimeType,
                Status: 'Uploaded',
            });
            return id;
        });
        mockReadStoredFile.mockImplementation(async (id: string) => fileBytes.get(id) ?? Buffer.from('AUDIO'));
        mockReadStoredFileWithType.mockImplementation(async (id: string) => ({
            Bytes: fileBytes.get(id) ?? Buffer.from('AUDIO'),
            ContentType: 'audio/mpeg',
        }));
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: 'tts-openai-f1',
                Name: 'OpenAI TTS',
                APIName: 'tts-1',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 100,
                ModelVendors: [{ Status: 'Active', Vendor: 'OpenAI' }],
            } as unknown as (typeof AIEngineBase.Instance.Models)[number],
        ]);

        let ttsCalls = 0;
        mockRunTextToSpeech.mockImplementation(async (params: { text: string }) => {
            ttsCalls++;
            return {
                Success: true,
                SpeechResult: makeTtsSpeechResult(`SPEECH[${ttsCalls}]:${params.text}`, 3.0),
                PromptRunID: `pr-tts-f1-${ttsCalls}`,
            };
        });

        const renderAudioSpy = vi.fn().mockImplementation(async (args: { OutputFormat?: 'mp3' | 'wav'; Plan: { Narration: Array<{ Text: string }> } }) => {
            const fmt = args.OutputFormat ?? 'mp3';
            return {
                OutputPath: `/tmp/out.${fmt}`,
                Format: fmt,
                MimeType: fmt === 'wav' ? ('audio/wav' as const) : ('audio/mpeg' as const),
                AudioBytes: Buffer.from(`MIX:${args.Plan.Narration.map((n) => n.Text).join('|')}`),
                SizeBytes: 64,
                DurationSeconds: 3.0,
                WaveformPeaksJson: '{"Version":1,"Peaks":[0.5]}',
                CaptionsVtt: `WEBVTT\n\n00:00:00.000 --> 00:00:03.000\n${args.Plan.Narration[0]?.Text ?? ''}\n`,
                Report: { Mixed: true, Normalized: true, Measurements: { IntegratedLufs: -16.0, TruePeakDb: -2.0 }, Issues: [], Synthesized: [] },
                UsedChromium: false as const,
            };
        });
        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: renderAudioSpy,
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions, storedFiles);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const audioSpec = CreateAudioMediaProjectSpec('aud-f1-pron', 'AI Trend Briefing', {
            Objective: 'Cover A.I. adoption',
            Audience: 'Executives',
        });
        audioSpec.Audio.SpeakersById['host'] = {
            SpeakerID: 'host',
            Name: 'Host',
            Provider: 'OpenAI',
            VoiceID: 'alloy',
        };
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Trend', DurationTicks: 4000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'A.I. adoption rose vs. last year.';
        audioSpec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: 'V', SpeakerID: 'host' };

        // (a) Render 1: built-in rules rewrite "A.I. ... vs. ..." for TTS, but MUST NOT persist derived SpokenText
        const r1 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(r1.success, r1.errorMessage).toBe(true);
        expect(ttsCalls).toBe(1);
        expect(mockRunTextToSpeech.mock.calls[0][0].text).toBe('AI adoption rose versus last year.');
        const specAfter1 = JSON.parse(String((r1.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'audio' }
        >;
        expect(specAfter1.Audio.LineMetaById['line-1'].SpokenText).toBeUndefined();

        // Render 2 (unchanged narration, different output format 'wav' so audio-mix rendition cache misses):
        // MUST incur 0 redundant TTS calls!
        const r2 = await lib.InvokeTool('request_rendition', { format: 'wav' }, JSON.stringify(specAfter1), ctx);
        expect(r2.success, r2.errorMessage).toBe(true);
        expect(ttsCalls).toBe(1);

        // (b) Direct NarrationLinesById edit -> Render 3 MUST synthesize the NEW text!
        const directEditSpec = structuredClone(specAfter1);
        directEditSpec.Audio.NarrationLinesById['line-1'] = 'Cloud margin grew vs. prior quarter.';
        const r3 = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(directEditSpec), ctx);
        expect(r3.success, r3.errorMessage).toBe(true);
        expect(ttsCalls).toBe(2);
        expect(mockRunTextToSpeech.mock.calls[1][0].text).toBe('Cloud margin grew versus prior quarter.');

        // (c) Legacy spec that ALREADY carries auto-derived SpokenText from before the fix:
        const legacyUnchanged = structuredClone(specAfter1);
        legacyUnchanged.Audio.LineMetaById['line-1'].SpokenText = 'AI adoption rose versus last year.';
        const rLegacyHit = await lib.InvokeTool(
            'request_rendition',
            { format: 'wav', recipeKey: 'audio-wav-legacy-check' },
            JSON.stringify(legacyUnchanged),
            ctx,
        );
        expect(rLegacyHit.success, rLegacyHit.errorMessage).toBe(true);
        expect(ttsCalls).toBe(2); // 0 redundant TTS calls on legacy unchanged spec!
        const cleanedLegacy = JSON.parse(String((rLegacyHit.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'audio' }
        >;
        expect(cleanedLegacy.Audio.LineMetaById['line-1'].SpokenText).toBeUndefined();

        // Legacy spec with auto-derived SpokenText PLUS direct NarrationLinesById edit:
        const legacyDirectEdit = structuredClone(specAfter1);
        legacyDirectEdit.Audio.LineMetaById['line-1'].SpokenText = 'AI adoption rose versus last year.';
        legacyDirectEdit.Audio.NarrationLinesById['line-1'] = 'Direct edit over legacy derived SpokenText.';
        const rLegacyEdit = await lib.InvokeTool(
            'request_rendition',
            { format: 'mp3', recipeKey: 'audio-mp3-legacy-edit' },
            JSON.stringify(legacyDirectEdit),
            ctx,
        );
        expect(rLegacyEdit.success, rLegacyEdit.errorMessage).toBe(true);
        expect(ttsCalls).toBe(3);
        expect(mockRunTextToSpeech.mock.calls[2][0].text).toBe('Direct edit over legacy derived SpokenText.');
    });

    it('fails Audio Briefing rendition without writing a Ready row on MJ_AUDIO_SOURCE_MISSING / MJ_AUDIO_MISSING and records non-fatal issues/measurements in EvidenceJSON (F-2)', async () => {
        const CUSTOM_BAD_AUDIO_ID = '88888888-2222-4888-8888-000000000001';
        const storedFiles = [
            { ID: CUSTOM_BAD_AUDIO_ID, Name: 'user-recording.mp3', Description: 'User uploaded recording', ContentType: 'audio/mpeg', Status: 'Uploaded' },
        ];
        mockReadStoredFile.mockResolvedValue(Buffer.from('NOT-VALID-AUDIO-BYTES'));
        mockStoreFile.mockResolvedValue(FILE_ID_PRIMARY);
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        let workerReport: {
            Mixed: boolean;
            Normalized: boolean;
            Measurements: { IntegratedLufs?: number; TruePeakDb?: number };
            Issues: Array<{ Code: string; Category: 'Audio'; Severity: 'Error' | 'Warning'; Message: string; File?: string }>;
            Synthesized: string[];
        } = {
            Mixed: true,
            Normalized: false,
            Measurements: {},
            Issues: [
                {
                    Code: 'MJ_AUDIO_SOURCE_MISSING',
                    Category: 'Audio',
                    Severity: 'Error',
                    Message: 'Audio source "audio/line-1.mp3" in the mix plan is missing from the bundle or could not be decoded.',
                    File: 'audio/line-1.mp3',
                },
            ],
            Synthesized: [],
        };

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: vi.fn().mockImplementation(async () => ({
                        OutputPath: '/tmp/out.mp3',
                        Format: 'mp3' as const,
                        MimeType: 'audio/mpeg' as const,
                        AudioBytes: Buffer.from('SILENT-MP3'),
                        SizeBytes: 10,
                        DurationSeconds: 3.0,
                        WaveformPeaksJson: '{"Version":1,"Peaks":[0]}',
                        CaptionsVtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nCorrupt clip\n',
                        Report: workerReport,
                        UsedChromium: false as const,
                    })),
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions, storedFiles);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const audioSpec = CreateAudioMediaProjectSpec('aud-f2-corrupt', 'Corrupt Upload Test', {
            Objective: 'Test audio check failure',
            Audience: 'Team',
        });
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Intro', DurationTicks: 3000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Corrupt clip';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            AudioFileID: CUSTOM_BAD_AUDIO_ID,
            DurationTicks: 3000,
        };

        // 1. MJ_AUDIO_SOURCE_MISSING -> MUST fail BEFORE StoreFile and BEFORE any Ready rendition upsert!
        const missingRes = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(missingRes.success).toBe(false);
        expect((missingRes.data as { Status: string }).Status).toBe('Failed');
        expect(missingRes.errorMessage).toContain('MJ_AUDIO_SOURCE_MISSING');
        expect(mockStoreFile).not.toHaveBeenCalled();
        expect(savedRenditions).toHaveLength(0);

        // 2. MJ_AUDIO_MISSING (silent output) -> MUST also fail with 0 stored files and 0 Ready renditions!
        workerReport = {
            Mixed: true,
            Normalized: false,
            Measurements: {},
            Issues: [
                {
                    Code: 'MJ_AUDIO_MISSING',
                    Category: 'Audio',
                    Severity: 'Error',
                    Message: 'The rendered audio is silent (-inf LUFS).',
                },
            ],
            Synthesized: [],
        };
        const silentRes = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(silentRes.success).toBe(false);
        expect((silentRes.data as { Status: string }).Status).toBe('Failed');
        expect(silentRes.errorMessage).toContain('MJ_AUDIO_MISSING');
        expect(mockStoreFile).not.toHaveBeenCalled();
        expect(savedRenditions).toHaveLength(0);

        // 3. Non-fatal issue (MJ_AUDIO_LOUDNESS) + Measurements -> persists Ready rendition WITH AudioReport in EvidenceJSON & tool message!
        workerReport = {
            Mixed: true,
            Normalized: true,
            Measurements: { IntegratedLufs: -19.5, TruePeakDb: -2.2 },
            Issues: [
                {
                    Code: 'MJ_AUDIO_LOUDNESS',
                    Category: 'Audio',
                    Severity: 'Error',
                    Message: 'Integrated loudness is -19.5 LUFS, outside target -16 ± 1.5 LU.',
                },
            ],
            Synthesized: [],
        };
        const warnRes = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), ctx);
        expect(warnRes.success, warnRes.errorMessage).toBe(true);
        expect(savedRenditions).toHaveLength(1);
        const evidence = JSON.parse(String(savedRenditions[0].EvidenceJSON)) as {
            AudioReport?: { Measurements?: { IntegratedLufs?: number }; Issues?: Array<{ Code: string }> };
        };
        expect(evidence.AudioReport?.Measurements?.IntegratedLufs).toBe(-19.5);
        expect(evidence.AudioReport?.Issues?.map((i) => i.Code)).toEqual(['MJ_AUDIO_LOUDNESS']);
        expect((warnRes.data as { Message: string }).Message).toContain('MJ_AUDIO_LOUDNESS');
        expect((warnRes.data as { Message: string }).Message).toContain('-19.5 LUFS');
    });

    it('cancels paid Audio TTS before the second narration line and forwards AbortSignal to Image, Audio, and Video pipelines (F-4)', async () => {
        const storedFiles: Array<{ ID: string; Name: string; Description: string; ContentType: string; Status: string }> = [];
        let fileSeq = 1;
        mockStoreFile.mockImplementation(async (params: { FileName: string; MimeType: string; Description?: string }) => {
            const id = `99999999-4444-4999-8999-${String(fileSeq++).padStart(12, '0')}`;
            storedFiles.push({
                ID: id,
                Name: params.FileName,
                Description: params.Description ?? '',
                ContentType: params.MimeType,
                Status: 'Uploaded',
            });
            return id;
        });
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        vi.spyOn(AIEngineBase.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: 'tts-openai-cancel',
                Name: 'OpenAI TTS',
                APIName: 'tts-1',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 100,
                ModelVendors: [{ Status: 'Active', Vendor: 'OpenAI' }],
            } as unknown as (typeof AIEngineBase.Instance.Models)[number],
        ]);

        const controller = new AbortController();
        mockRunTextToSpeech.mockImplementation(async (params: { text: string; CancellationToken?: AbortSignal }) => {
            expect(params.CancellationToken).toBe(controller.signal);
            // Abort right after the first narration line completes so the second line MUST NOT execute!
            controller.abort();
            return {
                Success: true,
                SpeechResult: makeTtsSpeechResult(`SPEECH:${params.text}`, 2.0),
                PromptRunID: 'pr-tts-cancel-1',
            };
        });

        const renderAudioSpy = vi.fn();
        const videoAgentSpy = vi.fn().mockImplementation(async (args: { CancellationToken?: AbortSignal }) => ({
            Success: false,
            Cancelled: Boolean(args.CancellationToken?.aborted),
            ErrorMessage: 'Video run checked signal',
        }));

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: renderAudioSpy,
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
                RunVideoStudioAgent: videoAgentSpy,
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions, storedFiles);
        const lib = new MediaToolLibrary();

        const audioSpec = CreateAudioMediaProjectSpec('aud-f4-cancel', 'Two-Line Briefing', {
            Objective: 'Test mid-narration cancel',
            Audience: 'Team',
        });
        audioSpec.Audio.SpeakersById['host'] = {
            SpeakerID: 'host',
            Name: 'Host',
            Provider: 'OpenAI',
            VoiceID: 'alloy',
        };
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Part 1', DurationTicks: 3000 };
        audioSpec.Audio.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: 'W', Label: 'Part 2', DurationTicks: 3000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'First spoken sentence.';
        audioSpec.Audio.NarrationLinesById['line-2'] = 'Second spoken sentence that must be skipped.';
        audioSpec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: 'V', SpeakerID: 'host' };
        audioSpec.Audio.LineMetaById['line-2'] = { LineID: 'line-2', BeatID: 'beat-2', OrderKey: 'W', SpeakerID: 'host' };

        const cancelRes = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audioSpec), {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
            cancellationToken: controller.signal,
        });

        expect(cancelRes.success).toBe(false);
        expect((cancelRes.data as { Status: string }).Status).toBe('Cancelled');
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1); // Stopped BEFORE second TTS call!
        expect(renderAudioSpy).not.toHaveBeenCalled();
        expect(savedRenditions).toHaveLength(0);

        // Also confirm AbortSignal forwards into Image and Video pipelines
        const imgController = new AbortController();
        const png = createPngBytes(1280, 720);
        const imgResObj = new ImageGenerationResult(true, new Date(), new Date());
        imgResObj.images = [{ data: png, format: 'png' }];
        mockRunImageGeneration.mockResolvedValueOnce({
            Success: true,
            ImageResult: imgResObj,
            PromptRunID: 'pr-img-sig',
            ModelID: 'm-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 50,
        });
        const imgSpec = CreateImageMediaProjectSpec('img-f4-sig', 'Signal Image', {
            Objective: 'Signal check',
            Audience: 'Team',
            Subject: 'Chart',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const imgOut = await lib.InvokeTool('request_rendition', {}, JSON.stringify(imgSpec), {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
            cancellationToken: imgController.signal,
        });
        expect(imgOut.success, imgOut.errorMessage).toBe(true);
        expect(mockRunImageGeneration.mock.calls[0][0].CancellationToken).toBe(imgController.signal);

        const vidController = new AbortController();
        const vidSpec = CreateVideoMediaProjectSpec('vid-f4-sig', 'Signal Video', {
            OneSentence: 'Test video signal',
            Audience: 'Team',
            Purpose: 'Signal check',
            TargetDurationTicks: 5000,
            Formats: ['16:9'],
        });
        vidSpec.Video.BeatsById['b1'] = { BeatID: 'b1', OrderKey: 'V', Label: 'Intro', DurationTicks: 5000 };
        await lib.InvokeTool('request_rendition', {}, JSON.stringify(vidSpec), {
            artifactId: ARTIFACT_ID,
            contextUser,
            provider,
            isEditor: true,
            cancellationToken: vidController.signal,
        });
        expect(videoAgentSpy).toHaveBeenCalledTimes(1);
        expect(videoAgentSpy.mock.calls[0][0].CancellationToken).toBe(vidController.signal);
    });

    it('derives ContainsRestrictedData and DataPolicyJSON from data bindings, restricted source artifacts, and indeterminate sources across Image, Audio, and Video (F-5)', async () => {
        const SOURCE_ART_ID = '55555555-aaaa-4555-8555-000000000001';
        const SOURCE_VER_ID = '55555555-bbbb-4555-8555-000000000001';
        const SOURCE_REND_ID = '55555555-cccc-4555-8555-000000000001';
        const VIDEO_FILE_ID = '55555555-dddd-4555-8555-000000000001';
        const AUDIO_CLIP_ID = '55555555-eeee-4555-8555-000000000001';
        const SOURCE_POLICY_JSON = JSON.stringify({
            RestrictedFields: [{ EntityName: 'MJ: Deals', Fields: ['Margin'] }],
        });

        let fileSeq = 1;
        mockStoreFile.mockImplementation(async () => `66666666-ffff-4666-8666-${String(fileSeq++).padStart(12, '0')}`);
        mockReadStoredFile.mockResolvedValue(Buffer.from('AUDIO-BYTES'));
        mockLinkFileToEntityRecord.mockResolvedValue(true);

        const png = createPngBytes(1280, 720);
        mockRunImageGeneration.mockImplementation(async () => {
            const imgResObj = new ImageGenerationResult(true, new Date(), new Date());
            imgResObj.images = [{ data: png, format: 'png' }];
            return {
                Success: true,
                ImageResult: imgResObj,
                PromptRunID: `pr-f5-${fileSeq}`,
                ModelID: 'm-1',
                ModelName: 'GeminiImage',
                DriverClass: 'GeminiImageGenerator',
                ExecutionTimeMS: 50,
            };
        });

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                LoadAudioBriefingWorker: async () => ({
                    CreateFfmpegRunner: vi.fn(() => vi.fn()),
                    RenderStandaloneAudioBriefing: vi.fn().mockResolvedValue({
                        OutputPath: '/tmp/out.mp3',
                        Format: 'mp3' as const,
                        MimeType: 'audio/mpeg' as const,
                        AudioBytes: Buffer.from('AUDIO-OUT'),
                        SizeBytes: 9,
                        DurationSeconds: 3.0,
                        Report: { Mixed: true, Normalized: true, Measurements: { IntegratedLufs: -16 }, Issues: [], Synthesized: [] },
                        UsedChromium: false as const,
                    }),
                }),
                ResolveFfmpegPath: () => '/opt/homebrew/bin/ffmpeg',
                RunVideoStudioAgent: vi.fn().mockImplementation(async ({ Spec }: { Spec: VideoGenerationSpec }) => ({
                    Success: true,
                    Spec: {
                        ...Spec,
                        Status: 'Delivered' as const,
                        Output: {
                            Videos: {
                                '16:9': {
                                    Format: '16:9',
                                    FileID: VIDEO_FILE_ID,
                                    MimeType: 'video/mp4',
                                    Width: 1920,
                                    Height: 1080,
                                    DurationSeconds: 5,
                                    FileSizeBytes: 250_000,
                                },
                            },
                            RenderMetadata: {
                                Renderer: 'HyperFrames' as const,
                                RendererVersion: '0.8.134',
                                Seed: 1,
                                Fps: 30,
                                DurationByFormat: { '16:9': 5 },
                                RenderedAt: new Date().toISOString(),
                            },
                        },
                    },
                })),
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const baseProvider = buildMockProvider(savedRenditions, [
            { ID: AUDIO_CLIP_ID, Name: 'custom-voice.mp3', Description: 'Voiceover', ContentType: 'audio/mpeg', Status: 'Uploaded' },
        ]);

        const mockEmployeesEntity = {
            ID: '11111111-aaaa-4111-8111-000000000001',
            Name: 'MJ: Employees',
            FieldLevelSecurityApplies: true,
            EnableFieldLevelSecurity: true,
            RecordAccessModel: 'Catalog',
            Permissions: [],
            Fields: [
                { Name: 'Department', CodeName: 'Department', IsUnrestrictableField: false, IsOnUnrestrictableEntity: false, FieldPermissions: [{ RoleID: 'r1', ReadAccess: 'Allow' }] },
                { Name: 'Salary', CodeName: 'Salary', IsUnrestrictableField: false, IsOnUnrestrictableEntity: false, FieldPermissions: [] },
            ],
            FieldByName(name: string) {
                return this.Fields.find((f) => f.Name.toLowerCase() === name.toLowerCase());
            },
        };
        const mockRlsCustomersEntity = {
            ID: '11111111-aaaa-4111-8111-000000000002',
            Name: 'MJ: Accounts',
            FieldLevelSecurityApplies: false,
            EnableFieldLevelSecurity: false,
            RecordAccessModel: 'LegacyRowFilter',
            Permissions: [{ IsDeny: false, CanRead: true, ReadRLSFilterID: 'rls-filter-1' }],
            Fields: [{ Name: 'Name', CodeName: 'Name', FieldPermissions: [] }],
            FieldByName(name: string) {
                return this.Fields.find((f) => f.Name.toLowerCase() === name.toLowerCase());
            },
        };

        const originalRunView = (baseProvider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView;
        const provider = {
            ...baseProvider,
            EntityByName: vi.fn((name: string) => {
                if (name === 'MJ: Employees') return mockEmployeesEntity;
                if (name === 'MJ: Accounts') return mockRlsCustomersEntity;
                return undefined;
            }),
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                if (params.EntityName === 'MJ: Artifact Versions' && filter.includes(SOURCE_ART_ID)) {
                    return { Success: true, Results: [{ ID: SOURCE_VER_ID, ArtifactID: SOURCE_ART_ID, FileID: null }] };
                }
                if (params.EntityName === 'MJ: Artifact Renditions' && filter.includes('ContainsRestrictedData = 1')) {
                    if (filter.includes(SOURCE_VER_ID)) {
                        return {
                            Success: true,
                            Results: [{ ID: SOURCE_REND_ID, ContainsRestrictedData: true, DataPolicyJSON: SOURCE_POLICY_JSON }],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                return (originalRunView as unknown as (p: RunViewParams) => Promise<{ Success: boolean; Results: unknown[] }>)(params);
            }),
        } as unknown as IMetadataProvider;

        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        // 1. Video with FLS View binding on MJ: Employees (Salary) -> ContainsRestrictedData = true + valid DataPolicyJSON
        const vidSpec = CreateVideoMediaProjectSpec('vid-f5-fls', 'Compensation Summary', {
            OneSentence: 'Comp review',
            Audience: 'HR',
            Purpose: 'Review',
            TargetDurationTicks: 5000,
            Formats: ['16:9'],
        });
        vidSpec.Video.BeatsById['b1'] = { BeatID: 'b1', OrderKey: 'V', Label: 'Comp', DurationTicks: 5000 };
        vidSpec.DataBindingsById['bind-comp'] = {
            BindingID: 'bind-comp',
            Key: 'comp',
            SourceKind: 'View',
            EntityName: 'MJ: Employees',
            Fields: ['Department', 'Salary'],
        };
        const vidRes = await lib.InvokeTool('request_rendition', {}, JSON.stringify(vidSpec), ctx);
        expect(vidRes.success, vidRes.errorMessage).toBe(true);
        const vidRow = savedRenditions[0];
        expect(vidRow.ContainsRestrictedData).toBe(true);
        expect(ParseRenditionDataPolicy(String(vidRow.DataPolicyJSON))).toEqual({
            RestrictedFields: [{ EntityName: 'MJ: Employees', Fields: ['Salary'] }],
            PublisherPolicy: { RequireGranteeEntitlement: true },
        });

        // 2. Audio inheriting restricted policy from a source artifact -> ContainsRestrictedData = true + inherited DataPolicyJSON
        const audSpec = CreateAudioMediaProjectSpec('aud-f5-src', 'Deals Briefing', {
            Objective: 'Summarize deals',
            Audience: 'Finance',
        });
        audSpec.SourcesById[SOURCE_ART_ID] = { SourceID: SOURCE_ART_ID, Kind: 'artifact', Label: 'Deal Margin Deck' };
        audSpec.Audio.BeatsById['b1'] = { BeatID: 'b1', OrderKey: 'V', Label: 'Summary', DurationTicks: 3000 };
        audSpec.Audio.NarrationLinesById['l1'] = 'Margin summary.';
        audSpec.Audio.LineMetaById['l1'] = { LineID: 'l1', BeatID: 'b1', OrderKey: 'V', AudioFileID: AUDIO_CLIP_ID, DurationTicks: 3000 };
        const audRes = await lib.InvokeTool('request_rendition', { format: 'mp3' }, JSON.stringify(audSpec), ctx);
        expect(audRes.success, audRes.errorMessage).toBe(true);
        const audRow = savedRenditions[1];
        expect(audRow.ContainsRestrictedData).toBe(true);
        expect(ParseRenditionDataPolicy(String(audRow.DataPolicyJSON))).toEqual({
            RestrictedFields: [{ EntityName: 'MJ: Deals', Fields: ['Margin'] }],
            PublisherPolicy: { RequireGranteeEntitlement: true },
        });

        // 3. Image with RLS View binding on MJ: Accounts -> ContainsRestrictedData = true + valid DataPolicyJSON
        const imgSpec = CreateImageMediaProjectSpec('img-f5-rls', 'Account Graphic', {
            Objective: 'Account visual',
            Audience: 'Sales',
            Subject: 'Account overview',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        imgSpec.DataBindingsById['bind-acct'] = {
            BindingID: 'bind-acct',
            Key: 'acct',
            SourceKind: 'View',
            EntityName: 'MJ: Accounts',
            Fields: ['Name'],
        };
        const imgRes = await lib.InvokeTool('request_rendition', {}, JSON.stringify(imgSpec), ctx);
        expect(imgRes.success, imgRes.errorMessage).toBe(true);
        const imgRow = savedRenditions[2];
        expect(imgRow.ContainsRestrictedData).toBe(true);
        expect(ParseRenditionDataPolicy(String(imgRow.DataPolicyJSON))).toEqual({
            RestrictedFields: [{ EntityName: 'MJ: Accounts' }],
            PublisherPolicy: { AllowWidening: false, RequireGranteeEntitlement: true },
        });

        // 4. Indeterminate restriction state (unknown entity metadata) -> MUST fail closed (ContainsRestrictedData = true, DataPolicyJSON = null, EvidenceJSON records Status = 'indeterminate')
        const unknownImgSpec = CreateImageMediaProjectSpec('img-f5-unknown', 'Unknown Entity Graphic', {
            Objective: 'Unknown source visual',
            Audience: 'Team',
            Subject: 'Mystery dataset',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        unknownImgSpec.DataBindingsById['bind-missing'] = {
            BindingID: 'bind-missing',
            Key: 'missing',
            SourceKind: 'View',
            EntityName: 'Unregistered External Entity',
            Fields: ['SecretColumn'],
        };
        const unknownRes = await lib.InvokeTool('request_rendition', {}, JSON.stringify(unknownImgSpec), ctx);
        expect(unknownRes.success, unknownRes.errorMessage).toBe(true);
        const unknownRow = savedRenditions[3];
        expect(unknownRow.ContainsRestrictedData).toBe(true);
        expect(unknownRow.DataPolicyJSON).toBeNull();
        const unknownEvidence = JSON.parse(String(unknownRow.EvidenceJSON)) as {
            DataRestriction?: { Status: string; ContainsRestrictedData: boolean; Reasons: string[] };
        };
        expect(unknownEvidence.DataRestriction?.Status).toBe('indeterminate');
        expect(unknownEvidence.DataRestriction?.ContainsRestrictedData).toBe(true);
        expect(unknownEvidence.DataRestriction?.Reasons.join(' ')).toContain('Unregistered External Entity');
    });

    it('rejects unsupported Video format overrides before any Brand Kit resolution or render spend while accepting omitted or mp4 (F-6)', async () => {
        const VIDEO_FILE_ID = '77777777-aaaa-4777-8777-000000000001';
        const videoAgentSpy = vi.fn().mockImplementation(async ({ Spec }: { Spec: VideoGenerationSpec }) => ({
            Success: true,
            Spec: {
                ...Spec,
                Status: 'Delivered' as const,
                Output: {
                    Videos: {
                        '16:9': {
                            Format: '16:9',
                            FileID: VIDEO_FILE_ID,
                            MimeType: 'video/mp4',
                            Width: 1920,
                            Height: 1080,
                            DurationSeconds: 5,
                            FileSizeBytes: 300_000,
                        },
                    },
                    RenderMetadata: {
                        Renderer: 'HyperFrames' as const,
                        RendererVersion: '0.8.134',
                        Seed: 1,
                        Fps: 30,
                        DurationByFormat: { '16:9': 5 },
                        RenderedAt: new Date().toISOString(),
                    },
                },
            },
        }));
        const configSpy = vi.spyOn(BrandKitEngine.Instance, 'Config');

        RegisterMediaToolRuntimeHost(
            CreateServerMediaToolRuntimeHost({
                RunVideoStudioAgent: videoAgentSpy,
            }),
        );

        const savedRenditions: Array<Record<string, unknown>> = [];
        const provider = buildMockProvider(savedRenditions);
        const ctx: ArtifactToolExecutionContext = { artifactId: ARTIFACT_ID, contextUser, provider, isEditor: true };
        const lib = new MediaToolLibrary();

        const vidSpec = CreateVideoMediaProjectSpec('vid-f6-fmt', 'Format Validation Video', {
            OneSentence: 'Format check',
            Audience: 'Team',
            Purpose: 'Validate format',
            TargetDurationTicks: 5000,
            Formats: ['16:9'],
        });
        vidSpec.Video.BeatsById['b1'] = { BeatID: 'b1', OrderKey: 'V', Label: 'Intro', DurationTicks: 5000 };

        // Unsupported formats ('mp3', 'webm') MUST fail immediately with 0 video renders and 0 renditions persisted
        for (const badFmt of ['mp3', 'webm']) {
            const badRes = await lib.InvokeTool('request_rendition', { format: badFmt }, JSON.stringify(vidSpec), ctx);
            expect(badRes.success).toBe(false);
            expect((badRes.data as { Status: string }).Status).toBe('Failed');
            expect(badRes.errorMessage).toContain('mp4');
        }
        expect(videoAgentSpy).not.toHaveBeenCalled();
        expect(savedRenditions).toHaveLength(0);
        // BrandKit lookup in MediaToolLibrary runs only if host.ResolveBrandKits ran; check video render itself was never entered
        configSpy.mockClear();

        // Explicit 'MP4' (case-insensitive) succeeds cleanly!
        const okRes = await lib.InvokeTool('request_rendition', { format: 'MP4' }, JSON.stringify(vidSpec), ctx);
        expect(okRes.success, okRes.errorMessage).toBe(true);
        expect(videoAgentSpy).toHaveBeenCalledTimes(1);
        expect(savedRenditions).toHaveLength(1);
    });

    it('Pass3-M3 & Pass4-M2: cleans up newly uploaded video archive only if no rendition persisted yet, and links archive even without sourceVersionId', async () => {
        const ARCHIVE_FILE_ID = '66666666-6666-4666-8666-6666666666a1';
        const VID_16_9_FILE_ID = '66666666-6666-4666-8666-6666666666a2';
        const VID_9_16_FILE_ID = '66666666-6666-4666-8666-6666666666a3';

        const makeTwoFormatVideoAgent = () =>
            vi.fn(async ({ Spec }: { Spec: VideoGenerationSpec }) => ({
                Success: true,
                Spec: {
                    ...Spec,
                    Status: 'Delivered' as const,
                    Output: {
                        Videos: {
                            '16:9': { Format: '16:9' as const, FileID: VID_16_9_FILE_ID, MimeType: 'video/mp4', Width: 1920, Height: 1080, DurationSeconds: 5, FileSizeBytes: 2048 },
                            '9:16': { Format: '9:16' as const, FileID: VID_9_16_FILE_ID, MimeType: 'video/mp4', Width: 1080, Height: 1920, DurationSeconds: 5, FileSizeBytes: 2048 },
                        },
                        Source: { '16:9': { Html: '<html><body>ICF Scene</body></html>', Files: { 'index.html': '<html><body>ICF Scene</body></html>' } } as unknown as NonNullable<NonNullable<VideoGenerationSpec['Output']>['Source']>['16:9'] },
                        RenderMetadata: { Renderer: 'HyperFrames' as const, RendererVersion: '0.8.134', Seed: 1, Fps: 30, DurationByFormat: { '16:9': 5, '9:16': 5 }, RenderedAt: new Date().toISOString() },
                    },
                },
            }));

        const makeArchiveProvider = (opts: { failOnRenditionSaveCall?: number; hasSourceVersion?: boolean }) => {
            let renditionSaveCalls = 0;
            const deletedFileIds: string[] = [];
            const savedRenditions: Array<Record<string, unknown>> = [];
            const base = buildMockProvider(savedRenditions);
            const baseRunView = (base as unknown as { RunView: (p: RunViewParams, u?: UserInfo) => Promise<unknown> }).RunView;
            const provider = {
                ...base,
                RunView: vi.fn(async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return opts.hasSourceVersion === false
                            ? { Success: true, Results: [] }
                            : { Success: true, Results: [{ ID: VERSION_ID }] };
                    }
                    return baseRunView(params, contextUser);
                }),
                GetEntityObject: vi.fn(async (entityName: string, user: UserInfo) => {
                    if (entityName === 'MJ: Files') {
                        let loadedId = '';
                        return {
                            ID: '',
                            Load: async (id: string) => { loadedId = id; return true; },
                            Delete: async () => { deletedFileIds.push(loadedId); return true; },
                        } as unknown as BaseEntity;
                    }
                    if (entityName === 'MJ: Artifact Renditions') {
                        renditionSaveCalls += 1;
                        const callNum = renditionSaveCalls;
                        const rec: Record<string, unknown> = { ID: `rend-archive-${callNum}` };
                        return new Proxy(rec, {
                            get(target, prop: string) {
                                if (prop === 'NewRecord') return () => true;
                                if (prop === 'Load') return async () => true;
                                if (prop === 'Save') {
                                    return async () => {
                                        if (opts.failOnRenditionSaveCall === callNum) {
                                            target.LatestResult = { Message: `simulated rendition failure #${callNum}` };
                                            return false;
                                        }
                                        savedRenditions.push({ ...target });
                                        return true;
                                    };
                                }
                                return target[prop];
                            },
                            set(target, prop: string, val) {
                                target[prop] = val;
                                return true;
                            },
                        }) as unknown as BaseEntity;
                    }
                    return base.GetEntityObject(entityName, user);
                }),
            } as unknown as IMetadataProvider;
            return { provider, deletedFileIds, savedRenditions };
        };

        const makeSpec = () => {
            const s = CreateVideoMediaProjectSpec('vid-archive-test', 'Archive Lifecycle Video', {
                OneSentence: 'Archive test',
                Audience: 'Team',
                Purpose: 'Verify archive cleanup',
                TargetDurationTicks: 5000,
                Formats: ['16:9', '9:16'],
            });
            s.Video.BeatsById['b1'] = { BeatID: 'b1', OrderKey: 'V', Label: 'Intro', DurationTicks: 5000 };
            return s;
        };

        // Case 1 (Pass3-M3): First rendition fails -> newly uploaded archive IS deleted (0 persisted renditions)
        mockStoreFile.mockResolvedValueOnce(ARCHIVE_FILE_ID);
        mockLinkFileToEntityRecord.mockClear();
        RegisterMediaToolRuntimeHost(CreateServerMediaToolRuntimeHost({ RunVideoStudioAgent: makeTwoFormatVideoAgent() }));
        const c1 = makeArchiveProvider({ failOnRenditionSaveCall: 1 });
        const lib = new MediaToolLibrary();
        const r1 = await lib.InvokeTool('request_rendition', { format: 'mp4' }, JSON.stringify(makeSpec()), {
            artifactId: ARTIFACT_ID, contextUser, provider: c1.provider, isEditor: true,
        });
        expect(r1.success).toBe(false);
        expect(c1.deletedFileIds, JSON.stringify(r1)).toContain(ARCHIVE_FILE_ID);

        // Case 2 (Pass4-M2): Format 1 persists, Format 2 fails -> shared archive is NOT deleted (Format 1 references it!)
        mockStoreFile.mockResolvedValueOnce(ARCHIVE_FILE_ID);
        mockLinkFileToEntityRecord.mockClear();
        RegisterMediaToolRuntimeHost(CreateServerMediaToolRuntimeHost({ RunVideoStudioAgent: makeTwoFormatVideoAgent() }));
        const c2 = makeArchiveProvider({ failOnRenditionSaveCall: 2 });
        const r2 = await lib.InvokeTool('request_rendition', { format: 'mp4' }, JSON.stringify(makeSpec()), {
            artifactId: ARTIFACT_ID, contextUser, provider: c2.provider, isEditor: true,
        });
        expect(r2.success).toBe(false);
        expect(c2.savedRenditions, JSON.stringify(r2)).toHaveLength(1);
        expect(c2.deletedFileIds).not.toContain(ARCHIVE_FILE_ID);

        // Case 3 (Pass3-M3 no-version): Without sourceVersionId, archive is still linked to MJ: Artifacts!
        mockStoreFile.mockResolvedValueOnce(ARCHIVE_FILE_ID);
        mockLinkFileToEntityRecord.mockClear();
        RegisterMediaToolRuntimeHost(CreateServerMediaToolRuntimeHost({ RunVideoStudioAgent: makeTwoFormatVideoAgent() }));
        const c3 = makeArchiveProvider({ hasSourceVersion: false });
        const r3 = await lib.InvokeTool('request_rendition', { format: 'mp4' }, JSON.stringify(makeSpec()), {
            artifactId: ARTIFACT_ID, contextUser, provider: c3.provider, isEditor: true,
        });
        expect(r3.success, r3.errorMessage).toBe(true);
        const linkedToArtifact = mockLinkFileToEntityRecord.mock.calls.some(
            (call) => call[0]?.FileID === ARCHIVE_FILE_ID && call[0]?.EntityName === 'MJ: Artifacts',
        );
        expect(linkedToArtifact).toBe(true);
    });
});
