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
import { ArtifactSynthesisEngine, BrandKitEngine } from '@memberjunction/core-entities';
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
                return { Success: true, Results: [{ ID: VERSION_ID }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                const hit = findExistingRow(params.ExtraFilter ?? '');
                return { Success: true, Results: hit ? [hit] : [] };
            }
            if (params.EntityName === 'MJ: Files') {
                const nameMatch = /Name\s*=\s*'([^']+)'/.exec(params.ExtraFilter ?? '');
                const idMatch = /ID\s*=\s*'([^']+)'/.exec(params.ExtraFilter ?? '');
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
    const res = new SpeechResult(true, new Date(), new Date());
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
                        Renderer: 'HyperFrames',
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
                        Renderer: 'HyperFrames',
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
                                Renderer: 'HyperFrames',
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
                            Renderer: 'HyperFrames',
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
});
